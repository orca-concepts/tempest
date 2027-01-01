// Phase 85a scripted tests. Spawns its OWN backend (phase85a-launch.js, which stubs
// Safe Browsing to flag any URL containing "unsafe-sentinel") on PORT 5091 against the
// shared dev database. Runs migrate twice first, then: the five "Checked with the test
// file" cases against the real December-28 file + the sample; the fix-1 table for a
// question's wording, a question's place, an answer and a raised-by list; fix 2; the
// per-field validation; permissions; and a copy. Cleans up every throwaway row.
// Writes test-results-section-85a.md. Re-run: node phase85a-test.js (5091 must be free).
require('dotenv').config();
const { Pool } = require('pg');
const { spawn, execSync } = require('child_process');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5091;
const BASE = `http://localhost:${PORT}/api`;
const REAL = 'C:/Users/17wil/orca/question-extraction/runs/mechinterp-decomposition/orca-import.json';
const SAMPLE = 'C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-sample.json';

const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });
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
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}
const created = { communities: [], users: [] };
let counter = 0;
async function mkUser(username) {
  const uniq = Date.now() + '-' + (counter++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at) VALUES ($1,$2,'x',$3, now()) RETURNING id`,
    [username + uniq, username + uniq + '@t.local', '0000-0000-0000-' + String(1000 + (counter % 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkCommunity(name, mode, creator) {
  const uniq = Date.now() + '-' + (counter++);
  const r = await pool.query(`INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
    [`${name} ${uniq}`, 'p85-' + uniq, mode, creator || null]);
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function addOwner(cid, uid) { await pool.query(`INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING`, [cid, uid]); }
async function addContributor(cid, uid) { await pool.query(`INSERT INTO community_contributors (community_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [cid, uid]); }
const tokenFor = (uid) => jwt.sign({ userId: uid }, process.env.JWT_SECRET);
async function sql(q, p) { return (await pool.query(q, p)).rows; }
const imp = (cid, tok, file, dryRun, removeIds) => api('POST', `/communities/${cid}/import`, tok, { file, dryRun, removeIds });

// A small controlled orca-import/1 file.
function baseSmall(over) {
  return Object.assign({
    format: 'orca-import/1',
    source: { key: 'test:small-' + (over.srcSuffix || 'x'), export_id: over.exportId, previous_export_id: over.prevId, update_number: over.updateNumber },
    provides: over.provides || ['drawn_from', 'names', 'bears_on', 'code_url', 'approaches'],
    tag_groups: [],
    questions: over.questions || [],
    answers: over.answers || [],
  }, over.extra || {});
}

async function dropCommunity(cid) {
  await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]);
  await pool.query('DELETE FROM communities WHERE id=$1', [cid]);
}

let server;
function waitFor(url, ms = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try { await fetch(url); return resolve(); } catch (_) {}
      if (Date.now() - start > ms) return reject(new Error('server did not start'));
      setTimeout(tick, 300);
    };
    tick();
  });
}

async function run() {
  // Run migrate twice (idempotent).
  execSync('node src/config/migrate.js', { cwd: __dirname, stdio: 'ignore' });
  execSync('node src/config/migrate.js', { cwd: __dirname, stdio: 'ignore' });
  check('migrate.js runs twice cleanly', true);

  server = spawn('node', ['phase85a-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  await waitFor(`http://localhost:${PORT}/api/communities`);

  const owner = await mkUser('p85owner');
  const reader = await mkUser('p85reader');
  const contrib = await mkUser('p85contrib');
  const ownerTok = tokenFor(owner), readerTok = tokenFor(reader), contribTok = tokenFor(contrib);

  const realFile = JSON.parse(fs.readFileSync(REAL, 'utf8'));
  const sampleFile = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));

  // ===================== THE FIVE CHECKS (big community) =====================
  const cid = await mkCommunity('P85 Big', 'curated', owner);
  await addOwner(cid, owner);

  const tReal0 = Date.now();
  const r0 = await imp(cid, ownerTok, realFile, false);
  const realImportMs = Date.now() - tReal0;
  check('real Dec-28 file imports (3311 Q, 2263 A)', r0.status === 200 && r0.data.counts.newQuestions === 3311 && r0.data.counts.newAnswers === 2263, JSON.stringify(r0.data && r0.data.counts));

  // Check 1: sample dry run — the table counts, 0 conflicts, 0 links left out.
  const d1 = await imp(cid, ownerTok, sampleFile, true);
  const c1 = d1.data && d1.data.counts;
  check('CHECK 1: drawn_from 936', c1 && c1.drawnFrom === 936, JSON.stringify(c1));
  check('CHECK 1: names 45', c1 && c1.named === 45);
  check('CHECK 1: bears_on 164', c1 && c1.bearsOn === 164);
  check('CHECK 1: code links 53', c1 && c1.codeLinks === 53);
  check('CHECK 1: questions with approaches 11', c1 && c1.questionsWithApproaches === 11);
  check('CHECK 1: 0 conflicts, 0 links left out', c1 && c1.conflicts === 0 && c1.linksLeftOut === 0);

  const tSample = Date.now();
  const r1 = await imp(cid, ownerTok, sampleFile, false);
  const sampleImportMs = Date.now() - tSample;
  check('CHECK 1: real sample import matches dry run', r1.status === 200 && r1.data.counts.drawnFrom === 936 && r1.data.counts.conflicts === 0);
  const storedGL = await sql(`SELECT kind, COUNT(*)::int c FROM graph_links WHERE community_id=$1 GROUP BY kind`, [cid]);
  const glByKind = Object.fromEntries(storedGL.map((r) => [r.kind, r.c]));
  check('CHECK 1: stored graph_links drawn_from 936 / names 45 / bears_on 164', glByKind.drawn_from === 936 && glByKind.names === 45 && glByKind.bears_on === 164, JSON.stringify(glByKind));
  const apCount = (await sql(`SELECT COUNT(*)::int c FROM approaches a JOIN approach_sets s ON s.id=a.set_id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1)`, [cid]))[0].c;
  check('CHECK 1: 44 approaches stored', apCount === 44, String(apCount));

  // Check 2: importing again changes nothing (ids + colours stable, no new batch).
  const snapGL = JSON.stringify(await sql(`SELECT id FROM graph_links WHERE community_id=$1 ORDER BY id`, [cid]));
  const snapAp = JSON.stringify(await sql(`SELECT a.id, a.color FROM approaches a JOIN approach_sets s ON s.id=a.set_id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) ORDER BY a.id`, [cid]));
  const batchesBefore = (await sql(`SELECT COUNT(*)::int c FROM change_batches WHERE community_id=$1`, [cid]))[0].c;
  const r2 = await imp(cid, ownerTok, sampleFile, false);
  check('CHECK 2: re-import changes nothing (0 new/renamed/moved/tags/reasons/conflicts)',
    r2.data.counts.newQuestions === 0 && r2.data.counts.renamed === 0 && r2.data.counts.moved === 0 &&
    r2.data.counts.tagsChanged === 0 && r2.data.counts.reasonsFilled === 0 && r2.data.counts.conflicts === 0, JSON.stringify(r2.data.counts));
  check('CHECK 2: graph_links ids unchanged', JSON.stringify(await sql(`SELECT id FROM graph_links WHERE community_id=$1 ORDER BY id`, [cid])) === snapGL);
  check('CHECK 2: approach ids + colours unchanged', JSON.stringify(await sql(`SELECT a.id, a.color FROM approaches a JOIN approach_sets s ON s.id=a.set_id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) ORDER BY a.id`, [cid])) === snapAp);
  check('CHECK 2: no new change batch', (await sql(`SELECT COUNT(*)::int c FROM change_batches WHERE community_id=$1`, [cid]))[0].c === batchesBefore);

  // Check 3: owner deletes c166 (and its answer) and rewords o219/o261; re-import →
  // 0 conflicts, 4 kept, and the one drawn_from link to c166 left out.
  const c166 = (await sql(`SELECT e.id FROM import_map m JOIN edges e ON e.id=m.edge_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id='c166'`, [cid]))[0];
  await sql(`UPDATE edges SET deleted_at=now(), is_hidden=true, delete_batch_id=gen_random_uuid() WHERE id=$1`, [c166.id]);
  // reword o219, o261 (owner rename) — find their concepts via import_map.
  const rew = {};
  for (const ext of ['o219', 'o261']) {
    const row = (await sql(`SELECT e.child_id FROM import_map m JOIN edges e ON e.id=m.edge_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id=$2`, [cid, ext]))[0];
    if (row) { await sql(`UPDATE concepts SET name = name || ' (owner reworded)' WHERE id=$1`, [row.child_id]); rew[ext] = row.child_id; }
  }
  const r3 = await imp(cid, ownerTok, sampleFile, false);
  check('CHECK 3: 0 conflicts after owner edits', r3.data.counts.conflicts === 0, JSON.stringify(r3.data.counts) + ' conflicts=' + JSON.stringify(r3.data.lists.conflicts));
  check('CHECK 3: 4 versions kept (c166 + its answer + o219 + o261)', r3.data.counts.versionsKept === 4, JSON.stringify(r3.data.lists.versionsKept));
  check('CHECK 3: 1 link left out (o662 drawn from c166)', r3.data.counts.linksLeftOut === 1 && r3.data.lists.linksLeftOut.some((x) => x.kind === 'drawn_from' && x.to === 'c166'), JSON.stringify(r3.data.lists.linksLeftOut));
  // conflict appears once, then kept: re-import again → still 0 conflicts, 4 kept.
  const r3b = await imp(cid, ownerTok, sampleFile, false);
  check('CHECK 3: conflict stays kept on the next import', r3b.data.counts.conflicts === 0 && r3b.data.counts.versionsKept === 4, JSON.stringify(r3b.data.counts));

  // Check 5 (copy) uses the big community — do it before check 4 mutates nothing.
  const cp = await api('POST', `/communities/${cid}/copy`, ownerTok, { name: 'P85 Copy ' + Date.now(), dryRun: false });
  const copyId = cp.data && cp.data.community && cp.data.community.id;
  if (copyId) created.communities.push(copyId);
  check('CHECK 5: copy created with graph_links / approaches / code links',
    copyId && cp.data.counts && cp.data.counts.graphLinks > 0 && cp.data.counts.approachSets > 0 && cp.data.counts.codeLinks > 0, JSON.stringify(cp.data && cp.data.counts));
  // Actual copied rows.
  const copyGL = (await sql(`SELECT COUNT(*)::int c FROM graph_links WHERE community_id=$1`, [copyId]))[0].c;
  const copyAp = (await sql(`SELECT COUNT(*)::int c FROM approaches a JOIN approach_sets s ON s.id=a.set_id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1)`, [copyId]))[0].c;
  const copyCode = (await sql(`SELECT COUNT(*)::int c FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND cl.code_url IS NOT NULL`, [copyId]))[0].c;
  // c166 deleted in the source so its drawn_from links drop → the copy carries the
  // visible graph_links. Record the copy baselines for the modified re-import below.
  check('CHECK 5: copy carries graph_links / approaches / code links', copyGL > 0 && copyAp > 0 && copyCode > 0, `gl=${copyGL} ap=${copyAp} code=${copyCode}`);

  // Modified sample: remove one drawn_from, one names, one bears_on, one code link and
  // one approach — each chosen from what the COPY actually holds, so "exactly those go"
  // is checkable. Map copy edge/link ids back to the file's external ids.
  const qExt = new Map(), aExt = new Map();
  for (const r of await sql(`SELECT external_id, edge_id FROM import_map WHERE source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND kind='question' AND edge_id IS NOT NULL`, [copyId])) qExt.set(r.edge_id, r.external_id);
  for (const r of await sql(`SELECT external_id, link_id FROM import_map WHERE source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND kind='answer' AND link_id IS NOT NULL`, [copyId])) aExt.set(r.link_id, r.external_id);

  const mod = JSON.parse(JSON.stringify(sampleFile));
  const colBefore = await sql(`SELECT a.external_id, a.color, s.edge_id FROM approaches a JOIN approach_sets s ON s.id=a.set_id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) ORDER BY s.edge_id, a.external_id`, [copyId]);

  // drawn_from: pick a from-question with ≥2 drawn_from links in the copy; drop one.
  const dfRow = (await sql(`SELECT from_edge_id, to_edge_id FROM graph_links WHERE community_id=$1 AND kind='drawn_from' AND from_edge_id IN (SELECT from_edge_id FROM graph_links WHERE community_id=$1 AND kind='drawn_from' GROUP BY from_edge_id HAVING COUNT(*)>=2) LIMIT 1`, [copyId]))[0];
  const dfFromExt = qExt.get(dfRow.from_edge_id), dfToExt = qExt.get(dfRow.to_edge_id);
  const dfQ = mod.questions.find((q) => q.id === dfFromExt); dfQ.drawn_from = dfQ.drawn_from.filter((t) => t !== dfToExt);

  // names: pick an answer that carries names in the copy; remove the whole field.
  const nmRow = (await sql(`SELECT from_link_id FROM graph_links WHERE community_id=$1 AND kind='names' LIMIT 1`, [copyId]))[0];
  const nmExt = aExt.get(nmRow.from_link_id); delete mod.answers.find((a) => a.id === nmExt).names;

  // bears_on: pick an answer with ≥2 bears_on in the copy; drop one.
  const boRow = (await sql(`SELECT from_link_id, to_link_id FROM graph_links WHERE community_id=$1 AND kind='bears_on' AND from_link_id IN (SELECT from_link_id FROM graph_links WHERE community_id=$1 AND kind='bears_on' GROUP BY from_link_id HAVING COUNT(*)>=2) LIMIT 1`, [copyId]))[0];
  const boFromExt = aExt.get(boRow.from_link_id), boToExt = aExt.get(boRow.to_link_id);
  const boA = mod.answers.find((a) => a.id === boFromExt); boA.bears_on = boA.bears_on.filter((b) => b.answer !== boToExt);

  // code link: pick an answer with a code_url in the copy; remove it.
  const cuRow = (await sql(`SELECT cl.id FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND cl.code_url IS NOT NULL LIMIT 1`, [copyId]))[0];
  delete mod.answers.find((a) => a.id === aExt.get(cuRow.id)).code_url;

  // approach: pick a set with ≥3 approaches in the copy; remove one item.
  const apRow = (await sql(`SELECT s.edge_id FROM approach_sets s JOIN approaches a ON a.set_id=s.id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) GROUP BY s.edge_id HAVING COUNT(*)>=3 LIMIT 1`, [copyId]))[0];
  const apQ = mod.questions.find((q) => q.id === qExt.get(apRow.edge_id));
  const removedApproach = apQ.approaches.items.pop();

  const dfCount = async () => (await sql(`SELECT COUNT(*)::int c FROM graph_links WHERE community_id=$1 AND kind='drawn_from'`, [copyId]))[0].c;
  const nmCount = async () => (await sql(`SELECT COUNT(*)::int c FROM graph_links WHERE community_id=$1 AND kind='names'`, [copyId]))[0].c;
  const boCount = async () => (await sql(`SELECT COUNT(*)::int c FROM graph_links WHERE community_id=$1 AND kind='bears_on'`, [copyId]))[0].c;
  const apInQ = async () => (await sql(`SELECT COUNT(*)::int c FROM approaches a JOIN approach_sets s ON s.id=a.set_id JOIN import_map m ON m.edge_id=s.edge_id AND m.kind='question' AND m.external_id=$2 WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1)`, [copyId, apQ.id]))[0].c;
  const df0 = await dfCount(), nm0 = await nmCount(), bo0 = await boCount(), ap0 = await apInQ();

  const rc = await imp(copyId, ownerTok, mod, false);
  check('CHECK 5: modified import into the copy succeeds', rc.status === 200, JSON.stringify(rc.data && rc.data.counts));
  check('CHECK 5: exactly one drawn_from, one names, one bears_on removed', (await dfCount()) === df0 - 1 && (await nmCount()) === nm0 - 1 && (await boCount()) === bo0 - 1, `df ${df0}->${await dfCount()} nm ${nm0}->${await nmCount()} bo ${bo0}->${await boCount()}`);
  check('CHECK 5: exactly one code link removed', (await sql(`SELECT COUNT(*)::int c FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND cl.code_url IS NOT NULL`, [copyId]))[0].c === copyCode - 1);
  check('CHECK 5: exactly one approach removed from the question', (await apInQ()) === ap0 - 1, `${ap0}->${await apInQ()}`);
  // remaining approaches keep their colours (surviving externalId → colour unchanged).
  const colAfter = await sql(`SELECT a.external_id, a.color, s.edge_id FROM approaches a JOIN approach_sets s ON s.id=a.set_id WHERE s.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) ORDER BY s.edge_id, a.external_id`, [copyId]);
  const beforeMap = new Map(colBefore.map((r) => [r.edge_id + '|' + r.external_id, r.color]));
  let colourStable = true;
  for (const r of colAfter) { const k = r.edge_id + '|' + r.external_id; if (beforeMap.has(k) && beforeMap.get(k) !== r.color) colourStable = false; }
  check('CHECK 5: remaining approaches keep their colours', colourStable, 'colours changed');

  // Check 4: a file WITHOUT provides leaves all the new rows in place.
  const noProv = JSON.parse(JSON.stringify(sampleFile));
  delete noProv.provides;
  const glBefore4 = (await sql(`SELECT COUNT(*)::int c FROM graph_links WHERE community_id=$1`, [cid]))[0].c;
  const r4 = await imp(cid, ownerTok, noProv, false);
  const glAfter4 = (await sql(`SELECT COUNT(*)::int c FROM graph_links WHERE community_id=$1`, [cid]))[0].c;
  check('CHECK 4: a file without provides keeps every new row', glBefore4 === glAfter4 && glBefore4 > 0, `${glBefore4} -> ${glAfter4}`);
  check('CHECK 4: a file without provides warns the kinds were ignored', (r4.data.lists.warnings || []).some((w) => /does not list it in "provides"/.test(w)));

  // A second source in the same community, with approaches on the same questions: the
  // import goes through, the first source's approaches stay, and the others are left out.
  const second = JSON.parse(JSON.stringify(sampleFile));
  second.source = { key: 'another-tool:run', name: 'another tool' };
  const ap2 = (await sql(`SELECT COUNT(*)::int c FROM approach_sets s JOIN edges e ON e.id=s.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1`, [cid]))[0].c;
  const r2s = await imp(cid, ownerTok, second, true);
  const left2 = ((r2s.data.lists || {}).linksLeftOut || []).filter((x) => x.kind === 'approaches').length;
  check('a second source with approaches on the same questions does not fail the import', r2s.status === 200 && ap2 > 0 && left2 === ap2, `status ${r2s.status}, sets ${ap2}, left out ${left2}`);

  // ===================== FIX 1 TABLE (small community) =====================
  await fix1Wording(ownerTok);
  await fix1Place(ownerTok);
  await fix1Answer(ownerTok);
  await fix1RaisedBy(ownerTok);
  await fix1ChildBeneathDeleted(ownerTok);
  await fix1DryRunRecordsNothing(ownerTok);

  // ===================== FIX 2 (old-file warning) =====================
  await fix2(ownerTok);

  // ===================== VALIDATION =====================
  await validationCases(ownerTok);

  // ===================== PERMISSIONS =====================
  await permissions(owner, reader, contrib, ownerTok, readerTok, contribTok);

  console.log(`\nPhase 85a: ${passed} passed, ${failed} failed`);
  console.log(`Timing: real Dec-28 import ${realImportMs} ms; sample import ${sampleImportMs} ms`);
  results.push('', `Timing: real Dec-28 import ${realImportMs} ms; first sample import ${sampleImportMs} ms.`);
}

