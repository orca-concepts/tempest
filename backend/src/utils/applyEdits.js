// Phase 86a: the locked write-and-record core of a rename and an answer edit, moved
// out of conceptsController.renameConcept and votesController.editWebLink so that
// three callers — those two controllers and the feedback "Accept" endpoint — share
// exactly one implementation. A change made by Accept can then never differ from the
// same change made by hand.
//
// Each function takes a client that is ALREADY inside the caller's transaction (the
// caller ran BEGIN and owns COMMIT/ROLLBACK and the connection). It locks the row
// FOR UPDATE, rechecks the legal hold inside the transaction, writes, and records one
// change_batches batch through utils/changeHistory.js in the same transaction. The
// batch action is passed by the caller ('rename' | 'edit_answer' | 'accept_feedback').
// Slow network work (Safe Browsing, OG title fetch) and the caller's fast-path
// validation (length, name clash, URL shape) stay OUTSIDE — exactly where they were.
//
// Returns { ok: true, batchId, ... } (batchId is null when nothing actually changed,
// Rule 4) or { ok: false, status, code, error } for the caller to send verbatim.

const changeHistory = require('./changeHistory');

// Rename a concept. `newName` must be trimmed and already length/clash-validated by
// the caller. Writes one question_reworded event per VISIBLE placement, all in one
// batch (Rule 6); a true no-op (same exact text) writes nothing.
// change_events.path = graph_path || child_id (root-to-this-question inclusive).
async function applyRename(client, { conceptId, communityId, newName, userId, action }) {
  const curRow = await client.query('SELECT name, legal_hold FROM concepts WHERE id = $1 FOR UPDATE', [conceptId]);
  if (curRow.rows.length === 0) {
    return { ok: false, status: 404, error: 'Concept not found' };
  }
  const cur = curRow.rows[0];
  if (cur.legal_hold) {
    return { ok: false, status: 403, code: 'legal_hold', error: 'This question has been held for legal reasons and cannot be renamed.' };
  }
  const nameChanged = cur.name !== newName;
  const updated = await client.query(
    'UPDATE concepts SET name = $1 WHERE id = $2 RETURNING id, name',
    [newName, conceptId]
  );
  let batchId = null;
  if (nameChanged) {
    const placements = await client.query(
      `SELECT id AS edge_id, graph_path, child_id FROM edges
        WHERE child_id = $1 AND is_hidden = false AND deleted_at IS NULL`,
      [conceptId]
    );
    const rec = changeHistory.startBatch(client, { communityId, userId, source: 'user', action });
    for (const p of placements.rows) {
      const path = [...(p.graph_path || []), p.child_id];
      rec.add({
        kind: 'question_reworded', conceptId, edgeId: p.edge_id, path,
        questionText: newName, before: { text: cur.name }, after: { text: newName },
      });
    }
    batchId = await rec.flush();
  }
  return { ok: true, batchId, nameChanged, before: cur.name, after: updated.rows[0].name, concept: updated.rows[0] };
}

// Edit an answer. `provided` carries only the fields to apply, each already resolved
// (Safe Browsing and any OG fetch done by the caller): e.g. { url: newUrl, comment:
// newComment }. A key's PRESENCE means "set this field"; fields not present follow the
// locked row, so a concurrent edit of another field is preserved. before/after record
// the changed fields only; a no-op writes no event.
async function applyAnswerEdit(client, { linkId, communityId, userId, action, provided }) {
  const curRes = await client.query(
    `SELECT edge_id, url, title, comment, legal_hold,
            to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher
       FROM concept_links WHERE id = $1 FOR UPDATE`,
    [linkId]
  );
  if (curRes.rows.length === 0) {
    return { ok: false, status: 404, error: 'Answer not found' };
  }
  const cur = curRes.rows[0];
  if (cur.legal_hold) {
    return { ok: false, status: 403, code: 'legal_hold', error: 'This answer is held for legal reasons and cannot be edited.' };
  }

  const has = (k) => Object.prototype.hasOwnProperty.call(provided, k);
  const finalUrl = has('url') ? provided.url : cur.url;
  const finalTitle = has('title') ? provided.title : cur.title;
  const finalComment = has('comment') ? provided.comment : cur.comment;
  const finalPublishedOn = has('publishedOn') ? provided.publishedOn : cur.published_on;
  const finalPublisher = has('publisher') ? provided.publisher : cur.publisher;

  const beforeFields = {};
  const afterFields = {};
  if (finalUrl !== cur.url) { beforeFields.url = cur.url; afterFields.url = finalUrl; }
  if (finalTitle !== cur.title) { beforeFields.title = cur.title; afterFields.title = finalTitle; }
  if ((finalComment || null) !== (cur.comment || null)) { beforeFields.comment = cur.comment; afterFields.comment = finalComment; }
  if (finalPublishedOn !== cur.published_on) { beforeFields.publishedOn = cur.published_on; afterFields.publishedOn = finalPublishedOn; }
  if ((finalPublisher || null) !== (cur.publisher || null)) { beforeFields.publisher = cur.publisher; afterFields.publisher = finalPublisher; }
  const anyChange = Object.keys(afterFields).length > 0;

  const updated = await client.query(
    `UPDATE concept_links
        SET url = $2, title = $3, comment = $4, published_on = $5, publisher = $6, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING id, edge_id, url, title, comment, updated_at,
                to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher`,
    [linkId, finalUrl, finalTitle, finalComment, finalPublishedOn, finalPublisher]
  );
  let batchId = null;
  if (anyChange) {
    const eRow = (await client.query(
      'SELECT e.graph_path, e.child_id, c.name FROM edges e JOIN concepts c ON c.id = e.child_id WHERE e.id = $1',
      [cur.edge_id]
    )).rows[0];
    const rec = changeHistory.startBatch(client, { communityId, userId, source: 'user', action });
    rec.add({
      kind: 'answer_edited', conceptId: eRow.child_id, edgeId: cur.edge_id, linkId,
      path: [...(eRow.graph_path || []), eRow.child_id], questionText: eRow.name,
      before: beforeFields, after: afterFields,
    });
    batchId = await rec.flush();
  }
  return { ok: true, batchId, changed: anyChange, row: updated.rows[0], beforeFields, afterFields };
}

