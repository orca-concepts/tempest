// Phase 91 tests: the AI-written sentences above a section of "What changed".
// Spawns its OWN backend (phase90-launch.js) on PORT 5191 against the local dev database,
// builds throwaway users and communities, and removes them again. Part 1 is a small
// community for every rule; part 2 is the real graph (test-files) with this week's three
// sentences. Local only: refuses to run when DATABASE_URL is set.
// Re-run: node phase91-test.js   (SKIP_TRIAL=1 leaves out part 2, which takes minutes;
// SKIP_SMALL=1 leaves out part 1)
require('dotenv').config();
if (process.env.DATABASE_URL) { console.error('Refusing to run: DATABASE_URL is set.'); process.exit(1); }
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const pool = require('./src/config/database');
const changeDigest = require('./src/utils/changeDigest');
const { sentencesFor, loadSentences, commentHash } = require('./src/utils/changeSentences');
const testFiles = require('./test-files');
const SENTENCES = require('./test-files/phase91-sentences.json');

const PORT = process.env.SKIP_SMALL ? 5192 : 5191; // so that both parts can run side by side
const BASE = `http://127.0.0.1:${PORT}/api`;

const results = []; let passed = 0; let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); } else {
    failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || '');
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const eq = (name, got, want) => check(name, same(got, want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const clone = (x) => JSON.parse(JSON.stringify(x));
const log = (...a) => { console.log(...a); results.push('', '    ' + a.join(' '), ''); };

async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { status: res.status, data, text };
}
const sql = async (q, p) => (await pool.query(q, p)).rows;
async function must(p) { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${r.text}`); return r.data; }

const made = { communities: [], users: [], removals: [] };
let n = 0;
const uniq = () => `${Date.now()}-${n++}`;
async function mkUser(name) {
  const u = `p91${name}${uniq()}`;
  const r = (await sql(`INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at) VALUES ($1, $2, 'x', $3, now()) RETURNING id, username`,
    [u, u + '@test.local', `0091-${String(Date.now()).slice(-8, -4)}-${String(Date.now()).slice(-4)}-${String(1000 + n)}`]))[0];
  made.users.push(r.id);
  return { ...r, token: jwt.sign({ userId: r.id }, process.env.JWT_SECRET) };
}
async function mkCommunity(name, owner, mode = 'curated') {
  const u = uniq();
  const r = (await sql(`INSERT INTO communities (name, slug, mode) VALUES ($1, $2, $3) RETURNING id, slug`, [`P91 ${name} ${u}`, 'p91-' + u, mode]))[0];
  made.communities.push(r.id);
  await sql(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, true)`, [r.id, owner.id]);
  return r;
}
const runImport = (c, owner, file, dryRun = false) => api('POST', `/communities/${c.id}/import`, owner.token, { file, dryRun, removeIds: [] });
const edgeOf = async (c, ext) => (await sql(`SELECT e.*, k.name FROM import_map m JOIN import_sources s ON s.id = m.source_id JOIN edges e ON e.id = m.edge_id JOIN concepts k ON k.id = e.child_id
  WHERE s.community_id = $1 AND m.kind = 'question' AND m.external_id = $2`, [c.id, ext]))[0];
const linkOf = async (c, ext) => (await sql(`SELECT cl.* FROM import_map m JOIN import_sources s ON s.id = m.source_id JOIN concept_links cl ON cl.id = m.link_id
  WHERE s.community_id = $1 AND m.kind = 'answer' AND m.external_id = $2`, [c.id, ext]))[0];
const del = (user, edge) => must(api('POST', `/concepts/edges/${edge.id}/delete`, user.token, {}));
const bringBack = (user, edge) => must(api('POST', '/concepts/child', user.token, { name: edge.name, parentId: edge.parent_id, path: edge.graph_path.slice(0, -1).join(',') }));
const editAnswer = (user, link, comment) => must(api('POST', `/votes/web-links/${link.id}/edit`, user.token, { comment }));
const removeAnswer = (user, link) => must(api('POST', '/votes/web-links/remove', user.token, { linkId: link.id }));
const addAnswer = (user, edge, url, comment) => must(api('POST', '/votes/web-links/add', user.token, { edgeId: edge.id, url, title: 'Added by hand', comment, publishedOn: '2026-12-20', publisher: 'arXiv' }));
async function legal(admin, target_type, target_id) {
  await must(api('POST', '/admin/legal-removal', admin.token, { target_type, target_id, removal_reason: 'court_order' }));
  const row = (await sql(`SELECT id FROM legal_removals WHERE target_type = $1 AND target_id = $2 ORDER BY id DESC LIMIT 1`, [target_type, target_id]))[0];
  made.removals.push(row.id);
  return row.id;
}
const restoreLegal = (admin, id) => must(api('POST', `/admin/legal/removals/${id}/restore`, admin.token, {}));
const rowsOf = (c) => sql('SELECT * FROM import_sentences WHERE community_id = $1 ORDER BY id', [c.id]);

