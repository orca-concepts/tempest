// Scripted API tests for the guest deep-link community fix: the minimal public
// GET /api/concepts/:id/community used so a guest deep link (/concept/:id,
// /link/:id) can adopt the question's community. Runs against a backend on PORT
// 5058 and the shared dev database; builds throwaway curated + open communities,
// exercises guest and logged-in callers and a missing concept id, then cleans up.
// Writes test-results-section-guest-deeplink.md.
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const BASE = 'http://127.0.0.1:5058/api';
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
    [`${name} ${uniq}`, 'gdl-' + uniq, mode]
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

async function run() {
  const user = await mkUser('gdl');
  const tok = tokenFor(user);

  const curated = await mkCommunity('GDL Curated', 'curated');
  const open = await mkCommunity('GDL Open', 'open');
  const cConcept = await mkConcept(curated, 'GDL curated question ' + ctr);
  const oConcept = await mkConcept(open, 'GDL open question ' + ctr);

  // Guest (no token): a curated concept returns its community id.
  {
    const r = await api('GET', `/concepts/${cConcept}/community`);
    check('guest gets communityId for a public curated concept', r.status === 200 && r.data.communityId === curated,
      `status=${r.status} communityId=${r.data && r.data.communityId} expected=${curated}`);
  }
  // Guest: an open concept returns its community id.
  {
    const r = await api('GET', `/concepts/${oConcept}/community`);
    check('guest gets communityId for an open concept', r.status === 200 && r.data.communityId === open,
      `status=${r.status} communityId=${r.data && r.data.communityId} expected=${open}`);
  }
  // Logged-in user: same answer as a guest (matches the logged-in createGraphTab lookup).
  {
    const r = await api('GET', `/concepts/${cConcept}/community`, tok);
    check('logged-in user gets the same communityId', r.status === 200 && r.data.communityId === curated,
      `status=${r.status} communityId=${r.data && r.data.communityId}`);
  }
  // Missing concept id → 404 (same as the other concept GETs).
  {
    const r = await api('GET', `/concepts/999999999/community`);
    check('missing concept id returns 404 (guest)', r.status === 404, `status=${r.status}`);
    const r2 = await api('GET', `/concepts/999999999/community`, tok);
    check('missing concept id returns 404 (logged-in)', r2.status === 404, `status=${r2.status}`);
  }
  // Does not collide with the /:id catch-all (literal /community segment resolves).
  {
    const r = await api('GET', `/concepts/${cConcept}`);
    check('the /:id catch-all still returns the concept (route ordering intact)',
      r.status === 200 && r.data && (r.data.concept ? r.data.concept.id === cConcept : true), `status=${r.status}`);
  }
}

async function cleanup() {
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
    const header = `# Guest deep-link community endpoint test results\n\nPassed: ${passed}, Failed: ${failed}\n\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-guest-deeplink.md'), header + results.join('\n') + '\n');
    console.log(header + results.join('\n'));
    process.exit(failed > 0 ? 1 : 0);
  }
})();
