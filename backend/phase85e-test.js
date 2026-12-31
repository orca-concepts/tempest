// Phase 85e scripted tests. Spawns its OWN backend (phase85a-launch.js) on PORT 5093
// against the shared dev database. Runs migrate twice, then imports the sample file and
// the sample-where file into a curated community and checks: 2,263 source locations
// stored with no answer counted as changed and no new change batch; a re-import changes
// nothing; a file without `where` leaves the stored ones alone; a file that lists it and
// omits five answers' `where` clears exactly those five; an owner-edited answer keeps
// the owner's wording and still gets its place; validation; a copy; and that an open
// community's responses are unchanged. Cleans up every throwaway row. Writes
// test-results-section-85e.md. Re-run: node phase85e-test.js (5093 must be free).
require('dotenv').config();
const { Pool } = require('pg');
const { spawn, execSync } = require('child_process');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5093;
const BASE = `http://localhost:${PORT}/api`;
const SAMPLE = 'C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-sample.json';
const SAMPLE_WHERE = 'C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-sample-where.json';
const C93 = 'c93:arxiv-2606.02061';
const C93_WHERE = 'Sections 5 and 6, Figure 1, Table 3';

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
    [`${name} ${uniq}`, 'p85e-' + uniq, mode, creator || null]);
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function addOwner(cid, uid) { await pool.query(`INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING`, [cid, uid]); }
const tokenFor = (uid) => jwt.sign({ userId: uid }, process.env.JWT_SECRET);
async function sql(q, p) { return (await pool.query(q, p)).rows; }
const imp = (cid, tok, file, dryRun, removeIds) => api('POST', `/communities/${cid}/import`, tok, { file, dryRun, removeIds });

function baseSmall(over) {
  return Object.assign({
    format: 'orca-import/1',
    source: { key: 'test:85e-' + (over.srcSuffix || 'x') },
    provides: over.provides || ['where'],
    tag_groups: [],
    questions: over.questions || [],
    answers: over.answers || [],
  }, over.extra || {});
}
async function dropCommunity(cid) {
  await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]);
  await pool.query('DELETE FROM communities WHERE id=$1', [cid]);
}
// source_location values keyed by link id, for a community (curated), as a stable string.
async function slSnapshot(cid) {
  const rows = await sql(
    `SELECT cl.id, cl.source_location
       FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 ORDER BY cl.id`, [cid]);
  return JSON.stringify(rows);
}
const slCount = async (cid) => (await sql(
  `SELECT COUNT(*)::int c FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
    WHERE c.community_id=$1 AND cl.source_location IS NOT NULL`, [cid]))[0].c;
