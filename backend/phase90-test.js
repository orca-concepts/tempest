// Phase 90 tests: what people changed, for the next run.
//   90a  GET /api/communities/:slug/edits?source=
//   90b  the import field `orca`, and "No longer in the source"
// Spawns its OWN backend (phase90-launch.js) on PORT 5190 against the local dev database,
// builds throwaway users and communities, and removes them again. Part 1 is a small
// community for every rule; part 2 is the trial with the real graph, which reads
// ../question-extraction/runs/mechinterp-decomposition/orca-import.json (never writes it).
// Local only: refuses to run when DATABASE_URL is set.
// Re-run: node phase90-test.js   (SKIP_TRIAL=1 leaves out part 2, which takes minutes)
require('dotenv').config();
if (process.env.DATABASE_URL) { console.error('Refusing to run: DATABASE_URL is set.'); process.exit(1); }
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const pool = require('./src/config/database');
const { readOwnerEdits } = require('./src/utils/ownerEdits');

const PORT = 5190;
const BASE = `http://127.0.0.1:${PORT}/api`;
const REAL = path.join(__dirname, '..', '..', 'question-extraction', 'runs', 'mechinterp-decomposition', 'orca-import.json');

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
  return { status: res.status, data, text, headers: res.headers };
}
const sql = async (q, p) => (await pool.query(q, p)).rows;

const made = { communities: [], users: [], removals: [] };
let n = 0;
const uniq = () => `${Date.now()}-${n++}`;
async function mkUser(name) {
  const u = `p90${name}${uniq()}`;
  const r = (await sql(`INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at) VALUES ($1, $2, 'x', $3, now()) RETURNING id, username`,
    [u, u + '@test.local', `0090-${String(Date.now()).slice(-8, -4)}-${String(Date.now()).slice(-4)}-${String(1000 + n)}`]))[0];
  made.users.push(r.id);
  return { ...r, token: jwt.sign({ userId: r.id }, process.env.JWT_SECRET) };
}
async function mkCommunity(name, owner, mode = 'curated') {
  const u = uniq();
  const r = (await sql(`INSERT INTO communities (name, slug, mode) VALUES ($1, $2, $3) RETURNING id, slug`, [`P90 ${name} ${u}`, 'p90-' + u, mode]))[0];
  made.communities.push(r.id);
  await sql(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, true)`, [r.id, owner.id]);
  return r;
}
async function copyOf(c, user) {
  const r = await api('POST', `/communities/${c.id}/copy`, user.token, { name: 'P90 copy ' + uniq(), dryRun: false });
  if (!r.data || !r.data.community) throw new Error('copy failed: ' + r.text);
  made.communities.push(r.data.community.id);
  return r.data.community;
}
const edits = (c, source, token) => api('GET', `/communities/${c.slug}/edits?source=${encodeURIComponent(source)}`, token);
const runImport = (c, owner, file, dryRun = false, removeIds = []) => api('POST', `/communities/${c.id}/import`, owner.token, { file, dryRun, removeIds });
async function edgeOf(c, ext, source) {
  return (await sql(`SELECT e.*, k.name FROM import_map m JOIN import_sources s ON s.id = m.source_id JOIN edges e ON e.id = m.edge_id JOIN concepts k ON k.id = e.child_id
    WHERE s.community_id = $1 AND m.kind = 'question' AND m.external_id = $2 AND ($3::text IS NULL OR s.source_key = $3)`, [c.id, ext, source || null]))[0];
}
async function linkOf(c, ext) {
  return (await sql(`SELECT cl.* FROM import_map m JOIN import_sources s ON s.id = m.source_id JOIN concept_links cl ON cl.id = m.link_id
    WHERE s.community_id = $1 AND m.kind = 'answer' AND m.external_id = $2`, [c.id, ext]))[0];
}
const edgesNamed = (c, name) => sql(`SELECT e.* FROM edges e JOIN concepts k ON k.id = e.child_id WHERE k.community_id = $1 AND k.name = $2 ORDER BY e.id`, [c.id, name]);
async function addChild(user, c, parentEdge, name) {
  const r = await api('POST', '/concepts/child', user.token, { name, parentId: parentEdge.child_id, path: parentEdge.graph_path.join(",") });
  if (r.status >= 300) throw new Error(`add child: ${r.status} ${r.text}`);
  return (await edgesNamed(c, name)).pop();
}
async function must(p) { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${r.text}`); return r.data; }
const del = (user, edge) => must(api('POST', `/concepts/edges/${edge.id}/delete`, user.token, {}));
const rename = (user, edge, name) => must(api('POST', `/concepts/${edge.child_id}/rename`, user.token, { name }));
const group = (user, edges, name) => must(api('POST', '/concepts/group-under-new-parent', user.token, { selectedEdgeIds: edges.map((e) => e.id), name }));
const moveInto = (user, edges, target) => must(api('POST', '/concepts/move-into-sibling', user.token, { selectedEdgeIds: edges.map((e) => e.id), targetEdgeId: target.id }));
const addAnswer = async (user, edge, url, title, comment, publishedOn) =>
  (await must(api('POST', '/votes/web-links/add', user.token, { edgeId: edge.id, url, title, comment, publishedOn, publisher: 'arXiv' }))).webLink;
const editAnswer = (user, link, body) => must(api('POST', `/votes/web-links/${link.id}/edit`, user.token, body));
const removeAnswer = (user, link) => must(api('POST', '/votes/web-links/remove', user.token, { linkId: link.id }));
async function legal(admin, target_type, target_id) {
  const r = await must(api('POST', '/admin/legal-removal', admin.token, { target_type, target_id, removal_reason: 'court_order' }));
  const row = (await sql(`SELECT id FROM legal_removals WHERE target_type = $1 AND target_id = $2 ORDER BY id DESC LIMIT 1`, [target_type, target_id]))[0];
  made.removals.push(row.id);
  return { id: row.id, r };
}
const restoreLegal = (admin, removal) => must(api('POST', `/admin/legal/removals/${removal.id}/restore`, admin.token, {}));
const historyCount = async (c) => (await sql(`SELECT COUNT(*)::int b, (SELECT COUNT(*)::int FROM change_events WHERE community_id = $1) e FROM change_batches WHERE community_id = $1`, [c.id]))[0];
const EMPTY = { questions: { reworded: [], moved: [], removed: [], added: [] }, answers: { edited: [], removed: [], added: [] } };
const listsOf = (d) => ({ questions: d.questions, answers: d.answers });
const sizes = (d) => ({
  reworded: d.questions.reworded.length, moved: d.questions.moved.length, removed: d.questions.removed.length, added: d.questions.added.length,
  aEdited: d.answers.edited.length, aRemoved: d.answers.removed.length, aAdded: d.answers.added.length,
});
const names = (arr) => arr.map((x) => (x.id !== undefined ? x.id : '#' + x.orca)).sort();

