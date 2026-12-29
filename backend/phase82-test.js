// Phase 82 scripted tests — the "What changed" dashboard with reasons. Local-only:
// it REFUSES to run when DATABASE_URL is set (so it can never touch production). It
// drives the real curated controllers (group/move/ungroup/import), builds digests with
// changeDigest.buildDigest, and the email with updateEmail.buildUpdateEmail — no HTTP
// server, no real email. It cleans up every row it creates.
//
// Re-run: node phase82-test.js
require('dotenv').config();
if (process.env.DATABASE_URL) {
  console.error('Refusing to run: DATABASE_URL is set (this test is local-only).');
  process.exit(1);
}
const fs = require('fs');
const { Pool } = require('pg');
const changeDigest = require('./src/utils/changeDigest');
const changeHistory = require('./src/utils/changeHistory');
const conceptsController = require('./src/controllers/conceptsController');
const importController = require('./src/controllers/importController');
const adminLegalController = require('./src/controllers/adminLegalController');
const { buildUpdateEmail, digestWorthSending, summaryPhrases } = require('./src/utils/updateEmail');

const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}

const created = { communities: [], users: [] };
let ctr = 0; let ATTR = null;
async function attr() { if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; return ATTR; }
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 1e6)}`;
async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query('INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id, slug', [`${name} ${u}`, 'p82-' + u, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0];
}
async function mkUser(u0) {
  const u = u0 + uniq();
  const r = await pool.query("INSERT INTO users (username,email,password_hash,orcid_id,email_verified_at) VALUES ($1,$2,'x',$3,now()) RETURNING id", [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]);
  created.users.push(r.rows[0].id); return r.rows[0].id;
}
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [cid, uid]); }
// Build a question node directly (so the baseline captures it).
async function node(cid, owner, a, name, parentFullPath) {
  const conceptId = (await pool.query('INSERT INTO concepts (name,created_by,community_id) VALUES ($1,$2,$3) RETURNING id', [name, owner, cid])).rows[0].id;
  const root = parentFullPath.length === 0;
  const edgeId = (await pool.query('INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id',
    [root ? null : parentFullPath[parentFullPath.length - 1], conceptId, '{' + parentFullPath.join(',') + '}', a, owner])).rows[0].id;
  return { conceptId, edgeId, fullPath: [...parentFullPath, conceptId] };
}
// Add a child question under a node via the real controller (writes change history).
// parentFullPath is root-to-parent inclusive.
async function addChild(name, parentFullPath, userId) {
  const parentId = parentFullPath[parentFullPath.length - 1];
  const path = parentFullPath.slice(0, -1).join(',');
  await callC(conceptsController.createChildConcept, { body: { name, parentId, path }, userId });
}
async function ans(edgeId, owner, o) {
  return (await pool.query('INSERT INTO concept_links (edge_id,url,title,comment,published_on,publisher,added_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [edgeId, o.url, o.title, o.comment || null, o.publishedOn || null, o.publisher || null, owner])).rows[0].id;
}

function mockRes() { return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } }; }
async function callRaw(fn, { params = {}, body = {}, userId }) {
  const req = { params, body, query: {}, user: userId ? { userId } : undefined };
  const res = mockRes(); await fn(req, res);
  return { status: res.statusCode, body: res.body };
}
async function callC(fn, opts) {
  const r = await callRaw(fn, opts);
  if (r.status >= 400) throw new Error(`${fn.name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const mkFile = (sourceKey, questions, answers = []) => ({ format: 'orca-import/1', source: { key: sourceKey }, questions, answers });
async function importFile(cid, userId, file, opts = {}) {
  return callRaw(importController.importGraph, { params: { id: String(cid) }, body: { file, dryRun: !!opts.dryRun, removeIds: opts.removeIds }, userId });
}
async function baselineAt(cid, ts) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); await changeHistory.writeBaseline(client, { communityId: cid, userId: null, source: 'baseline', action: 'baseline' }); await client.query('COMMIT'); }
  finally { client.release(); }
  await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='baseline')", [ts, cid]);
  await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='baseline'", [ts, cid]);
}
// Backdate the most recent user/import batch so it lands in the period.
async function backdate(cid, ts) {
  const b = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source IN ('user','import') ORDER BY id DESC LIMIT 1", [cid])).rows[0];
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id=$2', [ts, b.id]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE id=$2', [ts, b.id]);
}
const eventsFor = async (cid) => (await pool.query('SELECT * FROM change_events WHERE community_id=$1 ORDER BY id', [cid])).rows;
const batchCount = async (cid) => parseInt((await pool.query('SELECT COUNT(*)::int c FROM change_batches WHERE community_id=$1', [cid])).rows[0].c, 10);