// Weeks: today's Monday (UTC), and Mondays before it.
const monday = (() => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d; })();
const weekBack = (k) => new Date(monday.getTime() - k * 7 * 86400000);
const ymd = (d) => d.toISOString().slice(0, 10);
const NOW = ymd(monday);
// Move the batches after `afterId` to a week before this one.
async function backdate(c, weeks, afterId = 0) {
  const ts = new Date(weekBack(weeks).getTime() + 36 * 3600000);
  await sql('UPDATE change_events SET created_at = $2 WHERE community_id = $1 AND batch_id > $3', [c.id, ts, afterId]);
  await sql('UPDATE change_batches SET created_at = $2 WHERE community_id = $1 AND id > $3', [c.id, ts, afterId]);
}
const lastBatch = async (c) => (await sql('SELECT COALESCE(MAX(id), 0) m FROM change_batches WHERE community_id = $1', [c.id]))[0].m;
const history = async (c) => (await sql(`SELECT (SELECT COUNT(*)::int FROM change_batches WHERE community_id = $1) b, (SELECT COUNT(*)::int FROM change_events WHERE community_id = $1) e`, [c.id]))[0];

const changes = (c, week, token) => api('GET', `/communities/${c.slug}/changes${week ? `?week=${week}` : ''}`, token);
const sentencesOf = async (c, week) => (await must(changes(c, week))).digest.sentences;
const hide = (c, id, token) => api('POST', `/communities/${c.id}/changes/sentences/${id}/hide`, token);
const code = (r) => [r.status, r.data && r.data.code];
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };

// ── The small community ──
const KEY = 'p91:small';
const ANGLE = { parent: 'old', text: 'A side nobody had looked at' };
function firstFile() {
  const q = (id, parent, more) => ({ id, parent, text: `Question ${id} of the small graph?`, ...more });
  const a = (question, paper, more) => ({ id: `${question}:${paper}`, question, url: `https://example.org/91/${paper}`, title: `Paper ${paper}`, published_on: '2026-11-04', publisher: 'arXiv', comment: `Answer of ${paper}.`, ...more });
  return {
    q, a,
    file: {
      format: 'orca-import/1', source: { key: KEY },
      tag_groups: [{ key: 'kind', name: 'Answer type', applies_to: 'answer', values: [{ key: 'dispute', label: 'Dispute' }] }],
      questions: [q('r', null), q('old', 'r'), q('o1', 'r'), q('o2', 'r')],
      answers: [a('old', 'p0')],
    },
  };
}
const S = (section, text, ...questions) => ({ section, text, questions });
const FOUR = [
  S('new_questions', 'Sentence on new questions.', 'n3', 'n1', 'd1'),
  S('disagreements', 'Sentence on disagreements.', 'd1'),
  S('new_angles', 'Sentence on new angles.', 'n2', 'n1'),
  S('first_answers', 'Sentence on first answers.', 'o2', 'o1'),
];
function secondFile(sentences, provides = ['sentences']) {
  const { q, a, file } = firstFile();
  file.questions.push(q('n1', 'r', { new_angle: ANGLE }), q('n2', 'r', { new_angle: ANGLE }), q('n3', 'r'), q('n4', 'r'), q('d1', 'r'));
  file.answers.push(a('n1', 'p1'), a('n2', 'p2'), a('n3', 'p3'), a('n3', 'p3b', { published_on: '2026-10-01' }), a('d1', 'p4', { tags: { kind: ['dispute'] } }), a('o1', 'p5'), a('o2', 'p6'), a('old', 'p7'));
  if (provides) file.provides = provides;
  if (sentences !== undefined) file.sentences = sentences;
  return file;
}