// ---- Fix 1: a question's wording (all five rows of the table) ----
async function fix1Wording(ownerTok) {
  const cid = await mkCommunity('Fix1 Wording', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const v1 = baseSmall({ srcSuffix: 'w', questions: [
    { id: 'q1', text: 'SameSame', parent: null }, { id: 'q2', text: 'ChangedSame', parent: null },
    { id: 'q3', text: 'SameChanged', parent: null }, { id: 'q4', text: 'ChangedAgreed', parent: null },
    { id: 'q5', text: 'ChangedDiff', parent: null },
  ] });
  await imp(cid, ownerTok, v1, false);
  // Owner edits in Orca: q3, q4, q5 renamed.
  const nameOf = async (ext) => (await sql(`SELECT c.id, c.name FROM import_map m JOIN edges e ON e.id=m.edge_id JOIN concepts c ON c.id=e.child_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id=$2`, [cid, ext]))[0];
  const q3 = await nameOf('q3'), q4 = await nameOf('q4'), q5 = await nameOf('q5');
  await sql(`UPDATE concepts SET name='OrcaChanged3' WHERE id=$1`, [q3.id]);
  await sql(`UPDATE concepts SET name='FileWillMatch4' WHERE id=$1`, [q4.id]);
  await sql(`UPDATE concepts SET name='OrcaChanged5' WHERE id=$1`, [q5.id]);
  // File v2: q2 changed, q3 same, q4 changed to the Orca value, q5 changed differently.
  const v2 = baseSmall({ srcSuffix: 'w', questions: [
    { id: 'q1', text: 'SameSame', parent: null }, { id: 'q2', text: 'FileChanged2', parent: null },
    { id: 'q3', text: 'SameChanged', parent: null }, { id: 'q4', text: 'FileWillMatch4', parent: null },
    { id: 'q5', text: 'FileChanged5', parent: null },
  ] });
  const r = await imp(cid, ownerTok, v2, false);
  const curName = async (ext) => (await nameOf(ext)).name;
  check('fix1 wording same/same: nothing', (await curName('q1')) === 'SameSame' && !r.data.lists.conflicts.some((c) => c.id === 'q1') && !r.data.lists.versionsKept.some((c) => c.id === 'q1'));
  check('fix1 wording changed/same: applied', (await curName('q2')) === 'FileChanged2' && r.data.counts.renamed >= 1);
  check('fix1 wording same/changed: kept', (await curName('q3')) === 'OrcaChanged3' && r.data.lists.versionsKept.some((c) => c.id === 'q3') && !r.data.lists.conflicts.some((c) => c.id === 'q3'));
  check('fix1 wording changed/agreed: no conflict, owner value kept', (await curName('q4')) === 'FileWillMatch4' && !r.data.lists.conflicts.some((c) => c.id === 'q4') && !r.data.lists.versionsKept.some((c) => c.id === 'q4'));
  check('fix1 wording changed/diff: conflict, owner value kept', (await curName('q5')) === 'OrcaChanged5' && r.data.lists.conflicts.some((c) => c.id === 'q5'));
  // conflict once → next import kept, not conflict.
  const r2 = await imp(cid, ownerTok, v2, false);
  check('fix1 wording conflict reported once (q5 kept next time)', !r2.data.lists.conflicts.some((c) => c.id === 'q5') && r2.data.lists.versionsKept.some((c) => c.id === 'q5'));
  await dropCommunity(cid);
}

// ---- Fix 1: a question's place ----
async function fix1Place(ownerTok) {
  const cid = await mkCommunity('Fix1 Place', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  // roots A, B; children under A: m (move-applied), k (move-kept), d (move-conflict).
  const v1 = baseSmall({ srcSuffix: 'p', questions: [
    { id: 'A', text: 'RootA', parent: null }, { id: 'B', text: 'RootB', parent: null },
    { id: 'm', text: 'MoveApplied', parent: 'A' }, { id: 'k', text: 'MoveKept', parent: 'A' }, { id: 'd', text: 'MoveConflict', parent: 'A' },
  ] });
  await imp(cid, ownerTok, v1, false);
  const edgeOf = async (ext) => (await sql(`SELECT e.id, e.graph_path, e.child_id, e.parent_id FROM import_map m JOIN edges e ON e.id=m.edge_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id=$2`, [cid, ext]))[0];
  const A = await edgeOf('A'), B = await edgeOf('B');
  // Owner moves k and d under B (so Orca place changed).
  for (const ext of ['k', 'd']) {
    const e = await edgeOf(ext);
    await sql(`UPDATE edges SET parent_id=$1, graph_path=$2::int[] WHERE id=$3`, [B.child_id, [B.child_id], e.id]);
  }
  // File v2: m moved to B (file changed, orca same) → applied; k stays under A (file
  // same, orca changed) → kept; d moved to B in file too but orca moved it to B already
  // → both changed. We want a DIFFERENT destination for a conflict, so move d under B
  // in file while owner moved it under B as well would be agreed. Instead: owner moved
  // d under B, file moves d... keep file d under A? That's file same. To force a
  // conflict, owner moved d under B and file moves d to a NEW root. Add root C.
  const v2 = baseSmall({ srcSuffix: 'p', questions: [
    { id: 'A', text: 'RootA', parent: null }, { id: 'B', text: 'RootB', parent: null }, { id: 'C', text: 'RootC', parent: null },
    { id: 'm', text: 'MoveApplied', parent: 'B' }, { id: 'k', text: 'MoveKept', parent: 'A' }, { id: 'd', text: 'MoveConflict', parent: 'C' },
  ] });
  const r = await imp(cid, ownerTok, v2, false);
  const parentExtOf = async (ext) => { const e = await edgeOf(ext); return e.parent_id; };
  const Bc = B.child_id, Ac = A.child_id;
  const mE = await edgeOf('m');
  check('fix1 place changed/same: applied (m now under B)', mE.parent_id === Bc, JSON.stringify(mE));
  check('fix1 place same/changed: kept (k stays under B where owner put it)', (await edgeOf('k')).parent_id === Bc && r.data.lists.versionsKept.some((c) => c.id === 'k'));
  check('fix1 place changed/diff: conflict, owner place kept (d still under B)', (await edgeOf('d')).parent_id === Bc && r.data.lists.conflicts.some((c) => c.id === 'd'));
  await dropCommunity(cid);
}

// ---- Fix 1: an answer's fields ----
async function fix1Answer(ownerTok) {
  const cid = await mkCommunity('Fix1 Answer', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const q = (id) => ({ id, text: 'Q' + id, parent: null });
  const ans = (id, title) => ({ id, question: id.replace('a', 'q'), url: 'https://ex.com/' + id, title, published_on: '2025-01-01', comment: 'c' });
  const v1 = baseSmall({ srcSuffix: 'a', questions: [q('q1'), q('q2'), q('q3'), q('q4')],
    answers: [ans('a1', 'SameSame'), ans('a2', 'ChangedSame'), ans('a3', 'SameChanged'), ans('a4', 'ChangedDiff')] });
  await imp(cid, ownerTok, v1, false);
  const linkOf = async (ext) => (await sql(`SELECT l.id, l.title FROM import_map m JOIN concept_links l ON l.id=m.link_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='answer' AND m.external_id=$2`, [cid, ext]))[0];
  const l3 = await linkOf('a3'), l4 = await linkOf('a4');
  await sql(`UPDATE concept_links SET title='OrcaTitle3' WHERE id=$1`, [l3.id]);
  await sql(`UPDATE concept_links SET title='OrcaTitle4' WHERE id=$1`, [l4.id]);
  const v2 = baseSmall({ srcSuffix: 'a', questions: [q('q1'), q('q2'), q('q3'), q('q4')],
    answers: [ans('a1', 'SameSame'), ans('a2', 'FileChanged2'), ans('a3', 'SameChanged'), ans('a4', 'FileChanged4')] });
  const r = await imp(cid, ownerTok, v2, false);
  check('fix1 answer changed/same: applied', (await linkOf('a2')).title === 'FileChanged2' && r.data.counts.answersChanged >= 1);
  check('fix1 answer same/changed: kept', (await linkOf('a3')).title === 'OrcaTitle3' && r.data.lists.versionsKept.some((c) => c.id === 'a3'));
  check('fix1 answer changed/diff: conflict, owner value kept', (await linkOf('a4')).title === 'OrcaTitle4' && r.data.lists.conflicts.some((c) => c.id === 'a4'));
  await dropCommunity(cid);
}

// ---- Fix 1: a raised-by list ----
async function fix1RaisedBy(ownerTok) {
  const cid = await mkCommunity('Fix1 RaisedBy', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const v1 = baseSmall({ srcSuffix: 'rb', questions: [
    { id: 'qk', text: 'RBKept', parent: null, raised_by: ['https://p.com/a'] },
    { id: 'qd', text: 'RBConflict', parent: null, raised_by: ['https://p.com/b'] },
  ] });
  await imp(cid, ownerTok, v1, false);
  const edgeOf = async (ext) => (await sql(`SELECT e.id FROM import_map m JOIN edges e ON e.id=m.edge_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id=$2`, [cid, ext]))[0];
  const ek = await edgeOf('qk'), ed = await edgeOf('qd');
  // Owner edits both raised-by lists.
  await sql(`UPDATE edge_raised_by SET url='https://p.com/owner-a' WHERE edge_id=$1`, [ek.id]);
  await sql(`UPDATE edge_raised_by SET url='https://p.com/owner-b' WHERE edge_id=$1`, [ed.id]);
  // File v2: qk unchanged (kept), qd changed differently (conflict).
  const v2 = baseSmall({ srcSuffix: 'rb', questions: [
    { id: 'qk', text: 'RBKept', parent: null, raised_by: ['https://p.com/a'] },
    { id: 'qd', text: 'RBConflict', parent: null, raised_by: ['https://p.com/file-b'] },
  ] });
  const r = await imp(cid, ownerTok, v2, false);
  const urlOf = async (eid) => (await sql(`SELECT url FROM edge_raised_by WHERE edge_id=$1`, [eid])).map((x) => x.url);
  check('fix1 raised-by same/changed: kept (owner url stays)', (await urlOf(ek.id)).includes('https://p.com/owner-a') && r.data.lists.versionsKept.some((c) => c.id === 'qk'));
  check('fix1 raised-by changed/diff: conflict, owner url kept', (await urlOf(ed.id)).includes('https://p.com/owner-b') && r.data.lists.conflicts.some((c) => c.id === 'qd'));
  await dropCommunity(cid);
}

// ---- Fix 1: a NEW child beneath an owner-deleted question stays a conflict ----
async function fix1ChildBeneathDeleted(ownerTok) {
  const cid = await mkCommunity('Fix1 ChildDeleted', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const v1 = baseSmall({ srcSuffix: 'cd', questions: [{ id: 'p', text: 'Parent', parent: null }] });
  await imp(cid, ownerTok, v1, false);
  const pe = (await sql(`SELECT e.id FROM import_map m JOIN edges e ON e.id=m.edge_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id='p'`, [cid]))[0];
  await sql(`UPDATE edges SET deleted_at=now(), is_hidden=true, delete_batch_id=gen_random_uuid() WHERE id=$1`, [pe.id]);
  const v2 = baseSmall({ srcSuffix: 'cd', questions: [{ id: 'p', text: 'Parent', parent: null }, { id: 'ch', text: 'NewChild', parent: 'p' }] });
  const r = await imp(cid, ownerTok, v2, false);
  check('fix1 new child beneath a deleted question is a conflict', r.data.lists.conflicts.some((c) => c.id === 'ch') && r.data.lists.versionsKept.some((c) => c.id === 'p'), JSON.stringify(r.data.lists));
  await dropCommunity(cid);
}

// ---- Fix 1: a dry run between imports records nothing ----
async function fix1DryRunRecordsNothing(ownerTok) {
  const cid = await mkCommunity('Fix1 DryRun', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const v1 = baseSmall({ srcSuffix: 'dr', questions: [{ id: 'q', text: 'Q', parent: null }] });
  await imp(cid, ownerTok, v1, false);
  const qc = (await sql(`SELECT c.id FROM import_map m JOIN edges e ON e.id=m.edge_id JOIN concepts c ON c.id=e.child_id WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id='q'`, [cid]))[0];
  await sql(`UPDATE concepts SET name='OwnerName' WHERE id=$1`, [qc.id]);
  const v2 = baseSmall({ srcSuffix: 'dr', questions: [{ id: 'q', text: 'FileName', parent: null }] });
  const mapBefore = JSON.stringify(await sql(`SELECT imported_text FROM import_map m WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id='q'`, [cid]));
  const d = await imp(cid, ownerTok, v2, true);
  const mapAfter = JSON.stringify(await sql(`SELECT imported_text FROM import_map m WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='question' AND m.external_id='q'`, [cid]));
  check('fix1 dry run reports the conflict', d.data.lists.conflicts.some((c) => c.id === 'q'));
  check('fix1 dry run records nothing (import_map unchanged)', mapBefore === mapAfter);
  await dropCommunity(cid);
}

// ---- Fix 2: the old-file warning ----
async function fix2(ownerTok) {
  const cid = await mkCommunity('Fix2', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const mk = (num, exportId, prevId) => baseSmall({ srcSuffix: 'f2', exportId, prevId, updateNumber: num, questions: [{ id: 'q', text: 'Q' + num, parent: null }] });
  await imp(cid, ownerTok, mk(2, 'exp2', 'exp1'), false);
  const same = await imp(cid, ownerTok, mk(2, 'exp2', 'exp1'), true);
  check('fix2: same export_id → "you imported last"', /imported last/.test(same.data.lists.fileWarning || ''), same.data.lists.fileWarning);
  const details = mk(2, 'exp2', 'exp1');
  details.source.generated_on = '2027-01-01';
  const sameQuestions = await imp(cid, ownerTok, details, true);
  check('fix2: same export_id, other content → not called the same file', /same questions as your last import, on .*but other details/.test(sameQuestions.data.lists.fileWarning || '') && !/file you imported last/.test(sameQuestions.data.lists.fileWarning || ''), sameQuestions.data.lists.fileWarning);
  const older = await imp(cid, ownerTok, mk(1, 'exp1', null), true);
  check('fix2: lower update_number → older/separate warning', /older than your last import/.test(older.data.lists.fileWarning || ''), older.data.lists.fileWarning);
  const notBuilt = await imp(cid, ownerTok, mk(3, 'exp3', 'somethingElse'), true);
  check('fix2: one higher but wrong previous → not-built warning', /not built from your last import/.test(notBuilt.data.lists.fileWarning || ''), notBuilt.data.lists.fileWarning);
  const jump = await imp(cid, ownerTok, mk(5, 'exp5', 'exp4'), true);
  check('fix2: a jump of more than one → no message', !jump.data.lists.fileWarning, jump.data.lists.fileWarning);
  const noFields = await imp(cid, ownerTok, baseSmall({ srcSuffix: 'f2', questions: [{ id: 'q', text: 'Q', parent: null }] }), true);
  check('fix2: a source without export fields → no message', !noFields.data.lists.fileWarning, noFields.data.lists.fileWarning);
  await dropCommunity(cid);
}

// ---- Validation: one wrong example of each new field stops the import ----
async function validationCases(ownerTok) {
  const cid = await mkCommunity('Validation', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const base = (over) => baseSmall({ srcSuffix: 'v', questions: over.questions, answers: over.answers || [] });
  const cases = [
    ['drawn_from bad ref', base({ questions: [{ id: 'q1', text: 'A', parent: null, drawn_from: ['ghost'] }] }), /drawn_from references a missing/],
    ['cause bad value', base({ questions: [{ id: 'q1', text: 'A', parent: null, cause: 'whatever' }] }), /cause must be/],
    ['approaches too few items', base({ questions: [{ id: 'q1', text: 'A', parent: null, approaches: { kind: 'approaches', choice: 'c', items: [{ id: 'a1', name: 'n', description: 'd', questions: ['q1'] }] } }] }), /approaches must have 2–8/],
    ['approaches question not a sub-question', base({ questions: [{ id: 'q1', text: 'A', parent: null, approaches: { kind: 'approaches', choice: 'c', items: [{ id: 'a1', name: 'n', description: 'd', questions: ['q2'] }, { id: 'a2', name: 'n2', description: 'd2', questions: ['q2'] }] } }, { id: 'q2', text: 'B', parent: null }] }), /not its sub-question/],
    ['code_url not http', base({ questions: [{ id: 'q1', text: 'A', parent: null }], answers: [{ id: 'a1', question: 'q1', url: 'https://e.com/x', title: 'T', published_on: '2025-01-01', code_url: 'ftp://x' }] }), /code_url must be an http/],
    ['names bad kind', base({ questions: [{ id: 'q1', text: 'A', parent: null }], answers: [{ id: 'a1', question: 'q1', url: 'https://e.com/x', title: 'T', published_on: '2025-01-01', names: [{ kind: 'nope', text: 't' }] }] }), /names.kind must be/],
    ['bears_on bad ref', base({ questions: [{ id: 'q1', text: 'A', parent: null }], answers: [{ id: 'a1', question: 'q1', url: 'https://e.com/x', title: 'T', published_on: '2025-01-01', bears_on: [{ answer: 'ghost', kind: 'qualifies', text: 't' }] }] }), /bears_on references a missing/],
  ];
  for (const [label, file, rx] of cases) {
    const r = await imp(cid, ownerTok, file, true);
    check(`validation: ${label} → 400 invalid_import`, r.status === 400 && r.data.code === 'invalid_import' && r.data.invalid.some((e) => rx.test(e.reason)), JSON.stringify(r.data && (r.data.invalid || r.data)));
  }
  check('validation: nothing created', (await sql(`SELECT COUNT(*)::int c FROM import_sources WHERE community_id=$1`, [cid]))[0].c === 0);
  await dropCommunity(cid);
}

// ---- Permissions ----
async function permissions(owner, reader, contrib, ownerTok, readerTok, contribTok) {
  const cid = await mkCommunity('Perms', 'curated', owner);
  await addOwner(cid, owner); await addContributor(cid, contrib);
  const file = baseSmall({ srcSuffix: 'perm', questions: [{ id: 'q', text: 'Q', parent: null }] });
  check('perm: owner can import (200)', (await imp(cid, ownerTok, file, true)).status === 200);
  check('perm: contributor cannot import (403 curated_owner_only)', (await imp(cid, contribTok, file, true)).data.code === 'curated_owner_only');
  check('perm: reader cannot import (403 curated_owner_only)', (await imp(cid, readerTok, file, true)).data.code === 'curated_owner_only');
  check('perm: guest cannot import (401)', (await imp(cid, null, file, true)).status === 401);
  const open = await mkCommunity('Perms Open', 'open', owner); await addOwner(open, owner);
  check('perm: open community import refused (403 curated_only)', (await imp(open, ownerTok, file, true)).data.code === 'curated_only');
  await dropCommunity(cid); await dropCommunity(open);
}

(async () => {
  try { await run(); }
  catch (e) { console.error(e); failed++; results.push(`- [ ] FAIL: harness error — ${e.message}`); }
  finally {
    // cleanup
    for (const cid of created.communities) { try { await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]); await pool.query('DELETE FROM communities WHERE id=$1', [cid]); } catch (_) {} }
    for (const uid of created.users) { try { await pool.query('DELETE FROM users WHERE id=$1', [uid]); } catch (_) {} }
    if (server) server.kill();
    fs.writeFileSync(path.join(__dirname, 'test-results-section-85a.md'), `# Phase 85a test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    await pool.end();
    process.exit(failed ? 1 : 0);
  }
})();
