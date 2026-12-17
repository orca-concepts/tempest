// Phase 74b: shared helpers for attaching tag value ids to read-path responses.
// Curated communities only — callers decide whether to call these (open
// communities omit tagValueIds entirely). One query each, no N+1. Returns a Map
// keyed by edge id / link id to an array of tag value ids (ordered by value id
// for determinism; the frontend resolves ids against the community group list).
const pool = require('../config/database');

async function loadEdgeTagValueIds(edgeIds) {
  const byEdge = new Map();
  if (!edgeIds || edgeIds.length === 0) return byEdge;
  const r = await pool.query(
    `SELECT edge_id, value_id FROM edge_tags
      WHERE edge_id = ANY($1::int[])
      ORDER BY edge_id, value_id`,
    [edgeIds]
  );
  for (const row of r.rows) {
    if (!byEdge.has(row.edge_id)) byEdge.set(row.edge_id, []);
    byEdge.get(row.edge_id).push(row.value_id);
  }
  return byEdge;
}

async function loadLinkTagValueIds(linkIds) {
  const byLink = new Map();
  if (!linkIds || linkIds.length === 0) return byLink;
  const r = await pool.query(
    `SELECT link_id, value_id FROM link_tags
      WHERE link_id = ANY($1::int[])
      ORDER BY link_id, value_id`,
    [linkIds]
  );
  for (const row of r.rows) {
    if (!byLink.has(row.link_id)) byLink.set(row.link_id, []);
    byLink.get(row.link_id).push(row.value_id);
  }
  return byLink;
}

module.exports = { loadEdgeTagValueIds, loadLinkTagValueIds };