// r ─ a ─ a1, a2 (a2 ─ a21)
//   ─ b ─ b1
//   ─ d
function smallFile(key = 'p90:small') {
  const q = (id, parent) => ({ id, parent, text: `Question ${id} of ${key}?` });
  const a = (question, paper) => ({ id: `${question}:${paper}`, question, url: `https://example.org/${paper}`, title: `Paper ${paper}`, published_on: '2026-03-04', publisher: 'arXiv', comment: `Answer of ${paper}.` });
  return {
    format: 'orca-import/1',
    source: { key, export_id: 'export-1', update_number: 7 },
    questions: [q('r', null), q('a', 'r'), q('a1', 'a'), q('a2', 'a'), q('a21', 'a2'), q('b', 'r'), q('b1', 'b'), q('d', 'r')],
    answers: [a('a1', 'p1'), a('a1', 'p2'), a('a21', 'p3'), a('b1', 'p4'), a('d', 'p5')],
  };
}

async function small(U) {
  const { owner, reader, contrib, other, admin } = U;
  const KEY = 'p90:small';

  // ── 1. Codes, and who may read
  const open = await mkCommunity('open', owner, 'open');
  const A = await mkCommunity('main', owner);
  await sql(`INSERT INTO community_contributors (community_id, user_id) VALUES ($1, $2)`, [A.id, contrib.id]);
  const code = (r) => [r.status, r.data && r.data.code];
  eq('1 source missing → 400 invalid_source', code(await api('GET', `/communities/${A.slug}/edits`)), [400, 'invalid_source']);
  eq('1 source empty → 400 invalid_source', code(await edits(A, '  ')), [400, 'invalid_source']);
  eq('1 source given twice → 400 invalid_source', code(await api('GET', `/communities/${A.slug}/edits?source=a&source=b`)), [400, 'invalid_source']);
  eq('1 source of 256 characters → 400 invalid_source', code(await edits(A, 'x'.repeat(256))), [400, 'invalid_source']);
  eq('1 source of 255 characters is fine (404 no_import)', code(await edits(A, 'x'.repeat(255))), [404, 'no_import']);
  const unknown = await edits({ slug: 'p90-no-such-community' }, KEY);
  check('1 unknown community → 404 without a code', unknown.status === 404 && unknown.data && unknown.data.code === undefined, unknown.text);
  eq('1 open community → 404 curated_only', code(await edits(open, KEY)), [404, 'curated_only']);
  eq('1 nothing imported → 404 no_import', code(await edits(A, KEY)), [404, 'no_import']);

  const F = smallFile();
  const dry0 = await runImport(A, owner, F, true);
  check('1 a dry run leaves no source behind', dry0.status === 200 && (await edits(A, KEY)).status === 404);
  const imp = await runImport(A, owner, F);
  check('1 first import', imp.status === 200 && imp.data.counts.newQuestions === 8 && imp.data.counts.newAnswers === 5, imp.text);
  check('1 a file without the field gets no `connected` at all', !('connected' in imp.data.counts) && !('connected' in dry0.data.counts));

  const g = await edits(A, KEY);
  const today = (await sql(`SELECT to_char(now(), 'YYYY-MM-DD') d`))[0].d;
  eq('1 right after the import: the whole answer', g.data, { format: 'orca-edits/1', source_key: KEY, last_import: { export_id: 'export-1', update_number: 7, imported_on: today }, ...EMPTY });
  check('1 goes through choicesLimiter', g.headers.get('x-test-limiter') === 'choices');
  check('1 the slug is not case-sensitive', (await edits({ slug: A.slug.toUpperCase() }, KEY)).status === 200);
  check('1 GET /:slug still works', (await api('GET', `/communities/${A.slug}`)).data.id === A.id || (await api('GET', `/communities/${A.slug}`)).status === 200);

  // ── 2. Every kind of change
  const E = {}; for (const q of F.questions) E[q.id] = await edgeOf(A, q.id);
  await rename(owner, E.r, 'The top question, reworded?');
  const grp = await group(owner, [E.a1, E.a2], 'A group made by hand?');
  await moveInto(owner, [E.d], E.b);
  const byContrib = await addChild(contrib, A, E.b, 'Added by a contributor?');
  const cLink = await addAnswer(contrib, byContrib, 'https://example.org/c1', 'Contributed paper', 'Yes.', '2026-05-06');
  const gone = await addChild(owner, A, E.b, 'Added and removed by hand?');
  await del(owner, gone);
  await del(owner, E.b1);
  await editAnswer(owner, await linkOf(A, 'a1:p1'), { comment: 'Corrected by hand.' });
  await removeAnswer(owner, await linkOf(A, 'a1:p2'));
  const onOld = await addAnswer(owner, E.a, 'https://example.org/h1', 'Hand paper', 'Partly.', '2026-06-07');

  let e = (await edits(A, KEY)).data;
  eq('2 reworded', e.questions.reworded, [{ id: 'r', text: 'The top question, reworded?' }]);
  eq('2 moved: under a question added by hand, and into a known one; what stands beneath is not listed',
    [...e.questions.moved].sort((x, y) => x.id.localeCompare(y.id)),
    [{ id: 'a1', parent: { orca: grp.newEdgeId } }, { id: 'a2', parent: { orca: grp.newEdgeId } }, { id: 'd', parent: { id: 'b' } }]);
  eq('2 removed: an imported one by id, one added by hand by number', names(e.questions.removed), ['#' + gone.id, 'b1'].sort());
  eq('2 added: group and contributor’s question', [...e.questions.added].sort((x, y) => x.text.localeCompare(y.text)),
    [{ orca: grp.newEdgeId, text: 'A group made by hand?', parent: { id: 'a' } }, { orca: byContrib.id, text: 'Added by a contributor?', parent: { id: 'b' } }]);
  eq('2 answer edited', e.answers.edited, [{ id: 'a1:p1', question: { id: 'a1' }, url: 'https://example.org/p1', title: 'Paper p1', published_on: '2026-03-04', publisher: 'arXiv', text: 'Corrected by hand.' }]);
  eq('2 answer removed; the one that went with b1 is not listed', e.answers.removed, [{ id: 'a1:p2' }]);
  eq('2 answers added', e.answers.added, [
    { orca: cLink.id, question: { orca: byContrib.id }, url: 'https://example.org/c1', title: 'Contributed paper', published_on: '2026-05-06', publisher: 'arXiv', text: 'Yes.' },
    { orca: onOld.id, question: { id: 'a' }, url: 'https://example.org/h1', title: 'Hand paper', published_on: '2026-06-07', publisher: 'arXiv', text: 'Partly.' }]);

  const asGuest = (await edits(A, KEY)).text;
  for (const [who, u] of [['reader', reader], ['contributor', contrib], ['owner', owner], ['an owner elsewhere', other]]) {
    check(`2 ${who} gets what a guest gets`, (await edits(A, KEY, u.token)).text === asGuest);
  }
  const secrets = [owner.username, contrib.username, 'Added and removed by hand?', F.questions.find((q) => q.id === 'b1').text, 'Question r of', 'Answer of p1.', 'Paper p2', 'Paper p4', 'deleted', 'legal', 'role'];
  for (const s of secrets) check(`2 never in the answer: ${s.replace(/p90\w+?\d.*/, 'a user name')}`, !asGuest.includes(s));
  const allowed = new Set(['format', 'source_key', 'last_import', 'export_id', 'update_number', 'imported_on', 'questions', 'answers', 'reworded', 'moved', 'removed', 'added', 'edited', 'id', 'orca', 'text', 'parent', 'question', 'url', 'title', 'published_on', 'publisher']);
  const keys = new Set(); JSON.parse(asGuest, (k, v) => { if (k && !/^\d+$/.test(k)) keys.add(k); return v; });
  eq('2 only the fields of the format', [...keys].filter((k) => !allowed.has(k)), []);

  // Publisher alone, and a change that is undone
  const p3 = await linkOf(A, 'a21:p3');
  await editAnswer(owner, p3, { publisher: 'A journal' });
  check('2 publisher alone is not "edited" (the importer’s hash)', !(await edits(A, KEY)).data.answers.edited.some((x) => x.id === 'a21:p3'));
  for (const [field, val] of [['title', 'Other title'], ['publishedOn', '2026-03-05'], ['url', 'https://example.org/other']]) {
    const before = await linkOf(A, 'a21:p3');
    await editAnswer(owner, p3, { [field]: val });
    check(`2 ${field} makes it edited`, (await edits(A, KEY)).data.answers.edited.some((x) => x.id === 'a21:p3'));
    await editAnswer(owner, p3, { title: before.title, publishedOn: '2026-03-04', url: before.url });
    check(`2 ${field} put back: gone from the list`, !(await edits(A, KEY)).data.answers.edited.some((x) => x.id === 'a21:p3'));
  }

  // To the top level: ungroup at the root
  const T = await mkCommunity('top', owner);
  await must(runImport(T, owner, F));
  await must(api('POST', `/concepts/edges/${(await edgeOf(T, 'r')).id}/ungroup`, owner.token, {}));
  e = (await edits(T, KEY)).data;
  eq('2 moved to the top level: parent null', e.questions.moved, [{ id: 'a', parent: null }, { id: 'b', parent: null }, { id: 'd', parent: null }]);
  eq('2 and the dissolved question is removed', e.questions.removed, [{ id: 'r' }]);
  // and a top-level question under a new one
  await group(owner, [await edgeOf(T, 'a')], 'New top?');
  e = (await edits(T, KEY)).data;
  check('2 an added top-level question has parent null', e.questions.added.length === 1 && e.questions.added[0].parent === null, JSON.stringify(e.questions.added));

  // A whole branch removed, then an answer removed earlier on it
  const B = await mkCommunity('branch', owner);
  await must(runImport(B, owner, F));
  await removeAnswer(owner, await linkOf(B, 'a1:p2'));
  eq('2 an answer removed on a question that stands', (await edits(B, KEY)).data.answers.removed, [{ id: 'a1:p2' }]);
  await del(owner, await edgeOf(B, 'a'));
  e = (await edits(B, KEY)).data;
  eq('2 a branch: all beneath it are listed', names(e.questions.removed), ['a', 'a1', 'a2', 'a21']);
  eq('2 (App chat) an answer without a row is left out when its question is removed', e.answers.removed, []);
  await addChild(owner, B, await edgeOf(B, 'r'), F.questions.find((q) => q.id === 'a').text);
  eq('2 added again by its wording: off the list', names((await edits(B, KEY)).data.questions.removed), ['a1', 'a2', 'a21']);
  await sql(`DELETE FROM edges WHERE id = $1`, [(await edgeOf(B, 'a21')).id]);
  eq('2 a row that is gone for good is still listed by id', names((await edits(B, KEY)).data.questions.removed), ['a1', 'a2', 'a21']);

  // ── 3. Legal holds
  const L = await mkCommunity('legal', owner);
  await must(runImport(L, owner, F));
  const lp5 = await linkOf(L, 'd:p5');
  const handL = await addChild(owner, L, await edgeOf(L, 'b'), 'Hand question to be held?');
  const handA = await addAnswer(owner, await edgeOf(L, 'b'), 'https://example.org/held', 'Hand answer to be held', 'Held text.', '2026-01-01');
  const rA = await legal(admin, 'web_link', lp5.id);
  const rHA = await legal(admin, 'web_link', handA.id);
  const rH = await legal(admin, 'concept', handL.child_id);
  const rQ = await legal(admin, 'concept', (await edgeOf(L, 'a')).child_id); // a1, a2, a21 stand beneath it
  const lr = await edits(L, KEY, owner.token);
  eq('3 held questions and all beneath them are removed', names(lr.data.questions.removed), ['#' + handL.id, 'a', 'a1', 'a2', 'a21'].sort());
  eq('3 nothing beneath a held question counts as moved', lr.data.questions.moved, []);
  eq('3 the held answer is removed; those beneath the held question are not listed; a held one added by hand says nothing',
    lr.data.answers, { edited: [], removed: [{ id: 'd:p5' }], added: [] });
  for (const t of ['Hand question to be held?', 'Hand answer to be held', 'Held text.', 'Paper p5', 'Question a of', 'Question a1 of', 'Question a21 of']) check(`3 no text of what is held: ${t}`, !lr.text.includes(t));
  // the file leaves out what was removed: the preview says nothing
  const FL = clone(F);
  FL.questions = FL.questions.filter((q) => !['a', 'a1', 'a2', 'a21'].includes(q.id));
  FL.answers = FL.answers.filter((x) => x.question === 'b1');
  const lp = await runImport(L, owner, FL, true);
  eq('3 held and left out of the file: not "No longer in the source"', [lp.data.lists.notInSource, lp.data.counts.notInSource], [[], 0]);
  check('3 and no held text in the preview', !lp.text.includes('Question a of') && !lp.text.includes('Paper p5'));
  for (const r of [rQ, rH, rHA, rA]) await restoreLegal(admin, r);
  e = (await edits(L, KEY)).data;
  eq('3 after the restore only the two added ones are left', [sizes(e), names(e.questions.added), names(e.answers.added)],
    [{ reworded: 0, moved: 0, removed: 0, added: 1, aEdited: 0, aRemoved: 0, aAdded: 1 }, ['#' + handL.id], ['#' + handA.id]]);
  const rE = await legal(admin, 'edge', (await edgeOf(L, 'b1')).id);
  eq('3 a held placement (edge) is removed too', names((await edits(L, KEY)).data.questions.removed), ['b1']);
  await restoreLegal(admin, rE);

  // ── 4. A second source in the same community
  const S = await mkCommunity('two sources', owner);
  await must(runImport(S, owner, F));
  const F2 = smallFile('p90:second');
  F2.questions = F2.questions.slice(0, 2); F2.answers = [];
  await must(runImport(S, owner, F2));
  const s1 = (await edits(S, KEY)).data; const s2 = (await edits(S, 'p90:second')).data;
  const s2r = await edgeOf(S, 'r', 'p90:second'); const s2a = await edgeOf(S, 'a', 'p90:second');
  eq('4 for the first source, what the second brought is added', s1.questions,
    { reworded: [], moved: [], removed: [], added: [{ orca: s2r.id, text: F2.questions[0].text, parent: null }, { orca: s2a.id, text: F2.questions[1].text, parent: { orca: s2r.id } }] });
  eq('4 for the second, what the first brought is added', [sizes(s2).added, sizes(s2).aAdded, sizes(s2).removed, sizes(s2).moved], [8, 5, 0, 0]);
  check('4 each answer names its own source', s1.source_key === KEY && s2.source_key === 'p90:second');

  // ── 5. A copy
  const C = await copyOf(A, reader);
  const orig = (await edits(A, KEY)).data; const cp = (await edits(C, KEY)).data;
  check('5 (App chat) last_import is null in a copy, and that is a 200', cp && cp.last_import === null, JSON.stringify(cp && cp.last_import));
  eq('5 removed questions: those of the source (what was added by hand and removed is not copied)', names(cp.questions.removed), ['b1']);
  eq('5 (App chat) removed answers are the same as in the original', names(cp.answers.removed), names(orig.answers.removed));
  eq('5 reworded, moved and edited are the same', [cp.questions.reworded, names(cp.questions.moved), cp.answers.edited.map((x) => x.id)], [orig.questions.reworded, names(orig.questions.moved), orig.answers.edited.map((x) => x.id)]);
  eq('5 added ones have the copy’s own numbers', [cp.questions.added.map((q) => q.text).sort(), cp.questions.added.some((q) => orig.questions.added.some((o) => o.orca === q.orca))], [orig.questions.added.map((q) => q.text).sort(), false]);
  check('5 no text of what was removed', !JSON.stringify(cp).includes('Question b1 of'));

  // ── 6. The field `orca`: validation
  const bad = async (v, twice) => {
    const f = clone(F); f.questions[1].orca = v; if (twice) f.questions[2].orca = v;
    const r = await runImport(A, owner, f, true);
    return [r.status, r.data && r.data.code, r.data && r.data.invalid && r.data.invalid.map((x) => x.id)];
  };
  for (const v of ['12', 1.5, 0, -1, true, 99999999999, 2147483648, '', [], {}, false]) eq(`6 orca ${JSON.stringify(v)} → 400 invalid_import`, await bad(v), [400, 'invalid_import', ['a']]);
  eq('6 the same number twice → 400 invalid_import', await bad(byContrib.id, true), [400, 'invalid_import', ['a1']]);
  check('6 null is none', (await bad(null))[0] === 200);
  check('6 2147483647 is allowed (and, unknown here, ignored)', (await bad(2147483647))[0] === 200);

  // ── 7. The file that a tool makes from the changes of step 2
  const make = () => {
    const f = clone(F); f.source = { key: KEY, export_id: 'export-2', previous_export_id: 'export-1', update_number: 8 };
    f.questions = f.questions.filter((q) => q.id !== 'b1');
    const Q = (id) => f.questions.find((q) => q.id === id);
    Q('r').text = 'The top question, reworded?'; Q('d').parent = 'b'; Q('a1').parent = 'g'; Q('a2').parent = 'g';
    f.questions.push({ id: 'g', parent: 'a', text: 'A group made by hand?', orca: grp.newEdgeId });
    f.questions.push({ id: 'h', parent: 'b', text: 'Added by a contributor?', orca: byContrib.id });
    f.questions.push({ id: 'new', parent: 'g', text: 'A new question under the group?' });
    f.answers = f.answers.filter((x) => !['a1:p2', 'b1:p4'].includes(x.id));
    f.answers.find((x) => x.id === 'a1:p1').comment = 'Corrected by hand.';
    f.answers.push({ id: 'new:n1', question: 'new', url: 'https://example.org/n1', title: 'New 1', published_on: '2026-12-30', comment: 'New.' });
    f.answers.push({ id: 'h:n2', question: 'h', url: 'https://example.org/n2', title: 'New 2', published_on: '2026-12-31', comment: 'New too.' });
    return f;
  };
  const F3 = make();
  await rename(owner, byContrib, 'Reworded while the run was going on?');
  const pv = await runImport(A, owner, F3, true);
  const pick = (c) => ({ q: c.newQuestions, a: c.newAnswers, renamed: c.renamed, moved: c.moved, changed: c.answersChanged, kept: c.versionsKept, connected: c.connected, conflicts: c.conflicts, gone: c.notInSource });
  eq('7 the preview', pick(pv.data.counts), { q: 1, a: 2, renamed: 0, moved: 0, changed: 0, kept: 1, connected: 2, conflicts: 0, gone: 0 });
  eq('7 the version kept is the new wording', pv.data.lists.versionsKept.map((x) => [x.id, x.text]), [['h', 'Reworded while the run was going on?']]);
  check('7 a preview stores nothing', same((await edits(A, KEY)).data.questions.added.length, 2));
  const h0 = await historyCount(A);
  const real = await runImport(A, owner, F3);
  eq('7 the import says the same', real.data.counts, pv.data.counts);
  const h1 = await historyCount(A);
  eq('7 the history has one batch with the question and its two answers', [h1.b - h0.b, h1.e - h0.e], [1, 3]);
  check('7 nothing stands there twice', (await edgesNamed(A, 'A group made by hand?')).length === 1 && (await edgesNamed(A, 'Added by a contributor?')).length === 0 && (await edgesNamed(A, 'Reworded while the run was going on?')).length === 1);
  check('7 the contributor is still the one who added it', (await sql('SELECT created_by FROM edges WHERE id = $1', [byContrib.id]))[0].created_by === contrib.id);
  const again = await runImport(A, owner, F3);
  const h2 = await historyCount(A);
  check('7 the same file again changes nothing', same(h1, h2) && again.data.counts.newQuestions === 0 && again.data.counts.newAnswers === 0 && !('connected' in again.data.counts) && again.data.counts.conflicts === 0, JSON.stringify(again.data.counts));
  e = (await edits(A, KEY)).data;
  eq('7 afterwards only what is still different', [e.questions.reworded, e.questions.moved, names(e.questions.removed), e.questions.added, e.answers.edited, names(e.answers.removed), names(e.answers.added)],
    [[{ id: 'h', text: 'Reworded while the run was going on?' }], [], ['#' + gone.id, 'b1'].sort(), [], [], ['a1:p2'], ['#' + cLink.id, '#' + onOld.id].sort()]);
  eq('7 an added answer now names its question by id', e.answers.added.find((x) => x.orca === cLink.id).question, { id: 'h' });

  // (App chat) the two added answers in the file as well
  const F4 = clone(F3);
  F4.answers.push({ id: 'h:c1', question: 'h', url: 'https://example.org/c1', title: 'Contributed paper', published_on: '2026-05-06', comment: 'Yes.' });
  F4.answers.push({ id: 'a:h1', question: 'a', url: 'https://example.org/h1', title: 'Hand paper', published_on: '2026-06-07', comment: 'Other words.' });
  const r4 = await runImport(A, owner, F4);
  check('7 added answers are connected, not doubled', r4.data.counts.newAnswers === 0 && r4.data.lists.versionsKept.filter((x) => x.reason.startsWith('already added in Orca')).length === 2, JSON.stringify(r4.data.lists.versionsKept));
  e = (await edits(A, KEY)).data;
  eq('7 and leave the list (the one with other words in the file is now "edited")', [e.answers.added, e.answers.edited.map((x) => [x.id, x.text])], [[], [['a:h1', 'Partly.']]]);

  // ── 8. What happens to an added question while the run is going on
  const fresh = async (name) => { const c = await mkCommunity(name, owner); await must(runImport(c, owner, F)); return c; };
  const withOrca = (edge, extra = {}) => { const f = clone(F); f.questions.push({ id: 'h', parent: 'b', text: 'By hand?', orca: edge.id, ...extra }); return f; };
  {
    const c = await fresh('removed meanwhile'); const x = await addChild(owner, c, await edgeOf(c, 'b'), 'By hand?');
    const f = withOrca(x); f.answers.push({ id: 'h:n', question: 'h', url: 'https://example.org/n', title: 'N', published_on: '2026-12-30' });
    await del(owner, x);
    const r = await runImport(c, owner, f);
    check('8 removed meanwhile: stays removed, connected, no conflict of its own', r.data.counts.connected === 1 && r.data.counts.newQuestions === 0 && r.data.lists.versionsKept.some((v) => v.id === 'h') && !r.data.lists.conflicts.some((v) => v.id === 'h') && (await sql('SELECT deleted_at FROM edges WHERE id = $1', [x.id]))[0].deleted_at !== null, r.text);
    eq('8 then it is in the list by its id', (await edits(c, KEY)).data.questions.removed, [{ id: 'h' }]);
  }
  {
    const c = await fresh('moved meanwhile'); const x = await addChild(owner, c, await edgeOf(c, 'r'), 'By hand?');
    const f = withOrca(x, { parent: 'r' });
    await moveInto(owner, [x], await edgeOf(c, 'd'));
    const r = await runImport(c, owner, f);
    check('8 moved meanwhile: the person’s place stays', r.data.counts.connected === 1 && r.data.counts.versionsKept === 1 && r.data.counts.moved === 0 && r.data.counts.conflicts === 0, r.text);
    eq('8 and it stays in the list', (await edits(c, KEY)).data.questions.moved, [{ id: 'h', parent: { id: 'd' } }]);
    const f2 = clone(f); f2.questions.find((q) => q.id === 'h').parent = 'd'; f2.questions.find((q) => q.id === 'h').text = 'By hand, in the tool’s words?';
    const r2 = await runImport(c, owner, f2);
    check('8 once connected, a later file can reword it like any other', r2.data.counts.renamed === 1 && r2.data.counts.conflicts === 0, r2.text);
    eq('8 then nothing is different', listsOf((await edits(c, KEY)).data), EMPTY);
  }
  {
    // a number from another community, one that is taken, one that does not exist
    const c = await fresh('foreign'); const x = await addChild(owner, c, await edgeOf(c, 'b'), 'By hand?');
    const f = clone(F); f.questions.push({ id: 'h', parent: 'b', text: 'By hand?', orca: byContrib.id });
    const r = await runImport(c, owner, f);
    check('8 a number from another community is ignored; matched by text', !('connected' in r.data.counts) && (await edgesNamed(c, 'By hand?')).length === 1 && (await edgeOf(c, 'h')).id === x.id, r.text);
    eq('8 the other community is untouched', (await sql('SELECT COUNT(*)::int n FROM import_map WHERE edge_id = $1', [byContrib.id]))[0].n, 1);
    const taken = clone(f); taken.questions.push({ id: 'k', parent: 'b', text: 'Something else?', orca: x.id });
    delete taken.questions.find((q) => q.id === 'h').orca;
    const r2 = await runImport(c, owner, taken);
    check('8 a taken number is ignored', !('connected' in r2.data.counts) && r2.data.counts.newQuestions === 1 && (await edgeOf(c, 'k')).id !== x.id && (await edgeOf(c, 'h')).id === x.id, r2.text);
    const nope = clone(taken); nope.questions.push({ id: 'm', parent: 'b', text: 'Number nobody has?', orca: 2147483647 });
    const r3 = await runImport(c, owner, nope);
    check('8 an unknown number is ignored', r3.status === 200 && r3.data.counts.newQuestions === 1 && !('connected' in r3.data.counts), r3.text);
  }
  {
    // the group in a file of the original, imported into a copy
    const r = await runImport(C, reader, F3, true);
    check('8 in a copy the original’s numbers are ignored', r.status === 200 && !('connected' in r.data.counts), r.text);
  }
  {
    // one that another source has is still free for this one
    const c = await fresh('two sources'); const x = await addChild(owner, c, await edgeOf(c, 'b'), 'By hand?');
    await must(runImport(c, owner, withOrca(x)));
    const o = { format: 'orca-import/1', source: { key: 'p90:third' }, questions: [{ id: 'z', parent: null, text: 'By hand?', orca: x.id }], answers: [] };
    const r = await runImport(c, owner, o);
    check('8 "taken" is judged within one source', r.data.counts.connected === 1 && r.data.counts.newQuestions === 0, r.text);
  }

  // ── 9. No longer in the source
  {
    const c = await fresh('left out'); await del(owner, await edgeOf(c, 'a2'));
    const f = clone(F); f.questions = f.questions.filter((q) => !['a2', 'a21', 'b1'].includes(q.id)); f.answers = f.answers.filter((x) => !['a21', 'b1'].includes(x.question));
    const r = await runImport(c, owner, f, true);
    eq('9 removed here and left out: not listed; still here and left out (b1, its answer): listed', r.data.lists.notInSource.map((x) => x.id).sort(), ['b1', 'b1:p4']);
    const t = await runImport(c, owner, f, false, ['b1']);
    check('9 ticking still removes, and its answer is still listed in that run', t.data.lists.notInSource.find((x) => x.id === 'b1').removed === true && t.data.lists.notInSource.length === 2, t.text);
    eq('9 after that nothing is listed', (await runImport(c, owner, f, true)).data.lists.notInSource, []);
  }

  // ── 10. Permissions of the import are as before, and the number of queries
  const ps = []; for (const u of [reader, contrib, other]) ps.push(code(await runImport(A, u, F3, true)));
  eq('10 reader, contributor, other owner cannot import', ps, [[403, 'curated_owner_only'], [403, 'curated_owner_only'], [403, 'curated_owner_only']]);
  check('10 a guest cannot import', (await api('POST', `/communities/${A.id}/import`, null, { file: F3, dryRun: true })).status === 401);
  const count = async (c, key) => { let k = 0; await readOwnerEdits({ query: (...x) => { k++; return pool.query(...x); } }, { id: c.id }, key); return k; };
  eq('10 four queries', await count(A, KEY), 4);
  U.count = count;
}