// Phase 86b: the locked write-and-record core of ADDING content — one answer, one
// child question, one root question — moved out of votesController.addWebLink and
// conceptsController.createChildConcept/createRootConcept. The three endpoints call
// these (and behave exactly as before, in open communities too); the feedback
// "Accept" endpoint calls them too, so a branch of questions and answers it adds all
// lands in ONE change_batches batch.
//
// Each takes a `recorder` (from changeHistory.startBatch) which may be null: when
// non-null AND the community is curated, the add's change event is pushed onto it
// (the CALLER flushes, so several adds share one batch). An open-community add passes
// recorder = null and relies on the auto-upvote instead. These NEVER flush and never
// BEGIN/COMMIT — the caller owns the transaction and the recorder's lifecycle.
// change_events.path = graph_path || child_id (root-to-this-question inclusive).

// Add one answer (concept_link) to an edge. In open communities the adder's upvote
// is written and nothing is recorded; in curated communities no vote is written and
// (when `recorder` is given) an answer_added event is pushed. Returns { row }.
async function applyAddAnswer(client, recorder, { edgeId, isCurated, userId, url, title, comment, publishedOn, publisher }) {
  const result = await client.query(
    `INSERT INTO concept_links (edge_id, url, title, added_by, comment, published_on, publisher)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, edge_id, url, title, added_by, created_at, comment, updated_at,
               to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher`,
    [edgeId, url, title, userId, comment, publishedOn, publisher]
  );
  const row = result.rows[0];
  // Auto-upvote the adder's own link — but NOT in curated communities, where links
  // are answers and voting is disabled entirely (mirrors addWebLink exactly).
  if (!isCurated) {
    await client.query(
      `INSERT INTO concept_link_votes (user_id, concept_link_id)
       VALUES ($1, $2) ON CONFLICT (user_id, concept_link_id) DO NOTHING`,
      [userId, row.id]
    );
  }
  if (isCurated && recorder) {
    const eRow = (await client.query(
      'SELECT e.graph_path, e.child_id, c.name FROM edges e JOIN concepts c ON c.id = e.child_id WHERE e.id = $1',
      [edgeId]
    )).rows[0];
    // Rule 7: a new answer carries its (empty) tags in the added event.
    recorder.add({
      kind: 'answer_added', conceptId: eRow.child_id, edgeId, linkId: row.id,
      path: [...(eRow.graph_path || []), eRow.child_id], questionText: eRow.name,
      after: { url: row.url, title: row.title, comment: row.comment, publishedOn: row.published_on, publisher: row.publisher, tags: [] },
    });
  }
  return { row };
}

