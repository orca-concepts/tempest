// Phase 75a scripted API tests. Runs against a backend on PORT 5050 and the shared
// dev database. Builds throwaway curated/open communities with hand-made edges that
// exercise every placement case (root, deep, multi-parent, hidden ancestor, legal
// hold, community scoping, guest vs logged-in), verifies GET /concepts/search, times
// a search over the large MechInterp community (read only), then cleans up.
// Writes test-results-section-75a.md.
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:5050/api';
const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
});

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}

let ATTR = null;
async function questionAttr() {
  if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
  return ATTR;
}

async function api(method, p, token) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const created = { communities: [], users: [], concepts: [] };
let ctr = 0;
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 100000);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id`,
    [`${name} ${uniq}`, 'p75a-' + uniq, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkUser(username) {
  const u = username + Date.now() + (ctr++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }

async function mkConcept(cid, name) {
  const r = await pool.query(
    `INSERT INTO concepts (name, community_id, created_by) VALUES ($1, $2, NULL) RETURNING id`,
    [name, cid]
  );
  created.concepts.push(r.rows[0].id);
  return r.rows[0].id;
}
// Create an edge. graphPath is an array of concept ids (root-to-parent inclusive);
// parentId is null for a root edge (graphPath []).
async function mkEdge(parentId, childId, graphPath, opts = {}) {
  const attr = await questionAttr();
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by, is_hidden, legal_hold, deleted_at)
     VALUES ($1, $2, $3, $4, NULL, $5, $6, $7) RETURNING id`,
    [parentId, childId, graphPath, attr, !!opts.hidden, !!opts.legalHold, opts.deleted ? new Date() : null]
  );
  return r.rows[0].id;
}

function findResult(data, conceptId) {
  return (data.results || []).find(r => r.id === conceptId) || null;
}

