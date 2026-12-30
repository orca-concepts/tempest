// Phase 83b: "This paper answers N other questions here" — read helpers for the
// same-paper count and list (curated communities only). A paper is matched by its
// answer URL, trimmed, exact match (as raised-by does). "Other" excludes the
// answer's own question (its edge). The count and the list share one "visible"
// rule: the answer, its edge (placement) and its question are not hidden, deleted
// or legally held. Callers decide whether to call these — open communities omit
// same-paper entirely.
const pool = require('../config/database');

// The shared visibility predicate over concept_links cl / edges e / concepts c.
// Keeping it in one string guarantees the count and the list can never disagree.
const VISIBLE =
  `cl.legal_hold = false
     AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
     AND c.legal_hold = false`;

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

module.exports = { loadSamePaperCounts, loadSamePaperQuestions };
