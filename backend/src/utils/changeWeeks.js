// Phase 79a / 89: shared helpers for the weekly "What changed" logic. The digest read
// (communitiesController.getCommunityChanges), the owner's note and the download
// (changesController) all use these, so the three agree on which weeks have changes
// and on what counts as a valid week. Moving them here keeps one source of truth.

// A week runs Monday 00:00 UTC to the next Monday. mondayUTC returns the Monday 00:00
// UTC of the week containing the given Date.
function mondayUTC(d) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = x.getUTCDay(); // 0 Sun .. 6 Sat
  x.setUTCDate(x.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return x;
}
const ymdUTC = (d) => d.toISOString().slice(0, 10);

// The weeks (Mondays, UTC, 'YYYY-MM-DD') that have at least one real change — a user
// or import batch, never a baseline/copy — oldest first.
async function fetchChangeWeeks(client, communityId) {
  const r = await client.query(
    `SELECT DISTINCT to_char(date_trunc('week', cb.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS wk
       FROM change_batches cb
      WHERE cb.community_id = $1 AND cb.source IN ('user', 'import')
      ORDER BY wk`,
    [communityId]
  );
  return r.rows.map((x) => x.wk);
}

// Validate a `week` value: a 'YYYY-MM-DD' that is a real Monday, not after the current
// week's Monday. `currentMonday` is the caller's mondayUTC(new Date()). Returns
// { ok: true, week } or { ok: false }.
function parseWeekParam(weekParam, currentMonday) {
  const s = String(weekParam);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return { ok: false };
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const roundtrips = d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  if (!roundtrips || d.getUTCDay() !== 1) return { ok: false };
  if (d.getTime() > currentMonday.getTime()) return { ok: false };
  return { ok: true, week: s };
}

module.exports = { mondayUTC, ymdUTC, fetchChangeWeeks, parseWeekParam };