// The file that the extractor would make from the answer of 90a (without new papers).
function takeOver(file, d, idOf) {
  const f = clone(file);
  const Q = new Map(f.questions.map((q) => [q.id, q]));
  const nm = (r) => (r === null ? null : r.id !== undefined ? r.id : idOf.get(r.orca));
  for (const a of d.questions.added) { const q = { id: idOf.get(a.orca), text: a.text, parent: nm(a.parent), orca: a.orca }; f.questions.push(q); Q.set(q.id, q); }
  for (const m of d.questions.moved) { const q = Q.get(m.id); q.parent = nm(m.parent); delete q.reason; delete q.cause; }
  for (const r of d.questions.reworded) Q.get(r.id).text = r.text;
  const gone = new Set(d.questions.removed.map((r) => r.id));
  f.questions = f.questions.filter((q) => !gone.has(q.id));
  const left = new Map(f.questions.map((q) => [q.id, q]));
  for (const q of f.questions) {
    if (q.drawn_from) { q.drawn_from = q.drawn_from.filter((x) => left.has(x)); if (!q.drawn_from.length) delete q.drawn_from; }
    if (q.new_angle && !left.has(q.new_angle.parent)) delete q.new_angle;
    if (q.approaches) {
      for (const it of q.approaches.items) it.questions = it.questions.filter((x) => left.has(x) && left.get(x).parent === q.id);
      q.approaches.items = q.approaches.items.filter((it) => it.questions.length);
      if (q.approaches.items.length < 2) delete q.approaches;
    }
  }
  const goneA = new Set(d.answers.removed.map((r) => r.id));
  f.answers = f.answers.filter((a) => left.has(a.question) && !goneA.has(a.id));
  for (const x of d.answers.edited) Object.assign(f.answers.find((a) => a.id === x.id), { url: x.url, title: x.title, published_on: x.published_on, publisher: x.publisher, comment: x.text });
  f.source = { ...f.source, previous_export_id: f.source.export_id, export_id: 'p90-trial', update_number: f.source.update_number + 1 };
  return f;
}