function pure() {
  const entry = (edgeId, more) => ({ edgeId, conceptId: edgeId * 10, path: [1], text: `Q${edgeId}`, finding: 'Yes.', paper: null, ...more });
  const lists = deepFreeze({
    disagreements: [entry(1), entry(2, { finding: null })], firstAnswers: [entry(3)],
    newAngles: [{ text: 'x', questions: [entry(4), entry(5)] }, { text: 'y', questions: [entry(6)] }],
    newQuestions: { papers: [{ entries: [entry(4), entry(7, { onExisting: true })] }, { entries: [entry(8)] }], other: [entry(9)] },
  });
  const live = new Map([[11, 'a'], [12, 'b']]);
  const row = (id, section, edge_ids, more) => ({ id, section, text: `T${id}`, edge_ids, basis: [{ link_id: 11, hash: 'a' }], position: id, hidden_at: null, ...more });
  const ids = (rows, l = live) => Object.fromEntries(Object.entries(sentencesFor(lists, deepFreeze(rows), l)).map(([k, v]) => [k, v.id]));
  eq('0 the shape, in the sentence’s order', sentencesFor(lists, [row(1, 'new_angles', [6, 4])], live),
    { newAngles: { id: 1, text: 'T1', questions: [{ edgeId: 6, conceptId: 60, path: [1], text: 'Q6' }, { edgeId: 4, conceptId: 40, path: [1], text: 'Q4' }] } });
  eq('0 no rows', ids([]), {});
  eq('0 each section reads its own list', ids([row(1, 'disagreements', [1]), row(2, 'first_answers', [3]), row(3, 'new_angles', [5]), row(4, 'new_questions', [8, 4])]), { disagreements: 1, firstAnswers: 2, newAngles: 3, newQuestions: 4 });
  eq('0 one cited question is not in the list', ids([row(1, 'new_questions', [8, 1])]), {});
  eq('0 a cited question without a finding', ids([row(1, 'disagreements', [2])]), {});
  eq('0 a new answer on an older question does not count', ids([row(1, 'new_questions', [7])]), {});
  eq('0 the first of several', ids([row(1, 'disagreements', [1]), row(2, 'disagreements', [1])]), { disagreements: 1 });
  eq('0 a hidden one is skipped', ids([row(1, 'disagreements', [1], { hidden_at: new Date() }), row(2, 'disagreements', [1])]), { disagreements: 2 });
  eq('0 an answer gone', ids([row(1, 'disagreements', [1], { basis: [{ link_id: 11, hash: 'a' }, { link_id: 13, hash: 'c' }] })]), {});
  eq('0 an answer changed', ids([row(1, 'disagreements', [1], { basis: [{ link_id: 11, hash: 'a' }, { link_id: 12, hash: 'x' }] })]), {});
}

