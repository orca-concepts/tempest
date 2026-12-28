// Phase 80c scripted tests — the simpler email/page: firstSentence, the digest's
// topChanges (kinds, choosing rules, determinism, combining, totals) and the email's
// icon counts (singulars, zeros, the footer sentence). NOTHING is ever sent. It refuses
// to run against a non-local database (DATABASE_URL set) to protect production. It calls
// the real curated controllers and changeDigest/updateEmail directly against the local
// dev DB (no HTTP server needed), builds throwaway communities with backdated change
// history, verifies, then cleans everything up. Writes test-results-section-80c.md.
//
// Re-run:  node phase80c-test.js
require('dotenv').config();

if (process.env.DATABASE_URL) {
  console.error('Refusing to run: DATABASE_URL is set (this test is local-only).');
  process.exit(1);
}

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const changeDigest = require('./src/utils/changeDigest');
const updateEmail = require('./src/utils/updateEmail');
const changeHistory = require('./src/utils/changeHistory');
const conceptsController = require('./src/controllers/conceptsController');
const votesController = require('./src/controllers/votesController');
const tagsController = require('./src/controllers/tagsController');

const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}

const created = { communities: [], users: [] };
let ctr = 0;
let ATTR = null;
async function attr() { if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; return ATTR; }
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query('INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id, slug', [`${name} ${uniq}`, 'p80c-' + uniq, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0];
}
async function mkUser(u0) {
  const u = u0 + Date.now() + (ctr++);
  const r = await pool.query("INSERT INTO users (username,email,password_hash,orcid_id) VALUES ($1,$2,'x',$3) RETURNING id", [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]);
  created.users.push(r.rows[0].id); return r.rows[0].id;
}
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [cid, uid]); }
async function node(cid, owner, a, name, parentFullPath) {
  const conceptId = (await pool.query('INSERT INTO concepts (name,created_by,community_id) VALUES ($1,$2,$3) RETURNING id', [name, owner, cid])).rows[0].id;
  const root = parentFullPath.length === 0;
  const edgeId = (await pool.query('INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id',
    [root ? null : parentFullPath[parentFullPath.length - 1], conceptId, '{' + parentFullPath.join(',') + '}', a, owner])).rows[0].id;
  return { conceptId, edgeId, fullPath: [...parentFullPath, conceptId] };
}
async function ans(edgeId, owner, o) {
  return (await pool.query('INSERT INTO concept_links (edge_id,url,title,comment,published_on,publisher,added_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [edgeId, o.url, o.title, o.comment, o.publishedOn || null, o.publisher || null, owner])).rows[0].id;
}
async function batch(cid, owner, source, action, ts) {
  return (await pool.query('INSERT INTO change_batches (community_id,user_id,source,action,created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id', [cid, source === 'baseline' ? null : owner, source, action, ts])).rows[0].id;
}
async function ev(batchId, cid, e) {
  await pool.query(
    `INSERT INTO change_events (batch_id,community_id,kind,concept_id,edge_id,link_id,path,before,after,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::int[],$8,$9,$10)`,
    [batchId, cid, e.kind, e.conceptId ?? null, e.edgeId ?? null, e.linkId ?? null, '{' + (e.path || []).join(',') + '}', e.before ? JSON.stringify(e.before) : null, e.after ? JSON.stringify(e.after) : null, e.createdAt]
  );
}

// Controller helpers (real change history written) — mirrors phase79a-test.
function mockRes() { return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } }; }
async function callC(fn, { params = {}, body = {}, userId }) {
  const req = { params, body, query: {}, user: userId ? { userId } : undefined };
  const res = mockRes(); await fn(req, res);
  if (res.statusCode >= 400) throw new Error(`${fn.name} ${res.statusCode} ${JSON.stringify(res.body)}`);
  return res.body;
}
async function baselineAt(cid, ts) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); await changeHistory.writeBaseline(client, { communityId: cid, userId: null, source: 'baseline', action: 'baseline' }); await client.query('COMMIT'); }
  finally { client.release(); }
  await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='baseline')", [ts, cid]);
  await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='baseline'", [ts, cid]);
}
async function backdate(cid, ts) {
  const b = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source IN ('user','import') ORDER BY id DESC LIMIT 1", [cid])).rows[0];
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id=$2', [ts, b.id]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE id=$2', [ts, b.id]);
}

const labels = (tc) => tc.map((x) => x.label).sort();
const typesByText = (tc) => Object.fromEntries(tc.map((x) => [x.text, x.type]));

