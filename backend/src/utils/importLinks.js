// Phase 85a: the set-based writes for the import fields gated by `provides`
// (drawn_from, names, bears_on, code_url, where, approaches), plus the colour logic for
// approaches. Validation of these fields lives in importController.validateFile
// (so a wrong shape stops the import and changes nothing); this module only applies
// the already-validated, already-normalized data.
//
// A provided kind is the whole truth for this source: its existing rows are removed
// and rebuilt from the file, so anything the file no longer holds is dropped. A kind
// NOT in `provides` is never touched here. None of this writes a change event — these
// are not edits to the graph.
//
// Idempotency (the spec's "importing it again changes nothing: no row replaced by an
// identical one that changes ids or colours"): before replacing a kind's rows, the
// desired set is compared with what is stored; when they match exactly the rows are
// left in place (no delete/insert, so ids and colours are kept).
//
// All writes are set-based (one statement per kind via unnest), never one query per
// link, answer or question. `code_url` is NOT part of the answer hash.

// A link whose other end was skipped, is unavailable, or was deleted in Orca is left
// out and counted (not a conflict, not an error).
function leftOut(lists, counts, entry) {
  counts.linksLeftOut++;
  lists.linksLeftOut.push(entry);
}

const sortedEqual = (a, b) => {
  if (a.length !== b.length) return false;
  const x = [...a].sort(); const y = [...b].sort();
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
};

