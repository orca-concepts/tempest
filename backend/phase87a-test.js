// Phase 87a tests: "How this graph is made" — the choices page, its discussion, and
// the links between a graph and the shared community. Spawns its OWN backend
// (phase87a-launch.js, stubbing Safe Browsing on "unsafe-sentinel" and neutralising
// limiters) on PORT 5196, builds throwaway users/communities/graphs with SQL and the
// real HTTP endpoints, uses the real choices + shared-community files, then cleans up.
// Writes test-results-phase87a.md. Re-run: node phase87a-test.js (5196 free; dev DB migrated).
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');

const PORT = 5196;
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
const choicesFile = JSON.parse(fs.readFileSync(DIR + 'orca-choices-mechinterp.json', 'utf8'));
const sharedFile = JSON.parse(fs.readFileSync(DIR + 'orca-import-extraction-choices.json', 'utf8'));
const byKey = (file, k) => file.choices.find((c) => c.key === k);

function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function mkCommunity(name, mode = 'curated') {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${u}`, 'p87-' + u, mode]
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
     !!opts.legalHold, opts.deleted ? '33333333-3333-3333-3333-333333333333' : null]
  );
  return r.rows[0].id;
}
async function mkAnswer(edgeId, url, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, legal_hold)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [edgeId, url, opts.title || 'A paper', opts.comment || 'a finding', opts.publishedOn || '2026-01-01', opts.publisher || 'arXiv', !!opts.legalHold]
  );
  return r.rows[0].id;
}
async function mapQuestion(communityId, sourceKey, externalId, edgeId) {
  const s = await pool.query(
    `INSERT INTO import_sources (community_id, source_key) VALUES ($1, $2)
     ON CONFLICT (community_id, source_key) DO UPDATE SET source_key = EXCLUDED.source_key RETURNING id`,
    [communityId, sourceKey]
  );
  await pool.query(
    `INSERT INTO import_map (source_id, kind, external_id, edge_id, imported_text)
     VALUES ($1, 'question', $2, $3, 'x') ON CONFLICT (source_id, kind, external_id) DO UPDATE SET edge_id = EXCLUDED.edge_id`,
    [s.rows[0].id, externalId, edgeId]
  );
}
const currentVersions = (communityId) =>
  pool.query(`SELECT choice_key, version FROM community_choice_versions WHERE community_id = $1 AND ended_at IS NULL ORDER BY choice_key`, [communityId])
    .then((r) => r.rows);
const allVersions = (communityId, key) =>
  pool.query(`SELECT version, ended_at FROM community_choice_versions WHERE community_id = $1 AND choice_key = $2 ORDER BY version`, [communityId, key])
    .then((r) => r.rows);

async function graphSnapshot(communityId) {
  const q = async (sql, p) => (await pool.query(sql, p)).rows[0];
  const concepts = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM concepts WHERE community_id = $1', [communityId]);
  const edges = await q(`SELECT COUNT(*)::int c, COALESCE(MAX(e.id),0) m FROM edges e JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1`, [communityId]);
  const links = await q(`SELECT COUNT(*)::int c, COALESCE(MAX(cl.id),0) m FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id WHERE c.community_id = $1`, [communityId]);
  const tags = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM tag_groups WHERE community_id = $1', [communityId]);
  const ce = await q('SELECT COUNT(*)::int c, COALESCE(MAX(id),0) m FROM change_events WHERE community_id = $1', [communityId]);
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
  // Cross-community reads (usedIn / otherWay) search ALL curated communities, so leftover
  // test communities from earlier runs would pollute the results. Purge them — concepts
  // first (the concepts→communities FK is RESTRICT, not CASCADE), then the communities.
  await pool.query("DELETE FROM concepts WHERE community_id IN (SELECT id FROM communities WHERE slug LIKE 'p87-%')").catch(() => {});
  await pool.query("DELETE FROM communities WHERE slug LIKE 'p87-%'").catch(() => {});
  const attr = await pool.query("SELECT id FROM attributes WHERE name = 'question'");
  attrId = attr.rows[0].id;
  const adminU = await mkUser('admin87');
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
      // Concepts block the community delete (RESTRICT FK) — remove them first; edges,
      // links, tags, feedback, choices and change history then cascade off both.
      await pool.query('DELETE FROM concepts WHERE community_id = $1', [id]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id = $1', [id]).catch(() => {});
    }
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch(() => {});
    if (server) server.kill();
    await pool.end();
    fs.writeFileSync('test-results-phase87a.md', `# Phase 87a test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  }
}

