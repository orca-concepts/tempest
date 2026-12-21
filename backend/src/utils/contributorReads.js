// Phase 77: read helper for "Added by <username>" attribution. Readers see who
// added a question or answer only when the adder is a CONTRIBUTOR of the community
// and NOT an owner (owner outranks; owners' items carry no attribution line).
const pool = require('../config/database');

// Map userId → username for the community's contributors who are not also owners.
// LEFT JOIN users through the SET NULL provenance so a deleted account yields a
// null username (which the caller then skips). Curated only in practice — callers
// gate on mode, and open communities have no contributors.
async function loadContributorUsernames(communityId) {
  const map = new Map();
  if (!communityId) return map;
  const r = await pool.query(
    `SELECT cc.user_id, u.username
       FROM community_contributors cc
       LEFT JOIN users u ON u.id = cc.user_id
      WHERE cc.community_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM community_owners co
          WHERE co.community_id = cc.community_id AND co.user_id = cc.user_id
        )`,
    [communityId]
  );
  for (const row of r.rows) {
    if (row.username) map.set(row.user_id, row.username);
  }
  return map;
}

// Attach addedByUsername to question rows (by created_by) and to their nested
// answers (by addedBy) when the adder is a contributor. Mutates the rows in place.
// rows carry `created_by` (edge creator); answers carry `addedBy`.
async function attachContributorAttribution(rows, communityId) {
  if (!rows || rows.length === 0) return;
  const map = await loadContributorUsernames(communityId);
  if (map.size === 0) return;
  for (const r of rows) {
    if (r.created_by != null && map.has(r.created_by)) r.addedByUsername = map.get(r.created_by);
    for (const a of (r.answers || [])) {
      if (a.addedBy != null && map.has(a.addedBy)) a.addedByUsername = map.get(a.addedBy);
    }
  }
}

module.exports = { loadContributorUsernames, attachContributorAttribution };
