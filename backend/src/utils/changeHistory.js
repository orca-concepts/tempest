// Phase 78a: change history for curated communities. One record of how a curated
// community changes — a rename, a move, a removed answer — kept even after the row
// it describes is gone (answers are hard-deleted). See PHASE_78_CHANGE_HISTORY.md.
//
// Contract (PHASE_78_CHANGE_HISTORY.md "Rules"):
//   1. Same transaction. Events are written on the SAME client, inside the same
//      transaction, as the change. If recording fails, the change rolls back.
//   2. Curated only. Controllers call startBatch only for curated communities; the
//      helper itself does not re-check mode.
//   3. Dry runs leave nothing (they roll back, so flush inside the rolled-back
//      transaction leaves nothing).
//   4. No-ops leave nothing. flush() writes nothing when there are no events, so a
//      batch with no events is never left behind.
//   5. One event per thing acted on (a move/delete of a question with 200 beneath
//      it is one event with 200 affectedEdgeIds).
//   6. A rename is one event per visible placement, all in one batch.
//   7. New items carry their tags and raised-by in the `added` event.
//   8. Only real additions are `added`. An import matching an already-visible
//      question writes no question_added; tag/raised-by changes become their own
//      events.
//   9. An import that creates tag groups or values writes one tag_definitions_changed
//      per group it created or extended.
//
// Controllers call the helper; they never scatter INSERTs into change_events, and
// there are no database triggers (a trigger cannot tell a person's move from the
// descendant path rewrites it causes).
//
// IMPORTANT: change_events.path differs from the house graph_path convention (which
// ends at the parent). Here path is root-to-this-question INCLUSIVE
// (graph_path || child_id), after the change. Every caller follows this.

const crypto = require('crypto');
// Phase 81a uses isEdgeVisible to tell a live answer on a visible question from one
// whose question was removed. changeDigest does not require changeHistory, so there is
// no cycle.
const changeDigest = require('./changeDigest');

const EVENT_INSERT_CHUNK = 500;