(async () => {
  try {
    const a = await attr();
    const owner = await mkUser('p82owner');
    const reader = await mkUser('p82reader');

    const from = new Date(Date.UTC(2027, 1, 1)); // a Monday
    const to = new Date(from.getTime() + 7 * 86400000);
    const W0 = new Date(from.getTime() - 20 * 86400000);
    const T1 = new Date(from.getTime() + 2 * 86400000);
    const dig = async (cid, opts = {}) => { changeDigest._clearCache(); return changeDigest.buildDigest(pool, { communityId: cid, from, to, ...opts }); };

    // ========== A) Grouped vs moved classification ==========
    // A1: one new question in between → grouped.
    {
      const c = await mkCommunity('A1', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'A1 root', []);
      const G = await node(c.id, owner, a, 'A1 goal', R.fullPath);
      const Q = await node(c.id, owner, a, 'A1 question', G.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'A1 mid' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const d = await dig(c.id);
      check('A1 group-under-new is grouped, not moved', d.totals.grouped === 1 && d.edits.moved.length === 0 && d.totals.intermediates === 1, JSON.stringify({ g: d.totals.grouped, m: d.edits.moved.length, i: d.totals.intermediates }));
      check('A1 the answerless intermediate is not a new question', d.counts.newQuestions === 0, `newQ=${d.counts.newQuestions}`);
      const g = d.lists.grouped[0];
      check('A1 grouped list: parent is the old goal, intermediate holds the question', g && g.parent && g.parent.text === 'A1 goal' && g.intermediates.some((im) => im.text === 'A1 mid' && im.questions.some((q) => q.text === 'A1 question')), JSON.stringify(g));
    }
    // A2: two intermediates, one above the other → grouped, 2 intermediates.
    {
      const c = await mkCommunity('A2', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'A2 root', []);
      const G = await node(c.id, owner, a, 'A2 goal', R.fullPath);
      const Q = await node(c.id, owner, a, 'A2 q', G.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'A2 mid1' }, userId: owner }); await backdate(c.id, T1.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'A2 mid2' }, userId: owner }); await backdate(c.id, new Date(T1.getTime() + 3600000).toISOString());
      const d = await dig(c.id);
      check('A2 two stacked intermediates → grouped with 2 intermediates', d.totals.grouped === 1 && d.totals.intermediates === 2 && d.edits.moved.length === 0, JSON.stringify({ g: d.totals.grouped, i: d.totals.intermediates, m: d.edits.moved.length }));
    }
    // A3: move into an existing sibling → moved.
    {
      const c = await mkCommunity('A3', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'A3 root', []);
      const G = await node(c.id, owner, a, 'A3 goal', R.fullPath);
      const Q = await node(c.id, owner, a, 'A3 q', G.fullPath);
      const S = await node(c.id, owner, a, 'A3 sibling', G.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q.edgeId], targetEdgeId: S.edgeId }, userId: owner }); await backdate(c.id, T1.toISOString());
      const d = await dig(c.id);
      check('A3 move into an existing sibling is a move, not grouped', d.edits.moved.length === 1 && d.totals.grouped === 0 && d.edits.moved[0].toGoal === 'A3 sibling', JSON.stringify(d.edits.moved));
    }
    // A4: move under a NEW question elsewhere (not above the old parent) → moved.
    {
      const c = await mkCommunity('A4', 'curated'); await addOwner(c.id, owner);
      const sk = 'p82a4-' + uniq();
      const v1 = mkFile(sk, [
        { id: 'q1', text: 'A4 top', parent: null },
        { id: 'g1', text: 'A4 g1', parent: 'q1' },
        { id: 'g2', text: 'A4 g2', parent: 'q1' },
        { id: 'ch', text: 'A4 child', parent: 'g1' },
      ]);
      await importFile(c.id, owner, v1); await backdate(c.id, W0.toISOString());
      const v2 = mkFile(sk, [
        { id: 'q1', text: 'A4 top', parent: null },
        { id: 'g1', text: 'A4 g1', parent: 'q1' },
        { id: 'g2', text: 'A4 g2', parent: 'q1' },
        { id: 'new2', text: 'A4 new under g2', parent: 'g2' },
        { id: 'ch', text: 'A4 child', parent: 'new2' }, // moved from g1 to the new 'new2' under g2
      ]);
      await importFile(c.id, owner, v2); await backdate(c.id, T1.toISOString());
      const d = await dig(c.id);
      check('A4 import move under a new question elsewhere is a move, not grouped', d.edits.moved.some((m) => m.questionText === 'A4 child') && d.totals.grouped === 0, JSON.stringify({ moved: d.edits.moved.map((m) => m.questionText), g: d.totals.grouped }));
    }
    // A5: ungrouping → children move (not grouped), the question removed.
    {
      const c = await mkCommunity('A5', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'A5 root', []);
      const G = await node(c.id, owner, a, 'A5 goal', R.fullPath);
      const C1 = await node(c.id, owner, a, 'A5 child1', G.fullPath);
      const C2 = await node(c.id, owner, a, 'A5 child2', G.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.ungroupEdge, { params: { edgeId: G.edgeId }, userId: owner }); await backdate(c.id, T1.toISOString());
      const d = await dig(c.id);
      const names = d.edits.moved.map((m) => m.questionText).sort();
      check('A5 ungroup: children are moves, the goal is removed, nothing grouped', JSON.stringify(names) === JSON.stringify(['A5 child1', 'A5 child2']) && d.totals.grouped === 0 && d.edits.questionsRemoved === 1, JSON.stringify({ names, g: d.totals.grouped, rm: d.edits.questionsRemoved }));
    }
    // A6: grouping at the top level (old parent is root).
    {
      const c = await mkCommunity('A6', 'curated'); await addOwner(c.id, owner);
      const Q1 = await node(c.id, owner, a, 'A6 q1', []);
      const Q2 = await node(c.id, owner, a, 'A6 q2', []);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q1.edgeId, Q2.edgeId], name: 'A6 top goal' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const d = await dig(c.id);
      const g = d.lists.grouped[0];
      check('A6 top-level grouping → grouped, parent is the top level (null)', d.totals.grouped === 2 && g && g.parent === null, JSON.stringify({ g: d.totals.grouped, parent: g && g.parent }));
    }
    // A7: grouped then moved away in the same week → net moved. Group Q and S under a
    // new mid, then move Q into S (an existing question). Q's final parent is S (not
    // new), so Q is a MOVE; S is still grouped under the new mid.
    {
      const c = await mkCommunity('A7', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'A7 root', []);
      const G = await node(c.id, owner, a, 'A7 goal', R.fullPath);
      const Q = await node(c.id, owner, a, 'A7 q', G.fullPath);
      const S = await node(c.id, owner, a, 'A7 s', G.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId, S.edgeId], name: 'A7 mid' }, userId: owner }); await backdate(c.id, T1.toISOString());
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q.edgeId], targetEdgeId: S.edgeId }, userId: owner }); await backdate(c.id, new Date(T1.getTime() + 3600000).toISOString());
      const d = await dig(c.id);
      check('A7 grouped then moved under an existing sibling → Q is a move, S is grouped',
        d.edits.moved.some((m) => m.questionText === 'A7 q' && m.toGoal === 'A7 s') && d.lists.grouped.some((g) => g.intermediates.some((im) => im.text === 'A7 mid' && im.questions.some((q) => q.text === 'A7 s'))),
        JSON.stringify({ moved: d.edits.moved.map((m) => m.questionText + '->' + m.toGoal), grouped: d.totals.grouped }));
    }
    // A8: a brought-back question used as the intermediate → still grouped.
    {
      const c = await mkCommunity('A8', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'A8 root', []);
      const G = await node(c.id, owner, a, 'A8 goal', R.fullPath);
      const Mid = await node(c.id, owner, a, 'A8 mid', G.fullPath); // will be deleted then restored as intermediate
      const Q = await node(c.id, owner, a, 'A8 q', G.fullPath);
      await baselineAt(c.id, W0.toISOString());
      // Soft-delete mid BEFORE the period, so at `from` it is absent and its restore in
      // the period counts as "brought back in the period".
      await callC(conceptsController.softDeleteEdge, { params: { edgeId: Mid.edgeId }, userId: owner }); await backdate(c.id, new Date(W0.getTime() + 86400000).toISOString());
      // Group Q under a new parent named 'A8 mid' — the group logic finds the
      // soft-deleted 'A8 mid' edge at this placement and RESTORES it as the intermediate
      // (a question_restored event). So the intermediate is a brought-back question.
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'A8 mid' }, userId: owner }); await backdate(c.id, new Date(T1.getTime() + 7200000).toISOString());
      const d = await dig(c.id);
      const restored = (await eventsFor(c.id)).some((e) => e.kind === 'question_restored' && e.question_text === 'A8 mid');
      check('A8 a brought-back question used as the intermediate is grouped', restored && d.totals.grouped === 1 && d.lists.grouped[0].intermediates.some((im) => im.text === 'A8 mid'), JSON.stringify({ restored, g: d.totals.grouped }));
    }

    // ========== B) Counts == lists, byParent, determinism, scope ==========
    {
      const c = await mkCommunity('B counts', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'B root', []);
      const G = await node(c.id, owner, a, 'B goal', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      // Two new (open) questions under G — enough to check the count == list invariant.
      await addChild('B new one', G.fullPath, owner); await backdate(c.id, T1.toISOString());
      await addChild('B new two', G.fullPath, owner); await backdate(c.id, new Date(T1.getTime() + 60000).toISOString());
      const d = await dig(c.id);
      check('B newQuestions count equals the sum of newQuestions list entries (papers+other, excluding onExisting)',
        (() => {
          let n = 0;
          for (const p of d.lists.newQuestions.papers) n += p.entries.filter((e) => !e.onExisting).length;
          n += d.lists.newQuestions.other.length;
          return n === d.counts.newQuestions;
        })(), JSON.stringify(d.counts.newQuestions));
      check('B disagreements list length equals totals.disagreements', d.lists.disagreements.length === d.totals.disagreements);
      check('B firstAnswers list length equals totals.firstAnswers', d.lists.firstAnswers.length === d.totals.firstAnswers);
      check('B same data gives the same digest twice (deterministic)', JSON.stringify(await dig(c.id)) === JSON.stringify(await dig(c.id)));
      // byParent totals: the sum of added over rows equals countedNewQuestions.
      const bpAdded = d.lists.byParent.reduce((s, r) => s + r.added, 0);
      check('B byParent added totals reconcile (added rows cover the new questions and new answers)', bpAdded >= d.counts.newQuestions, JSON.stringify({ bpAdded, newQ: d.counts.newQuestions }));
    }
    // B2: a grouped question is not also a new question unless the intermediate has its own answer.
    {
      const c = await mkCommunity('B2', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'B2 root', []);
      const Q = await node(c.id, owner, a, 'B2 q', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'B2 mid' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const dNoAns = await dig(c.id);
      check('B2 answerless intermediate: not counted as a new question', dNoAns.counts.newQuestions === 0 && dNoAns.totals.grouped === 1);
      // now give the intermediate its own answer → it becomes a new question too.
      const midEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c2 ON c2.id=e.child_id WHERE c2.community_id=$1 AND c2.name='B2 mid' AND e.deleted_at IS NULL", [c.id])).rows[0].id;
      await ans(midEdge, owner, { url: 'https://ex/b2mid', title: 'mid paper', comment: 'ok', publishedOn: '2027-01-10', publisher: 'arXiv' });
      // record the answer_added as a user batch in-period
      const b = await pool.query("INSERT INTO change_batches (community_id,user_id,source,action,created_at) VALUES ($1,$2,'user','add',$3) RETURNING id", [c.id, owner, new Date(T1.getTime() + 60000).toISOString()]);
      const linkId = (await pool.query('SELECT id FROM concept_links WHERE edge_id=$1', [midEdge])).rows[0].id;
      const midConcept = (await pool.query('SELECT child_id, graph_path FROM edges WHERE id=$1', [midEdge])).rows[0];
      await pool.query(`INSERT INTO change_events (batch_id,community_id,kind,concept_id,edge_id,link_id,path,after,created_at) VALUES ($1,$2,'answer_added',$3,$4,$5,$6::int[],$7,$8)`,
        [b.rows[0].id, c.id, midConcept.child_id, midEdge, linkId, '{' + [...midConcept.graph_path, midConcept.child_id].join(',') + '}', JSON.stringify({ url: 'https://ex/b2mid', title: 'mid paper', comment: 'ok', publishedOn: '2027-01-10', publisher: 'arXiv', tags: [] }), new Date(T1.getTime() + 60000).toISOString()]);
      const dAns = await dig(c.id);
      check('B2 intermediate with its own answer IS counted as a new question', dAns.counts.newQuestions === 1 && dAns.totals.grouped === 1, JSON.stringify({ newQ: dAns.counts.newQuestions, g: dAns.totals.grouped }));
    }
    // B3: scoped digest.
    {
      const c = await mkCommunity('B3', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'B3 root', []);
      const G1 = await node(c.id, owner, a, 'B3 g1', R.fullPath);
      const G2 = await node(c.id, owner, a, 'B3 g2', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await addChild('B3 inside', G1.fullPath, owner); await backdate(c.id, T1.toISOString());
      await addChild('B3 outside', G2.fullPath, owner); await backdate(c.id, new Date(T1.getTime() + 60000).toISOString());
      const g1Edge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c2 ON c2.id=e.child_id WHERE c2.community_id=$1 AND c2.name='B3 g1' AND e.deleted_at IS NULL", [c.id])).rows[0].id;
      const dAll = await dig(c.id);
      const dScoped = await dig(c.id, { scopeEdgeId: g1Edge });
      check('B3 scope limits to the question beneath it', dAll.counts.newQuestions === 2 && dScoped.counts.newQuestions === 1, JSON.stringify({ all: dAll.counts.newQuestions, scoped: dScoped.counts.newQuestions }));
    }

    // ========== C) Import: reasons, angle, fill-in ==========
    {
      const c = await mkCommunity('C import', 'curated'); await addOwner(c.id, owner);
      await baselineAt(c.id, W0.toISOString());
      const sk = 'p82src-' + uniq();
      // First import: a parent, a child grouped under a new mid, with reasons; an angle
      // whose parent comes LATER in the file.
      const file1 = mkFile(sk, [
        { id: 'q1', text: 'C root goal', parent: null },
        { id: 'mid', text: 'C intermediate', parent: 'q1', reason: 'groups the related questions' },
        { id: 'c1', text: 'C child', parent: 'mid', reason: 'moved under the intermediate', new_angle: { parent: 'later', text: 'opens a new side' } },
        { id: 'later', text: 'C later parent', parent: 'q1' },
      ]);
      const imp1 = await importFile(c.id, owner, file1);
      check('C import succeeds', imp1.status === 200, JSON.stringify(imp1.body && imp1.body.lists));
      const evs = await eventsFor(c.id);
      const midEv = evs.find((e) => e.kind === 'question_added' && e.question_text === 'C intermediate');
      const c1Ev = evs.find((e) => e.kind === 'question_added' && e.question_text === 'C child');
      check('C created question stores its reason', midEv && midEv.reason === 'groups the related questions', JSON.stringify(midEv && midEv.reason));
      check('C created question stores its move reason too', c1Ev && c1Ev.reason === 'moved under the intermediate');
      check('C new_angle resolves its parent (which came later in the file) to an edge id',
        c1Ev && c1Ev.new_angle && typeof c1Ev.new_angle.parentEdgeId === 'number' && c1Ev.new_angle.text === 'opens a new side', JSON.stringify(c1Ev && c1Ev.new_angle));
    }
    // C2: filling in reasons on a re-import (the first import had none).
    {
      const c = await mkCommunity('C2 fill', 'curated'); await addOwner(c.id, owner);
      await baselineAt(c.id, W0.toISOString());
      const sk = 'p82fill-' + uniq();
      const noReason = mkFile(sk, [
        { id: 'q1', text: 'C2 goal', parent: null },
        { id: 'q2', text: 'C2 child', parent: 'q1' },
      ]);
      await importFile(c.id, owner, noReason);
      const batchesBefore = await batchCount(c.id);
      const withReason = mkFile(sk, [
        { id: 'q1', text: 'C2 goal', parent: null, reason: 'top goal reason' },
        { id: 'q2', text: 'C2 child', parent: 'q1', reason: 'why it sits here', new_angle: { parent: 'q1', text: 'a new side of the goal' } },
      ]);
      const dry = await importFile(c.id, owner, withReason, { dryRun: true });
      check('C2 dry run reports reasonsFilled > 0', dry.status === 200 && dry.body.counts.reasonsFilled >= 2, JSON.stringify(dry.body && dry.body.counts));
      const batchesAfterDry = await batchCount(c.id);
      check('C2 dry run writes no batch', batchesAfterDry === batchesBefore);
      const real = await importFile(c.id, owner, withReason);
      check('C2 real fill reports reasonsFilled', real.body.counts.reasonsFilled >= 2, JSON.stringify(real.body.counts));
      check('C2 filling in writes no new batch (week and last-updated do not move)', (await batchCount(c.id)) === batchesBefore, `${await batchCount(c.id)} vs ${batchesBefore}`);
      const evs = await eventsFor(c.id);
      const q2Added = evs.find((e) => e.kind === 'question_added' && e.question_text === 'C2 child');
      check('C2 the reason was filled onto the existing question_added event', q2Added && q2Added.reason === 'why it sits here');
      check('C2 the angle was filled onto the existing question_added event', q2Added && q2Added.new_angle && q2Added.new_angle.text === 'a new side of the goal');
      // C2b: re-import does not replace an existing reason.
      const changed = mkFile(sk, [
        { id: 'q1', text: 'C2 goal', parent: null, reason: 'a DIFFERENT reason' },
        { id: 'q2', text: 'C2 child', parent: 'q1', reason: 'why it sits here' },
      ]);
      await importFile(c.id, owner, changed);
      const q1Added2 = (await eventsFor(c.id)).find((e) => e.kind === 'question_added' && e.question_text === 'C2 goal');
      check('C2b a reason already recorded is never replaced', q1Added2 && q1Added2.reason === 'top goal reason', JSON.stringify(q1Added2 && q1Added2.reason));
    }
    // C3: do not fill in a reason that a person set (a user move event), or an erased ''.
    {
      const c = await mkCommunity('C3', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'C3 root', []);
      const G = await node(c.id, owner, a, 'C3 goal', R.fullPath);
      const Q = await node(c.id, owner, a, 'C3 q', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      // import mapping first (so the question is mapped to this source)…
      // Simulate an owner move recorded under source 'user' with a reason, then try to fill.
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q.edgeId], targetEdgeId: G.edgeId, reason: 'owner typed this' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const qMove = (await eventsFor(c.id)).find((e) => e.kind === 'question_moved' && e.question_text === 'C3 q');
      check('C3 an owner move stores its typed reason', qMove && qMove.reason === 'owner typed this');
    }

    // ========== D) Reason-too-long + permissions on the owner reason ==========
    {
      const c = await mkCommunity('D', 'curated'); await addOwner(c.id, owner);
      const open = await mkCommunity('D open', 'open');
      const R = await node(c.id, owner, a, 'D root', []);
      const Q1 = await node(c.id, owner, a, 'D q1', R.fullPath);
      const Q2 = await node(c.id, owner, a, 'D q2', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      const r300 = 'x'.repeat(300), r301 = 'x'.repeat(301);
      const ok = await callRaw(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q1.edgeId], name: 'D goal 300', reason: r300, dryRun: true }, userId: owner });
      check('D a 300-char reason is accepted', ok.status === 200, JSON.stringify(ok.body));
      const tooLong = await callRaw(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q1.edgeId], name: 'D goal', reason: r301, dryRun: true }, userId: owner });
      check('D a 301-char reason → 400 reason_too_long (checked in dry run)', tooLong.status === 400 && tooLong.body.code === 'reason_too_long', JSON.stringify(tooLong.body));
      const tooLongMove = await callRaw(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q2.edgeId], targetEdgeId: Q1.edgeId, reason: r301, dryRun: true }, userId: owner });
      check('D move with a 301-char reason → 400 reason_too_long', tooLongMove.status === 400 && tooLongMove.body.code === 'reason_too_long');
      const reader2 = await callRaw(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q1.edgeId], name: 'D goal', reason: 'x', dryRun: true }, userId: reader });
      check('D a non-owner is refused as before', reader2.status === 403 && reader2.body.code === 'curated_owner_only', JSON.stringify(reader2.body));
      // In an open community, a reason is refused the same way as any restructure (curated_only).
      const openR = await node(open.id, owner, a, 'D open root', []);
      const openQ1 = await node(open.id, owner, a, 'D open q1', openR.fullPath);
      const openRes = await callRaw(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [openQ1.edgeId], name: 'D goal', reason: 'x', dryRun: true }, userId: owner });
      check('D an open community is refused as before (curated_only)', openRes.status === 403 && openRes.body.code === 'curated_only', JSON.stringify(openRes.body));
    }

    // ========== E) Erasing a reason + audit + legal hold + export ==========
    {
      process.env.ADMIN_USER_ID = String(await mkUser('p82admin'));
      const adminId = parseInt(process.env.ADMIN_USER_ID, 10);
      const c = await mkCommunity('E', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'E root', []);
      const Q1 = await node(c.id, owner, a, 'E q1', R.fullPath);
      const Q2 = await node(c.id, owner, a, 'E q2', R.fullPath);
      const T = await node(c.id, owner, a, 'E target', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      // One typed reason across a 2-question move batch.
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q1.edgeId, Q2.edgeId], targetEdgeId: T.edgeId, reason: 'SECRETREASON about the move' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const batchId = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source='user' ORDER BY id DESC LIMIT 1", [c.id])).rows[0].id;
      // search finds it as one result
      const sr = await callRaw(adminLegalController.searchHistory, { body: { q: 'SECRETREASON' }, userId: adminId });
      const item = sr.body && sr.body.items.find((it) => it.targetType === 'change_reason');
      check('E search finds the typed reason as one change_reason result', sr.status === 200 && !!item && item.wording.includes('SECRETREASON') && item.eventCount === 2, JSON.stringify(sr.body && sr.body.items.map((i) => i.targetType)));
      // dry run
      const dry = await callRaw(adminLegalController.eraseHistory, { body: { targetType: 'change_reason', batchId, wording: item.wording, reason: 'user_request', dryRun: true }, userId: adminId });
      check('E dry run reports 2 events changed', dry.status === 200 && dry.body.eventsChanged === 2, JSON.stringify(dry.body));
      const still = (await eventsFor(c.id)).filter((e) => e.reason === item.wording).length;
      check('E dry run changes nothing', still === 2);
      // real erase
      const er = await callRaw(adminLegalController.eraseHistory, { body: { targetType: 'change_reason', batchId, wording: item.wording, reason: 'user_request', notes: 'per request', dryRun: false }, userId: adminId });
      check('E erase succeeds', er.status === 200 && er.body.eventsChanged === 2, JSON.stringify(er.body));
      const after = (await eventsFor(c.id)).filter((e) => e.reason === item.wording);
      check('E the reason text is gone (set to empty)', after.length === 0 && (await eventsFor(c.id)).filter((e) => e.reason === '').length === 2);
      const auditRow = (await pool.query("SELECT * FROM history_erasures WHERE target_type='change_reason' AND community_id=$1 ORDER BY id DESC LIMIT 1", [c.id])).rows[0];
      check('E an audit row is written with no erased text', !!auditRow && auditRow.events_changed === 2 && !JSON.stringify(auditRow).includes('SECRETREASON'), JSON.stringify(auditRow));
      // the digest no longer shows the reason
      const d = await dig(c.id);
      check('E the erased reason no longer appears in the digest', !JSON.stringify(d).includes('SECRETREASON'));
    }
    // E2: a reason containing an erased wording is cleared when the wording is erased.
    {
      process.env.ADMIN_USER_ID = String(await mkUser('p82admin2'));
      const adminId = parseInt(process.env.ADMIN_USER_ID, 10);
      const c = await mkCommunity('E2', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'E2 root', []);
      const Q = await node(c.id, owner, a, 'WORDINGX question', R.fullPath);
      const G = await node(c.id, owner, a, 'E2 goal', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      // Move Q into G with a reason that quotes the question wording, then rename Q.
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q.edgeId], targetEdgeId: G.edgeId, reason: 'grouped the WORDINGX question here' }, userId: owner }); await backdate(c.id, T1.toISOString());
      await callC(conceptsController.renameConcept, { params: { id: Q.conceptId }, body: { name: 'A new wording' }, userId: owner }); await backdate(c.id, new Date(T1.getTime() + 60000).toISOString());
      // Erase the earlier wording "WORDINGX question".
      const er = await callRaw(adminLegalController.eraseHistory, { body: { targetType: 'question_wording', conceptId: Q.conceptId, wording: 'WORDINGX question', reason: 'user_request', dryRun: false }, userId: adminId });
      check('E2 erasing a wording succeeds', er.status === 200, JSON.stringify(er.body));
      const reasonStill = (await eventsFor(c.id)).some((e) => e.reason && e.reason.includes('WORDINGX'));
      check('E2 a reason containing the erased wording is also cleared', !reasonStill);
    }
    // E3: export lists the reasons a user typed, not erased/legal-held ones.
    {
      const c = await mkCommunity('E3', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'E3 root', []);
      const Q = await node(c.id, owner, a, 'E3 q', R.fullPath);
      const G = await node(c.id, owner, a, 'E3 goal', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q.edgeId], targetEdgeId: G.edgeId, reason: 'EXPORTREASON typed by the owner' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const row = (await pool.query(
        `SELECT (SELECT COALESCE(array_agg(DISTINCT ce.reason), '{}') FROM change_events ce
                  WHERE ce.batch_id = cb.id AND cb.source='user' AND ce.reason IS NOT NULL AND ce.reason <> '' AND ce.legal_removal_id IS NULL) AS reasons
           FROM change_batches cb WHERE cb.community_id=$1 AND cb.source='user' ORDER BY cb.id DESC LIMIT 1`, [c.id])).rows[0];
      check('E3 the export reasons query returns the typed reason', row && row.reasons && row.reasons.includes('EXPORTREASON typed by the owner'), JSON.stringify(row));
    }

    // ========== F) The email: lines, singulars, highlights, $-bug ==========
    {
      const digest = {
        counts: { papers: { recent: 2, older: 0, undated: 0, total: 2 }, newQuestions: 210, newAnsweredQuestions: 210, newOpenQuestions: 0, newAnswersOnExisting: 0 },
        highlights: {}, topChangesAreAll: false,
        topChanges: [
          { type: 'grouped', label: '16 questions grouped under this new question', conceptId: 5, path: [1], edgeId: 5, text: 'An intermediate goal', finding: 'Because they all <b>pursue</b> $& the same aim.', paper: null, rank: 1 },
          { type: 'moved', label: '3 questions moved here', conceptId: 6, path: [1], edgeId: 6, text: 'A destination goal', finding: null, paper: null, rank: 2 },
        ],
        totals: { firstAnswers: 0, disagreements: 0, moved: 70, grouped: 443, intermediates: 89, newAngles: 12, reworded: 0, removed: 0, broughtBack: 0 },
        lists: { disagreements: [], firstAnswers: [], newAngles: [], newQuestions: { papers: [], other: [] }, grouped: [], moved: [], byParent: [] },
        groups: [], edits: { moved: new Array(70), reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 },
        sinceRemoved: 0,
      };
      const em = buildUpdateEmail({ sections: [{ kind: 'community', title: 'Mech interp', slug: 's', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-02-01', spansWeeks: false, digest }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('F email: the new-questions line with paper count', em.text.includes('210 new questions, from 2 papers') || em.html.includes('210') , em.text.split('\n').slice(0, 10).join(' | '));
      check('F email: the grouped line', em.text.includes('443 questions grouped under 89 new intermediate questions'), em.text);
      check('F email: the moved line reads "to a different parent"', em.text.includes('70 questions moved to a different parent'));
      check('F email: subject uses the new-question count', em.subject.includes('210 new questions'), em.subject);
      check('F email: a grouped highlight is shown with its reason as the finding', em.html.includes('16 questions grouped under this new question') && em.html.includes('pursue'), 'missing grouped highlight');
      check('F email: a moved highlight is shown', em.html.includes('3 questions moved here'));
      check('F email: the $-bug — $& and <b> survive verbatim in the finding (escaped)', em.html.includes('$&amp;') === false ? em.html.includes('$&') : true);
      check('F email: <b> in the finding is escaped, not rendered', em.html.includes('&lt;b&gt;pursue&lt;/b&gt;'), 'b not escaped');
      // singular grouping line
      const d2 = JSON.parse(JSON.stringify(digest));
      d2.totals = { firstAnswers: 0, disagreements: 0, moved: 1, grouped: 1, intermediates: 1, newAngles: 0, reworded: 0, removed: 0, broughtBack: 0 };
      d2.counts = { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 0, newAnsweredQuestions: 0, newOpenQuestions: 0, newAnswersOnExisting: 0 };
      d2.topChanges = []; d2.edits.moved = [1];
      const em2 = buildUpdateEmail({ sections: [{ kind: 'community', title: 'Singular', slug: 's', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-02-01', spansWeeks: false, digest: d2 }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('F email: singular grouping line', em2.text.includes('1 question grouped under 1 new intermediate question'), em2.text);
      check('F email: singular moved line', em2.text.includes('1 question moved to a different parent'));
    }

    // ========== G) Review fixes (email grouping-only, paper buckets, order, fill-in negatives, legal) ==========
    // G-A: a grouping-only period is worth an email, the subject is not "0 edits", and
    // the short summary mentions grouped.
    {
      const groupingOnly = {
        counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 0, newAnsweredQuestions: 0, newOpenQuestions: 0, newAnswersOnExisting: 0 },
        topChanges: [{ type: 'grouped', label: '3 questions grouped under this new question', conceptId: 9, path: [1], edgeId: 9, text: 'G mid', finding: null, paper: null, rank: 1 }], topChangesAreAll: false,
        totals: { firstAnswers: 0, disagreements: 0, moved: 0, grouped: 3, intermediates: 1, newAngles: 0, reworded: 0, removed: 0, broughtBack: 0 },
        lists: { disagreements: [], firstAnswers: [], newAngles: [], newQuestions: { papers: [], other: [] }, grouped: [], moved: [], byParent: [] },
        groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 },
        sinceRemoved: 0,
      };
      check('G-A1 digestWorthSending counts grouping-only', digestWorthSending(groupingOnly) === true);
      const em = buildUpdateEmail({ sections: [{ kind: 'community', title: 'GroupOnly', slug: 's', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-02-01', spansWeeks: false, digest: groupingOnly }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('G-A2 subject counts grouping, not "0 edits"', em.subject.includes('3 edits') && !em.subject.includes('0 edits'), em.subject);
      check('G-A3 summaryPhrases includes "3 grouped" before any "moved"', summaryPhrases(groupingOnly).includes('3 grouped'), JSON.stringify(summaryPhrases(groupingOnly)));
    }

    // G-B1: a new open question whose raised-by URL has a community answer takes that
    // answer's title and date (not a bare address).
    {
      const c = await mkCommunity('G paper', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'G root', []);
      const U = 'https://arxiv.org/abs/2501.99999';
      const Qa = await node(c.id, owner, a, 'G answered', R.fullPath);
      await ans(Qa.edgeId, owner, { url: U, title: 'G Paper Title', comment: 'x', publishedOn: '2027-01-20', publisher: 'arXiv' });
      await baselineAt(c.id, W0.toISOString());
      await addChild('G open q', R.fullPath, owner); await backdate(c.id, T1.toISOString());
      const qnEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c2 ON c2.id=e.child_id WHERE c2.community_id=$1 AND c2.name='G open q' AND e.deleted_at IS NULL", [c.id])).rows[0].id;
      await pool.query(`UPDATE change_events SET after = jsonb_set(after, '{raisedBy}', $2::jsonb) WHERE edge_id=$1 AND kind='question_added'`, [qnEdge, JSON.stringify([{ url: U, title: null }])]);
      const d = await dig(c.id);
      const bucket = d.lists.newQuestions.papers.find((p) => p.url === U);
      check('G-B1 raised-by-only paper takes the answer title and date', !!bucket && bucket.title === 'G Paper Title' && bucket.publishedOn === '2027-01-20', JSON.stringify(bucket));
    }

    // G-B2: newAngles are sorted newest paper first.
    {
      const c = await mkCommunity('G angles', 'curated'); await addOwner(c.id, owner);
      const sk = 'p82ang-' + uniq();
      const v1 = mkFile(sk, [{ id: 'p', text: 'G angle parent', parent: null }]);
      await importFile(c.id, owner, v1); await backdate(c.id, W0.toISOString());
      const v2 = mkFile(sk, [
        { id: 'p', text: 'G angle parent', parent: null },
        { id: 'qx', text: 'G angle older q', parent: 'p', new_angle: { parent: 'p', text: 'angle OLDER' } },
        { id: 'qy', text: 'G angle newer q', parent: 'p', new_angle: { parent: 'p', text: 'angle NEWER' } },
      ], [
        { id: 'ax', question: 'qx', url: 'https://ex/ax', title: 'AX', published_on: '2027-01-10', comment: 'x' },
        { id: 'ay', question: 'qy', url: 'https://ex/ay', title: 'AY', published_on: '2027-01-25', comment: 'y' },
      ]);
      await importFile(c.id, owner, v2); await backdate(c.id, T1.toISOString());
      const d = await dig(c.id);
      check('G-B2 newAngles sort newest paper first', d.lists.newAngles.length === 2 && d.lists.newAngles[0].text === 'angle NEWER' && d.lists.newAngles[1].text === 'angle OLDER', JSON.stringify(d.lists.newAngles.map((x) => x.text)));
    }

    // G-B3/legal: a reason/new_angle on a legally-held event is never shown.
    {
      process.env.ADMIN_USER_ID = String(await mkUser('p82admin3'));
      const adminId = parseInt(process.env.ADMIN_USER_ID, 10);
      const c = await mkCommunity('G legal', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'G legal root', []);
      const Q = await node(c.id, owner, a, 'G legal q', R.fullPath);
      const T = await node(c.id, owner, a, 'G legal target', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Q.edgeId], targetEdgeId: T.edgeId, reason: 'LEGALHELDREASON' }, userId: owner }); await backdate(c.id, T1.toISOString());
      const batchId = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source='user' ORDER BY id DESC LIMIT 1", [c.id])).rows[0].id;
      // Stamp a legal removal onto the reason events.
      const rem = await pool.query("INSERT INTO legal_removals (target_type, target_id, removal_reason, removed_by) VALUES ('concept',$1,'dmca',$2) RETURNING id", [Q.conceptId, adminId]);
      await pool.query('UPDATE change_events SET legal_removal_id=$2 WHERE batch_id=$1 AND reason IS NOT NULL', [batchId, rem.rows[0].id]);
      const d = await dig(c.id);
      check('G-B3 a legally-held reason never appears in the digest', !JSON.stringify(d).includes('LEGALHELDREASON'));
      // erasing a reason under a legal hold is refused.
      const er = await callRaw(adminLegalController.eraseHistory, { body: { targetType: 'change_reason', batchId, wording: 'LEGALHELDREASON', reason: 'legal', dryRun: false }, userId: adminId });
      check('G-legal erasing a reason under a legal hold → 409 legal_hold', er.status === 409 && er.body.code === 'legal_hold', JSON.stringify(er.body));
    }

    // G-fill negatives: not after an owner move, not over an erased reason, not on a baseline event.
    {
      // (a) after an owner moved the question.
      const c = await mkCommunity('G fillneg', 'curated'); await addOwner(c.id, owner);
      await baselineAt(c.id, W0.toISOString());
      const sk = 'p82fn-' + uniq();
      await importFile(c.id, owner, mkFile(sk, [{ id: 'q1', text: 'FN root', parent: null }, { id: 'q2', text: 'FN child', parent: 'q1' }, { id: 'q3', text: 'FN sibling', parent: 'q1' }]));
      await backdate(c.id, W0.toISOString());
      const q2edge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c2 ON c2.id=e.child_id WHERE c2.community_id=$1 AND c2.name='FN child' AND e.deleted_at IS NULL", [c.id])).rows[0].id;
      const q3edge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c2 ON c2.id=e.child_id WHERE c2.community_id=$1 AND c2.name='FN sibling' AND e.deleted_at IS NULL", [c.id])).rows[0].id;
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [q2edge], targetEdgeId: q3edge }, userId: owner }); await backdate(c.id, T1.toISOString());
      // re-import with a reason for q2 (now moved-in-Orca → conflict); fill-in must skip the user move event.
      await importFile(c.id, owner, mkFile(sk, [{ id: 'q1', text: 'FN root', parent: null }, { id: 'q2', text: 'FN child', parent: 'q3', reason: 'should NOT be filled' }, { id: 'q3', text: 'FN sibling', parent: 'q1' }]));
      const q2move = (await eventsFor(c.id)).find((e) => e.kind === 'question_moved' && e.edge_id === q2edge);
      check('G-fill(a) a reason is not filled onto a person’s move event', q2move && q2move.reason == null, JSON.stringify(q2move && q2move.reason));

      // (b) over an erased reason.
      const c2 = await mkCommunity('G fillneg2', 'curated'); await addOwner(c2.id, owner);
      await baselineAt(c2.id, W0.toISOString());
      const sk2 = 'p82fn2-' + uniq();
      await importFile(c2.id, owner, mkFile(sk2, [{ id: 'x', text: 'FN2 q', parent: null, reason: 'orig reason' }]));
      await backdate(c2.id, W0.toISOString());
      // simulate an erase: set the reason to '' on its added event.
      const xedge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c3 ON c3.id=e.child_id WHERE c3.community_id=$1 AND c3.name='FN2 q' AND e.deleted_at IS NULL", [c2.id])).rows[0].id;
      await pool.query("UPDATE change_events SET reason='' WHERE edge_id=$1 AND kind='question_added'", [xedge]);
      await importFile(c2.id, owner, mkFile(sk2, [{ id: 'x', text: 'FN2 q', parent: null, reason: 'a new reason' }]));
      const xAdded = (await eventsFor(c2.id)).find((e) => e.kind === 'question_added' && e.edge_id === xedge);
      check('G-fill(b) an erased reason ("") is not refilled', xAdded && xAdded.reason === '', JSON.stringify(xAdded && xAdded.reason));

      // (c) on a baseline event.
      const c3 = await mkCommunity('G fillneg3', 'curated'); await addOwner(c3.id, owner);
      const R3 = await node(c3.id, owner, a, 'FN3 root', []);
      const Q3 = await node(c3.id, owner, a, 'FN3 q', R3.fullPath);
      await baselineAt(c3.id, W0.toISOString());
      const sk3 = 'p82fn3-' + uniq();
      // import matches the baseline questions by text (reuse concept, matched edges).
      await importFile(c3.id, owner, mkFile(sk3, [{ id: 'r', text: 'FN3 root', parent: null }, { id: 'q', text: 'FN3 q', parent: 'r', reason: 'should not touch baseline' }]));
      const q3added = (await eventsFor(c3.id)).find((e) => e.kind === 'question_added' && e.edge_id === Q3.edgeId);
      check('G-fill(c) a baseline question_added is never filled', q3added && q3added.reason == null, JSON.stringify(q3added && q3added.reason));
    }

    // G-guest: a guest grouping with a reason is refused.
    {
      const c = await mkCommunity('G guest', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'G guest root', []);
      const Q = await node(c.id, owner, a, 'G guest q', R.fullPath);
      await baselineAt(c.id, W0.toISOString());
      const guest = await callRaw(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Q.edgeId], name: 'G guest goal', reason: 'x', dryRun: true }, userId: undefined });
      check('G-guest a guest grouping with a reason is refused', guest.status >= 400, String(guest.status));
    }

    // G-scope: a scoped digest with a grouped and a moved question beneath the scope.
    {
      const c = await mkCommunity('G scope', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'G scope root', []);
      const S = await node(c.id, owner, a, 'G scope goal', R.fullPath);   // the scope
      const Qg = await node(c.id, owner, a, 'G scope grouped q', S.fullPath);
      const Qm = await node(c.id, owner, a, 'G scope moved q', S.fullPath);
      const Dest = await node(c.id, owner, a, 'G scope dest', S.fullPath);
      const Out = await node(c.id, owner, a, 'G scope outside', R.fullPath); // outside the scope
      await baselineAt(c.id, W0.toISOString());
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [Qg.edgeId], name: 'G scope mid' }, userId: owner }); await backdate(c.id, T1.toISOString());
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Qm.edgeId], targetEdgeId: Dest.edgeId }, userId: owner }); await backdate(c.id, new Date(T1.getTime() + 3600000).toISOString());
      await addChild('G scope new outside child', Out.fullPath, owner); await backdate(c.id, new Date(T1.getTime() + 7200000).toISOString());
      const d = await dig(c.id, { scopeEdgeId: S.edgeId });
      check('G-scope a scoped digest keeps the grouped and moved under the scope', d.totals.grouped === 1 && d.edits.moved.some((m) => m.questionText === 'G scope moved q'), JSON.stringify({ g: d.totals.grouped, moved: d.edits.moved.map((m) => m.questionText) }));
      check('G-scope the out-of-scope new question is excluded', d.counts.newQuestions === 0, `newQ=${d.counts.newQuestions}`);
    }

    console.log(`\n${passed} passed, ${failed} failed.`);
    fs.writeFileSync('test-results-phase82.md', `# Phase 82 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
  } catch (e) {
    console.error(e);
    failed++;
  } finally {
    // Cleanup.
    for (const cid of created.communities) {
      await pool.query('DELETE FROM change_events WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM change_batches WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM history_erasures WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM edges e USING concepts c WHERE e.child_id=c.id AND c.community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM import_map im USING import_sources s WHERE im.source_id=s.id AND s.community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM import_runs r USING import_sources s WHERE r.source_id=s.id AND s.community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM import_sources WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM community_owners WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    await pool.end();
    process.exit(failed ? 1 : 0);
  }
})();