async function small(U) {
  const { owner, reader, contrib, other, admin } = U;
  const A = await mkCommunity('main', owner);
  await sql(`INSERT INTO community_contributors (community_id, user_id) VALUES ($1, $2)`, [A.id, contrib.id]);
  const nothing = await must(changes(A));
  eq('1 a community without changes', [nothing.digest, nothing.canHideSentences], [null, false]);
  await must(runImport(A, owner, firstFile().file));
  await backdate(A, 3);

  // ── 1. Limits and wrong values: refused, and nothing changes
  const before = await history(A);
  const bad = async (name, sentences, reason) => {
    const r = await runImport(A, owner, secondFile(sentences));
    check(`1 ${name} → invalid_import`, r.status === 400 && r.data.code === 'invalid_import' && r.data.invalid.length === 1 && r.data.invalid[0].reason.includes(reason), r.text.slice(0, 300));
  };
  const ok = (more) => ({ section: 'new_questions', text: 'Fine.', questions: ['n1'], ...more });
  await bad('not an array', { a: 1 }, 'must be an array');
  await bad('an entry that is a text', ['x'], 'must be an object');
  await bad('an entry that is null', [null], 'must be an object');
  await bad('401 sentences', Array.from({ length: 401 }, (_, i) => ok({ text: `T${i}` })), 'At most 400');
  for (const s of ['grouped', 'newQuestions', '', null, undefined, 3, ['new_questions']]) await bad(`section ${JSON.stringify(s)}`, [ok({ section: s })], 'section must be');
  for (const t of ['', '   ', 'x'.repeat(401), null, undefined, 5, ['x']]) await bad(`text ${String(JSON.stringify(t)).slice(0, 12)}`, [ok({ text: t })], '1–400');
  for (const q of [[], ['n1', 'n2', 'n3', 'd1'], 'n1', null, undefined]) await bad(`questions ${JSON.stringify(q)}`, [ok({ questions: q })], 'array of 1–3');
  await bad('the same question twice', [ok({ questions: ['n1', ' n1'] })], 'twice');
  await bad('a question that is not in the file', [ok({ questions: ['n1', 'zz'] })], 'missing question "zz"');
  await bad('wrong, although not in provides', [ok({ section: 'x' })], 'section must be');
  eq('1 nothing was changed by any of them', [await history(A), (await rowsOf(A)).length], [before, 0]);
  const top = await runImport(A, owner, secondFile([ok({ text: ` ${'x'.repeat(400)} ` }), ...Array.from({ length: 399 }, (_, i) => ok({ text: `T${i}` }))]), true);
  eq('1 400 sentences, one of 400 characters after trimming, are fine', [top.status, top.data.counts && top.data.counts.sentences], [200, 400]);

  // ── 2. The field and `provides`
  const plain = await runImport(A, owner, secondFile(undefined, null), true);
  check('2 a file without the field: no count, no warning', !('sentences' in plain.data.counts) && plain.data.lists.warnings.length === 0, plain.text);
  const ignored = await runImport(A, owner, secondFile(FOUR, null), true);
  check('2 not in provides: ignored with a warning, no count', !('sentences' in ignored.data.counts) && ignored.data.lists.warnings.some((w) => w.includes('sentences')), ignored.text);
  const F = secondFile(FOUR);
  const dry = await runImport(A, owner, F, true);
  eq('2 the preview counts them and stores nothing', [dry.data.counts.sentences, dry.data.counts.linksLeftOut, (await rowsOf(A)).length], [4, 0, 0]);
  const real = await runImport(A, owner, F);
  eq('2 the import says the same', real.data.counts, dry.data.counts);
  const rows = await rowsOf(A);
  eq('2 positions as in the file', rows.map((r) => [r.section, r.position]), FOUR.map((s, i) => [s.section, i]));
  const n3a = await linkOf(A, 'n3:p3'); const n3b = await linkOf(A, 'n3:p3b'); const n1a = await linkOf(A, 'n1:p1'); const d1a = await linkOf(A, 'd1:p4');
  eq('2 basis: every answer on the cited questions, with the hash of its comment', [...rows[0].basis].sort((x, y) => x.link_id - y.link_id),
    [n3a, n3b, n1a, d1a].map((l) => ({ hash: commentHash(l.comment), link_id: l.id })).sort((x, y) => x.link_id - y.link_id).map((b) => ({ hash: b.hash, link_id: b.link_id })));

  // ── 3. Who sees what
  const E = {}; for (const q of F.questions) E[q.id] = await edgeOf(A, q.id);
  const shown = await sentencesOf(A, NOW);
  const cite = (...ids) => ids.map((id) => ({ edgeId: E[id].id, conceptId: E[id].child_id, path: E[id].graph_path, text: E[id].name }));
  const byKey = (o) => Object.fromEntries(Object.entries(o).sort());
  eq('3 each stands in its section, with its questions in its order', byKey(shown), byKey({
    newQuestions: { id: rows[0].id, text: FOUR[0].text, questions: cite('n3', 'n1', 'd1') },
    disagreements: { id: rows[1].id, text: FOUR[1].text, questions: cite('d1') },
    newAngles: { id: rows[2].id, text: FOUR[2].text, questions: cite('n2', 'n1') },
    firstAnswers: { id: rows[3].id, text: FOUR[3].text, questions: cite('o2', 'o1') },
  }));
  eq('3 another week has none: an empty object', await sentencesOf(A, ymd(weekBack(3))), {});
  const seen = {};
  for (const [who, t] of [['guest'], ['reader', reader.token], ['contributor', contrib.token], ['owner', owner.token], ['owner elsewhere', other.token], ['admin', admin.token]]) {
    const r = await changes(A, NOW, t);
    seen[who] = [r.data.canHideSentences, same(r.data.digest.sentences, shown)];
    check(`3 ${who}: never the basis`, !r.text.includes('basis') && !r.text.includes(rows[0].basis[0].hash) && !r.text.includes('hidden_at'));
  }
  eq('3 who may take one away; all see the same', seen, { guest: [false, true], reader: [false, true], contributor: [false, true], owner: [true, true], 'owner elsewhere': [false, true], admin: [true, true] });

  // The digest is a cached object: nobody may write into it.
  const digest = deepFreeze(await changeDigest.buildDigest(pool, { communityId: A.id, from: monday, to: weekBack(-1) }));
  eq('3 the cached digest is only read', [Object.keys(await loadSentences(pool, A.id, digest.lists)).length, 'sentences' in digest], [4, false]);

  // ── 4. Taking one away: codes
  const open = await mkCommunity('open', owner, 'open');
  const id = rows[1].id;
  eq('4 guest → 401', (await hide(A, id)).status, 401);
  for (const [who, u] of [['reader', reader], ['contributor', contrib], ['owner elsewhere', other]]) eq(`4 ${who}`, code(await hide(A, id, u.token)), [403, 'curated_owner_only']);
  eq('4 open community, owner and admin', [code(await hide(open, id, owner.token)), code(await hide(open, id, admin.token))], [[403, 'curated_only'], [403, 'curated_only']]);
  const B = await mkCommunity('another', owner);
  for (const x of ['0', '999999999', '99999999999999', 'abc', '-1', '1.5', `${id}x`]) eq(`4 sentence ${x}`, code(await hide(A, x, owner.token)), [404, 'sentence_not_found']);
  eq('4 a sentence of another community', code(await hide(B, id, owner.token)), [404, 'sentence_not_found']);
  eq('4 unknown community', (await hide({ id: 999999999 }, id, owner.token)).status, 404);
  eq('4 none of these hid anything', await sentencesOf(A, NOW), shown);

  // ── 5. What it rests on goes, and comes back
  const has = async (week = NOW) => Object.keys(await sentencesOf(A, week)).sort();
  const ALL = ['disagreements', 'firstAnswers', 'newAngles', 'newQuestions'];
  await del(owner, E.n1);
  eq('5 a cited question removed', await has(), ['disagreements', 'firstAnswers']);
  const whileGone = await runImport(A, owner, F);
  eq('5 imported meanwhile: left out and counted', [whileGone.data.counts.sentences, whileGone.data.counts.linksLeftOut, whileGone.data.lists.linksLeftOut.map((x) => [x.kind, x.section])], [2, 2, [['sentences', 'new_questions'], ['sentences', 'new_angles']]]);
  await bringBack(owner, E.n1);
  eq('5 brought back: both return', await has(), ALL);

  await editAnswer(owner, n3b, 'Corrected by an owner.');
  eq('5 one of two answers changed (not the one on the tile)', await has(), ['disagreements', 'firstAnswers', 'newAngles']);
  const corrected = clone(F); corrected.answers.find((x) => x.id === 'n3:p3b').comment = 'Corrected by an owner.';
  await must(runImport(A, owner, corrected));
  eq('5 the next file has the correction and the old sentence: it stays away', await has(), ['disagreements', 'firstAnswers', 'newAngles']);
  await editAnswer(owner, n3b, n3b.comment);
  eq('5 the old comment put back: it returns', await has(), ALL);
  await must(runImport(A, owner, F));

  const concept = await legal(admin, 'concept', E.d1.child_id);
  eq('5 a legal removal of a question', await has(), ['firstAnswers', 'newAngles']);
  await restoreLegal(admin, concept);
  eq('5 and its restore', await has(), ALL);
  const held = await legal(admin, 'web_link', n3b.id);
  eq('5 a legal removal of an answer', await has(), ['disagreements', 'firstAnswers', 'newAngles']);
  await restoreLegal(admin, held);
  eq('5 and its restore', await has(), ALL);

  await must(api('POST', `/concepts/${E.n2.child_id}/rename`, owner.token, { name: 'Question n2 in other words?' }));
  eq('5 a reworded question: the sentence stays, with the new wording', (await sentencesOf(A, NOW)).newAngles.questions[0].text, 'Question n2 in other words?');
  await addAnswer(owner, E.n2, 'https://example.org/91/hand', 'Another answer.');
  eq('5 a new answer beside the old one changes nothing', await has(), ALL);

  // ── 6. Taking away for good
  eq('6 the owner', (await hide(A, id, owner.token)).data, { hidden: true });
  const after = await changes(A, NOW, owner.token);
  check('6 it is gone, also for the owner, and its text is nowhere', !after.data.digest.sentences.disagreements && !after.text.includes(FOUR[1].text));
  eq('6 twice is fine', (await hide(A, id, owner.token)).status, 200);
  eq('6 the admin', (await hide(A, rows[3].id, admin.token)).status, 200);
  const h = await history(A); const ids = (await rowsOf(A)).map((r) => [r.id, r.position]);
  const lastChanged = (await must(changes(A, NOW))).lastChangedAt;
  const again = await must(runImport(A, owner, F));
  eq('6 the same file again: nothing changes, both stay away', [await has(), await history(A), (await rowsOf(A)).map((r) => [r.id, r.position]), again.counts.sentences], [['newAngles', 'newQuestions'], h, ids, 4]);
  eq('6 "last updated" does not move', (await must(changes(A, NOW))).lastChangedAt, lastChanged);
  await del(owner, E.d1); await must(runImport(A, owner, F)); await bringBack(owner, E.d1); await must(runImport(A, owner, F));
  eq('6 removed stays removed, also when its question was gone at an import', await has(), ['newAngles', 'newQuestions']);
  const newer = clone(F); newer.sentences[1].text = 'Sentence on disagreements, in new words.';
  await must(runImport(A, owner, newer));
  eq('6 a new wording is a new sentence', [(await sentencesOf(A, NOW)).disagreements.text, (await rowsOf(A)).length], ['Sentence on disagreements, in new words.', 4]);

  // ── 7. The file is the whole truth, and the order
  await must(runImport(A, owner, secondFile(undefined, null)));
  eq('7 a file without the field touches nothing', (await rowsOf(A)).length, 4);
  await must(runImport(A, owner, secondFile([], null)));
  eq('7 an empty list that is not in provides: the same', (await rowsOf(A)).length, 4);
  const empty = await must(runImport(A, owner, secondFile([])));
  eq('7 an empty list: all are gone', [empty.counts.sentences, (await rowsOf(A)).length, await has()], [0, 0, []]);
  const two = [S('new_questions', 'The first.', 'n1'), S('new_questions', 'The second.', 'n3')];
  await must(runImport(A, owner, secondFile(two)));
  eq('7 two for one section: the first', (await sentencesOf(A, NOW)).newQuestions.text, 'The first.');
  await must(runImport(A, owner, secondFile([two[1], two[0]])));
  eq('7 the order of the file counts, also for stored ones', (await sentencesOf(A, NOW)).newQuestions.text, 'The second.');
  await must(hide(A, (await sentencesOf(A, NOW)).newQuestions.id, owner.token));
  eq('7 the first one taken away: the next stands there', (await sentencesOf(A, NOW)).newQuestions.text, 'The first.');
  const dup = await must(runImport(A, owner, secondFile([two[0], two[0]])));
  eq('7 the same sentence twice in a file is one', [dup.counts.sentences, (await rowsOf(A)).length], [1, 1]);

  // No answer in the file, an answer that is not in Orca, a question of another week
  const odd = await must(runImport(A, owner, secondFile([S('new_questions', 'No answer.', 'n3', 'n4')])));
  eq('7 a cited question without an answer: left out and counted', [odd.counts.sentences, odd.counts.linksLeftOut, (await rowsOf(A)).length], [0, 1, 0]);
  await must(runImport(A, owner, secondFile([S('new_questions', 'Two questions.', 'n3', 'n2'), S('new_questions', 'Other week.', 'n1', 'old'), S('new_questions', 'An older question with a new answer.', 'old')])));
  await must(hide(A, (await sentencesOf(A, NOW)).newQuestions.id, owner.token));
  eq('7 a cited question of another week, or only a new answer to it: not shown', await has(), []);
  const noAnswer = secondFile([S('new_questions', 'Two questions.', 'n3', 'n2')]);
  noAnswer.answers = noAnswer.answers.filter((x) => x.question !== 'n2');
  const na = await must(runImport(A, owner, noAnswer));
  eq('7 the answer leaves the file: left out', [na.counts.sentences, na.counts.linksLeftOut, (await rowsOf(A))[0].position], [0, 1, null]);
  await must(runImport(A, owner, secondFile([S('new_questions', 'Two questions.', 'n3', 'n2')])));
  eq('7 and it is still removed when the answer is in the file again', [await has(), (await rowsOf(A))[0].position], [[], 0]);

  await must(runImport(A, owner, secondFile([S('new_questions', 'One question.', 'n1')])));
  await removeAnswer(owner, n1a);
  eq('7 its only answer removed', await has(), []);
  await must(runImport(A, owner, secondFile([S('new_questions', 'One question.', 'n1')])));
  await addAnswer(owner, E.n1, n1a.url, n1a.comment);
  eq('7 the same paper added again by hand is another answer: it stays away', await has(), []);
  const fresh = await must(runImport(A, owner, secondFile([S('new_questions', 'New, on a deleted answer.', 'n1')])));
  eq('7 a new sentence on an answer that an owner deleted: left out and counted', [fresh.counts.sentences, fresh.counts.linksLeftOut], [0, 1]);

  // ── 8. The download, a copy
  await must(runImport(A, owner, secondFile([])));
  const dl = async (f) => (await api('GET', `/communities/${A.slug}/changes/download?format=${f}`)).text;
  const d0 = [await dl('json'), await dl('csv')];
  await must(runImport(A, owner, secondFile([S('new_questions', 'In no download.', 'n3')])));
  eq('8 the sentence is on the page', (await sentencesOf(A, NOW)).newQuestions.text, 'In no download.');
  check('8 the download is the same, byte for byte', same(d0, [await dl('json'), await dl('csv')]) && !d0[0].includes('In no download.'));
  const copy = await must(api('POST', `/communities/${A.id}/copy`, reader.token, { name: 'P91 copy ' + uniq(), dryRun: false }));
  made.communities.push(copy.community.id);
  eq('8 a copy does not take them along', (await rowsOf(copy.community)).length, 0);
}