// startBatch collects events in memory; flush() writes the batch and its events.
// importRunId is set at construction (import) or left null and assigned later via
// recorder.importRunId = <id> before flush (the run id is known only after the run
// row is inserted).
function startBatch(client, { communityId, userId, source, action, importRunId = null }) {
  const events = [];
  const recorder = {
    communityId,
    userId,
    source,
    action,
    importRunId,
    // add(event) pushes and RETURNS the event object so a caller can fill in a
    // field later (e.g. an import question_added whose raisedBy is resolved in a
    // deferred pass) before flush.
    add(event) {
      events.push(event);
      return event;
    },
    get count() {
      return events.length;
    },
    async flush() {
      if (events.length === 0) return null; // Rule 4: never leave an empty batch.
      const b = await client.query(
        `INSERT INTO change_batches (community_id, user_id, source, action, import_run_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [communityId, userId == null ? null : userId, source, action, recorder.importRunId == null ? null : recorder.importRunId]
      );
      const batchId = b.rows[0].id;
      for (let i = 0; i < events.length; i += EVENT_INSERT_CHUNK) {
        const slice = events.slice(i, i + EVENT_INSERT_CHUNK);
        const rows = [];
        const params = [];
        let p = 1;
        for (const e of slice) {
          // Phase 82a: `reason` and `new_angle` (filled in later on the event object,
          // like `before`/`after`, by the caller). `reason` is read at flush time so a
          // controller can set recorder.add(evt) then evt.reason = '…'.
          rows.push(`($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}::int[], $${p++}, $${p++}::jsonb, $${p++}::jsonb, $${p++}, $${p++}::jsonb, $${p++})`);
          params.push(
            batchId,
            communityId,
            e.kind,
            e.conceptId == null ? null : e.conceptId,
            e.edgeId == null ? null : e.edgeId,
            e.linkId == null ? null : e.linkId,
            e.path == null ? null : '{' + e.path.join(',') + '}',
            e.questionText == null ? null : e.questionText,
            e.before === undefined || e.before === null ? null : JSON.stringify(e.before),
            e.after === undefined || e.after === null ? null : JSON.stringify(e.after),
            e.reason === undefined || e.reason === null ? null : e.reason,
            e.newAngle === undefined || e.newAngle === null ? null : JSON.stringify(e.newAngle),
            // Phase 85a: `cause` (new_work / tidy_up), set on the event object like reason.
            e.cause === undefined || e.cause === null ? null : e.cause
          );
        }
        await client.query(
          `INSERT INTO change_events
             (batch_id, community_id, kind, concept_id, edge_id, link_id, path, question_text, before, after, reason, new_angle, cause)
           VALUES ${rows.join(', ')}`,
          params
        );
      }
      return batchId;
    },
  };
  return recorder;
}

// Resolve a set of tag value ids to ordered { group, value } labels, read on the
// given client (so it sees the transaction's state). Used to record tag labels —
// not ids — so the record stays readable after a tag is deleted.
async function tagLabelsForEdge(client, edgeId) {
  const r = await client.query(
    `SELECT g.name AS group_name, v.label AS value_label
       FROM edge_tags et
       JOIN tag_values v ON v.id = et.value_id
       JOIN tag_groups g ON g.id = v.group_id
      WHERE et.edge_id = $1
      ORDER BY g.position, g.id, v.position, v.id`,
    [edgeId]
  );
  return r.rows.map((x) => ({ group: x.group_name, value: x.value_label }));
}

async function tagLabelsForLink(client, linkId) {
  const r = await client.query(
    `SELECT g.name AS group_name, v.label AS value_label
       FROM link_tags lt
       JOIN tag_values v ON v.id = lt.value_id
       JOIN tag_groups g ON g.id = v.group_id
      WHERE lt.link_id = $1
      ORDER BY g.position, g.id, v.position, v.id`,
    [linkId]
  );
  return r.rows.map((x) => ({ group: x.group_name, value: x.value_label }));
}

// Current raised-by list on an edge as [{ url, title }], read on the given client.
async function raisedByForEdge(client, edgeId) {
  const r = await client.query(
    'SELECT url, title FROM edge_raised_by WHERE edge_id = $1 ORDER BY id',
    [edgeId]
  );
  return r.rows.map((x) => ({ url: x.url, title: x.title }));
}

// The `after` payload for a question_restored event: the question's text, tags and
// raised-by, plus its own non-legal-held answers (each with its tags). Bringing a
// removed question back brings these back with it. Read AFTER the edge is un-hidden,
// on the given client. (An answer the same import/action then adds is still its own
// answer_added event — this only covers what the restore itself revives.)
async function restoredPayload(client, edgeId, conceptId) {
  const text = (await client.query('SELECT name FROM concepts WHERE id = $1', [conceptId])).rows[0]?.name ?? null;
  const tags = await tagLabelsForEdge(client, edgeId);
  const raisedBy = await raisedByForEdge(client, edgeId);
  const ans = await client.query(
    `SELECT id, url, title, comment, to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher
       FROM concept_links WHERE edge_id = $1 AND legal_hold = false ORDER BY id`,
    [edgeId]
  );
  const answers = [];
  for (const a of ans.rows) {
    answers.push({
      linkId: a.id, url: a.url, title: a.title, comment: a.comment,
      publishedOn: a.published_on, publisher: a.publisher,
      tags: await tagLabelsForLink(client, a.id),
    });
  }
  return { text, tags, raisedBy, answers };
}

// Write a baseline (or copy baseline) batch for one community: a question_added for
// each visible edge, an answer_added for each non-legal-held answer on one, and one
// tag_definitions_changed per tag group, skipping legal-held items. The added events
// carry each item's ACTUAL tags and raised-by (never empty placeholders), and
// after.addedAt = the row's original created_at. So replaying a community's events
// gives back its questions, places, answers, tags AND raised-by. Set-based (one
// INSERT..SELECT per kind; tags/raised-by via correlated jsonb_agg in the SAME order
// as tagLabelsForEdge/Link, so replay comparisons line up). Used by migrate.js
// (source 'baseline') and communityCopy.performCopy (source 'copy'). This function
// always writes; the caller guards idempotency (migrate skips communities that
// already have a batch). If nothing is written the batch is removed (Rule 4).
// change_events.path = graph_path || child_id (root-to-this-question inclusive).
async function writeBaseline(client, { communityId, userId = null, source = 'baseline', action = 'baseline' }) {
  const b = await client.query(
    `INSERT INTO change_batches (community_id, user_id, source, action)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [communityId, userId == null ? null : userId, source, action]
  );
  const batchId = b.rows[0].id;

  // Sub-selects that build an item's { group, value } tag array and { url, title }
  // raised-by array as jsonb, ordered the same way as the per-event helpers.
  const EDGE_TAGS = `COALESCE((
      SELECT jsonb_agg(jsonb_build_object('group', g.name, 'value', v.label)
               ORDER BY g.position, g.id, v.position, v.id)
        FROM edge_tags et JOIN tag_values v ON v.id = et.value_id JOIN tag_groups g ON g.id = v.group_id
       WHERE et.edge_id = e.id), '[]'::jsonb)`;
  const EDGE_RAISED = `COALESCE((
      SELECT jsonb_agg(jsonb_build_object('url', rb.url, 'title', rb.title) ORDER BY rb.id)
        FROM edge_raised_by rb WHERE rb.edge_id = e.id), '[]'::jsonb)`;
  const LINK_TAGS = `COALESCE((
      SELECT jsonb_agg(jsonb_build_object('group', g.name, 'value', v.label)
               ORDER BY g.position, g.id, v.position, v.id)
        FROM link_tags lt JOIN tag_values v ON v.id = lt.value_id JOIN tag_groups g ON g.id = v.group_id
       WHERE lt.link_id = cl.id), '[]'::jsonb)`;

  await client.query(
    `INSERT INTO change_events
       (batch_id, community_id, kind, concept_id, edge_id, link_id, path, question_text, after)
     SELECT $1, $2, 'question_added', e.child_id, e.id, NULL,
            (e.graph_path || e.child_id), c.name,
            jsonb_build_object('text', c.name, 'tags', ${EDGE_TAGS}, 'raisedBy', ${EDGE_RAISED}, 'addedAt', e.created_at)
       FROM edges e
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $2
        AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false`,
    [batchId, communityId]
  );

  await client.query(
    `INSERT INTO change_events
       (batch_id, community_id, kind, concept_id, edge_id, link_id, path, question_text, after)
     SELECT $1, $2, 'answer_added', e.child_id, e.id, cl.id,
            (e.graph_path || e.child_id), c.name,
            jsonb_build_object(
              'url', cl.url, 'title', cl.title, 'comment', cl.comment,
              'publishedOn', to_char(cl.published_on, 'YYYY-MM-DD'),
              'publisher', cl.publisher, 'tags', ${LINK_TAGS}, 'addedAt', cl.created_at)
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $2
        AND cl.legal_hold = false
        AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false`,
    [batchId, communityId]
  );

  // One tag_definitions_changed per tag group (community-level: concept/edge/path null).
  await client.query(
    `INSERT INTO change_events (batch_id, community_id, kind, before, after)
     SELECT $1, $2, 'tag_definitions_changed', NULL,
            jsonb_build_object(
              'group', g.name, 'appliesTo', g.applies_to, 'multi', g.multi,
              'values', COALESCE((SELECT jsonb_agg(v.label ORDER BY v.position, v.id)
                                    FROM tag_values v WHERE v.group_id = g.id), '[]'::jsonb))
       FROM tag_groups g WHERE g.community_id = $2`,
    [batchId, communityId]
  );

  // Rule 4: drop the batch if nothing was written (empty community, no groups).
  await client.query(
    `DELETE FROM change_batches cb
      WHERE cb.id = $1 AND NOT EXISTS (SELECT 1 FROM change_events ce WHERE ce.batch_id = $1)`,
    [batchId]
  );
  return batchId;
}

// ── Legal removal (PHASE_78_CHANGE_HISTORY.md "Legal removal") ────────────────
// The history holds copies of text, so a legal removal must reach it. These run
// inside the admin controller's transaction.

// Set legal_removal_id on every change_event the removal covers, but only where it
// is currently NULL (so re-applying another active removal during a restore never
// clobbers an existing mark). removal = { target_type, target_id }.
async function markEventsForRemoval(client, removal, removalId) {
  if (removal.target_type === 'concept') {
    await client.query(
      'UPDATE change_events SET legal_removal_id = $2 WHERE concept_id = $1 AND legal_removal_id IS NULL',
      [removal.target_id, removalId]
    );
  } else if (removal.target_type === 'web_link') {
    await client.query(
      'UPDATE change_events SET legal_removal_id = $2 WHERE link_id = $1 AND legal_removal_id IS NULL',
      [removal.target_id, removalId]
    );
  } else if (removal.target_type === 'edge') {
    // Events with that edge_id, OR whose path starts with the edge's full path
    // (graph_path || child_id) — the edge itself and every descendant question.
    const er = await client.query('SELECT graph_path, child_id FROM edges WHERE id = $1', [removal.target_id]);
    if (er.rows.length === 0) {
      await client.query(
        'UPDATE change_events SET legal_removal_id = $2 WHERE edge_id = $1 AND legal_removal_id IS NULL',
        [removal.target_id, removalId]
      );
      return;
    }
    const fullPath = [...(er.rows[0].graph_path || []), er.rows[0].child_id];
    const N = fullPath.length;
    const literal = '{' + fullPath.join(',') + '}';
    await client.query(
      `UPDATE change_events
          SET legal_removal_id = $4
        WHERE (edge_id = $1 OR path[1:$2] = $3::int[])
          AND legal_removal_id IS NULL`,
      [removal.target_id, N, literal, removalId]
    );
  }
}

// On restore: clear this removal's mark, then re-apply any OTHER still-active
// removal that still covers the now-cleared events.
async function clearEventsForRemoval(client, removalId) {
  const cleared = await client.query(
    'UPDATE change_events SET legal_removal_id = NULL WHERE legal_removal_id = $1 RETURNING id',
    [removalId]
  );
  if (cleared.rows.length === 0) return;
  // Other active (not yet restored) removals, in id order; re-mark anything they
  // still cover among the now-NULL events.
  const others = await client.query(
    'SELECT id, target_type, target_id FROM legal_removals WHERE id <> $1 AND restored_at IS NULL',
    [removalId]
  );
  for (const r of others.rows) {
    await markEventsForRemoval(client, { target_type: r.target_type, target_id: r.target_id }, r.id);
  }
}

// ── Phase 81a: erasing TEXT from the change history ───────────────────────────
// An admin can erase the text a user wrote (a removed answer, or earlier wording)
// from change_events, keeping the event rows so replay and counts still work. All
// of this runs inside the admin controller's transaction; the covering events are
// locked FOR UPDATE. The controller decides dry-run by rolling the transaction back,
// and never passes the erased text to a log or to history_erasures.
// See PHASE_81_LEGAL_LAUNCH.md.

const ANSWER_FIELDS = ['url', 'title', 'comment', 'publishedOn', 'publisher'];

// Return a shallow copy of an answer-shaped JSON object with its stored text fields
// nulled. `liveValues` null => null every present (non-null) field (a fully removed
// answer); otherwise null only the present fields that DIFFER from the live value
// (earlier wording). A changed object gets `erased: true`. Keys not present are left
// alone; non-text keys (linkId, tags) are untouched.
function nullAnswerFields(obj, liveValues) {
  if (!obj || typeof obj !== 'object') return { changed: false, obj };
  const out = { ...obj };
  let changed = false;
  for (const f of ANSWER_FIELDS) {
    if (!(f in out)) continue;              // only change a key that is present
    if (out[f] === null || out[f] === undefined) continue; // already gone
    if (liveValues === null) { out[f] = null; changed = true; }
    else {
      const liveVal = liveValues[f] === undefined ? null : liveValues[f];
      if (out[f] !== liveVal) { out[f] = null; changed = true; } // differs from live → earlier wording
    }
  }
  if (changed) out.erased = true;
  return { changed, obj: out };
}

// Load every change_event that stores an answer's text: direct events (link_id =
// linkId: answer_added / answer_edited / answer_removed) and nested ones
// (question_restored whose after.answers[] has an entry with this linkId). forUpdate
// locks them for the erase.
async function loadAnswerEvents(client, linkId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const direct = (await client.query(
    `SELECT id, kind, question_text, before, after, legal_removal_id, community_id, created_at
       FROM change_events WHERE link_id = $1 ORDER BY id${lock}`,
    [linkId]
  )).rows;
  const nested = (await client.query(
    `SELECT id, kind, before, after, legal_removal_id, community_id, created_at
       FROM change_events
      WHERE kind = 'question_restored' AND after @> $1::jsonb ORDER BY id${lock}`,
    [JSON.stringify({ answers: [{ linkId }] })]
  )).rows;
  return { direct, nested };
}

// Erase an answer's stored text from history (inside the caller's transaction).
// Returns { ok:false, status, code } on a refusal, else { ok:true, communityId,
// eventsChanged, storedAnswerDeleted, origUrl, origComment }.
async function eraseAnswer(client, { linkId, removedByUserId = null }) {
  const { direct, nested } = await loadAnswerEvents(client, linkId, true);
  if (direct.length === 0 && nested.length === 0) return { ok: false, status: 404, code: 'not_found' };

  let communityId = null;
  for (const r of [...direct, ...nested]) if (r.community_id != null) { communityId = r.community_id; break; }

  const liveRes = await client.query(
    `SELECT cl.id, cl.edge_id, cl.url, cl.title, cl.comment,
            to_char(cl.published_on,'YYYY-MM-DD') AS published_on, cl.publisher,
            cl.legal_hold AS link_legal, e.legal_hold AS edge_legal,
            c.legal_hold AS concept_legal, c.community_id
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE cl.id = $1 FOR UPDATE OF cl`,
    [linkId]
  );
  const live = liveRes.rows[0] || null;
  if (live && live.community_id != null) communityId = live.community_id;

  // The whole chain of the answer's edge (itself + every ancestor edge/concept), so a
  // legal removal ON A QUESTION ABOVE the answer is caught — a 'concept' removal stamps
  // only that concept's events, so neither the event check nor the link/edge flags see
  // it, and the answer must never be deleted for good in that case.
  const anyLegalEvent = [...direct, ...nested].some((r) => r.legal_removal_id != null);
  const linkLegal = !!(live && live.link_legal);
  const chain = live ? await changeDigest.edgeChainFlags(client, live.edge_id) : null;

  // Refusal: a covering event is stamped, the link is held, or any edge/concept in the
  // chain above it is held. Text under a legal removal may be needed for a counter-notice.
  if (anyLegalEvent || linkLegal || (chain && chain.anyLegalHold)) {
    return { ok: false, status: 409, code: 'legal_hold' };
  }

  // Mode:
  //   no live row               → null everything (nothing to delete)
  //   visible question          → earlier wording only
  //   a chain edge soft-deleted  → null everything AND delete the row (a restore must
  //                                not revive it)
  //   hidden for another reason  → the question is not removed; change nothing
  let liveValues = null, deleteRow = false;
  if (live) {
    if (chain && chain.visible) {
      liveValues = { url: live.url, title: live.title, comment: live.comment, publishedOn: live.published_on, publisher: live.publisher };
    } else if (chain && chain.anyDeleted) {
      deleteRow = true; // mode 'all' (liveValues stays null)
    } else {
      return { ok: false, status: 409, code: 'hidden_not_removed' };
    }
  }

  // Original url/comment (for copiesElsewhere), read before nulling.
  let origUrl = live ? live.url : null;
  let origComment = live ? live.comment : null;
  if (!origUrl) {
    for (const r of direct) {
      const src = (r.after && r.after.url) ? r.after : (r.before && r.before.url ? r.before : null);
      if (src) { origUrl = origUrl || src.url; if (origComment == null) origComment = src.comment ?? null; break; }
    }
  }

  // Plan + apply the per-event changes.
  const updates = [];
  for (const row of direct) {
    const nb = nullAnswerFields(row.before, liveValues);
    const na = nullAnswerFields(row.after, liveValues);
    if (nb.changed || na.changed) {
      updates.push({ id: row.id, before: nb.changed ? nb.obj : row.before, after: na.changed ? na.obj : row.after });
    }
  }
  for (const row of nested) {
    const after = row.after || {};
    const answers = Array.isArray(after.answers) ? after.answers : [];
    let changed = false;
    const newAnswers = answers.map((an) => {
      if (an && an.linkId === linkId) {
        const m = nullAnswerFields(an, liveValues);
        if (m.changed) { changed = true; return m.obj; }
      }
      return an;
    });
    if (changed) updates.push({ id: row.id, before: row.before, after: { ...after, answers: newAnswers } });
  }

  if (updates.length === 0 && !deleteRow) return { ok: false, status: 409, code: 'nothing_to_erase' };

  for (const u of updates) {
    await client.query(
      'UPDATE change_events SET before = $2::jsonb, after = $3::jsonb WHERE id = $1',
      [u.id, u.before == null ? null : JSON.stringify(u.before), u.after == null ? null : JSON.stringify(u.after)]
    );
  }

  // Row still stored under a removed question: delete it so a restore cannot bring it
  // back, logging the removal exactly like removeWebLink (hash only, no plaintext).
  if (deleteRow && live) {
    const del = await client.query(
      'DELETE FROM concept_links WHERE id = $1 RETURNING id, edge_id, url',
      [linkId]
    );
    if (del.rows.length) {
      const d = del.rows[0];
      const urlHash = crypto.createHash('sha256').update((d.url || '').toLowerCase()).digest('hex');
      await client.query(
        `INSERT INTO link_removal_log (removed_link_id, removed_by_user_id, original_edge_id, original_url_hash)
         VALUES ($1, $2, $3, $4)`,
        [d.id, removedByUserId, d.edge_id, urlHash]
      );
    }
  }

  return { ok: true, communityId, eventsChanged: updates.length, storedAnswerDeleted: deleteRow && !!live, origUrl, origComment };
}

// Erase a specific earlier wording of a question from history.
async function eraseQuestionWording(client, { conceptId, wording }) {
  const cres = await client.query(
    'SELECT id, name, community_id, legal_hold FROM concepts WHERE id = $1 FOR UPDATE',
    [conceptId]
  );
  if (cres.rows.length === 0) return { ok: false, status: 404, code: 'not_found' };
  const concept = cres.rows[0];
  if (concept.name === wording) return { ok: false, status: 409, code: 'current_wording' };

  const evs = (await client.query(
    `SELECT id, kind, question_text, before, after, legal_removal_id
       FROM change_events WHERE concept_id = $1 ORDER BY id FOR UPDATE`,
    [conceptId]
  )).rows;
  const matches = (r) =>
    r.question_text === wording ||
    (r.before && r.before.text === wording) ||
    (r.after && r.after.text === wording);
  const covering = evs.filter(matches);
  if (covering.length === 0) return { ok: false, status: 409, code: 'nothing_to_erase' };
  if (concept.legal_hold || covering.some((r) => r.legal_removal_id != null)) {
    return { ok: false, status: 409, code: 'legal_hold' };
  }

  const updates = [];
  for (const row of covering) {
    let qt = row.question_text, before = row.before, after = row.after, changed = false;
    if (row.question_text === wording) { qt = null; changed = true; }
    if (row.before && row.before.text === wording) { before = { ...row.before, text: null, erased: true }; changed = true; }
    if (row.after && row.after.text === wording) { after = { ...row.after, text: null, erased: true }; changed = true; }
    if (changed) updates.push({ id: row.id, questionText: qt, before, after });
  }
  if (updates.length === 0) return { ok: false, status: 409, code: 'nothing_to_erase' };

  for (const u of updates) {
    await client.query(
      'UPDATE change_events SET question_text = $2, before = $3::jsonb, after = $4::jsonb WHERE id = $1',
      [u.id, u.questionText, u.before == null ? null : JSON.stringify(u.before), u.after == null ? null : JSON.stringify(u.after)]
    );
  }
  // Phase 82a: erasing an earlier wording also erases any reason text in the SAME
  // community that contains that exact wording (a reason a person typed may quote the
  // question). Set those to '' (an erased reason, treated as "no reason" when shown);
  // leave already-empty or NULL reasons alone.
  await client.query(
    `UPDATE change_events
        SET reason = ''
      WHERE community_id = $1 AND reason IS NOT NULL AND reason <> '' AND position($2 IN reason) > 0`,
    [concept.community_id, wording]
  );
  return { ok: true, communityId: concept.community_id, eventsChanged: updates.length, storedAnswerDeleted: false };
}

// Phase 82a: erase a reason a person typed (grouping/moving a set of questions writes
// ONE reason across several events of one batch). Identified by (batchId, reasonText).
// Sets reason = '' on every event in that batch whose reason equals that text. Refuses
// under a legal removal, as the other erasers do. Runs inside the caller's transaction.
async function eraseChangeReason(client, { batchId, reasonText }) {
  const bres = await client.query('SELECT id, community_id FROM change_batches WHERE id = $1', [batchId]);
  if (bres.rows.length === 0) return { ok: false, status: 404, code: 'not_found' };
  const communityId = bres.rows[0].community_id;
  const evs = (await client.query(
    `SELECT id, legal_removal_id FROM change_events
      WHERE batch_id = $1 AND reason = $2 ORDER BY id FOR UPDATE`,
    [batchId, reasonText]
  )).rows;
  if (evs.length === 0) return { ok: false, status: 409, code: 'nothing_to_erase' };
  if (evs.some((r) => r.legal_removal_id != null)) return { ok: false, status: 409, code: 'legal_hold' };
  await client.query(
    `UPDATE change_events SET reason = '' WHERE batch_id = $1 AND reason = $2`,
    [batchId, reasonText]
  );
  return { ok: true, communityId, eventsChanged: evs.length, storedAnswerDeleted: false };
}

// Count the OTHER communities (not answers) that hold a visible answer with the same
// trimmed URL and the same comment — information for the admin ("N other communities
// have a copy"); those copies are never touched.
async function countCopiesElsewhere(client, { communityId, url, comment }) {
  if (!url) return 0;
  const r = await client.query(
    `SELECT cl.edge_id, c.community_id
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id IS DISTINCT FROM $1
        AND trim(cl.url) = trim($2)
        AND cl.comment IS NOT DISTINCT FROM $3
        AND cl.legal_hold = false`,
    [communityId, url, comment]
  );
  const communities = new Set();
  for (const row of r.rows) {
    const v = await changeDigest.isEdgeVisible(client, row.edge_id);
    if (v && v.visible) communities.add(row.community_id);
  }
  return communities.size;
}

// Search the history for text a user wrote that an admin could erase (removed
// answers, answers under a removed question, live answers with earlier values, and
// earlier question wordings). q (>= 3 chars; a whole number also matches an id) and
// username are both optional but the controller requires at least one. Returns at
// most 50 items, newest first, plus `more`.
async function searchHistory(client, { q = null, username = null }) {
  const qTrim = (q || '').trim();
  const qOk = qTrim.length >= 3;
  const qLower = qTrim.toLowerCase();
  const qNum = /^\d+$/.test(qTrim) ? parseInt(qTrim, 10) : null;

  let userId = null;
  if (username && username.trim()) {
    const u = await client.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1)', [username.trim()]);
    if (u.rows.length === 0) return { items: [], more: false };
    userId = u.rows[0].id;
  }

  // Community names (few rows; one map covers removed answers with no live row).
  const commMap = new Map();
  for (const c of (await client.query('SELECT id, name FROM communities')).rows) commMap.set(c.id, c.name);

  const items = [];

  // ---- Answers ----
  const answerEvents = (await client.query(
    `SELECT ce.id, ce.link_id, ce.kind, ce.question_text, ce.before, ce.after,
            ce.community_id, ce.legal_removal_id, ce.created_at,
            cb.user_id AS batch_user_id, ubu.username AS batch_username
       FROM change_events ce
       JOIN change_batches cb ON cb.id = ce.batch_id
       LEFT JOIN users ubu ON ubu.id = cb.user_id
      WHERE ce.link_id IS NOT NULL
      ORDER BY ce.id`
  )).rows;
  const byLink = new Map();
  for (const ev of answerEvents) {
    if (!byLink.has(ev.link_id)) byLink.set(ev.link_id, []);
    byLink.get(ev.link_id).push(ev);
  }
  const linkIds = [...byLink.keys()];
  const liveMap = new Map();
  if (linkIds.length) {
    const lr = (await client.query(
      `SELECT cl.id, cl.edge_id, cl.url, cl.title, cl.comment,
              to_char(cl.published_on,'YYYY-MM-DD') AS published_on, cl.publisher,
              cl.added_by, au.username AS added_by_username,
              cl.legal_hold AS link_legal, e.legal_hold AS edge_legal,
              c.legal_hold AS concept_legal, c.name AS question_text, c.community_id
         FROM concept_links cl
         JOIN edges e ON e.id = cl.edge_id
         JOIN concepts c ON c.id = e.child_id
         LEFT JOIN users au ON au.id = cl.added_by
        WHERE cl.id = ANY($1::int[])`,
      [linkIds]
    )).rows;
    for (const row of lr) liveMap.set(row.id, row);
  }

  // The answer copies carried inside question_restored payloads, indexed by linkId, so
  // earlierValues and the erase preview see the text stored there too.
  const nestedByLink = new Map();
  for (const r of (await client.query("SELECT after FROM change_events WHERE kind = 'question_restored'")).rows) {
    const answers = r.after && Array.isArray(r.after.answers) ? r.after.answers : [];
    for (const a of answers) {
      if (!a || a.linkId == null) continue;
      if (!nestedByLink.has(a.linkId)) nestedByLink.set(a.linkId, []);
      nestedByLink.get(a.linkId).push(a);
    }
  }

  for (const linkId of linkIds) {
    const evs = byLink.get(linkId);
    const live = liveMap.get(linkId) || null;
    const addedEv = evs.find((e) => e.kind === 'answer_added');
    const removedEv = evs.find((e) => e.kind === 'answer_removed');
    const communityId = live ? live.community_id : evs.find((e) => e.community_id != null)?.community_id ?? null;

    const liveVals = live ? { url: live.url, title: live.title, comment: live.comment, publishedOn: live.published_on, publisher: live.publisher } : null;
    const nested = nestedByLink.get(linkId) || [];
    const hasAnyText = [...evs.flatMap((ev) => [ev.before, ev.after]), ...nested].some((o) => o && ANSWER_FIELDS.some((f) => o[f] != null));

    // q / username filter (cheap, before any visibility query). q is matched against
    // every stored url/title/comment (earlier wording and nested payloads included)
    // AND the live values.
    if (qOk) {
      const hayParts = [live && live.url, live && live.title, live && live.comment];
      for (const o of [...evs.flatMap((ev) => [ev.before, ev.after]), ...nested]) if (o) for (const f of ['url', 'title', 'comment']) if (o[f]) hayParts.push(o[f]);
      const hay = hayParts.filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(qLower) && !(qNum != null && linkId === qNum)) continue;
    }
    if (userId != null) {
      const personIds = new Set(evs.map((e) => e.batch_user_id).filter((x) => x != null));
      if (live && live.added_by != null) personIds.add(live.added_by);
      if (!personIds.has(userId)) continue;
    }

    // Status + erasability. For a live row, the whole chain decides: visible → earlier
    // wording; held by a legal removal (link, or an edge/concept above it) → listed but
    // not erasable; a chain edge soft-deleted → under a removed question; hidden for
    // any other reason → left out (not erasable, the question is not removed).
    let status, chain = null;
    if (!live) {
      if (!hasAnyText) continue;            // already fully erased
      status = 'removed';
    } else {
      chain = await changeDigest.edgeChainFlags(client, live.edge_id);
      const legalInChain = !!(chain && chain.anyLegalHold) || !!live.link_legal || evs.some((e) => e.legal_removal_id != null);
      if (chain && chain.visible) {
        status = 'earlier_wording';
      } else if (legalInChain) {
        status = 'under_removed_question'; // onLegalHold true below → shown, no Erase button
      } else if (chain && chain.anyDeleted) {
        status = 'under_removed_question';
      } else {
        continue; // hidden for another reason — leave out
      }
    }
    const onLegalHold = evs.some((e) => e.legal_removal_id != null) || !!(live && live.link_legal) || !!(chain && chain.anyLegalHold);

    // Exactly what would be erased, so nothing goes unseen. earlier_wording: every
    // distinct stored value that differs from the live one; removed / under a removed
    // question: every distinct stored value (all of it is nulled).
    const distinct = { url: new Map(), title: new Map(), comment: new Map(), publishedOn: new Map(), publisher: new Map() };
    const consider = (o) => { if (o) for (const f of ANSWER_FIELDS) if (f in o && o[f] != null) distinct[f].set(o[f], true); };
    for (const ev of evs) { consider(ev.before); consider(ev.after); }
    for (const a of nested) consider(a);
    const earlierValues = [];
    for (const f of ANSWER_FIELDS) {
      for (const v of distinct[f].keys()) {
        if (status === 'earlier_wording') { if (v !== (liveVals ? (liveVals[f] ?? null) : null)) earlierValues.push({ field: f, value: v }); }
        else earlierValues.push({ field: f, value: v });
      }
    }
    if (status === 'earlier_wording' && earlierValues.length === 0) continue; // nothing to erase

    items.push({
      targetType: 'answer',
      linkId,
      conceptId: null,
      wording: null,
      communityName: commMap.get(communityId) || null,
      questionText: live ? live.question_text : (addedEv?.question_text ?? removedEv?.question_text ?? null),
      status,
      onLegalHold,
      earlierValues,
      wordingText: null,
      addedBy: (live && live.added_by_username) || addedEv?.batch_username || null,
      removedBy: removedEv?.batch_username || null,
      addedAt: addedEv?.created_at || evs[0].created_at || null,
      removedAt: removedEv?.created_at || null,
      sortAt: removedEv?.created_at || addedEv?.created_at || evs[evs.length - 1].created_at,
    });
  }

  // ---- Earlier question wordings ----
  const wordingEvents = (await client.query(
    `SELECT ce.id, ce.concept_id, ce.kind, ce.question_text, ce.before, ce.after,
            ce.legal_removal_id, ce.created_at,
            cb.user_id AS batch_user_id, ubu.username AS batch_username
       FROM change_events ce
       JOIN change_batches cb ON cb.id = ce.batch_id
       LEFT JOIN users ubu ON ubu.id = cb.user_id
      WHERE ce.concept_id IS NOT NULL
      ORDER BY ce.id`
  )).rows;
  const byConcept = new Map();
  for (const ev of wordingEvents) {
    if (!byConcept.has(ev.concept_id)) byConcept.set(ev.concept_id, []);
    byConcept.get(ev.concept_id).push(ev);
  }
  const conceptIds = [...byConcept.keys()];
  const conceptMap = new Map();
  if (conceptIds.length) {
    const cr = (await client.query(
      `SELECT c.id, c.name, c.legal_hold, c.community_id, c.created_by, cu.username AS created_by_username
         FROM concepts c LEFT JOIN users cu ON cu.id = c.created_by
        WHERE c.id = ANY($1::int[])`,
      [conceptIds]
    )).rows;
    for (const row of cr) conceptMap.set(row.id, row);
  }

  for (const conceptId of conceptIds) {
    const concept = conceptMap.get(conceptId);
    if (!concept) continue; // concept gone entirely
    const evs = byConcept.get(conceptId);
    // Distinct earlier wordings (non-null, not the current name), with their events.
    const wordingInfo = new Map(); // wording -> { events:Set, texts }
    for (const ev of evs) {
      const texts = new Set();
      if (ev.question_text != null) texts.add(ev.question_text);
      if (ev.before && ev.before.text != null) texts.add(ev.before.text);
      if (ev.after && ev.after.text != null) texts.add(ev.after.text);
      for (const t of texts) {
        if (t === concept.name) continue;
        if (!wordingInfo.has(t)) wordingInfo.set(t, []);
        wordingInfo.get(t).push(ev);
      }
    }
    for (const [wording, wevs] of wordingInfo) {
      if (qOk) {
        if (!wording.toLowerCase().includes(qLower) && !(qNum != null && conceptId === qNum)) continue;
      }
      if (userId != null) {
        const personIds = new Set(wevs.map((e) => e.batch_user_id).filter((x) => x != null));
        if (concept.created_by != null) personIds.add(concept.created_by);
        if (!personIds.has(userId)) continue;
      }
      const introduced = wevs.find((e) => e.after && e.after.text === wording);
      const replaced = wevs.find((e) => e.kind === 'question_reworded' && e.before && e.before.text === wording);
      const onLegalHold = concept.legal_hold || wevs.some((e) => e.legal_removal_id != null);
      items.push({
        targetType: 'question_wording',
        linkId: null,
        conceptId,
        wording,
        communityName: commMap.get(concept.community_id) || null,
        questionText: concept.name,
        status: 'earlier_wording',
        onLegalHold,
        earlierValues: null,
        wordingText: wording,
        addedBy: introduced?.batch_username || concept.created_by_username || null,
        removedBy: replaced?.batch_username || null,
        addedAt: introduced?.created_at || wevs[0].created_at || null,
        removedAt: replaced?.created_at || null,
        sortAt: replaced?.created_at || introduced?.created_at || wevs[wevs.length - 1].created_at,
      });
    }
  }

  // ---- Reasons a person typed (Phase 82a) ----
  // One typed reason spans several events of one batch (e.g. a move of many questions),
  // so a (batch, reason text) pair is a single search result.
  const reasonRows = (await client.query(
    `SELECT ce.batch_id, ce.reason, ce.community_id,
            MIN(ce.created_at) AS created_at,
            bool_or(ce.legal_removal_id IS NOT NULL) AS on_legal_hold,
            COUNT(*)::int AS event_count,
            cb.user_id AS batch_user_id, ubu.username AS batch_username
       FROM change_events ce
       JOIN change_batches cb ON cb.id = ce.batch_id
       LEFT JOIN users ubu ON ubu.id = cb.user_id
      WHERE ce.reason IS NOT NULL AND ce.reason <> '' AND cb.source = 'user'
      GROUP BY ce.batch_id, ce.reason, ce.community_id, cb.user_id, ubu.username
      ORDER BY MIN(ce.created_at) DESC`
  )).rows;
  for (const r of reasonRows) {
    if (qOk && !r.reason.toLowerCase().includes(qLower)) continue;
    if (userId != null && r.batch_user_id !== userId) continue;
    items.push({
      targetType: 'change_reason',
      linkId: null,
      conceptId: null,
      batchId: r.batch_id,
      wording: r.reason,
      communityName: commMap.get(r.community_id) || null,
      questionText: null,
      status: 'change_reason',
      onLegalHold: r.on_legal_hold,
      earlierValues: null,
      wordingText: r.reason,
      eventCount: r.event_count,
      addedBy: r.batch_username || null,
      removedBy: null,
      addedAt: r.created_at || null,
      removedAt: null,
      sortAt: r.created_at,
    });
  }

  items.sort((a, b) => new Date(b.sortAt) - new Date(a.sortAt));
  const more = items.length > 50;
  return { items: items.slice(0, 50).map(({ sortAt, ...rest }) => rest), more };
}

module.exports = {
  startBatch,
  tagLabelsForEdge,
  tagLabelsForLink,
  raisedByForEdge,
  restoredPayload,
  writeBaseline,
  markEventsForRemoval,
  clearEventsForRemoval,
  // Phase 81a
  eraseAnswer,
  eraseQuestionWording,
  countCopiesElsewhere,
  searchHistory,
  // Phase 82a
  eraseChangeReason,
};
