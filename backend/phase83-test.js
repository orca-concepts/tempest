// Phase 83 tests: the two new placement fields (communityMode, subQuestionCount),
// conceptId/graphPath on raised-by items, and the same-paper count + list
// (GET /api/votes/web-links/:linkId/same-paper). Modeled on placement-test.js and
// phase75b-test.js: this script spawns its OWN backend on PORT 5088, builds
// throwaway users / communities / graphs directly in SQL, drives the real HTTP
// endpoints, then cleans up every row it created. Writes test-results-phase83.md.
//
// Re-run: node phase83-test.js   (it spawns its own server on 5088)
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5088;
const BASE = `http://127.0.0.1:${PORT}/api`;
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

async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}
function qs(pathArr) { return pathArr && pathArr.length ? `?path=${pathArr.join(',')}` : ''; }
async function placement(id, pathArr, token) { return api('GET', `/concepts/${id}/placement${qs(pathArr)}`, token); }
const PATHEQ = (a, b) => JSON.stringify((a || []).map(Number)) === JSON.stringify((b || []).map(Number));

const created = { communities: [], users: [] };
let ctr = 0;
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 100000)}`;

let attrId;
async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id`,
    [`${name} ${u}`, 'p83-' + u, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkUser(username) {
  const u = username + uniq();
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function addOwner(communityId, userId) {
  await pool.query(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, true) ON CONFLICT DO NOTHING`, [communityId, userId]);
}
async function mkConcept(name, communityId, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concepts (name, community_id, created_by, legal_hold) VALUES ($1, $2, NULL, $3) RETURNING id`,
    [name + ' ' + uniq(), communityId, !!opts.legalHold]
  );
  return r.rows[0].id;
}
async function mkEdge(parentConceptId, childConceptId, graphPath, opts = {}) {
  const lit = '{' + graphPath.join(',') + '}';
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by, is_hidden, deleted_at, legal_hold, delete_batch_id)
     VALUES ($1, $2, $3::int[], $4, NULL, $5, $6, $7, $8) RETURNING id`,
    [parentConceptId, childConceptId, lit, attrId,
     !!opts.hidden || !!opts.deleted, opts.deleted ? new Date() : null, !!opts.legalHold,
     opts.deleted ? '33333333-3333-3333-3333-333333333333' : null]
  );
  return r.rows[0].id;
}
async function mkAnswer(edgeId, url, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by, legal_hold)
     VALUES ($1,$2,$3,$4,$5,$6,NULL,$7) RETURNING id`,
    [edgeId, url, opts.title || 'Paper', 'c', '2024-01-01', 'Venue', !!opts.legalHold]
  );
  return r.rows[0].id;
}
async function mkRaisedBy(edgeId, url, title) {
  await pool.query(`INSERT INTO edge_raised_by (edge_id, url, title, added_by) VALUES ($1,$2,$3,NULL) ON CONFLICT DO NOTHING`, [edgeId, url, title || null]);
}