// ── The real graph, with this week's three sentences ──
async function trial(U) {
  const { owner, admin } = U;
  const C = await mkCommunity('real graph', owner);
  let t = Date.now();
  await must(runImport(C, owner, testFiles.graphDec20()));
  await backdate(C, 2);
  log(`T the graph of December 20: ${((Date.now() - t) / 1000).toFixed(0)} s`);
  const mark = await lastBatch(C);
  const base = testFiles.existingData();
  const F = { ...base, provides: [...base.provides, 'sentences'], sentences: SENTENCES };
  t = Date.now();
  const r = await must(runImport(C, owner, F));
  log(`T the second import, with the sentences: ${((Date.now() - t) / 1000).toFixed(0)} s, ` + JSON.stringify(r.counts));
  eq('T three sentences, none left out', [r.counts.sentences, r.counts.linksLeftOut], [3, 0]);

  const KEYS = { new_questions: 'newQuestions', disagreements: 'disagreements', new_angles: 'newAngles' };
  const want = {};
  for (const s of SENTENCES) want[KEYS[s.section]] = [s.text, s.questions.map((q) => F.questions.find((x) => x.id === q).text)];
  const got = async (week) => Object.fromEntries(Object.entries(await sentencesOf(C, week)).map(([k, v]) => [k, [v.text, v.questions.map((q) => q.text)]]));
  const sorted = (o) => Object.entries(o).sort();
  const all = async (name, week) => eq(name, sorted(await got(week)), sorted(want));
  await all('T each on its own tile with its own questions, in the week of the second import', NOW);
  eq('T not in the week of the first', await got(ymd(weekBack(2))), {});
  for (const [k, v] of Object.entries(await sentencesOf(C, NOW))) log(`T ${NOW} ${k}: "${v.text}"\n${v.questions.map((q) => `        - ${q.text}`).join('\n')}`);

  // The file with the sentences comes in a later week
  await must(runImport(C, owner, { ...F, sentences: [] }));
  await backdate(C, 1, mark);
  const WEEK = ymd(weekBack(1));
  eq('T without sentences: none', await got(WEEK), {});
  await must(runImport(C, owner, F));
  await all('T imported a week later: in the week of the questions', WEEK);
  // Read here and not from the server, which keeps a week's digest for up to a minute: the
  // dates were moved underneath it by this test.
  const thisWeek = await changeDigest.buildDigest(pool, { communityId: C.id, from: monday, to: weekBack(-1) });
  eq('T and not in this week', await loadSentences(pool, C.id, thisWeek.lists), {});

  const E = {}; for (const q of SENTENCES.flatMap((s) => s.questions)) E[q] = await edgeOf(C, q);
  const keys = async () => Object.keys(await sentencesOf(C, WEEK)).sort();
  const ALL = ['disagreements', 'newAngles', 'newQuestions'];
  await del(owner, E.c2183);
  eq('T c2183 removed', await keys(), ['disagreements', 'newAngles']);
  await bringBack(owner, E.c2183);
  eq('T and brought back', await keys(), ALL);
  const a2169 = F.answers.find((a) => a.question === 'c2169');
  const l2169 = await linkOf(C, a2169.id);
  await editAnswer(owner, l2169, 'Yes. The dictionary found building blocks that no single neuron showed.');
  eq('T an owner corrects the answer of c2169', await keys(), ['newAngles', 'newQuestions']);
  const F2 = clone(F); F2.answers.find((a) => a.id === a2169.id).comment = 'Yes. The dictionary found building blocks that no single neuron showed.';
  const r2 = await must(runImport(C, owner, F2));
  eq('T the next file carries the correction and the old sentence', [await keys(), r2.counts.conflicts], [['newAngles', 'newQuestions'], 0]);
  await editAnswer(owner, l2169, l2169.comment);
  eq('T the old answer put back', await keys(), ALL);
  const rem = await legal(admin, 'concept', E.c2205.child_id);
  eq('T a legal removal of c2205', await keys(), ['disagreements', 'newQuestions']);
  await restoreLegal(admin, rem);
  eq('T and its restore', await keys(), ALL);
  await removeAnswer(owner, await linkOf(C, F.answers.find((a) => a.question === 'c2226').id));
  eq('T the only answer of c2226 removed', await keys(), ['disagreements', 'newAngles']);
  t = Date.now(); await changes(C, WEEK); const t1 = Date.now() - t;
  log(`T the page of that week, read again: ${t1} ms`);
}

