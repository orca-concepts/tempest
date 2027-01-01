// Phase 90a: what people changed in a curated community since the last import of one
// source: the full difference between what that import set (import_map) and what stands
// here now. It is not a log, and nothing has to be confirmed: a change leaves the list
// by itself once an import carries it.
//
// A question is named { id } when this source knows it, and { orca } (its edge id)
// when it does not. Nothing that is removed, hidden or legally held comes with its
// text, and no person is named. Four queries whatever the size, joined here and not in
// SQL: joins over import_map took 3 seconds while the tables had no fresh statistics.
//
// "Reworded", "moved" and "edited" mean here exactly what the importer calls changed in
// Orca (importController.js). Change both together.
const { edgeVisibleSql, answerVisibleSql } = require('./samePaperReads');
const { answerHash } = require('./answerHash');

// Every placement in the community, with `here`: whether it can be seen now. A question
// beneath one that is removed, hidden or legally held cannot, even when its own row is
// untouched (a legal removal does not mark the rows beneath it). `above` is the
// placement it stands under, null at the top level.
// `db` is the pool or a transaction's client; the importer uses this for "No longer in
// the source", so both agree on what is gone.
async function loadPlacements(db, communityId) {
  const edges = (await db.query(
    `SELECT e.id, e.parent_id, e.child_id, e.graph_path, c.name, (${edgeVisibleSql('e', 'c')}) AS visible
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1 ORDER BY e.id`, [communityId])).rows;
  const byPlace = new Map();
  for (const e of edges) {
    const key = `${e.child_id}|${(e.graph_path || []).join(',')}`;
    if (!byPlace.has(key) || (e.visible && !byPlace.get(key).visible)) byPlace.set(key, e);
  }
  // Shallow first, so that the placement above is settled before those beneath it.
  const depth = (e) => (e.graph_path || []).length;
  for (const e of [...edges].sort((a, b) => depth(a) - depth(b))) {
    // graph_path ends with the parent, so the parent's own path is all but the last.
    e.above = e.parent_id == null ? null
      : byPlace.get(`${e.parent_id}|${(e.graph_path || []).slice(0, -1).join(',')}`) || null;
    e.here = e.visible && (e.parent_id == null || !!(e.above && e.above.here));
  }
  return edges;
}

// The question an answer without a row here belonged to. The import records it as
// imported_parent; a copied community does not get that for what was not copied, so
// there the answer's id says it ("<question id>:<paper id>", see IMPORT_FORMAT.md): the
// longest question id of this source that the answer's id begins with.
function questionOfAnswer(m, knownQuestions) {
  if (m.imported_parent != null) return m.imported_parent;
  for (let i = m.external_id.lastIndexOf(':'); i > 0; i = m.external_id.lastIndexOf(':', i - 1)) {
    const id = m.external_id.slice(0, i);
    if (knownQuestions.has(id)) return id;
  }
  return null;
}

// community: { id }. Returns the answer of GET /:slug/edits, or null when nothing was
// imported into this community from this source.
async function readOwnerEdits(pool, community, sourceKey) {
  const src = (await pool.query(
    `SELECT s.id, s.source_key, r.export_id, r.update_number, to_char(r.created_at, 'YYYY-MM-DD') AS imported_on
       FROM import_sources s
       LEFT JOIN LATERAL (SELECT export_id, update_number, created_at FROM import_runs
                           WHERE source_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1) r ON true
      WHERE s.community_id = $1 AND s.source_key = $2`, [community.id, sourceKey])).rows[0];
  if (!src) return null;

  const map = (await pool.query(
    `SELECT kind, external_id, edge_id, link_id, imported_text, imported_parent, imported_hash
       FROM import_map WHERE source_id = $1 AND kind IN ('question', 'answer') ORDER BY external_id`, [src.id])).rows;
  const byEdge = new Map(); const byLink = new Map(); const knownQuestions = new Set();
  for (const m of map) {
    if (m.kind === 'question') {
      knownQuestions.add(m.external_id);
      if (m.edge_id != null) byEdge.set(m.edge_id, m);
    } else if (m.link_id != null) byLink.set(m.link_id, m);
  }

  // ── Questions
  const edges = await loadPlacements(pool, community.id);
  const hereById = new Map();
  for (const e of edges) if (e.here) hereById.set(e.id, e);
  const ref = (e) => (byEdge.has(e.id) ? { id: byEdge.get(e.id).external_id } : { orca: e.id });

  const questions = { reworded: [], moved: [], removed: [], added: [] };
  for (const m of map) if (m.kind === 'question' && m.edge_id == null) questions.removed.push({ id: m.external_id });
  for (const e of edges) {
    if (!e.here) { questions.removed.push(ref(e)); continue; }
    const m = byEdge.get(e.id);
    const parent = e.above && ref(e.above);
    if (!m) { questions.added.push({ orca: e.id, text: e.name, parent }); continue; }
    if (m.imported_text == null) continue; // a copied row without a recorded version
    if (e.name !== m.imported_text) questions.reworded.push({ id: m.external_id, text: e.name });
    const sameParent = parent ? parent.id === m.imported_parent : m.imported_parent == null;
    if (!sameParent) questions.moved.push({ id: m.external_id, parent });
  }
  const removedIds = new Set(questions.removed.map((r) => r.id).filter((id) => id != null));

  // ── Answers
  const links = (await pool.query(
    `SELECT cl.id, cl.edge_id, cl.url, cl.title, cl.comment, to_char(cl.published_on, 'YYYY-MM-DD') AS published_on,
            cl.publisher, (${answerVisibleSql('cl', 'e', 'c')}) AS visible
       FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1 ORDER BY cl.id`, [community.id])).rows;

  const answers = { edited: [], removed: [], added: [] };
  for (const m of map) {
    if (m.kind !== 'answer' || m.link_id != null) continue;
    if (removedIds.has(questionOfAnswer(m, knownQuestions))) continue; // gone with its question, listed above
    answers.removed.push({ id: m.external_id });
  }
  for (const l of links) {
    const e = hereById.get(l.edge_id);
    if (!e) continue; // gone with its question, listed above
    const m = byLink.get(l.id);
    if (!l.visible) { if (m) answers.removed.push({ id: m.external_id }); continue; }
    const item = {
      question: ref(e), url: l.url, title: l.title, published_on: l.published_on, publisher: l.publisher, text: l.comment,
    };
    if (!m) answers.added.push({ orca: l.id, ...item });
    else if (m.imported_hash != null
      && answerHash({ url: l.url, title: l.title, date: l.published_on, comment: l.comment }) !== m.imported_hash) {
      answers.edited.push({ id: m.external_id, ...item });
    }
  }

  return {
    format: 'orca-edits/1',
    source_key: src.source_key,
    // null in a copied community until its first own import.
    last_import: src.imported_on
      ? { export_id: src.export_id, update_number: src.update_number, imported_on: src.imported_on }
      : null,
    questions,
    answers,
  };
}

module.exports = { readOwnerEdits, loadPlacements };