// Create (or restore, or reuse-check) a child question edge. `graphPath` is the FULL
// root-to-parent path (already includes `parentId` as its last element), exactly as
// createChildConcept builds it. Returns a discriminated result the caller shapes into
// its response:
//   { ok:false, status, code?, error }                     — refused
//   { ok:true, restored:true,  concept, edge }             — a soft-deleted edge revived
//   { ok:true, restored:false, concept, edge }             — a new edge
async function applyCreateChild(client, recorder, { name, parentId, graphPath, attributeId, communityId, isCurated, userId }) {
  let conceptResult = await client.query(
    'SELECT * FROM concepts WHERE LOWER(name) = LOWER($1) AND community_id = $2',
    [name, communityId]
  );
  let conceptId;
  if (conceptResult.rows.length > 0) {
    conceptId = conceptResult.rows[0].id;
    if (conceptResult.rows[0].legal_hold) {
      return { ok: false, status: 409, code: 'legal_hold', error: 'A question with that name is held for legal reasons.' };
    }
    if (graphPath.includes(conceptId)) {
      return { ok: false, status: 400, error: 'Cannot add concept: would create a cycle in the graph' };
    }
  } else {
    conceptResult = await client.query(
      'INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING *',
      [name, userId, communityId]
    );
    conceptId = conceptResult.rows[0].id;
  }

  const existingEdge = await client.query(
    'SELECT * FROM edges WHERE parent_id = $1 AND child_id = $2 AND graph_path = $3 AND attribute_id = $4',
    [parentId, conceptId, graphPath, attributeId]
  );
  if (existingEdge.rows.length > 0) {
    if (existingEdge.rows[0].deleted_at) {
      const restored = await client.query(
        `UPDATE edges SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false
           WHERE id = $1 RETURNING *`,
        [existingEdge.rows[0].id]
      );
      if (isCurated && recorder) {
        const payload = await changeHistory.restoredPayload(client, existingEdge.rows[0].id, conceptId);
        recorder.add({ kind: 'question_restored', conceptId, edgeId: existingEdge.rows[0].id, path: [...graphPath, conceptId], questionText: conceptResult.rows[0].name, after: payload });
      }
      return { ok: true, restored: true, concept: conceptResult.rows[0], edge: restored.rows[0] };
    }
    if (existingEdge.rows[0].is_hidden) {
      return { ok: false, status: 409, error: 'This concept exists but has been hidden by the community' };
    }
    return { ok: false, status: 400, error: 'This concept with this attribute is already a child in this context' };
  }

  const edgeResult = await client.query(
    'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [parentId, conceptId, graphPath, attributeId, userId]
  );
  if (isCurated && recorder) {
    const qText = conceptResult.rows[0].name;
    recorder.add({ kind: 'question_added', conceptId, edgeId: edgeResult.rows[0].id, path: [...graphPath, conceptId], questionText: qText, after: { text: qText, tags: [], raisedBy: [] } });
  }
  return { ok: true, restored: false, concept: conceptResult.rows[0], edge: edgeResult.rows[0] };
}

// Create (or restore, or reuse-check) a root question edge. Returns:
//   { ok:false, status, code?, error }
//   { ok:true, restored:true,  concept }       — a soft-deleted root edge revived
//   { ok:true, restored:false, concept, edge } — a new root edge
async function applyCreateRoot(client, recorder, { name, attributeId, communityId, isCurated, userId }) {
  const existingConcept = await client.query(
    'SELECT id, name, legal_hold FROM concepts WHERE LOWER(name) = LOWER($1) AND community_id = $2',
    [name, communityId]
  );
  let conceptId;
  let conceptRow;
  if (existingConcept.rows.length > 0) {
    conceptId = existingConcept.rows[0].id;
    conceptRow = existingConcept.rows[0];
    if (existingConcept.rows[0].legal_hold) {
      return { ok: false, status: 409, code: 'legal_hold', error: 'A question with that name is held for legal reasons.' };
    }
    const existingRootEdge = await client.query(
      'SELECT id, deleted_at FROM edges WHERE parent_id IS NULL AND child_id = $1 AND attribute_id = $2',
      [conceptId, attributeId]
    );
    if (existingRootEdge.rows.length > 0) {
      if (existingRootEdge.rows[0].deleted_at) {
        const restored = await client.query(
          `UPDATE edges SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false
             WHERE id = $1 RETURNING *`,
          [existingRootEdge.rows[0].id]
        );
        if (isCurated && recorder) {
          const payload = await changeHistory.restoredPayload(client, existingRootEdge.rows[0].id, conceptId);
          recorder.add({ kind: 'question_restored', conceptId, edgeId: existingRootEdge.rows[0].id, path: [conceptId], questionText: conceptRow.name, after: payload });
        }
        return { ok: true, restored: true, concept: conceptRow, edge: restored.rows[0] };
      }
      return { ok: false, status: 400, error: 'A root concept with this name and attribute already exists' };
    }
  } else {
    const result = await client.query(
      'INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING *',
      [name, userId, communityId]
    );
    conceptId = result.rows[0].id;
    conceptRow = result.rows[0];
  }

  const rootEdgeInsert = await client.query(
    "INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES (NULL, $1, '{}', $2, $3) RETURNING *",
    [conceptId, attributeId, userId]
  );
  if (isCurated && recorder) {
    recorder.add({ kind: 'question_added', conceptId, edgeId: rootEdgeInsert.rows[0].id, path: [conceptId], questionText: conceptRow.name, after: { text: conceptRow.name, tags: [], raisedBy: [] } });
  }
  return { ok: true, restored: false, concept: conceptRow, edge: rootEdgeInsert.rows[0] };
}

module.exports = { applyRename, applyAnswerEdit, applyAddAnswer, applyCreateChild, applyCreateRoot };
