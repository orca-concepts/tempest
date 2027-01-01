// Phase 89 tests — the owner's week note and the public change download on the "What
// changed" page. Spawns its OWN backend (reuses phase87a-launch.js) on PORT 5199,
// builds throwaway users/communities/graphs on the shared dev database, and cleans up
// every p89-% row. Re-run: node phase89-test.js (5199 free; dev DB migrated).
//
// Parts:
//   1) changeExport pure mapping (no DB): the five traps, both formats, counts agree.
//   2) The real pipeline (graph built via controllers → buildDigest → changeExport):
//      numbers agree, two answers, reworded-twice earlier wording absent, grouping flag,
//      hidden/deleted/legal/below-hidden absent.
//   3) HTTP endpoints (server on 5199): the note PUT every code (guest, reader,
//      contributor, owner, owner of another community, admin, open community, 1000 vs
//      1001, remove), that a saved note writes no change_events, the download GET
//      (invalid_format / curated_only / invalid_week), both formats, one week and all
//      weeks, filenames, and numbers agree with the page.
//   4) The email: a note, without one, over two weeks, and for a followed question.
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');

const changeExport = require('./src/utils/changeExport');
const changeDigest = require('./src/utils/changeDigest');
const changeHistory = require('./src/utils/changeHistory');
const updateEmail = require('./src/utils/updateEmail');
const updateSender = require('./src/utils/updateSender');
const { mondayUTC, ymdUTC } = require('./src/utils/changeWeeks');

const conceptsController = require('./src/controllers/conceptsController');
const votesController = require('./src/controllers/votesController');

const PORT = 5199;
const BASE = `http://127.0.0.1:${PORT}/api`;
const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
});

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail != null ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail != null ? detail : ''); }
}