// Apply the new fields for the kinds listed in `provides`.
//   client      — the open transaction
//   sourceId, communityId, userId
//   provides     — Set of kinds the file carries in full
//   data         — { qById, aById } (normalized by validateFile)
//   qEdgeId      — Map(question external id → live edge id, or null if unavailable)
//   aLinkId      — Map(answer external id → live link id, or null if unavailable)
//   unsafe       — Map(url → threats) from the one Safe Browsing batch
//   counts, lists — mutated in place
async function applyGraphExtras(client, { sourceId, communityId, userId, provides, data, qEdgeId, aLinkId, unsafe, counts, lists }) {
  // ── drawn_from (two edges: from = the AI question, to = a source question) ──
  if (provides.has('drawn_from')) {
    const fromE = [], toE = [], pos = [], canon = [];
    for (const q of data.qById.values()) {
      if (!q.drawnFrom) continue;
      const fe = qEdgeId.get(q.id);
      if (!fe) { for (const t of q.drawnFrom) leftOut(lists, counts, { kind: 'drawn_from', from: q.id, to: t, reason: 'the question is unavailable in Orca' }); continue; }
      let p = 0;
      for (const t of q.drawnFrom) {
        const te = qEdgeId.get(t);
        if (!te) { leftOut(lists, counts, { kind: 'drawn_from', from: q.id, to: t, reason: 'the drawn-from question is unavailable in Orca' }); continue; }
        fromE.push(fe); toE.push(te); pos.push(p); canon.push(`${fe}>${te}@${p}`); p++;
      }
    }
    const existing = (await client.query(`SELECT from_edge_id f, to_edge_id t, position p FROM graph_links WHERE source_id = $1 AND kind = 'drawn_from'`, [sourceId])).rows.map((r) => `${r.f}>${r.t}@${r.p}`);
    if (!sortedEqual(canon, existing)) {
      await client.query(`DELETE FROM graph_links WHERE source_id = $1 AND kind = 'drawn_from'`, [sourceId]);
      if (fromE.length) {
        await client.query(
          `INSERT INTO graph_links (community_id, source_id, kind, from_edge_id, to_edge_id, position)
           SELECT $1, $2, 'drawn_from', f, t, p FROM unnest($3::int[], $4::int[], $5::int[]) AS x(f, t, p)`,
          [communityId, sourceId, fromE, toE, pos]
        );
      }
    }
    counts.drawnFrom = fromE.length;
  }

  // ── names (one end: the answer; the named work is text/url/title) ──
  if (provides.has('names')) {
    const fromL = [], rel = [], txt = [], url = [], ttl = [], pos = [], canon = [];
    for (const a of data.aById.values()) {
      if (!a.names || !a.names.length) continue;
      const fl = aLinkId.get(a.id);
      if (!fl) { for (const n of a.names) leftOut(lists, counts, { kind: 'names', from: a.id, reason: 'the answer is unavailable in Orca' }); continue; }
      let p = 0;
      for (const n of a.names) {
        let u = n.url;
        if (u && unsafe.has(u)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: a.id, url: u, reason: 'flagged by Google Safe Browsing' }); u = null; }
        fromL.push(fl); rel.push(n.kind); txt.push(n.text); url.push(u); ttl.push(n.title); pos.push(p);
        canon.push(`${fl}|${n.kind}|${n.text}|${u || ''}|${n.title || ''}@${p}`); p++;
      }
    }
    const existing = (await client.query(`SELECT from_link_id f, relation r, text t, url u, title ti, position p FROM graph_links WHERE source_id = $1 AND kind = 'names'`, [sourceId])).rows.map((r) => `${r.f}|${r.r}|${r.t}|${r.u || ''}|${r.ti || ''}@${r.p}`);
    if (!sortedEqual(canon, existing)) {
      await client.query(`DELETE FROM graph_links WHERE source_id = $1 AND kind = 'names'`, [sourceId]);
      if (fromL.length) {
        await client.query(
          `INSERT INTO graph_links (community_id, source_id, kind, from_link_id, relation, text, url, title, position)
           SELECT $1, $2, 'names', fl, r, t, u, ti, p
             FROM unnest($3::int[], $4::text[], $5::text[], $6::text[], $7::text[], $8::int[]) AS x(fl, r, t, u, ti, p)`,
          [communityId, sourceId, fromL, rel, txt, url, ttl, pos]
        );
      }
    }
    counts.named = fromL.length;
  }

  // ── bears_on (two links: from = the later answer, to = the earlier answer) ──
  if (provides.has('bears_on')) {
    const fromL = [], toL = [], rel = [], txt = [], pos = [], canon = [];
    for (const a of data.aById.values()) {
      if (!a.bearsOn || !a.bearsOn.length) continue;
      const fl = aLinkId.get(a.id);
      if (!fl) { for (const b of a.bearsOn) leftOut(lists, counts, { kind: 'bears_on', from: a.id, to: b.answer, reason: 'the later answer is unavailable in Orca' }); continue; }
      let p = 0;
      for (const b of a.bearsOn) {
        const tl = aLinkId.get(b.answer);
        if (!tl) { leftOut(lists, counts, { kind: 'bears_on', from: a.id, to: b.answer, reason: 'the earlier answer is unavailable in Orca' }); continue; }
        fromL.push(fl); toL.push(tl); rel.push(b.kind); txt.push(b.text); pos.push(p); canon.push(`${fl}>${tl}|${b.kind}|${b.text}@${p}`); p++;
      }
    }
    const existing = (await client.query(`SELECT from_link_id f, to_link_id t, relation r, text tx, position p FROM graph_links WHERE source_id = $1 AND kind = 'bears_on'`, [sourceId])).rows.map((r) => `${r.f}>${r.t}|${r.r}|${r.tx}@${r.p}`);
    if (!sortedEqual(canon, existing)) {
      await client.query(`DELETE FROM graph_links WHERE source_id = $1 AND kind = 'bears_on'`, [sourceId]);
      if (fromL.length) {
        await client.query(
          `INSERT INTO graph_links (community_id, source_id, kind, from_link_id, to_link_id, relation, text, position)
           SELECT $1, $2, 'bears_on', fl, tl, r, t, p
             FROM unnest($3::int[], $4::int[], $5::text[], $6::text[], $7::int[]) AS x(fl, tl, r, t, p)`,
          [communityId, sourceId, fromL, toL, rel, txt, pos]
        );
      }
    }
    counts.bearsOn = fromL.length;
  }

  // ── code_url (a column on the answer's concept_link) ──
  if (provides.has('code_url')) {
    const want = new Map(); // linkId → code_url
    for (const a of data.aById.values()) {
      if (!a.codeUrl) continue;
      const fl = aLinkId.get(a.id);
      if (!fl) { leftOut(lists, counts, { kind: 'code_url', from: a.id, reason: 'the answer is unavailable in Orca' }); continue; }
      if (unsafe.has(a.codeUrl)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: a.id, url: a.codeUrl, reason: 'flagged by Google Safe Browsing' }); continue; }
      want.set(fl, a.codeUrl);
    }
    // Only clear links whose current code_url is no longer wanted, and only set those
    // whose value differs — so an unchanged re-import touches no row.
    const toClear = [];
    const cur = (await client.query(
      `SELECT id, code_url FROM concept_links
        WHERE id IN (SELECT link_id FROM import_map WHERE source_id = $1 AND kind = 'answer' AND link_id IS NOT NULL)
          AND code_url IS NOT NULL`,
      [sourceId]
    )).rows;
    for (const r of cur) if (want.get(r.id) !== r.code_url) toClear.push(r.id);
    if (toClear.length) await client.query(`UPDATE concept_links SET code_url = NULL WHERE id = ANY($1::int[])`, [toClear]);
    const curMap = new Map(cur.map((r) => [r.id, r.code_url]));
    const ids = [], urls = [];
    for (const [id, u] of want) { if (curMap.get(id) !== u) { ids.push(id); urls.push(u); } }
    if (ids.length) {
      await client.query(`UPDATE concept_links cl SET code_url = v.u FROM unnest($1::int[], $2::text[]) AS v(id, u) WHERE cl.id = v.id`, [ids, urls]);
    }
    counts.codeLinks = want.size;
  }

  // ── where (source_location: a column on the answer's concept_link) ──
  // Written exactly as code_url: set-based, touching only rows that change. Not an
  // address, so no Safe Browsing check.
  if (provides.has('where')) {
    const want = new Map(); // linkId → source_location
    for (const a of data.aById.values()) {
      if (!a.sourceLocation) continue;
      const fl = aLinkId.get(a.id);
      if (!fl) { leftOut(lists, counts, { kind: 'where', from: a.id, reason: 'the answer is unavailable in Orca' }); continue; }
      want.set(fl, a.sourceLocation);
    }
    const cur = (await client.query(
      `SELECT id, source_location FROM concept_links
        WHERE id IN (SELECT link_id FROM import_map WHERE source_id = $1 AND kind = 'answer' AND link_id IS NOT NULL)
          AND source_location IS NOT NULL`,
      [sourceId]
    )).rows;
    const toClear = [];
    for (const r of cur) if (want.get(r.id) !== r.source_location) toClear.push(r.id);
    if (toClear.length) await client.query(`UPDATE concept_links SET source_location = NULL WHERE id = ANY($1::int[])`, [toClear]);
    const curMap = new Map(cur.map((r) => [r.id, r.source_location]));
    const ids = [], locs = [];
    for (const [id, w] of want) { if (curMap.get(id) !== w) { ids.push(id); locs.push(w); } }
    if (ids.length) {
      await client.query(`UPDATE concept_links cl SET source_location = v.w FROM unnest($1::int[], $2::text[]) AS v(id, w) WHERE cl.id = v.id`, [ids, locs]);
    }
    counts.sourceLocations = want.size;
  }

  // ── approaches (colour groups on a question) ──
  if (provides.has('approaches')) {
    // What is stored now, per (edge, external id): colour + the row's full content,
    // so an unchanged set is left untouched (ids and colours kept).
    const priorColor = new Map();   // edgeId → Map(externalId → color)
    const existingCanon = [];
    for (const r of (await client.query(
      `SELECT s.edge_id, s.kind, s.choice, a.external_id, a.name, a.description, a.position, a.color,
              COALESCE((SELECT array_agg(aq.edge_id ORDER BY aq.edge_id) FROM approach_questions aq WHERE aq.approach_id = a.id), '{}') AS qs
         FROM approach_sets s JOIN approaches a ON a.set_id = s.id
        WHERE s.source_id = $1`,
      [sourceId]
    )).rows) {
      if (!priorColor.has(r.edge_id)) priorColor.set(r.edge_id, new Map());
      priorColor.get(r.edge_id).set(r.external_id, r.color);
      existingCanon.push(`${r.edge_id}|${r.kind}|${r.choice}|${r.external_id}|${r.name}|${r.description}|${r.position}|${r.color}|${(r.qs || []).join(',')}`);
    }

    // A question holds one approach set. When another source already gave it one, that
    // one stays and this file's is left out (the edge_id is unique, so writing a second
    // would fail the whole import).
    const wantedEdges = [...data.qById.values()].filter((q) => q.approaches).map((q) => qEdgeId.get(q.id)).filter((e) => e != null);
    const otherSource = new Set((await client.query(
      `SELECT edge_id FROM approach_sets WHERE source_id <> $1 AND edge_id = ANY($2::int[])`,
      [sourceId, wantedEdges]
    )).rows.map((r) => r.edge_id));

    // Build the desired sets (for questions resolving to a live edge), assigning
    // colours: a surviving approach keeps its colour; a new one gets the lowest 0–7
    // not in use on that question.
    const perSet = [];
    const desiredCanon = [];
    for (const q of data.qById.values()) {
      if (!q.approaches) continue;
      const se = qEdgeId.get(q.id);
      if (!se) continue;
      if (otherSource.has(se)) { leftOut(lists, counts, { kind: 'approaches', from: q.id, reason: 'this question already has approaches from another source' }); continue; }
      const prior = priorColor.get(se) || new Map();
      const used = new Set();
      const items = [];
      for (const it of q.approaches.items) {
        const c = prior.has(it.id) ? prior.get(it.id) : null;
        items.push({ externalId: it.id, name: it.name, description: it.description, color: c, questions: it.questions });
        if (c != null) used.add(c);
      }
      for (const it of items) {
        if (it.color == null) { let c = 0; while (used.has(c) && c < 7) c++; it.color = c; used.add(c); }
      }
      perSet.push({ edgeId: se, kind: q.approaches.kind, choice: q.approaches.choice, items });
      let p = 0;
      for (const it of items) {
        const qEdges = it.questions.map((cq) => qEdgeId.get(cq)).filter((x) => x != null).sort((a, b) => a - b);
        desiredCanon.push(`${se}|${q.approaches.kind}|${q.approaches.choice}|${it.externalId}|${it.name}|${it.description}|${p}|${it.color}|${qEdges.join(',')}`);
        p++;
      }
    }

    if (!sortedEqual(desiredCanon, existingCanon)) {
      await client.query(`DELETE FROM approach_sets WHERE source_id = $1`, [sourceId]);
      if (perSet.length) {
        const setRows = (await client.query(
          `INSERT INTO approach_sets (edge_id, source_id, kind, choice)
           SELECT e, $2, k, c FROM unnest($1::int[], $3::text[], $4::text[]) AS x(e, k, c)
           RETURNING id, edge_id`,
          [perSet.map((s) => s.edgeId), sourceId, perSet.map((s) => s.kind), perSet.map((s) => s.choice)]
        )).rows;
        const setIdByEdge = new Map();
        for (const r of setRows) setIdByEdge.set(r.edge_id, r.id);

        const apSet = [], apExt = [], apName = [], apDesc = [], apPos = [], apColor = [];
        for (const s of perSet) {
          const sid = setIdByEdge.get(s.edgeId);
          let p = 0;
          for (const it of s.items) { apSet.push(sid); apExt.push(it.externalId); apName.push(it.name); apDesc.push(it.description); apPos.push(p++); apColor.push(it.color); }
        }
        const apRows = (await client.query(
          `INSERT INTO approaches (set_id, external_id, name, description, position, color)
           SELECT sid, ext, nm, ds, ps, co
             FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::int[], $6::int[]) AS x(sid, ext, nm, ds, ps, co)
           RETURNING id, set_id, external_id`,
          [apSet, apExt, apName, apDesc, apPos, apColor]
        )).rows;
        const approachIdByKey = new Map();
        for (const r of apRows) approachIdByKey.set(r.set_id + '|' + r.external_id, r.id);

        const aqApproach = [], aqEdge = [];
        for (const s of perSet) {
          const sid = setIdByEdge.get(s.edgeId);
          for (const it of s.items) {
            const aid = approachIdByKey.get(sid + '|' + it.externalId);
            for (const cq of it.questions) { const ce = qEdgeId.get(cq); if (ce) { aqApproach.push(aid); aqEdge.push(ce); } }
          }
        }
        if (aqApproach.length) {
          await client.query(
            `INSERT INTO approach_questions (approach_id, edge_id)
             SELECT a, e FROM unnest($1::int[], $2::int[]) AS x(a, e) ON CONFLICT DO NOTHING`,
            [aqApproach, aqEdge]
          );
        }
      }
    }
    counts.questionsWithApproaches = perSet.length;
  }
}

module.exports = { applyGraphExtras };
