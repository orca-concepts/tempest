// Phase 75b: raised-by read helpers (curated communities only). Each returns a
// Map and runs a fixed number of queries (no per-row query). Callers decide
// whether to call these — open communities omit raised-by entirely.
const pool = require('../config/database');

// Longest shared leading run of two int[] graph_paths.
function commonPrefixLen(a, b) {
  const xs = a || [];
  const ys = b || [];
  const n = Math.min(xs.length, ys.length);
  let i = 0;
  while (i < n && xs[i] === ys[i]) i++;
  return i;
}

// edgeId -> [{ url, title, linkId }]. title = the stored title, else the most
// recent title of an answer with that URL in the community, else null. linkId =
// the answer to open in Orca for that paper (longest shared leading graph_path
// with the raised question's own edge, ties to the oldest answer), else null.
async function loadRaisedByForEdges(edgeIds, communityId) {
  const byEdge = new Map();
  if (!edgeIds || edgeIds.length === 0) return byEdge;

  // raised-by rows on those edges + each edge's own graph_path (for linkId).
  const rbRes = await pool.query(
    `SELECT rb.edge_id, btrim(rb.url) AS url, rb.title, rb.id AS rb_id, e.graph_path
       FROM edge_raised_by rb
       JOIN edges e ON e.id = rb.edge_id
      WHERE rb.edge_id = ANY($1::int[])
      ORDER BY rb.edge_id, rb.id`,
    [edgeIds]
  );
  if (rbRes.rows.length === 0) return byEdge;

  const urls = [...new Set(rbRes.rows.map((r) => r.url))];

  // All visible answers in the community whose trimmed url matches, oldest first
  // (so the first candidate at a given prefix length is the oldest — the tiebreak).
  const ansRes = await pool.query(
    `SELECT cl.id AS link_id, btrim(cl.url) AS url, cl.title, e.graph_path,
            e.child_id AS concept_id
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1
        AND btrim(cl.url) = ANY($2::text[])
        AND cl.legal_hold = false
        AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
      ORDER BY cl.created_at ASC, cl.id ASC`,
    [communityId, urls]
  );
  const ansByUrl = new Map();
  const recentTitleByUrl = new Map();
  for (const row of ansRes.rows) {
    if (!ansByUrl.has(row.url)) ansByUrl.set(row.url, []);
    ansByUrl.get(row.url).push(row);
    // ordered oldest-first, so the last non-null title seen is the newest.
    if (row.title) recentTitleByUrl.set(row.url, row.title);
  }

  for (const row of rbRes.rows) {
    const candidates = ansByUrl.get(row.url) || [];
    let best = null;
    let bestLen = -1;
    for (const cand of candidates) {
      const len = commonPrefixLen(cand.graph_path, row.graph_path);
      if (len > bestLen) { bestLen = len; best = cand; } // ties keep the older
    }
    if (!byEdge.has(row.edge_id)) byEdge.set(row.edge_id, []);
    byEdge.get(row.edge_id).push({
      url: row.url,
      title: row.title || recentTitleByUrl.get(row.url) || null,
      linkId: best ? best.link_id : null,
      // Phase 83: the question whose answer linkId points at, so "Raised by" can
      // open that question's card in place. Both null when there is no answer.
      conceptId: best ? best.concept_id : null,
      graphPath: best ? best.graph_path : null,
    });
  }
  return byEdge;
}

// linkId -> { questions: [{ edgeId, conceptId, name, graphPath }] (<=20), count }.
// The visible questions in the community whose raised-by includes this answer's
// URL (trimmed match).
async function loadRaisedQuestionsForLinks(linkIds, communityId) {
  const byLink = new Map();
  if (!linkIds || linkIds.length === 0) return byLink;

  const urlRes = await pool.query(
    'SELECT id, btrim(url) AS url FROM concept_links WHERE id = ANY($1::int[])',
    [linkIds]
  );
  const urlByLink = new Map();
  const urls = new Set();
  for (const r of urlRes.rows) { urlByLink.set(r.id, r.url); urls.add(r.url); }
  if (urls.size === 0) return byLink;

  const qRes = await pool.query(
    `SELECT btrim(rb.url) AS url, e.id AS edge_id, e.child_id AS concept_id,
            c.name, e.graph_path
       FROM edge_raised_by rb
       JOIN edges e ON e.id = rb.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1
        AND btrim(rb.url) = ANY($2::text[])
        AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
      ORDER BY btrim(rb.url), e.id`,
    [communityId, [...urls]]
  );
  const qByUrl = new Map();
  for (const row of qRes.rows) {
    if (!qByUrl.has(row.url)) qByUrl.set(row.url, []);
    qByUrl.get(row.url).push({
      edgeId: row.edge_id,
      conceptId: row.concept_id,
      name: row.name,
      graphPath: row.graph_path,
    });
  }
  for (const [linkId, url] of urlByLink) {
    const all = qByUrl.get(url) || [];
    byLink.set(linkId, { questions: all.slice(0, 20), count: all.length });
  }
  return byLink;
}

module.exports = { loadRaisedByForEdges, loadRaisedQuestionsForLinks };
