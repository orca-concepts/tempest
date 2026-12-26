// Phase 80a scripted tests — following curated communities and questions.
// Runs against a backend on PORT 5083 and the shared dev database. Builds throwaway
// users/communities, exercises the /api/follows endpoints and every error code, and
// verifies via SQL. Sends nothing (that is 80b). Cleans up. Writes
// test-results-section-80a.md.
//
// Re-run: PORT=5083 node src/server.js   then   node phase80a-test.js
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const conceptsController = require('./src/controllers/conceptsController');

const BASE = 'http://localhost:5083/api';
const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}
async function api(method, p, token, body) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const created = { communities: [], users: [] };
let ctr = 0;
let ATTR = null;
async function attr() { if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; return ATTR; }
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query('INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id, slug', [`${name} ${uniq}`, 'p80-' + uniq, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0];
}
async function mkUser(u0, verified = true) {
  const u = u0 + Date.now() + (ctr++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at)
     VALUES ($1, $2, 'x', $3, ${verified ? 'now()' : 'NULL'}) RETURNING id`,
    [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id); return r.rows[0].id;
}
function tokenFor(id) { return jwt.sign({ userId: id }, process.env.JWT_SECRET); }
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [cid, uid]); }
async function insQ(cid, owner, a, name, parentFullPath) {
  const conceptId = (await pool.query('INSERT INTO concepts (name,created_by,community_id) VALUES ($1,$2,$3) RETURNING id', [name, owner, cid])).rows[0].id;
  const root = parentFullPath.length === 0;
  const edgeId = (await pool.query('INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id',
    [root ? null : parentFullPath[parentFullPath.length - 1], conceptId, '{' + parentFullPath.join(',') + '}', a, owner])).rows[0].id;
  return { conceptId, edgeId, fullPath: [...parentFullPath, conceptId] };
}
function mockRes() { return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } }; }
async function call(fn, { params = {}, body = {}, userId }) {
  const req = { params, body, query: {}, user: userId ? { userId } : undefined };
  const res = mockRes(); await fn(req, res);
  if (res.statusCode >= 400) throw new Error(`${fn.name} ${res.statusCode} ${JSON.stringify(res.body)}`);
  return res.body;
}
const sentThrough = async (id) => (await pool.query('SELECT sent_through FROM update_follows WHERE id=$1', [id])).rows[0]?.sent_through;
const followCount = async (uid) => (await pool.query('SELECT COUNT(*)::int c FROM update_follows WHERE user_id=$1', [uid])).rows[0].c;

(async () => {
  try {
    const a = await attr();
    const owner = await mkUser('p80owner', true);
    const other = await mkUser('p80other', true);
    const unverified = await mkUser('p80unverified', false);
    const delUser = await mkUser('p80del', true);
    const tOwner = tokenFor(owner), tOther = tokenFor(other), tUnver = tokenFor(unverified), tDel = tokenFor(delUser);

    const cur = await mkCommunity('P80 Curated', 'curated'); await addOwner(cur.id, owner);
    const open = await mkCommunity('P80 Open', 'open'); await addOwner(open.id, owner);
    const R = await insQ(cur.id, owner, a, 'P80 root', []);
    const Q = await insQ(cur.id, owner, a, 'Question to move', R.fullPath);
    const Q2 = await insQ(cur.id, owner, a, 'Question to remove and restore', R.fullPath);

    // ── Guest ──
    let r = await api('GET', '/follows', null);
    check('guest GET /follows → 401', r.status === 401, `${r.status}`);
    r = await api('POST', '/follows', null, { communityId: cur.id, frequency: 'weekly' });
    check('guest POST /follows → 401', r.status === 401, `${r.status}`);

    // ── Create a community follow (default weekly) ──
    r = await api('POST', '/follows', tOwner, { communityId: cur.id, frequency: 'weekly' });
    check('create community follow (201)', r.status === 201 && r.data.follow.frequency === 'weekly', `${r.status} ${JSON.stringify(r.data)}`);
    const commFollowId = r.data.follow.id;
    const st1 = await sentThrough(commFollowId);

    // ── Change frequency keeps sent_through ──
    r = await api('POST', '/follows', tOwner, { communityId: cur.id, frequency: 'daily' });
    check('change frequency (200, updated)', r.status === 200 && r.data.follow.frequency === 'daily' && r.data.follow.id === commFollowId, JSON.stringify(r.data));
    const st2 = await sentThrough(commFollowId);
    check('changing frequency keeps sent_through', String(st1) === String(st2), `${st1} vs ${st2}`);

    // ── Create a question follow (default every) ──
    r = await api('POST', '/follows', tOwner, { edgeId: Q.edgeId, frequency: 'every' });
    check('create question follow (201)', r.status === 201 && r.data.follow.frequency === 'every', JSON.stringify(r.data));
    const qFollowId = r.data.follow.id;

    // ── Status: community ──
    r = await api('GET', `/follows/status?communityId=${cur.id}`, tOwner);
    check('status(community): follow + community both set', r.status === 200 && r.data.follow && r.data.follow.id === commFollowId && r.data.community && r.data.community.id === commFollowId, JSON.stringify(r.data));
    // ── Status: question (community follow surfaced) ──
    r = await api('GET', `/follows/status?edgeId=${Q.edgeId}`, tOwner);
    check('status(question): follow is the edge follow, community is the whole-community follow', r.status === 200 && r.data.follow && r.data.follow.id === qFollowId && r.data.community && r.data.community.id === commFollowId, JSON.stringify(r.data));
    // status for an unfollowed question
    r = await api('GET', `/follows/status?edgeId=${Q2.edgeId}`, tOwner);
    check('status(unfollowed question): follow null, community set', r.status === 200 && r.data.follow === null && r.data.community && r.data.community.id === commFollowId, JSON.stringify(r.data));

    // ── List: communities first ──
    r = await api('GET', '/follows', tOwner);
    check('list returns both, community first', r.status === 200 && r.data.follows.length === 2 && r.data.follows[0].edgeId === null && r.data.follows[1].edgeId === Q.edgeId, JSON.stringify(r.data.follows.map((f) => f.edgeId)));
    check('list question entry carries text/conceptId/path, available', r.data.follows[1].available === true && r.data.follows[1].questionText === 'Question to move' && r.data.follows[1].conceptId === Q.conceptId && JSON.stringify(r.data.follows[1].path) === JSON.stringify(R.fullPath), JSON.stringify(r.data.follows[1]));

    // ── Error codes ──
    r = await api('POST', '/follows', tOwner, { frequency: 'weekly' });
    check('POST no target → 400 invalid_target', r.status === 400 && r.data.code === 'invalid_target', `${r.status} ${r.data?.code}`);
    r = await api('POST', '/follows', tOwner, { communityId: cur.id, edgeId: Q.edgeId, frequency: 'weekly' });
    check('POST both targets → 400 invalid_target', r.status === 400 && r.data.code === 'invalid_target', `${r.status} ${r.data?.code}`);
    r = await api('POST', '/follows', tOwner, { communityId: cur.id, frequency: 'monthly' });
    check('POST bad frequency → 400 invalid_frequency', r.status === 400 && r.data.code === 'invalid_frequency', `${r.status} ${r.data?.code}`);
    r = await api('POST', '/follows', tOwner, { communityId: 999999999, frequency: 'weekly' });
    check('POST unknown community → 404', r.status === 404, `${r.status}`);
    r = await api('POST', '/follows', tOwner, { edgeId: 999999999, frequency: 'weekly' });
    check('POST unknown edge → 404', r.status === 404, `${r.status}`);
    r = await api('POST', '/follows', tOwner, { communityId: open.id, frequency: 'weekly' });
    check('POST open community → 403 curated_only', r.status === 403 && r.data.code === 'curated_only', `${r.status} ${r.data?.code}`);
    r = await api('POST', '/follows', tUnver, { communityId: cur.id, frequency: 'weekly' });
    check('POST with unverified email → 403 email_unverified', r.status === 403 && r.data.code === 'email_unverified', `${r.status} ${r.data?.code}`);

    // not-visible target: soft-delete Q2's edge, then try to follow it.
    await call(conceptsController.softDeleteEdge, { params: { edgeId: Q2.edgeId }, userId: owner });
    r = await api('POST', '/follows', tOwner, { edgeId: Q2.edgeId, frequency: 'weekly' });
    check('POST not-visible edge → 404', r.status === 404, `${r.status}`);
    // restore Q2 for the later availability test
    await call(conceptsController.createChildConcept, { body: { name: 'Question to remove and restore', parentId: R.conceptId, path: '' }, userId: owner });

    // ── too_many (> 200) ──
    {
      const tm = await mkCommunity('P80 TooMany', 'curated'); await addOwner(tm.id, owner);
      const tmRoot = await insQ(tm.id, owner, a, 'TM root', []);
      const edgeIds = [];
      for (let i = 0; i < 200; i++) { const q = await insQ(tm.id, owner, a, `TM q ${i}`, tmRoot.fullPath); edgeIds.push(q.edgeId); }
      // Insert 200 edge-follows directly.
      for (const eid of edgeIds) await pool.query('INSERT INTO update_follows (user_id, community_id, edge_id, frequency) VALUES ($1,$2,$3,$4)', [owner, tm.id, eid, 'weekly']);
      r = await api('POST', '/follows', tOwner, { communityId: tm.id, frequency: 'weekly' });
      check('POST above 200 follows → 409 too_many', r.status === 409 && r.data.code === 'too_many', `${r.status} ${r.data?.code}`);
      // clean these up so they don't skew later counts
      await pool.query('DELETE FROM update_follows WHERE community_id=$1', [tm.id]);
    }

    // ── Another user's follows are private ──
    r = await api('POST', '/follows', tOther, { communityId: cur.id, frequency: 'weekly' });
    const otherFollowId = r.data.follow.id;
    r = await api('GET', '/follows', tOwner);
    check('a user does not see another user\'s follows', !r.data.follows.some((f) => f.id === otherFollowId), JSON.stringify(r.data.follows.map((f) => f.id)));
    r = await api('POST', `/follows/${otherFollowId}/remove`, tOwner);
    check('a user cannot remove another user\'s follow → 404', r.status === 404, `${r.status}`);
    // and it still exists for the other user
    check('the other follow still exists', (await pool.query('SELECT 1 FROM update_follows WHERE id=$1', [otherFollowId])).rows.length === 1);

    // ── Follow survives moving its question ──
    await call(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'A new goal' }, userId: owner });
    r = await api('GET', `/follows/status?edgeId=${Q.edgeId}`, tOwner);
    check('a follow survives moving its question (same edge id)', r.status === 200 && r.data.follow && r.data.follow.id === qFollowId, JSON.stringify(r.data));
    const newGoalConcept = (await pool.query("SELECT child_id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='A new goal'", [cur.id])).rows[0].child_id;
    r = await api('GET', '/follows', tOwner);
    const qEntry = r.data.follows.find((f) => f.edgeId === Q.edgeId);
    check('moved question still available, path reflects the new place', qEntry && qEntry.available === true && JSON.stringify(qEntry.path) === JSON.stringify([R.conceptId, newGoalConcept]), JSON.stringify(qEntry));

    // ── Removed question → unavailable; restored → available ──
    // Follow Q (already followed). Soft-delete Q, then list.
    await call(conceptsController.softDeleteEdge, { params: { edgeId: Q.edgeId }, userId: owner });
    r = await api('GET', '/follows', tOwner);
    const qGone = r.data.follows.find((f) => f.edgeId === Q.edgeId);
    check('a removed followed question is listed as unavailable with no text', qGone && qGone.available === false && qGone.questionText === null, JSON.stringify(qGone));
    // restore: re-add the same concept under its current parent (the new goal).
    await call(conceptsController.createChildConcept, { body: { name: 'Question to move', parentId: newGoalConcept, path: `${R.conceptId}` }, userId: owner });
    r = await api('GET', '/follows', tOwner);
    const qBack = r.data.follows.find((f) => f.edgeId === Q.edgeId);
    check('after restore the followed question is available again', qBack && qBack.available === true && qBack.questionText === 'Question to move', JSON.stringify(qBack));

    // ── Remove one, then remove-all ──
    r = await api('POST', `/follows/${qFollowId}/remove`, tOwner);
    check('remove own follow (200)', r.status === 200, `${r.status}`);
    r = await api('POST', `/follows/${qFollowId}/remove`, tOwner);
    check('removing a gone follow → 404', r.status === 404, `${r.status}`);
    r = await api('POST', '/follows/remove-all', tOwner);
    check('remove-all (200)', r.status === 200, `${r.status}`);
    check('remove-all leaves the owner no follows', (await followCount(owner)) === 0);

    // ── Data export includes email_updates ──
    r = await api('POST', '/follows', tDel, { communityId: cur.id, frequency: 'weekly' });
    const exp = await fetch(`${BASE}/users/me/export`, { headers: { Authorization: 'Bearer ' + tDel } });
    const expJson = JSON.parse(await exp.text());
    check('data export includes email_updates with the follow', Array.isArray(expJson.email_updates) && expJson.email_updates.length === 1 && expJson.email_updates[0].target === 'community' && expJson.email_updates[0].frequency === 'weekly', JSON.stringify(expJson.email_updates));

    // ── Account deletion removes follows (CASCADE) ──
    check('delUser has a follow before deletion', (await followCount(delUser)) === 1);
    r = await api('POST', '/auth/delete-account', tDel, {});
    check('delete-account succeeds for a non-owner follower', r.status === 200, `${r.status} ${JSON.stringify(r.data)}`);
    check('deleting the account removed its follows', (await followCount(delUser)) === 0);
    created.users = created.users.filter((u) => u !== delUser);

    // ── Part 1 fix pass: email verification + following gate ──
    const getUser = async (id) => (await pool.query('SELECT email, email_verified_at, email_verification_token FROM users WHERE id=$1', [id])).rows[0];
    const vUser = await mkUser('p80verify', true);
    const tV = tokenFor(vUser);
    let vu = await getUser(vUser);
    const origEmail = vu.email;

    // Same address, different case: change nothing.
    r = await api('PATCH', '/users/me', tV, { email: origEmail.toUpperCase() });
    check('same email in a different case changes nothing (still verified)', r.status === 200 && r.data.emailVerified === true, `${r.status} ${JSON.stringify(r.data)}`);
    vu = await getUser(vUser);
    check('a case-only email change keeps verification and mints no token', vu.email_verified_at != null && vu.email_verification_token == null, JSON.stringify(vu));

    // Address already used by another account → 409.
    const ownerEmail = (await getUser(owner)).email;
    r = await api('PATCH', '/users/me', tV, { email: ownerEmail });
    check('an email already in use → 409', r.status === 409 && /already exists/i.test(r.data.error || ''), `${r.status} ${JSON.stringify(r.data)}`);

    // A real change clears verification and mints a 24h token.
    const newEmail = `p80new${Date.now()}@t.local`;
    r = await api('PATCH', '/users/me', tV, { email: newEmail });
    check('changing the address returns emailVerified false', r.status === 200 && r.data.emailVerified === false, `${r.status} ${JSON.stringify(r.data)}`);
    vu = await getUser(vUser);
    check('changing the address clears verification and mints a 64-char token', vu.email_verified_at == null && /^[a-f0-9]{64}$/.test(vu.email_verification_token || ''), JSON.stringify(vu));

    // Unverified → following is blocked.
    r = await api('POST', '/follows', tV, { communityId: cur.id, frequency: 'weekly' });
    check('an unverified user cannot follow → 403 email_unverified', r.status === 403 && r.data.code === 'email_unverified', `${r.status} ${JSON.stringify(r.data)}`);

    // The token verifies the address (GET consumes it; redirect not followed to the frontend).
    const vtok = vu.email_verification_token;
    try { await fetch(`${BASE}/auth/verify-email?token=${vtok}`, { redirect: 'manual' }); } catch (_) {}
    vu = await getUser(vUser);
    check('the new token verifies the address and clears itself', vu.email_verified_at != null && vu.email_verification_token == null, JSON.stringify(vu));

    // Now following works again.
    r = await api('POST', '/follows', tV, { communityId: cur.id, frequency: 'weekly' });
    check('after verification the user can follow again → 201', r.status === 201, `${r.status} ${JSON.stringify(r.data)}`);

    // send-verification on an already-verified account → 400.
    r = await api('POST', '/users/me/send-verification', tV, {});
    check('send-verification when already verified → 400 already_verified', r.status === 400 && r.data.error === 'already_verified', `${r.status} ${JSON.stringify(r.data)}`);

    // The email address and its verification state are private to the account's own user.
    let p = await api('GET', `/users/${vUser}/profile`, tV);
    check('own profile includes email and emailVerified', p.status === 200 && p.data.emailVerified === true && 'email' in p.data && typeof p.data.email === 'string', JSON.stringify(p.data));
    p = await api('GET', `/users/${vUser}/profile`, tOwner);
    check('another user sees neither email nor emailVerified', p.status === 200 && !('emailVerified' in p.data) && !('email' in p.data), JSON.stringify(p.data));
    p = await api('GET', `/users/${vUser}/profile`, null);
    check('a guest sees neither email nor emailVerified', p.status === 200 && !('emailVerified' in p.data) && !('email' in p.data), JSON.stringify(p.data));

    // Hourly limit: at most 5 send-verification per user per hour (6th → 429).
    const limitUser = await mkUser('p80limit', false);
    const tL = tokenFor(limitUser);
    let lastSend = null;
    for (let i = 0; i < 6; i++) lastSend = await api('POST', '/users/me/send-verification', tL, {});
    check('send-verification is limited to 5 an hour (6th → 429)', lastSend.status === 429, `${lastSend.status}`);

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-section-80a.md'), `# Phase 80a test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