const created = { communities: [], users: [] };
let ctr = 0;
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 1e6)}`;
let attrId;

function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null, text = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) { try { data = await res.json(); } catch (_) {} }
  else { try { text = await res.text(); } catch (_) {} }
  return { status: res.status, data, text, headers: res.headers };
}

let orcidCtr = 0;
function nextOrcid() {
  orcidCtr++;
  const a = String(1000 + (orcidCtr % 9000));
  const b = String(1000 + (Math.floor(orcidCtr / 9000) % 9000) + (Date.now() % 9000)).slice(-4);
  return `0000-0009-${a}-${b}`;
}
async function mkUser(username, verified = true) {
  const u = username + uniq();
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at)
     VALUES ($1, $2, 'x', $3, ${verified ? 'now()' : 'NULL'}) RETURNING id`,
    [u, u + '@test.local', nextOrcid()]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkCommunity(name, mode = 'curated') {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug, name`,
    [`${name} ${u}`, 'p89-' + u, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [cid, uid]); }
async function addContributor(cid, uid) { await pool.query('INSERT INTO community_contributors (community_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [cid, uid]); }
async function insQ(cid, owner, name, parentFullPath) {
  const conceptId = (await pool.query('INSERT INTO concepts (name,created_by,community_id) VALUES ($1,$2,$3) RETURNING id', [name, owner, cid])).rows[0].id;
  const root = parentFullPath.length === 0;
  const edgeId = (await pool.query('INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id',
    [root ? null : parentFullPath[parentFullPath.length - 1], conceptId, '{' + parentFullPath.join(',') + '}', attrId, owner])).rows[0].id;
  return { conceptId, edgeId, fullPath: [...parentFullPath, conceptId] };
}
async function writeBaseline(cid) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); await changeHistory.writeBaseline(client, { communityId: cid, userId: null, source: 'baseline', action: 'baseline' }); await client.query('COMMIT'); }
  finally { client.release(); }
}
async function backdateBaseline(cid, ts) {
  await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='baseline')", [ts, cid]);
  await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='baseline'", [ts, cid]);
}
function mockRes() { return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } }; }
async function call(fn, { params = {}, body = {}, query = {}, userId }) {
  const req = { params, body, query, user: userId ? { userId } : undefined };
  const res = mockRes(); await fn(req, res);
  return { status: res.statusCode, body: res.body };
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

// ── Part 1: pure changeExport mapping ───────────────────────────────────────────
function handDigest() {
  const A = (comment, title, url, pub, date, dispute) => ({ comment, title, url, publisher: pub, publishedOn: date, dispute: !!dispute });
  return {
    counts: { papers: { recent: 3, older: 0, undated: 0, total: 3 }, newQuestions: 1, newAnswersOnExisting: 1, newOpenQuestions: 0, newAnsweredQuestions: 1 },
    totals: { firstAnswers: 1, disagreements: 1, moved: 1, grouped: 1, intermediates: 1, newAngles: 0, reworded: 2, removed: 0, broughtBack: 1 },
    groups: [{
      goalConceptId: 10, goalPath: [1], goalText: 'Goal A',
      items: [
        { edgeId: 200, conceptId: 20, path: [1, 10], questionText: 'New question here', newPaperOnExisting: false,
          answers: [A('Finding one with "quotes"\nand a newline', 'Paper 1', 'https://ex.test/p1', 'arXiv', '2026-12-01', false),
                    A('Finding two', 'Paper 2', 'https://ex.test/p2', 'arXiv', '2026-12-02', true)] },
        { edgeId: 210, conceptId: 21, path: [1, 10], questionText: 'Existing question', newPaperOnExisting: true, gotFirstAnswer: true,
          answers: [A('-dangerous answer start', 'Paper 3', 'https://ex.test/p3', 'Venue', '2026-12-03', false)] },
        { edgeId: 220, conceptId: 22, path: [1, 10], questionText: '=FORMULA intermediate', newPaperOnExisting: false, answers: [] },
      ],
    }],
    topChanges: [{ type: 'added', label: 'Brought back', conceptId: 32, path: [1, 10], text: 'Revived question', finding: null, paper: null }],
    lists: {
      disagreements: [], firstAnswers: [], newAngles: [], newQuestions: { papers: [], other: [] },
      grouped: [{ parent: { conceptId: 10, path: [1], text: 'Goal A' }, count: 1,
        intermediates: [{ conceptId: 22, path: [1, 10], text: '=FORMULA intermediate', reason: 'a reason', cause: 'new_work',
          questions: [{ conceptId: 23, path: [1, 10, 22], text: 'Grouped child' }] }] }],
      moved: [{ edgeId: 240, conceptId: 24, path: [1, 10], questionText: 'Moved question', reason: 'because it fits', fromGoal: 'Goal A', fromGoalRemoved: false, toGoal: 'Sibling goal', toGoalConceptId: 25, toGoalPath: [1, 10], cause: 'by_hand' }],
      byParent: [],
    },
    edits: {
      // Two brought back, one of them not among topChanges: the download lists both.
      broughtBack: [
        { edgeId: 320, conceptId: 32, path: [1, 10], questionText: 'Revived question' },
        { edgeId: 330, conceptId: 33, path: [1, 10], questionText: 'Second revived question' },
      ],
      datesCorrected: 2,
      moved: [], reworded: [{ edgeId: 290, conceptId: 29, path: [1, 10], from: 'OLD WORDING ALPHA', to: 'NEW WORDING ZETA', questionText: 'NEW WORDING ZETA' }],
      editedAnswers: [{ edgeId: 310, linkId: 311, conceptId: 31, path: [1, 10], questionText: 'Edited answer question', fields: ['comment'] }],
      questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 1, tagsOrRaisedByChanged: 0, newTagGroups: [],
    },
    tidied: {
      grouped: 1, intermediates: 1, moved: 1,
      lists: {
        grouped: [{ parent: { conceptId: 10, path: [1], text: 'Goal A' }, count: 1,
          intermediates: [{ conceptId: 26, path: [1, 10], text: 'Tidy intermediate', reason: null, cause: 'tidy_up',
            questions: [{ conceptId: 27, path: [1, 10, 26], text: 'Tidied child' }] }] }],
        moved: [{ edgeId: 280, conceptId: 28, path: [1, 10], questionText: 'Tidied move', reason: null, fromGoal: 'Goal A', fromGoalRemoved: false, toGoal: 'Sibling goal', toGoalConceptId: 25, toGoalPath: [1, 10], cause: 'tidy_up' }],
      },
    },
    sinceRemoved: 0,
  };
}

function part1() {
  const base = 'https://orcaconcepts.org';
  const d = handDigest();
  const changes = changeExport.digestToChanges(d, base);

  const newQ = changes.filter((c) => c.change === 'new_question');
  const newQnonGroup = newQ.filter((c) => !c.grouping);
  const newA = changes.filter((c) => c.change === 'new_answer');
  const grouped = changes.filter((c) => c.change === 'grouped');
  const moved = changes.filter((c) => c.change === 'moved');
  const reworded = changes.filter((c) => c.change === 'reworded');
  const answerEdited = changes.filter((c) => c.change === 'answer_edited');
  const broughtBack = changes.filter((c) => c.change === 'brought_back');

  // Trap: everything new comes from groups; a question with two new answers has both.
  const nq = newQnonGroup.find((c) => c.question.text === 'New question here');
  check('P1 new_question with two answers has both', nq && nq.answers.length === 2 && nq.answers.map((a) => a.paper.url).join(',') === 'https://ex.test/p1,https://ex.test/p2', JSON.stringify(nq && nq.answers.map((a) => a.paper.url)));
  check('P1 new_question answer text is the comment', nq && nq.answers[1].text === 'Finding two');
  check('P1 new_question dispute flag only when true', nq && nq.answers[0].disagrees === undefined && nq.answers[1].disagrees === true);
  check('P1 under is the group goal', nq && nq.under && nq.under.text === 'Goal A' && nq.under.url === 'https://orcaconcepts.org/concept/10?path=1');
  check('P1 question url root-to-parent', nq && nq.question.url === 'https://orcaconcepts.org/concept/20?path=1,10');

  // grouping:true only for the answerless intermediate.
  const im = newQ.find((c) => c.question.text === '=FORMULA intermediate');
  check('P1 answerless intermediate has grouping:true', im && im.grouping === true && im.answers.length === 0);

  check('P1 new_answer first_answer + answer', newA.length === 1 && newA[0].first_answer === true && newA[0].answers.length === 1 && newA[0].answers[0].text === '-dangerous answer start');

  // Counts agree with the page (the named traps).
  check('P1 new_question (non-grouping) == counts.newQuestions', newQnonGroup.length === d.counts.newQuestions, `${newQnonGroup.length} vs ${d.counts.newQuestions}`);
  const newAnswerTotal = newA.reduce((n, c) => n + c.answers.length, 0);
  check('P1 new_answer answers == counts.newAnswersOnExisting', newAnswerTotal === d.counts.newAnswersOnExisting, `${newAnswerTotal} vs ${d.counts.newAnswersOnExisting}`);
  check('P1 grouped (shown) == totals.grouped', grouped.filter((c) => c.cause !== 'tidying').length === d.totals.grouped);
  check('P1 moved (shown) == totals.moved', moved.filter((c) => c.cause !== 'tidying').length === d.totals.moved);
  check('P1 tidied grouped == tidied.grouped', grouped.filter((c) => c.cause === 'tidying').length === d.tidied.grouped);
  check('P1 tidied moved == tidied.moved', moved.filter((c) => c.cause === 'tidying').length === d.tidied.moved);

  // Cause mapping new_papers / by_hand / tidying.
  const gShown = grouped.find((c) => c.cause !== 'tidying');
  check('P1 grouped change shape', gShown && gShown.question.text === 'Grouped child' && gShown.under.text === '=FORMULA intermediate' && gShown.previously_under === 'Goal A' && gShown.cause === 'new_papers');
  const mShown = moved.find((c) => c.cause !== 'tidying');
  check('P1 moved change shape', mShown && mShown.question.text === 'Moved question' && mShown.under.text === 'Sibling goal' && mShown.previously_under === 'Goal A' && mShown.cause === 'by_hand');
  check('P1 tidied grouped cause is tidying', grouped.some((c) => c.cause === 'tidying' && c.question.text === 'Tidied child'));
  check('P1 tidied moved cause is tidying', moved.some((c) => c.cause === 'tidying' && c.question.text === 'Tidied move'));

  // Reworded uses today's wording, never from/to.
  check('P1 reworded uses questionText', reworded.length === 1 && reworded[0].question.text === 'NEW WORDING ZETA' && reworded[0].answers === undefined);
  check('P1 answer_edited present', answerEdited.length === 1 && answerEdited[0].question.text === 'Edited answer question');
  check('P1 every brought_back question present', broughtBack.length === 2 && broughtBack[0].question.text === 'Revived question' && broughtBack[1].question.text === 'Second revived question');

  // The whole object + both formats.
  const comm = { name: 'Goal Community', slug: 'goal-community' };
  const week = { digest: d, week: '2026-12-28', weekEnd: '2027-01-04', complete: false, base };
  const entry = changeExport.weekEntry(week);
  const obj = changeExport.buildExportObject({ communityName: comm.name, slug: comm.slug, weeks: [entry], historyStartedOn: '2026-12-28', generatedOn: '2026-12-31', base });
  const json = JSON.stringify(obj);
  check('P1 JSON format tag', obj.format === 'orca-changes/1');
  check('P1 JSON community url', obj.community.url === 'https://orcaconcepts.org/c/goal-community' && obj.community.name === 'Goal Community');
  check('P1 JSON license', obj.license.name === 'CC BY 4.0' && obj.license.url === 'https://creativecommons.org/licenses/by/4.0/' && obj.license.credit === 'Goal Community, Orca (orcaconcepts.org)');
  check('P1 JSON generated_on / history_started_on', obj.generated_on === '2026-12-31' && obj.history_started_on === '2026-12-28');
  check('P1 JSON week counts', entry.counts.new_questions === 1 && entry.counts.new_answers_on_existing === 1 && entry.counts.papers === 3 && entry.counts.grouped === 1 && entry.counts.moved === 1 && entry.counts.tidied.grouped === 1 && entry.counts.tidied.moved === 1 && entry.complete === false);

  // Earlier wording: neither OLD WORDING ALPHA nor the intermediate reaches the file.
  check('P1 earlier wording not in JSON', !json.includes('OLD WORDING ALPHA'));

  // CSV.
  const csv = changeExport.toCsv(obj);
  check('P1 CSV starts with BOM', csv.charCodeAt(0) === 0xFEFF);
  const lines = csv.slice(1).split('\r\n');
  check('P1 CSV header', lines[0] === '"week","change","question","question_url","under","previously_under","answer","paper_title","paper_url","publisher","published_on","disagrees","first_answer","cause"', lines[0]);
  // NQ → 2 rows (one per answer).
  const nqRows = lines.filter((l) => l.includes('"New question here"'));
  check('P1 CSV two rows for the two-answer question', nqRows.length === 2, String(nqRows.length));
  check('P1 CSV newline flattened to a space + quotes doubled', nqRows.some((l) => l.includes('"Finding one with ""quotes"" and a newline"')), nqRows.join(' | '));
  // Formula-injection guards.
  check('P1 CSV formula guard on a question beginning with =', lines.some((l) => l.includes('"\'=FORMULA intermediate"')));
  check('P1 CSV formula guard on an answer beginning with -', lines.some((l) => l.includes('"\'-dangerous answer start"')));
  check('P1 CSV disagrees=true on the dispute answer', nqRows.some((l) => l.endsWith('"true","",""') || l.includes('"https://ex.test/p2"') && l.includes('"true"')));
  check('P1 CSV first_answer=true on the new answer', lines.some((l) => l.includes('"Existing question"') && l.includes('"true"')));
  check('P1 CSV cause new_papers on grouped', lines.some((l) => l.startsWith('"2026-12-28","grouped"') && l.endsWith('"new_papers"')));
  check('P1 CSV cause tidying on tidied rows', lines.filter((l) => l.endsWith('"tidying"')).length === 2, String(lines.filter((l) => l.endsWith('"tidying"')).length));
  check('P1 CSV earlier wording absent', !csv.includes('OLD WORDING ALPHA'));

  // Two weeks in one file (all-weeks download).
  const obj2 = changeExport.buildExportObject({ communityName: comm.name, slug: comm.slug, weeks: [changeExport.weekEntry({ digest: d, week: '2026-12-21', weekEnd: '2026-12-28', complete: true, base }), entry], historyStartedOn: '2026-12-21', generatedOn: '2026-12-31', base });
  const csv2 = changeExport.toCsv(obj2);
  check('P1 CSV over two weeks carries the week column', csv2.includes('"2026-12-21","') && csv2.includes('"2026-12-28","'));
  check('P1 JSON over two weeks has both', obj2.weeks.length === 2 && obj2.weeks[0].complete === true && obj2.weeks[1].complete === false);
}

// ── Part 2: the real pipeline ────────────────────────────────────────────────────
const PUB = { publishedOn: '2026-12-10', publisher: 'arXiv' };
async function addAnswer(owner, edgeId, url, comment, opts = {}) {
  return call(votesController.addWebLink, { userId: owner, body: { edgeId, url, title: opts.title || url, comment, publishedOn: opts.publishedOn || PUB.publishedOn, publisher: opts.publisher || PUB.publisher } });
}
async function addChild(owner, parent, name) {
  const r = await call(conceptsController.createChildConcept, { userId: owner, body: { name, parentId: parent.conceptId, path: parent.fullPath.slice(0, -1).join(',') } });
  if (r.status >= 400) throw new Error('addChild ' + JSON.stringify(r.body));
  // fetch the new edge id.
  const row = (await pool.query('SELECT e.id AS edge_id, e.child_id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.name=$1 AND e.graph_path=$2::int[] ORDER BY e.id DESC LIMIT 1', [name, '{' + parent.fullPath.join(',') + '}'])).rows[0];
  return { conceptId: row.child_id, edgeId: row.edge_id, fullPath: [...parent.fullPath, row.child_id] };
}

async function part2() {
  const owner = await mkUser('p2owner');
  const c = await mkCommunity('Pipeline');
  await addOwner(c.id, owner);
  // Pre-existing graph.
  const R = await insQ(c.id, owner, 'Root goal', []);
  const GA = await insQ(c.id, owner, 'Goal A', R.fullPath);
  const EX = await insQ(c.id, owner, 'Existing open question', GA.fullPath);
  const REW = await insQ(c.id, owner, 'REWORDZEROsentinel', GA.fullPath);
  const GROUPQ = await insQ(c.id, owner, 'Group target child', GA.fullPath);
  const MOVEQ = await insQ(c.id, owner, 'Move this question', GA.fullPath);
  const SIB = await insQ(c.id, owner, 'Sibling goal', GA.fullPath);
  const TIDYQ = await insQ(c.id, owner, 'Tidy move question', GA.fullPath);
  // One paper that answers two questions, and another paper: their dates change below.
  const D1 = await insQ(c.id, owner, 'Dated question one', GA.fullPath);
  const D2 = await insQ(c.id, owner, 'Dated question two', GA.fullPath);
  const D3 = await insQ(c.id, owner, 'Dated and edited question', GA.fullPath);
  await addAnswer(owner, D1.edgeId, 'https://ex.test/dated', 'Dated finding one.');
  await addAnswer(owner, D2.edgeId, 'https://ex.test/dated', 'Dated finding two.');
  await addAnswer(owner, D3.edgeId, 'https://ex.test/both', 'Finding to edit.');
  await writeBaseline(c.id);
  await backdateBaseline(c.id, new Date(Date.now() - 40 * 86400000));
  await pool.query("UPDATE change_batches SET created_at = now() - interval '40 days' WHERE community_id = $1", [c.id]);
  await pool.query("UPDATE change_events SET created_at = now() - interval '40 days' WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id = $1)", [c.id]);

  // In-week changes (now).
  const redate = async (edgeId, patch) => {
    const l = (await pool.query("SELECT id, url, title, comment, publisher FROM concept_links WHERE edge_id = $1", [edgeId])).rows[0];
    const res = await call(votesController.editWebLink, { userId: owner, params: { linkId: l.id, id: l.id }, body: { url: l.url, title: l.title, comment: l.comment, publisher: l.publisher, publishedOn: '2024-02-03', ...patch } });
    check(`P2 date edit on question ${edgeId} succeeded`, res.status < 400, JSON.stringify(res.body));
  };
  await redate(D1.edgeId, {});
  await redate(D2.edgeId, {});
  await redate(D3.edgeId, { comment: 'Finding after the edit.' });
  const NQ = await addChild(owner, GA, 'Brand new question');
  await addAnswer(owner, NQ.edgeId, 'https://ex.test/nq-a', 'Finding A for the new question.');
  await addAnswer(owner, NQ.edgeId, 'https://ex.test/nq-b', 'Finding B for the new question.');
  await addAnswer(owner, EX.edgeId, 'https://ex.test/ex-a', 'First answer for the existing question.');
  await call(conceptsController.renameConcept, { userId: owner, params: { id: REW.conceptId }, body: { name: 'REWORDONEsentinel' } });
  await call(conceptsController.renameConcept, { userId: owner, params: { id: REW.conceptId }, body: { name: 'REWORDTWOsentinel' } });
  const grp = await call(conceptsController.groupUnderNewParent, { userId: owner, body: { selectedEdgeIds: [GROUPQ.edgeId], name: 'New intermediate goal' } });
  check('P2 group-under-new-parent succeeded', grp.status < 400, JSON.stringify(grp.body));
  const mv = await call(conceptsController.moveIntoSibling, { userId: owner, body: { selectedEdgeIds: [MOVEQ.edgeId], targetEdgeId: SIB.edgeId } });
  check('P2 move-into-sibling succeeded', mv.status < 400, JSON.stringify(mv.body));
  // A tidied move: move TIDYQ into SIB, then relabel its batch to an import with cause tidy_up.
  const mvT = await call(conceptsController.moveIntoSibling, { userId: owner, body: { selectedEdgeIds: [TIDYQ.edgeId], targetEdgeId: SIB.edgeId } });
  check('P2 tidied move succeeded', mvT.status < 400, JSON.stringify(mvT.body));
  const lastBatch = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source='user' ORDER BY id DESC LIMIT 1", [c.id])).rows[0].id;
  await pool.query("UPDATE change_batches SET source='import' WHERE id=$1", [lastBatch]);
  await pool.query("UPDATE change_events SET cause='tidy_up' WHERE batch_id=$1", [lastBatch]);

  const CUR_MON = mondayUTC(new Date());
  const from = new Date(ymdUTC(CUR_MON) + 'T00:00:00.000Z');
  const to = new Date(from.getTime() + 7 * 86400000);
  changeDigest._clearCache();
  const digest = await changeDigest.buildDigest(pool, { communityId: c.id, from, to });
  const base = 'https://orcaconcepts.org';
  const changes = changeExport.digestToChanges(digest, base);
  const json = JSON.stringify(changeExport.buildExportObject({ communityName: c.name, slug: c.slug, weeks: [changeExport.weekEntry({ digest, week: ymdUTC(CUR_MON), weekEnd: ymdUTC(to), complete: false, base })], historyStartedOn: ymdUTC(CUR_MON), generatedOn: ymdUTC(new Date()), base }));

  // Date-only edits: one paper (two answers) counted once, with no rows; an edit of more
  // than the date is still an edited answer.
  check('P2 a corrected date counts once per paper', digest.edits.datesCorrected === 1, String(digest.edits.datesCorrected));
  check('P2 dates_corrected is in the download counts', changeExport.weekCounts(digest).dates_corrected === 1);
  const editedQs = changes.filter((x) => x.change === 'answer_edited').map((x) => x.question.text);
  check('P2 only the answer with more than a date change is an edited answer', editedQs.length === 1 && editedQs[0] === 'Dated and edited question', JSON.stringify(editedQs));

  // Two answers both present on the new question.
  const nq = changes.find((x) => x.change === 'new_question' && x.question.text === 'Brand new question');
  check('P2 new question has both answers from groups', nq && nq.answers.length === 2 && nq.answers.map((a) => a.paper.url).sort().join(',') === 'https://ex.test/nq-a,https://ex.test/nq-b', JSON.stringify(nq && nq.answers.map((a) => a.paper.url)));

  // Numbers agree with the page digest.
  const newQnonGroup = changes.filter((x) => x.change === 'new_question' && !x.grouping).length;
  const newAnswerTotal = changes.filter((x) => x.change === 'new_answer').reduce((n, x) => n + x.answers.length, 0);
  const groupedShown = changes.filter((x) => x.change === 'grouped' && x.cause !== 'tidying').length;
  const movedShown = changes.filter((x) => x.change === 'moved' && x.cause !== 'tidying').length;
  const tidiedG = changes.filter((x) => x.change === 'grouped' && x.cause === 'tidying').length;
  const tidiedM = changes.filter((x) => x.change === 'moved' && x.cause === 'tidying').length;
  check('P2 new_question == counts.newQuestions', newQnonGroup === digest.counts.newQuestions, `${newQnonGroup} vs ${digest.counts.newQuestions}`);
  check('P2 new_answer == counts.newAnswersOnExisting', newAnswerTotal === digest.counts.newAnswersOnExisting, `${newAnswerTotal} vs ${digest.counts.newAnswersOnExisting}`);
  check('P2 grouped == totals.grouped', groupedShown === digest.totals.grouped, `${groupedShown} vs ${digest.totals.grouped}`);
  check('P2 moved == totals.moved', movedShown === digest.totals.moved, `${movedShown} vs ${digest.totals.moved}`);
  check('P2 tidied grouped == tidied.grouped', tidiedG === digest.tidied.grouped, `${tidiedG} vs ${digest.tidied.grouped}`);
  check('P2 tidied moved == tidied.moved', tidiedM === digest.tidied.moved, `${tidiedM} vs ${digest.tidied.moved}`);
  check('P2 grouped cause is by_hand (user batch)', changes.some((x) => x.change === 'grouped' && x.cause === 'by_hand'));
  check('P2 moved cause is by_hand', changes.some((x) => x.change === 'moved' && x.question.text === 'Move this question' && x.cause === 'by_hand'));
  check('P2 tidied move cause is tidying', changes.some((x) => x.change === 'moved' && x.question.text === 'Tidy move question' && x.cause === 'tidying'));

  // Reworded twice: neither earlier wording in the file; today's wording present.
  const rew = changes.find((x) => x.change === 'reworded');
  check('P2 reworded present with today wording', rew && rew.question.text === 'REWORDTWOsentinel');
  const csv = changeExport.toCsv(JSON.parse(json) && changeExport.buildExportObject({ communityName: c.name, slug: c.slug, weeks: [changeExport.weekEntry({ digest, week: ymdUTC(CUR_MON), weekEnd: ymdUTC(to), complete: false, base })], historyStartedOn: ymdUTC(CUR_MON), generatedOn: ymdUTC(new Date()), base }));
  check('P2 earlier wording REWORDZERO not in JSON', !json.includes('REWORDZEROsentinel'));
  check('P2 earlier wording REWORDONE not in JSON', !json.includes('REWORDONEsentinel'));
  check('P2 earlier wording REWORDZERO not in CSV', !csv.includes('REWORDZEROsentinel'));
  check('P2 earlier wording REWORDONE not in CSV', !csv.includes('REWORDONEsentinel'));
  check('P2 today wording present in JSON', json.includes('REWORDTWOsentinel'));

  // The answerless intermediate has grouping:true.
  const imNew = changes.find((x) => x.change === 'new_question' && x.question.text === 'New intermediate goal');
  check('P2 real intermediate has grouping:true', imNew && imNew.grouping === true);

  // ── Visibility traps (separate community) ──
  const c2 = await mkCommunity('Visibility');
  await addOwner(c2.id, owner);
  const R2 = await insQ(c2.id, owner, 'Vis root', []);
  const G2 = await insQ(c2.id, owner, 'Vis goal', R2.fullPath);
  await writeBaseline(c2.id);
  await backdateBaseline(c2.id, new Date(Date.now() - 40 * 86400000));
  const VIS = await addChild(owner, G2, 'VISIBLEsentinel question');
  await addAnswer(owner, VIS.edgeId, 'https://ex.test/vis-ok', 'A visible finding.');
  const legAnsId = (await addAnswer(owner, VIS.edgeId, 'https://ex.test/LEGANSsentinel', 'A legally held finding.')).body.webLink.id;
  const HID = await addChild(owner, G2, 'HIDDENsentinel question');
  await addAnswer(owner, HID.edgeId, 'https://ex.test/hid-a', 'Hidden finding.');
  const SUB = await addChild(owner, HID, 'BELOWHIDDENsentinel question');
  await addAnswer(owner, SUB.edgeId, 'https://ex.test/sub-a', 'Below-hidden finding.');
  const DEL = await addChild(owner, G2, 'DELETEDsentinel question');
  await addAnswer(owner, DEL.edgeId, 'https://ex.test/del-a', 'Deleted finding.');
  const LEG = await addChild(owner, G2, 'LEGALHOLDsentinel question');
  await addAnswer(owner, LEG.edgeId, 'https://ex.test/leg-a', 'Legal-hold finding.');

  const buildC2 = async () => {
    const m = mondayUTC(new Date());
    const f = new Date(ymdUTC(m) + 'T00:00:00.000Z');
    const t = new Date(f.getTime() + 7 * 86400000);
    changeDigest._clearCache();
    const dg = await changeDigest.buildDigest(pool, { communityId: c2.id, from: f, to: t });
    return JSON.stringify(changeExport.buildExportObject({ communityName: c2.name, slug: c2.slug, weeks: [changeExport.weekEntry({ digest: dg, week: ymdUTC(m), weekEnd: ymdUTC(t), complete: false, base })], historyStartedOn: ymdUTC(m), generatedOn: ymdUTC(new Date()), base }));
  };
  const before = await buildC2();
  check('P2 visible question present before hiding', before.includes('VISIBLEsentinel') && before.includes('HIDDENsentinel') && before.includes('LEGANSsentinel'));
  // Now hide / delete / legal-hold.
  await pool.query('UPDATE edges SET is_hidden=true WHERE id=$1', [HID.edgeId]);
  await pool.query("UPDATE edges SET deleted_at=now(), is_hidden=true, delete_batch_id='99999999-9999-9999-9999-999999999999' WHERE id=$1", [DEL.edgeId]);
  await pool.query('UPDATE edges SET legal_hold=true WHERE id=$1', [LEG.edgeId]);
  await pool.query('UPDATE concept_links SET legal_hold=true WHERE id=$1', [legAnsId]);
  const after = await buildC2();
  check('P2 hidden question absent', !after.includes('HIDDENsentinel'));
  check('P2 question below a hidden one absent', !after.includes('BELOWHIDDENsentinel'));
  check('P2 deleted question absent', !after.includes('DELETEDsentinel'));
  check('P2 legally held question absent', !after.includes('LEGALHOLDsentinel'));
  check('P2 legally held answer absent', !after.includes('LEGANSsentinel'));
  check('P2 the visible question is still present', after.includes('VISIBLEsentinel') && after.includes('https://ex.test/vis-ok'));

  return { c, owner };
}

// ── Part 3: HTTP endpoints ───────────────────────────────────────────────────────
async function part3(adminId, scenario) {
  const { c } = scenario;
  const owner = scenario.owner;
  const ownerTok = tokenFor(owner);
  const reader = await mkUser('p3reader'); const readerTok = tokenFor(reader);
  const contributor = await mkUser('p3contrib'); await addContributor(c.id, contributor); const contribTok = tokenFor(contributor);
  const otherOwner = await mkUser('p3other'); const otherC = await mkCommunity('Other'); await addOwner(otherC.id, otherOwner); const otherTok = tokenFor(otherOwner);
  const adminTok = tokenFor(adminId);
  const openC = await mkCommunity('Open one', 'open');

  const CUR_WEEK = ymdUTC(mondayUTC(new Date()));
  const notePath = (cid) => `/communities/${cid}/changes/note`;

  // Codes.
  check('P3 note guest → 401', (await api('PUT', notePath(c.id), null, { week: CUR_WEEK, body: 'x' })).status === 401);
  check('P3 note reader → curated_owner_only', (await api('PUT', notePath(c.id), readerTok, { week: CUR_WEEK, body: 'x' })).data?.code === 'curated_owner_only');
  check('P3 note contributor → curated_owner_only', (await api('PUT', notePath(c.id), contribTok, { week: CUR_WEEK, body: 'x' })).data?.code === 'curated_owner_only');
  check('P3 note owner-of-another-community → curated_owner_only', (await api('PUT', notePath(c.id), otherTok, { week: CUR_WEEK, body: 'x' })).data?.code === 'curated_owner_only');
  check('P3 note open community → curated_only', (await api('PUT', notePath(openC.id), ownerTok, { week: CUR_WEEK, body: 'x' })).data?.code === 'curated_only');
  check('P3 note admin setting → curated_owner_only (admin may only remove)', (await api('PUT', notePath(c.id), adminTok, { week: CUR_WEEK, body: 'a note' })).data?.code === 'curated_owner_only');
  check('P3 note bad week → invalid_week', (await api('PUT', notePath(c.id), ownerTok, { week: '2026-12-29', body: 'x' })).data?.code === 'invalid_week'); // a Tuesday
  check('P3 note garbage week → invalid_week', (await api('PUT', notePath(c.id), ownerTok, { week: 'not-a-date', body: 'x' })).data?.code === 'invalid_week');
  const futureMon = ymdUTC(new Date(mondayUTC(new Date()).getTime() + 14 * 86400000));
  check('P3 note future week → invalid_week', (await api('PUT', notePath(c.id), ownerTok, { week: futureMon, body: 'x' })).data?.code === 'invalid_week');
  // A real Monday with no changes (far past).
  check('P3 note week without changes → no_changes', (await api('PUT', notePath(c.id), ownerTok, { week: '2020-01-06', body: 'x' })).data?.code === 'no_changes');
  check('P3 note 1001 chars → invalid_note', (await api('PUT', notePath(c.id), ownerTok, { week: CUR_WEEK, body: 'a'.repeat(1001) })).data?.code === 'invalid_note');
  check('P3 note non-text → invalid_note', (await api('PUT', notePath(c.id), ownerTok, { week: CUR_WEEK, body: 123 })).data?.code === 'invalid_note');

  // Owner sets a 1000-char note.
  const note1000 = 'n'.repeat(1000);
  const set1000 = await api('PUT', notePath(c.id), ownerTok, { week: CUR_WEEK, body: note1000 });
  check('P3 owner sets 1000-char note', set1000.status === 200 && set1000.data.note && set1000.data.note.body === note1000);

  // No change_events were written by saving a note.
  const ceBefore = (await pool.query('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM change_events WHERE community_id=$1', [c.id])).rows[0];
  await api('PUT', notePath(c.id), ownerTok, { week: CUR_WEEK, body: 'This week the update added papers.' });
  const ceAfter = (await pool.query('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM change_events WHERE community_id=$1', [c.id])).rows[0];
  check('P3 saving a note writes no change_events', ceBefore.c === ceAfter.c && ceBefore.m === ceAfter.m, `${JSON.stringify(ceBefore)} vs ${JSON.stringify(ceAfter)}`);

  // getCommunityChanges carries the note + canEditNote.
  const asOwner = await api('GET', `/communities/${c.slug}/changes`, ownerTok);
  check('P3 changes: note body returned', asOwner.data.note && asOwner.data.note.body === 'This week the update added papers.');
  check('P3 changes: canEditNote true for owner', asOwner.data.canEditNote === true);
  const asGuest = await api('GET', `/communities/${c.slug}/changes`, null);
  check('P3 changes: note readable by guest', asGuest.data.note && asGuest.data.note.body === 'This week the update added papers.');
  check('P3 changes: canEditNote false for guest', asGuest.data.canEditNote === false);
  const emptyWeek = await api('GET', `/communities/${c.slug}/changes?week=2020-01-06`, ownerTok);
  check('P3 changes: an owner is offered no note on a week without changes', emptyWeek.status === 200 && emptyWeek.data.canEditNote === false);
  const asReader = await api('GET', `/communities/${c.slug}/changes`, readerTok);
  check('P3 changes: canEditNote false for reader', asReader.data.canEditNote === false);
  // No author is leaked anywhere.
  check('P3 changes: no author id/name in the note', JSON.stringify(asGuest.data.note) === JSON.stringify({ body: 'This week the update added papers.' }));

  // Admin may remove.
  const adminRemove = await api('PUT', notePath(c.id), adminTok, { week: CUR_WEEK, body: '' });
  check('P3 admin removes the note', adminRemove.status === 200 && adminRemove.data.note === null);
  check('P3 note gone after admin remove', (await pool.query('SELECT COUNT(*)::int c FROM community_week_notes WHERE community_id=$1 AND week=$2', [c.id, CUR_WEEK])).rows[0].c === 0);
  // Owner sets it again and removes it with an empty body.
  await api('PUT', notePath(c.id), ownerTok, { week: CUR_WEEK, body: 'temp' });
  const ownerRemove = await api('PUT', notePath(c.id), ownerTok, { week: CUR_WEEK, body: '   ' });
  check('P3 owner removes with blank body', ownerRemove.status === 200 && ownerRemove.data.note === null);

  // ── Download ──
  const dl = (cid_slug, fmt, week) => `/communities/${cid_slug}/changes/download?format=${fmt}${week ? `&week=${week}` : ''}`;
  check('P3 download invalid_format', (await api('GET', dl(c.slug, 'pdf'), null)).data?.code === 'invalid_format');
  check('P3 download open community → curated_only', (await api('GET', dl(openC.slug, 'json'), null)).data?.code === 'curated_only');
  check('P3 download unknown slug → 404', (await api('GET', dl('p89-nope-xyz', 'json'), null)).status === 404);
  check('P3 download invalid_week', (await api('GET', dl(c.slug, 'json', '2026-12-29'), null)).data?.code === 'invalid_week');

  // JSON single week.
  const jWeek = await api('GET', dl(c.slug, 'json', CUR_WEEK), null);
  check('P3 download json content-type + disposition', (jWeek.headers.get('content-type') || '').includes('application/json') && (jWeek.headers.get('content-disposition') || '').includes(`${c.slug}-changes-${CUR_WEEK}.json`), jWeek.headers.get('content-disposition'));
  const jObj = jWeek.data;
  check('P3 download json parses + format', jObj && jObj.format === 'orca-changes/1' && jObj.weeks.length === 1 && jObj.weeks[0].week === CUR_WEEK);

  // Numbers agree with the page (same week).
  const page = await api('GET', `/communities/${c.slug}/changes?week=${CUR_WEEK}`, null);
  const pc = page.data.digest;
  const wc = jObj.weeks[0].counts;
  check('P3 download counts agree with the page digest', wc.new_questions === pc.counts.newQuestions && wc.new_answers_on_existing === pc.counts.newAnswersOnExisting && wc.grouped === pc.totals.grouped && wc.moved === pc.totals.moved && wc.tidied.grouped === pc.tidied.grouped && wc.tidied.moved === pc.tidied.moved,
    `file ${JSON.stringify(wc)} vs page nq=${pc.counts.newQuestions} grouped=${pc.totals.grouped} moved=${pc.totals.moved} tidied=${JSON.stringify(pc.tidied)}`);

  // CSV single week + all weeks. Read raw bytes: fetch's text() strips a leading BOM,
  // so the byte-order mark is checked on the arrayBuffer.
  const csvRes = await fetch(BASE + dl(c.slug, 'csv', CUR_WEEK));
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  check('P3 download csv content-type + BOM + disposition',
    (csvRes.headers.get('content-type') || '').includes('text/csv')
    && csvBytes[0] === 0xEF && csvBytes[1] === 0xBB && csvBytes[2] === 0xBF
    && (csvRes.headers.get('content-disposition') || '').includes(`${c.slug}-changes-${CUR_WEEK}.csv`),
    `${csvRes.headers.get('content-disposition')} bytes=${csvBytes[0]},${csvBytes[1]},${csvBytes[2]}`);
  const csvAll = await api('GET', dl(c.slug, 'csv'), null);
  check('P3 download csv all filename', (csvAll.headers.get('content-disposition') || '').includes(`${c.slug}-changes-all.csv`));
  const jAll = await api('GET', dl(c.slug, 'json'), null);
  check('P3 download json all filename + weeks', (jAll.headers.get('content-disposition') || '').includes(`${c.slug}-changes-all.json`) && jAll.data.weeks.length >= 1);
}

// ── Part 4: the email ────────────────────────────────────────────────────────────
function emailSection(overrides = {}) {
  const digest = {
    counts: { papers: { recent: 1, older: 0, undated: 0, total: 1 }, newQuestions: 2, newAnswersOnExisting: 0 },
    totals: { firstAnswers: 0, disagreements: 0, moved: 0, grouped: 0, intermediates: 0, reworded: 0, removed: 0, broughtBack: 0, movedBy: {}, groupedBy: {} },
    topChanges: [], topChangesAreAll: false, tidied: { grouped: 0, moved: 0 },
    edits: { moved: [], reworded: [], editedAnswers: [], questionsBroughtBack: 0 },
  };
  return {
    kind: 'community', title: 'A Community', slug: 'a-community', communityId: 1, conceptId: null, path: null,
    frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 28)), periodTo: new Date(Date.UTC(2027, 0, 4)),
    changesWeekMonday: '2026-12-28', spansWeeks: false, digest, coveredFollowIds: [1],
    ...overrides,
  };
}
function buildEmailOf(sections) {
  return updateEmail.buildUpdateEmail({ sections, baseUrl: 'https://orcaconcepts.org', stopUrl: 'https://orcaconcepts.org/x', profileUrl: 'https://orcaconcepts.org/p/1', postalAddress: '' });
}
function part4email() {
  // With a note: shown between dates and counts, escaped, shortened to 200, prefixed.
  const longNote = 'The update added 35 papers and also changed <b>how answers are checked</b>, so $L_0$ questions were reworded. ' + 'x'.repeat(300);
  const withNote = buildEmailOf([emailSection({ ownerNote: longNote })]);
  check('P4 email shows the note, prefixed', withNote.html.includes('From the owners:') && withNote.text.includes('From the owners:'));
  check('P4 email escapes the note HTML', withNote.html.includes('&lt;b&gt;') && !withNote.html.includes('<b>how answers'));
  check('P4 email keeps $ in the note literally', withNote.html.includes('$L_0$') && withNote.text.includes('$L_0$'));
  check('P4 email shortens the note to ~200 with …', withNote.text.includes('…') && withNote.text.split('From the owners: ')[1].split('\n')[0].length <= 202);

  // Without a note: no line.
  const noNote = buildEmailOf([emailSection({})]);
  check('P4 email without a note has no From the owners line', !noNote.html.includes('From the owners:') && !noNote.text.includes('From the owners:'));

  // The note is in the FULL form only. Give each section many highlights (so the full
  // form is large) and a tight size limit, so only the leading few upgrade to full and
  // carry a note — the rest collapse to minimal (or the tail) with no note.
  const bigSection = (i) => {
    const s = emailSection({ title: 'Community ' + i, communityId: i + 1, ownerNote: 'Note for community number ' + i });
    s.digest.topChanges = Array.from({ length: 12 }, (_, k) => ({ type: 'added', label: 'New question', conceptId: 1000 + i * 100 + k, path: [1, 2], edgeId: 1000 + i * 100 + k, text: `A reasonably long question title number ${k} in community ${i} to take up bytes`, finding: 'A finding sentence that adds more bytes to the full section form.', paper: { title: 'Paper ' + k, url: 'https://ex.test/paper-' + i + '-' + k, publisher: 'arXiv', publishedOn: '2026-12-01' }, rank: k + 1 }));
    s.digest.topChangesAreAll = false;
    return s;
  };
  const many = Array.from({ length: 6 }, (_, i) => bigSection(i));
  const build = (lim) => updateEmail.buildUpdateEmail({ sections: many, baseUrl: 'https://orcaconcepts.org', stopUrl: 'https://orcaconcepts.org/x', profileUrl: 'https://orcaconcepts.org/p/1', postalAddress: '', sizeLimit: lim });
  const noteCountAt = (lim) => build(lim).html.split('From the owners:').length - 1;
  check('P4 every full section carries its note (huge limit)', noteCountAt(10_000_000) === 6, String(noteCountAt(10_000_000)));
  // A tight limit collapses later sections to minimal, which carry no note.
  check('P4 collapsed sections drop the note (note only in full form)', noteCountAt(9000) < 6, String(noteCountAt(9000)));
}

async function part4sender() {
  // A real sender run: a community weekly follow with a week note → the email carries it;
  // a question follow and a multi-week span do not.
  const Mon = updateSender.mondayUTC(new Date(Date.UTC(2027, 0, 6, 14, 0, 0)));
  const now = new Date(Date.UTC(2027, 0, 6, 14, 0, 0)); // Wed 14:00 UTC, weekly due
  const W = Mon;                                         // 2027-01-04
  const owner = await mkUser('p4owner');
  const c = await mkCommunity('Mailed');
  await addOwner(c.id, owner);
  const R = await insQ(c.id, owner, 'Mail root', []);
  const GA = await insQ(c.id, owner, 'Mail goal', R.fullPath);
  const Q = await insQ(c.id, owner, 'Mail question', GA.fullPath);
  await writeBaseline(c.id);
  await backdateBaseline(c.id, new Date(W.getTime() - 40 * 86400000));
  // An in-period new answer on Q, backdated to Dec 30 (inside the Dec 28 week).
  await addAnswer(owner, Q.edgeId, 'https://ex.test/mail-a', 'A finding in the mailed week.');
  const lastBatch = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source='user' ORDER BY id DESC LIMIT 1", [c.id])).rows[0].id;
  const inWeek = new Date(Date.UTC(2026, 11, 30, 12, 0, 0));
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE id=$2', [inWeek, lastBatch]);
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id=$2', [inWeek, lastBatch]);
  // The owner note for the Dec 28 week.
  await pool.query('INSERT INTO community_week_notes (community_id, week, body, author_id) VALUES ($1,$2,$3,$4)', [c.id, '2026-12-28', 'Owners note for the mailed week.', owner]);

  const stub = () => { const emails = []; return { emails, send: async (a) => { emails.push(a); return { success: true, id: 'stub' }; } }; };
  const run = async (uid, sentThrough) => {
    const s = stub();
    const f = (await pool.query('INSERT INTO update_follows (user_id,community_id,edge_id,frequency,sent_through) VALUES ($1,$2,$3,$4,$5) RETURNING id', [uid, c.id, null, 'weekly', sentThrough])).rows[0].id;
    await updateSender.runOnce(now, { pool, baseUrl: 'https://orcaconcepts.org', perDay: 1000, previewDir: null, sleep: () => Promise.resolve(), logger: { warn() {}, error() {}, log() {} }, sendEmail: (a) => s.send(a), userIds: [uid] });
    return { email: s.emails[0], followId: f };
  };

  // Community follow, single week (sent_through = W-7d) → note present.
  const follower1 = await mkUser('p4f1');
  const r1 = await run(follower1, new Date(W.getTime() - 7 * 86400000));
  check('P4 sender: single-week community email carries the note', r1.email && r1.email.text.includes('From the owners: Owners note for the mailed week.'), r1.email ? r1.email.text.slice(0, 400) : 'no email');

  // Community follow spanning two weeks (sent_through = W-14d) → no note.
  const follower2 = await mkUser('p4f2');
  const r2 = await run(follower2, new Date(W.getTime() - 14 * 86400000));
  check('P4 sender: a two-week span shows no note', r2.email && !r2.email.text.includes('From the owners:'), r2.email ? 'had note' : 'no email');

  // Question follow (single week) → no note (the note is community-level only).
  const follower3 = await mkUser('p4f3');
  const s3 = stub();
  await pool.query('INSERT INTO update_follows (user_id,community_id,edge_id,frequency,sent_through) VALUES ($1,$2,$3,$4,$5)', [follower3, c.id, Q.edgeId, 'weekly', new Date(W.getTime() - 7 * 86400000)]);
  await updateSender.runOnce(now, { pool, baseUrl: 'https://orcaconcepts.org', perDay: 1000, previewDir: null, sleep: () => Promise.resolve(), logger: { warn() {}, error() {}, log() {} }, sendEmail: (a) => s3.send(a), userIds: [follower3] });
  check('P4 sender: a followed-question email shows no note', s3.emails[0] && !s3.emails[0].text.includes('From the owners:'), s3.emails[0] ? 'had note' : 'no email');
}

let server;
async function cleanup() {
  for (const id of created.communities) {
    await pool.query('DELETE FROM concepts WHERE community_id = $1', [id]).catch(() => {});
    await pool.query('DELETE FROM communities WHERE id = $1', [id]).catch(() => {});
  }
  for (const id of created.users) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch(() => {});
}

async function main() {
  await pool.query("DELETE FROM concepts WHERE community_id IN (SELECT id FROM communities WHERE slug LIKE 'p89-%')").catch(() => {});
  await pool.query("DELETE FROM communities WHERE slug LIKE 'p89-%'").catch(() => {});
  attrId = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
  const adminId = await mkUser('p89admin');
  server = spawn('node', ['phase87a-launch.js'], { env: { ...process.env, PORT: String(PORT), ADMIN_USER_ID: String(adminId) }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr.on('data', () => {});
  await waitPort(PORT);
  try {
    part1();
    const scenario = await part2();
    await part3(adminId, scenario);
    part4email();
    await part4sender();
  } catch (err) {
    check('test harness completed', false, err.message + '\n' + err.stack);
  } finally {
    await cleanup();
    if (server) server.kill();
    await pool.end();
    fs.writeFileSync('test-results-phase89.md', `# Phase 89 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  }
}
main();