async function cleanUp() {
  await pool.query('DELETE FROM legal_removals WHERE id = ANY($1::int[])', [made.removals]).catch((e) => console.error('cleanup', e.message));
  for (const id of [...made.communities].reverse()) {
    await pool.query('DELETE FROM concepts WHERE community_id = $1', [id]).catch((e) => console.error('cleanup', e.message));
    await pool.query('DELETE FROM communities WHERE id = $1', [id]).catch((e) => console.error('cleanup', e.message));
  }
  for (const id of made.users) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch((e) => console.error('cleanup', e.message));
  eq('the sentences go with their community', (await sql('SELECT COUNT(*)::int n FROM import_sentences WHERE community_id = ANY($1::int[])', [made.communities]))[0].n, 0);
}

function portOpen(port) {
  return new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
}

async function main() {
  if (await portOpen(PORT)) throw new Error(`port ${PORT} is in use`);
  let server;
  try {
    pure();
    const U = { owner: await mkUser('owner'), reader: await mkUser('reader'), contrib: await mkUser('contrib'), other: await mkUser('other'), admin: await mkUser('admin') };
    await mkCommunity('elsewhere', U.other);
    server = spawn(process.execPath, ['phase90-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT), ADMIN_USER_ID: String(U.admin.id) }, stdio: ['ignore', 'ignore', 'pipe'] });
    server.stderr.on('data', (b) => process.stderr.write(b));
    for (let i = 0; !(await portOpen(PORT)); i++) { if (i > 60) throw new Error('server did not start'); await new Promise((r) => setTimeout(r, 300)); }
    if (process.env.SKIP_SMALL) log('part 1 was skipped'); else await small(U);
    console.log(`part 1 done: ${passed} passed, ${failed} failed`);
    if (process.env.SKIP_TRIAL) log('part 2 (the real graph) was skipped'); else await trial(U);
  } catch (e) {
    check('the run came to its end', false, e.stack);
  } finally {
    await cleanUp();
    if (server) server.kill();
    await pool.end();
    fs.writeFileSync(path.join(__dirname, 'test-results-phase91.md'), `# Phase 91 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exitCode = failed ? 1 : 0;
  }
}
main();
