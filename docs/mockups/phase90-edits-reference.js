// Reference for Phase 90, tried on the real graph on January 1, 2027.
//
// What people changed in a curated community since the last import of one source: the
// full difference between what that import set and what stands here now. It is not a
// log, and nothing has to be confirmed: a change leaves the list by itself once an
// import carries it.
//
// A question is named { id } when this source knows it, and { orca } (its edge id)
// when it does not. Nothing that is removed, hidden or legally held comes with its
// text, and no person is named. Four queries, joined here and not in SQL, because
// joins over import_map took 3 seconds while the tables had no fresh statistics.
const { edgeVisibleSql, answerVisibleSql } = require('./samePaperReads');
const { answerHash } = require('./answerHash'); // moved out of importController.js, unchanged

async function readOwnerEdits(pool, community, sourceKey) {
  const src = (await pool.query(
    `SELECT s.id, s.source_key, r.export_id, r.update_number, to_char(r.created_at, 'YYYY-MM-DD') AS imported_on
       FROM import_sources s
       LEFT JOIN LATERAL (SELECT export_id, update_number, created_at FROM import_runs
                           WHERE source_id = s.id ORDER BY created_at DESC LIMIT 1) r ON true
      WHERE s.community_id = $1 AND s.source_key = $2`, [community.id, sourceKey])).rows[0];
  if (!src) return null;

  const map = (await pool.query(
    `SELECT kind, external_id, edge_id, link_id, imported_text, imported_parent, imported_hash
       FROM import_map WHERE source_id = $1 AND kind IN ('question', 'answer') ORDER BY external_id`, [src.id])).rows;
  const byEdge = new Map(); const byLink = new Map();
  for (const m of map) {
    if (m.kind === 'question' && m.edge_id != null) byEdge.set(m.edge_id, m);
    if (m.kind === 'answer' && m.link_id != null) byLink.set(m.link_id, m);
  }

  const edges = (await pool.query(
    `SELECT e.id, e.parent_id, e.child_id, e.graph_path, c.name, (${edgeVisibleSql('e', 'c')}) AS visible
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1 ORDER BY e.id`, [community.id])).rows;
  const visible = new Map(edges.filter((e) => e.visible).map((e) => [e.id, e]));
  const byPlace = new Map([...visible.values()].map((e) => [`${e.child_id}|${(e.graph_path || []).join(',')}`, e]));
  const ref = (e) => (byEdge.has(e.id) ? { id: byEdge.get(e.id).external_id } : { orca: e.id });
  const parentOf = (e) => (e.parent_id == null ? null
    : byPlace.get(`${e.parent_id}|${(e.graph_path || []).slice(0, -1).join(',')}`) || null);

  const q = { reworded: [], moved: [], removed: [], added: [] };
  for (const m of map) if (m.kind === 'question' && m.edge_id == null) q.removed.push({ id: m.external_id });
  for (const e of edges) {
    if (!e.visible) { q.removed.push(ref(e)); continue; }
    const m = byEdge.get(e.id); const parent = parentOf(e);
    if (!m) { q.added.push({ orca: e.id, text: e.name, parent: parent && ref(parent) }); continue; }
    if (m.imported_text == null) continue; // a copied row without a recorded version
    if (e.name !== m.imported_text) q.reworded.push({ id: m.external_id, text: e.name });
    const now = parent && ref(parent);
    if ((now ? now.id : null) !== (m.imported_parent ?? null)) q.moved.push({ id: m.external_id, parent: now });
  }

  const links = (await pool.query(
    `SELECT cl.id, cl.edge_id, cl.url, cl.title, cl.comment, to_char(cl.published_on, 'YYYY-MM-DD') AS published_on,
            cl.publisher, (${answerVisibleSql('cl', 'e', 'c')}) AS visible
       FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1 ORDER BY cl.id`, [community.id])).rows;
  const a = { edited: [], removed: [], added: [] };
  for (const m of map) if (m.kind === 'answer' && m.link_id == null) a.removed.push({ id: m.external_id });
  for (const l of links) {
    const e = visible.get(l.edge_id);
    if (!e) continue; // gone with its question, which is listed above
    const m = byLink.get(l.id);
    if (!l.visible) { if (m) a.removed.push({ id: m.external_id }); continue; }
    const item = { question: ref(e), url: l.url, title: l.title, published_on: l.published_on, publisher: l.publisher, text: l.comment };
    if (!m) a.added.push({ orca: l.id, ...item });
    else if (m.imported_hash != null && answerHash({ url: l.url, title: l.title, date: l.published_on, comment: l.comment }) !== m.imported_hash) a.edited.push({ id: m.external_id, ...item });
  }
  return {
    format: 'orca-edits/1',
    source_key: src.source_key,
    last_import: src.imported_on ? { export_id: src.export_id, update_number: src.update_number, imported_on: src.imported_on } : null,
    questions: q,
    answers: a,
  };
}

