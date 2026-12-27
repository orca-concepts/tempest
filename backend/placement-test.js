// Placement-lookup tests for GET /api/concepts/:id/placement (the fix that lets an
// old /concept/:id?path= link still open the question after a move/import changed
// its path). Data helpers are modeled on phase73-test.js; the self-starting server
// is modeled on phase-security-test.js. This script spawns its OWN backend on PORT
// 5097, builds throwaway users / communities / graphs, drives the real
// move-into-sibling, group-under-new-parent and community import endpoints over
// HTTP, then cleans up every row it created (even on failure). Writes
// test-results-placement.md.
//
// Re-run: node placement-test.js   (it spawns its own server on 5097)
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5097;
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

// GET the placement for a question. `pathArr` is the link's root-to-parent ids
// (array); undefined/empty → a root link (no path param).
function qs(pathArr) {
  return pathArr && pathArr.length ? `?path=${pathArr.join(',')}` : '';
}
async function placement(id, pathArr, token) {
  return api('GET', `/concepts/${id}/placement${qs(pathArr)}`, token);
}
async function getConcept(id, pathArr, token) {
  return api('GET', `/concepts/${id}${qs(pathArr)}`, token);
}

const created = { communities: [], users: [] };
let ctr = 0;
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 100000)}`;

let attrId;
async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id`,
    [`${name} ${u}`, 'plc-' + u, mode]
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
  await pool.query(`INSERT INTO community_owners (community_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [communityId, userId]);
}
async function mkConcept(name, communityId, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concepts (name, community_id, created_by, legal_hold) VALUES ($1, $2, NULL, $3) RETURNING id`,
    [name, communityId, !!opts.legalHold]
  );
  return r.rows[0].id;
}
// Insert an edge. parentConceptId null + empty path → a root edge.
async function mkEdge(parentConceptId, childConceptId, graphPath, opts = {}) {
  const lit = '{' + graphPath.join(',') + '}';
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by, is_hidden, deleted_at, legal_hold, delete_batch_id)
     VALUES ($1, $2, $3::int[], $4, NULL, $5, $6, $7, $8) RETURNING id`,
    [parentConceptId, childConceptId, lit, attrId,
     !!opts.hidden || !!opts.deleted, opts.deleted ? new Date() : null, !!opts.legalHold,
     opts.deleted ? '22222222-2222-2222-2222-222222222222' : null]
  );
  return r.rows[0].id;
}
async function mkLink(edgeId, url, curated) {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by)
     VALUES ($1,$2,$3,$4,$5,$6,NULL) RETURNING id`,
    [edgeId, url, 'Placement paper', 'c', curated ? '2024-01-01' : null, curated ? 'Venue' : null]
  );
  return r.rows[0].id;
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

const PATHEQ = (a, b) => JSON.stringify((a || []).map(Number)) === JSON.stringify((b || []).map(Number));

