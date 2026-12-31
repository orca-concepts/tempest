// Phase 85c scripted tests — "What changed": tidying up is not news. Local-only: it
// REFUSES to run when DATABASE_URL is set. It drives the real curated controllers and
// the real importer directly (no HTTP server, no real email), builds digests with
// changeDigest.buildDigest and emails with updateEmail.buildUpdateEmail, and cleans up
// every row it creates. Re-run: node phase85c-test.js
//
// Sections:
//   A) The real history (import Dec-20, backdate 10 days, import the sample) and its
//      table, plus real examples printed to the report.
//   B) Made-up cause/fold cases (import tidy_up / new_work / no-cause, by-hand move and
//      group, two new levels, deleted-and-brought-back intermediate, import-then-hand).
//   C) Sum invariants and the unchanged new-question count.
//   D) A period with nothing but tidying.
//   E) Tag groups (new / renamed / deleted / new value in an old group / answer group /
//      just-filled community / a copy).
//   F) The email (one cause, two, all unknown, one question, with/without tidying,
//      HTML + text, a new-tag-group-only period sends nothing).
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
const tagsController = require('./src/controllers/tagsController');
const communityCopy = require('./src/utils/communityCopy');
const { buildUpdateEmail, digestWorthSending } = require('./src/utils/updateEmail');

const DEC20 = 'C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-dec20.json';
const SAMPLE = 'C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-sample.json';

const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}
function note(s) { results.push(s); }