let serverProc;
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}
function startServer() {
  return new Promise((resolve, reject) => {
    serverProc = spawn(process.execPath, ['src/server.js'], {
      cwd: __dirname,
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' },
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
  try {
    attrId = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} is busy — not starting a server on it`);
    await startServer();

    const owner = await mkUser('p83owner');
    const reader = await mkUser('p83reader');
    const ownerTok = tokenFor(owner);
    const readerTok = tokenFor(reader);

    // ===================================================================
    // A. placement: communityMode + subQuestionCount.
    // ===================================================================
    {
      const cid = await mkCommunity('Placement curated', 'curated');
      await addOwner(cid, owner);
      // Answered leaf (no sub-questions).
      const R = await mkConcept('A-R', cid); await mkEdge(null, R, []);
      const QA = await mkConcept('A-answered', cid); const eQA = await mkEdge(R, QA, [R]);
      await mkAnswer(eQA, 'http://p83-a-' + uniq() + '.example/p');
      let r = await placement(QA, [R], null);
      check('A: answered leaf → curated mode, subQuestionCount 0',
        r.status === 200 && r.data.communityMode === 'curated' && r.data.subQuestionCount === 0 && r.data.status === 'exact',
        JSON.stringify(r.data));

      // Question with sub-questions, including a hidden and a deleted one (not counted).
      const QP = await mkConcept('A-parent', cid); await mkEdge(R, QP, [R]);
      await mkEdge(QP, await mkConcept('A-sub1', cid), [R, QP]);
      await mkEdge(QP, await mkConcept('A-sub2', cid), [R, QP]);
      await mkEdge(QP, await mkConcept('A-subHidden', cid), [R, QP], { hidden: true });
      await mkEdge(QP, await mkConcept('A-subDeleted', cid), [R, QP], { deleted: true });
      r = await placement(QP, [R], null);
      check('A: question with 2 visible sub-questions → subQuestionCount 2 (hidden/deleted not counted)',
        r.status === 200 && r.data.subQuestionCount === 2, JSON.stringify(r.data));

      // Root question (subQuestionCount of its root placement).
      const RootQ = await mkConcept('A-rootq', cid); await mkEdge(null, RootQ, []);
      await mkEdge(RootQ, await mkConcept('A-rootsub', cid), [RootQ]);
      r = await placement(RootQ, [], null);
      check('A: root question → exact, empty path, subQuestionCount 1',
        r.status === 200 && r.data.status === 'exact' && PATHEQ(r.data.path, []) && r.data.subQuestionCount === 1,
        JSON.stringify(r.data));

      // Moved question → subQuestionCount of the NEW placement.
      const QM = await mkConcept('A-moved', cid); const eQM = await mkEdge(R, QM, [R]);
      const SIB = await mkConcept('A-sib', cid); const eSIB = await mkEdge(R, SIB, [R]);
      await mkEdge(QM, await mkConcept('A-movedsub', cid), [R, QM]);
      const mv = await api('POST', '/concepts/move-into-sibling', ownerTok, { selectedEdgeIds: [eQM], targetEdgeId: eSIB });
      check('A: control move succeeds', mv.status === 200, JSON.stringify(mv.data));
      r = await placement(QM, [R], null);
      check('A: moved question → status moved, subQuestionCount 1 at the new place',
        r.status === 200 && r.data.status === 'moved' && PATHEQ(r.data.path, [R, SIB]) && r.data.subQuestionCount === 1,
        JSON.stringify(r.data));

      // Removed (soft-deleted) → subQuestionCount 0.
      const QD = await mkConcept('A-removed', cid); await mkEdge(R, QD, [R], { deleted: true });
      r = await placement(QD, [R], null);
      check('A: removed question → status removed, subQuestionCount 0',
        r.status === 200 && r.data.status === 'removed' && r.data.subQuestionCount === 0, JSON.stringify(r.data));
    }
    {
      // Open community → communityMode 'open'.
      const cid = await mkCommunity('Placement open', 'open');
      const Q = await mkConcept('A-openq', cid); await mkEdge(null, Q, []);
      const r = await placement(Q, [], null);
      check('A: open community → communityMode "open"', r.status === 200 && r.data.communityMode === 'open', JSON.stringify(r.data));
    }

    // ===================================================================
    // B. raised-by items carry conceptId/graphPath (null without a linkId).
    // ===================================================================
    {
      const cid = await mkCommunity('RaisedBy', 'curated');
      await addOwner(cid, owner);
      const R = await mkConcept('B-R', cid); await mkEdge(null, R, []);
      // The paper's answered question (sibling of the raiser).
      const QAns = await mkConcept('B-answer-q', cid); const eQAns = await mkEdge(R, QAns, [R]);
      const PAPER = 'http://p83-raised-' + uniq() + '.example/p';
      await mkAnswer(eQAns, PAPER);
      // The raiser: a root question whose raised_by includes the paper (linkId) and a
      // second URL with no answer in the community (linkId/conceptId/graphPath null).
      const QRaiser = await mkConcept('B-raiser', cid); const eRaiser = await mkEdge(null, QRaiser, []);
      await mkRaisedBy(eRaiser, PAPER, 'Known paper');
      await mkRaisedBy(eRaiser, 'http://p83-noanswer-' + uniq() + '.example/x', 'No answer here');

      const root = await api('GET', `/concepts/root?communityId=${cid}`, null);
      const raiserRow = (root.data.concepts || []).find((c) => c.id === QRaiser);
      const withLink = (raiserRow && raiserRow.raisedBy || []).find((it) => it.url === PAPER);
      const noLink = (raiserRow && raiserRow.raisedBy || []).find((it) => it.url !== PAPER);
      check('B: raised-by item with an answer carries the right conceptId and graphPath',
        !!withLink && withLink.linkId != null && withLink.conceptId === QAns && PATHEQ(withLink.graphPath, [R]),
        JSON.stringify(withLink));
      check('B: raised-by item with no answer has null linkId, conceptId and graphPath',
        !!noLink && noLink.linkId == null && noLink.conceptId == null && noLink.graphPath == null,
        JSON.stringify(noLink));
    }

    // ===================================================================
    // C. same-paper: count == list; own question excluded; visibility; cross-community;
    //    guest; 404; open community.
    // ===================================================================
    {
      const cid = await mkCommunity('SamePaper', 'curated');
      await addOwner(cid, owner);
      const R = await mkConcept('C-R', cid); await mkEdge(null, R, []);
      const G = await mkConcept('C-G', cid); await mkEdge(R, G, [R]);
      const PAPER = 'http://p83-same-' + uniq() + '.example/p';
      // Target answer on Q1 (sibling of Q2 under R). Q3 under G (different parent).
      const Q1 = await mkConcept('C-Q1', cid); const eQ1 = await mkEdge(R, Q1, [R]);
      const Q2 = await mkConcept('C-Q2', cid); const eQ2 = await mkEdge(R, Q2, [R]);
      const Q3 = await mkConcept('C-Q3', cid); const eQ3 = await mkEdge(G, Q3, [R, G]);
      const target = await mkAnswer(eQ1, PAPER);
      await mkAnswer(eQ2, PAPER);         // same parent (on this page)
      await mkAnswer(eQ3, PAPER);         // different parent
      // Same URL on a SECOND answer of Q1 — must not add a question (same question).
      await mkAnswer(eQ1, PAPER);
      // Hidden / deleted / legal-held questions and a legal-held answer — excluded.
      const QH = await mkConcept('C-QH', cid); const eQH = await mkEdge(R, QH, [R], { hidden: true }); await mkAnswer(eQH, PAPER);
      const QDd = await mkConcept('C-QDel', cid); const eQDd = await mkEdge(R, QDd, [R], { deleted: true }); await mkAnswer(eQDd, PAPER);
      const QL = await mkConcept('C-QLegal', cid); const eQL = await mkEdge(R, QL, [R], { legalHold: true }); await mkAnswer(eQL, PAPER);
      const QA2 = await mkConcept('C-QHeldAns', cid); const eQA2 = await mkEdge(R, QA2, [R]); await mkAnswer(eQA2, PAPER, { legalHold: true });
      // Another community with the same URL — never included.
      const cidOther = await mkCommunity('SamePaperOther', 'curated');
      await addOwner(cidOther, owner);
      const RO = await mkConcept('C-RO', cidOther); await mkEdge(null, RO, []);
      const QO = await mkConcept('C-QO', cidOther); const eQO = await mkEdge(RO, QO, [RO]); await mkAnswer(eQO, PAPER);

      const sp = await api('GET', `/votes/web-links/${target}/same-paper`, null);
      const names = (sp.data.questions || []).map((q) => q.conceptId).sort((a, b) => a - b);
      check('C: same-paper count equals list length', sp.status === 200 && sp.data.count === (sp.data.questions || []).length, JSON.stringify({ c: sp.data.count, n: (sp.data.questions || []).length }));
      check('C: list is exactly the two visible OTHER questions (Q2, Q3)',
        sp.data.count === 2 && JSON.stringify(names) === JSON.stringify([Q2, Q3].sort((a, b) => a - b)),
        JSON.stringify({ names, want: [Q2, Q3] }));
      check('C: the answer\'s own question (Q1) is not in the list', !(sp.data.questions || []).some((q) => q.conceptId === Q1), JSON.stringify(names));
      const q2row = (sp.data.questions || []).find((q) => q.conceptId === Q2);
      const q3row = (sp.data.questions || []).find((q) => q.conceptId === Q3);
      check('C: same-parent question is first and flagged sameParent/on this page',
        sp.data.questions[0] && sp.data.questions[0].conceptId === Q2 && q2row.sameParent === true, JSON.stringify(sp.data.questions));
      check('C: the different-parent question is not sameParent and carries its parentName',
        q3row && q3row.sameParent === false && typeof q3row.parentName === 'string', JSON.stringify(q3row));
      check('C: hidden / deleted / legally-held questions and a legal-held answer are excluded',
        !(sp.data.questions || []).some((q) => [QH, QDd, QL, QA2].includes(q.conceptId)), JSON.stringify(names));
      check('C: another community with the same URL is never included',
        !(sp.data.questions || []).some((q) => q.conceptId === QO), JSON.stringify(names));

      // samePaperCount on the per-answer reads matches.
      const wl = await api('GET', `/votes/web-links/${eQ1}`, null);
      const targetWl = (wl.data.webLinks || []).find((l) => l.id === target);
      check('C: GET /votes/web-links/:edgeId carries samePaperCount == list count',
        targetWl && targetWl.samePaperCount === 2, JSON.stringify({ spc: targetWl && targetWl.samePaperCount }));
      const kids = await api('GET', `/concepts/${R}`, null);
      const q1child = (kids.data.children || []).find((c) => c.id === Q1);
      const q1ans = q1child && (q1child.answers || []).find((a) => a.id === target);
      check('C: GET /concepts/:id child answer carries samePaperCount',
        q1ans && q1ans.samePaperCount === 2, JSON.stringify({ a: q1ans && q1ans.samePaperCount }));

      // Guest and logged-in get the same answer.
      const spUser = await api('GET', `/votes/web-links/${target}/same-paper`, readerTok);
      check('C: guest and logged-in user get the same same-paper response',
        JSON.stringify(sp.data) === JSON.stringify(spUser.data), JSON.stringify({ g: sp.data.count, u: spUser.data.count }));

      // 404 for an unknown or not-visible answer.
      const un = await api('GET', `/votes/web-links/999999999/same-paper`, null);
      check('C: unknown answer id → 404', un.status === 404, JSON.stringify({ s: un.status }));
      const heldAnsSp = await api('GET', `/votes/web-links/${await (async () => {
        const r = await pool.query('SELECT id FROM concept_links WHERE edge_id=$1', [eQA2]); return r.rows[0].id;
      })()}/same-paper`, null);
      check('C: a legally-held answer → 404 (not visible)', heldAnsSp.status === 404, JSON.stringify({ s: heldAnsSp.status }));
    }
    {
      // Open community → { count: 0, questions: [] }.
      const cid = await mkCommunity('SamePaperOpenMode', 'open');
      const R = await mkConcept('C-open-R', cid); await mkEdge(null, R, []);
      const Q1 = await mkConcept('C-open-Q1', cid); const eQ1 = await mkEdge(R, Q1, [R]);
      const Q2 = await mkConcept('C-open-Q2', cid); const eQ2 = await mkEdge(R, Q2, [R]);
      const U = 'http://p83-open-' + uniq() + '.example/p';
      const target = await mkAnswer(eQ1, U); await mkAnswer(eQ2, U);
      const sp = await api('GET', `/votes/web-links/${target}/same-paper`, null);
      check('C: open community → { count: 0, questions: [] }',
        sp.status === 200 && sp.data.count === 0 && (sp.data.questions || []).length === 0, JSON.stringify(sp.data));
    }

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    if (serverProc) { try { serverProc.kill(); } catch (_) {} }
    for (const id of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [id]).catch(() => {});
      await pool.query('DELETE FROM community_owners WHERE community_id=$1', [id]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [id]).catch(() => {});
    }
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-phase83.md'), `# Phase 83 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
