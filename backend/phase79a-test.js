// Phase 79a scripted tests — the weekly "What changed" engine and endpoint.
// Runs against a backend on PORT 5082 and the shared dev database. Builds throwaway
// curated/open communities with backdated change_events (via the real controllers,
// then backdating each batch) and asserts digests directly through buildDigest and
// through GET /api/communities/:slug/changes. Covers: net changes, baseline/copy
// never counted, a week before the baseline, recent/older/undated papers, every
// highlight (incl. the 60% step-down and the limits), UTC week boundaries, hidden &
// legally-removed content across weeks, no usernames/ids, every error code, open
// communities and guest access. Cleans everything up. Writes
// test-results-section-79a.md.
//
// Re-run: PORT=5082 node src/server.js   then   node phase79a-test.js
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const changeDigest = require('./src/utils/changeDigest');
const changeHistory = require('./src/utils/changeHistory');
const conceptsController = require('./src/controllers/conceptsController');
const votesController = require('./src/controllers/votesController');
const tagsController = require('./src/controllers/tagsController');
const communityCopy = require('./src/utils/communityCopy');

const BASE = 'http://localhost:5082/api';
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
  const r = await pool.query('INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id, slug', [`${name} ${uniq}`, 'p79-' + uniq, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0];
}
async function mkUser(u0) {
  const u = u0 + Date.now() + (ctr++);
  const r = await pool.query("INSERT INTO users (username,email,password_hash,orcid_id) VALUES ($1,$2,'x',$3) RETURNING id", [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]);
  created.users.push(r.rows[0].id); return r.rows[0].id;
}
function tokenFor(id) { return jwt.sign({ userId: id }, process.env.JWT_SECRET); }
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [cid, uid]); }

function mondayUTC(d) { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); x.setUTCDate(x.getUTCDate() - (x.getUTCDay() === 0 ? 6 : x.getUTCDay() - 1)); return x; }
const ymd = (d) => d.toISOString().slice(0, 10);