const created = { communities: [], users: [] };
let ctr = 0; let ATTR = null;
async function attr() { if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; return ATTR; }
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 1e6)}`;
async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query('INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id, slug', [`${name} ${u}`, 'p85c-' + u, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0];
}
async function mkUser(u0) {
  const u = u0 + uniq();
  const r = await pool.query("INSERT INTO users (username,email,password_hash,orcid_id,email_verified_at) VALUES ($1,$2,'x',$3,now()) RETURNING id", [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]);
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
async function backdateLatest(cid, ts) {
  const b = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source IN ('user','import') ORDER BY id DESC LIMIT 1", [cid])).rows[0];
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id=$2', [ts, b.id]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE id=$2', [ts, b.id]);
}
async function backdateAll(cid, ts) {
  await pool.query('UPDATE change_events SET created_at=$1 WHERE community_id=$2', [ts, cid]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE community_id=$2', [ts, cid]);
}
const maxBatchId = async (cid) => parseInt((await pool.query('SELECT COALESCE(MAX(id),0) m FROM change_batches WHERE community_id=$1', [cid])).rows[0].m, 10);
async function backdateAfter(cid, afterId, ts) {
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND id>$3)', [ts, cid, afterId]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND id>$3', [ts, cid, afterId]);
}
const mkFile = (sourceKey, questions, answers = [], extra = {}) => Object.assign({ format: 'orca-import/1', source: { key: sourceKey }, questions, answers }, extra);

const clearAndDig = async (cid, from, to, opts = {}) => { changeDigest._clearCache(); return changeDigest.buildDigest(pool, { communityId: cid, from, to, ...opts }); };

async function cleanup() {
  for (const id of created.communities) { try { await pool.query('DELETE FROM concepts WHERE community_id=$1', [id]); await pool.query('DELETE FROM communities WHERE id=$1', [id]); } catch (_) {} }
  for (const id of created.users) { try { await pool.query('DELETE FROM users WHERE id=$1', [id]); } catch (_) {} }
}

(async () => {
  try {
    const a = await attr();
    const owner = await mkUser('p85cowner');

    // ============================ A) REAL HISTORY ============================
    if (!process.env.SKIP_A) {
      const dec20 = JSON.parse(fs.readFileSync(DEC20, 'utf8'));
      const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
      const c = await mkCommunity('P85c Real', 'curated'); await addOwner(c.id, owner);

      const t0 = Date.now();
      const r1 = await importFile(c.id, owner, dec20, {});
      const dec20Ms = Date.now() - t0;
      check('A: Dec-20 file imports (3012 questions)', r1.status === 200 && r1.body.counts.newQuestions === 3012, JSON.stringify(r1.body && r1.body.counts));

      // Backdate everything from the Dec-20 import to a fixed day well before the period.
      await backdateAll(c.id, '2027-01-01T00:00:00.000Z');

      const t1 = Date.now();
      const r2 = await importFile(c.id, owner, sample, {});
      const sampleMs = Date.now() - t1;
      check('A: sample re-import succeeds, 0 conflicts', r2.status === 200 && r2.body.counts.conflicts === 0, JSON.stringify(r2.body && r2.body.counts));
      // Pin the sample batch inside the period.
      await backdateLatest(c.id, '2027-01-11T00:00:00.000Z');

      const from = new Date('2027-01-10T00:00:00.000Z');
      const to = new Date('2027-01-12T00:00:00.000Z');
      const d = await clearAndDig(c.id, from, to);

      const tg = (d.edits.newTagGroups || [])[0] || null;
      note('\n### A. Real-history table\n');
      note('| | Expected (after) | Actual |');
      note('|---|---|---|');
      note(`| New questions | 210 | ${d.counts.newQuestions} |`);
      note(`| Grouped | 1 | ${d.totals.grouped} (groupedBy ${JSON.stringify(d.totals.groupedBy)}, intermediates ${d.totals.intermediates}) |`);
      note(`| Moved | 1 | ${d.totals.moved} (movedBy ${JSON.stringify(d.totals.movedBy)}) |`);
      note(`| Tidied up | 443 grouped / 88 new / 69 moved | ${d.tidied.grouped} grouped / ${d.tidied.intermediates} new / ${d.tidied.moved} moved |`);
      note(`| Rows in All changes | 115 | ${d.lists.byParent.length} |`);
      note(`| Tag or raised-by changes | 0 | ${d.edits.tagsOrRaisedByChanged} |`);
      note(`| New tag group | What was measured, on 1760 questions | ${tg ? `${tg.name}, on ${tg.count} ${tg.appliesTo === 'answer' ? 'answers' : 'questions'}` : '(none)'} |`);
      note(`| First answers / disagreements / new angles | 2 / 3 / 30 | ${d.totals.firstAnswers} / ${d.totals.disagreements} / ${d.totals.newAngles} |`);

      check('A: new questions = 210', d.counts.newQuestions === 210, String(d.counts.newQuestions));
      check('A: grouped (shown) = 1', d.totals.grouped === 1, String(d.totals.grouped));
      check('A: grouped from new papers', d.totals.groupedBy.new_work === 1 && d.totals.groupedBy.by_hand === 0, JSON.stringify(d.totals.groupedBy));
      check('A: moved (shown) = 1', d.totals.moved === 1, String(d.totals.moved));
      check('A: moved from new papers', d.totals.movedBy.new_work === 1 && d.totals.movedBy.by_hand === 0, JSON.stringify(d.totals.movedBy));
      check('A: tidied grouped = 443 under 88', d.tidied.grouped === 443 && d.tidied.intermediates === 88, `${d.tidied.grouped}/${d.tidied.intermediates}`);
      check('A: tidied moved = 69', d.tidied.moved === 69, String(d.tidied.moved));
      check('A: shown+tidied grouped = 444', d.totals.grouped + d.tidied.grouped === 444, String(d.totals.grouped + d.tidied.grouped));
      check('A: shown+tidied moved = 70', d.totals.moved + d.tidied.moved === 70, String(d.totals.moved + d.tidied.moved));
      check('A: All changes rows = 115', d.lists.byParent.length === 115, String(d.lists.byParent.length));
      check('A: tag/raised-by changes = 0', d.edits.tagsOrRaisedByChanged === 0, String(d.edits.tagsOrRaisedByChanged));
      check('A: new tag group = What was measured on 1760 questions', !!tg && tg.name === 'What was measured' && tg.count === 1760 && tg.appliesTo === 'question', JSON.stringify(tg));
      check('A: first answers / disagreements / new angles = 2 / 3 / 30', d.totals.firstAnswers === 2 && d.totals.disagreements === 3 && d.totals.newAngles === 30, `${d.totals.firstAnswers}/${d.totals.disagreements}/${d.totals.newAngles}`);

      // Examples for the report: the shown (new-paper) moves and grouped intermediates.
      note('\n### A. The questions from new papers (shown)\n');
      for (const m of d.lists.moved) note(`- MOVED (${m.cause}): "${m.questionText}" — from ${m.fromGoalRemoved ? 'a removed question' : (m.fromGoal || 'the top level')} → to ${m.toGoal || 'the top level'}${m.reason ? ` — reason: ${m.reason}` : ''}`);
      for (const g of d.lists.grouped) for (const im of g.intermediates) note(`- GROUPED (${im.cause}): under new "${im.text}" (parent "${g.parent ? g.parent.text : 'the top level'}")${im.reason ? ` — reason: ${im.reason}` : ''}`);

      note('\n### A. 10 random tidy-up changes\n');
      const tidyMoves = d.tidied.lists.moved.slice();
      const tidyInter = [];
      for (const g of d.tidied.lists.grouped) for (const im of g.intermediates) tidyInter.push({ g, im });
      const pool10 = [];
      for (let i = 0; i < 5 && i < tidyMoves.length; i++) { const m = tidyMoves[Math.floor((i * 7919) % tidyMoves.length)]; pool10.push(`- MOVED (${m.cause}): "${m.questionText}" — from ${m.fromGoalRemoved ? 'a removed question' : (m.fromGoal || 'the top level')} → to ${m.toGoal || 'the top level'}${m.reason ? ` — reason: ${m.reason}` : ''}`); }
      for (let i = 0; i < 5 && i < tidyInter.length; i++) { const { g, im } = tidyInter[Math.floor((i * 7919) % tidyInter.length)]; pool10.push(`- GROUPED (${im.cause}): under new "${im.text}" (parent "${g.parent ? g.parent.text : 'the top level'}")${im.reason ? ` — reason: ${im.reason}` : ''}`); }
      for (const l of pool10) note(l);

      note(`\n**Timing:** Dec-20 import ${dec20Ms} ms, sample re-import ${sampleMs} ms.`);

      // The email counts part for that week, before (fold off) vs after (fold on).
      // "Before" = the same digest with tidied folded back into moved/grouped.
      const baseUrl = 'https://orcaconcepts.org';
      const section = { kind: 'community', communityId: c.id, title: c.slug, slug: c.slug, frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-01-10', spansWeeks: false, digest: d };
      const emailAfter = buildUpdateEmail({ sections: [section], baseUrl, stopUrl: baseUrl + '/stop', profileUrl: baseUrl + '/profile', postalAddress: 'PO Box 1' });
      // write a copy of the HTML for the browser screenshot step
      try { fs.mkdirSync('email-preview/85c', { recursive: true }); fs.writeFileSync('email-preview/85c/real-week.html', emailAfter.html); } catch (_) {}
      note('\n### A. Email counts (plain text), AFTER this phase\n```\n' + emailAfter.text.split('\n').filter((l) => /question|answer|paper|grouped|moved|tidied|disagree/i.test(l)).join('\n') + '\n```');
    }

    // ============================ B) MADE-UP CASES ============================
    const from = new Date(Date.UTC(2027, 1, 1)); // a Monday
    const to = new Date(from.getTime() + 7 * 86400000);
    const W0 = new Date(from.getTime() - 20 * 86400000);
    const T1 = new Date(from.getTime() + 2 * 86400000);

    // Build a community from an initial import, backdate it before the period, then a
    // re-import (or hand edits) inside the period. Returns the digest.
    async function importBuilt(name, q0, q1, opts = {}) {
      const c = await mkCommunity(name, 'curated'); await addOwner(c.id, owner);
      const src = 'p85c:' + c.slug;
      await importFile(c.id, owner, mkFile(src, q0, opts.answers0 || []), {});
      await backdateAll(c.id, W0.toISOString());
      return { c, src };
    }

    // B1: a move whose cause is tidy_up is folded away.
    {
      const { c, src } = await importBuilt('B1', [
        { id: 'r', text: 'B1 root', parent: null }, { id: 't', text: 'B1 target', parent: null }, { id: 'q', text: 'B1 q', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B1 root', parent: null }, { id: 't', text: 'B1 target', parent: null }, { id: 'q', text: 'B1 q', parent: 't', cause: 'tidy_up' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B1 tidy_up move folded: totals.moved=0, tidied.moved=1', d.totals.moved === 0 && d.tidied.moved === 1 && d.lists.moved.length === 0, JSON.stringify({ m: d.totals.moved, t: d.tidied.moved }));
      check('B1 not in byParent, not in edits.moved', d.edits.moved.length === 0 && d.lists.byParent.every((r) => r.moved === 0), JSON.stringify(d.lists.byParent.map((r) => r.moved)));
      check('B1 topChanges has no moved entry', (d.topChanges || []).every((e) => e.type !== 'moved'));
    }

    // B2: a move whose cause is new_work is shown.
    {
      const { c, src } = await importBuilt('B2', [
        { id: 'r', text: 'B2 root', parent: null }, { id: 't', text: 'B2 target', parent: null }, { id: 'q', text: 'B2 q', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B2 root', parent: null }, { id: 't', text: 'B2 target', parent: null }, { id: 'q', text: 'B2 q', parent: 't', cause: 'new_work' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B2 new_work move shown: moved=1, movedBy.new_work=1', d.totals.moved === 1 && d.totals.movedBy.new_work === 1 && d.tidied.moved === 0, JSON.stringify(d.totals.movedBy));
      check('B2 lists.moved[0].cause = new_work', d.lists.moved[0] && d.lists.moved[0].cause === 'new_work', JSON.stringify(d.lists.moved[0] && d.lists.moved[0].cause));
    }

    // B3: a move by an import with no cause is shown as unknown.
    {
      const { c, src } = await importBuilt('B3', [
        { id: 'r', text: 'B3 root', parent: null }, { id: 't', text: 'B3 target', parent: null }, { id: 'q', text: 'B3 q', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B3 root', parent: null }, { id: 't', text: 'B3 target', parent: null }, { id: 'q', text: 'B3 q', parent: 't' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B3 no-cause move: moved=1, movedBy.unknown=1', d.totals.moved === 1 && d.totals.movedBy.unknown === 1, JSON.stringify(d.totals.movedBy));
      check('B3 lists.moved[0].cause = unknown', d.lists.moved[0] && d.lists.moved[0].cause === 'unknown', JSON.stringify(d.lists.moved[0] && d.lists.moved[0].cause));
    }

    // B4: a move by hand is shown as by_hand.
    {
      const { c, src } = await importBuilt('B4', [
        { id: 'r', text: 'B4 root', parent: null }, { id: 't', text: 'B4 target', parent: null }, { id: 'q', text: 'B4 q', parent: null },
      ]);
      // q and t are both roots; move q into t (sibling) by hand.
      const qEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B4 q'", [c.id])).rows[0].id;
      const tEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B4 target'", [c.id])).rows[0].id;
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [qEdge], targetEdgeId: tEdge }, userId: owner });
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B4 by-hand move: moved=1, movedBy.by_hand=1', d.totals.moved === 1 && d.totals.movedBy.by_hand === 1, JSON.stringify(d.totals.movedBy));
      check('B4 lists.moved[0].cause = by_hand', d.lists.moved[0] && d.lists.moved[0].cause === 'by_hand', JSON.stringify(d.lists.moved[0] && d.lists.moved[0].cause));
    }

    // B5: a grouping by an import with cause tidy_up on the new intermediate is folded.
    {
      const { c, src } = await importBuilt('B5', [
        { id: 'r', text: 'B5 root', parent: null }, { id: 'q1', text: 'B5 q1', parent: 'r' }, { id: 'q2', text: 'B5 q2', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B5 root', parent: null }, { id: 'g', text: 'B5 mid', parent: 'r', cause: 'tidy_up' }, { id: 'q1', text: 'B5 q1', parent: 'g' }, { id: 'q2', text: 'B5 q2', parent: 'g' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B5 tidy_up grouping folded: grouped=0, tidied.grouped=2 under 1', d.totals.grouped === 0 && d.tidied.grouped === 2 && d.tidied.intermediates === 1, JSON.stringify({ g: d.totals.grouped, t: d.tidied.grouped, ti: d.tidied.intermediates }));
      check('B5 the answerless intermediate is not a new question', d.counts.newQuestions === 0, String(d.counts.newQuestions));
    }

    // B6: a grouping by hand is shown; by an import with new_work also shown.
    {
      const { c, src } = await importBuilt('B6', [
        { id: 'r', text: 'B6 root', parent: null }, { id: 'q1', text: 'B6 q1', parent: 'r' }, { id: 'q2', text: 'B6 q2', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B6 root', parent: null }, { id: 'g', text: 'B6 mid', parent: 'r', cause: 'new_work' }, { id: 'q1', text: 'B6 q1', parent: 'g' }, { id: 'q2', text: 'B6 q2', parent: 'g' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B6 new_work grouping shown: grouped=2, groupedBy.new_work=2', d.totals.grouped === 2 && d.totals.groupedBy.new_work === 2, JSON.stringify(d.totals.groupedBy));
      check('B6 lists.grouped intermediate cause = new_work', d.lists.grouped[0] && d.lists.grouped[0].intermediates[0].cause === 'new_work', JSON.stringify(d.lists.grouped[0] && d.lists.grouped[0].intermediates[0].cause));
    }

    // B6b: a grouping by hand → by_hand.
    {
      const { c } = await importBuilt('B6b', [
        { id: 'r', text: 'B6b root', parent: null }, { id: 'q1', text: 'B6b q1', parent: 'r' }, { id: 'q2', text: 'B6b q2', parent: 'r' },
      ]);
      const q1Edge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B6b q1'", [c.id])).rows[0].id;
      const q2Edge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B6b q2'", [c.id])).rows[0].id;
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [q1Edge, q2Edge], name: 'B6b mid' }, userId: owner });
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B6b by-hand grouping: grouped=2, groupedBy.by_hand=2', d.totals.grouped === 2 && d.totals.groupedBy.by_hand === 2, JSON.stringify(d.totals.groupedBy));
    }

    // B7: a question under two new levels (two intermediates), import tidy_up.
    {
      const { c, src } = await importBuilt('B7', [
        { id: 'r', text: 'B7 root', parent: null }, { id: 'q', text: 'B7 q', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B7 root', parent: null }, { id: 'g1', text: 'B7 g1', parent: 'r', cause: 'tidy_up' }, { id: 'g2', text: 'B7 g2', parent: 'g1', cause: 'tidy_up' }, { id: 'q', text: 'B7 q', parent: 'g2', cause: 'tidy_up' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B7 two new levels folded: tidied.grouped=1 under 2 intermediates', d.tidied.grouped === 1 && d.tidied.intermediates === 2 && d.totals.grouped === 0, JSON.stringify({ tg: d.tidied.grouped, ti: d.tidied.intermediates }));
      check('B7 neither intermediate is a new question', d.counts.newQuestions === 0, String(d.counts.newQuestions));
    }

    // B8: an import move then a by-hand move in the same period → last wins (by_hand).
    {
      // t2 is a child of t1, so after q moves under t1 it is a sibling of t2.
      const { c, src } = await importBuilt('B8', [
        { id: 'r', text: 'B8 root', parent: null }, { id: 't1', text: 'B8 t1', parent: null }, { id: 't2', text: 'B8 t2', parent: 't1' }, { id: 'q', text: 'B8 q', parent: 'r' },
      ]);
      // import move q under t1 (tidy_up) → q and t2 are now siblings under t1
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'B8 root', parent: null }, { id: 't1', text: 'B8 t1', parent: null }, { id: 't2', text: 'B8 t2', parent: 't1' }, { id: 'q', text: 'B8 q', parent: 't1', cause: 'tidy_up' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      // by-hand move q under t2 (its sibling)
      const qEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B8 q'", [c.id])).rows[0].id;
      const t2Edge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B8 t2'", [c.id])).rows[0].id;
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [qEdge], targetEdgeId: t2Edge }, userId: owner });
      await backdateLatest(c.id, new Date(T1.getTime() + 3600000).toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('B8 import-then-hand move → by_hand (last wins), shown', d.totals.moved === 1 && d.totals.movedBy.by_hand === 1 && d.tidied.moved === 0, JSON.stringify(d.totals.movedBy));
    }

    // B9: a by-hand move then an import (no-op) move event → last import wins (new_work).
    {
      const { c, src } = await importBuilt('B9', [
        { id: 'r', text: 'B9 root', parent: null }, { id: 't', text: 'B9 t', parent: null }, { id: 'q', text: 'B9 q', parent: null },
      ]);
      const qEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B9 q'", [c.id])).rows[0].id;
      const tEdge = (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='B9 t'", [c.id])).rows[0].id;
      await callC(conceptsController.moveIntoSibling, { body: { selectedEdgeIds: [qEdge], targetEdgeId: tEdge }, userId: owner });
      await backdateLatest(c.id, T1.toISOString());
      // Inject a later import question_moved event (a no-op path-wise) with cause new_work,
      // simulating a subsequent import that re-states the same placement.
      const ed = (await pool.query('SELECT graph_path, child_id FROM edges WHERE id=$1', [qEdge])).rows[0];
      const fullPath = [...(ed.graph_path || []), ed.child_id];
      const bres = await pool.query("INSERT INTO change_batches (community_id,user_id,source,action,created_at) VALUES ($1,$2,'import','import',$3) RETURNING id", [c.id, owner, new Date(T1.getTime() + 3600000).toISOString()]);
      await pool.query(
        `INSERT INTO change_events (batch_id, community_id, kind, concept_id, edge_id, path, before, after, cause, created_at)
         VALUES ($1,$2,'question_moved',$3,$4,$5::int[],$6::jsonb,$7::jsonb,'new_work',$8)`,
        [bres.rows[0].id, c.id, ed.child_id, qEdge, '{' + fullPath.join(',') + '}', JSON.stringify({ path: fullPath }), JSON.stringify({ path: fullPath }), new Date(T1.getTime() + 3600000).toISOString()]
      );
      const d = await clearAndDig(c.id, from, to);
      check('B9 hand-then-import move → new_work (last wins), shown', d.totals.moved === 1 && d.totals.movedBy.new_work === 1, JSON.stringify(d.totals.movedBy));
    }

    // B10: an intermediate that is deleted and brought back (by hand — imports never
    // re-add an owner-deleted question). Group q1,q2 under a new 'mid', ungroup it, then
    // group them under 'mid' again (which restores the soft-deleted edge). The grouping
    // is then classified from the restore event → by_hand, and the digest does not crash.
    {
      const { c } = await importBuilt('B10', [
        { id: 'r', text: 'B10 root', parent: null }, { id: 'q1', text: 'B10 q1', parent: 'r' }, { id: 'q2', text: 'B10 q2', parent: 'r' },
      ]);
      const edgeOf = async (name) => (await pool.query("SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name=$2 AND e.deleted_at IS NULL", [c.id, name])).rows[0].id;
      const q1e = await edgeOf('B10 q1'), q2e = await edgeOf('B10 q2');
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [q1e, q2e], name: 'B10 mid' }, userId: owner });
      const midEdge = await edgeOf('B10 mid');
      await callC(conceptsController.ungroupEdge, { params: { edgeId: String(midEdge) }, body: {}, userId: owner });
      // After ungroup q1,q2 are back under r; re-group them under 'B10 mid' (restores it).
      const q1e2 = await edgeOf('B10 q1'), q2e2 = await edgeOf('B10 q2');
      await callC(conceptsController.groupUnderNewParent, { body: { selectedEdgeIds: [q1e2, q2e2], name: 'B10 mid' }, userId: owner });
      await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='user')", [T1.toISOString(), c.id]);
      await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='user'", [T1.toISOString(), c.id]);
      const d = await clearAndDig(c.id, from, to);
      // The intermediate's last added/restored event drives the cause (by hand here).
      check('B10 deleted+restored intermediate: grouping shown by hand', d.totals.grouped === 2 && d.totals.groupedBy.by_hand === 2 && d.tidied.grouped === 0, JSON.stringify({ g: d.totals.grouped, by: d.totals.groupedBy, t: d.tidied.grouped }));
      check('B10 no crash, new questions count = 0 (the intermediate is not a new question)', d.counts.newQuestions === 0, String(d.counts.newQuestions));
    }

    // ============================ C) INVARIANTS ============================
    // Across B1, B5, B7 (folded) and B2, B6 (shown): movedBy sums to moved; groupedBy to
    // grouped; shown+tidied = pre-phase totals; new-question count unaffected by fold.
    {
      const { c, src } = await importBuilt('C mix', [
        { id: 'r', text: 'C root', parent: null }, { id: 't', text: 'C target', parent: null },
        { id: 'q1', text: 'C q1', parent: 'r' }, { id: 'q2', text: 'C q2', parent: 'r' }, { id: 'q3', text: 'C q3', parent: 'r' },
        { id: 'a1', text: 'C a1', parent: 'r' }, { id: 'a2', text: 'C a2', parent: 'r' },
      ]);
      // Re-import: move q1 (tidy), move q2 (new_work), group a1,a2 under 'gnew' (tidy),
      // and add a genuinely new question 'n1' with an answer (new question stays new).
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'C root', parent: null }, { id: 't', text: 'C target', parent: null },
        { id: 'q1', text: 'C q1', parent: 't', cause: 'tidy_up' }, { id: 'q2', text: 'C q2', parent: 't', cause: 'new_work' }, { id: 'q3', text: 'C q3', parent: 'r' },
        { id: 'gnew', text: 'C gnew', parent: 'r', cause: 'tidy_up' }, { id: 'a1', text: 'C a1', parent: 'gnew' }, { id: 'a2', text: 'C a2', parent: 'gnew' },
        { id: 'n1', text: 'C n1', parent: 'r', cause: 'new_work' },
      ], [{ id: 'ans-n1', question: 'n1', url: 'https://arxiv.org/abs/2501.00001', title: 'N1 paper', published_on: '2027-01-20' }]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      const sum = (o) => o.new_work + o.by_hand + o.unknown;
      check('C movedBy sums to moved', sum(d.totals.movedBy) === d.totals.moved, JSON.stringify(d.totals.movedBy) + ' vs ' + d.totals.moved);
      check('C groupedBy sums to grouped', sum(d.totals.groupedBy) === d.totals.grouped, JSON.stringify(d.totals.groupedBy) + ' vs ' + d.totals.grouped);
      check('C shown+tidied moved = 2 (pre-phase)', d.totals.moved + d.tidied.moved === 2, `${d.totals.moved}+${d.tidied.moved}`);
      check('C shown+tidied grouped = 2 (pre-phase)', d.totals.grouped + d.tidied.grouped === 2, `${d.totals.grouped}+${d.tidied.grouped}`);
      check('C new question count = 1 (the real new one, not the folded intermediate)', d.counts.newQuestions === 1, String(d.counts.newQuestions));
      check('C shown moved = 1 (new_work), tidied moved = 1', d.totals.moved === 1 && d.totals.movedBy.new_work === 1 && d.tidied.moved === 1, JSON.stringify({ m: d.totals.movedBy, t: d.tidied.moved }));
    }

    // Also verify: with the fold, a per-question (scoped) digest sums the same way.
    {
      const { c, src } = await importBuilt('C scope', [
        { id: 'r', text: 'C2 root', parent: null }, { id: 't', text: 'C2 t', parent: null }, { id: 'q', text: 'C2 q', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'C2 root', parent: null }, { id: 't', text: 'C2 t', parent: null }, { id: 'q', text: 'C2 q', parent: 't', cause: 'new_work' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      const sum = (o) => o.new_work + o.by_hand + o.unknown;
      check('C2 (followed question) movedBy sums to moved', sum(d.totals.movedBy) === d.totals.moved);
    }

    // ============================ D) TIDYING-ONLY ============================
    {
      const { c, src } = await importBuilt('D only tidy', [
        { id: 'r', text: 'D root', parent: null }, { id: 't', text: 'D target', parent: null }, { id: 'q', text: 'D q', parent: 'r' },
      ]);
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'D root', parent: null }, { id: 't', text: 'D target', parent: null }, { id: 'q', text: 'D q', parent: 't', cause: 'tidy_up' },
      ]), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('D tidying-only: no new questions, no shown moves/groups', d.counts.newQuestions === 0 && d.totals.moved === 0 && d.totals.grouped === 0, JSON.stringify(d.totals));
      check('D tidied has the move', d.tidied.moved === 1, String(d.tidied.moved));
      check('D does not send an email', digestWorthSending(d) === false, 'digestWorthSending');
    }

    // ============================ E) TAG GROUPS ============================
    // Build a community with pre-existing questions (baseline before the period), then
    // create/rename/delete groups and tag things inside the period.
    async function tagCommunity(name) {
      const c = await mkCommunity(name, 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, name + ' root', []);
      const Q1 = await node(c.id, owner, a, name + ' q1', R.fullPath);
      const Q2 = await node(c.id, owner, a, name + ' q2', R.fullPath);
      const L = (await pool.query('INSERT INTO concept_links (edge_id,url,title,published_on,added_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [Q1.edgeId, 'https://arxiv.org/abs/2501.11111', 'E ans', '2027-01-15', owner])).rows[0].id;
      await baselineAt(c.id, W0.toISOString());
      const marker = await maxBatchId(c.id); // everything after this is a period change
      return { c, R, Q1, Q2, L, marker };
    }
    async function mkGroup(cid, body) { return callC(tagsController.createGroup, { body: { communityId: cid, showOnCards: true, ...body }, userId: owner }); }
    async function setEdgeTag(edgeId, groupId, valueIds) { return callC(tagsController.setEdgeTags, { params: { edgeId: String(edgeId) }, body: { groupId, valueIds }, userId: owner }); }
    async function valueId(groupId, label) { const r = (await pool.query('SELECT id FROM tag_values WHERE group_id=$1 AND label=$2', [groupId, label])).rows[0]; if (!r) throw new Error(`value "${label}" not found in group ${groupId}`); return r.id; }

    // E1: a new group, tagged on a pre-existing question → listed; not a tag change.
    {
      const { c, Q1, marker } = await tagCommunity('E1');
      const g = await mkGroup(c.id, { name: 'E1 Measured', appliesTo: 'question', multi: false, values: ['Causal', 'Recon'] });
      await setEdgeTag(Q1.edgeId, g.id, [await valueId(g.id, 'Causal')]);
      await backdateAfter(c.id, marker, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      const tg = (d.edits.newTagGroups || [])[0];
      check('E1 new group listed: E1 Measured on 1 question', tg && tg.name === 'E1 Measured' && tg.count === 1 && tg.appliesTo === 'question', JSON.stringify(tg));
      check('E1 the tag add is not counted as a tag change', d.edits.tagsOrRaisedByChanged === 0, String(d.edits.tagsOrRaisedByChanged));
    }

    // E2: a new group renamed in the same period → last name shown.
    {
      const { c, Q1, marker } = await tagCommunity('E2');
      const g = await mkGroup(c.id, { name: 'E2 Old', appliesTo: 'question', multi: false, values: ['V1'] });
      await setEdgeTag(Q1.edgeId, g.id, [await valueId(g.id, 'V1')]);
      await callC(tagsController.editGroup, { params: { id: String(g.id) }, body: { name: 'E2 New' }, userId: owner });
      await backdateAfter(c.id, marker, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      const tg = (d.edits.newTagGroups || [])[0];
      check('E2 renamed-in-period group shows the last name (E2 New)', tg && tg.name === 'E2 New' && tg.count === 1, JSON.stringify(tg));
    }

    // E3: a new group deleted in the same period → not listed.
    {
      const { c, Q1, marker } = await tagCommunity('E3');
      const g = await mkGroup(c.id, { name: 'E3 Temp', appliesTo: 'question', multi: false, values: ['V1'] });
      await setEdgeTag(Q1.edgeId, g.id, [await valueId(g.id, 'V1')]);
      await callC(tagsController.deleteGroup, { params: { id: String(g.id) }, body: { dryRun: false }, userId: owner });
      await backdateAfter(c.id, marker, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('E3 group deleted in the period is not listed', (d.edits.newTagGroups || []).length === 0, JSON.stringify(d.edits.newTagGroups));
    }

    // E4: a new VALUE in an OLDER group is a real tag change (not a new group).
    {
      const c = await mkCommunity('E4', 'curated'); await addOwner(c.id, owner);
      const R = await node(c.id, owner, a, 'E4 root', []);
      const Q1 = await node(c.id, owner, a, 'E4 q1', R.fullPath);
      // Create the group BEFORE the period (its creation batch + baseline → W0).
      const g = await mkGroup(c.id, { name: 'E4 Group', appliesTo: 'question', multi: true, values: ['A'] });
      await baselineAt(c.id, W0.toISOString());
      await backdateAll(c.id, W0.toISOString());
      const marker = await maxBatchId(c.id);
      // In the period: add a value and tag Q1 with it.
      await callC(tagsController.editGroup, { params: { id: String(g.id) }, body: { values: { addValues: ['B'] } }, userId: owner });
      await setEdgeTag(Q1.edgeId, g.id, [await valueId(g.id, 'B')]);
      await backdateAfter(c.id, marker, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('E4 new value in an older group is NOT a new tag group', (d.edits.newTagGroups || []).length === 0, JSON.stringify(d.edits.newTagGroups));
      check('E4 the tag add IS a real tag change', d.edits.tagsOrRaisedByChanged === 1, String(d.edits.tagsOrRaisedByChanged));
    }

    // E5: an answer group → "on N answers".
    {
      const { c, L, marker } = await tagCommunity('E5');
      const g = await mkGroup(c.id, { name: 'E5 AnsGroup', appliesTo: 'answer', multi: false, values: ['X'] });
      await callC(tagsController.setLinkTags, { params: { linkId: String(L) }, body: { groupId: g.id, valueIds: [await valueId(g.id, 'X')] }, userId: owner });
      await backdateAfter(c.id, marker, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      const tg = (d.edits.newTagGroups || [])[0];
      check('E5 answer group listed as on 1 answer', tg && tg.name === 'E5 AnsGroup' && tg.appliesTo === 'answer' && tg.count === 1, JSON.stringify(tg));
    }

    // E6: a community filled for the first time (all questions new) → nothing listed.
    {
      const c = await mkCommunity('E6', 'curated'); await addOwner(c.id, owner);
      const src = 'p85c:' + c.slug;
      // In the period, import the whole community AND a tag group with tags on every Q.
      await importFile(c.id, owner, mkFile(src, [
        { id: 'r', text: 'E6 root', parent: null, tags: { grp: ['A'] } }, { id: 'q', text: 'E6 q', parent: 'r', tags: { grp: ['A'] } },
      ], [], { tag_groups: [{ key: 'grp', name: 'E6 Grp', applies_to: 'question', values: [{ key: 'A', label: 'A' }] }] }), {});
      await backdateLatest(c.id, T1.toISOString());
      const d = await clearAndDig(c.id, from, to);
      check('E6 just-filled community lists no new tag group', (d.edits.newTagGroups || []).length === 0, JSON.stringify(d.edits.newTagGroups));
    }

    // E7: a copy's own tag groups (from its copy baseline) are not "new in the period".
    {
      const { c, Q1 } = await tagCommunity('E7 src');
      const g = await mkGroup(c.id, { name: 'E7 Grp', appliesTo: 'question', multi: false, values: ['A'] });
      await setEdgeTag(Q1.edgeId, g.id, [await valueId(g.id, 'A')]);
      // Copy the community (creates a copy baseline).
      let copyId;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await communityCopy.performCopy(client, { srcId: c.id, srcMode: 'curated', name: 'E7 copy ' + uniq(), description: '', userId: owner, dryRun: false });
        copyId = res.community.id;
        await client.query('COMMIT');
      } finally { client.release(); }
      created.communities.push(copyId);
      await backdateAll(copyId, W0.toISOString()); // the copy baseline is before the period
      const d = await clearAndDig(copyId, from, to);
      check('E7 a copy does not list its baseline tag groups', (d.edits.newTagGroups || []).length === 0, JSON.stringify(d.edits.newTagGroups));
    }

    // ============================ F) EMAIL ============================
    const baseUrl = 'https://orcaconcepts.org';
    const mkSection = (digest, over = {}) => Object.assign({ kind: 'community', communityId: 1, title: 'Test community', slug: 'test', frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2027-02-01', spansWeeks: false, digest }, over);
    const emailOf = (sections) => buildUpdateEmail({ sections, baseUrl, stopUrl: baseUrl + '/stop', profileUrl: baseUrl + '/profile', postalAddress: 'PO Box 1' });

    // A synthetic digest helper for the email tests (only the fields the email reads).
    function synthDigest({ newQuestions = 0, movedBy = { new_work: 0, by_hand: 0, unknown: 0 }, groupedBy = { new_work: 0, by_hand: 0, unknown: 0 }, intermediates = 0, tidied = { grouped: 0, intermediates: 0, moved: 0 } } = {}) {
      const moved = movedBy.new_work + movedBy.by_hand + movedBy.unknown;
      const grouped = groupedBy.new_work + groupedBy.by_hand + groupedBy.unknown;
      return {
        counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions, newAnsweredQuestions: 0, newOpenQuestions: newQuestions, newAnswersOnExisting: 0 },
        topChanges: [], topChangesAreAll: true,
        totals: { firstAnswers: 0, disagreements: 0, moved, grouped, intermediates, newAngles: 0, reworded: 0, removed: 0, broughtBack: 0, movedBy, groupedBy },
        edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0, newTagGroups: [] },
        tidied, sinceRemoved: 0,
      };
    }

    // F1: one cause (all new_work) → "(from new papers)".
    {
      const d = synthDigest({ newQuestions: 3, movedBy: { new_work: 1, by_hand: 0, unknown: 0 }, groupedBy: { new_work: 2, by_hand: 0, unknown: 0 }, intermediates: 1 });
      const em = emailOf([mkSection(d)]);
      check('F1 moved line: "(from new papers)"', em.html.includes('moved to a different parent (from new papers)') && em.text.includes('(from new papers)'), '');
      check('F1 grouped line: "(from new papers)"', em.html.includes('(from new papers)'), '');
    }
    // F2: two causes → "(3 from new papers, 1 by hand)".
    {
      const d = synthDigest({ movedBy: { new_work: 3, by_hand: 1, unknown: 0 } });
      const em = emailOf([mkSection(d)]);
      check('F2 moved line: "(3 from new papers, 1 by hand)"', em.html.includes('moved to a different parent (3 from new papers, 1 by hand)'), '');
    }
    // F3: all unknown → no bracket.
    {
      const d = synthDigest({ movedBy: { new_work: 0, by_hand: 0, unknown: 2 } });
      const em = emailOf([mkSection(d)]);
      check('F3 unknown-only move: no cause bracket', em.html.includes('moved to a different parent') && !em.html.includes('moved to a different parent ('), '');
    }
    // F4: a single followed question section still works (reasonLine path).
    {
      const d = synthDigest({ newQuestions: 1 });
      const em = emailOf([mkSection(d, { kind: 'question', title: 'A followed question?' })]);
      check('F4 question section builds', em.html.includes('A followed question?') && typeof em.subject === 'string', '');
    }
    // F5: tidied last line, HTML and plain text.
    {
      const d = synthDigest({ newQuestions: 2, tidied: { grouped: 443, intermediates: 88, moved: 69 } });
      const em = emailOf([mkSection(d)]);
      check('F5 tidied line (HTML)', em.html.includes('The graph was also tidied up: 443 questions grouped, 69 questions moved.'), '');
      check('F5 tidied line (text)', em.text.includes('The graph was also tidied up: 443 questions grouped, 69 questions moved.'), '');
    }
    // F6: without tidying, no tidied line.
    {
      const d = synthDigest({ newQuestions: 2 });
      const em = emailOf([mkSection(d)]);
      check('F6 no tidied line when nothing was tidied', !em.html.includes('also tidied up'), '');
    }
    // F7: a period with ONLY a new tag group sends nothing (worth-sending false).
    {
      const d = synthDigest({});
      d.edits.newTagGroups = [{ name: 'What was measured', appliesTo: 'question', count: 1760 }];
      check('F7 a new-tag-group-only period does not send', digestWorthSending(d) === false, 'digestWorthSending');
    }
    // F8: tidying-only period does not send; email omits it from subject/summary.
    {
      const d = synthDigest({ tidied: { grouped: 10, intermediates: 3, moved: 4 } });
      check('F8 tidying-only does not send', digestWorthSending(d) === false, '');
    }
    // F9: size stays under the limit with the tidied line present.
    {
      const d = synthDigest({ newQuestions: 2, tidied: { grouped: 443, intermediates: 88, moved: 69 } });
      const em = emailOf([mkSection(d)]);
      check('F9 email under 85 KB', Buffer.byteLength(em.html, 'utf8') < 85 * 1024, String(Buffer.byteLength(em.html, 'utf8')));
    }

    note(`\n**Totals: ${passed} passed, ${failed} failed.**`);
  } catch (err) {
    console.error(err);
    note(`\nFATAL: ${err.message}\n${err.stack}`);
    failed++;
  } finally {
    await cleanup();
    fs.writeFileSync('test-results-section-85c.md', `# Phase 85c test results\n\n${results.join('\n')}\n`);
    console.log(`\nphase85c: ${passed} passed, ${failed} failed. See test-results-section-85c.md`);
    await pool.end();
    process.exit(failed > 0 ? 1 : 0);
  }
})();
