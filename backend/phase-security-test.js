// Security sweep tests (Dec 2026). Covers the three commits:
//   1) legal removals (items 1-6): removed questions/links are unreadable by guest,
//      reader, voter and owner across the item-5 routes; restore brings back only
//      what it should; new placements of a held question are refused.
//   2) safer defaults: dev-auth gate, timing-safe login, HTML-escaped emails.
//   3) limits / fetching / headers: in-memory limiters 429, SSRF range blocking +
//      redirect-to-private refusal, helmet headers.
//
// In-process checks use the controllers directly against the local DB (so the test
// process can act as admin for legal removals). HTTP checks run against a server this
// script spawns on PORT 5099 with ENABLE_DEV_AUTH disabled. Creates throwaway data
// and cleans it up. Writes test-results-security.md.
//
// Re-run: node phase-security-test.js   (it spawns its own server)
require('dotenv').config();
const { spawn } = require('child_process');
const http = require('http');
const dns = require('dns');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const pool = require('./src/config/database');

const PORT = 5099;
const BASE = `http://localhost:${PORT}/api`;

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}

function mockRes() {
  const r = { statusCode: 200, body: undefined, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; return r; };
  r.set = () => r;
  return r;
}
async function call(fn, req) { const res = mockRes(); await fn(req, res); return { status: res.statusCode, body: res.body }; }
async function api(method, p, token, body) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data, headers: res.headers };
}

const ts = Date.now();
let ctr = 0;
const uniq = () => `${ts}${ctr++}`;
function freshOrcid() { const g = () => String(1000 + Math.floor(Math.random() * 8999)); return `0000-${g()}-${g()}-${g()}`; }

const created = { users: [], communities: [], concepts: [], removals: [], combos: [] };