function mockRes() { return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } }; }
async function call(fn, { params = {}, body = {}, userId }) {
  const req = { params, body, query: {}, user: userId ? { userId } : undefined };
  const res = mockRes(); await fn(req, res);
  if (res.statusCode >= 400) throw new Error(`${fn.name} ${res.statusCode} ${JSON.stringify(res.body)}`);
  return res.body;
}
async function backdate(cid, ts) {
  const b = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source IN ('user','import') ORDER BY id DESC LIMIT 1", [cid])).rows[0];
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id=$2', [ts, b.id]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE id=$2', [ts, b.id]);
  return b.id;
}
// Insert a baseline snapshot of the current graph and backdate it.
async function baselineAt(cid, ts) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); await changeHistory.writeBaseline(client, { communityId: cid, userId: null, source: 'baseline', action: 'baseline' }); await client.query('COMMIT'); }
  finally { client.release(); }
  await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='baseline')", [ts, cid]);
  await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='baseline'", [ts, cid]);
}
// Direct graph inserts (for the baseline and for undated/legal cases).
async function insQ(cid, owner, a, name, parentFullPath) {
  const conceptId = (await pool.query('INSERT INTO concepts (name,created_by,community_id) VALUES ($1,$2,$3) RETURNING id', [name, owner, cid])).rows[0].id;
  const root = parentFullPath.length === 0;
  const edgeId = (await pool.query('INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id',
    [root ? null : parentFullPath[parentFullPath.length - 1], conceptId, '{' + parentFullPath.join(',') + '}', a, owner])).rows[0].id;
  return { conceptId, edgeId, fullPath: [...parentFullPath, conceptId] };
}
async function insA(edgeId, owner, { url, title, comment = null, publishedOn = null, publisher = null }) {
  return (await pool.query('INSERT INTO concept_links (edge_id,url,title,comment,published_on,publisher,added_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [edgeId, url, title, comment, publishedOn, publisher, owner])).rows[0].id;
}

// Digest for a week Monday (UTC) via the shared engine.
async function digestForWeek(cid, mondayStr) {
  changeDigest._clearCache();
  const from = new Date(mondayStr + 'T00:00:00.000Z');
  const to = new Date(from.getTime() + 7 * 86400000);
  return changeDigest.buildDigest(pool, { communityId: cid, from, to });
}

(async () => {
  try {
    const a = await attr();
    const owner = await mkUser('p79owner');
    const tOwner = tokenFor(owner);

    const curMon = mondayUTC(new Date());
    const wk = (n) => mondayUTC(new Date(curMon.getTime() - n * 7 * 86400000));
    const W0 = wk(10), W1 = wk(9), W2 = wk(8), W3 = wk(7);
    const at = (w, i) => new Date(w.getTime() + 3 * 86400000 + i * 60000);
    const recent = (w) => ymd(new Date(w.getTime() - 10 * 86400000));
    const OLD = '2020-01-01';

    // ========================= RICH community =========================
    const rich = await mkCommunity('P79 Rich', 'curated');
    await addOwner(rich.id, owner);
    // Baseline (W0): R > {G1, G2}; Qx (answered, older) under G1; Qopen (open) under G2.
    const R = await insQ(rich.id, owner, a, 'Network decomposition', []);
    const G1 = await insQ(rich.id, owner, a, 'Sparse autoencoders', R.fullPath);
    const G2 = await insQ(rich.id, owner, a, 'Feature geometry', R.fullPath);
    const Qx = await insQ(rich.id, owner, a, 'Does the SAE recover features?', G1.fullPath);
    await insA(Qx.edgeId, owner, { url: 'https://ex/baseline-paper', title: 'Baseline paper', comment: 'c', publishedOn: OLD, publisher: 'arXiv' });
    const Qopen = await insQ(rich.id, owner, a, 'Is there a privileged basis?', G2.fullPath);
    const QbaseGone = await insQ(rich.id, owner, a, 'Baseline question to remove', G2.fullPath);
    // Tag group with a Dispute value (baseline).
    const grp = (await pool.query("INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'Flags','answer',true,true,0,$2) RETURNING id", [rich.id, owner])).rows[0].id;
    const disputeVal = (await pool.query("INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Dispute',0) RETURNING id", [grp])).rows[0].id;
    await baselineAt(rich.id, at(W0, 0));

    // Controller helpers scoped to RICH.
    const addChild = async (name, parentConceptId, parentPathIds, ts) => { const r = await call(conceptsController.createChildConcept, { body: { name, parentId: parentConceptId, path: parentPathIds.join(',') }, userId: owner }); await backdate(rich.id, ts); return { conceptId: r.concept.id, edgeId: r.edge.id }; };
    const addAns = async (edgeId, body, ts) => { const r = await call(votesController.addWebLink, { body: { edgeId, ...body }, userId: owner }); await backdate(rich.id, ts); return r.webLink.id; };

    // ── Week 1 ──
    // Concentrate additions under G1 (3) and G3 subtree (3) so "most new work" stops
    // at R and lists G1 & G3 (neither ≥60%). Also add G4, G5 with 2 each to exceed the
    // 3-goal limit.
    const g1a = await addChild('SAE Q a', G1.conceptId, R.fullPath, at(W1, 1));
    await addAns(g1a.edgeId, { url: 'https://ex/w1-a', title: 'W1 A', comment: 'ca', publishedOn: recent(W1), publisher: 'arXiv' }, at(W1, 2));
    const g1b = await addChild('SAE Q b', G1.conceptId, R.fullPath, at(W1, 3));
    const g1bAns = await addAns(g1b.edgeId, { url: 'https://ex/w1-b', title: 'W1 B', comment: 'cb', publishedOn: OLD, publisher: 'arXiv' }, at(W1, 4)); // older
    const g1c = await addChild('SAE Q c', G1.conceptId, R.fullPath, at(W1, 5));
    await addAns(g1c.edgeId, { url: 'https://ex/w1-c', title: 'W1 C', comment: 'cc', publishedOn: recent(W1), publisher: 'arXiv' }, at(W1, 6));
    // dispute on g1a's answer
    const g1aLink = (await pool.query('SELECT id FROM concept_links WHERE edge_id=$1 LIMIT 1', [g1a.edgeId])).rows[0].id;
    await call(tagsController.setLinkTags, { params: { linkId: g1aLink }, body: { groupId: grp, valueIds: [disputeVal] }, userId: owner }); await backdate(rich.id, at(W1, 7));
    // G3 + 2 children (a new goal)
    const G3 = await addChild('Steering vectors', R.conceptId, [], at(W1, 8));
    const g3a = await addChild('Steer Q a', G3.conceptId, [R.conceptId], at(W1, 9));
    await addAns(g3a.edgeId, { url: 'https://ex/w1-s1', title: 'S1', comment: 's1', publishedOn: recent(W1), publisher: 'arXiv' }, at(W1, 10));
    const g3b = await addChild('Steer Q b', G3.conceptId, [R.conceptId], at(W1, 11));
    await addAns(g3b.edgeId, { url: 'https://ex/w1-s2', title: 'S2', comment: 's2', publishedOn: recent(W1), publisher: 'arXiv' }, at(W1, 12));
    // G4, G5 each with 2 additions (to exceed the 3-goal limit at R)
    const G4 = await addChild('Probing', R.conceptId, [], at(W1, 13));
    await addChild('Probe Q a', G4.conceptId, [R.conceptId], at(W1, 14));
    await addChild('Probe Q b', G4.conceptId, [R.conceptId], at(W1, 15));
    const G5 = await addChild('Circuits', R.conceptId, [], at(W1, 16));
    await addChild('Circuit Q a', G5.conceptId, [R.conceptId], at(W1, 17));
    await addChild('Circuit Q b', G5.conceptId, [R.conceptId], at(W1, 18));
    // NET: add Qtmp under G1 then remove it, same week → nets to nothing.
    const qtmp = await addChild('Transient question', G1.conceptId, R.fullPath, at(W1, 19));
    await call(conceptsController.softDeleteEdge, { params: { edgeId: qtmp.edgeId }, userId: owner }); await backdate(rich.id, at(W1, 20));
    // NET: add Qr under G2 and reword it twice → one added question, final wording.
    const qr = await addChild('First wording', G2.conceptId, R.fullPath, at(W1, 21));
    await call(conceptsController.renameConcept, { params: { id: qr.conceptId }, body: { name: 'Second wording' }, userId: owner }); await backdate(rich.id, at(W1, 22));
    await call(conceptsController.renameConcept, { params: { id: qr.conceptId }, body: { name: 'Final wording' }, userId: owner }); await backdate(rich.id, at(W1, 23));
    // UNDATED paper: a new question with an answer that has no published_on (direct).
    const qund = await addChild('Undated-paper question', G2.conceptId, R.fullPath, at(W1, 24));
    {
      const lid = await insA(qund.edgeId, owner, { url: 'https://ex/w1-undated', title: 'Undated', comment: 'u', publishedOn: null, publisher: null });
      const client = await pool.connect();
      try { await client.query('BEGIN'); const rec = changeHistory.startBatch(client, { communityId: rich.id, userId: owner, source: 'user', action: 'add_answer' }); rec.add({ kind: 'answer_added', conceptId: qund.conceptId, edgeId: qund.edgeId, linkId: lid, path: [...G2.fullPath, qund.conceptId], questionText: 'Undated-paper question', after: { url: 'https://ex/w1-undated', title: 'Undated', comment: 'u', publishedOn: null, publisher: null, tags: [] } }); await rec.flush(); await client.query('COMMIT'); } finally { client.release(); }
      await backdate(rich.id, at(W1, 25));
    }

    // ── Week 2 ──
    // Open question gets its first answer.
    await addAns(Qopen.edgeId, { url: 'https://ex/w2-open', title: 'First answer', comment: 'fo', publishedOn: recent(W2), publisher: 'arXiv' }, at(W2, 1));
    // NET move-and-move-back: group g1c under a new "Temp" goal, then ungroup Temp.
    await call(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [g1c.edgeId], name: 'Temp goal' }, userId: owner }); await backdate(rich.id, at(W2, 2));
    const tempGoalEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='Temp goal' AND e.deleted_at IS NULL", [rich.id])).rows[0].id;
    await call(conceptsController.ungroupEdge, { params: { edgeId: tempGoalEdge }, userId: owner }); await backdate(rich.id, at(W2, 3));
    // Real move that stays: group g1b under a new "Kept" goal.
    await call(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [g1b.edgeId], name: 'Kept goal' }, userId: owner }); await backdate(rich.id, at(W2, 4));
    // Reword a baseline question + edit its answer.
    await call(conceptsController.renameConcept, { params: { id: Qx.conceptId }, body: { name: 'Does the SAE recover known features?' }, userId: owner }); await backdate(rich.id, at(W2, 5));
    const qxLink = (await pool.query('SELECT id FROM concept_links WHERE edge_id=$1 LIMIT 1', [Qx.edgeId])).rows[0].id;
    await call(votesController.editWebLink, { params: { linkId: qxLink }, body: { title: 'Baseline paper v2' }, userId: owner }); await backdate(rich.id, at(W2, 6));
    // SINCE-REMOVED: add Qgonelater in W2 then remove it in W3.
    const qGoneLater = await addChild('Added then later removed', G2.conceptId, R.fullPath, at(W2, 7));

    // ── Week 3 ──
    const g3c = await addChild('Steer Q c', G3.conceptId, [R.conceptId], at(W3, 1));
    await addAns(g3c.edgeId, { url: 'https://ex/w3-s3', title: 'S3', comment: 's3', publishedOn: recent(W3), publisher: 'arXiv' }, at(W3, 2));
    await call(conceptsController.softDeleteEdge, { params: { edgeId: QbaseGone.edgeId }, userId: owner }); await backdate(rich.id, at(W3, 3));
    await call(conceptsController.softDeleteEdge, { params: { edgeId: qGoneLater.edgeId }, userId: owner }); await backdate(rich.id, at(W3, 4));

    // ── Assertions on RICH via buildDigest ──
    const d1 = await digestForWeek(rich.id, ymd(W1));
    check('W1 counts: new questions and recent/older/undated papers',
      d1.counts.newQuestions === 14 && d1.counts.newAnsweredQuestions === 7 && d1.counts.newOpenQuestions === 7 && d1.counts.papers.recent === 4 && d1.counts.papers.older === 1 && d1.counts.papers.undated === 1,
      JSON.stringify(d1.counts));
    check('W1 net: added-then-removed question is absent', !d1.groups.some((g) => g.items.some((i) => i.questionText === 'Transient question')), 'transient present');
    check('W1 net: reworded-twice shows only the final wording', d1.groups.some((g) => g.items.some((i) => i.questionText === 'Final wording')) && !d1.groups.some((g) => g.items.some((i) => /First wording|Second wording/.test(i.questionText))), 'wording wrong');
    check('W1 baseline questions are not counted as added', !d1.groups.some((g) => g.items.some((i) => /privileged basis|recover features/.test(i.questionText))), 'baseline counted');
    check('W1 mostNewWork lists 3 goals + more (limit)', d1.highlights.mostNewWork.length === 3 && d1.highlights.mostNewWorkMore >= 1, JSON.stringify({ n: d1.highlights.mostNewWork.map((x) => x.text + ':' + x.count), more: d1.highlights.mostNewWorkMore }));
    check('W1 dispute highlight present', d1.highlights.disputes.length === 1, JSON.stringify(d1.highlights.disputes));
    check('W1 new goal highlight includes Steering vectors', d1.highlights.newGoals.some((g) => g.questionText === 'Steering vectors'), JSON.stringify(d1.highlights.newGoals.map((g) => g.questionText)));

    const d2 = await digestForWeek(rich.id, ymd(W2));
    check('W2 firstAnswers lists the open question now answered', d2.highlights.firstAnswers.some((q) => q.questionText === 'Is there a privileged basis?'), JSON.stringify(d2.highlights.firstAnswers.map((q) => q.questionText)));
    // Phase 82b: grouping g1b under a NEW "Kept goal" is now a GROUPED change, not a
    // move; the temp group+ungroup of g1c nets to nothing.
    check('W2 moved-and-moved-back nets to nothing; grouping g1b is a grouped change',
      d2.edits.moved.length === 0 && d2.totals.grouped === 1
      && d2.lists.grouped.some((g) => g.intermediates.some((im) => im.text === 'Kept goal' && im.questions.some((q) => q.text === 'SAE Q b'))),
      JSON.stringify({ moved: d2.edits.moved, grouped: d2.totals.grouped }));
    check('W2 reworded + edited answer recorded', d2.edits.reworded.length === 1 && d2.edits.editedAnswers.length === 1 && d2.edits.editedAnswers[0].fields.includes('title'), JSON.stringify({ r: d2.edits.reworded.length, e: d2.edits.editedAnswers }));
    check('W2 sinceRemoved counts the question later removed', d2.sinceRemoved >= 1, `sinceRemoved=${d2.sinceRemoved}`);
    check('W2 "Added then later removed" is absent now', !d2.groups.some((g) => g.items.some((i) => i.questionText === 'Added then later removed')), 'present');

    const d3 = await digestForWeek(rich.id, ymd(W3));
    check('W3 questionsRemoved counts both removals', d3.edits.questionsRemoved === 2, `removed=${d3.edits.questionsRemoved}`);

    // ── API envelope + guest + no PII + hidden text (RICH) ──
    const def = await api('GET', `/communities/${rich.slug}/changes`, tOwner);
    check('default week = most recent with changes (W3), prev=W2, next=null', def.status === 200 && def.data.week === ymd(W3) && def.data.previousWeek === ymd(W2) && def.data.nextWeek === null, JSON.stringify({ w: def.data.week, p: def.data.previousWeek, n: def.data.nextWeek }));
    check('envelope has lastChangedAt + historyStartedOn (the baseline date)', !!def.data.lastChangedAt && def.data.historyStartedOn === ymd(at(W0, 0)), JSON.stringify({ lc: def.data.lastChangedAt, hs: def.data.historyStartedOn, want: ymd(at(W0, 0)) }));
    const guest = await api('GET', `/communities/${rich.slug}/changes?week=${ymd(W1)}`, null);
    check('guest can read the changes page (200)', guest.status === 200 && guest.data.week === ymd(W1), `status ${guest.status}`);
    // Removed text absent in every week; no usernames/ids.
    let richAllJson = '';
    for (const w of [ymd(W1), ymd(W2), ymd(W3)]) { const r = await api('GET', `/communities/${rich.slug}/changes?week=${w}`, tOwner); richAllJson += JSON.stringify(r.data); }
    check('removed question text appears in no week', !/Transient question|Baseline question to remove|Added then later removed/.test(richAllJson), 'removed text leaked');
    check('no usernames / user ids / batch ids in the response', !/"username"|"userId"|"user_id"|"batchId"|"batch_id"|"added_by"|"created_by"/.test(richAllJson), 'PII key leaked');

    // ========================= Legal removal hides across weeks =========================
    const legal = await mkCommunity('P79 Legal', 'curated');
    await addOwner(legal.id, owner);
    const LR = await insQ(legal.id, owner, a, 'Legal root', []);
    await baselineAt(legal.id, at(W0, 0));
    const addChildL = async (name, pc, pp, ts) => { const r = await call(conceptsController.createChildConcept, { body: { name, parentId: pc, path: pp.join(',') }, userId: owner }); await backdate(legal.id, ts); return { conceptId: r.concept.id, edgeId: r.edge.id }; };
    // W1: add a goal LG with a secret child question + secret answer.
    const LG = await addChildL('Legal goal LG', LR.conceptId, [], at(W1, 1));
    const lsec = await addChildL('SECRETQUESTION phrase', LG.conceptId, [LR.conceptId], at(W1, 2));
    const lsecLink = await (async () => { const r = await call(votesController.addWebLink, { body: { edgeId: lsec.edgeId, url: 'https://ex/secret', title: 'SECRETPAPER phrase', comment: 'SECRETCOMMENT', publishedOn: recent(W1), publisher: 'arXiv' }, userId: owner }); await backdate(legal.id, at(W1, 3)); return r.webLink.id; })();
    // Before legal removal: the text shows in W1.
    const beforeLR = await api('GET', `/communities/${legal.slug}/changes?week=${ymd(W1)}`, tOwner);
    check('legal: text is present before the removal', /SECRETQUESTION/.test(JSON.stringify(beforeLR.data)), 'not present pre-removal');
    // Legally remove the ANSWER's edge's concept (the question) — hides the question
    // and its answer. Use the admin mark helper + live legal_hold.
    {
      const rid = (await pool.query("INSERT INTO legal_removals (target_type,target_id,removal_reason,removed_by) VALUES ('concept',$1,'illegal_content',$2) RETURNING id", [lsec.conceptId, owner])).rows[0].id;
      await pool.query('UPDATE concepts SET legal_hold=true WHERE id=$1', [lsec.conceptId]);
      const client = await pool.connect();
      try { await client.query('BEGIN'); await changeHistory.markEventsForRemoval(client, { target_type: 'concept', target_id: lsec.conceptId }, rid); await client.query('COMMIT'); } finally { client.release(); }
    }
    const afterLR = await api('GET', `/communities/${legal.slug}/changes?week=${ymd(W1)}`, tOwner);
    check('legal: the legally-removed question/answer text is gone from the week', !/SECRETQUESTION|SECRETPAPER|SECRETCOMMENT/.test(JSON.stringify(afterLR.data)), 'legal text leaked');
    check('legal: it is counted as since-removed', afterLR.data.digest.sinceRemoved >= 1, `sinceRemoved=${afterLR.data.digest.sinceRemoved}`);
    // Ancestor legal removal hides descendants: legally hold LG (the goal) → its child
    // (if it were still shown) disappears. Add a second visible child, then hold LG.
    const lchild2 = await addChildL('Ancestor-hidden child ANCPHRASE', LG.conceptId, [LR.conceptId], at(W1, 4));
    await (async () => { await call(votesController.addWebLink, { body: { edgeId: lchild2.edgeId, url: 'https://ex/anc', title: 'ANCPAPER', comment: 'x', publishedOn: recent(W1), publisher: 'arXiv' }, userId: owner }); await backdate(legal.id, at(W1, 5)); })();
    const withChild = await api('GET', `/communities/${legal.slug}/changes?week=${ymd(W1)}`, tOwner);
    check('legal: a normal descendant shows before the ancestor is held', /ANCPHRASE/.test(JSON.stringify(withChild.data)), 'child not shown');
    {
      const rid = (await pool.query("INSERT INTO legal_removals (target_type,target_id,removal_reason,removed_by) VALUES ('edge',$1,'illegal_content',$2) RETURNING id", [LG.edgeId, owner])).rows[0].id;
      await pool.query('UPDATE edges SET legal_hold=true, is_hidden=true WHERE id=$1', [LG.edgeId]);
      await pool.query('UPDATE concepts SET legal_hold=true WHERE id=$1', [LG.conceptId]);
      const client = await pool.connect();
      try { await client.query('BEGIN'); await changeHistory.markEventsForRemoval(client, { target_type: 'edge', target_id: LG.edgeId }, rid); await client.query('COMMIT'); } finally { client.release(); }
    }
    const ancHeld = await api('GET', `/communities/${legal.slug}/changes?week=${ymd(W1)}`, tOwner);
    check('legal: holding an ancestor hides its descendants from the week', !/ANCPHRASE|ANCPAPER/.test(JSON.stringify(ancHeld.data)), 'descendant leaked under held ancestor');

    // ========================= Week before the baseline =========================
    const earlyWeek = ymd(wk(12)); // two weeks before W0's baseline
    const early = await digestForWeek(rich.id, earlyWeek);
    check('a week before the baseline has no changes', early.counts.newQuestions === 0 && early.groups.length === 0 && early.edits.questionsRemoved === 0, JSON.stringify(early.counts));

    // ========================= UTC week boundary =========================
    const bnd = await mkCommunity('P79 Boundary', 'curated');
    await addOwner(bnd.id, owner);
    const BR = await insQ(bnd.id, owner, a, 'Boundary root', []);
    await baselineAt(bnd.id, at(W0, 0));
    const bq1 = await call(conceptsController.createChildConcept, { body: { name: 'Last second of previous week', parentId: BR.conceptId, path: '' }, userId: owner });
    await backdate(bnd.id, new Date(W2.getTime() - 1)); // 23:59:59.999 the Sunday before W2
    const bq2 = await call(conceptsController.createChildConcept, { body: { name: 'First instant of this week', parentId: BR.conceptId, path: '' }, userId: owner });
    await backdate(bnd.id, new Date(W2.getTime())); // exactly Monday 00:00:00.000 UTC
    const bPrev = await digestForWeek(bnd.id, ymd(W1));
    const bThis = await digestForWeek(bnd.id, ymd(W2));
    check('UTC boundary: an event at 23:59:59.999 Sunday counts in the earlier week', bPrev.groups.some((g) => g.items.some((i) => i.questionText === 'Last second of previous week')) && !bThis.groups.some((g) => g.items.some((i) => i.questionText === 'Last second of previous week')), 'prev boundary wrong');
    check('UTC boundary: an event at Monday 00:00:00 counts in the new week', bThis.groups.some((g) => g.items.some((i) => i.questionText === 'First instant of this week')), 'this boundary wrong');

    // ========================= Copy batch never counted =========================
    const copySrc = await mkCommunity('P79 CopySrc', 'curated');
    await addOwner(copySrc.id, owner);
    const CR = await insQ(copySrc.id, owner, a, 'Copy source root', []);
    await insQ(copySrc.id, owner, a, 'Copy source child', CR.fullPath);
    await baselineAt(copySrc.id, at(W0, 0));
    // Perform a copy, then backdate its copy batch into W2.
    let copyCid;
    {
      const client = await pool.connect();
      try { await client.query('BEGIN'); const r = await communityCopy.performCopy(client, { srcId: copySrc.id, srcMode: 'curated', name: 'P79 Copied ' + (ctr++), description: null, userId: owner, dryRun: false }); await client.query('COMMIT'); copyCid = r.community.id; created.communities.push(copyCid); }
      finally { client.release(); }
    }
    await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='copy')", [at(W2, 0), copyCid]);
    await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='copy'", [at(W2, 0), copyCid]);
    const copyW2 = await digestForWeek(copyCid, ymd(W2));
    check('a copy batch within a week is the starting point, not changes', copyW2.counts.newQuestions === 0 && copyW2.groups.length === 0, JSON.stringify(copyW2.counts));

    // ========================= 60% step-down =========================
    const step = await mkCommunity('P79 Step', 'curated');
    await addOwner(step.id, owner);
    const SR = await insQ(step.id, owner, a, 'Step root', []);
    const SA = await insQ(step.id, owner, a, 'Dominant goal', SR.fullPath);
    const SB = await insQ(step.id, owner, a, 'Minor goal', SR.fullPath);
    const SA1 = await insQ(step.id, owner, a, 'Sub goal one', SA.fullPath);
    const SA2 = await insQ(step.id, owner, a, 'Sub goal two', SA.fullPath);
    await baselineAt(step.id, at(W0, 0));
    const addStep = async (name, pc, pp, ts) => { await call(conceptsController.createChildConcept, { body: { name, parentId: pc, path: pp.join(',') }, userId: owner }); await backdate(step.id, ts); };
    // 8 additions under SA (via SA1:4, SA2:4), 1 under SB → SA holds 8/9 ≈ 89% ≥ 60%,
    // so "most new work" steps into SA and lists SA1 & SA2.
    for (let i = 0; i < 4; i++) await addStep(`A1 q${i}`, SA1.conceptId, [SR.conceptId, SA.conceptId], at(W1, 1 + i));
    for (let i = 0; i < 4; i++) await addStep(`A2 q${i}`, SA2.conceptId, [SR.conceptId, SA.conceptId], at(W1, 10 + i));
    await addStep('B q0', SB.conceptId, [SR.conceptId], at(W1, 20));
    await addStep('B q1', SB.conceptId, [SR.conceptId], at(W1, 21));
    const dStep = await digestForWeek(step.id, ymd(W1));
    const stepGoals = dStep.highlights.mostNewWork.map((g) => g.text).sort();
    check('60% step-down: steps into the dominant goal and lists its sub-goals', JSON.stringify(stepGoals) === JSON.stringify(['Sub goal one', 'Sub goal two']), JSON.stringify(dStep.highlights.mostNewWork.map((g) => g.text + ':' + g.count)));

    // ========================= Errors, open community, unknown slug =========================
    const open = await mkCommunity('P79 Open', 'open');
    await addOwner(open.id, owner);
    const openR = await api('GET', `/communities/${open.slug}/changes`, tOwner);
    check('open community → 404 curated_only', openR.status === 404 && openR.data.code === 'curated_only', `${openR.status} ${openR.data?.code}`);
    const unknown = await api('GET', `/communities/p79-does-not-exist-${Date.now()}/changes`, tOwner);
    check('unknown slug → 404', unknown.status === 404, `${unknown.status}`);
    const badDate = await api('GET', `/communities/${rich.slug}/changes?week=not-a-date`, tOwner);
    check('invalid_week: not a date → 400', badDate.status === 400 && badDate.data.code === 'invalid_week', `${badDate.status} ${badDate.data?.code}`);
    const notMon = await api('GET', `/communities/${rich.slug}/changes?week=${ymd(new Date(W1.getTime() + 86400000))}`, tOwner); // a Tuesday
    check('invalid_week: not a Monday → 400', notMon.status === 400 && notMon.data.code === 'invalid_week', `${notMon.status} ${notMon.data?.code}`);
    const future = await api('GET', `/communities/${rich.slug}/changes?week=${ymd(mondayUTC(new Date(Date.now() + 14 * 86400000)))}`, tOwner);
    check('invalid_week: a future Monday → 400', future.status === 400 && future.data.code === 'invalid_week', `${future.status} ${future.data?.code}`);
    // A valid past week with no changes → 200 with empty digest.
    const emptyWeek = await api('GET', `/communities/${rich.slug}/changes?week=${ymd(wk(11))}`, tOwner);
    // Phase 82 (B6): the endpoint no longer returns `groups`; check the trimmed shape.
    check('a valid week with no changes → 200 empty', emptyWeek.status === 200 && emptyWeek.data.digest && emptyWeek.data.digest.lists.byParent.length === 0 && emptyWeek.data.digest.counts.newQuestions === 0, `${emptyWeek.status}`);
    // A community with no changes yet → week null.
    const fresh = await mkCommunity('P79 Fresh', 'curated');
    await addOwner(fresh.id, owner);
    const freshR = await api('GET', `/communities/${fresh.slug}/changes`, tOwner);
    check('a community with no changes yet → week: null', freshR.status === 200 && freshR.data.week === null, `${freshR.status} ${JSON.stringify(freshR.data.week)}`);

    // single-batch / single-day digest also works through buildDigest.
    const dayDigest = await (async () => { changeDigest._clearCache(); const from = at(W1, 0); const to = at(W1, 0); to.setUTCHours(23, 59, 59); const f = new Date(ymd(W1) + 'T00:00:00Z'); const t = new Date(f.getTime() + 86400000); return changeDigest.buildDigest(pool, { communityId: rich.id, from: f, to: t }); })();
    check('buildDigest works for a single day (not just a week)', typeof dayDigest.counts.newQuestions === 'number', JSON.stringify(dayDigest.counts));

    // ========================= Fix-pass checks (moves, goals, since-removed) =========================
    const addChildIn = async (cid, name, pc, pp, ts) => { const r = await call(conceptsController.createChildConcept, { body: { name, parentId: pc, path: pp.join(',') }, userId: owner }); await backdate(cid, ts); return { conceptId: r.concept.id, edgeId: r.edge.id }; };
    const addAnsIn = async (cid, edgeId, body, ts) => { const r = await call(votesController.addWebLink, { body: { edgeId, ...body }, userId: owner }); await backdate(cid, ts); return r.webLink.id; };

    // (a) Moving a question with several levels beneath it → exactly ONE move.
    {
      const c = await mkCommunity('P79 MoveDeep', 'curated'); await addOwner(c.id, owner);
      const r = await insQ(c.id, owner, a, 'MD root', []);
      const A = await insQ(c.id, owner, a, 'Goal A', r.fullPath);
      const B = await insQ(c.id, owner, a, 'Goal B', r.fullPath);
      const A1 = await insQ(c.id, owner, a, 'A1', A.fullPath);
      await insQ(c.id, owner, a, 'A11', A1.fullPath);
      await baselineAt(c.id, at(W0, 0));
      await call(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [A.edgeId], targetEdgeId: B.edgeId }, userId: owner }); await backdate(c.id, at(W1, 1));
      const d = await digestForWeek(c.id, ymd(W1));
      check('moving a question with sub-levels gives exactly one move', d.edits.moved.length === 1 && d.edits.moved[0].questionText === 'Goal A', JSON.stringify(d.edits.moved.map((m) => m.questionText)));
    }

    // (b) Grouping two questions that have sub-questions → two moves + one new question.
    {
      const c = await mkCommunity('P79 Group2', 'curated'); await addOwner(c.id, owner);
      const r = await insQ(c.id, owner, a, 'G2 root', []);
      const P1 = await insQ(c.id, owner, a, 'P1', r.fullPath);
      const P2 = await insQ(c.id, owner, a, 'P2', r.fullPath);
      await insQ(c.id, owner, a, 'P1a', P1.fullPath);
      await insQ(c.id, owner, a, 'P2a', P2.fullPath);
      await baselineAt(c.id, at(W0, 0));
      await call(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [P1.edgeId, P2.edgeId], name: 'New parent goal' }, userId: owner }); await backdate(c.id, at(W1, 1));
      const d = await digestForWeek(c.id, ymd(W1));
      // Phase 82b: this is a GROUPED change (2 questions under 1 new intermediate), not
      // two moves; the answerless intermediate is NOT counted as a new question.
      const grp = (d.lists.grouped || []).find((g) => g.intermediates.some((im) => im.text === 'New parent goal'));
      const im = grp && grp.intermediates.find((x) => x.text === 'New parent goal');
      const grpNames = im ? im.questions.map((q) => q.text).sort() : [];
      check('grouping two parents is one grouped change (two questions, one intermediate, no new question)',
        d.edits.moved.length === 0 && d.totals.grouped === 2 && d.totals.intermediates === 1
        && d.counts.newQuestions === 0 && JSON.stringify(grpNames) === JSON.stringify(['P1', 'P2']),
        JSON.stringify({ moved: d.edits.moved.length, grouped: d.totals.grouped, inter: d.totals.intermediates, newQ: d.counts.newQuestions, names: grpNames }));
    }

    // (c) Ungrouping lists only the former DIRECT children.
    {
      const c = await mkCommunity('P79 Ungroup', 'curated'); await addOwner(c.id, owner);
      const r = await insQ(c.id, owner, a, 'UG root', []);
      const G = await insQ(c.id, owner, a, 'Group goal', r.fullPath);
      const C1 = await insQ(c.id, owner, a, 'Child one', G.fullPath);
      await insQ(c.id, owner, a, 'Child two', G.fullPath);
      await insQ(c.id, owner, a, 'Grandchild', C1.fullPath);
      await baselineAt(c.id, at(W0, 0));
      await call(conceptsController.ungroupEdge, { params: { edgeId: G.edgeId }, userId: owner }); await backdate(c.id, at(W1, 1));
      const d = await digestForWeek(c.id, ymd(W1));
      const movedNames = d.edits.moved.map((m) => m.questionText).sort();
      check('ungroup lists only the former direct children', JSON.stringify(movedNames) === JSON.stringify(['Child one', 'Child two']) && d.edits.questionsRemoved === 1, JSON.stringify({ moved: movedNames, removed: d.edits.questionsRemoved }));
    }

    // (d) A question whose OLD goal was itself moved later still shows that goal's name.
    {
      const c = await mkCommunity('P79 OldGoalMoved', 'curated'); await addOwner(c.id, owner);
      const r = await insQ(c.id, owner, a, 'OG root', []);
      const A = await insQ(c.id, owner, a, 'Old goal A', r.fullPath);
      const B = await insQ(c.id, owner, a, 'Goal B', r.fullPath);
      const M = await insQ(c.id, owner, a, 'The moving question', A.fullPath);
      const A2 = await insQ(c.id, owner, a, 'A sub', A.fullPath);
      await baselineAt(c.id, at(W0, 0));
      // W1: move M into its existing sibling A2 (M's parent A → A2). A real MOVE, old goal = A.
      await call(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [M.edgeId], targetEdgeId: A2.edgeId }, userId: owner }); await backdate(c.id, at(W1, 1));
      // W2: move A itself under B (A stays visible).
      await call(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [A.edgeId], targetEdgeId: B.edgeId }, userId: owner }); await backdate(c.id, at(W2, 1));
      const d = await digestForWeek(c.id, ymd(W1));
      const mv = d.edits.moved.find((m) => m.questionText === 'The moving question');
      check('a question whose old goal was later moved still names that goal (not "since removed")', !!mv && mv.fromGoal === 'Old goal A' && mv.fromGoalRemoved === false && mv.toGoal === 'A sub', JSON.stringify(mv));
    }

    // (e) A past week's new goal is still listed after it is moved in a later week.
    {
      const c = await mkCommunity('P79 PastGoal', 'curated'); await addOwner(c.id, owner);
      const r = await insQ(c.id, owner, a, 'PG root', []);
      const A = await insQ(c.id, owner, a, 'PG goal A', r.fullPath);
      await baselineAt(c.id, at(W0, 0));
      // W1: add a new goal NG under A with a sub-question → NG is a "new goal".
      const NG = await addChildIn(c.id, 'New goal NG', A.conceptId, r.fullPath, at(W1, 1));
      await addChildIn(c.id, 'NG sub', NG.conceptId, A.fullPath, at(W1, 2));
      // W2: group NG under a new wrapper (NG's parent A → Wrapper). NG stays visible.
      await call(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [NG.edgeId], name: 'Wrapper goal' }, userId: owner }); await backdate(c.id, at(W2, 1));
      const d = await digestForWeek(c.id, ymd(W1));
      check('a past week\'s new goal is still listed after it is moved later', d.highlights.newGoals.some((g) => g.questionText === 'New goal NG'), JSON.stringify(d.highlights.newGoals.map((g) => g.questionText)));
    }

    // (f) sinceRemoved counts an answer added with a NEW question, later removed while
    //     the question stayed (fix 4).
    {
      const c = await mkCommunity('P79 AnsGone', 'curated'); await addOwner(c.id, owner);
      const r = await insQ(c.id, owner, a, 'AG root', []);
      await baselineAt(c.id, at(W0, 0));
      const Q = await addChildIn(c.id, 'New question with a doomed answer', r.conceptId, [], at(W1, 1));
      const lid = await addAnsIn(c.id, Q.edgeId, { url: 'https://ex/doomed', title: 'Doomed answer', comment: 'x', publishedOn: recent(W1), publisher: 'arXiv' }, at(W1, 2));
      // W2: remove the answer only; the question stays.
      await call(votesController.removeWebLink, { body: { linkId: lid }, userId: owner }); await backdate(c.id, at(W2, 1));
      const d = await digestForWeek(c.id, ymd(W1));
      const stillHasQ = d.groups.some((g) => g.items.some((i) => i.questionText === 'New question with a doomed answer' && i.answers.length === 0));
      check('sinceRemoved counts an answer added with a new question then removed', d.sinceRemoved >= 1 && stillHasQ, JSON.stringify({ since: d.sinceRemoved, stillHasQ }));
    }

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    if (created.users.length) await pool.query('DELETE FROM legal_removals WHERE removed_by = ANY($1::int[])', [created.users]).catch(() => {});
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-section-79a.md'), `# Phase 79a test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
