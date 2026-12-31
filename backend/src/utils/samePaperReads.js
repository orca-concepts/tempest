// Phase 83b: "This paper answers N other questions here" — read helpers for the
// same-paper count and list (curated communities only). A paper is matched by its
// answer URL, trimmed, exact match (as raised-by does). "Other" excludes the
// answer's own question (its edge). The count and the list share one "visible"
// rule: the answer, its edge (placement) and its question are not hidden, deleted
// or legally held. Callers decide whether to call these — open communities omit
// same-paper entirely.
//
// Phase 85b: the visibility rule is exported so the "links inside the graph" reads
// (graphLinkReads.js) use the SAME predicate for both ends of every link — a count
// can never differ from the list it opens. The same-paper row shaping/sorting is
// also exported (shapeQuestionRows), reused by the named-work and drawn-from lists.
const pool = require('../config/database');
const { namesForIds } = require('./legalVisibility');

// The shared visibility predicate builders. A "question end" (an edge) is visible
// when its edge and concept are not hidden/deleted/held; an "answer end" (a link)
// adds the link's own legal_hold. Keeping these in one place guarantees every count
// and every list it opens use identical rules.
function edgeVisibleSql(e, c) {
  return `${e}.is_hidden = false AND ${e}.deleted_at IS NULL AND ${e}.legal_hold = false
     AND ${c}.legal_hold = false`;
}
function answerVisibleSql(cl, e, c) {
  return `${cl}.legal_hold = false AND ${edgeVisibleSql(e, c)}`;
}
// Back-compat: the original same-paper predicate over concept_links cl / edges e /
// concepts c.
const VISIBLE = answerVisibleSql('cl', 'e', 'c');

// linkId -> count of OTHER visible questions in the community whose answer URL
// (trimmed) equals this answer's URL. One query for all answers on the page.
async function loadSamePaperCounts(linkIds, communityId) {
  const byLink = new Map();
  if (!linkIds || linkIds.length === 0) return byLink;
  const res = await pool.query(
    `SELECT t.id AS link_id, COUNT(DISTINCT e.id)::int AS n
       FROM concept_links t
       JOIN edges te ON te.id = t.edge_id
       JOIN concept_links cl ON btrim(cl.url) = btrim(t.url)
       JOIN edges e ON e.id = cl.edge_id AND e.id <> te.id
       JOIN concepts c ON c.id = e.child_id
      WHERE t.id = ANY($1::int[])
        AND c.community_id = $2
        AND ${VISIBLE}
      GROUP BY t.id`,
    [linkIds, communityId]
  );
  for (const r of res.rows) byLink.set(r.link_id, r.n);
  return byLink;
}

// The other visible questions with the same paper URL, one row per question
// (edge). linkId on each row is an answer on that question with the URL (the
// oldest), for opening it. Excludes the answer's own edge. Names/paths only; the
// controller resolves parentName and sorting. Same VISIBLE rule as the count, so
// the row count equals loadSamePaperCounts for the same answer.
async function loadSamePaperQuestions(targetUrl, targetEdgeId, communityId) {
  const res = await pool.query(
    `SELECT e.id AS edge_id, e.child_id AS concept_id, e.graph_path, c.name,
            (array_agg(cl.id ORDER BY cl.created_at ASC, cl.id ASC))[1] AS link_id
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE btrim(cl.url) = btrim($1)
        AND e.id <> $2
        AND c.community_id = $3
        AND ${VISIBLE}
      GROUP BY e.id, e.child_id, e.graph_path, c.name`,
    [targetUrl, targetEdgeId, communityId]
  );
  return res.rows;
}

// Phase 85b: shape raw question rows into the client shape used by same-paper,
// named-work and drawn-from lists. Each input row carries { link_id (an answer to
// scroll to, or null), edge_id, concept_id, graph_path, name }. parentName is the
// row's direct-parent name, legal-safe via namesForIds; sameParent compares that
// parent to targetParent (the page's own question's parent). sort: true applies the
// same-paper ordering (same parent first, then by path); false keeps the input
// order (drawn-from's stored order). Returns the shaped array (callers slice to 50).
async function shapeQuestionRows(rows, targetParent, { sort = true } = {}) {
  const parentIds = rows
    .map((r) => (r.graph_path && r.graph_path.length ? r.graph_path[r.graph_path.length - 1] : null))
    .filter((n) => n != null);
  const nameMap = await namesForIds(parentIds);
  const questions = rows.map((r) => {
    const gp = (r.graph_path || []).map(Number);
    const parentId = gp.length ? gp[gp.length - 1] : null;
    return {
      linkId: r.link_id != null ? r.link_id : null,
      edgeId: r.edge_id,
      conceptId: r.concept_id,
      name: r.name,
      graphPath: gp,
      parentName: parentId != null ? (nameMap.get(parentId) || null) : null,
      // sameParent drives the "on this page" line on the client.
      sameParent: parentId === targetParent,
    };
  });
  if (sort) {
    questions.sort((a, b) => {
      const sa = a.sameParent ? 0 : 1;
      const sb = b.sameParent ? 0 : 1;
      if (sa !== sb) return sa - sb;
      const pa = a.graphPath, pb = b.graphPath;
      const n = Math.min(pa.length, pb.length);
      for (let i = 0; i < n; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
      return pa.length - pb.length;
    });
  }
  return questions;
}

module.exports = {
  loadSamePaperCounts,
  loadSamePaperQuestions,
  shapeQuestionRows,
  VISIBLE,
  edgeVisibleSql,
  answerVisibleSql,
};
