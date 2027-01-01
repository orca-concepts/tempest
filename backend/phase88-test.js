// Phase 88 tests: "Threads" — how questions travel through a curated graph. Spawns its
// OWN backend (reuses phase87a-launch.js) on PORT 5198, exercises the pure buildThreads
// with made-up rows (one test per rule), the endpoint as guest/reader/owner, the
// refusals, visibility, and the read-only invariant, then imports the real
// orca-import-existing-data.json into a throwaway curated community and compares with
// the numbers under "Check". Cleans up every row. Writes test-results-phase88.md.
// Re-run: node phase88-test.js (5198 free; dev DB migrated).
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');

const { buildThreads, firstPublic, answerText } = require('./src/utils/threads');

const PORT = 5198;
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

const created = { communities: [], users: [] };
let ctr = 0;
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 100000)}`;
let attrId;

function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function mkCommunity(name, mode = 'curated') {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${u}`, 'p88-' + u, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
async function mkUser(username) {
  const u = username + uniq();
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at) VALUES ($1, $2, 'x', $3, now()) RETURNING id, username`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0];
}
async function addOwner(communityId, userId, lead = true) {
  await pool.query(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [communityId, userId, lead]);
}
async function mkConcept(name, communityId) {
  const r = await pool.query(`INSERT INTO concepts (name, community_id) VALUES ($1, $2) RETURNING id`, [name, communityId]);
  return r.rows[0].id;
}
async function mkEdge(parentConceptId, childConceptId, graphPath, opts = {}) {
  const lit = '{' + graphPath.join(',') + '}';
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, is_hidden, deleted_at, legal_hold, delete_batch_id)
     VALUES ($1, $2, $3::int[], $4, $5, $6, $7, $8) RETURNING id`,
    [parentConceptId, childConceptId, lit, attrId, !!opts.hidden || !!opts.deleted, opts.deleted ? new Date() : null,
     !!opts.legalHold, opts.deleted ? '88888888-8888-8888-8888-888888888888' : null]
  );
  return r.rows[0].id;
}
async function mkAnswer(edgeId, url, date, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, legal_hold)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [edgeId, url, opts.title || url, opts.comment || 'a finding', date, opts.publisher || 'arXiv', !!opts.legalHold]
  );
  return r.rows[0].id;
}
async function mkRB(edgeId, url, title = null) {
  await pool.query(`INSERT INTO edge_raised_by (edge_id, url, title) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [edgeId, url, title]);
}
async function graphSnapshot(communityId) {
  const q = async (sql, p) => (await pool.query(sql, p)).rows[0];
  const concepts = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM concepts WHERE community_id = $1', [communityId]);
  const edges = await q(`SELECT COUNT(*)::int c, COALESCE(MAX(e.id),0) m FROM edges e JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1`, [communityId]);
  const links = await q(`SELECT COUNT(*)::int c, COALESCE(MAX(cl.id),0) m FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1`, [communityId]);
  const ce = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM change_events WHERE community_id = $1', [communityId]);
  return JSON.stringify({ concepts, edges, links, ce });
}

function waitPort(port) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tryOnce = () => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(); });
      s.on('error', () => { s.destroy(); if (Date.now() - start > 20000) reject(new Error('server did not start')); else setTimeout(tryOnce, 300); });
    };
    tryOnce();
  });
}

// ── Pure-function scenarios (no DB). Each builds edges/raisedBy/answers and calls
//    buildThreads. conceptId/graphPath/name are ignored by buildThreads; they matter
//    only in readThreads' serialization, checked via the endpoint.
function E(edgeId, parentEdgeId) { return { edgeId, parentEdgeId, conceptId: edgeId, graphPath: [], name: `Q${edgeId}` }; }
function A(edgeId, url, date, linkId, comment) { return { edgeId, url, title: url, date, linkId, comment: comment || 'x' }; }

function pureTests() {
  // firstPublic — arXiv month earlier than the date; not earlier; no arXiv; no date.
  check('pure firstPublic arXiv month earlier wins', firstPublic('https://arxiv.org/abs/2406.04093', '2025-05-01') === '2024-06-01', firstPublic('https://arxiv.org/abs/2406.04093', '2025-05-01'));
  check('pure firstPublic keeps earlier stored date', firstPublic('https://arxiv.org/abs/2406.04093', '2024-03-01') === '2024-03-01');
  check('pure firstPublic no arxiv keeps date', firstPublic('https://example.com/x', '2025-05-01') === '2025-05-01');
  check('pure firstPublic no date uses arxiv', firstPublic('https://arxiv.org/pdf/2406.04093', null) === '2024-06-01');

  // answerText — reuses firstSentence; adds the next when the first is under 60.
  check('answerText short stays short', answerText('No.') === 'No.');
  {
    const longFirst = answerText('This sparse autoencoder reconstructs most of the features here. But it fails on larger models.');
    check('answerText first >= 60 keeps one sentence', !longFirst.includes('But it fails'), longFirst);
    const midFirst = answerText('Transcoders beat SAEs here. But not always in practice.');
    check('answerText first < 60 adds the next', midFirst.includes('But not always'), midFirst);
  }

  // S1: 29 vs 30 days, same paper twice, a paper answering its own question, two levels
  //     below (does not count), a raised-by paper not in the graph. Question 1 is made
  //     to grow (via a downstream question 5) so its picks are inspectable through its
  //     tree — buildThreads does not expose the asked map directly.
  {
    const edges = [E(100, null), E(1, 100), E(2, 1), E(3, 2), E(4, 100), E(5, 100)];
    const answers = [
      A(100, 'ask1', '2025-01-01', 1),      // establishes ask1 as a paper
      A(1, 'ask1', '2025-06-01', 2),         // ask1 answers the question it asked → own, excluded
      A(1, 'ans29', '2025-01-30', 3),        // 29 days → excluded
      A(1, 'ans30', '2025-01-31', 4),        // 30 days → pick (and asks question 5)
      A(2, 'anschild', '2025-03-01', 5),     // direct child of 1 → pick
      A(3, 'ansgrand', '2025-04-01', 6),     // two levels below 1 → NOT a candidate
      A(1, 'ansdup', '2025-05-01', 7),       // same paper twice
      A(2, 'ansdup', '2025-05-02', 8),
      A(5, 'down', '2025-09-01', 9),         // answers question 5 → question 1 grows
    ];
    const raisedBy = [
      { edgeId: 1, url: 'ask1' },
      { edgeId: 1, url: 'notgraph' },        // no answer anywhere → not a paper → ignored
      { edgeId: 4, url: 'notgraph2' },       // a question raised only by a paper not in the graph
      { edgeId: 5, url: 'ans30' },           // ans30 asks question 5
    ];
    const r = buildThreads({ edges, raisedBy, answers, today: '2027-01-01' });
    check('S1 total asked excludes the not-in-graph raiser (edge 4)', r.total === 2, `total=${r.total}`); // edge 4 raised only by a paper not in the graph → not asked; edges 1 and 5 asked
    const g = r.grew.find((x) => x.q.edge.edgeId === 1);
    check('S1 question 1 grows (so its tree is inspectable)', !!g, JSON.stringify(r.grew.map((x) => x.q.edge.edgeId)));
    const picks = g ? g.q.picks.map((c) => c.paper.url).sort() : [];
    check('S1 picks are exactly ans30, anschild, ansdup', JSON.stringify(picks) === JSON.stringify(['ans30', 'anschild', 'ansdup']), JSON.stringify(picks));
    check('S1 ans29 excluded (29 days)', !picks.includes('ans29'));
    check('S1 ansdup counted once (same paper twice)', picks.filter((u) => u === 'ansdup').length === 1);
    check('S1 ansgrand excluded (two levels below)', !picks.includes('ansgrand'));
    check('S1 ask1 excluded (own question)', !picks.includes('ask1'));
    const t = r.tree(g.q);
    check('S1 tree question is edge 1 with 3 picks', t.q.edge.edgeId === 1 && t.picks.length === 3);
  }

  // S2: a circle / revisit in the thread graph terminates and counts each paper once,
  //     and a question inside a listed tree is not listed again.
  {
    const edges = [E(100, null), E(1, 100), E(2, 100), E(3, 100), E(4, 100)]; // qA=1, qB=2, qX=3, qC=4
    const answers = [
      A(100, 'A', '2025-01-01', 1),
      A(1, 'B', '2025-03-01', 2),   // B answers qA
      A(2, 'C', '2025-05-01', 3),   // C answers qB
      A(3, 'C', '2025-05-02', 4),   // C answers qX (same paper reached two ways)
      A(4, 'D', '2025-07-01', 5),   // D answers qC
    ];
    const raisedBy = [
      { edgeId: 1, url: 'A' },  // A asks qA
      { edgeId: 2, url: 'B' },  // B asks qB
      { edgeId: 3, url: 'B' },  // B asks qX
      { edgeId: 4, url: 'C' },  // C asks qC
    ];
    const r = buildThreads({ edges, raisedBy, answers, today: '2027-01-01' });
    const gA = r.grew.find((x) => x.q.edge.edgeId === 1);
    check('S2 qA grows', !!gA);
    check('S2 papers counted once (C reached twice → still 3)', gA && gA.papers === 3, gA && String(gA.papers));
    check('S2 only the top tree is listed (inner qB/qX/qC not repeated)', r.grew.length === 1, JSON.stringify(r.grew.map((x) => x.q.edge.edgeId)));
    const t = r.tree(gA.q);
    check('S2 B answered qA and asked qB + qX', t.picks.length === 1 && t.picks[0].next.length === 2);
  }

  // S3: one "passed by" per parent (the one with the most besides).
  {
    const edges = [E(100, null), E(200, 100)]; // root, parent P
    const raisedBy = [];
    const answers = [];
    let lk = 1;
    answers.push(A(100, 'passk1', '2025-01-01', lk++));
    answers.push(A(100, 'passk2', '2025-01-01', lk++));
    // two passed candidates under P, both old, no answers, no kids
    edges.push(E(10, 200)); raisedBy.push({ edgeId: 10, url: 'passk1' }); // q1
    edges.push(E(11, 200)); raisedBy.push({ edgeId: 11, url: 'passk2' }); // q2
    // six answered siblings under P
    for (let i = 0; i < 6; i++) {
      const eid = 20 + i;
      edges.push(E(eid, 200));
      answers.push(A(eid, 'sib' + i, '2025-06-01', lk++));
    }
    const r = buildThreads({ edges, raisedBy, answers, today: '2027-01-01' });
    check('S3 both candidates qualify but only one is listed per parent', r.passed.length === 1, JSON.stringify(r.passed.map((x) => x.q.edge.edgeId)));
    check('S3 passed question is under parent 200', r.passed[0] && r.passed[0].q.edge.parentEdgeId === 200);
    check('S3 passed beside count is the answered siblings', r.passed[0] && r.passed[0].beside === 6, r.passed[0] && String(r.passed[0].beside));
  }
}

let server;
async function main() {
  await pool.query("DELETE FROM concepts WHERE community_id IN (SELECT id FROM communities WHERE slug LIKE 'p88-%')").catch(() => {});
  await pool.query("DELETE FROM communities WHERE slug LIKE 'p88-%'").catch(() => {});
  const attr = await pool.query("SELECT id FROM attributes WHERE name = 'question'");
  attrId = attr.rows[0].id;
  const adminU = await mkUser('admin88');
  server = spawn('node', ['phase87a-launch.js'], {
    env: { ...process.env, PORT: String(PORT), ADMIN_USER_ID: String(adminU.id) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', () => {});
  await waitPort(PORT);
  try {
    await runTests();
  } finally {
    for (const id of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id = $1', [id]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id = $1', [id]).catch(() => {});
    }
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch(() => {});
    if (server) server.kill();
    await pool.end();
    fs.writeFileSync('test-results-phase88.md', `# Phase 88 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  }
}

async function runTests() {
  pureTests();

  const owner = await mkUser('owner88');
  const reader = await mkUser('reader88');
  const ownerT = tokenFor(owner.id), readerT = tokenFor(reader.id);

  // ── Refusals: unknown slug, open community.
  {
    const unknown = await api('GET', '/communities/p88-nope-xyz/threads', null);
    check('endpoint unknown community → 404', unknown.status === 404, String(unknown.status));
    const open = await mkCommunity('Open', 'open');
    const o = await api('GET', `/communities/${open.slug}/threads`, null);
    check('endpoint open community → 404 curated_only', o.status === 404 && o.data && o.data.code === 'curated_only', JSON.stringify(o.data));
  }

  // ── An empty curated community (no raised-by): zeros, empty lists.
  {
    const empty = await mkCommunity('Empty');
    await addOwner(empty.id, owner.id);
    const rr = await mkConcept('root only', empty.id);
    await mkEdge(null, rr, []);
    const res = await api('GET', `/communities/${empty.slug}/threads`, null);
    check('empty community 200 with zeros', res.status === 200 && res.data.asked === 0 && res.data.answered === 0
      && res.data.grown.length === 0 && res.data.picked.length === 0 && res.data.passed.length === 0, JSON.stringify(res.data));
  }

  // ── A full crafted community: asked/answered counts, a grown tree (with visibility
  //    exclusions), a picked (>=3) question, a passed question.
  const G = await mkCommunity('Threads G');
  await addOwner(G.id, owner.id);
  {
    const Rc = await mkConcept('Root G', G.id);
    const eR = await mkEdge(null, Rc, []);
    // Q1 (leaf), grows via Q1b (a sibling, not a child, so its answer is not a direct pick).
    const Q1c = await mkConcept('Superposition manipulation', G.id);
    const eQ1 = await mkEdge(Rc, Q1c, [Rc]);
    const Q1bc = await mkConcept('Downstream question', G.id);
    const eQ1b = await mkEdge(Rc, Q1bc, [Rc]);
    // parent P with a picked question, a passed question, and answered siblings
    const Pc = await mkConcept('Parent goal', G.id);
    const eP = await mkEdge(Rc, Pc, [Rc]);
    const Qpc = await mkConcept('Picked up question', G.id);
    const eQp = await mkEdge(Pc, Qpc, [Rc, Pc]);
    const Qpassc = await mkConcept('Passed by question', G.id);
    const eQpass = await mkEdge(Pc, Qpassc, [Rc, Pc]);
    const sibE = [];
    for (let i = 0; i < 6; i++) { const c = await mkConcept('Sibling ' + i, G.id); sibE.push(await mkEdge(Pc, c, [Rc, Pc])); }
    // hidden + deleted questions, entirely separate papers
    const Qhc = await mkConcept('Hidden question HQ', G.id);
    const eQh = await mkEdge(Rc, Qhc, [Rc], { hidden: true });
    const Qdc = await mkConcept('Deleted question DQ', G.id);
    const eQd = await mkEdge(Rc, Qdc, [Rc], { deleted: true });

    // answers / raised-by
    await mkAnswer(eR, 'g-ask', '2025-01-01');         // asker of Q1
    await mkRB(eQ1, 'g-ask');
    await mkAnswer(eQ1, 'g-ans', '2025-06-01');        // answers Q1
    await mkRB(eQ1b, 'g-ans');                          // g-ans asks Q1b
    await mkAnswer(eQ1b, 'g-ans2', '2025-09-01');      // answers Q1b → Q1 grows
    await mkAnswer(eQ1, 'g-held-url', '2025-07-01', { legalHold: true }); // excluded everywhere

    await mkAnswer(eR, 'g-pask', '2025-01-01');        // asker of Qpicked
    await mkRB(eQp, 'g-pask');
    await mkAnswer(eQp, 'g-p1', '2025-03-01');
    await mkAnswer(eQp, 'g-p2', '2025-04-01');
    await mkAnswer(eQp, 'g-p3', '2025-05-01');          // 3 picks

    await mkAnswer(eR, 'g-passk', '2025-01-01');       // asker of Qpass
    await mkRB(eQpass, 'g-passk');
    for (let i = 0; i < 6; i++) await mkAnswer(sibE[i], 'g-s' + i, '2025-06-01');

    // hidden/deleted content (own papers) — must be invisible and uncounted
    await mkAnswer(eQh, 'g-hask', '2025-01-01'); await mkRB(eQh, 'g-hask'); await mkAnswer(eQh, 'g-hans', '2025-06-01');
    await mkAnswer(eQd, 'g-dask', '2025-01-01'); await mkRB(eQd, 'g-dask'); await mkAnswer(eQd, 'g-dans', '2025-06-01');

    const before = await graphSnapshot(G.id);
    const res = await api('GET', `/communities/${G.slug}/threads`, null);
    const d = res.data;
    check('G 200', res.status === 200 && !!d, JSON.stringify(res.status));
    // asked = Q1, Q1b, Qpicked, Qpass = 4 (hidden/deleted excluded)
    check('G asked = 4', d.asked === 4, `asked=${d.asked}`);
    check('G answered = 3', d.answered === 3, `answered=${d.answered}`);
    // grown = only Q1
    check('G grown length 1', d.grown.length === 1 && d.grownTotal === 1, JSON.stringify(d.grown.map((x) => x.tree.question.name)));
    const g0 = d.grown[0];
    check('G grown is Q1, 2 papers, 1 direct', g0 && g0.tree.question.name === 'Superposition manipulation' && g0.papers === 2 && g0.direct === 1, JSON.stringify(g0 && { n: g0.tree.question.name, p: g0.papers, dct: g0.direct }));
    const firstAns = g0 && g0.tree.answers[0];
    check('G tree: g-ans answered Q1, then asked Q1b, answered by g-ans2', firstAns && firstAns.paper.url === 'g-ans'
      && firstAns.next.length === 1 && firstAns.next[0].question.name === 'Downstream question'
      && firstAns.next[0].answers[0].paper.url === 'g-ans2', JSON.stringify(firstAns));
    check('G tree top question links to its card', g0 && g0.tree.question.conceptId > 0 && Array.isArray(g0.tree.question.path));
    // picked = Qpicked with count 3
    check('G picked length 1, count 3', d.picked.length === 1 && d.picked[0].count === 3 && d.picked[0].question.name === 'Picked up question', JSON.stringify(d.picked.map((x) => [x.question.name, x.count])));
    check('G picked opens 3 answering papers', d.picked[0].answers.length === 3);
    // passed = Qpass
    check('G passed length 1', d.passed.length === 1 && d.passed[0].question.name === 'Passed by question', JSON.stringify(d.passed.map((x) => x.question.name)));
    check('G passed beside >= 5', d.passed[0].beside >= 5, String(d.passed[0] && d.passed[0].beside));
    // visibility: nothing hidden/deleted/legally-held anywhere in the payload
    const blob = JSON.stringify(d);
    check('G hidden/deleted/held content absent', !blob.includes('g-held-url') && !blob.includes('g-hask') && !blob.includes('g-hans')
      && !blob.includes('g-dask') && !blob.includes('g-dans') && !blob.includes('Hidden question HQ') && !blob.includes('Deleted question DQ'), 'found forbidden content');
    check('G no user names or ids', !blob.includes(owner.username) && !blob.includes('"userId"'));
    // guest / reader / owner identical
    const asReader = await api('GET', `/communities/${G.slug}/threads`, readerT);
    const asOwner = await api('GET', `/communities/${G.slug}/threads`, ownerT);
    check('G guest = reader = owner', JSON.stringify(asReader.data) === blob && JSON.stringify(asOwner.data) === blob);
    // read-only invariant
    check('G read-only (graph snapshot unchanged)', (await graphSnapshot(G.id)) === before);
  }

  // ── The real graph: import the existing-data file, compare with "Check".
  {
    const file = JSON.parse(fs.readFileSync('C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-existing-data.json', 'utf8'));
    const R = await mkCommunity('Real graph');
    await addOwner(R.id, owner.id);
    const imp = await api('POST', `/communities/${R.id}/import`, ownerT, { file, dryRun: false });
    check('real import 200', imp.status === 200 && imp.data && imp.data.counts, JSON.stringify(imp.data && (imp.data.error || imp.data.counts)));
    const res = await api('GET', `/communities/${R.slug}/threads`, null);
    const d = res.data;
    check('real threads 200', res.status === 200 && !!d);
    if (d) {
      const near = (a, b, tol) => Math.abs(a - b) <= tol;
      check(`real asked ≈ 439 (got ${d.asked})`, near(d.asked, 439, 6));
      check(`real answered ≈ 110 (got ${d.answered})`, near(d.answered, 110, 6));
      check(`real grown ≈ 21 (got ${d.grownTotal})`, near(d.grownTotal, 21, 4));
      check(`real picked ≈ 16 (got ${d.pickedTotal})`, near(d.pickedTotal, 16, 4));
      check(`real passed ≈ 40 (got ${d.passedTotal})`, near(d.passedTotal, 40, 5));
      // The first tree as text, for the report.
      const firstName = d.grown[0] && d.grown[0].tree.question.name;
      results.push(`\n### Real-graph numbers\nasked ${d.asked} · answered ${d.answered} · grown ${d.grownTotal} · picked ${d.pickedTotal} · passed ${d.passedTotal}\n`);
      results.push(`First tree: "${firstName}" — ${d.grown[0] && d.grown[0].papers} papers, ${d.grown[0] && d.grown[0].direct} direct.`);
      if (d.grown[0]) {
        const t = d.grown[0].tree;
        const lines = [];
        lines.push(`Asked by ${t.asker.title} (${t.asker.month})`);
        const walk = (answers, depth) => {
          for (const a of answers) {
            lines.push(`${'  '.repeat(depth)}- ${a.paper.title} (${a.paper.month}) answered: ${a.question.name}`);
            for (const sub of a.next) { lines.push(`${'  '.repeat(depth + 1)}and asked: ${sub.question.name}`); walk(sub.answers, depth + 2); }
            if (a.unanswered) lines.push(`${'  '.repeat(depth + 1)}and asked ${a.unanswered} unanswered`);
          }
        };
        walk(t.answers, 0);
        results.push('```\n' + lines.slice(0, 40).join('\n') + '\n```');
      }
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