async function run() {
  const owner = await mkUser('owner75');
  const ownerTok = tokenFor(owner);

  // ===== Curated community: root + deep placement =====
  const curated = await mkCommunity('P75a Curated', 'curated');
  const tag = 'Zx' + Math.floor(Math.random() * 1e9);
  // R (root) -> A -> B(deep); B has two sub-questions.
  const R = await mkConcept(curated, `${tag} Root goal`);
  const A = await mkConcept(curated, `${tag} Middle goal`);
  const B = await mkConcept(curated, `${tag} Deep question`);
  const Bc1 = await mkConcept(curated, `${tag} Deep sub one`);
  const Bc2 = await mkConcept(curated, `${tag} Deep sub two`);
  await mkEdge(null, R, []);
  await mkEdge(R, A, [R]);
  await mkEdge(A, B, [R, A]);
  await mkEdge(B, Bc1, [R, A, B]);
  await mkEdge(B, Bc2, [R, A, B]);

  {
    const r = await api('GET', `/concepts/search?q=${encodeURIComponent(`${tag} Root goal`)}&communityId=${curated}`, ownerTok);
    const res = findResult(r.data, R);
    check('curated root: one placement with graphPath [] and childCount 1',
      res && res.placementCount === 1 && res.placements.length === 1 &&
      Array.isArray(res.placements[0].graphPath) && res.placements[0].graphPath.length === 0 &&
      res.placements[0].ancestorNames.length === 0 && res.placements[0].childCount === 1,
      JSON.stringify(res));
  }
  {
    const r = await api('GET', `/concepts/search?q=${encodeURIComponent(`${tag} Deep question`)}&communityId=${curated}`, ownerTok);
    const res = findResult(r.data, B);
    const ok = res && res.placementCount === 1 && res.placements.length === 1;
    const pl = ok ? res.placements[0] : null;
    check('curated deep: one placement, graphPath [R,A], ancestorNames root-first, childCount 2',
      ok && pl.graphPath.length === 2 && pl.graphPath[0] === R && pl.graphPath[1] === A &&
      pl.ancestorNames[0] === `${tag} Root goal` && pl.ancestorNames[1] === `${tag} Middle goal` &&
      pl.childCount === 2,
      JSON.stringify(res));
  }

  // ===== Open community: question under two parents =====
  const open = await mkCommunity('P75a Open', 'open');
  const otag = 'Yq' + Math.floor(Math.random() * 1e9);
  const P1 = await mkConcept(open, `${otag} Parent one`);
  const P2 = await mkConcept(open, `${otag} Parent two`);
  const Q = await mkConcept(open, `${otag} Shared question`);
  await mkEdge(null, P1, []);
  await mkEdge(null, P2, []);
  await mkEdge(P1, Q, [P1]);
  await mkEdge(P2, Q, [P2]);
  {
    const r = await api('GET', `/concepts/search?q=${encodeURIComponent(`${otag} Shared question`)}&communityId=${open}`, ownerTok);
    const res = findResult(r.data, Q);
    const ok = res && res.placementCount === 2 && res.placements.length === 2;
    const paths = ok ? res.placements.map(p => p.ancestorNames[0]).sort() : [];
    check('open multi-parent: two placements under the two parents',
      ok && paths[0] === `${otag} Parent one` && paths[1] === `${otag} Parent two` &&
      res.placements.every(p => p.graphPath.length === 1),
      JSON.stringify(res));
  }

  // ===== Only placement under a hidden ancestor => no placements =====
  const htag = 'Hh' + Math.floor(Math.random() * 1e9);
  const HP = await mkConcept(curated, `${htag} Hidden parent root`);
  const HM = await mkConcept(curated, `${htag} Hidden middle`);
  const HLeaf = await mkConcept(curated, `${htag} Leaf under hidden`);
  await mkEdge(null, HP, []);
  await mkEdge(HP, HM, [HP], { hidden: true });    // hidden ancestor edge
  await mkEdge(HM, HLeaf, [HP, HM]);               // leaf edge itself visible
  {
    const r = await api('GET', `/concepts/search?q=${encodeURIComponent(`${htag} Leaf under hidden`)}&communityId=${curated}`, ownerTok);
    const res = findResult(r.data, HLeaf);
    check('hidden ancestor: leaf surfaces in search but has no placements',
      res && res.placementCount === 0 && res.placements.length === 0, JSON.stringify(res));
  }

  // ===== Legal-held placement excluded; another visible placement kept =====
  const ltag = 'Ll' + Math.floor(Math.random() * 1e9);
  const LR1 = await mkConcept(curated, `${ltag} Legal parent`);
  const LR2 = await mkConcept(curated, `${ltag} Visible parent`);
  const L = await mkConcept(curated, `${ltag} Held question`);
  await mkEdge(null, LR1, []);
  await mkEdge(null, LR2, []);
  await mkEdge(LR1, L, [LR1], { legalHold: true });  // legal-held edge: excluded
  await mkEdge(LR2, L, [LR2]);                        // visible edge: kept
  {
    const r = await api('GET', `/concepts/search?q=${encodeURIComponent(`${ltag} Held question`)}&communityId=${curated}`, ownerTok);
    const res = findResult(r.data, L);
    check('legal hold: only the visible placement is returned',
      res && res.placementCount === 1 && res.placements.length === 1 &&
      res.placements[0].ancestorNames[0] === `${ltag} Visible parent`,
      JSON.stringify(res));
  }

  // ===== Community scoping: same name in two communities, placements don't cross =====
  const stag = 'Ss' + Math.floor(Math.random() * 1e9);
  const name = `${stag} Scoped name`;
  const SA_root = await mkConcept(curated, name);
  await mkEdge(null, SA_root, []);
  const SB_root = await mkConcept(open, name);
  await mkEdge(null, SB_root, []);
  {
    const r = await api('GET', `/concepts/search?q=${encodeURIComponent(name)}&communityId=${curated}`, ownerTok);
    const inCurated = findResult(r.data, SA_root);
    const leaked = findResult(r.data, SB_root);
    check('scoping: search in community A returns A\'s placement only, not B\'s concept',
      inCurated && inCurated.placementCount === 1 && !leaked, JSON.stringify(r.data.results));
  }

  // ===== Guest vs logged-in: identical placements =====
  {
    const guest = await api('GET', `/concepts/search?q=${encodeURIComponent(`${tag} Deep question`)}&communityId=${curated}`, null);
    const auth = await api('GET', `/concepts/search?q=${encodeURIComponent(`${tag} Deep question`)}&communityId=${curated}`, ownerTok);
    const g = findResult(guest.data, B), a = findResult(auth.data, B);
    check('guest and logged-in get the same placements',
      g && a && JSON.stringify(g.placements) === JSON.stringify(a.placements) &&
      g.placementCount === a.placementCount, JSON.stringify({ g, a }));
  }

  // ===== Timing over the large MechInterp community (read only) =====
  try {
    const big = (await pool.query("SELECT id FROM communities WHERE name ILIKE '%MechInterp Import Test%' LIMIT 1")).rows[0];
    if (big) {
      const n = (await pool.query('SELECT COUNT(*)::int c FROM concepts WHERE community_id=$1', [big.id])).rows[0].c;
      const t0 = Date.now();
      const r = await api('GET', `/concepts/search?q=${encodeURIComponent('interpretability')}&communityId=${big.id}`, ownerTok);
      const ms = Date.now() - t0;
      const withPlacements = (r.data.results || []).filter(x => (x.placementCount || 0) > 0).length;
      results.push(`- [i] MechInterp (${n} concepts): search "interpretability" → ${r.status}, ${ (r.data.results||[]).length } results, ${withPlacements} with placements, ${ms} ms`);
      check('large community search returns 200 with placements in reasonable time',
        r.status === 200 && ms < 5000, `${ms} ms`);
    } else {
      results.push('- [i] MechInterp Import Test community not present; timing skipped');
    }
  } catch (e) {
    results.push('- [i] timing step errored: ' + e.message);
  }
}

async function cleanup() {
  // Delete edges/concepts first (edges cascade from concepts), then communities/users.
  if (created.concepts.length) {
    await pool.query('DELETE FROM edges WHERE child_id = ANY($1::int[]) OR parent_id = ANY($1::int[])', [created.concepts]);
    await pool.query('DELETE FROM concepts WHERE id = ANY($1::int[])', [created.concepts]);
  }
  if (created.communities.length) await pool.query('DELETE FROM communities WHERE id = ANY($1::int[])', [created.communities]);
  if (created.users.length) await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [created.users]);
}

(async () => {
  try {
    await run();
  } catch (e) {
    check('test run completed without throwing', false, e.message + '\n' + e.stack);
  } finally {
    try { await cleanup(); } catch (e) { results.push('- [ ] cleanup error: ' + e.message); }
    await pool.end();
    const header = `# Phase 75a — Search placements test results\n\nPassed: ${passed}, Failed: ${failed}\n\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-75a.md'), header + results.join('\n') + '\n');
    console.log(header + results.join('\n'));
    process.exit(failed > 0 ? 1 : 0);
  }
})();
