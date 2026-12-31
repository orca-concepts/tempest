// Phase 85d: read helper for "approaches in color" (curated communities only). The
// importer stores approach_sets / approaches / approach_questions (85a); this reads
// what a question's page should show for its sub-questions. Reading only — nothing
// here writes.
//
// What counts "on this page": the set whose edge_id is the page's own edge. A member
// question counts only when its edge is visible (edgeVisibleSql) AND still a direct
// child of this page (same parent_id + graph_path) — a question moved or grouped away
// loses its colour here. Papers/newest fold in each member's own + descendant answers
// (same rule as descendantLinkCount), so an approach with one question shows that
// card's numbers. A page without approaches runs ONE query; a page with them at most
// three, however many questions it has.
const pool = require('../config/database');
const { edgeVisibleSql } = require('./samePaperReads');

// loadPageApproaches(edgeId, communityId) → null, or
//   { kind, choice, items: [{ id, name, description, color, edgeIds, papers, newest }] }
// ordered by the file's position. null when the page has no set or fewer than two
// approaches still have a question on this page.
async function loadPageApproaches(edgeId, communityId) {
  // Query 1: the set, its page edge (for the children path), and its approaches.
  const setRes = await pool.query(
    `SELECT s.id AS set_id, s.kind, s.choice,
            pe.child_id AS page_concept_id, pe.graph_path AS page_path,
            ap.id AS approach_id, ap.external_id, ap.name, ap.description, ap.position, ap.color
       FROM approach_sets s
       JOIN edges pe ON pe.id = s.edge_id
       JOIN approaches ap ON ap.set_id = s.id
      WHERE s.edge_id = $1
      ORDER BY ap.position, ap.id`,
    [edgeId]
  );
  if (setRes.rows.length === 0) return null;

  const first = setRes.rows[0];
  const setId = first.set_id;
  const kind = first.kind;
  const choice = first.choice;
  const pageConceptId = first.page_concept_id;
  const pagePath = (first.page_path || []).map(Number);
  // The page's children carry graph_path = page_path || page concept id (AD #137).
  const childrenPath = [...pagePath, pageConceptId];
  const L = childrenPath.length;
  const marker = L + 1;

  const approaches = setRes.rows.map((r) => ({
    approachId: r.approach_id,
    id: r.external_id,
    name: r.name,
    description: r.description,
    color: r.color,
  }));

  // Query 2: member edges still children of this page and visible.
  const memRes = await pool.query(
    `SELECT aq.approach_id, e.id AS edge_id, e.child_id AS concept_id
       FROM approach_questions aq
       JOIN approaches ap ON ap.id = aq.approach_id AND ap.set_id = $1
       JOIN edges e ON e.id = aq.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE e.parent_id = $2 AND e.graph_path = $3::int[]
        AND ${edgeVisibleSql('e', 'c')}`,
    [setId, pageConceptId, childrenPath]
  );
  const edgesByApproach = new Map(); // approachId → [edgeId]
  const conceptsByApproach = new Map(); // approachId → Set(conceptId)
  const memberConceptIds = new Set();
  for (const r of memRes.rows) {
    memberConceptIds.add(r.concept_id);
    if (!edgesByApproach.has(r.approach_id)) edgesByApproach.set(r.approach_id, []);
    edgesByApproach.get(r.approach_id).push(r.edge_id);
    if (!conceptsByApproach.has(r.approach_id)) conceptsByApproach.set(r.approach_id, new Set());
    conceptsByApproach.get(r.approach_id).add(r.concept_id);
  }

  // Query 3 (only when there are members): distinct trimmed paper URLs and the newest
  // publication date for each member's own edge + path-scoped descendants, keyed by the
  // direct-child concept (COALESCE(graph_path[marker], child_id)) — the same shape as
  // descendantLinkCount. Legal-held links and hidden/deleted edges are excluded.
  const urlsByConcept = new Map();
  const dateByConcept = new Map();
  if (memberConceptIds.size > 0) {
    const descRes = await pool.query(
      `SELECT COALESCE(e.graph_path[${marker}], e.child_id) AS cid,
              array_agg(DISTINCT btrim(cl.url)) AS urls,
              to_char(MAX(cl.published_on), 'YYYY-MM-DD') AS newest
         FROM edges e
         JOIN concept_links cl ON cl.edge_id = e.id AND cl.legal_hold = false
        WHERE e.graph_path[1:${L}] = $1::int[]
          AND e.is_hidden = false AND e.deleted_at IS NULL
          AND COALESCE(e.graph_path[${marker}], e.child_id) = ANY($2::int[])
        GROUP BY COALESCE(e.graph_path[${marker}], e.child_id)`,
      [childrenPath, [...memberConceptIds]]
    );
    for (const r of descRes.rows) {
      urlsByConcept.set(r.cid, r.urls || []);
      dateByConcept.set(r.cid, r.newest);
    }
  }

  const items = [];
  for (const ap of approaches) {
    const conceptSet = conceptsByApproach.get(ap.approachId);
    if (!conceptSet || conceptSet.size === 0) continue; // no question left on the page
    const urlUnion = new Set();
    let newest = null;
    for (const cid of conceptSet) {
      for (const u of (urlsByConcept.get(cid) || [])) if (u) urlUnion.add(u);
      const d = dateByConcept.get(cid);
      if (d && (!newest || d > newest)) newest = d;
    }
    items.push({
      id: ap.id,
      name: ap.name,
      description: ap.description,
      color: ap.color,
      edgeIds: edgesByApproach.get(ap.approachId) || [],
      papers: urlUnion.size,
      newest,
    });
  }
  if (items.length < 2) return null;
  return { kind, choice, items };
}

module.exports = { loadPageApproaches };
