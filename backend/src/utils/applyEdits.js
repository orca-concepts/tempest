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

module.exports = { applyRename, applyAnswerEdit };