async function trial(U) {
  const { owner, reader } = U;
  const F = JSON.parse(fs.readFileSync(REAL, 'utf8'));
  const KEY = F.source.key;
  const C = await mkCommunity('real graph', owner);
  let t = Date.now();
  const time = async (label) => {
    const ms = []; let bytes = 0;
    for (let i = 0; i < 6; i++) { const s = process.hrtime.bigint(); const r = await edits(C, KEY); ms.push(Number(process.hrtime.bigint() - s) / 1e6); bytes = r.text.length; }
    log(`time of the address, ${label}: first ${ms[0].toFixed(0)} ms, then ${ms.slice(1).map((x) => x.toFixed(0)).join(', ')} ms (${bytes} characters)`);
  };
  const r1 = await runImport(C, owner, F);
  log(`real import: ${((Date.now() - t) / 1000).toFixed(1)} s, ${r1.data.counts.newQuestions} questions, ${r1.data.counts.newAnswers} answers`);
  await time('right after the import');
  let d = (await edits(C, KEY)).data;
  eq('T1 every list is empty', listsOf(d), EMPTY);

  // Step 2
  const E = async (id) => edgeOf(C, id);
  const kids = (id) => F.questions.filter((q) => q.parent === id).map((q) => q.id);
  const o204 = await E('o204'); const o204Text = o204.name; const o204Parent = await E('o576');
  await del(owner, await E('c166')); await del(owner, o204);
  await rename(owner, await E('o261'), 'Do nonlinear transport maps give different shearing and holonomy results than linear ones?');
  const g3 = []; for (const id of kids('o16').slice(0, 3)) g3.push(await E(id));
  const grp = await group(owner, g3, 'How does the owner group these three questions?');
  await moveInto(owner, [await E('c91')], await E('o422'));
  const o1059 = await E('o1059');
  const hand = await addChild(owner, C, o1059, 'Does a question that the owner added by hand stay known?');
  const l1 = await addAnswer(owner, hand, 'https://arxiv.org/abs/2612.00001', 'A paper that an owner added', 'Yes, in two models.', '2026-12-20');
  const l2 = await addAnswer(owner, o1059, 'https://arxiv.org/abs/2612.00002', 'A paper on the larger question', 'Partly.', '2026-12-21');
  await editAnswer(owner, await linkOf(C, 'c476:arxiv-2507.12990'), { comment: 'The owner corrected this answer.' });
  await removeAnswer(owner, await linkOf(C, 'c477:arxiv-2507.12990'));
  const e2 = await edits(C, KEY); d = e2.data;
  eq('T2 the numbers of the spec', sizes(d), { reworded: 1, moved: 4, removed: 6, added: 2, aEdited: 1, aRemoved: 1, aAdded: 2 });
  log('T2 ' + JSON.stringify(sizes(d)));
  const fileText = new Map(F.questions.map((q) => [q.id, q.text])); const fileA = new Map(F.answers.map((a) => [a.id, a]));
  const show = (r) => (r === null ? 'the top level' : r.id !== undefined ? r.id : 'number ' + r.orca);
  for (const q of d.questions.reworded) log(`reworded ${q.id}: "${fileText.get(q.id)}" → "${q.text}"`);
  for (const q of d.questions.moved) log(`moved ${q.id}: from ${F.questions.find((x) => x.id === q.id).parent} to ${show(q.parent)} ("${fileText.get(q.id)}")`);
  for (const q of d.questions.removed) log(`removed ${show(q)}: "${fileText.get(q.id)}" (text from the file)`);
  for (const q of d.questions.added) log(`added number ${q.orca}: "${q.text}" under ${show(q.parent)}`);
  for (const a of d.answers.edited) log(`answer edited ${a.id}: "${a.title}": "${fileA.get(a.id).comment}" → "${a.text}"`);
  for (const a of d.answers.removed) log(`answer removed ${a.id}: "${fileA.get(a.id).title}" (title from the file)`);
  for (const a of d.answers.added) log(`answer added number ${a.orca} on ${show(a.question)}: "${a.title}", ${a.published_on}: "${a.text}"`);
  check('T2 no text of what was removed', !e2.text.includes(fileText.get('c166')) && !e2.text.includes(o204Text));
  await time('after the changes');
  eq('T2 four queries here too', await U.count(C, KEY), 4);

  // (App chat) a copy
  const copy = await copyOf(C, reader); const dc = (await edits(copy, KEY)).data;
  eq('T2 a copy: the same numbers, and no last import', [sizes(dc), dc.last_import], [sizes(d), null]);

  // Step 3
  const idOf = new Map([[grp.newEdgeId, 'o9001'], [hand.id, 'c9002']]);
  const F3 = takeOver(F, d, idOf);
  F3.questions.push({ id: 'c9003', parent: 'o9001', text: 'Does the trial file a new paper under the group that a person made?' });
  F3.answers.push({ id: 'c9003:arxiv-2612.00003', question: 'c9003', url: 'https://arxiv.org/abs/2612.00003', title: 'A new paper under the group', published_on: '2026-12-29', publisher: 'arXiv', comment: 'Yes.' });
  F3.answers.push({ id: 'c9002:arxiv-2612.00004', question: 'c9002', url: 'https://arxiv.org/abs/2612.00004', title: 'A new paper on the added question', published_on: '2026-12-30', publisher: 'arXiv', comment: 'No, in one model.' });
  const REW = 'Does a question that an owner added by hand, and reworded during the run, stay known?';
  await rename(owner, hand, REW);
  t = Date.now();
  const p3 = await runImport(C, owner, F3, true);
  log(`T3 preview (${((Date.now() - t) / 1000).toFixed(1)} s): ` + JSON.stringify(p3.data.counts || p3.data));
  const c3 = p3.data.counts;
  eq('T3 the numbers of the spec', [c3.newQuestions, c3.newAnswers, c3.versionsKept, c3.connected, c3.conflicts, c3.notInSource], [1, 2, 1, 2, 0, 0]);
  eq('T3 nothing else changes', [c3.renamed, c3.moved, c3.answersChanged, c3.tagsChanged, c3.raisedByChanged, c3.linksLeftOut], [0, 0, 0, 0, 0, 0]);
  eq('T3 no warning about the file', p3.data.lists.fileWarning, null);

  // Step 4
  const h0 = await historyCount(C);
  const r4 = await runImport(C, owner, F3);
  eq('T4 the import says what the preview said', r4.data.counts, c3);
  const ev = await sql(`SELECT ce.kind, ce.question_text, ce.after->>'title' AS title FROM change_events ce JOIN change_batches b ON b.id = ce.batch_id WHERE b.import_run_id = $1 ORDER BY ce.id`, [r4.data.runId]);
  log('T4 history of this import: ' + JSON.stringify(ev));
  eq('T4 the history has only the question and its two answers', ev.map((x) => x.kind).sort(), ['answer_added', 'answer_added', 'question_added']);
  const dupQ = await sql(`SELECT k.name, e.graph_path FROM edges e JOIN concepts k ON k.id = e.child_id WHERE k.community_id = $1 AND e.deleted_at IS NULL GROUP BY 1, 2 HAVING COUNT(*) > 1`, [C.id]);
  const dupC = await sql(`SELECT normalized_name FROM concepts WHERE community_id = $1 GROUP BY 1 HAVING COUNT(*) > 1`, [C.id]);
  const dupA = await sql(`SELECT cl.edge_id, btrim(cl.url) u FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts k ON k.id = e.child_id WHERE k.community_id = $1 GROUP BY 1, 2 HAVING COUNT(*) > 1`, [C.id]);
  const fileDupA = (() => { const s = new Set(); let k = 0; for (const a of F3.answers) { const x = a.question + '|' + a.url.trim(); if (s.has(x)) k++; s.add(x); } return k; })();
  eq('T4 nothing stands there twice', [dupQ.length, dupC.length, dupA.length], [0, 0, fileDupA]);
  const vis = (await sql(`SELECT COUNT(*)::int n FROM edges e JOIN concepts k ON k.id = e.child_id WHERE k.community_id = $1 AND e.deleted_at IS NULL AND NOT e.is_hidden`, [C.id]))[0].n;
  eq('T4 as many questions as in the file', vis, F3.questions.length);
  const h1 = await historyCount(C);
  const r4b = await runImport(C, owner, F3);
  const c4b = r4b.data.counts;
  check('T4 the same file again changes nothing', same(h1, await historyCount(C)) && h1.b === h0.b + 1 && [c4b.newQuestions, c4b.newAnswers, c4b.renamed, c4b.moved, c4b.answersChanged, c4b.tagsChanged, c4b.conflicts, c4b.notInSource].every((x) => x === 0) && !('connected' in c4b), JSON.stringify(c4b));

  // Step 5
  const still = (x) => [x.questions.reworded, x.questions.moved, names(x.questions.removed), x.questions.added, x.answers.edited, names(x.answers.removed), names(x.answers.added)];
  d = (await edits(C, KEY)).data;
  eq('T5 only what is still different', still(d), [[{ id: 'c9002', text: REW }], [], ['c166', 'c1906', 'c1907', 'c1910', 'c2182', 'o204'], [], [], ['c477:arxiv-2507.12990'], ['#' + l1.id, '#' + l2.id].sort()]);
  log('T5 ' + JSON.stringify(sizes(d)));
  const during = await addChild(owner, C, o1059, 'Is a question that is removed during the run still gone afterwards?');
  const F5 = clone(F3);
  F5.questions.push({ id: 'o9004', parent: 'o1059', text: during.name || 'Is a question that is removed during the run still gone afterwards?', orca: during.id });
  for (const a of d.answers.added) F5.answers.push({ id: `${a.question.id}:arxiv-${a.url.split('/').pop()}`, question: a.question.id, url: a.url, title: a.title, published_on: a.published_on, publisher: a.publisher, comment: a.text });
  await del(owner, during);
  const r5 = await runImport(C, owner, F5);
  log('T5 kept: ' + JSON.stringify(r5.data.lists.versionsKept));
  check('T5 the two added answers are connected, not doubled', r5.data.counts.newAnswers === 0 && r5.data.lists.versionsKept.filter((x) => x.reason.startsWith('already added in Orca')).length === 2, JSON.stringify(r5.data.counts));
  check('T5 the question removed during the run stays removed', r5.data.counts.newQuestions === 0 && r5.data.counts.connected === 1 && r5.data.counts.conflicts === 0 && (await sql('SELECT deleted_at FROM edges WHERE id = $1', [during.id]))[0].deleted_at !== null, JSON.stringify(r5.data.counts));
  d = (await edits(C, KEY)).data;
  eq('T5 and the answers leave the lists', [d.answers.added, d.answers.edited, names(d.questions.removed)], [[], [], ['c166', 'c1906', 'c1907', 'c1910', 'c2182', 'o204', 'o9004']]);
  log('T5 then ' + JSON.stringify(sizes(d)));

  // Step 6
  await addChild(owner, C, o204Parent, o204Text);
  eq('T6 o204 added again leaves the list', names((await edits(C, KEY)).data.questions.removed), ['c166', 'c1906', 'c1907', 'c1910', 'c2182', 'o9004']);
  const brief = await addChild(owner, C, o1059, 'Added and removed again?');
  await del(owner, brief);
  d = (await edits(C, KEY)).data;
  eq('T6 added and removed: in the list with its number', names(d.questions.removed), ['#' + brief.id, 'c166', 'c1906', 'c1907', 'c1910', 'c2182', 'o9004']);
  log('T6 removed: ' + names(d.questions.removed).join(', '));
}

