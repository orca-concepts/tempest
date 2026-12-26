// Security sweep (Dec 2026): the single source of truth for "is this question's
// NAME text barred from reaching a non-admin because it has been legally removed?"
//
// A concept's name must not be served when:
//   - the concept itself is under legal hold (concepts.legal_hold = true), OR
//   - every placement that remains is legally held and none is visible — i.e. the
//     concept has at least one legally-held edge and no visible edge at all, where a
//     visible edge is is_hidden = false AND deleted_at IS NULL AND legal_hold = false.
//
// A question that an owner merely SOFT-DELETED (no legal hold anywhere) is NOT
// suppressed: it has no legally-held edge, so the restore-by-re-add screens, the
// breadcrumb name lookups and the batch name resolver keep working exactly as before.
//
// Note (edge legal removals already hide): adminLegalController sets is_hidden = true
// alongside legal_hold on edge and concept removals, so any query filtering
// is_hidden = false already drops them. This helper covers the id-based name lookups
// that do NOT go through an edge visibility filter (names/batch, GET /concepts/:id,
// parents, bridges) where the concept name is read straight off the concepts row.

const pool = require('../config/database');

// Given a list of concept ids, return the Set of those whose name is legally
// suppressed (per the rule above). Runs one query regardless of list size.
async function findLegallySuppressedConceptIds(ids, client = pool) {
  const list = (Array.isArray(ids) ? ids : [ids])
    .map((n) => parseInt(n, 10))
    .filter((n) => Number.isInteger(n));
  if (list.length === 0) return new Set();
  const res = await client.query(
    `SELECT c.id
       FROM concepts c
      WHERE c.id = ANY($1::int[])
        AND (
          c.legal_hold = true
          OR (
            EXISTS (SELECT 1 FROM edges e WHERE e.child_id = c.id AND e.legal_hold = true)
            AND NOT EXISTS (
              SELECT 1 FROM edges e
               WHERE e.child_id = c.id
                 AND e.is_hidden = false
                 AND e.deleted_at IS NULL
                 AND e.legal_hold = false
            )
          )
        )`,
    [list]
  );
  return new Set(res.rows.map((r) => r.id));
}

// Convenience for a single concept id (GET /concepts/:id → 404, etc.).
async function isConceptLegallySuppressed(id, client = pool) {
  const n = parseInt(id, 10);
  if (!Number.isInteger(n)) return false;
  const set = await findLegallySuppressedConceptIds([n], client);
  return set.has(n);
}

module.exports = { findLegallySuppressedConceptIds, isConceptLegallySuppressed };