async function runTests() {
  const owner = await mkUser('owner87');
  const reader = await mkUser('reader87');
  const ownerT = tokenFor(owner.id), readerT = tokenFor(reader.id);

  // ── 1. Real choices file into an EMPTY community: 16 choices, groups + order, no graph change.
  const A = await mkCommunity('Choices A');
  await addOwner(A.id, owner.id);
  {
    const before = await graphSnapshot(A.id);
    const dry = await api('POST', `/communities/${A.id}/import`, ownerT, { file: choicesFile, dryRun: true });
    check('1 dry-run choices 200 + counts', dry.status === 200 && dry.data.counts && dry.data.counts.choices === 16, JSON.stringify(dry.data && dry.data.counts));
    check('1 dry-run writes nothing', (await graphSnapshot(A.id)) === before);
    const real = await api('POST', `/communities/${A.id}/import`, ownerT, { file: choicesFile, dryRun: false });
    check('1 real choices import 200', real.status === 200 && real.data.counts.choices === 16, JSON.stringify(real.data));
    check('1 graph unchanged after choices import', (await graphSnapshot(A.id)) === before);
    const how = await api('GET', `/communities/${A.slug}/how`, null);
    check('1 /how 16 choices, file order', how.status === 200 && how.data.choices.length === 16
      && how.data.choices[0].key === choicesFile.choices[0].key
      && how.data.choices[15].key === choicesFile.choices[15].key, JSON.stringify(how.data.choices && how.data.choices.map((c) => c.key)));
    const groups = [...new Set(how.data.choices.map((c) => c.group))];
    check('1 groups present in order', groups[0] === 'Which papers are in the graph' && how.data.state === 'full' && how.data.basics.length === 9, JSON.stringify(groups));
    check('1 no user name or id in /how', !JSON.stringify(how.data).includes(owner.username) && !JSON.stringify(how.data).includes('"userId"') && !JSON.stringify(how.data).toLowerCase().includes('user_id'));
  }

  // ── 2. Import into a community WITH a graph (the shared community file) — no change to its graph.
  const B = await mkCommunity('Shared B');
  await addOwner(B.id, owner.id);
  {
    const real = await api('POST', `/communities/${B.id}/import`, ownerT, { file: sharedFile, dryRun: false });
    check('2 shared graph import 200', real.status === 200 && real.data.counts.newQuestions > 0, JSON.stringify(real.data && real.data.counts));
    const before = await graphSnapshot(B.id);
    // Now import the choices file on top — the graph must not move.
    const r2 = await api('POST', `/communities/${B.id}/import`, ownerT, { file: choicesFile, dryRun: false });
    check('2 choices import on a populated graph 200', r2.status === 200);
    check('2 graph unchanged by choices import', (await graphSnapshot(B.id)) === before);
  }

  // ── 3. choices_sheet inside an orca-import/1 file (one transaction), refusals, and no-block.
  {
    const F = await mkCommunity('Block F');
    await addOwner(F.id, owner.id);
    const base = {
      format: 'orca-import/1', source: { key: 'blk-' + uniq() },
      questions: [{ id: 'q1', text: 'Block question one', parent: null }], answers: [],
      choices_sheet: { tool: { name: 'T', url: 'https://github.com/o/r' }, choices: [{ key: 'k1', group: 'G', question: 'Qq', here: 'Hh', result: 'Rr', way: 'https://github.com/orca-concepts/question-extraction/blob/abc/prompts/x.md#k1' }] },
    };
    const r1 = await api('POST', `/communities/${F.id}/import`, ownerT, { file: base, dryRun: false });
    check('3 graph+choices in one file 200', r1.status === 200 && r1.data.counts.newQuestions === 1 && r1.data.counts.choices === 1, JSON.stringify(r1.data && r1.data.counts));
    const how = await api('GET', `/communities/${F.slug}/how`, null);
    check('3 choices_sheet applied (k1 + tool)', how.data.choices.length === 1 && how.data.tool && how.data.tool.display === 'github.com/o/r');
    // A mistake in the block refuses the whole file (graph included).
    const snap = await graphSnapshot(F.id);
    const bad = JSON.parse(JSON.stringify(base));
    bad.source.key = 'blk2-' + uniq();
    bad.questions.push({ id: 'q2', text: 'Block question two', parent: null });
    bad.choices_sheet.choices.push({ id: 'oops', group: 'G', question: 'Q', here: 'H' }); // missing key
    const rBad = await api('POST', `/communities/${F.id}/import`, ownerT, { file: bad, dryRun: false });
    check('3 bad block → 400 invalid_import', rBad.status === 400 && rBad.data.code === 'invalid_import');
    check('3 bad block changed nothing (q2 not added)', (await graphSnapshot(F.id)) === snap);
    // A file with NO block leaves the page as it is.
    const noBlock = { format: 'orca-import/1', source: { key: base.source.key }, questions: base.questions.concat([{ id: 'q3', text: 'Block question three', parent: null }]), answers: [] };
    const rNo = await api('POST', `/communities/${F.id}/import`, ownerT, { file: noBlock, dryRun: false });
    const how2 = await api('GET', `/communities/${F.slug}/how`, null);
    check('3 no-block import keeps the choices page', rNo.status === 200 && how2.data.choices.length === 1);
  }

  // ── 4. Versions.
  {
    const changed = JSON.parse(JSON.stringify(choicesFile));
    byKey(changed, 'same').here = 'Changed: only with identical metrics.';   // new version
    byKey(changed, 'split').here = 'Changed: one question per result.';       // new version
    byKey(changed, 'age').result = 'Updated number: 590 of 597.';             // in-place
    byKey(changed, 'reach').question = 'How broad is the topic now?';         // in-place
    byKey(changed, 'length').way = byKey(changed, 'length').way.replace('289a0e173e2639c117947cf1b39446980cf0b3a0', 'abcdef1234567890abcdef1234567890abcdef12'); // in-place (newer address)
    const r = await api('POST', `/communities/${A.id}/import`, ownerT, { file: changed, dryRun: false });
    check('4 changed file: 2 changed in the preview', r.data.counts.choicesChanged === 2 && r.data.counts.choicesNew === 0 && r.data.counts.choicesGone === 0, JSON.stringify(r.data.counts));
    const sameV = await allVersions(A.id, 'same');
    check('4 same → v1 ended + v2 current', sameV.length === 2 && sameV[0].ended_at !== null && sameV[1].ended_at === null);
    const ageV = await allVersions(A.id, 'age');
    check('4 age → still one version (in-place update)', ageV.length === 1 && ageV[0].ended_at === null);
    check('4 still 16 current versions', (await currentVersions(A.id)).length === 16);
    // Same file again → nothing new.
    const r2 = await api('POST', `/communities/${A.id}/import`, ownerT, { file: changed, dryRun: false });
    check('4 re-import same changed file: 0 new/changed/gone', r2.data.counts.choicesChanged === 0 && r2.data.counts.choicesNew === 0 && r2.data.counts.choicesGone === 0, JSON.stringify(r2.data.counts));
    check('4 same still 2 versions after re-import', (await allVersions(A.id, 'same')).length === 2);
    // Drop a choice → ends; re-add → next version.
    const dropped = JSON.parse(JSON.stringify(changed));
    dropped.choices = dropped.choices.filter((c) => c.key !== 'judge');
    const r3 = await api('POST', `/communities/${A.id}/import`, ownerT, { file: dropped, dryRun: false });
    check('4 dropping judge: 1 gone', r3.data.counts.choicesGone === 1, JSON.stringify(r3.data.counts));
    check('4 judge has no current version', (await currentVersions(A.id)).every((v) => v.choice_key !== 'judge'));
    const r4 = await api('POST', `/communities/${A.id}/import`, ownerT, { file: changed, dryRun: false });
    check('4 re-adding judge: 1 new', r4.data.counts.choicesNew === 1, JSON.stringify(r4.data.counts));
    check('4 judge now version 2 current', (await allVersions(A.id, 'judge')).some((v) => v.version === 2 && v.ended_at === null));
    // The partial unique index keeps exactly one current per choice.
    let dupErr = false;
    try { await pool.query(`INSERT INTO community_choice_versions (community_id, choice_key, version) VALUES ($1, 'same', 99)`, [A.id]); }
    catch (_) { dupErr = true; }
    check('4 cannot create a second current version', dupErr);
  }

  // ── 5. Discussion of a choice.
  {
    const guest = await api('POST', '/feedback', null, { communityId: A.id, choiceKey: 'same', kind: 'general', comment: 'hi' });
    check('5 guest comment → 401', guest.status === 401);
    const unknown = await api('POST', '/feedback', readerT, { communityId: A.id, choiceKey: 'nope', kind: 'general', comment: 'x' });
    check('5 unknown choice → 404 unknown_choice', unknown.status === 404 && unknown.data.code === 'unknown_choice');
    const openC = await mkCommunity('Open', 'open');
    const openComment = await api('POST', '/feedback', readerT, { communityId: openC.id, choiceKey: 'same', kind: 'general', comment: 'x' });
    check('5 open community → 403 curated_only', openComment.status === 403 && openComment.data.code === 'curated_only');

    const c1 = await api('POST', '/feedback', readerT, { communityId: A.id, choiceKey: 'same', kind: 'general', comment: 'I disagree with this' });
    check('5 reader comment on current version → 201', c1.status === 201);
    const id1 = c1.data.id;
    const vrow = await pool.query('SELECT choice_version FROM feedback_items WHERE id = $1', [id1]);
    const curSame = (await allVersions(A.id, 'same')).find((v) => v.ended_at === null).version;
    check('5 comment stored on the current version', vrow.rows[0].choice_version === curSame);

    const rd = await api('GET', `/feedback/choice?communityId=${A.id}&key=same`, readerT);
    check('5 choice read returns the comment + versions', rd.status === 200 && rd.data.items.length === 1 && rd.data.versions.length >= 2, JSON.stringify(rd.data.versions));
    const reply = await api('POST', `/feedback/${id1}/replies`, readerT, { body: 'a reply' });
    check('5 reply 201', reply.status === 201);
    const vote = await api('POST', `/feedback/${id1}/vote`, readerT, {});
    check('5 vote', vote.status === 200 && vote.data.voted === true, JSON.stringify(vote));
    const edit = await api('POST', `/feedback/${id1}/edit`, readerT, { comment: 'edited comment' });
    check('5 author edit while unlocked 200', edit.status === 200);
    // Owner reply locks; then status.
    const oReply = await api('POST', `/feedback/${id1}/replies`, ownerT, { body: 'owner here' });
    check('5 owner reply 201', oReply.status === 201);
    const edit2 = await api('POST', `/feedback/${id1}/edit`, readerT, { comment: 'nope' });
    check('5 author edit after owner reply → 409 locked', edit2.status === 409 && edit2.data.code === 'locked');
    const status = await api('POST', `/feedback/${id1}/status`, ownerT, { status: 'incorporated' });
    check('5 owner mark incorporated 200', status.status === 200);

    // A choice comment appears in NO root-question list or count.
    const page = await api('GET', `/feedback/page?communityId=${A.id}`, ownerT);
    check('5 choice comment not in the root-list page panel', (page.data.items || []).every((i) => i.id !== id1));

    // The /how open-comment count follows (this one is now incorporated → 0 open).
    const c2 = await api('POST', '/feedback', readerT, { communityId: A.id, choiceKey: 'under', kind: 'general', comment: 'open one' });
    const how = await api('GET', `/communities/${A.slug}/how`, null);
    const under = how.data.choices.find((c) => c.key === 'under');
    check('5 /how comments counts the comment', under && under.comments === 1, JSON.stringify(under && under.comments));
    // Inbox: "On a choice" + nav choice + "Open the choice".
    const inbox = await api('GET', `/feedback/inbox?communityId=${A.id}`, ownerT);
    const inItem = (inbox.data.items || []).find((i) => i.id === c2.data.id);
    check('5 inbox shows the choice comment with nav.kind=choice', inItem && inItem.nav && inItem.nav.kind === 'choice' && inItem.nav.choiceKey === 'under' && inItem.choiceQuestion);

    // "When this was written": earlier-version comment keeps its snapshot result.
    const earlierSnap = await pool.query(`SELECT snapshot FROM feedback_items WHERE id = $1`, [id1]);
    check('5 earlier comment keeps its snapshot result (for "When this was written")', earlierSnap.rows[0].snapshot && typeof earlierSnap.rows[0].snapshot.result !== 'undefined');

    // Drop a choice with a comment → archived in the inbox, read-only.
    const droppedChoice = JSON.parse(JSON.stringify(choicesFile)).choices.filter((c) => c.key !== 'under');
    const dfile = JSON.parse(JSON.stringify(choicesFile)); dfile.choices = droppedChoice;
    await api('POST', `/communities/${A.id}/import`, ownerT, { file: dfile, dryRun: false });
    const inbox2 = await api('GET', `/feedback/inbox?communityId=${A.id}&status=archived`, ownerT);
    check('5 comment on a gone choice is archived', (inbox2.data.items || []).some((i) => i.id === c2.data.id));
    const reply2 = await api('POST', `/feedback/${c2.data.id}/replies`, readerT, { body: 'x' });
    check('5 writing on an archived choice comment → 409 archived', reply2.status === 409 && reply2.data.code === 'archived');
    // Restore the full file for later.
    await api('POST', `/communities/${A.id}/import`, ownerT, { file: choicesFile, dryRun: false });
  }

  // ── 6. Validation and limits (several in one file), unsafe address left out.
  {
    const G = await mkCommunity('Bad G'); await addOwner(G.id, owner.id);
    const bad = {
      format: 'orca-choices/1', source: { key: 'b' },
      choices: [
        { key: 'ok key!', group: 'G', question: 'Q', here: 'H' },              // bad key chars
        { key: 'dup', group: 'G', question: 'Q', here: 'H' },
        { key: 'dup', group: 'G', question: 'Q', here: 'H' },                   // duplicate
        { key: 'nohere', group: 'G', question: 'Q' },                          // missing here
        { key: 'badway', group: 'G', question: 'Q', here: 'H', way: 'ftp://x' }, // bad way
      ],
    };
    const r = await api('POST', `/communities/${G.id}/import`, ownerT, { file: bad, dryRun: false });
    check('6 several mistakes → 400 with a message each', r.status === 400 && r.data.code === 'invalid_import' && r.data.invalid.length >= 4, JSON.stringify(r.data.invalid));
    // Unsafe address left out with a warning.
    const U = await mkCommunity('Unsafe U'); await addOwner(U.id, owner.id);
    const uf = { format: 'orca-choices/1', source: { key: 'u' }, choices: [{ key: 'k', group: 'G', question: 'Q', here: 'H', way: 'https://unsafe-sentinel.example/x' }] };
    const ru = await api('POST', `/communities/${U.id}/import`, ownerT, { file: uf, dryRun: false });
    check('6 unsafe way left out + counted', ru.status === 200 && ru.data.counts.unsafeUrls === 1, JSON.stringify(ru.data));
    const how = await api('GET', `/communities/${U.slug}/how`, null);
    check('6 the choice kept, its way dropped', how.data.choices.length === 1 && how.data.choices[0].way === null);
  }

  // ── 7. Examples (both there / one there / none there / deleted / legal).
  {
    const E = await mkCommunity('Examples E'); await addOwner(E.id, owner.id);
    const root = await mkConcept('Root E', E.id); const rootEdge = await mkEdge(null, root, []);
    const c1 = await mkConcept('Example question one', E.id); const e1 = await mkEdge(root, c1, [root]);
    const c2 = await mkConcept('Example question two', E.id); const e2 = await mkEdge(root, c2, [root]);
    const c3 = await mkConcept('Example legal', E.id); const e3 = await mkEdge(root, c3, [root], { legalHold: true });
    await pool.query('UPDATE concepts SET legal_hold = true WHERE id = $1', [c3]);
    await mapQuestion(E.id, 'exsrc', 'x1', e1);
    await mapQuestion(E.id, 'exsrc', 'x2', e2);
    await mapQuestion(E.id, 'exsrc', 'x3', e3);
    const file = { format: 'orca-choices/1', source: { key: 'exsrc' }, choices: [
      { key: 'both', group: 'G', question: 'Q', here: 'H', example: { note: 'both', questions: ['x1', 'x2'] } },
      { key: 'one', group: 'G', question: 'Q', here: 'H', example: { note: 'one', questions: ['x1', 'missing'] } },
      { key: 'none', group: 'G', question: 'Q', here: 'H', example: { note: 'none', questions: ['missing'] } },
      { key: 'legal', group: 'G', question: 'Q', here: 'H', example: { note: 'legal', questions: ['x3'] } },
    ] };
    await api('POST', `/communities/${E.id}/import`, ownerT, { file, dryRun: false });
    const how = await api('GET', `/communities/${E.slug}/how`, null);
    const ex = (k) => how.data.choices.find((c) => c.key === k).example.questions;
    check('7 both example questions resolve', ex('both').length === 2 && ex('both')[0].name === 'Example question one');
    check('7 one resolves (missing dropped)', ex('one').length === 1);
    check('7 none resolves → empty', ex('none').length === 0);
    check('7 legally-held example is left out', ex('legal').length === 0);
    // Deleting an example's edge drops it.
    await pool.query('UPDATE edges SET deleted_at = now(), is_hidden = true WHERE id = $1', [e2]);
    const how2 = await api('GET', `/communities/${E.slug}/how`, null);
    const ex2 = how2.data.choices.find((c) => c.key === 'both').example.questions;
    check('7 deleted example question is left out', ex2.length === 1 && ex2[0].name === 'Example question one');
  }

  // ── 8. Links both ways (usedIn + otherWay) with the shared community B.
  {
    // A has the choices; B (imported the shared file) has answers at the ways.
    const sameWay = byKey(choicesFile, 'same').way;
    // /how on A → choice 'same' otherWay points at a card in B.
    const howA = await api('GET', `/communities/${A.slug}/how`, null);
    const sameChoice = howA.data.choices.find((c) => c.key === 'same');
    // The oldest answer wins, so a shared community already in this database comes first.
    const olderB = (await pool.query(
      `SELECT comm.slug FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id JOIN communities comm ON comm.id = c.community_id
        WHERE btrim(cl.url) = btrim($1) AND comm.id < $2 AND comm.mode = 'curated' ORDER BY cl.id LIMIT 1`, [sameWay, B.id])).rows[0];
    const expectSlug = olderB ? olderB.slug : B.slug;
    check('8 choice "same" otherWay → a card elsewhere', sameChoice.otherWay && sameChoice.otherWay.slug === expectSlug && Number.isInteger(sameChoice.otherWay.linkId), 'expected='+expectSlug+' got='+JSON.stringify(sameChoice.otherWay));
    // B's answer with that url → usedIn lists A.
    const link = await pool.query(
      `SELECT e.child_id, e.graph_path FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id
        WHERE c.community_id = $1 AND btrim(cl.url) = btrim($2) LIMIT 1`, [B.id, sameWay]);
    check('8 B has an answer at the same way', link.rows.length === 1, sameWay);
    if (link.rows.length) {
      const conceptId = link.rows[0].child_id;
      const path = (link.rows[0].graph_path || []).join(',');
      const page = await api('GET', `/concepts/${conceptId}?path=${path}`, null);
      const ans = (page.data.currentAnswers || []).find((a) => a.url.trim() === sameWay.trim());
      check('8 B answer "Used in" lists A', ans && (ans.usedIn || []).some((u) => u.slug === A.slug && u.key === 'same' && u.until == null), JSON.stringify(ans && ans.usedIn));
      check('8 the community itself is not in its own usedIn', (ans.usedIn || []).every((u) => u.slug !== B.slug));
    }
    // Version-insensitive: community C with the SAME ways at a different blob ref still matches.
    const C = await mkCommunity('Diff-version C'); await addOwner(C.id, owner.id);
    const shifted = JSON.parse(JSON.stringify(sharedFile));
    shifted.source = { key: 'diffver-' + uniq() };
    for (const a of shifted.answers) if (a.url) a.url = a.url.replace(/\/blob\/[^/]+\//, '/blob/deadbeefdeadbeefdeadbeefdeadbeefdeadbeef/');
    const rc = await api('POST', `/communities/${C.id}/import`, ownerT, { file: shifted, dryRun: false });
    check('8 shifted-version shared graph imported', rc.status === 200);
    const linkC = await pool.query(
      `SELECT e.child_id, e.graph_path FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id
        WHERE c.community_id = $1 AND btrim(cl.url) LIKE $2 LIMIT 1`, [C.id, '%place.md#same-comparable-settings']);
    if (linkC.rows.length) {
      const page = await api('GET', `/concepts/${linkC.rows[0].child_id}?path=${(linkC.rows[0].graph_path || []).join(',')}`, null);
      const ans = (page.data.currentAnswers || []).find((a) => a.url.includes('#same-comparable-settings'));
      check('8 version-insensitive match (different blob ref) still "Used in" A', ans && (ans.usedIn || []).some((u) => u.slug === A.slug), JSON.stringify(ans && ans.usedIn));
    } else check('8 version-insensitive match (different blob ref) still "Used in" A', false, 'no shifted answer found');

    // Negative: a different fragment does not match.
    const N = await mkCommunity('NoMatch N'); await addOwner(N.id, owner.id);
    const nf = { format: 'orca-choices/1', source: { key: 'n' }, choices: [{ key: 'same', group: 'G', question: 'Q', here: 'H', way: sameWay.replace('#same-comparable-settings', '#some-other-name') }] };
    await api('POST', `/communities/${N.id}/import`, ownerT, { file: nf, dryRun: false });
    const howN = await api('GET', `/communities/${N.slug}/how`, null);
    check('8 different #fragment → no otherWay', howN.data.choices[0].otherWay === null);

    // A legally held answer is not matched: it gives no "Other ways" card.
    const qh = await mkConcept('A question only this test has', B.id); const eh = await mkEdge(null, qh, []);
    const ah = await mkAnswer(eh, 'https://example.com/only-here#way', { title: 'A way' });
    const H = await mkCommunity('Held'); await addOwner(H.id, owner.id);
    await api('POST', `/communities/${H.id}/import`, ownerT, { file: { format: 'orca-choices/1', choices: [{ key: 'x', group: 'G', question: 'Q?', here: 'H', way: 'https://example.com/only-here#way' }] }, dryRun: false });
    const before = await api('GET', `/communities/${H.slug}/how`, null);
    check('8 another address matches exactly', before.data.choices[0].otherWay && before.data.choices[0].otherWay.linkId === ah, JSON.stringify(before.data.choices[0].otherWay));
    await pool.query('UPDATE concept_links SET legal_hold = true WHERE id = $1', [ah]);
    const after = await api('GET', `/communities/${H.slug}/how`, null);
    check('8 a legally held answer is not matched', after.data.choices[0].otherWay === null, JSON.stringify(after.data.choices[0].otherWay));
  }

  // ── 9. A comment on one of several answers (About), for every curated community.
  {
    const c = await mkCommunity('AnswersC'); await addOwner(c.id, owner.id);
    const qc = await mkConcept('A question with two answers', c.id); const e = await mkEdge(null, qc, []);
    const a1 = await mkAnswer(e, 'https://example.com/paper-a', { title: 'Paper A' });
    const a2 = await mkAnswer(e, 'https://example.com/paper-b', { title: 'Paper B' });
    const cm = await api('POST', '/feedback', readerT, { edgeId: e, kind: 'general', targetLinkId: a1, comment: 'about A' });
    check('9 general comment about one answer → 201', cm.status === 201);
    const rd = await api('GET', `/feedback/edge/${e}`, readerT);
    const it = (rd.data.items || []).find((i) => i.id === cm.data.id);
    check('9 comment snapshots that answer title', it && it.snapshot && it.snapshot.answer && it.snapshot.answer.title === 'Paper A', JSON.stringify(it && it.snapshot));
    const qc2 = await mkConcept('Another question', c.id); const e2 = await mkEdge(null, qc2, []);
    const bad = await api('POST', '/feedback', readerT, { edgeId: e2, kind: 'general', targetLinkId: a1, comment: 'x' });
    check('9 an answer on another card is refused', bad.status === 400 && bad.data.code === 'link_not_on_edge');
  }

  // ── 10. Without a file / never imported; lists omit choices_sheet; copy; delete.
  {
    const blank = await mkCommunity('Blank'); await addOwner(blank.id, owner.id);
    const how = await api('GET', `/communities/${blank.slug}/how`, null);
    check('10 never imported → blank state', how.data.state === 'blank');
    // give it a tool link via method → no_choices state
    await api('POST', `/communities/${blank.id}/method`, ownerT, { method: { tool_url: 'https://github.com/o/r' } });
    const how2 = await api('GET', `/communities/${blank.slug}/how`, null);
    check('10 tool link but no file → no_choices state, tool shown', how2.data.state === 'no_choices' && how2.data.tool.display === 'github.com/o/r');

    // Saving the tool link keeps the other method parts.
    await api('POST', `/communities/${blank.id}/method`, ownerT, { method: { tool_url: 'https://github.com/o/r', papers: 'P', placement: 'PL', answers: 'AN', checks: 'CH' } });
    const comm = await api('GET', `/communities/${blank.slug}`, ownerT);
    check('10 method parts kept with the link', comm.data.community.method && comm.data.community.method.papers === 'P' && comm.data.community.method.tool_url);

    // Lists do not carry choices_sheet.
    const list = await api('GET', '/communities', null);
    check('10 community list omits choices_sheet', (list.data.communities || []).every((x) => !('choices_sheet' in x)));
    const one = await api('GET', `/communities/${A.slug}`, null);
    check('10 get-by-slug omits choices_sheet', !('choices_sheet' in one.data.community));

    // Copy A (which has choices) → copy has the choices + link, no comments.
    const cp = await api('POST', `/communities/${A.id}/copy`, ownerT, { name: 'Copy of A ' + uniq(), dryRun: false });
    check('10 copy created', cp.status === 201, JSON.stringify(cp.data));
    if (cp.status === 201) {
      created.communities.push(cp.data.community.id);
      const howCp = await api('GET', `/communities/${cp.data.community.slug}/how`, null);
      check('10 copy has the choices', howCp.data.state === 'full' && howCp.data.choices.length >= 15);
      const v = await pool.query(`SELECT version FROM community_choice_versions WHERE community_id = $1 AND choice_key = 'same'`, [cp.data.community.id]);
      check('10 copy choices start at version 1', v.rows.length === 1 && v.rows[0].version === 1);
      const fb = await pool.query(`SELECT COUNT(*)::int c FROM feedback_items WHERE community_id = $1 AND choice_key IS NOT NULL`, [cp.data.community.id]);
      check('10 copy carries no choice comments', fb.rows[0].c === 0);
      // A new file in the copy does not touch the original.
      const origBefore = await currentVersions(A.id);
      const cf = JSON.parse(JSON.stringify(choicesFile)); byKey(cf, 'same').here = 'copy-only change';
      await api('POST', `/communities/${cp.data.community.id}/import`, ownerT, { file: cf, dryRun: false });
      check('10 importing into the copy leaves the original versions', JSON.stringify(await currentVersions(A.id)) === JSON.stringify(origBefore));
    }

    // Deleting a community with choice comments works (CASCADE).
    const delC = await mkCommunity('ToDelete'); await addOwner(delC.id, owner.id);
    await api('POST', `/communities/${delC.id}/import`, ownerT, { file: choicesFile, dryRun: false });
    await api('POST', '/feedback', readerT, { communityId: delC.id, choiceKey: 'same', kind: 'general', comment: 'delete me' });
    let delOk = true;
    try { await pool.query('DELETE FROM communities WHERE id = $1', [delC.id]); } catch (_) { delOk = false; }
    check('10 deleting a community with choice comments works', delOk);
    created.communities = created.communities.filter((x) => x !== delC.id);

    // The data export includes the user's choice comment (as an authored feedback item).
    const exp = await api('GET', '/users/me/export', readerT);
    const hasChoiceComment = exp.status === 200 && JSON.stringify(exp.data).includes('edited comment');
    check('10 data export includes the choice comment', hasChoiceComment, 'status ' + exp.status);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