async function cleanUp() {
  await pool.query('DELETE FROM legal_removals WHERE id = ANY($1::int[])', [made.removals]).catch((e) => console.error('cleanup', e.message));
  for (const id of [...made.communities].reverse()) {
    await pool.query('DELETE FROM concepts WHERE community_id = $1', [id]).catch((e) => console.error('cleanup', e.message));
    await pool.query('DELETE FROM communities WHERE id = $1', [id]).catch((e) => console.error('cleanup', e.message));
  }
  for (const id of made.users) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch((e) => console.error('cleanup', e.message));
}

function portOpen(port) {
  return new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
}

async function main() {
  if (await portOpen(PORT)) throw new Error(`port ${PORT} is in use`);
  let server;
  try {
    const U = { owner: await mkUser('owner'), reader: await mkUser('reader'), contrib: await mkUser('contrib'), other: await mkUser('other'), admin: await mkUser('admin') };
    await mkCommunity('elsewhere', U.other);
    server = spawn(process.execPath, ['phase90-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT), ADMIN_USER_ID: String(U.admin.id) }, stdio: ['ignore', 'ignore', 'pipe'] });
    server.stderr.on('data', (b) => process.stderr.write(b));
    for (let i = 0; !(await portOpen(PORT)); i++) { if (i > 60) throw new Error('server did not start'); await new Promise((r) => setTimeout(r, 300)); }
    await small(U);
    console.log(`part 1 done: ${passed} passed, ${failed} failed`);
    if (process.env.SKIP_TRIAL) log('part 2 (the real graph) was skipped'); else await trial(U);
  } catch (e) {
    check('the run came to its end', false, e.stack);
  } finally {
    await cleanUp();
    if (server) server.kill();
    await pool.end();
    fs.writeFileSync(path.join(__dirname, 'test-results-phase90.md'), `# Phase 90 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exitCode = failed ? 1 : 0;
  }
}
main();