(async () => {
  try {
    attrId = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} is busy — not starting a server on it`);
    await startServer();

    const owner = await mkUser('plcowner');
    const reader = await mkUser('plcreader');
    const ownerTok = tokenFor(owner);
    const readerTok = tokenFor(reader);

    // ===================================================================
    // 1. Unmoved question returns `exact` with the same path.
    // ===================================================================
    {
      const cid = await mkCommunity('Exact', 'open');
      // root question
      const QR = await mkConcept('Root unmoved ' + uniq(), cid);
      await mkEdge(null, QR, []);
      let r = await placement(QR, [], null);
      check('1: root question → exact, empty path', r.status === 200 && r.data.status === 'exact' && PATHEQ(r.data.path, []), JSON.stringify(r.data));

      // three levels deep: R → G1 → G2 → Q3
      const R = await mkConcept('R depth ' + uniq(), cid); await mkEdge(null, R, []);
      const G1 = await mkConcept('G1 ' + uniq(), cid); await mkEdge(R, G1, [R]);
      const G2 = await mkConcept('G2 ' + uniq(), cid); await mkEdge(G1, G2, [R, G1]);
      const Q3 = await mkConcept('Q3 deep ' + uniq(), cid); await mkEdge(G2, Q3, [R, G1, G2]);
      r = await placement(Q3, [R, G1, G2], null);
      check('1: three-levels-deep question → exact with same path',
        r.status === 200 && r.data.status === 'exact' && PATHEQ(r.data.path, [R, G1, G2]), JSON.stringify(r.data));
    }

    // ===================================================================
    // 2. Move a question (real POST /move-into-sibling). Old path → moved.
    // ===================================================================
    {
      const cid = await mkCommunity('MoveQ', 'curated');
      await addOwner(cid, owner);
      const R = await mkConcept('R2 ' + uniq(), cid); await mkEdge(null, R, []);
      const Q = await mkConcept('Q2 moved ' + uniq(), cid); const eQ = await mkEdge(R, Q, [R]);
      const B = await mkConcept('B2 sib ' + uniq(), cid); const eB = await mkEdge(R, B, [R]);
      const SUB = await mkConcept('Sub of Q2 ' + uniq(), cid); await mkEdge(Q, SUB, [R, Q]);
      await mkLink(eQ, 'http://plc-ans-' + uniq() + '.example/p', true);

      // Control: before the move the old path resolves normally.
      let probe = await getConcept(Q, [R], null);
      check('2: control — old path resolves before the move (non-null currentEdgeId)',
        probe.status === 200 && probe.data.currentEdgeId != null, JSON.stringify({ e: probe.data.currentEdgeId }));

      // Real move: Q into its sibling B.
      const mv = await api('POST', '/concepts/move-into-sibling', ownerTok, { selectedEdgeIds: [eQ], targetEdgeId: eB });
      check('2: real move-into-sibling succeeds', mv.status === 200 && mv.data.movedCount === 1, JSON.stringify(mv.data));

      // Confirm the bug: after the move the old path has a null currentEdgeId.
      probe = await getConcept(Q, [R], null);
      check('2: the bug — old path has null currentEdgeId after the move',
        probe.data.currentEdgeId === null, JSON.stringify({ e: probe.data.currentEdgeId }));

      const r = await placement(Q, [R], null);
      check('2: old path → moved, returns the new path [R,B]',
        r.status === 200 && r.data.status === 'moved' && PATHEQ(r.data.path, [R, B]), JSON.stringify(r.data));

      // The returned path gives the answers and sub-questions.
      const nowPage = await getConcept(Q, r.data.path, null);
      check('2: returned path gives currentEdgeId + the sub-question + the answer',
        nowPage.data.currentEdgeId != null &&
        (nowPage.data.children || []).some((c) => c.id === SUB) &&
        (nowPage.data.currentAnswers || []).length === 1, JSON.stringify({ edge: nowPage.data.currentEdgeId, kids: (nowPage.data.children || []).map(c => c.id), ans: (nowPage.data.currentAnswers || []).length }));
    }

    // ===================================================================
    // 3. Move a GOAL above the question (not the question). Old link resolves.
    // ===================================================================
    {
      const cid = await mkCommunity('MoveGoal', 'curated');
      await addOwner(cid, owner);
      const R = await mkConcept('R3 ' + uniq(), cid); await mkEdge(null, R, []);
      const G = await mkConcept('G3 goal ' + uniq(), cid); const eG = await mkEdge(R, G, [R]);
      const H = await mkConcept('H3 sib ' + uniq(), cid); const eH = await mkEdge(R, H, [R]);
      const Q = await mkConcept('Q3 under goal ' + uniq(), cid); await mkEdge(G, Q, [R, G]);

      const mv = await api('POST', '/concepts/move-into-sibling', ownerTok, { selectedEdgeIds: [eG], targetEdgeId: eH });
      check('3: real move of the goal G into H succeeds', mv.status === 200, JSON.stringify(mv.data));

      const r = await placement(Q, [R, G], null);
      check('3: the question\'s old link → moved, path now [R,H,G]',
        r.status === 200 && r.data.status === 'moved' && PATHEQ(r.data.path, [R, H, G]), JSON.stringify(r.data));
      const page = await getConcept(Q, r.data.path, null);
      check('3: returned path resolves (non-null currentEdgeId)', page.data.currentEdgeId != null, JSON.stringify({ e: page.data.currentEdgeId }));
    }

    // ===================================================================
    // 4. A root question grouped under a new parent (real group-under-new-parent).
    //    Its old link has no path and still resolves.
    // ===================================================================
    {
      const cid = await mkCommunity('GroupRoot', 'curated');
      await addOwner(cid, owner);
      const Q = await mkConcept('Q4 root ' + uniq(), cid); const eQ = await mkEdge(null, Q, []);
      const gr = await api('POST', '/concepts/group-under-new-parent', ownerTok, { selectedEdgeIds: [eQ], name: 'New goal 4 ' + uniq() });
      check('4: real group-under-new-parent succeeds', gr.status >= 200 && gr.status < 300 && gr.data.newConceptId, JSON.stringify(gr.data));
      const NG = gr.data.newConceptId;
      const r = await placement(Q, [], null);
      check('4: old root link (empty path) → moved, path now [NewGoal]',
        r.status === 200 && r.data.status === 'moved' && PATHEQ(r.data.path, [NG]), JSON.stringify(r.data));
    }

    // ===================================================================
    // 5. Re-import moves a question (real POST /communities/:id/import). Old link resolves.
    // ===================================================================
    {
      const cid = await mkCommunity('Import', 'curated');
      await addOwner(cid, owner);
      const base = {
        format: 'orca-import/1',
        source: { key: 'test:placement-import', name: 'placement', version: '1', generated_on: '2026-12-18' },
        tag_groups: [],
        questions: [
          { id: 'q1', text: 'Import root ' + uniq(), parent: null },
          { id: 'q2', text: 'Import goal A ' + uniq(), parent: 'q1' },
          { id: 'q3', text: 'Import goal B ' + uniq(), parent: 'q1' },
          { id: 'q4', text: 'Import question ' + uniq(), parent: 'q2' },
        ],
        answers: [],
      };
      await api('POST', `/communities/${cid}/import`, ownerTok, { file: base, dryRun: true });
      let imp = await api('POST', `/communities/${cid}/import`, ownerTok, { file: base, dryRun: false });
      const nConcepts = (await pool.query('SELECT COUNT(*)::int c FROM concepts WHERE community_id=$1', [cid])).rows[0].c;
      check('5: first import creates the 4 questions', imp.status === 200 && nConcepts === 4, JSON.stringify({ s: imp.status, counts: imp.data && imp.data.counts, nConcepts }));

      const idOf = async (text) => (await pool.query(
        `SELECT e.child_id, e.graph_path FROM edges e JOIN concepts c ON c.id = e.child_id WHERE c.community_id=$1 AND c.name=$2`,
        [cid, text])).rows[0];
      const q1 = await idOf(base.questions[0].text);
      const q2 = await idOf(base.questions[1].text);
      const q3 = await idOf(base.questions[2].text);
      const q4 = await idOf(base.questions[3].text);
      if (!q1 || !q2 || !q3 || !q4) throw new Error('import did not create all questions: ' + JSON.stringify({ q1, q2, q3, q4 }));
      const oldPath = (q4.graph_path || []).map(Number); // [q1, q2]
      check('5: control — q4 imported under q2', PATHEQ(oldPath, [q1.child_id, q2.child_id]), JSON.stringify(oldPath));

      // Re-import with q4 moved under q3.
      const changed = JSON.parse(JSON.stringify(base));
      changed.questions[3].parent = 'q3';
      imp = await api('POST', `/communities/${cid}/import`, ownerTok, { file: changed, dryRun: false });
      check('5: re-import applies the move', imp.status === 200 && imp.data.counts.moved >= 1, JSON.stringify(imp.data && imp.data.counts));

      const r = await placement(q4.child_id, oldPath, null);
      check('5: the question\'s old (pre-reimport) link → moved, new path [q1,q3]',
        r.status === 200 && r.data.status === 'moved' && PATHEQ(r.data.path, [q1.child_id, q3.child_id]), JSON.stringify(r.data));
      const page = await getConcept(q4.child_id, r.data.path, null);
      check('5: returned path resolves', page.data.currentEdgeId != null, JSON.stringify({ e: page.data.currentEdgeId }));
    }

    // ===================================================================
    // 6. Open community, question under two+ parents: exact stays exact; a wrong
    //    path picks the placement sharing the most ids; each tie-break covered.
    // ===================================================================
    {
      const cid = await mkCommunity('TwoParents', 'open');
      const G1 = await mkConcept('6-G1 ' + uniq(), cid); await mkEdge(null, G1, []);
      const G2 = await mkConcept('6-G2 ' + uniq(), cid); await mkEdge(null, G2, []);
      const G3 = await mkConcept('6-G3 ' + uniq(), cid); await mkEdge(null, G3, []);
      const Z  = await mkConcept('6-Z  ' + uniq(), cid); await mkEdge(null, Z, []);
      const A  = await mkConcept('6-A  ' + uniq(), cid);
      const B  = await mkConcept('6-B  ' + uniq(), cid);
      await mkEdge(G1, A, [G1]); await mkEdge(G2, A, [G2]); await mkEdge(G3, A, [G3]); await mkEdge(G1, B, [G1]);
      const Q = await mkConcept('6-Q ' + uniq(), cid);
      const eExact = await mkEdge(A, Q, [G1, A]); // [G1,A]
      const eG2A   = await mkEdge(A, Q, [G2, A]); // [G2,A]
      const eG3A   = await mkEdge(A, Q, [G3, A]); // [G3,A]
      await mkEdge(B, Q, [G1, B]);                // [G1,B]

      let r = await placement(Q, [G1, A], null);
      check('6a: exact path stays exact', r.status === 200 && r.data.status === 'exact' && PATHEQ(r.data.path, [G1, A]), JSON.stringify(r.data));

      // Wrong path sharing 2 ids with [G1,A] (as a set) but not equal to it.
      r = await placement(Q, [A, G1], null);
      check('6b: wrong path → moved, picks the placement sharing the most ids ([G1,A])',
        r.data.status === 'moved' && PATHEQ(r.data.path, [G1, A]), JSON.stringify(r.data));

      // Tie on shared-ids (1 each): [G2,A] (parent A) vs [G1,B] (parent B); requested
      // parent B → same-direct-parent tie-break picks [G1,B].
      r = await placement(Q, [G2, B], null);
      check('6c: shared-ids tie → same-direct-parent tie-break picks [G1,B]',
        r.data.status === 'moved' && PATHEQ(r.data.path, [G1, B]), JSON.stringify(r.data));

      // Tie on shared-ids (1) AND same parent (A) across [G1,A],[G2,A],[G3,A]
      // (requested [Z,A]; Z shares nothing) → lowest edge id wins.
      const lowest = [[eExact, [G1, A]], [eG2A, [G2, A]], [eG3A, [G3, A]]].sort((a, b) => a[0] - b[0])[0][1];
      r = await placement(Q, [Z, A], null);
      check('6d: shared-ids + same-parent tie → lowest edge id wins',
        r.data.status === 'moved' && PATHEQ(r.data.path, lowest), JSON.stringify({ got: r.data.path, expected: lowest }));
    }

    // ===================================================================
    // 7. Soft-deleted question → `removed`.
    // ===================================================================
    {
      // 7a: a single soft-deleted placement, requested at its exact path.
      const cid = await mkCommunity('Removed', 'open');
      const SR = await mkConcept('7-SR ' + uniq(), cid); await mkEdge(null, SR, []);
      const Q7 = await mkConcept('7-Q ' + uniq(), cid); await mkEdge(SR, Q7, [SR], { deleted: true });
      let r = await placement(Q7, [SR], null);
      check('7a: soft-deleted question at its exact path → removed',
        r.status === 200 && r.data.status === 'removed' && PATHEQ(r.data.path, [SR]), JSON.stringify(r.data));
      let page = await getConcept(Q7, r.data.path, null);
      check('7a: the returned path gives currentEdgeDeleted: true', page.data.currentEdgeDeleted === true, JSON.stringify({ d: page.data.currentEdgeDeleted }));

      // 7b: a soft-deleted question whose goal above was really moved — old link
      //     still resolves to `removed` at the edge's current (moved) path.
      const cid2 = await mkCommunity('RemovedMoved', 'curated');
      await addOwner(cid2, owner);
      const R = await mkConcept('7b-R ' + uniq(), cid2); await mkEdge(null, R, []);
      const SG = await mkConcept('7b-SG goal ' + uniq(), cid2); const eSG = await mkEdge(R, SG, [R]);
      const T = await mkConcept('7b-T sib ' + uniq(), cid2); const eT = await mkEdge(R, T, [R]);
      const Q7b = await mkConcept('7b-Q ' + uniq(), cid2); await mkEdge(SG, Q7b, [R, SG], { deleted: true });
      const mv = await api('POST', '/concepts/move-into-sibling', ownerTok, { selectedEdgeIds: [eSG], targetEdgeId: eT });
      check('7b: real move of the goal above the soft-deleted question succeeds', mv.status === 200, JSON.stringify(mv.data));
      r = await placement(Q7b, [R, SG], null);
      check('7b: old link of a soft-deleted question after the goal moved → removed, path [R,T,SG]',
        r.data.status === 'removed' && PATHEQ(r.data.path, [R, T, SG]), JSON.stringify(r.data));
      page = await getConcept(Q7b, r.data.path, null);
      check('7b: the returned path gives currentEdgeDeleted: true', page.data.currentEdgeDeleted === true, JSON.stringify({ d: page.data.currentEdgeDeleted }));

      // 7c: deleted at one placement but visible at another → moved (not removed).
      const cid3 = await mkCommunity('RemovedVsVisible', 'open');
      const PA = await mkConcept('7c-PA ' + uniq(), cid3); await mkEdge(null, PA, []);
      const PB = await mkConcept('7c-PB ' + uniq(), cid3); await mkEdge(null, PB, []);
      const Q7c = await mkConcept('7c-Q ' + uniq(), cid3);
      await mkEdge(PA, Q7c, [PA], { deleted: true });
      await mkEdge(PB, Q7c, [PB]);
      r = await placement(Q7c, [PA], null);
      check('7c: deleted at [PA] but visible at [PB] → moved to [PB]',
        r.data.status === 'moved' && PATHEQ(r.data.path, [PB]), JSON.stringify(r.data));
    }

    // ===================================================================
    // 8. A placement beneath a HIDDEN ancestor is not chosen as `moved`.
    // ===================================================================
    {
      const cid = await mkCommunity('HiddenAncestor', 'open');
      const Hroot = await mkConcept('8-Hroot ' + uniq(), cid); await mkEdge(null, Hroot, [], { hidden: true });
      const Vroot = await mkConcept('8-Vroot ' + uniq(), cid); await mkEdge(null, Vroot, []);
      const Q8 = await mkConcept('8-Q ' + uniq(), cid);
      const eHid = await mkEdge(Hroot, Q8, [Hroot]); // under hidden root — created first (lower id)
      const eVis = await mkEdge(Vroot, Q8, [Vroot]);
      check('8: control — the hidden-ancestor placement has the lower edge id (would win a tie)', eHid < eVis, `${eHid} < ${eVis}`);
      const r = await placement(Q8, [999999999], null); // shares nothing with either
      check('8: moved picks the visible placement [Vroot], never the hidden-ancestor one',
        r.data.status === 'moved' && PATHEQ(r.data.path, [Vroot]), JSON.stringify(r.data));
    }

    // ===================================================================
    // 9. A legally-removed question → 404; a placement under legal hold is never returned.
    // ===================================================================
    {
      const cid = await mkCommunity('Legal', 'open');
      // 9a: concept under legal hold → 404.
      const Q9 = await mkConcept('9-Q held ' + uniq(), cid, { legalHold: true }); await mkEdge(null, Q9, []);
      let r = await placement(Q9, [], null);
      check('9a: legally-removed (concept legal_hold) question → 404', r.status === 404, JSON.stringify({ s: r.status }));

      // 9b: one edge legal-held at [GP1], one visible at [GP2]; never returns the held one.
      const GP1 = await mkConcept('9-GP1 ' + uniq(), cid); await mkEdge(null, GP1, []);
      const GP2 = await mkConcept('9-GP2 ' + uniq(), cid); await mkEdge(null, GP2, []);
      const Q9b = await mkConcept('9-Q split ' + uniq(), cid);
      await mkEdge(GP1, Q9b, [GP1], { legalHold: true });
      await mkEdge(GP2, Q9b, [GP2]);
      r = await placement(Q9b, [GP1], null);
      check('9b: requesting the legal-held path → moved to the visible [GP2] (held placement never returned)',
        r.status === 200 && r.data.status === 'moved' && PATHEQ(r.data.path, [GP2]), JSON.stringify(r.data));
    }

    // ===================================================================
    // 10. Unknown id / non-numeric id → 404; junk in `path` does not 500.
    // ===================================================================
    {
      let r = await placement(999999999, [], null);
      check('10: unknown id → 404', r.status === 404, JSON.stringify({ s: r.status }));
      r = await api('GET', '/concepts/not-a-number/placement', null);
      check('10: non-numeric id → 404', r.status === 404, JSON.stringify({ s: r.status }));

      // A real question with junk path: letters, negatives, and 200 entries.
      const cid = await mkCommunity('Junk', 'open');
      const Q = await mkConcept('10-Q ' + uniq(), cid); await mkEdge(null, Q, []);
      const junk = ['abc', '-5', '0', '3.5'].concat(Array.from({ length: 200 }, (_, i) => String(i + 1))).join(',');
      r = await api('GET', `/concepts/${Q}/placement?path=${encodeURIComponent(junk)}`, null);
      check('10: junk path (letters, negatives, 200 entries) does not 500',
        r.status === 200 && ['exact', 'moved', 'removed', 'none'].includes(r.data && r.data.status),
        JSON.stringify({ s: r.status, st: r.data && r.data.status }));
    }

    // ===================================================================
    // 11. A guest and a logged-in user get the same answer.
    // ===================================================================
    {
      const cid = await mkCommunity('GuestVsUser', 'curated');
      await addOwner(cid, owner);
      const R = await mkConcept('11-R ' + uniq(), cid); await mkEdge(null, R, []);
      const Q = await mkConcept('11-Q ' + uniq(), cid); const eQ = await mkEdge(R, Q, [R]);
      const B = await mkConcept('11-B ' + uniq(), cid); const eB = await mkEdge(R, B, [R]);
      await api('POST', '/concepts/move-into-sibling', ownerTok, { selectedEdgeIds: [eQ], targetEdgeId: eB });
      const guest = await placement(Q, [R], null);
      const user = await placement(Q, [R], readerTok);
      check('11: guest and logged-in user get identical placement',
        guest.status === user.status && JSON.stringify(guest.data) === JSON.stringify(user.data),
        JSON.stringify({ guest: guest.data, user: user.data }));
    }

    // ===================================================================
    // 12. GET /:id/community and GET /:id still work (route order is right).
    // ===================================================================
    {
      const cid = await mkCommunity('RouteOrder', 'open');
      const Q = await mkConcept('12-Q ' + uniq(), cid); await mkEdge(null, Q, []);
      const comm = await getConcept(Q, [], null); // GET /:id
      check('12: GET /concepts/:id still works', comm.status === 200 && comm.data.concept && comm.data.concept.id === Q, JSON.stringify({ s: comm.status }));
      const c = await api('GET', `/concepts/${Q}/community`, null);
      check('12: GET /concepts/:id/community still works', c.status === 200 && c.data.communityId === cid, JSON.stringify(c.data));
    }

    // ===================================================================
    // Timing on the largest local community.
    // ===================================================================
    {
      const big = (await pool.query(
        `SELECT community_id, COUNT(*)::int AS n FROM concepts WHERE community_id IS NOT NULL
         GROUP BY community_id ORDER BY n DESC LIMIT 1`)).rows[0];
      if (big) {
        // A question deep in that community: the edge with the longest graph_path.
        const sample = (await pool.query(
          `SELECT e.child_id, e.graph_path FROM edges e JOIN concepts c ON c.id = e.child_id
           WHERE c.community_id = $1 AND e.is_hidden = false
           ORDER BY COALESCE(array_length(e.graph_path, 1), 0) DESC, e.id ASC LIMIT 1`,
          [big.community_id])).rows[0];
        if (sample) {
          const p = (sample.graph_path || []).map(Number);
          const t0 = process.hrtime.bigint();
          const r = await placement(sample.child_id, p, null);
          const ms = Number(process.hrtime.bigint() - t0) / 1e6;
          results.push(`- timing: placement on the largest community (${big.n} concepts), depth ${p.length}, status ${r.data && r.data.status}: ${ms.toFixed(1)} ms`);
          console.log(`Timing: largest community ${big.community_id} (${big.n} concepts), depth ${p.length} → ${ms.toFixed(1)} ms, status ${r.data && r.data.status}`);
          check('timing: endpoint responded 200 on the largest community', r.status === 200, JSON.stringify({ s: r.status }));
        }
      }
    }

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    if (serverProc) { try { serverProc.kill(); } catch (_) {} }
    // cleanup (edges/links/import rows cascade from concepts/communities)
    for (const id of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [id]).catch(() => {});
      await pool.query('DELETE FROM community_owners WHERE community_id=$1', [id]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [id]).catch(() => {});
    }
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-placement.md'), `# Placement endpoint test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