(async () => {
  try {
    const a = await attr();
    const owner = await mkUser('p80c');

    // Period window (all UTC).
    const from = new Date(Date.UTC(2027, 0, 4)); // a Monday
    const to = new Date(from.getTime() + 7 * 86400000);
    const T0 = new Date(from.getTime() - 30 * 86400000);
    const Tpre = new Date(from.getTime() - 3 * 86400000);
    const T1 = new Date(from.getTime() + 2 * 86400000);
    const dig = async (cid, opts = {}) => { changeDigest._clearCache(); return changeDigest.buildDigest(pool, { communityId: cid, from, to, ...opts }); };

    // ========================= A) firstSentence =========================
    const fs1 = changeDigest.firstSentence;
    check('A firstSentence: stops at the first sentence', fs1('The approach isolates a reproducible circuit. More detail here.') === 'The approach isolates a reproducible circuit.');
    check('A firstSentence: a short "Yes." adds the next sentence', fs1('Yes. The method works as described in the paper here.') === 'Yes. The method works as described in the paper here.');
    check('A firstSentence: "Yes." alone is kept', fs1('Yes.') === 'Yes.');
    check('A firstSentence: does not stop after e.g.', fs1('We used e.g. SAEs to decompose the model into features that matter.') === 'We used e.g. SAEs to decompose the model into features that matter.');
    check('A firstSentence: does not stop after Fig.', fs1('See Fig. 3 for the main result of the study described here now.') === 'See Fig. 3 for the main result of the study described here now.');
    check('A firstSentence: does not stop after a single initial', fs1('As J. Smith showed, the circuit is reproducible across seeds.') === 'As J. Smith showed, the circuit is reproducible across seeds.');
    check('A firstSentence: does not stop at "No." before a digit', fs1('No. 5 in the list is the key one that matters most here.') === 'No. 5 in the list is the key one that matters most here.');
    check('A firstSentence: stops at a question mark', fs1('Does this result hold for substantially larger models? We think so based on the data.') === 'Does this result hold for substantially larger models?');
    const longF = fs1('word '.repeat(100));
    check('A firstSentence: caps at ~240 chars with an ellipsis, never changing words', longF.length <= 241 && longF.endsWith('…'));
    check('A firstSentence: empty and null are empty strings', fs1('') === '' && fs1(null) === '');

    // ========================= B) email counts: singulars, zeros, footer =======
    {
      const one = { counts: { papers: { recent: 1, older: 0, undated: 0, total: 1 }, newQuestions: 1, newAnsweredQuestions: 1, newOpenQuestions: 0, newAnswersOnExisting: 1 }, highlights: {}, topChanges: [], topChangesAreAll: true, totals: { firstAnswers: 1, disagreements: 1, moved: 1, reworded: 1, removed: 1, broughtBack: 1 }, groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const emOne = updateEmail.buildUpdateEmail({ sections: [{ kind: 'community', title: 'Singulars', slug: 's', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: false, digest: one }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('B counts singulars: "1 new question, from 1 paper"', emOne.text.includes('1 new question, from 1 paper'));
      check('B counts singulars: "1 open question got a first answer"', emOne.text.includes('1 open question got a first answer'));
      check('B counts singulars: "1 new disagreement with earlier work"', emOne.text.includes('1 new disagreement with earlier work'));
      check('B counts singulars: "1 question moved"', emOne.text.includes('1 question moved'));
      check('B counts singulars: "1 question or answer reworded/removed"', emOne.text.includes('1 question or answer reworded') && emOne.text.includes('1 question or answer removed'));
      check('B counts singulars: "1 question brought back"', emOne.text.includes('1 question brought back'));

      const zero = { counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 0, newAnsweredQuestions: 0, newOpenQuestions: 0, newAnswersOnExisting: 2 }, highlights: {}, topChanges: [], topChangesAreAll: true, totals: { firstAnswers: 0, disagreements: 0, moved: 3, reworded: 0, removed: 0, broughtBack: 0 }, groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const emZero = updateEmail.buildUpdateEmail({ sections: [{ kind: 'community', title: 'Zeros', slug: 's', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: false, digest: zero }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('B zeros: no new papers → "new answers" line has no "from" part, and no question/first-answer lines', emZero.text.includes('2 new answers') && !emZero.text.includes('from 0') && !/open question.? got a first answer/.test(emZero.text) && !/new question/.test(emZero.text));
      check('B zeros: a zero kind leaves out its whole line (no "reworded"/"removed"/"brought back")', !/reworded|removed|brought back/.test(emZero.text));
      check('B zeros: "3 questions moved" plural', emZero.text.includes('3 questions moved'));

      // Footer sentence: a question name ending with "?" gets no extra full stop.
      const qDigest = { counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 1, newAnsweredQuestions: 1, newOpenQuestions: 0, newAnswersOnExisting: 0 }, highlights: {}, topChanges: [], topChangesAreAll: true, totals: { firstAnswers: 0, disagreements: 0, moved: 0, reworded: 0, removed: 0, broughtBack: 0 }, groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const emQ = updateEmail.buildUpdateEmail({ sections: [{ kind: 'question', title: 'Do neurons encode features that match linear probes?', slug: 's', communityId: 1, conceptId: 1, path: [], frequency: 'every', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: false, digest: qDigest }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('B footer: no "?." after a question name', emQ.text.includes('every change to Do neurons encode features that match linear probes?') && !emQ.text.includes('linear probes?.'));
      const longName = 'A very long followed question that goes on and on and on and really should be shortened before it reaches the footer line of the email for sure';
      const emLong = updateEmail.buildUpdateEmail({ sections: [{ kind: 'question', title: longName, slug: 's', communityId: 1, conceptId: 1, path: [], frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: false, digest: qDigest }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      // The footer reason line uses the ~100-char shortened name (the title row above
      // still shows the full name, so don't assert the full name is absent everywhere).
      check('B footer: a long question name is shortened (~100) with an ellipsis', emLong.text.includes('You asked for weekly emails about ' + updateEmail.shortenName(longName, 100)) && updateEmail.shortenName(longName, 100).endsWith('…'));
    }

    // ========================= C) each kind of topChanges entry =============
    {
      const c = await mkCommunity('C Kinds', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'C root', []);
      const G1 = await node(c.id, owner, a, 'C goal 1', R.fullPath);
      const G2 = await node(c.id, owner, a, 'C goal 2', R.fullPath);
      const Qexist = await node(c.id, owner, a, 'C existing answered question', G1.fullPath);
      await ans(Qexist.edgeId, owner, { url: 'https://ex/c-exist', title: 'Exist paper', comment: 'Existing finding.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      const Qopen = await node(c.id, owner, a, 'C open question', G2.fullPath);
      const Qbb = await node(c.id, owner, a, 'C brought-back question', G2.fullPath);
      const Qrw = await node(c.id, owner, a, 'C reworded question', G2.fullPath);
      const Qea = await node(c.id, owner, a, 'C edited-answer question', G2.fullPath);
      const QeaLink = await ans(Qea.edgeId, owner, { url: 'https://ex/c-ea', title: 'EA paper', comment: 'EA finding.', publishedOn: '2020-02-02', publisher: 'arXiv' });
      const Qmv = await node(c.id, owner, a, 'C moved question', G1.fullPath);
      const Qsib = await node(c.id, owner, a, 'C sibling target', G1.fullPath); // move Qmv under this sibling
      await baselineAt(c.id, T0);
      // Pre-period: delete Qbb.
      await callC(conceptsController.softDeleteEdge, { params: { edgeId: Qbb.edgeId }, userId: owner }); await backdate(c.id, Tpre);
      // In-period changes.
      const nq1 = await callC(conceptsController.createChildConcept, { body: { name: 'C new question with answer', parentId: G1.conceptId, path: `${R.conceptId}` }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: nq1.edge.id, url: 'https://ex/c-nq1', title: 'NQ1 paper', comment: 'A clear finding about the method here.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      await callC(conceptsController.createChildConcept, { body: { name: 'C new open question', parentId: G1.conceptId, path: `${R.conceptId}` }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: Qopen.edgeId, url: 'https://ex/c-first', title: 'First answer paper', comment: 'The first answer to this question.', publishedOn: '2026-12-21', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const disp = await callC(votesController.addWebLink, { body: { edgeId: Qexist.edgeId, url: 'https://ex/c-disp', title: 'Dispute paper', comment: 'This disputes the earlier result.', publishedOn: '2026-12-22', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const grp = (await pool.query("INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'Flags','answer',true,true,0,$2) RETURNING id", [c.id, owner])).rows[0].id;
      const dval = (await pool.query("INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Dispute',0) RETURNING id", [grp])).rows[0].id;
      await callC(tagsController.setLinkTags, { params: { linkId: disp.webLink.id }, body: { groupId: grp, valueIds: [dval] }, userId: owner }); await backdate(c.id, T1);
      await callC(conceptsController.renameConcept, { params: { id: Qrw.conceptId }, body: { name: 'C reworded question (new wording)' }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.editWebLink, { params: { linkId: QeaLink }, body: { title: 'EA paper v2' }, userId: owner }); await backdate(c.id, T1);
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [Qmv.edgeId], targetEdgeId: Qsib.edgeId }, userId: owner }); await backdate(c.id, T1);
      await callC(conceptsController.createChildConcept, { body: { name: 'C brought-back question', parentId: G2.conceptId, path: `${R.conceptId}` }, userId: owner }); await backdate(c.id, T1);

      const d = await dig(c.id);
      check('C eight candidate kinds → topChangesAreAll true, all shown', d.topChangesAreAll === true && d.topChanges.length === 8, JSON.stringify(labels(d.topChanges)));
      const wantLabels = ['1 question moved here', 'Answer edited', 'Brought back', 'Disagrees with earlier work', 'First answer', 'New answer', 'New question', 'New question, no answer yet'].sort();
      // Note: Qexist already had an answer and gained a DISPUTED one → it is the single
      // "Disagrees" entry (not "New answer"). So the eight are the eight distinct kinds.
      const got = labels(d.topChanges);
      check('C every kind appears exactly once', JSON.stringify(got) === JSON.stringify(['1 question moved here', 'Answer edited', 'Brought back', 'Disagrees with earlier work', 'First answer', 'New question', 'New question, no answer yet', 'Reworded'].sort()), JSON.stringify(got));
      const byText = typesByText(d.topChanges);
      check('C the disagrees entry carries a finding (first sentence of the comment)', d.topChanges.some((x) => x.type === 'disagrees' && x.finding === 'This disputes the earlier result.'), JSON.stringify(d.topChanges.find((x) => x.type === 'disagrees')));
      check('C a moved entry links its destination goal', d.topChanges.some((x) => x.type === 'moved' && x.conceptId != null && x.text === 'C sibling target'));
      check('C no topChanges entry carries an anchor field any more', d.topChanges.every((x) => !('anchor' in x)));

      // A new goal (added question with sub-questions) is NOT listed on its own.
      const c2 = await mkCommunity('C NewGoal', 'curated'); await addOwner(c2.id, owner);
      const R2 = await node(c2.id, owner, a, 'NG root', []);
      await baselineAt(c2.id, T0);
      const ng = await callC(conceptsController.createChildConcept, { body: { name: 'NG the new goal', parentId: R2.conceptId, path: '' }, userId: owner }); await backdate(c2.id, T1);
      const ngc = await callC(conceptsController.createChildConcept, { body: { name: 'NG sub-question', parentId: ng.concept.id, path: `${R2.conceptId}` }, userId: owner }); await backdate(c2.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: ngc.edge.id, url: 'https://ex/ng', title: 'NG paper', comment: 'A finding.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c2.id, T1);
      const dng = await dig(c2.id);
      check('C a new goal is not listed on its own (only its sub-question is)', !dng.topChanges.some((x) => x.text === 'NG the new goal') && dng.topChanges.some((x) => x.text === 'NG sub-question'), JSON.stringify(dng.topChanges.map((x) => x.text)));
    }

    // ========================= D) choosing rules & determinism ==============
    // Build a graph of N new questions under one goal, each with an answer; paperUrls
    // cycles, so round-robin-by-paper spread can be checked.
    // n new questions with answers, spread over `goalCount` goals and `paperCount`
    // papers (goal index and paper index use different cycles so they do not align).
    async function addsCommunity(label, n, paperCount, goalCount = 1) {
      const c = await mkCommunity(label, 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, `${label} root`, []);
      const bb = await batch(c.id, owner, 'baseline', 'baseline', T0);
      await ev(bb, c.id, { kind: 'question_added', conceptId: R.conceptId, edgeId: R.edgeId, path: [R.conceptId], after: { text: `${label} root`, tags: [], raisedBy: [] }, createdAt: T0 });
      const goals = [];
      for (let g = 0; g < goalCount; g++) {
        const G = await node(c.id, owner, a, `${label} goal ${g}`, R.fullPath);
        await ev(bb, c.id, { kind: 'question_added', conceptId: G.conceptId, edgeId: G.edgeId, path: G.fullPath, after: { text: `${label} goal ${g}`, tags: [], raisedBy: [] }, createdAt: T0 });
        // A baseline answer so the goal is already "answered" (not a first answer later).
        const gAns = await ans(G.edgeId, owner, { url: `https://ex/${label}/base-${g}`, title: 'baseline', comment: 'b.', publishedOn: '2020-01-01', publisher: 'arXiv' });
        await ev(bb, c.id, { kind: 'answer_added', conceptId: G.conceptId, edgeId: G.edgeId, linkId: gAns, path: G.fullPath, after: { url: `https://ex/${label}/base-${g}`, title: 'baseline', comment: 'b.', publishedOn: '2020-01-01', publisher: 'arXiv', tags: [] }, createdAt: T0 });
        goals.push(G);
      }
      const ab = await batch(c.id, owner, 'user', 'add', T1);
      for (let i = 0; i < n; i++) {
        const G = goals[i % goalCount];
        const q = await node(c.id, owner, a, `${label} q${i}`, G.fullPath);
        const url = `https://ex/${label}/paper-${i % paperCount}`;
        const body = { url, title: `${label} paper ${i % paperCount}`, comment: `${label} finding ${i}.`, publishedOn: `2026-12-${String(1 + (i % 27)).padStart(2, '0')}`, publisher: 'arXiv' };
        const lid = await ans(q.edgeId, owner, body);
        await ev(ab, c.id, { kind: 'question_added', conceptId: q.conceptId, edgeId: q.edgeId, path: q.fullPath, after: { text: `${label} q${i}`, tags: [], raisedBy: [] }, createdAt: T1 });
        await ev(ab, c.id, { kind: 'answer_added', conceptId: q.conceptId, edgeId: q.edgeId, linkId: lid, path: q.fullPath, after: { ...body, tags: [] }, createdAt: T1 });
      }
      return c;
    }
    {
      // 300 new questions from 35 papers, no other kind → the 8 are from 8 DIFFERENT papers.
      const c = await addsCommunity('D35', 300, 35, 1);
      const d = await dig(c.id);
      check('D 300 new questions → topChanges capped at 8, not "all"', d.topChanges.length === 8 && d.topChangesAreAll === false);
      const papers = new Set(d.topChanges.map((x) => x.paper && x.paper.url));
      check('D the 8 highlights are from 8 different papers (one paper cannot fill the list)', papers.size === 8, `distinct papers = ${papers.size}`);
      check('D the counts still report all 300', d.counts.newQuestions === 300);

      // Spread over goals: 300 questions across 10 goals and 35 papers → the 8 span
      // several goals (paths), not all one goal.
      const cg = await addsCommunity('Dgoals', 300, 35, 10);
      const dg = await dig(cg.id);
      const goalPaths = new Set(dg.topChanges.map((x) => (x.path || []).join(',')));
      check('D the 8 highlights are spread over goals, not all under one', goalPaths.size >= 4, `distinct goals = ${goalPaths.size}`);

      const c8 = await addsCommunity('D8', 8, 8, 1);
      const d8 = await dig(c8.id);
      check('D exactly 8 changes → topChangesAreAll true, 8 shown', d8.topChangesAreAll === true && d8.topChanges.length === 8);

      const c9 = await addsCommunity('D9', 9, 9, 1);
      const d9a = await dig(c9.id);
      const d9b = await dig(c9.id);
      check('D exactly 9 changes → topChangesAreAll false, 8 shown', d9a.topChangesAreAll === false && d9a.topChanges.length === 8);
      check('D the same data gives the same topChanges twice (deterministic)', JSON.stringify(d9a.topChanges) === JSON.stringify(d9b.topChanges));
    }

    // ========================= E) one question fits two kinds ================
    {
      const c = await mkCommunity('E TwoKinds', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'E root', []);
      const Qo = await node(c.id, owner, a, 'E open then disputed', R.fullPath); // open at baseline
      await baselineAt(c.id, T0);
      // In-period: give it its first answer, tagged Dispute → it is both a first answer
      // and a disagreement; it must appear once, as a disagreement (kind 1 before 2).
      const link = await callC(votesController.addWebLink, { body: { edgeId: Qo.edgeId, url: 'https://ex/e-disp', title: 'E paper', comment: 'A disputing first answer.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const grp = (await pool.query("INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'Flags','answer',true,true,0,$2) RETURNING id", [c.id, owner])).rows[0].id;
      const dval = (await pool.query("INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Dispute',0) RETURNING id", [grp])).rows[0].id;
      await callC(tagsController.setLinkTags, { params: { linkId: link.webLink.id }, body: { groupId: grp, valueIds: [dval] }, userId: owner }); await backdate(c.id, T1);
      const d = await dig(c.id);
      const forQ = d.topChanges.filter((x) => x.text === 'E open then disputed');
      check('E a question fitting two kinds appears once, as a disagreement', forQ.length === 1 && forQ[0].type === 'disagrees', JSON.stringify(d.topChanges.map((x) => `${x.type}:${x.text}`)));
    }

    // ========================= F) moves combined by destination + totals =====
    {
      const c = await mkCommunity('F Moves', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'F root', []);
      const A = await node(c.id, owner, a, 'F goal A', R.fullPath);
      const Bn = await node(c.id, owner, a, 'F goal B', A.fullPath);       // B is a sibling of A's children
      // A ROOT-level goal, so ungrouping it moves its child up to the TOP LEVEL (a root).
      const GoneSrc = await node(c.id, owner, a, 'F source goal to remove', []);
      const M1 = await node(c.id, owner, a, 'F m1', A.fullPath);
      const M2 = await node(c.id, owner, a, 'F m2', A.fullPath);
      const M4 = await node(c.id, owner, a, 'F m4 (from removed goal)', GoneSrc.fullPath);
      await baselineAt(c.id, T0);
      // Move M1, M2 into B (siblings under A; destination B, count 2).
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [M1.edgeId, M2.edgeId], targetEdgeId: Bn.edgeId }, userId: owner }); await backdate(c.id, T1);
      // Ungroup the root goal GoneSrc → its only child M4 becomes a root (the top level)
      // and GoneSrc is removed → one move to the top level, from a goal now removed.
      await callC(conceptsController.ungroupEdge, { params: { edgeId: GoneSrc.edgeId }, userId: owner }); await backdate(c.id, T1);

      const d = await dig(c.id);
      const moveEntries = d.topChanges.filter((x) => x.type === 'moved');
      const toB = moveEntries.find((x) => x.text === 'F goal B');
      const toTop = moveEntries.find((x) => x.conceptId == null);
      check('F moves to goal B are combined into one "2 questions moved here" entry', !!toB && toB.label === '2 questions moved here', JSON.stringify(moveEntries.map((x) => `${x.label}/${x.text}`)));
      check('F a move to the top level is one entry, text "The top level", no link', !!toTop && toTop.label === '1 question moved here' && toTop.text === 'The top level' && toTop.path == null);
      check('F a move from a removed goal still appears (fromGoalRemoved on the edit)', d.edits.moved.some((m) => m.questionText === 'F m4 (from removed goal)' && m.fromGoalRemoved === true), JSON.stringify(d.edits.moved.map((m) => `${m.questionText}:${m.fromGoalRemoved}`)));
      // totals vs lists.
      check('F totals.moved equals edits.moved.length', d.totals.moved === d.edits.moved.length && d.totals.moved === 3, `${d.totals.moved} vs ${d.edits.moved.length}`);
      check('F totals.reworded equals reworded + edited answers', d.totals.reworded === d.edits.reworded.length + d.edits.editedAnswers.length);
      check('F totals.removed equals questions + answers removed', d.totals.removed === d.edits.questionsRemoved + d.edits.answersRemoved && d.totals.removed === 1, `removed=${d.totals.removed} q=${d.edits.questionsRemoved} a=${d.edits.answersRemoved}`);
    }

    // ========================= G) scoped digest =============================
    {
      const c = await mkCommunity('G Scope', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'G root', []);
      const Sc = await node(c.id, owner, a, 'G scope goal', R.fullPath);
      const Other = await node(c.id, owner, a, 'G other goal', R.fullPath);
      await baselineAt(c.id, T0);
      const inScope = await callC(conceptsController.createChildConcept, { body: { name: 'G inside scope', parentId: Sc.conceptId, path: `${R.conceptId}` }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: inScope.edge.id, url: 'https://ex/g-in', title: 'G in paper', comment: 'In-scope finding.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const outScope = await callC(conceptsController.createChildConcept, { body: { name: 'G outside scope', parentId: Other.conceptId, path: `${R.conceptId}` }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: outScope.edge.id, url: 'https://ex/g-out', title: 'G out paper', comment: 'Out-of-scope finding.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const dAll = await dig(c.id);
      const dScoped = await dig(c.id, { scopeEdgeId: Sc.edgeId });
      check('G unscoped sees both new questions', dAll.counts.newQuestions === 2);
      check('G scoped sees only the in-scope question', dScoped.counts.newQuestions === 1 && dScoped.topChanges.some((x) => x.text === 'G inside scope') && !dScoped.topChanges.some((x) => x.text === 'G outside scope'), JSON.stringify(dScoped.topChanges.map((x) => x.text)));
    }

    // ========================= H) visibility & erased wording ================
    {
      const c = await mkCommunity('H Vis', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'H root', []);
      await baselineAt(c.id, T0);
      const secret = await callC(conceptsController.createChildConcept, { body: { name: 'H SECRETQUESTION phrase', parentId: R.conceptId, path: '' }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: secret.edge.id, url: 'https://ex/h-secret', title: 'H SECRETPAPER phrase', comment: 'H SECRETFINDING phrase here now.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const before = await dig(c.id);
      check('H the question shows before any removal', JSON.stringify(before.topChanges).includes('SECRETQUESTION'));
      // Legally hold it.
      await pool.query('UPDATE concepts SET legal_hold=true WHERE id=$1', [secret.concept.id]);
      await pool.query('UPDATE edges SET legal_hold=true, is_hidden=true WHERE id=$1', [secret.edge.id]);
      const afterLegal = await dig(c.id);
      check('H a legally-held question never appears in topChanges (no secret text)', !/SECRETQUESTION|SECRETPAPER|SECRETFINDING/.test(JSON.stringify(afterLegal.topChanges)), JSON.stringify(afterLegal.topChanges));

      // Soft-deleted and hidden-only are likewise absent.
      const c2 = await mkCommunity('H Vis2', 'curated'); await addOwner(c2.id, owner);
      const R2 = await node(c2.id, owner, a, 'H2 root', []);
      await baselineAt(c2.id, T0);
      const del = await callC(conceptsController.createChildConcept, { body: { name: 'H2 DELSECRET', parentId: R2.conceptId, path: '' }, userId: owner }); await backdate(c2.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: del.edge.id, url: 'https://ex/h2-del', title: 'd', comment: 'DELSECRET finding.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c2.id, T1);
      const hid = await callC(conceptsController.createChildConcept, { body: { name: 'H2 HIDSECRET', parentId: R2.conceptId, path: '' }, userId: owner }); await backdate(c2.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: hid.edge.id, url: 'https://ex/h2-hid', title: 'h', comment: 'HIDSECRET finding.', publishedOn: '2026-12-20', publisher: 'arXiv' }, userId: owner }); await backdate(c2.id, T1);
      await pool.query('UPDATE edges SET deleted_at=now(), is_hidden=true WHERE id=$1', [del.edge.id]);
      await pool.query('UPDATE edges SET is_hidden=true WHERE id=$1', [hid.edge.id]);
      const d2 = await dig(c2.id);
      check('H a soft-deleted and a hidden question never appear in topChanges', !/DELSECRET|HIDSECRET/.test(JSON.stringify(d2.topChanges)), JSON.stringify(d2.topChanges.map((x) => x.text)));

      // Erased earlier wording: a reworded event with its earlier text nulled shows the
      // current name, never the erased text.
      const c3 = await mkCommunity('H Erase', 'curated'); await addOwner(c3.id, owner);
      const R3 = await node(c3.id, owner, a, 'H3 root', []);
      const Qer = await node(c3.id, owner, a, 'H3 current wording', R3.fullPath);
      const bb = await batch(c3.id, owner, 'baseline', 'baseline', T0);
      await ev(bb, c3.id, { kind: 'question_added', conceptId: R3.conceptId, edgeId: R3.edgeId, path: [R3.conceptId], after: { text: 'H3 root', tags: [], raisedBy: [] }, createdAt: T0 });
      // baseline text ERASED (null) — stands for a wording an admin erased later.
      await ev(bb, c3.id, { kind: 'question_added', conceptId: Qer.conceptId, edgeId: Qer.edgeId, path: Qer.fullPath, after: { text: null, tags: [], raisedBy: [] }, createdAt: T0 });
      const rb = await batch(c3.id, owner, 'user', 'rename', T1);
      await ev(rb, c3.id, { kind: 'question_reworded', conceptId: Qer.conceptId, edgeId: Qer.edgeId, path: Qer.fullPath, before: { text: null }, after: { text: 'H3 current wording' }, createdAt: T1 });
      const d3 = await dig(c3.id);
      const rw = d3.topChanges.find((x) => x.type === 'reworded');
      check('H erased earlier wording → the reworded entry shows the current name', !!rw && rw.text === 'H3 current wording' && d3.edits.reworded[0] && d3.edits.reworded[0].from === null, JSON.stringify(rw));
    }

    // ========================= I) email escaping: <b>, $&, long word =========
    {
      const title = 'A <b>bold</b> $& question with aVeryLongUnbrokenWord' + 'x'.repeat(400);
      const d = { counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 1, newAnsweredQuestions: 1, newOpenQuestions: 0, newAnswersOnExisting: 0 }, highlights: {}, topChanges: [{ type: 'added', label: 'New question', conceptId: 1, path: [], edgeId: 1, text: title, finding: 'A $& finding with <b>tags</b>.', paper: { title: 'Paper <b>$&</b>', url: 'https://example.com/x', publisher: 'arXiv', publishedOn: '2026-12-20' }, anchor: 'q' }], topChangesAreAll: true, totals: { firstAnswers: 0, disagreements: 0, moved: 0, reworded: 0, removed: 0, broughtBack: 0 }, groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const em = updateEmail.buildUpdateEmail({ sections: [{ kind: 'community', title, slug: 's', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: false, digest: d }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      check('I <b> is escaped in the HTML (no live tag)', em.html.includes('&lt;b&gt;') && !em.html.includes('<b>bold'));
      check('I $& survives verbatim (no String.replace mangling)', em.html.includes('$&') && em.text.includes('$&'));
      check('I the long unbroken word is present and the email still builds', em.text.includes('x'.repeat(400)) && typeof em.subject === 'string');
    }

    // ========================= J) the fixed picking order (> 8 changes) ======
    // Every kind present, 14 candidates. 4 disagreements (3 share paper P1, 1 is P2),
    // 2 first answers, 3 new questions, 1 new open, 1 move, 1 reworded, 1 edited answer,
    // 1 brought back. Built from hand-authored events for exact control.
    let dJ, cKinds8Digest;
    {
      const c = await mkCommunity('J Picking', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'J root', []);
      const G1 = await node(c.id, owner, a, 'J G1', R.fullPath);
      const G2 = await node(c.id, owner, a, 'J G2', R.fullPath);
      const grp = (await pool.query("INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'Flags','answer',true,true,0,$2) RETURNING id", [c.id, owner])).rows[0].id;
      const dval = (await pool.query("INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Dispute',0) RETURNING id", [grp])).rows[0].id;
      const QA = await node(c.id, owner, a, 'J QA', G1.fullPath);
      const QB = await node(c.id, owner, a, 'J QB', G1.fullPath);
      const QC = await node(c.id, owner, a, 'J QC', G1.fullPath);
      const QD = await node(c.id, owner, a, 'J QD', G1.fullPath);
      const QF1 = await node(c.id, owner, a, 'J QF1', G2.fullPath);
      const QF2 = await node(c.id, owner, a, 'J QF2', G2.fullPath);
      const QR = await node(c.id, owner, a, 'J QR new wording', G2.fullPath);
      const QE = await node(c.id, owner, a, 'J QE', G2.fullPath);
      const QM = await node(c.id, owner, a, 'J QM', G2.fullPath);      // live under G2; was under G1
      const QBB = await node(c.id, owner, a, 'J QBB', G2.fullPath);
      const bb = await batch(c.id, owner, 'baseline', 'baseline', T0);
      const qa = (nd, text, path) => ev(bb, c.id, { kind: 'question_added', conceptId: nd.conceptId, edgeId: nd.edgeId, path, after: { text, tags: [], raisedBy: [] }, createdAt: T0 });
      const ba = async (nd, text, path, body) => { await qa(nd, text, path); if (body) { const lid = await ans(nd.edgeId, owner, body); await ev(bb, c.id, { kind: 'answer_added', conceptId: nd.conceptId, edgeId: nd.edgeId, linkId: lid, path, after: { ...body, tags: [] }, createdAt: T0 }); return lid; } };
      await ba(R, 'J root', [R.conceptId]);
      await ba(G1, 'J G1', G1.fullPath, { url: 'https://ex/j/g1base', title: 'b', comment: 'b.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(G2, 'J G2', G2.fullPath, { url: 'https://ex/j/g2base', title: 'b', comment: 'b.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(QA, 'J QA', QA.fullPath, { url: 'https://ex/j/qa0', title: 'qa', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(QB, 'J QB', QB.fullPath, { url: 'https://ex/j/qb0', title: 'qb', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(QC, 'J QC', QC.fullPath, { url: 'https://ex/j/qc0', title: 'qc', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(QD, 'J QD', QD.fullPath, { url: 'https://ex/j/qd0', title: 'qd', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(QF1, 'J QF1', QF1.fullPath);                                  // open
      await ba(QF2, 'J QF2', QF2.fullPath);                                  // open
      await ba(QR, 'J QR old wording', QR.fullPath, { url: 'https://ex/j/qr0', title: 'qr', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      const qeLink = await ba(QE, 'J QE', QE.fullPath, { url: 'https://ex/j/qe0', title: 'J QE title old', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ba(QM, 'J QM', [R.conceptId, G1.conceptId, QM.conceptId], { url: 'https://ex/j/qm0', title: 'qm', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' }); // baseline OLD path under G1
      await ba(QBB, 'J QBB', QBB.fullPath, { url: 'https://ex/j/qbb0', title: 'qbb', comment: 'c.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      // Pre-period: remove QBB.
      const pb = await batch(c.id, owner, 'user', 'remove', Tpre);
      await ev(pb, c.id, { kind: 'question_removed', conceptId: QBB.conceptId, edgeId: QBB.edgeId, path: QBB.fullPath, before: { reason: 'deleted', affectedEdgeIds: [] }, createdAt: Tpre });
      // In-period batch.
      const ab = await batch(c.id, owner, 'user', 'edit', T1);
      // disputed NEW answers (dispute read from live link_tags, no tag event needed).
      const disp = async (nd, paper, dateStr) => {
        const body = { url: paper, title: `disp ${nd.conceptId}`, comment: 'This disputes the earlier result.', publishedOn: dateStr, publisher: 'arXiv' };
        const lid = await ans(nd.edgeId, owner, body);
        await ev(ab, c.id, { kind: 'answer_added', conceptId: nd.conceptId, edgeId: nd.edgeId, linkId: lid, path: nd.fullPath, after: { ...body, tags: [] }, createdAt: T1 });
        await pool.query('INSERT INTO link_tags (link_id, value_id) VALUES ($1,$2)', [lid, dval]);
      };
      await disp(QA, 'https://ex/j/paperP1', '2026-12-25'); // P1 (newest)
      await disp(QB, 'https://ex/j/paperP1', '2026-12-24'); // P1
      await disp(QC, 'https://ex/j/paperP1', '2026-12-23'); // P1
      await disp(QD, 'https://ex/j/paperP2', '2026-12-22'); // P2 (the only different paper)
      // first answers
      const first = async (nd, dateStr) => { const body = { url: `https://ex/j/first${nd.conceptId}`, title: `first ${nd.conceptId}`, comment: 'The first answer.', publishedOn: dateStr, publisher: 'arXiv' }; const lid = await ans(nd.edgeId, owner, body); await ev(ab, c.id, { kind: 'answer_added', conceptId: nd.conceptId, edgeId: nd.edgeId, linkId: lid, path: nd.fullPath, after: { ...body, tags: [] }, createdAt: T1 }); };
      await first(QF1, '2026-12-20'); await first(QF2, '2026-12-19');
      // 3 new questions, distinct papers
      for (let i = 0; i < 3; i++) {
        const nq = await node(c.id, owner, a, `J NQ${i}`, G1.fullPath);
        const body = { url: `https://ex/j/np${i}`, title: `new paper ${i}`, comment: `A new finding ${i}.`, publishedOn: `2026-12-1${i}`, publisher: 'arXiv' };
        const lid = await ans(nq.edgeId, owner, body);
        await ev(ab, c.id, { kind: 'question_added', conceptId: nq.conceptId, edgeId: nq.edgeId, path: nq.fullPath, after: { text: `J NQ${i}`, tags: [], raisedBy: [] }, createdAt: T1 });
        await ev(ab, c.id, { kind: 'answer_added', conceptId: nq.conceptId, edgeId: nq.edgeId, linkId: lid, path: nq.fullPath, after: { ...body, tags: [] }, createdAt: T1 });
      }
      // new open question (no answer)
      const nqo = await node(c.id, owner, a, 'J NQ open', G1.fullPath);
      await ev(ab, c.id, { kind: 'question_added', conceptId: nqo.conceptId, edgeId: nqo.edgeId, path: nqo.fullPath, after: { text: 'J NQ open', tags: [], raisedBy: [] }, createdAt: T1 });
      // move QM from G1 → G2
      await ev(ab, c.id, { kind: 'question_moved', conceptId: QM.conceptId, edgeId: QM.edgeId, path: QM.fullPath, before: { path: [R.conceptId, G1.conceptId, QM.conceptId], affectedEdgeIds: [] }, after: { path: QM.fullPath }, createdAt: T1 });
      // reworded QR
      await ev(ab, c.id, { kind: 'question_reworded', conceptId: QR.conceptId, edgeId: QR.edgeId, path: QR.fullPath, before: { text: 'J QR old wording' }, after: { text: 'J QR new wording' }, createdAt: T1 });
      // edited answer QE (title old → new); update the live row too
      await pool.query('UPDATE concept_links SET title=$1 WHERE id=$2', ['J QE title new', qeLink]);
      await ev(ab, c.id, { kind: 'answer_edited', conceptId: QE.conceptId, edgeId: QE.edgeId, linkId: qeLink, path: QE.fullPath, before: { title: 'J QE title old' }, after: { title: 'J QE title new' }, createdAt: T1 });
      // brought back QBB
      await ev(ab, c.id, { kind: 'question_restored', conceptId: QBB.conceptId, edgeId: QBB.edgeId, path: QBB.fullPath, after: { text: 'J QBB', tags: [], raisedBy: [], answers: [] }, createdAt: T1 });

      dJ = await dig(c.id);
      check('J > 8 changes → topChangesAreAll false, exactly 8 picked', dJ.topChangesAreAll === false && dJ.topChanges.length === 8, JSON.stringify(dJ.topChanges.map((x) => x.label)));
      // The 8 chosen kinds (labels), per the fixed order.
      const labelCount = (arr) => arr.reduce((m, x) => (m[x.label] = (m[x.label] || 0) + 1, m), {});
      const lc8 = labelCount(dJ.topChanges);
      check('J the 8 are 2 disagreements, 3 new, 1 first answer, 1 move, 1 new open',
        (lc8['Disagrees with earlier work'] === 2) && (((lc8['New question'] || 0) + (lc8['New answer'] || 0)) === 3) && (lc8['First answer'] === 1) && (dJ.topChanges.filter((x) => x.type === 'moved').length === 1) && (lc8['New question, no answer yet'] === 1),
        JSON.stringify(lc8));
      check('J a rewording / answer edit / brought back is NOT among the 8 (ranked lower)',
        !dJ.topChanges.some((x) => x.label === 'Reworded' || x.label === 'Answer edited' || x.label === 'Brought back'), JSON.stringify(dJ.topChanges.map((x) => x.label)));
      // The 4 lowest-rank (what a 2-section email shows): disagreement, new, first answer, new.
      const four = dJ.topChanges.slice().sort((a2, b2) => a2.rank - b2.rank).slice(0, 4);
      const lc4 = labelCount(four);
      check('J the 4 lowest-rank are 1 disagreement, 2 new, 1 first answer',
        (lc4['Disagrees with earlier work'] === 1) && (((lc4['New question'] || 0) + (lc4['New answer'] || 0)) === 2) && (lc4['First answer'] === 1), JSON.stringify(lc4));
      // The two chosen disagreements are from different papers (3 share P1, 1 is P2).
      const dps = dJ.topChanges.filter((x) => x.type === 'disagrees').map((x) => x.paper && x.paper.url);
      check('J the two chosen disagreements are from different papers', new Set(dps).size === 2, JSON.stringify(dps));
      // Determinism.
      const dJ2 = await dig(c.id);
      check('J the same data gives the same topChanges twice', JSON.stringify(dJ) === JSON.stringify(dJ2));

      // Headings (point 3).
      const mkSection = (digest, spans = false) => ({ kind: 'community', title: 'J', slug: 'j', communityId: c.id, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: spans, digest });
      const args = (sections) => ({ sections, baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      const emJ1 = updateEmail.buildUpdateEmail(args([mkSection(dJ)]));
      check('J one section with more to come → heading "Highlights", not "Changes"', emJ1.html.includes('>Highlights<') && !emJ1.html.includes('>Changes<'));
    }

    // Heading "Changes" only when everything is really shown; a new goal forces "Highlights".
    {
      // Reuse an 8-candidate, no-new-goal community (like C) built fresh here.
      const c = await mkCommunity('J2 AllShown', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'J2 root', []);
      const G = await node(c.id, owner, a, 'J2 goal', R.fullPath);
      const bb = await batch(c.id, owner, 'baseline', 'baseline', T0);
      await ev(bb, c.id, { kind: 'question_added', conceptId: R.conceptId, edgeId: R.edgeId, path: [R.conceptId], after: { text: 'J2 root', tags: [], raisedBy: [] }, createdAt: T0 });
      await ev(bb, c.id, { kind: 'question_added', conceptId: G.conceptId, edgeId: G.edgeId, path: G.fullPath, after: { text: 'J2 goal', tags: [], raisedBy: [] }, createdAt: T0 });
      const gl = await ans(G.edgeId, owner, { url: 'https://ex/j2/base', title: 'b', comment: 'b.', publishedOn: '2020-01-01', publisher: 'arXiv' });
      await ev(bb, c.id, { kind: 'answer_added', conceptId: G.conceptId, edgeId: G.edgeId, linkId: gl, path: G.fullPath, after: { url: 'https://ex/j2/base', title: 'b', comment: 'b.', publishedOn: '2020-01-01', publisher: 'arXiv', tags: [] }, createdAt: T0 });
      const ab = await batch(c.id, owner, 'user', 'add', T1);
      for (let i = 0; i < 3; i++) { const q = await node(c.id, owner, a, `J2 q${i}`, G.fullPath); const body = { url: `https://ex/j2/p${i}`, title: `p${i}`, comment: `f${i}.`, publishedOn: `2026-12-1${i}`, publisher: 'arXiv' }; const lid = await ans(q.edgeId, owner, body); await ev(ab, c.id, { kind: 'question_added', conceptId: q.conceptId, edgeId: q.edgeId, path: q.fullPath, after: { text: `J2 q${i}`, tags: [], raisedBy: [] }, createdAt: T1 }); await ev(ab, c.id, { kind: 'answer_added', conceptId: q.conceptId, edgeId: q.edgeId, linkId: lid, path: q.fullPath, after: { ...body, tags: [] }, createdAt: T1 }); }
      cKinds8Digest = await dig(c.id);
      check('J2 everything shown, no new goal → topChangesAreAll true', cKinds8Digest.topChangesAreAll === true && cKinds8Digest.topChanges.length === 3);
      const mkSection = (digest, spans = false) => ({ kind: 'community', title: 'J2', slug: 'j2', communityId: c.id, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: spans, digest });
      const args = (sections) => ({ sections, baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      const em1 = updateEmail.buildUpdateEmail(args([mkSection(cKinds8Digest)]));
      check('J2 one section showing all → heading "Changes"', em1.html.includes('>Changes<') && !em1.html.includes('>Highlights<'));
      // Two sections (same digest twice): each cut to 4 of ... only 3 here, so all shown →
      // still "Changes". Use the J digest (8 entries) twice to force a cut.
      const emTwo = updateEmail.buildUpdateEmail(args([mkSection(cKinds8Digest), mkSection(cKinds8Digest)]));
      check('J2 two sections, each fully shown → still "Changes"', (emTwo.html.match(/>Changes</g) || []).length >= 1);
    }
    // A new goal forces "Highlights" even when little else changed (reuse section C's c2 case).
    {
      const c = await mkCommunity('J3 NewGoal', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'J3 root', []);
      await baselineAt(c.id, T0);
      const ng = await callC(conceptsController.createChildConcept, { body: { name: 'J3 new goal', parentId: R.conceptId, path: '' }, userId: owner }); await backdate(c.id, T1);
      const sub = await callC(conceptsController.createChildConcept, { body: { name: 'J3 sub', parentId: ng.concept.id, path: `${R.conceptId}` }, userId: owner }); await backdate(c.id, T1);
      await callC(votesController.addWebLink, { body: { edgeId: sub.edge.id, url: 'https://ex/j3', title: 'p', comment: 'f.', publishedOn: '2026-12-10', publisher: 'arXiv' }, userId: owner }); await backdate(c.id, T1);
      const d = await dig(c.id);
      check('J3 a period that added a new goal → topChangesAreAll false (new goal not listed)', d.topChangesAreAll === false);
    }
    // Two-section email cut to 4 from an all-shown digest → heading "Highlights".
    {
      const mkSection = (digest) => ({ kind: 'community', title: 'K', slug: 'k', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: false, digest });
      const args = (sections) => ({ sections, baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      const emTwoCut = updateEmail.buildUpdateEmail(args([mkSection(dJ), mkSection(dJ)]));
      check('cut: a two-section email (4 of 8 each) says "Highlights", never "Changes"', emTwoCut.html.includes('>Highlights<') && !emTwoCut.html.includes('>Changes<'));
    }

    // ========================= K) highlight links are /concept/ addresses =====
    {
      const kinds = [
        { type: 'disagrees', label: 'Disagrees with earlier work', conceptId: 11, path: [1], edgeId: 11, text: 'd', finding: null, paper: null, rank: 1 },
        { type: 'answered', label: 'First answer', conceptId: 12, path: [1], edgeId: 12, text: 'a', finding: null, paper: null, rank: 2 },
        { type: 'added', label: 'New question', conceptId: 13, path: [1], edgeId: 13, text: 'nq', finding: null, paper: null, rank: 3 },
        { type: 'added', label: 'New answer', conceptId: 14, path: [1], edgeId: 14, text: 'na', finding: null, paper: null, rank: 4 },
        { type: 'added', label: 'New question, no answer yet', conceptId: 15, path: [1], edgeId: 15, text: 'no', finding: null, paper: null, rank: 5 },
        { type: 'moved', label: '2 questions moved here', conceptId: 16, path: [1], edgeId: 16, text: 'mv', finding: null, paper: null, rank: 6 },
        { type: 'reworded', label: 'Reworded', conceptId: 17, path: [1], edgeId: 17, text: 'rw', finding: null, paper: null, rank: 7 },
        { type: 'added', label: 'Brought back', conceptId: 18, path: [1], edgeId: 18, text: 'bb', finding: null, paper: null, rank: 8 },
      ];
      const digest = { counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 3, newAnsweredQuestions: 3, newOpenQuestions: 0, newAnswersOnExisting: 1 }, highlights: {}, topChanges: kinds, topChangesAreAll: false, totals: { firstAnswers: 1, disagreements: 1, moved: 2, reworded: 1, removed: 0, broughtBack: 1 }, groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const args = (spans) => ({ sections: [{ kind: 'community', title: 'K', slug: 'k', communityId: 1, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-04', spansWeeks: spans, digest }], baseUrl: 'http://t.local', stopUrl: 'http://t.local/stop?token=t', profileUrl: 'http://t.local/profile/1' });
      for (const spans of [false, true]) {
        const em = updateEmail.buildUpdateEmail(args(spans));
        // Every kind's highlight links to /concept/<id>, for both a one-week and a longer email.
        const allConcept = kinds.every((k) => em.html.includes(`href="http://t.local/concept/${k.conceptId}?path=1"`));
        check(`K (${spans ? 'multi-week' : 'one-week'}) every highlight links to a /concept/ page`, allConcept, 'missing a /concept link');
        check(`K (${spans ? 'multi-week' : 'one-week'}) no week-page #q-/#goal- anchors in highlights`, !/#(q|goal)-\d+/.test(em.html));
      }
    }

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-section-80c.md'), `# Phase 80c test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