async function makeUser(prefix) {
  const u = `${prefix}_${uniq()}`;
  const hash = bcrypt.hashSync('correct-horse-7', 10);
  const row = (await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at)
     VALUES ($1,$2,$3,$4,NOW()) RETURNING id`,
    [u, `${u}@sec.local`, hash, freshOrcid()]
  )).rows[0];
  created.users.push(row.id);
  return { id: row.id, username: u };
}
async function makeCommunity(mode, ownerId) {
  const name = `SEC ${mode} ${uniq()}`;
  const slug = `sec-${mode}-${uniq()}`;
  const c = (await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
    [name, slug, mode, ownerId]
  )).rows[0];
  created.communities.push(c.id);
  await pool.query(`INSERT INTO community_owners (community_id, user_id, added_by) VALUES ($1,$2,$2)`, [c.id, ownerId]);
  return { id: c.id, name, slug };
}
async function attrId() { return (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; }
async function makeConcept(name, communityId, createdBy) {
  const row = (await pool.query('INSERT INTO concepts (name, community_id, created_by) VALUES ($1,$2,$3) RETURNING id', [name, communityId, createdBy])).rows[0];
  created.concepts.push(row.id);
  return row.id;
}
async function makeRootEdge(conceptId, aId, createdBy) {
  return (await pool.query("INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES (NULL,$1,'{}',$2,$3) RETURNING id", [conceptId, aId, createdBy])).rows[0].id;
}
async function makeChildEdge(parentConceptId, childConceptId, graphPath, aId, createdBy) {
  const lit = '{' + graphPath.join(',') + '}';
  return (await pool.query('INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id', [parentConceptId, childConceptId, lit, aId, createdBy])).rows[0].id;
}
async function makeLink(edgeId, url, addedBy, curated) {
  const row = (await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [edgeId, url, 'Sec paper', 'c', curated ? '2024-01-01' : null, curated ? 'Venue' : null, addedBy]
  )).rows[0];
  return row.id;
}

let serverProc;
function startServer() {
  return new Promise((resolve, reject) => {
    serverProc = spawn(process.execPath, ['src/server.js'], {
      cwd: __dirname,
      env: { ...process.env, PORT: String(PORT), ENABLE_DEV_AUTH: 'false', NODE_ENV: 'development' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const onData = (d) => { out += d.toString(); if (out.includes('Server is running on port')) resolve(); };
    serverProc.stdout.on('data', onData);
    serverProc.stderr.on('data', (d) => { out += d.toString(); });
    setTimeout(() => reject(new Error('server did not start:\n' + out)), 15000);
  });
}

(async () => {
  const adminLegal = require('./src/controllers/adminLegalController');
  const concepts = require('./src/controllers/conceptsController');
  const votes = require('./src/controllers/votesController');
  const feedback = require('./src/controllers/feedbackController');
  const moderation = require('./src/controllers/moderationController');
  const combosCtl = require('./src/controllers/comboController');
  const tunnelCtl = require('./src/controllers/tunnelController');
  const authController = require('./src/controllers/authController');
  const { renderTemplate } = require('./src/utils/email');
  const { createLimiter } = require('./src/utils/securityLimiters');
  const og = require('./src/utils/ogTitleFetcher');

  const savedEnv = { ADMIN_USER_ID: process.env.ADMIN_USER_ID, ENABLE_DEV_AUTH: process.env.ENABLE_DEV_AUTH, NODE_ENV: process.env.NODE_ENV };
  const realLookup = dns.promises.lookup;

  try {
    const aId = await attrId();
    const admin = await makeUser('secadmin');
    const owner = await makeUser('secowner');
    const reader = await makeUser('secreader');
    const voter = await makeUser('secvoter');
    process.env.ADMIN_USER_ID = String(admin.id);

    // ── Curated community: a root question QC (to be concept-removed) with a child CC
    const cur = await makeCommunity('curated', owner.id);
    const qcName = `Held question ${uniq()}`;
    const QC = await makeConcept(qcName, cur.id, owner.id);
    const EQC = await makeRootEdge(QC, aId, owner.id);
    const CC = await makeConcept(`Child of held ${uniq()}`, cur.id, owner.id);
    const ECC = await makeChildEdge(QC, CC, [QC], aId, owner.id);
    const answerUrl = `http://sec-answer-${uniq()}.example/p`;
    const answerLink = await makeLink(EQC, answerUrl, owner.id, true);

    // ── Open community: a root question with a link the voter upvoted (for the link
    //    removal + my-votes/all-votes/by-url tests).
    const op = await makeCommunity('open', owner.id);
    const OPQ = await makeConcept(`Open q ${uniq()}`, op.id, owner.id);
    const EOP = await makeRootEdge(OPQ, aId, owner.id);
    const linkUrl = `http://sec-url-${uniq()}.example/paper`;
    const LU = await makeLink(EOP, linkUrl, owner.id, false);
    await pool.query('INSERT INTO concept_link_votes (concept_link_id, user_id) VALUES ($1,$2)', [LU, voter.id]);

    const legalRemove = (type, id) => call(adminLegal.legalRemove, { body: { target_type: type, target_id: id, removal_reason: 'illegal_content' }, user: { userId: admin.id } });
    const lastRemovalId = async (type, id) => (await pool.query('SELECT id FROM legal_removals WHERE target_type=$1 AND target_id=$2 ORDER BY id DESC LIMIT 1', [type, id])).rows[0].id;

    // =====================================================================
    // A. web_link legal removal (item 1)
    // =====================================================================
    let r = await call(votes.getWebLinksByUrl, { query: { url: linkUrl }, user: null });
    check('control: by-url returns the link before removal', r.body && r.body.links.some(l => l.id === LU), JSON.stringify(r.body));

    r = await legalRemove('web_link', LU);
    check('admin web_link removal succeeds', r.status === 200, JSON.stringify(r.body));
    created.removals.push(await lastRemovalId('web_link', LU));

    r = await call(votes.getWebLinksByUrl, { query: { url: linkUrl }, user: null });
    check('guest by-url excludes a legally-removed link', r.body && !r.body.links.some(l => l.id === LU), JSON.stringify(r.body));
    r = await call(votes.getMyLinkVotes, { user: { userId: voter.id } });
    check('voter my-link-votes excludes a removed link', r.body && !r.body.links.some(l => l.id === LU));
    r = await call(votes.getAllVotes, { user: { userId: voter.id }, query: {} });
    check('voter all-votes excludes a removed link', r.body && !(r.body.linkVotes || []).some(l => l.conceptLinkId === LU));
    r = await call(votes.getWebLinks, { params: { edgeId: EOP }, query: {}, user: null });
    check('by-edge excludes a removed link', r.body && !(r.body.webLinks || []).some(l => l.id === LU));
    r = await call(votes.getWebLinkLocation, { params: { linkId: LU }, user: null });
    check('link location of a removed link → 404', r.status === 404, `${r.status}`);

    // restore web_link
    const wlRemovalId = await lastRemovalId('web_link', LU);
    r = await call(adminLegal.restoreRemoval, { params: { id: wlRemovalId }, user: { userId: admin.id } });
    check('restore web_link succeeds', r.status === 200, JSON.stringify(r.body));
    r = await call(votes.getWebLinksByUrl, { query: { url: linkUrl }, user: null });
    check('after restore, by-url returns the link again', r.body && r.body.links.some(l => l.id === LU));

    // =====================================================================
    // B. concept legal removal (items 2, 4, 5)
    // =====================================================================
    r = await legalRemove('concept', QC);
    check('admin concept removal succeeds', r.status === 200, JSON.stringify(r.body));
    created.removals.push(await lastRemovalId('concept', QC));

    const edgeState = (await pool.query('SELECT is_hidden, legal_hold FROM edges WHERE id=$1', [EQC])).rows[0];
    check('item 2: concept removal hid+held the question\'s edge', edgeState.is_hidden === true && edgeState.legal_hold === true, JSON.stringify(edgeState));

    for (const [role, user] of [['guest', null], ['reader', { userId: reader.id }], ['owner', { userId: owner.id }]]) {
      r = await call(concepts.getConceptWithChildren, { params: { id: String(QC) }, query: {}, user });
      check(`GET /concepts/:id of a removed question → 404 (${role})`, r.status === 404, `${r.status}`);
    }
    r = await call(concepts.getConceptNames, { query: { ids: `${QC},${CC}` } });
    const nameOfQC = r.body.concepts.find(c => c.id === QC);
    const nameOfCC = r.body.concepts.find(c => c.id === CC);
    check('names/batch returns "Removed question" for a removed question', nameOfQC && nameOfQC.name === 'Removed question', JSON.stringify(nameOfQC));
    check('names/batch returns the real name for a non-removed question', nameOfCC && nameOfCC.name !== 'Removed question', JSON.stringify(nameOfCC));

    r = await call(concepts.getConceptParents, { params: { id: String(CC) }, query: {}, user: null });
    check('parents of a child exclude a legally-removed parent', r.status === 404 || (r.body && !(r.body.parents || []).some(p => p.id === QC)), JSON.stringify(r.body && r.body.parents));

    r = await call(concepts.searchConcepts, { query: { q: qcName, communityId: String(cur.id) }, user: null });
    check('search excludes a removed question', r.status === 400 || (r.body && !(r.body.results || r.body.concepts || []).some(x => x.id === QC)), JSON.stringify(r.body).slice(0, 200));

    r = await call(concepts.getGraph, { query: { communityId: String(cur.id) }, user: null });
    check('graph view excludes a removed question node', r.body && r.body.nodes && !r.body.nodes.some(n => n.conceptId === QC), JSON.stringify((r.body && r.body.nodes || []).map(n => n.conceptId)));

    r = await call(feedback.getFeedbackForEdge, { params: { edgeId: String(EQC) }, user: null });
    check('feedback for a removed question\'s edge → 404', r.status === 404, `${r.status}`);

    // Concept removal does NOT cascade to descendants (edge-removal semantics): the
    // sub-questions remain valid, separately-reachable questions, so they still list.
    // The security property is that a legally-HELD child edge is excluded.
    await pool.query('UPDATE edges SET is_hidden=true, legal_hold=true WHERE id=$1', [ECC]);
    r = await call(concepts.getBatchChildrenForDiff, { body: { panes: [{ conceptId: QC, path: '' }] }, user: null });
    const diffChildren = r.body && r.body.results && r.body.results[0] ? r.body.results[0].children : [];
    check('batch-children-for-diff excludes a legally-held child edge', Array.isArray(diffChildren) && !diffChildren.some(c => c.childId === CC), JSON.stringify(diffChildren));
    await pool.query('UPDATE edges SET is_hidden=false, legal_hold=false WHERE id=$1', [ECC]);

    // Export filter (mirrors usersController query): owner's created concepts/edges
    // exclude the legally-held ones.
    const expC = (await pool.query('SELECT id FROM concepts WHERE created_by=$1 AND legal_hold=false AND id=$2', [owner.id, QC])).rows;
    check('export: a legally-held concept is excluded from concepts_created', expC.length === 0);
    const expE = (await pool.query('SELECT id FROM edges WHERE created_by=$1 AND legal_hold=false AND id=$2', [owner.id, EQC])).rows;
    check('export: a legally-held edge is excluded from edges_created', expE.length === 0);

    // =====================================================================
    // C. item 6 — a new placement of a held question is refused
    // =====================================================================
    r = await call(concepts.createRootConcept, { body: { name: qcName, attributeId: aId, communityId: cur.id }, user: { userId: owner.id } });
    check('createRoot reusing a held question\'s name → 409 legal_hold', r.status === 409 && r.body.code === 'legal_hold', `${r.status} ${JSON.stringify(r.body)}`);

    // child under the open root, but named like the held concept IN the curated community:
    // createChild derives community from the root graph, so test within the curated graph.
    // Make a second curated root to parent the child under.
    const host = await makeConcept(`Host ${uniq()}`, cur.id, owner.id);
    const EHOST = await makeRootEdge(host, aId, owner.id);
    r = await call(concepts.createChildConcept, { body: { name: qcName, parentId: host, path: '' }, user: { userId: owner.id } });
    check('createChild reusing a held question\'s name → 409 legal_hold', r.status === 409 && r.body.code === 'legal_hold', `${r.status} ${JSON.stringify(r.body)}`);

    // Import dry run that references the held question's text → conflict.
    const importController = require('./src/controllers/importController');
    const importFile = {
      format: 'orca-import/1',
      source: { key: `sec-import-${uniq()}` },
      questions: [{ id: 'q1', text: qcName, parent: null }],
      answers: [],
    };
    r = await call(importController.importGraph, { params: { id: String(cur.id) }, body: { file: importFile, dryRun: true }, user: { userId: owner.id } });
    const importConflicts = (r.body && r.body.lists && r.body.lists.conflicts) || [];
    check('import of a held question\'s text is a conflict (held for legal reasons)', importConflicts.some(c => /legal/i.test(c.reason || '')), `${r.status} ${JSON.stringify(r.body && r.body.lists)}`);

    // restore concept and confirm it reads again
    const cRemovalId = await lastRemovalId('concept', QC);
    r = await call(adminLegal.restoreRemoval, { params: { id: cRemovalId }, user: { userId: admin.id } });
    check('restore concept succeeds', r.status === 200, JSON.stringify(r.body));
    const edgeAfter = (await pool.query('SELECT is_hidden, legal_hold FROM edges WHERE id=$1', [EQC])).rows[0];
    check('restore cleared legal_hold and unhid the question\'s edge', edgeAfter.is_hidden === false && edgeAfter.legal_hold === false, JSON.stringify(edgeAfter));
    r = await call(concepts.getConceptWithChildren, { params: { id: String(QC) }, query: {}, user: null });
    check('after restore, GET /concepts/:id reads again (200)', r.status === 200, `${r.status}`);
    r = await call(concepts.getConceptNames, { query: { ids: `${QC}` } });
    check('after restore, names/batch returns the real name', r.body.concepts[0].name === qcName);

    // Overlap: a concept removal + an edge removal both covering the same edge; restoring
    // one must leave the edge held by the other.
    await legalRemove('concept', QC);
    const cRem2 = await lastRemovalId('concept', QC); created.removals.push(cRem2);
    await legalRemove('edge', EQC);
    const eRem = await lastRemovalId('edge', EQC); created.removals.push(eRem);
    await call(adminLegal.restoreRemoval, { params: { id: cRem2 }, user: { userId: admin.id } });
    const overlapState = (await pool.query('SELECT is_hidden, legal_hold FROM edges WHERE id=$1', [EQC])).rows[0];
    check('restoring one removal leaves the edge held by another active removal', overlapState.is_hidden === true && overlapState.legal_hold === true, JSON.stringify(overlapState));
    await call(adminLegal.restoreRemoval, { params: { id: eRem }, user: { userId: admin.id } });
    const overlapAfter = (await pool.query('SELECT is_hidden, legal_hold FROM edges WHERE id=$1', [EQC])).rows[0];
    check('restoring the last covering removal finally unhides the edge', overlapAfter.is_hidden === false && overlapAfter.legal_hold === false, JSON.stringify(overlapAfter));

    // Bridge (finding 10): same normalized name in two communities; a hidden placement
    // must not be bridged to.
    const bridgeName = `Bridge name ${uniq()}`;
    const commA = await makeCommunity('open', owner.id);
    const commB = await makeCommunity('open', owner.id);
    const bA = await makeConcept(bridgeName, commA.id, owner.id);
    await makeRootEdge(bA, aId, owner.id);
    const bB = await makeConcept(bridgeName, commB.id, owner.id);
    const bBedge = await makeRootEdge(bB, aId, owner.id);
    r = await call(concepts.getConceptBridges, { params: { id: String(bA) } });
    check('control: bridge lists a sibling community with a visible placement', r.body && r.body.bridges.some(b => b.conceptId === bB));
    await pool.query('UPDATE edges SET is_hidden=true WHERE id=$1', [bBedge]);
    r = await call(concepts.getConceptBridges, { params: { id: String(bA) } });
    check('bridge excludes a community whose only placement is hidden', r.body && !r.body.bridges.some(b => b.conceptId === bB));

    // =====================================================================
    // D. dev-auth gate (item 7)
    // =====================================================================
    process.env.NODE_ENV = 'development';
    process.env.ENABLE_DEV_AUTH = 'false';
    r = await call(authController.devConnectOrcid, { body: {}, user: { userId: owner.id } });
    check('dev-connect is 404 when ENABLE_DEV_AUTH is not "true"', r.status === 404, `${r.status}`);
    process.env.ENABLE_DEV_AUTH = 'true';
    r = await call(authController.devConnectOrcid, { body: {}, user: { userId: owner.id } });
    check('dev-connect is enabled (not 404) when ENABLE_DEV_AUTH="true" in dev', r.status !== 404, `${r.status}`);
    process.env.NODE_ENV = 'production';
    r = await call(authController.devConnectOrcid, { body: {}, user: { userId: owner.id } });
    check('dev-connect stays 404 in production even with the flag', r.status === 404, `${r.status}`);
    process.env.NODE_ENV = savedEnv.NODE_ENV;
    process.env.ENABLE_DEV_AUTH = savedEnv.ENABLE_DEV_AUTH;

    // =====================================================================
    // E. HTML-escaped emails (item 9)
    // =====================================================================
    const rendered = renderTemplate('<p>Hi {{username}}</p><a href="{{verifyUrl}}">Verify</a>{{#if flag}}SHOWN{{/if}}', {
      username: '<script>alert(1)</script>',
      verifyUrl: 'https://orcaconcepts.org/api/auth/verify-email?token=abc&x=1',
      flag: true,
    });
    check('email template escapes HTML in values', rendered.includes('&lt;script&gt;') && !rendered.includes('<script>'), rendered);
    check('email template keeps the verify link usable (escaped & entity in href)', rendered.includes('href="https://orcaconcepts.org/api/auth/verify-email?token=abc&amp;x=1"'), rendered);
    check('email template #if block still works', rendered.includes('SHOWN'));

    // =====================================================================
    // F. in-memory rate limiter unit (item 10)
    // =====================================================================
    const lim = createLimiter({ windowMs: 60000, max: 2, message: 'slow down' });
    function runLim() { return new Promise((resolve) => { const res = mockRes(); let nexted = false; lim({ ip: '9.9.9.9' }, res, () => { nexted = true; resolve({ nexted, status: res.statusCode, body: res.body }); }); if (!nexted) resolve({ nexted: false, status: res.statusCode, body: res.body }); }); }
    const l1 = await runLim(); const l2 = await runLim(); const l3 = await runLim();
    check('limiter allows up to max then 429s', l1.nexted && l2.nexted && !l3.nexted && l3.status === 429, JSON.stringify([l1.status, l2.status, l3.status]));
    check('limiter 429 body is a plain sentence', l3.body && l3.body.error === 'slow down');

    // =====================================================================
    // G. SSRF: range blocking + resolve-to-private refusal + redirect (item 11)
    // =====================================================================
    const ipCases = [
      ['169.254.169.254', true], ['127.0.0.1', true], ['10.1.2.3', true],
      ['100.64.0.1', true], ['192.168.1.1', true], ['224.0.0.1', true],
      ['240.0.0.1', true], ['::ffff:169.254.169.254', true], ['::1', true],
      ['8.8.8.8', false], ['1.1.1.1', false],
    ];
    let ipOk = true;
    for (const [ip, blocked] of ipCases) if (og.isBlockedIP(ip) !== blocked) { ipOk = false; check(`isBlockedIP(${ip}) === ${blocked}`, false, `got ${og.isBlockedIP(ip)}`); }
    check('isBlockedIP matrix (private/loopback/CGNAT/multicast/reserved/IPv4-mapped blocked; public allowed)', ipOk);

    // Stub DNS to simulate a host resolving to a private address (rebinding) → refused.
    dns.promises.lookup = async () => [{ address: '169.254.169.254', family: 4 }];
    let title = await og.fetchOgTitle('http://attacker-rebind.test/page');
    check('fetchOgTitle refuses a host resolving to a private address', title === null, String(title));
    // Mixed public + private addresses → refused (every address is checked).
    dns.promises.lookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }];
    title = await og.fetchOgTitle('http://attacker-mixed.test/page');
    check('fetchOgTitle refuses when ANY resolved address is private', title === null, String(title));

    // Local server that 302-redirects to a private address; with the origin host
    // stubbed to the loopback server, the fetch is refused (the target resolves private).
    const redirectServer = http.createServer((req2, res2) => { res2.writeHead(302, { Location: 'http://169.254.169.254/secret' }); res2.end(); });
    await new Promise((res2) => redirectServer.listen(0, '127.0.0.1', res2));
    const rport = redirectServer.address().port;
    dns.promises.lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    title = await og.fetchOgTitle(`http://origin.test:${rport}/`);
    check('fetchOgTitle refuses a URL that resolves to / redirects to a private address', title === null, String(title));
    redirectServer.close();
    dns.promises.lookup = realLookup;

    // Item 6: the fetcher working NORMALLY. The local loopback address is permitted
    // ONLY via the explicit allowAddress argument (never env/default) — so these pass
    // with it and fail (null) without it.
    const pageServer = http.createServer((req2, res2) => {
      if (req2.url === '/redirect') { res2.writeHead(302, { Location: '/page' }); return res2.end(); }
      if (req2.url && req2.url.startsWith('/chain/')) {
        // A redirect chain where each hop waits 3s before redirecting. 3s is under the
        // 5s per-hop inactivity timeout, so only the 8s OVERALL cap (redirects
        // included) can stop it — exercising item 1's wall-clock deadline.
        const n = parseInt(req2.url.slice('/chain/'.length), 10) || 0;
        const timer = setTimeout(() => { res2.writeHead(302, { Location: `/chain/${n + 1}` }); res2.end(); }, 3000);
        res2.on('close', () => clearTimeout(timer));
        return;
      }
      res2.writeHead(200, { 'Content-Type': 'text/html' });
      res2.end('<html><head><title>A Local Paper Title</title></head><body>x</body></html>');
    });
    await new Promise((res2) => pageServer.listen(0, '127.0.0.1', res2));
    const pport = pageServer.address().port;
    const allow = { allowAddress: '127.0.0.1' };

    const normal = await og.fetchOgTitle(`http://127.0.0.1:${pport}/page`, allow);
    check('fetchOgTitle returns the title of a normal page (Node-20 lookup hook works)', normal === 'A Local Paper Title', String(normal));

    const viaRedirect = await og.fetchOgTitle(`http://127.0.0.1:${pport}/redirect`, allow);
    check('fetchOgTitle follows a redirect to a page and returns its title', viaRedirect === 'A Local Paper Title', String(viaRedirect));

    const noAllow = await og.fetchOgTitle(`http://127.0.0.1:${pport}/page`);
    check('fetchOgTitle refuses the same local page without the allowAddress argument', noAllow === null, String(noAllow));

    const slowStart = Date.now();
    const slow = await og.fetchOgTitle(`http://127.0.0.1:${pport}/chain/0`, allow);
    const slowMs = Date.now() - slowStart;
    check('fetchOgTitle times out a slow redirect chain via the 8s overall cap', slow === null && slowMs >= 7000 && slowMs <= 10000, `${slow} in ${slowMs}ms`);
    pageServer.close();

    // =====================================================================
    // I. Item 7: a removed question with a VISIBLE sub-question (link, vote, feedback)
    //    and a second deeper placement. The removed text must appear in NO response of
    //    any item 3-5 route, for guest / reader / voter / owner. Restore brings it back.
    // =====================================================================
    const cur2 = await makeCommunity('curated', owner.id);
    const rootA = await makeConcept(`Root A ${uniq()}`, cur2.id, owner.id);
    const rootEdge = await makeRootEdge(rootA, aId, owner.id);
    const mid = await makeConcept(`Mid ${uniq()}`, cur2.id, owner.id);
    const midEdge = await makeChildEdge(rootA, mid, [rootA], aId, owner.id);
    const qc2Name = `SECRETHELD question ${uniq()}`;
    const QC2 = await makeConcept(qc2Name, cur2.id, owner.id);
    const qcEdgeA = await makeChildEdge(rootA, QC2, [rootA], aId, owner.id);         // placement 1
    const qcEdgeDeep = await makeChildEdge(mid, QC2, [rootA, mid], aId, owner.id);   // placement 2 (deeper)
    const cc2Name = `Visible sub ${uniq()}`;
    const CC2 = await makeConcept(cc2Name, cur2.id, owner.id);
    const ccEdge2 = await makeChildEdge(QC2, CC2, [rootA, QC2], aId, owner.id);      // sub-question of QC2 (stays visible)
    const lc2Url = `http://sec-cc-${uniq()}.example/paper`;
    const LC2 = await makeLink(ccEdge2, lc2Url, owner.id, true);                     // link on the sub-question
    await pool.query('INSERT INTO concept_link_votes (concept_link_id, user_id) VALUES ($1,$2)', [LC2, voter.id]); // a vote
    const lq2Url = `http://sec-qc-${uniq()}.example/paper`;
    const LQ2 = await makeLink(qcEdgeA, lq2Url, owner.id, true);                     // answer on QC2's own edge
    // Feedback: on the sub-question (stays), and two on QC2 itself (must redact on removal).
    const insFeedback = (edgeId, kind, snapshot, targetLinkId) => pool.query(
      `INSERT INTO feedback_items (community_id, edge_id, kind, target_link_id, snapshot, comment, author_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'open')`,
      [cur2.id, edgeId, kind, targetLinkId || null, JSON.stringify(snapshot), 'please review', reader.id]
    );
    await insFeedback(ccEdge2, 'general', { questionText: cc2Name });
    await insFeedback(qcEdgeA, 'general', { questionText: qc2Name });
    await insFeedback(qcEdgeA, 'edit_answer', { questionText: qc2Name, answer: { title: 'LQ2 title', url: lq2Url, comment: 'answer comment', publishedOn: '2024-01-01', publisher: 'V' } }, LQ2);
    // A combo and a tunnel referencing QC2's (soon-removed) edge.
    const comboId = (await pool.query('INSERT INTO combos (name, created_by) VALUES ($1,$2) RETURNING id', [`SEC combo ${uniq()}`, owner.id])).rows[0].id;
    created.combos.push(comboId);
    await pool.query('INSERT INTO combo_edges (combo_id, edge_id) VALUES ($1,$2),($1,$3)', [comboId, qcEdgeA, ccEdge2]);
    await pool.query('INSERT INTO tunnel_links (origin_edge_id, linked_edge_id, created_by) VALUES ($1,$2,$3)', [ccEdge2, qcEdgeA, owner.id]);

    // Remove QC2 (concept). Both its placements are hidden+held; CC2 stays visible.
    r = await legalRemove('concept', QC2);
    check('item 7: concept removal of QC2 succeeds', r.status === 200, JSON.stringify(r.body));
    created.removals.push(await lastRemovalId('concept', QC2));
    const ccStillVisible = (await pool.query('SELECT is_hidden, legal_hold FROM edges WHERE id=$1', [ccEdge2])).rows[0];
    check('item 7: the sub-question stays visible after its parent is removed', ccStillVisible.is_hidden === false && ccStillVisible.legal_hold === false, JSON.stringify(ccStillVisible));

    async function scanBodies(user, isOwner) {
      const out = [];
      const add = async (label, fn, req) => { try { const res = await call(fn, req); out.push(label + ':' + JSON.stringify(res.body)); } catch (e) { out.push(label + ':ERR:' + e.message); } };
      await add('cwc_rootA', concepts.getConceptWithChildren, { params: { id: String(rootA) }, query: {}, user });
      await add('cwc_mid', concepts.getConceptWithChildren, { params: { id: String(mid) }, query: { path: String(rootA) }, user });
      await add('cwc_CC2', concepts.getConceptWithChildren, { params: { id: String(CC2) }, query: { path: `${rootA},${QC2}` }, user });
      await add('names', concepts.getConceptNames, { query: { ids: `${QC2},${CC2},${rootA},${mid}` } });
      await add('parents_CC2', concepts.getConceptParents, { params: { id: String(CC2) }, query: {}, user });
      await add('parents_QC2', concepts.getConceptParents, { params: { id: String(QC2) }, query: {}, user });
      await add('bridges_QC2', concepts.getConceptBridges, { params: { id: String(QC2) } });
      await add('diff', concepts.getBatchChildrenForDiff, { body: { panes: [{ conceptId: rootA, path: '' }, { conceptId: mid, path: String(rootA) }, { conceptId: QC2, path: String(rootA) }] }, user });
      await add('subtree_rootA', concepts.getSubtree, { params: { id: String(rootA) }, query: {}, user });
      await add('subtree_QC2', concepts.getSubtree, { params: { id: String(QC2) }, query: { path: String(rootA) }, user });
      await add('search_qc', concepts.searchConcepts, { query: { q: qc2Name, communityId: String(cur2.id) }, user });
      await add('search_cc', concepts.searchConcepts, { query: { q: cc2Name, communityId: String(cur2.id) }, user });
      await add('graph', concepts.getGraph, { query: { communityId: String(cur2.id) }, user });
      await add('weblinks_cc', votes.getWebLinks, { params: { edgeId: String(ccEdge2) }, query: {}, user });
      await add('byurl', votes.getWebLinksByUrl, { query: { url: lc2Url }, user });
      await add('location', votes.getWebLinkLocation, { params: { linkId: String(LC2) }, user });
      await add('fb_cc', feedback.getFeedbackForEdge, { params: { edgeId: String(ccEdge2) }, user });
      await add('fb_qc', feedback.getFeedbackForEdge, { params: { edgeId: String(qcEdgeA) }, user });
      await add('page', feedback.getPageFeedback, { query: { communityId: String(cur2.id) }, user });
      await add('combo', combosCtl.getCombo, { params: { id: String(comboId) }, user });
      await add('combolinks', combosCtl.getComboLinks, { params: { id: String(comboId) }, query: {}, user });
      await add('tunnel_cc', tunnelCtl.getTunnelLinks, { params: { edgeId: String(ccEdge2) }, query: {}, user });
      if (user) {
        await add('mylinkvotes', votes.getMyLinkVotes, { user });
        await add('allvotes', votes.getAllVotes, { user, query: {} });
        await add('saves', votes.getUserSaves, { user, query: {} });
        await add('hidden_rootA', moderation.getHiddenChildren, { params: { parentId: String(rootA) }, query: {}, user });
        await add('hidden_mid', moderation.getHiddenChildren, { params: { parentId: String(mid) }, query: { path: String(rootA) }, user });
        await add('mod_comments_qc', moderation.getComments, { params: { edgeId: String(qcEdgeA) }, user });
      }
      if (isOwner) await add('inbox', feedback.getInbox, { query: { communityId: String(cur2.id) }, user });
      return out;
    }

    for (const [role, user, isOwner] of [['guest', null, false], ['reader', { userId: reader.id }, false], ['voter', { userId: voter.id }, false], ['owner', { userId: owner.id }, true]]) {
      const bodies = await scanBodies(user, isOwner);
      const leaks = bodies.filter((b) => b.includes(qc2Name));
      check(`item 7: the removed question's text appears in NO item 3-5 response (${role})`, leaks.length === 0, leaks.join(' || ').slice(0, 300));
    }
    // The visible sub-question is still reachable (not collateral-hidden).
    r = await call(concepts.getConceptWithChildren, { params: { id: String(CC2) }, query: { path: `${rootA},${QC2}` }, user: null });
    check('item 7: the visible sub-question still opens (200)', r.status === 200, `${r.status}`);

    // Restore QC2 → its text is back.
    const qc2RemovalId = await lastRemovalId('concept', QC2);
    r = await call(adminLegal.restoreRemoval, { params: { id: qc2RemovalId }, user: { userId: admin.id } });
    check('item 7: restore of QC2 succeeds', r.status === 200, JSON.stringify(r.body));
    r = await call(concepts.getConceptNames, { query: { ids: String(QC2) } });
    check('item 7: after restore, the question text is back in names/batch', r.body.concepts[0].name === qc2Name, JSON.stringify(r.body));
    r = await call(feedback.getInbox, { query: { communityId: String(cur2.id) }, user: { userId: owner.id } });
    check('item 7: after restore, the inbox snapshot shows the real text again', JSON.stringify(r.body).includes(qc2Name), 'not found after restore');

    // =====================================================================
    // H. HTTP integration — helmet headers, dev route off, 429, login timing
    // =====================================================================
    await startServer();
    let hres = await fetch(`http://localhost:${PORT}/health`);
    check('helmet: X-Content-Type-Options nosniff', hres.headers.get('x-content-type-options') === 'nosniff');
    check('helmet: X-Frame-Options DENY', hres.headers.get('x-frame-options') === 'DENY');
    check('helmet: CSP has only frame-ancestors/object-src/base-uri', (() => { const c = hres.headers.get('content-security-policy') || ''; return /frame-ancestors 'none'/.test(c) && /object-src 'none'/.test(c) && /base-uri 'self'/.test(c) && !/script-src/.test(c) && !/default-src/.test(c); })(), hres.headers.get('content-security-policy'));
    check('helmet: Referrer-Policy strict-origin-when-cross-origin', hres.headers.get('referrer-policy') === 'strict-origin-when-cross-origin');
    check('helmet: no HSTS in non-production', !hres.headers.get('strict-transport-security'));
    check('helmet: no x-powered-by', !hres.headers.get('x-powered-by'));

    r = await api('POST', '/auth/orcid/dev-begin-registration', null, {});
    check('dev-begin-registration is 404 with ENABLE_DEV_AUTH off', r.status === 404, `${r.status}`);

    // legal form limiter: 10/hour then 429
    let got429 = false, codes = [];
    for (let i = 0; i < 12; i++) { const rr = await api('POST', '/legal/infringement', null, {}); codes.push(rr.status); if (rr.status === 429) got429 = true; }
    check('legal form limiter 429s after 10/hour', got429 && codes.slice(0, 10).every(c => c !== 429) && codes[10] === 429, JSON.stringify(codes));

    // login timing: nonexistent user and wrong password both 401; nonexistent not instant
    const t0 = Date.now();
    r = await api('POST', '/auth/login', null, { identifier: `nouser_${uniq()}`, password: 'whatever-123' });
    const missingMs = Date.now() - t0;
    check('login with a nonexistent user → 401', r.status === 401, `${r.status}`);
    r = await api('POST', '/auth/login', null, { identifier: owner.username, password: 'wrong-password-123' });
    check('login with a wrong password → 401', r.status === 401, `${r.status}`);
    check('login for a nonexistent user still runs a hash compare (not instant)', missingMs >= 10, `${missingMs}ms`);

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    dns.promises.lookup = realLookup;
    process.env.ADMIN_USER_ID = savedEnv.ADMIN_USER_ID;
    process.env.ENABLE_DEV_AUTH = savedEnv.ENABLE_DEV_AUTH;
    process.env.NODE_ENV = savedEnv.NODE_ENV;
    if (serverProc) { try { serverProc.kill(); } catch (_) {} }
    // cleanup (bottom-up; edges/links/votes/feedback/combo_edges/tunnels cascade from concepts)
    for (const id of created.combos) await pool.query('DELETE FROM combos WHERE id=$1', [id]).catch(() => {});
    for (const id of created.removals) await pool.query('DELETE FROM dmca_strikes WHERE legal_removal_id=$1', [id]).catch(() => {});
    for (const id of created.removals) await pool.query('DELETE FROM legal_removals WHERE id=$1', [id]).catch(() => {});
    for (const id of created.concepts) await pool.query('DELETE FROM concepts WHERE id=$1', [id]).catch(() => {});
    for (const id of created.communities) { await pool.query('DELETE FROM community_owners WHERE community_id=$1', [id]).catch(() => {}); await pool.query('DELETE FROM communities WHERE id=$1', [id]).catch(() => {}); }
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-security.md'), `# Security sweep test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
