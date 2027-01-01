// Phase 87b tests: changing a choice (the Orca side). An owner changes a changeable
// choice on "How this graph is made"; nothing in the graph changes; the extractor reads
// the change from the public page and, at its next run, reports back via the import
// file's choices block (change.followed), which turns the waiting change into a new
// version. Spawns its OWN backend (reuses phase87a-launch.js, stubbing Safe Browsing on
// "unsafe-sentinel" and neutralising limiters) on PORT 5197; uses the real changeable
// choices file; cleans up. Writes test-results-phase87b.md.
// Re-run: node phase87b-test.js (5197 free; dev DB migrated).
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');

const PORT = 5197;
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

const DIR = 'C:/Users/17wil/orca/question-extraction/tmp-out/';
const CHOICES = JSON.parse(fs.readFileSync(DIR + 'orca-choices-mechinterp-changeable.json', 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const byKey = (file, k) => file.choices.find((c) => c.key === k);

function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function mkCommunity(name, mode = 'curated') {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${u}`, 'p87b-' + u, mode]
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
async function addOwner(cid, uid, lead = true) {
  await pool.query(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [cid, uid, lead]);
}
async function addContributor(cid, uid) {
  await pool.query(`INSERT INTO community_contributors (community_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cid, uid]);
}
const importFile = (cid, token, file, dryRun = false) => api('POST', `/communities/${cid}/import`, token, { file, dryRun });
const getHow = (slug, token) => api('GET', `/communities/${slug}/how`, token || null);
const change = (cid, token, body) => api('POST', `/communities/${cid}/choices/change`, token, body);
const undo = (cid, token, key) => api('POST', `/communities/${cid}/choices/undo`, token, { key });
const howChoice = (how, key) => (how.data.choices || []).find((c) => c.key === key);
const pendingCount = (cid, key) =>
  pool.query("SELECT COUNT(*)::int c FROM community_choice_changes WHERE community_id=$1 AND choice_key=$2 AND status='pending'", [cid, key]).then((r) => r.rows[0].c);
const statusOf = (cid, key) =>
  pool.query("SELECT status FROM community_choice_changes WHERE community_id=$1 AND choice_key=$2 ORDER BY id DESC LIMIT 1", [cid, key]).then((r) => r.rows[0] && r.rows[0].status);

async function graphSnapshot(cid) {
  const q = async (sql, p) => (await pool.query(sql, p)).rows[0];
  const concepts = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM concepts WHERE community_id = $1', [cid]);
  const edges = await q(`SELECT COUNT(*)::int c, COALESCE(MAX(e.id),0) m FROM edges e JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1`, [cid]);
  const links = await q(`SELECT COUNT(*)::int c, COALESCE(MAX(cl.id),0) m FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1`, [cid]);
  const tags = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM tag_groups WHERE community_id = $1', [cid]);
  const ce = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM change_events WHERE community_id = $1', [cid]);
  return JSON.stringify({ concepts, edges, links, tags, ce });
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

let server;
async function main() {
  await pool.query("DELETE FROM concepts WHERE community_id IN (SELECT id FROM communities WHERE slug LIKE 'p87b-%')").catch(() => {});
  await pool.query("DELETE FROM communities WHERE slug LIKE 'p87b-%'").catch(() => {});
  const attr = await pool.query("SELECT id FROM attributes WHERE name = 'question'");
  attrId = attr.rows[0].id;
  const adminU = await mkUser('admin87b');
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
    fs.writeFileSync('test-results-phase87b.md', `# Phase 87b test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  }
}

async function runTests() {
  const owner = await mkUser('owner87b');
  const reader = await mkUser('reader87b');
  const contrib = await mkUser('contrib87b');
  const other = await mkUser('other87b');
  const ownerT = tokenFor(owner.id), readerT = tokenFor(reader.id), contribT = tokenFor(contrib.id), otherT = tokenFor(other.id);

  // ── 1. Every changeable kind: change, the sentence on the page, undo.
  const A = await mkCommunity('Kinds A');
  await addOwner(A.id, owner.id);
  await importFile(A.id, ownerT, CHOICES);
  {
    const snap = await graphSnapshot(A.id);
    // words (reach)
    let r = await change(A.id, ownerT, { key: 'reach', words: 'Only papers whose main point is one of these methods.' });
    check('1 words change 200', r.status === 200 && r.data.pending && r.data.pending.here === 'Only papers whose main point is one of these methods.', JSON.stringify(r.data));
    let how = await getHow(A.slug, null);
    check('1 words pending on page (guest)', howChoice(how, 'reach').pending && howChoice(how, 'reach').pending.here === 'Only papers whose main point is one of these methods.');
    // number (size)
    r = await change(A.id, ownerT, { key: 'size', value: 15 });
    check('1 number sentence', r.status === 200 && r.data.pending.here === 'A group is split when it passes 15 questions.', JSON.stringify(r.data && r.data.pending));
    // date (age) — "January 1, 2025" style, no time zone
    r = await change(A.id, ownerT, { key: 'age', value: '2024-06-01' });
    check('1 date sentence', r.status === 200 && r.data.pending.here === 'From June 1, 2024 on, with a review standing in for older work.', JSON.stringify(r.data && r.data.pending));
    // list (sources) — count of entries
    r = await change(A.id, ownerT, { key: 'sources', value: ['alpha', 'beta', 'gamma'] });
    check('1 list sentence (count)', r.status === 200 && r.data.pending.here === '3 search phrases in one index, the rest by hand.', JSON.stringify(r.data && r.data.pending));
    // pick (check) — by label
    r = await change(A.id, ownerT, { key: 'check', value: 'claude-opus-5-5' });
    check('1 pick sentence (label)', r.status === 200 && r.data.pending.here === 'Claude Opus 5.5 compares each answer with the paper.', JSON.stringify(r.data && r.data.pending));
    // The page returns change (with options/min/max) and changedInOrca false before any import.
    how = await getHow(A.slug, null);
    const sizeC = howChoice(how, 'size');
    check('1 page change object has min/max, no followed, changedInOrca false', sizeC.change && sizeC.change.min === 4 && sizeC.change.max === 50 && sizeC.change.followed === undefined && sizeC.change.changedInOrca === false, JSON.stringify(sizeC.change));
    check('1 page has sourceKey', how.data.sourceKey === CHOICES.source.key, how.data.sourceKey);
    // undo (list)
    r = await undo(A.id, ownerT, 'sources');
    check('1 undo 200', r.status === 200);
    how = await getHow(A.slug, null);
    check('1 undo leaves nothing', howChoice(how, 'sources').pending === null);
    check('1 undo sets status withdrawn', (await statusOf(A.id, 'sources')) === 'withdrawn');
    r = await undo(A.id, ownerT, 'sources');
    check('1 undo again 404 nothing_waiting', r.status === 404 && r.data.code === 'nothing_waiting');
    // No graph change throughout.
    check('1 graph unchanged by all changes/undo', (await graphSnapshot(A.id)) === snap);
  }

  // ── 1b. Saving what is waiting already keeps its number (a run may have read it), the
  // messages say what is allowed, and an own option that is gone does not stop a file.
  {
    const K = await mkCommunity('Keeps'); await addOwner(K.id, owner.id); await importFile(K.id, ownerT, CHOICES);
    const a = await change(K.id, ownerT, { key: 'length', words: 'One short sentence.' });
    const b = await change(K.id, ownerT, { key: 'length', words: '  One short   sentence. ' });
    check('1b the same text keeps the number of the change', a.data.pending.id === b.data.pending.id, `${a.data.pending.id} ${b.data.pending.id}`);
    const c = await change(K.id, ownerT, { key: 'size', value: 15 }); const d = await change(K.id, ownerT, { key: 'size', value: '15' });
    check('1b the same value keeps it too', c.data.pending.id === d.data.pending.id);
    const e = await change(K.id, ownerT, { key: 'size', value: 99 });
    check('1b a number outside says the limits', e.status === 400 && /4 to 50/.test(e.data.error), e.data.error);
    const f = JSON.parse(JSON.stringify(CHOICES)); f.choices.find((x) => x.key === 'check').change.own = 'a-model-that-is-gone';
    const r = await importFile(K.id, ownerT, f);
    check('1b an own option that is gone is ignored', r.status === 200, JSON.stringify(r.data).slice(0, 200));
    check('1b and there is no way back to it', (await change(K.id, ownerT, { key: 'check', reset: true })).status === 400);
  }

  // ── 2. Permissions + error codes.
  const B = await mkCommunity('Perms B');
  await addOwner(B.id, owner.id);
  await addContributor(B.id, contrib.id);
  await importFile(B.id, ownerT, CHOICES);
  const openC = await mkCommunity('Open B', 'open');
  {
    check('2 guest change 401', (await change(B.id, null, { key: 'reach', words: 'aaa' })).status === 401);
    let r = await change(B.id, readerT, { key: 'reach', words: 'aaa' });
    check('2 reader change 403 curated_owner_only', r.status === 403 && r.data.code === 'curated_owner_only', JSON.stringify(r.data));
    r = await change(B.id, contribT, { key: 'reach', words: 'aaa' });
    check('2 contributor change 403', r.status === 403 && r.data.code === 'curated_owner_only', JSON.stringify(r.data));
    r = await change(B.id, otherT, { key: 'reach', words: 'aaa' });
    check('2 other-community owner 403', r.status === 403 && r.data.code === 'curated_owner_only', JSON.stringify(r.data));
    r = await change(openC.id, ownerT, { key: 'reach', words: 'aaa' });
    check('2 open community 403 curated_only', r.status === 403 && r.data.code === 'curated_only', JSON.stringify(r.data));
    r = await change(B.id, ownerT, { key: 'nope', words: 'aaa' });
    check('2 unknown_choice 404', r.status === 404 && r.data.code === 'unknown_choice', JSON.stringify(r.data));
    r = await change(B.id, ownerT, { key: 'raised', words: 'aaa' }); // code kind
    check('2 code kind not_changeable 409', r.status === 409 && r.data.code === 'not_changeable', JSON.stringify(r.data));
    r = await change(B.id, ownerT, { key: 'top', value: 3 }); // start kind
    check('2 start kind not_changeable 409', r.status === 409 && r.data.code === 'not_changeable', JSON.stringify(r.data));
    // same_as_now
    r = await change(B.id, ownerT, { key: 'reach', words: 'Only papers whose main contribution is about the topic.' });
    check('2 same_as_now 400', r.status === 400 && r.data.code === 'same_as_now', JSON.stringify(r.data));
    r = await change(B.id, ownerT, { key: 'size', value: 10 });
    check('2 number same_as_now 400', r.status === 400 && r.data.code === 'same_as_now', JSON.stringify(r.data));
    // not exactly one of words/value/reset
    r = await change(B.id, ownerT, { key: 'reach' });
    check('2 none of words/value/reset → invalid_change', r.status === 400 && r.data.code === 'invalid_change', JSON.stringify(r.data));
    r = await change(B.id, ownerT, { key: 'reach', words: 'aaaa', value: 3 });
    check('2 two inputs → invalid_change', r.status === 400 && r.data.code === 'invalid_change', JSON.stringify(r.data));
  }

  // ── 3. Wrong shapes → 400 invalid_change (and typed-literal text accepted).
  {
    const bad = async (label, body, code = 'invalid_change') => {
      const r = await change(B.id, ownerT, body);
      check(`3 ${label}`, r.status === 400 && r.data.code === code, `${r.status} ${JSON.stringify(r.data)}`);
    };
    await bad('words for a number', { key: 'size', words: 'ten' });
    await bad('value above max', { key: 'size', value: 999 });
    await bad('value below min', { key: 'size', value: 1 });
    await bad('date that does not exist', { key: 'age', value: '2025-02-30' });
    await bad('empty list', { key: 'sources', value: [] });
    await bad('list of blanks', { key: 'sources', value: ['  ', ''] });
    await bad('unknown option', { key: 'check', value: 'gpt-4' });
    await bad('reset without own', { key: 'size', reset: true });
    await bad('words too short', { key: 'reach', words: 'no' });
    // $&, <b>, {value} in words are shown as typed (accepted).
    const literal = 'Use {value} and $& and <b>bold</b> and  collapse   spaces';
    const r = await change(B.id, ownerT, { key: 'reach', words: literal });
    check('3 words with {value}/$&/<b> accepted', r.status === 200, JSON.stringify(r.data));
    const how = await getHow(B.slug, null);
    check('3 literal shown as typed (spaces collapsed)', howChoice(how, 'reach').pending.here === 'Use {value} and $& and <b>bold</b> and collapse spaces', JSON.stringify(howChoice(how, 'reach').pending));
  }

  // ── 4. A second change replaces the first; two at once leave one waiting.
  const C = await mkCommunity('Concurrency C');
  await addOwner(C.id, owner.id);
  await importFile(C.id, ownerT, CHOICES);
  {
    await change(C.id, ownerT, { key: 'size', value: 12 });
    await change(C.id, ownerT, { key: 'size', value: 20 });
    check('4 second change replaces first (one pending)', (await pendingCount(C.id, 'size')) === 1);
    const how = await getHow(C.slug, null);
    check('4 pending is the newer value', howChoice(how, 'size').pending.here === 'A group is split when it passes 20 questions.');
    const replaced = await pool.query("SELECT COUNT(*)::int c FROM community_choice_changes WHERE community_id=$1 AND choice_key='size' AND status='replaced'", [C.id]);
    check('4 old one kept as replaced', replaced.rows[0].c >= 1);
    // Two at the same time → both resolve (no 500), exactly one pending.
    const [r1, r2] = await Promise.all([
      change(C.id, ownerT, { key: 'gaps', value: 2 }),
      change(C.id, ownerT, { key: 'gaps', value: 4 }),
    ]);
    check('4 concurrent changes both resolve, no 500', r1.status !== 500 && r2.status !== 500 && r1.status === 200 && r2.status === 200, `${r1.status}/${r2.status}`);
    check('4 concurrent changes leave one waiting', (await pendingCount(C.id, 'gaps')) === 1);
  }

  // ── 5. The whole way: change → file with followed → new version, used, comments under Earlier.
  const D = await mkCommunity('Lifecycle D');
  await addOwner(D.id, owner.id);
  await importFile(D.id, ownerT, CHOICES);
  {
    const r = await change(D.id, ownerT, { key: 'size', value: 15 });
    const pendingId = r.data.pending.id;
    // A comment on the current (v1) choice.
    const cc = await api('POST', '/feedback', ownerT, { communityId: D.id, choiceKey: 'size', kind: 'general', comment: 'What about two papers?' });
    check('5 choice comment created', cc.status === 201, JSON.stringify(cc.data));

    // The run reports back: same choice, different here, change.followed = pendingId.
    const file2 = clone(CHOICES);
    const sz = byKey(file2, 'size');
    sz.here = 'A group is split when it passes fifteen questions.';
    sz.change.value = 15;
    sz.change.own = 10;
    sz.change.followed = pendingId;
    const imp = await importFile(D.id, ownerT, file2);
    check('5 import counts.choicesTakenUp = 1', imp.status === 200 && imp.data.counts.choicesTakenUp === 1, JSON.stringify(imp.data.counts));
    check('5 pending now used', (await statusOf(D.id, 'size')) === 'used');
    check('5 nothing waiting for size', (await pendingCount(D.id, 'size')) === 0);

    const how = await getHow(D.slug, null);
    const sc = howChoice(how, 'size');
    check('5 new version (since set)', sc.since && sc.version >= 2, JSON.stringify({ since: sc.since, version: sc.version }));
    check('5 changedInOrca true after followed import', sc.change.changedInOrca === true);
    check('5 here is the new wording, no pending', sc.here === 'A group is split when it passes fifteen questions.' && sc.pending === null);
    check('5 earlier version present with its until date', sc.earlier.length >= 1 && !!sc.earlier[0].until);
    check('5 earlier version holds the comment', sc.earlier[0].comments === 1 && sc.comments === 0, JSON.stringify({ earlier: sc.earlier.map((e) => e.comments), cur: sc.comments }));

    // Feedback: the comment's version is 1, current is 2.
    const fc = await api('GET', `/feedback/choice?communityId=${D.id}&key=size`, null);
    check('5 feedback choice currentVersion 2, comment on v1', fc.status === 200 && fc.data.currentVersion === 2 && fc.data.items.length === 1 && fc.data.items[0].choiceVersion === 1, JSON.stringify({ cv: fc.data.currentVersion, items: fc.data.items.map((i) => i.choiceVersion) }));
    check('5 feedback choiceChangeable true', fc.data.items[0].choiceChangeable === true);
  }

  // ── 6. An older file leaves it waiting; a file without the choice withdraws it.
  const E = await mkCommunity('Stale E');
  await addOwner(E.id, owner.id);
  await importFile(E.id, ownerT, CHOICES);
  {
    await change(E.id, ownerT, { key: 'reach', words: 'A new reach rule.' });
    // Re-import the ORIGINAL file (no followed, reach unchanged) → pending stays.
    const imp = await importFile(E.id, ownerT, CHOICES);
    check('6 older/unrelated file: choicesTakenUp 0', imp.data.counts.choicesTakenUp === 0);
    check('6 pending still waiting', (await pendingCount(E.id, 'reach')) === 1);
    // A file missing the choice withdraws its waiting change.
    const file3 = clone(CHOICES);
    file3.choices = file3.choices.filter((c) => c.key !== 'reach');
    await importFile(E.id, ownerT, file3);
    check('6 dropped choice: pending withdrawn', (await pendingCount(E.id, 'reach')) === 0 && (await statusOf(E.id, 'reach')) === 'withdrawn');
    const how = await getHow(E.slug, null);
    check('6 dropped choice gone from page', !howChoice(how, 'reach'));
  }

  // ── 7. choices_sheet inside an orca-import/1 file does the same; graph + copy + export.
  const G = await mkCommunity('Graph G');
  await addOwner(G.id, owner.id);
  const choicesBlock = { tool: CHOICES.tool, choices: CHOICES.choices, basics: CHOICES.basics };
  const graphFile = (block, extra) => ({
    format: 'orca-import/1',
    source: { key: 'qx:graph-g' },
    questions: [{ id: 'q1', text: 'A root question' }],
    answers: [{ id: 'a1', question: 'q1', url: 'https://example.org/p1', title: 'P1', published_on: '2026-01-01', publisher: 'arXiv' }],
    choices_sheet: block,
    ...extra,
  });
  {
    const imp0 = await importFile(G.id, ownerT, graphFile(choicesBlock));
    check('7 graph+choices_sheet import 200', imp0.status === 200 && imp0.data.counts.choices === 16 && imp0.data.counts.newQuestions === 1, JSON.stringify(imp0.data.counts));
    const snap = await graphSnapshot(G.id);
    const r = await change(G.id, ownerT, { key: 'size', value: 18 });
    const pid = r.data.pending.id;
    const block2 = clone(choicesBlock);
    const sz = block2.choices.find((c) => c.key === 'size');
    sz.here = 'A group is split when it passes eighteen questions.';
    sz.change.followed = pid;
    const imp = await importFile(G.id, ownerT, graphFile(block2));
    check('7 choices_sheet in orca-import/1 takes up the change', imp.data.counts.choicesTakenUp === 1 && (await statusOf(G.id, 'size')) === 'used', JSON.stringify(imp.data.counts));
    check('7 graph unchanged by the choice change + re-import', (await graphSnapshot(G.id)) === snap, `${snap} vs ${await graphSnapshot(G.id)}`);
    const how = await getHow(G.slug, null);
    check('7 G size changedInOrca true, version 2', howChoice(how, 'size').change.changedInOrca === true && howChoice(how, 'size').version >= 2);

    // Copy: choices carried, waiting changes not, followed stripped.
    const copier = await mkUser('copier87b');
    const copierT = tokenFor(copier.id);
    const cp = await api('POST', `/communities/${G.id}/copy`, copierT, { name: 'Copy of Graph G ' + uniq(), dryRun: false });
    check('7 copy 201', cp.status === 201 && cp.data.community, `${cp.status} ${JSON.stringify(cp.data).slice(0, 160)}`);
    if (cp.data && cp.data.community) {
      created.communities.push(cp.data.community.id);
      const copyHow = await getHow(cp.data.community.slug, null);
      const cz = howChoice(copyHow, 'size');
      check('7 copy keeps the choice (changeable)', cz && cz.change && cz.change.kind === 'number');
      check('7 copy strips followed (changedInOrca false), no pending', cz.change.changedInOrca === false && cz.pending === null, JSON.stringify(cz.change));
      const copyPending = await pool.query("SELECT COUNT(*)::int c FROM community_choice_changes WHERE community_id=$1", [cp.data.community.id]);
      check('7 copy has no choice-change rows', copyPending.rows[0].c === 0);
    }

    // Data export lists the owner's change.
    const exp = await api('GET', '/users/me/export', ownerT);
    const cc = exp.data && exp.data.contributions && exp.data.contributions.choice_changes;
    check('7 export lists the owner’s choice change', Array.isArray(cc) && cc.some((x) => x.choice_key === 'size' && typeof x.sentence === 'string' && x.status === 'used'), JSON.stringify(cc && cc.slice(0, 3)));
  }

  // ── 8. Deleting the user who made a change leaves it without a person.
  const H = await mkCommunity('Delete H');
  const delOwner = await mkUser('delowner87b');
  await addOwner(H.id, delOwner.id);
  await importFile(H.id, tokenFor(delOwner.id), CHOICES);
  {
    await change(H.id, tokenFor(delOwner.id), { key: 'reach', words: 'A rule by a soon-deleted owner.' });
    await pool.query('DELETE FROM users WHERE id = $1', [delOwner.id]);
    const row = await pool.query("SELECT created_by, status, here FROM community_choice_changes WHERE community_id=$1 AND choice_key='reach'", [H.id]);
    check('8 change survives user deletion with created_by null', row.rows.length === 1 && row.rows[0].created_by === null && row.rows[0].status === 'pending', JSON.stringify(row.rows[0]));
    const how = await getHow(H.slug, null);
    check('8 page still shows the waiting change', howChoice(how, 'reach').pending && howChoice(how, 'reach').pending.here === 'A rule by a soon-deleted owner.');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
