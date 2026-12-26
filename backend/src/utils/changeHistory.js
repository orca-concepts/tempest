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
          rows.push(`($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}::int[], $${p++}, $${p++}::jsonb, $${p++}::jsonb)`);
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
            e.after === undefined || e.after === null ? null : JSON.stringify(e.after)
          );
        }
        await client.query(
          `INSERT INTO change_events
             (batch_id, community_id, kind, concept_id, edge_id, link_id, path, question_text, before, after)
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

module.exports = {
  startBatch,
  tagLabelsForEdge,
  tagLabelsForLink,
  raisedByForEdge,
  restoredPayload,
  writeBaseline,
  markEventsForRemoval,
  clearEventsForRemoval,
};