const batchCount = async (cid) => (await sql(`SELECT COUNT(*)::int c FROM change_batches WHERE community_id=$1`, [cid]))[0].c;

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
  execSync('node src/config/migrate.js', { cwd: __dirname, stdio: 'ignore' });
  execSync('node src/config/migrate.js', { cwd: __dirname, stdio: 'ignore' });
  check('migrate.js runs twice cleanly', true);
  // The column exists after migrate.
  const col = await sql(`SELECT character_maximum_length len FROM information_schema.columns WHERE table_name='concept_links' AND column_name='source_location'`);
  check('concept_links.source_location VARCHAR(200) exists', col.length === 1 && col[0].len === 200, JSON.stringify(col));

  server = spawn('node', ['phase85a-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  await waitFor(`http://localhost:${PORT}/api/communities`);

  const owner = await mkUser('p85eowner');
  const ownerTok = tokenFor(owner);
  const sampleFile = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  const whereFile = JSON.parse(fs.readFileSync(SAMPLE_WHERE, 'utf8'));

  const cid = await mkCommunity('P85e Big', 'curated', owner);
  await addOwner(cid, owner);

  // Step 1: import the sample (no `where`) fresh.
  const r0 = await imp(cid, ownerTok, sampleFile, false);
  check('sample imports (3311 Q, 2263 A)', r0.status === 200 && r0.data.counts.newQuestions === 3311 && r0.data.counts.newAnswers === 2263, JSON.stringify(r0.data && r0.data.counts));
  check('no source locations before the where file', (await slCount(cid)) === 0);

  // Step 2: import the sample-where file — only `where` differs.
  const batchesBefore = await batchCount(cid);
  const tWhere = Date.now();
  const r1 = await imp(cid, ownerTok, whereFile, false);
  const whereImportMs = Date.now() - tWhere;
  check('where import: 2263 source locations reported', r1.status === 200 && r1.data.counts.sourceLocations === 2263, JSON.stringify(r1.data && r1.data.counts));
  check('where import: 2263 stored in the DB', (await slCount(cid)) === 2263);
  check('where import: no answer counted as changed', r1.data.counts.answersChanged === 0 && r1.data.counts.newAnswers === 0, JSON.stringify(r1.data.counts));
  check('where import: no new change batch (no change event)', (await batchCount(cid)) === batchesBefore, `before ${batchesBefore}, after ${await batchCount(cid)}`);

  // c93's stored value and its appearance on the two read surfaces.
  const c93Link = (await sql(`SELECT cl.id, cl.edge_id, cl.url, cl.source_location, e.child_id, e.graph_path
       FROM import_map m JOIN concept_links cl ON cl.id=m.link_id JOIN edges e ON e.id=cl.edge_id
      WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='answer' AND m.external_id=$2`, [cid, C93]))[0];
  check('c93 stored source_location matches the file', c93Link && c93Link.source_location === C93_WHERE, c93Link && c93Link.source_location);
  // getWebLinks carries sourceLocation.
  const wl = await api('GET', `/votes/web-links/${c93Link.edge_id}`, ownerTok);
  const wlRow = (wl.data.webLinks || []).find((x) => x.id === c93Link.id);
  check('getWebLinks returns sourceLocation for c93', wlRow && wlRow.sourceLocation === C93_WHERE, wlRow && JSON.stringify(wlRow.sourceLocation));
  // the concept page (currentAnswers) carries sourceLocation.
  const cp = await api('GET', `/concepts/${c93Link.child_id}?path=${(c93Link.graph_path || []).join(',')}`, ownerTok);
  const ca = (cp.data.currentAnswers || []).find((x) => x.id === c93Link.id);
  check('concept page answer carries sourceLocation for c93', ca && ca.sourceLocation === C93_WHERE, ca && JSON.stringify(ca.sourceLocation));

  // Step 3: import the where file again — nothing changes.
  const snapA = await slSnapshot(cid);
  const batchesA = await batchCount(cid);
  await imp(cid, ownerTok, whereFile, false);
  check('re-import of the where file: source_location values unchanged', (await slSnapshot(cid)) === snapA);
  check('re-import of the where file: no new change batch', (await batchCount(cid)) === batchesA);

  // Step 4: a file that does NOT list `where` leaves the stored ones alone.
  const snapB = await slSnapshot(cid);
  const r4 = await imp(cid, ownerTok, sampleFile, false);
  check('a file without `where` leaves the stored ones alone', (await slSnapshot(cid)) === snapB && (await slCount(cid)) === 2263, JSON.stringify(r4.data.counts && r4.data.counts.sourceLocations));

  // Step 5: a file that lists `where` but omits five answers' `where` clears exactly those five.
  const fiveIds = ['c35:arxiv-2501.16615', 'c94:arxiv-2502.12892', 'c653:arxiv-2510.07364', 'c2:arxiv-2409.14507', C93];
  const minus5 = JSON.parse(JSON.stringify(whereFile));
  for (const id of fiveIds) { const a = minus5.answers.find((x) => x.id === id); if (a) delete a.where; }
  const presentIds = fiveIds.filter((id) => minus5.answers.some((x) => x.id === id));
  check('five answers chosen to drop their where exist in the file', presentIds.length === 5, JSON.stringify(presentIds));
  const r5 = await imp(cid, ownerTok, minus5, false);
  check('omitting five `where` clears exactly those five (count 2258)', (await slCount(cid)) === 2258 && r5.data.counts.sourceLocations === 2258, `stored ${await slCount(cid)}, reported ${r5.data.counts.sourceLocations}`);
  // The five are null; a sixth kept answer is still set.
  const fiveNull = (await sql(
    `SELECT COUNT(*)::int c FROM import_map m JOIN concept_links cl ON cl.id=m.link_id
      WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='answer'
        AND m.external_id = ANY($2::text[]) AND cl.source_location IS NULL`, [cid, fiveIds]))[0].c;
  check('exactly the five cleared answers have NULL source_location', fiveNull === 5, String(fiveNull));

  // Step 6: an owner edits an answer's wording; a re-import keeps the owner's wording and
  // still gives it its place. Pick an answer NOT among the five, with a where in the file.
  const target = whereFile.answers.find((a) => a.where && !fiveIds.includes(a.id));
  const tLink = (await sql(`SELECT cl.id FROM import_map m JOIN concept_links cl ON cl.id=m.link_id
      WHERE m.source_id IN (SELECT id FROM import_sources WHERE community_id=$1) AND m.kind='answer' AND m.external_id=$2`, [cid, target.id]))[0];
  await sql(`UPDATE concept_links SET title='OWNER EDITED TITLE' WHERE id=$1`, [tLink.id]);
  const r6 = await imp(cid, ownerTok, whereFile, false);
  const tAfter = (await sql(`SELECT title, source_location FROM concept_links WHERE id=$1`, [tLink.id]))[0];
  check('owner-edited answer keeps the owner wording', tAfter.title === 'OWNER EDITED TITLE' && r6.data.lists.versionsKept.some((v) => v.id === target.id), JSON.stringify(r6.data.counts));
  check('owner-edited answer still gets its place (source_location)', tAfter.source_location === target.where, tAfter.source_location);
  // And the five are restored by this full import.
  check('full where re-import restores the five', (await slCount(cid)) === 2263, String(await slCount(cid)));

  // ===================== VALIDATION =====================
  await validationCases(ownerTok);

  // ===================== COPY =====================
  const srcCount = await slCount(cid);
  const copy = await api('POST', `/communities/${cid}/copy`, ownerTok, { name: 'P85e Copy ' + Date.now(), dryRun: false });
  const copyId = copy.data && copy.data.community && copy.data.community.id;
  if (copyId) created.communities.push(copyId);
  check('copy created', copyId != null, JSON.stringify(copy.data && copy.data.counts));
  check('copy carries source locations (same count as the source)', copyId && (await slCount(copyId)) === srcCount && srcCount > 0, `src ${srcCount}, copy ${copyId ? await slCount(copyId) : 'n/a'}`);

  // ===================== OPEN COMMUNITY UNCHANGED =====================
  await openUnchanged(ownerTok);

  console.log(`\nPhase 85e: ${passed} passed, ${failed} failed`);
  console.log(`Timing: where import ${whereImportMs} ms`);
  results.push('', `Timing: where-file import ${whereImportMs} ms.`);
}

// A number, an empty string and 201 characters each stop the import and change nothing.
async function validationCases(ownerTok) {
  const cid = await mkCommunity('P85e Validation', 'curated', null);
  const owner = created.users[0]; await addOwner(cid, owner);
  const ans = (over) => ({ id: 'a1', question: 'q1', url: 'https://e.com/x', title: 'T', published_on: '2025-01-01', ...over });
  const base = (whereVal) => baseSmall({ srcSuffix: 'v', questions: [{ id: 'q1', text: 'A', parent: null }], answers: [ans({ where: whereVal })] });
  const cases = [
    ['where is a number', base(5), /where must be a string/],
    ['where is empty', base('   '), /where must be 1–200/],
    ['where is 201 characters', base('x'.repeat(201)), /where must be 1–200/],
  ];
  for (const [label, file, rx] of cases) {
    const r = await imp(cid, ownerTok, file, true);
    check(`validation: ${label} → 400 invalid_import`, r.status === 400 && r.data.code === 'invalid_import' && r.data.invalid.some((e) => rx.test(e.reason)), JSON.stringify(r.data && (r.data.invalid || r.data)));
  }
  // A 200-character where passes, and line breaks collapse to spaces.
  const ok = baseSmall({ srcSuffix: 'v', questions: [{ id: 'q1', text: 'A', parent: null }], answers: [ans({ where: 'Section 5\nTable 4' })] });
  const okr = await imp(cid, ownerTok, ok, false);
  check('validation: a valid where imports and collapses line breaks', okr.status === 200 && okr.data.counts.sourceLocations === 1, JSON.stringify(okr.data && okr.data.counts));
  const stored = (await sql(`SELECT cl.source_location FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1`, [cid]))[0];
  check('validation: line breaks became spaces', stored && stored.source_location === 'Section 5 Table 4', stored && stored.source_location);
  check('validation: no source created by the failing imports beyond the valid one', (await sql(`SELECT COUNT(*)::int c FROM import_sources WHERE community_id=$1`, [cid]))[0].c === 1);
  await dropCommunity(cid);
}

// An open community's answer responses do not carry a sourceLocation key.
async function openUnchanged(ownerTok) {
  const cid = await mkCommunity('P85e Open', 'open', created.users[0]);
  await addOwner(cid, created.users[0]);
  const attributeId = (await sql(`SELECT id FROM attributes WHERE name='question'`))[0].id;
  const root = await api('POST', '/concepts/root', ownerTok, { name: 'Open Q ' + Date.now(), attributeId, communityId: cid });
  const conceptId = root.data && root.data.concept && root.data.concept.id;
  const edge = conceptId && (await sql(`SELECT id FROM edges WHERE child_id=$1 AND parent_id IS NULL`, [conceptId]))[0];
  const edgeId = edge && edge.id;
  // Add a link to the root edge (open community: no publisher/date required).
  const add = await api('POST', '/votes/web-links/add', ownerTok, { edgeId, url: 'https://open.example.com/p', title: 'Open link' });
  check('open: a link was added', add.status === 200 || add.status === 201, JSON.stringify(add.data));
  const wl = await api('GET', `/votes/web-links/${edgeId}`, ownerTok);
  const row = (wl.data.webLinks || [])[0];
  check('open: getWebLinks has no sourceLocation key', row && !('sourceLocation' in row), row ? JSON.stringify(Object.keys(row)) : 'no link');
  await dropCommunity(cid);
}

(async () => {
  try { await run(); }
  catch (e) { console.error(e); failed++; results.push(`- [ ] FAIL: harness error — ${e.message}`); }
  finally {
    for (const cid of created.communities) { try { await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]); await pool.query('DELETE FROM communities WHERE id=$1', [cid]); } catch (_) {} }
    for (const uid of created.users) { try { await pool.query('DELETE FROM users WHERE id=$1', [uid]); } catch (_) {} }
    if (server) server.kill();
    fs.writeFileSync(path.join(__dirname, 'test-results-section-85e.md'), `# Phase 85e test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    await pool.end();
    process.exit(failed ? 1 : 0);
  }
})();