module.exports = { readOwnerEdits };

// ── The importer ─────────────────────────────────────────────────────────────
// The changes to backend/src/controllers/importController.js that were tried together
// with the reading above (as a diff; every line begins with "// "). The value of
// `orca` still needs its validation error (90b.1).
//
// diff --git a/backend/src/controllers/importController.js b/backend/src/controllers/importController.js
// index c25c4b2..2de45cd 100644
// --- a/backend/src/controllers/importController.js
// +++ b/backend/src/controllers/importController.js
// @@ -293,7 +293,7 @@ function validateFile(file, removeIds) {
//            drawnFrom = q.drawn_from.map((x) => trimmed(x));
//          }
//        }
// -      qById.set(id, { id, text, parent, tags: q.tags || null, raisedBy, reason, newAngle, cause, drawnFrom, approachesRaw: q.approaches, approaches: null });
// +      qById.set(id, { orca: Number.isInteger(q.orca) && q.orca > 0 ? q.orca : null, id, text, parent, tags: q.tags || null, raisedBy, reason, newAngle, cause, drawnFrom, approachesRaw: q.approaches, approaches: null });
//      }
//      // parent existence + cycles
//      for (const q of qById.values()) {
// @@ -870,6 +870,24 @@ const importController = {
//              }
//            }
//          };
// +        // A question that a person added here and the tool took up: connect it by its
// +        // number, before anything is compared, so it is neither doubled nor new.
// +        {
// +          const wanted = [...data.qById.values()].filter((q) => q.orca != null && !map.has(`question:${q.id}`));
// +          const taken = new Set(mappedQEdgeIds);
// +          const found = wanted.length ? (await client.query(
// +            `SELECT e.id FROM edges e JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1 AND e.id = ANY($2::int[])`,
// +            [communityId, wanted.map((q) => q.orca)])).rows : [];
// +          const here = new Set(found.map((r) => r.id));
// +          for (const q of wanted) {
// +            if (!here.has(q.orca) || taken.has(q.orca)) continue; // another community, or taken: matched by its text as before
// +            taken.add(q.orca);
// +            await upsertMap(client, sourceId, 'question', q.id, { edge_id: q.orca, imported_text: q.text, imported_parent: q.parent });
// +            map.set(`question:${q.id}`, { kind: 'question', external_id: q.id, edge_id: q.orca, imported_text: q.text, imported_parent: q.parent, imported_raised_by: null });
// +            mappedQEdgeIds.push(q.orca); edgeToExternal.set(q.orca, q.id);
// +            counts.connected = (counts.connected || 0) + 1;
// +          }
// +        }
//          await refreshMappedEdges();
//
//          // Topological order (parents before children).
// @@ -1510,6 +1528,7 @@ const importController = {
//          // ── No longer in the source ──
//          // One shared delete batch id for every removal this run.
//          const removalBatch = (await client.query('SELECT gen_random_uuid() AS id')).rows[0].id;
// +        const goneEdges = new Set((await client.query(`SELECT e.id FROM edges e JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1 AND e.deleted_at IS NOT NULL`, [communityId])).rows.map((x) => x.id));
//          for (const r of mapRows) {
//            if (r.kind === 'question') {
//              if (data.qById.has(r.external_id)) continue;
// @@ -1518,7 +1537,7 @@ const importController = {
//              // Phase 84a-3: an item that no longer exists in the community (e.g. a
//              // copied bookkeeping row kept with no text, or a row whose edge is gone)
//              // has nothing to remove and no name to show — leave it out entirely.
// -            if (!text) continue;
// +            if (!text || !liveEdge || liveEdge.deleted_at) continue;
//              let removed = false;
//              if (removeSet.has(r.external_id) && liveEdge && !liveEdge.deleted_at) {
//                const fullPath = [...(liveEdge.graph_path || []), liveEdge.child_id];
// @@ -1556,6 +1575,7 @@ const importController = {
//            } else if (r.kind === 'answer') {
//              if (data.aById.has(r.external_id)) continue;
//              const live = r.link_id ? liveLinkById.get(r.link_id) : null;
// +            if (live && goneEdges.has(live.edge_id)) continue;
//              const text = live ? live.title : r.imported_text;
//              // Phase 84a-3: a deleted/copied-empty answer row has nothing to remove and
//              // no name — leave it out of "No longer in the source" (answers never store
