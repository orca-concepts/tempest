// Phase 84 tests: copies that can be updated (84a-3), a deleted answer stays deleted
// (84a-2), the method field (84b), and related communities (84c). Modeled on
// phase83-test.js / phase74c-test.js / phase75c-test.js: spawns its OWN backend
// (phase84-launch.js, which stubs Safe Browsing to flag "unsafe-sentinel" URLs) on
// PORT 5090, drives the real HTTP endpoints, and cleans up every row. 84a-1 (showCard
// isReady) is a frontend-only change, checked in the browser, not here.
//
// Re-run: node phase84-test.js   (needs port 5090 free)
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5090;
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
const trackCommunity = (id) => { if (id && !created.communities.includes(id)) created.communities.push(id); };

async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id`,
    [`${name} ${u}`, 'p84-' + u, mode]
  );
  trackCommunity(r.rows[0].id);
  return r.rows[0].id;
}
async function mkUser(username) {
  const u = username + uniq();
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function addOwner(cid, uid) {
  await pool.query(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [cid, uid]);
}
async function addContributor(cid, uid) {
  await pool.query(`INSERT INTO community_contributors (community_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [cid, uid]);
}

// Raw concept/edge/answer builders (for the related-communities data).
let attrId;
async function mkConcept(name, cid, exact = false) {
  const nm = exact ? name : (name + ' ' + uniq());
  const r = await pool.query(`INSERT INTO concepts (name, community_id, created_by) VALUES ($1,$2,NULL) RETURNING id`, [nm, cid]);
  return r.rows[0].id;
}
async function mkEdge(parentId, childId, graphPath, opts = {}) {
  const lit = '{' + graphPath.join(',') + '}';
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by, is_hidden, deleted_at, legal_hold, delete_batch_id)
     VALUES ($1,$2,$3::int[],$4,NULL,$5,$6,$7,$8) RETURNING id`,
    [parentId, childId, lit, attrId, !!opts.hidden || !!opts.deleted, opts.deleted ? new Date() : null,
     !!opts.legalHold, opts.deleted ? '44444444-4444-4444-4444-444444444444' : null]
  );
  return r.rows[0].id;
}
async function mkAnswer(edgeId, url, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by, legal_hold)
     VALUES ($1,$2,$3,'c','2024-01-01','V',NULL,$4) RETURNING id`,
    [edgeId, url, opts.title || 'P', !!opts.legalHold]
  );
  return r.rows[0].id;
}

// Build a curated community with one question+answer per URL (for related tests).
async function buildUrlCommunity(label, urls, ownerId) {
  const cid = await mkCommunity(label, 'curated');
  await addOwner(cid, ownerId);
  const root = await mkConcept(label + ' root', cid);
  await mkEdge(null, root, []);
  for (const url of urls) {
    const q = await mkConcept(label + ' q', cid);
    const e = await mkEdge(root, q, [root]);
    await mkAnswer(e, url);
  }
  return cid;
}
async function deleteCommunity(cid) {
  await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
  await pool.query('DELETE FROM community_owners WHERE community_id=$1', [cid]).catch(() => {});
  await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
}

// orca-import/1 file builder.
function baseFile(sourceKey, questions, answers, tagGroups) {
  return { format: 'orca-import/1', source: { key: sourceKey }, tag_groups: tagGroups || [], questions: questions || [], answers: answers || [] };
}
async function runImport(cid, file, token, { dryRun = false, removeIds } = {}) {
  return api('POST', `/communities/${cid}/import`, token, { file, dryRun, removeIds: removeIds || [] });
}
async function copyCommunity(srcId, token, extra = {}) {
  const r = await api('POST', `/communities/${srcId}/copy`, token, { name: 'Copy ' + uniq(), dryRun: false, ...extra });
  if (r.data && r.data.community) trackCommunity(r.data.community.id);
  return r;
}

let serverProc;
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}
function startServer() {
  return new Promise((resolve, reject) => {
    serverProc = spawn(process.execPath, ['phase84-launch.js'], {
      cwd: __dirname, env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const onData = (d) => { out += d.toString(); if (out.includes('Server is running on port')) resolve(); };
    serverProc.stdout.on('data', onData);
    serverProc.stderr.on('data', (d) => { out += d.toString(); });
    setTimeout(() => reject(new Error('server did not start:\n' + out)), 15000);
  });
}

(async () => {
  try {
    attrId = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} is busy`);
    await startServer();

    const owner = await mkUser('p84owner');
    const reader = await mkUser('p84reader');
    const contributor = await mkUser('p84contrib');
    const ownerTok = tokenFor(owner);
    const readerTok = tokenFor(reader);
    const contribTok = tokenFor(contributor);

    // ===================================================================
    // A. Copy keeps the import record: re-importing the same file into a copy
    //    changes nothing; a changed file applies once; a second import is a no-op.
    // ===================================================================
    {
      const srcKey = 'p84:A:' + uniq();
      const C1 = await mkCommunity('A src', 'curated');
      await addOwner(C1, owner);
      const F1 = baseFile(srcKey,
        [{ id: 'q1', text: 'A Root', parent: null }, { id: 'q2', text: 'A Child', parent: 'q1' }],
        [{ id: 'a1', question: 'q1', url: 'https://p84a.example/' + uniq(), title: 'T1', published_on: '2024-02-01' },
         { id: 'a2', question: 'q2', url: 'https://p84a.example/' + uniq(), title: 'T2', published_on: '2024-03-01' }]);

      const imp1 = await runImport(C1, F1, ownerTok);
      check('A: first import creates questions + answers', imp1.status === 200 && imp1.data.counts.newQuestions === 2 && imp1.data.counts.newAnswers === 2, JSON.stringify(imp1.data && imp1.data.counts));

      const re = await runImport(C1, F1, ownerTok);
      check('A: re-import into the original changes nothing',
        re.status === 200 && re.data.counts.newQuestions === 0 && re.data.counts.newAnswers === 0 && re.data.counts.conflicts === 0 && re.data.counts.renamed === 0 && re.data.counts.moved === 0,
        JSON.stringify(re.data && re.data.counts));

      const cp = await copyCommunity(C1, ownerTok);
      check('A: copy succeeds', cp.status === 201 && cp.data.community, JSON.stringify(cp.data));
      const C2 = cp.data.community.id;

      const impCopy = await runImport(C2, F1, ownerTok);
      check('A: importing the same file into the copy adds/changes nothing (84a-3)',
        impCopy.status === 200 && impCopy.data.counts.newQuestions === 0 && impCopy.data.counts.newAnswers === 0 && impCopy.data.counts.conflicts === 0 && impCopy.data.counts.renamed === 0 && impCopy.data.counts.moved === 0,
        JSON.stringify(impCopy.data && impCopy.data.counts));

      // Changed file: reword q2, add a new answer a3 on q1.
      const F2 = baseFile(srcKey,
        [{ id: 'q1', text: 'A Root', parent: null }, { id: 'q2', text: 'A Child reworded', parent: 'q1' }],
        [{ id: 'a1', question: 'q1', url: F1.answers[0].url, title: 'T1', published_on: '2024-02-01' },
         { id: 'a2', question: 'q2', url: F1.answers[1].url, title: 'T2', published_on: '2024-03-01' },
         { id: 'a3', question: 'q1', url: 'https://p84a.example/' + uniq(), title: 'T3', published_on: '2024-04-01' }]);
      const impChanged = await runImport(C2, F2, ownerTok);
      check('A: a changed file applies one rename and one new answer in the copy',
        impChanged.status === 200 && impChanged.data.counts.renamed === 1 && impChanged.data.counts.newAnswers === 1 && impChanged.data.counts.conflicts === 0,
        JSON.stringify(impChanged.data && impChanged.data.counts));
      const impChanged2 = await runImport(C2, F2, ownerTok);
      check('A: a second import of the changed file changes nothing',
        impChanged2.status === 200 && impChanged2.data.counts.newQuestions === 0 && impChanged2.data.counts.newAnswers === 0 && impChanged2.data.counts.renamed === 0 && impChanged2.data.counts.conflicts === 0,
        JSON.stringify(impChanged2.data && impChanged2.data.counts));
    }

    // ===================================================================
    // B. 84a-2: a deleted answer stays deleted (conflict, not re-created) — in the
    //    original and in a copy made after the deletion.
    // ===================================================================
    {
      const srcKey = 'p84:B:' + uniq();
      const C1 = await mkCommunity('B src', 'curated');
      await addOwner(C1, owner);
      const url1 = 'https://p84b.example/' + uniq();
      const F = baseFile(srcKey,
        [{ id: 'q1', text: 'B Root', parent: null }],
        [{ id: 'a1', question: 'q1', url: url1, title: 'T1', published_on: '2024-02-01' },
         { id: 'a2', question: 'q1', url: 'https://p84b.example/' + uniq(), title: 'T2', published_on: '2024-02-02' }]);
      await runImport(C1, F, ownerTok);

      // Owner deletes answer a1 via the real endpoint (clears import_map.link_id).
      const linkRow = await pool.query(
        `SELECT link_id FROM import_map im JOIN import_sources s ON s.id = im.source_id
          WHERE s.community_id = $1 AND im.kind='answer' AND im.external_id='a1'`, [C1]);
      const a1LinkId = linkRow.rows[0].link_id;
      const del = await api('POST', '/votes/web-links/remove', ownerTok, { linkId: a1LinkId });
      check('B: owner deletes answer a1', del.status === 200, JSON.stringify(del.data));
      const mapAfter = await pool.query(
        `SELECT link_id FROM import_map im JOIN import_sources s ON s.id = im.source_id
          WHERE s.community_id = $1 AND im.kind='answer' AND im.external_id='a1'`, [C1]);
      check('B: the a1 map row survives with link_id NULL', mapAfter.rows.length === 1 && mapAfter.rows[0].link_id === null, JSON.stringify(mapAfter.rows));

      const reimp = await runImport(C1, F, ownerTok);
      // Phase 85a (fix 1): the file did not change a1, so the owner deletion is "kept",
      // not a conflict — but a1 is still never re-created.
      const a1Kept = (reimp.data.lists.versionsKept || []).some((c) => c.id === 'a1');
      check('B: re-import keeps the owner deletion of a1 and does not re-create it (fix 1)',
        reimp.status === 200 && reimp.data.counts.newAnswers === 0 && a1Kept && reimp.data.counts.conflicts === 0, JSON.stringify({ counts: reimp.data.counts, versionsKept: reimp.data.lists.versionsKept }));
      const a1Count = await pool.query(
        `SELECT COUNT(*)::int c FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
          WHERE c.community_id=$1 AND cl.url=$2`, [C1, url1]);
      check('B: a1 is not back in the original', a1Count.rows[0].c === 0, JSON.stringify(a1Count.rows));

      // A copy made AFTER the deletion also keeps a1 deleted.
      const cp = await copyCommunity(C1, ownerTok);
      const C3 = cp.data.community.id;
      const reimpCopy = await runImport(C3, F, ownerTok);
      // Fix 1: a not-copied answer (no recorded version in the copy) counts as
      // "same / deleted" → kept, never re-created, wording never recorded.
      const a1KeptCopy = (reimpCopy.data.lists.versionsKept || []).some((c) => c.id === 'a1');
      const a1CountCopy = await pool.query(
        `SELECT COUNT(*)::int c FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
          WHERE c.community_id=$1 AND cl.url=$2`, [C3, url1]);
      check('B: in a copy made after the deletion, a1 is kept and not re-created (fix 1)',
        reimpCopy.status === 200 && reimpCopy.data.counts.newAnswers === 0 && a1KeptCopy && reimpCopy.data.counts.conflicts === 0 && a1CountCopy.rows[0].c === 0,
        JSON.stringify({ counts: reimpCopy.data.counts, back: a1CountCopy.rows[0].c }));
    }

    // ===================================================================
    // C. 84a-3: a not-copied item keeps a stripped import_map row; the file cannot
    //    bring it back in the copy.
    // ===================================================================
    {
      const srcKey = 'p84:C:' + uniq();
      const C4 = await mkCommunity('C src', 'curated');
      await addOwner(C4, owner);
      const F = baseFile(srcKey,
        [{ id: 'root', text: 'C Root', parent: null },
         { id: 'qh', text: 'C Hidden Q ' + uniq(), parent: 'root' },
         { id: 'qd', text: 'C Deleted Q ' + uniq(), parent: 'root' },
         { id: 'ql', text: 'C Legal Q ' + uniq(), parent: 'root' }],
        [{ id: 'ah', question: 'qh', url: 'https://p84c.example/' + uniq(), title: 'TH', published_on: '2024-02-01' },
         { id: 'ad', question: 'qd', url: 'https://p84c.example/' + uniq(), title: 'TD', published_on: '2024-02-02' },
         { id: 'al', question: 'ql', url: 'https://p84c.example/' + uniq(), title: 'TL', published_on: '2024-02-03' }]);
      await runImport(C4, F, ownerTok);
      const names = { qh: F.questions[1].text, qd: F.questions[2].text, ql: F.questions[3].text };

      const eids = {};
      for (const ext of ['qh', 'qd', 'ql']) {
        const r = await pool.query(
          `SELECT edge_id FROM import_map im JOIN import_sources s ON s.id=im.source_id
            WHERE s.community_id=$1 AND im.kind='question' AND im.external_id=$2`, [C4, ext]);
        eids[ext] = r.rows[0].edge_id;
      }
      await pool.query('UPDATE edges SET is_hidden=true WHERE id=$1', [eids.qh]);
      await pool.query("UPDATE edges SET is_hidden=true, deleted_at=now(), delete_batch_id='44444444-4444-4444-4444-444444444444' WHERE id=$1", [eids.qd]);
      await pool.query('UPDATE edges SET legal_hold=true WHERE id=$1', [eids.ql]);

      const cp = await copyCommunity(C4, ownerTok);
      const C5 = cp.data.community.id;

      // In the copy, the three questions' and answers' map rows are stripped.
      const strip = await pool.query(
        `SELECT im.kind, im.external_id, im.edge_id, im.link_id, im.imported_text, im.imported_parent, im.imported_hash, im.imported_raised_by
           FROM import_map im JOIN import_sources s ON s.id=im.source_id
          WHERE s.community_id=$1 AND im.external_id IN ('qh','qd','ql','ah','ad','al')`, [C5]);
      const allStripped = strip.rows.length === 6 && strip.rows.every((r) =>
        r.edge_id === null && r.link_id === null && r.imported_text === null && r.imported_parent === null && r.imported_hash === null && r.imported_raised_by === null);
      check('C: the copy keeps stripped import_map rows (no edge/link/text/parent/hash/raised_by) for the not-copied items',
        allStripped, JSON.stringify(strip.rows));

      // The not-copied questions are absent from the copy.
      const presentNames = await pool.query(
        `SELECT COUNT(*)::int c FROM concepts WHERE community_id=$1 AND name IN ($2,$3,$4)`,
        [C5, names.qh, names.qd, names.ql]);
      check('C: the hidden/deleted/legal questions are not in the copy', presentNames.rows[0].c === 0, JSON.stringify(presentNames.rows));

      // Importing the file into the copy does not bring them back.
      const imp = await runImport(C5, F, ownerTok);
      const presentAfter = await pool.query(
        `SELECT COUNT(*)::int c FROM concepts WHERE community_id=$1 AND name IN ($2,$3,$4)`,
        [C5, names.qh, names.qd, names.ql]);
      check('C: importing the file into the copy does not resurrect the not-copied items',
        imp.status === 200 && presentAfter.rows[0].c === 0, JSON.stringify({ counts: imp.data.counts, back: presentAfter.rows[0].c }));
    }

    // ===================================================================
    // D. Owner rename in the original is still a conflict in the copy; tags are
    //    matched not duplicated; a copy of a copy works.
    // ===================================================================
    {
      const srcKey = 'p84:D:' + uniq();
      const C1 = await mkCommunity('D src', 'curated');
      await addOwner(C1, owner);
      const F = baseFile(srcKey,
        [{ id: 'q1', text: 'D Root', parent: null, tags: { k: ['v1'] } },
         { id: 'q2', text: 'D Child', parent: 'q1', tags: { k: ['v2'] } }],
        [{ id: 'a1', question: 'q1', url: 'https://p84d.example/' + uniq(), title: 'T1', published_on: '2024-02-01' }],
        [{ key: 'k', name: 'Kind', applies_to: 'question', multi: false, show_on_cards: true, values: [{ key: 'v1', label: 'Goal' }, { key: 'v2', label: 'Leaf' }] }]);
      await runImport(C1, F, ownerTok);

      // Owner renames q2's concept in the ORIGINAL.
      const q2concept = (await pool.query(
        `SELECT e.child_id FROM import_map im JOIN import_sources s ON s.id=im.source_id JOIN edges e ON e.id=im.edge_id
          WHERE s.community_id=$1 AND im.kind='question' AND im.external_id='q2'`, [C1])).rows[0].child_id;
      const ren = await api('POST', `/concepts/${q2concept}/rename`, ownerTok, { name: 'D Child renamed in Orca' });
      check('D: owner renames q2 in the original', ren.status === 200, JSON.stringify(ren.data));

      const cp = await copyCommunity(C1, ownerTok);
      const C6 = cp.data.community.id;

      const tgBefore = (await pool.query('SELECT COUNT(*)::int c FROM tag_groups WHERE community_id=$1', [C6])).rows[0].c;
      const imp = await runImport(C6, F, ownerTok);
      // Phase 85a (fix 1): the file never changed q2's wording, so the owner rename is
      // "kept" (not a conflict) in the copy — the owner's text still stays.
      const q2kept = (imp.data.lists.versionsKept || []).some((c) => c.id === 'q2');
      check('D: the owner rename is kept (not a conflict) in the copy (fix 1)', imp.status === 200 && q2kept && imp.data.counts.conflicts === 0, JSON.stringify({ versionsKept: imp.data.lists.versionsKept, conflicts: imp.data.lists.conflicts }));
      // The renamed name is kept (not overwritten by the file's text).
      const keptName = (await pool.query(
        `SELECT c.name FROM import_map im JOIN import_sources s ON s.id=im.source_id JOIN edges e ON e.id=im.edge_id JOIN concepts c ON c.id=e.child_id
          WHERE s.community_id=$1 AND im.kind='question' AND im.external_id='q2'`, [C6])).rows[0].name;
      check("D: the copy keeps the owner's renamed text", keptName === 'D Child renamed in Orca', keptName);
      const tgAfter = (await pool.query('SELECT COUNT(*)::int c FROM tag_groups WHERE community_id=$1', [C6])).rows[0].c;
      check('D: tags are matched, not duplicated, on re-import into the copy', tgBefore === 1 && tgAfter === 1, `${tgBefore} -> ${tgAfter}`);

      // Copy of a copy.
      const cp2 = await copyCommunity(C6, ownerTok);
      check('D: copying a copy works', cp2.status === 201 && cp2.data.community, JSON.stringify(cp2.data && cp2.data.counts));
    }

    // ===================================================================
    // E. Method endpoint: error codes + roles.
    // ===================================================================
    {
      const Cm = await mkCommunity('E curated', 'curated');
      await addOwner(Cm, owner);
      await addContributor(Cm, contributor);
      const Co = await mkCommunity('E open', 'open');
      await addOwner(Co, owner);

      check('E: setMethod on an open community → 403 curated_only',
        (await api('POST', `/communities/${Co}/method`, ownerTok, { method: { papers: 'x' } })).data.code === 'curated_only');
      check('E: reader → 403 curated_owner_only',
        (await api('POST', `/communities/${Cm}/method`, readerTok, { method: { papers: 'x' } })).data.code === 'curated_owner_only');
      check('E: contributor → 403 curated_owner_only (method is owner-only)',
        (await api('POST', `/communities/${Cm}/method`, contribTok, { method: { papers: 'x' } })).data.code === 'curated_owner_only');
      check('E: guest → 401', (await api('POST', `/communities/${Cm}/method`, null, { method: { papers: 'x' } })).status === 401);
      check('E: unknown community → 404', (await api('POST', `/communities/99999999/method`, ownerTok, { method: {} })).status === 404);

      check('E: method not an object → 400 invalid_method',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: 'nope' })).data.code === 'invalid_method');
      check('E: unknown key → 400 invalid_method',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { bogus: 'x' } })).data.code === 'invalid_method');
      check('E: non-string value → 400 invalid_method',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { papers: 5 } })).data.code === 'invalid_method');
      check('E: too long → 400 invalid_method',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { papers: 'x'.repeat(1001) } })).data.code === 'invalid_method');
      check('E: differs on a non-copy → 400 invalid_method',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { differs: 'x' } })).data.code === 'invalid_method');
      check('E: tool_url not http → 400 invalid_url',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { tool_url: 'ftp://x' } })).data.code === 'invalid_url');
      check('E: unsafe tool_url → 400 unsafe_url',
        (await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { tool_url: 'https://unsafe-sentinel.example/tool' } })).data.code === 'unsafe_url');

      const okSave = await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { papers: '  arXiv since 2025  ', placement: 'by the extractor', tool: 'qx', tool_url: 'https://example.com/qx' } });
      check('E: a valid save returns method + methodUpdatedAt (trimmed)',
        okSave.status === 200 && okSave.data.method && okSave.data.method.papers === 'arXiv since 2025' && okSave.data.methodUpdatedAt, JSON.stringify(okSave.data));

      // No-op save does not bump method_updated_at.
      const t1 = okSave.data.methodUpdatedAt;
      await new Promise((r) => setTimeout(r, 15));
      const noop = await api('POST', `/communities/${Cm}/method`, ownerTok, { method: { tool: 'qx', tool_url: 'https://example.com/qx', papers: 'arXiv since 2025', placement: 'by the extractor' } });
      check('E: a no-op save leaves method_updated_at unchanged', noop.status === 200 && noop.data.methodUpdatedAt === t1, `${t1} vs ${noop.data.methodUpdatedAt}`);

      // getCommunityBySlug returns method for curated, null for open.
      const slugRow = (await pool.query('SELECT slug FROM communities WHERE id=$1', [Cm])).rows[0].slug;
      const openSlug = (await pool.query('SELECT slug FROM communities WHERE id=$1', [Co])).rows[0].slug;
      const gm = await api('GET', `/communities/${slugRow}`, null);
      check('E: getCommunityBySlug returns method for curated (to everyone)', gm.status === 200 && gm.data.community.method && gm.data.community.method.tool === 'qx', JSON.stringify(gm.data.community.method));
      const go = await api('GET', `/communities/${openSlug}`, null);
      check('E: getCommunityBySlug returns null method for an open community', go.status === 200 && go.data.community.method === null, JSON.stringify(go.data.community.method));

      // differs allowed on a copy.
      const cp = await copyCommunity(Cm, ownerTok);
      const Ccopy = cp.data.community.id;
      const diffSave = await api('POST', `/communities/${Ccopy}/method`, ownerTok, { method: { differs: 'Placed by hand instead' } });
      check('E: differs is allowed on a copy', diffSave.status === 200 && diffSave.data.method && diffSave.data.method.differs === 'Placed by hand instead', JSON.stringify(diffSave.data));

      // Clearing to empty stores NULL.
      const clear = await api('POST', `/communities/${Cm}/method`, ownerTok, { method: {} });
      check('E: clearing to empty stores null method', clear.status === 200 && clear.data.method === null, JSON.stringify(clear.data));
    }

    // ===================================================================
    // F. Hide endpoint: error codes + roles.
    // ===================================================================
    {
      const Cm = await mkCommunity('F curated', 'curated');
      await addOwner(Cm, owner);
      const Co = await mkCommunity('F open', 'open');
      await addOwner(Co, owner);
      const Other = await mkCommunity('F other', 'curated');
      await addOwner(Other, owner);

      check('F: hide on an open community → 403 curated_only',
        (await api('POST', `/communities/${Co}/related/hide`, ownerTok, { communityId: Other, hidden: true })).data.code === 'curated_only');
      check('F: reader → 403 curated_owner_only',
        (await api('POST', `/communities/${Cm}/related/hide`, readerTok, { communityId: Other, hidden: true })).data.code === 'curated_owner_only');
      check('F: guest → 401',
        (await api('POST', `/communities/${Cm}/related/hide`, null, { communityId: Other, hidden: true })).status === 401);
      check('F: non-boolean hidden → 400',
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: Other, hidden: 'yes' })).status === 400);
      check('F: hiding itself → 400',
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: Cm, hidden: true })).status === 400);
      check('F: unknown community → 404',
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: 99999999, hidden: true })).status === 404);
      check('F: valid hide → ok, idempotent',
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: Other, hidden: true })).status === 200 &&
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: Other, hidden: true })).status === 200);
      check('F: valid unhide → ok, idempotent',
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: Other, hidden: false })).status === 200 &&
        (await api('POST', `/communities/${Cm}/related/hide`, ownerTok, { communityId: Other, hidden: false })).status === 200);
    }

    // ===================================================================
    // G. Related communities.
    // ===================================================================
    {
      // Shared papers across two curated communities with DIFFERENT question wording.
      const shared = [0, 1, 2, 3].map(() => 'https://p84g.example/' + uniq());
      async function buildCommunity(label, urls, opts = {}) {
        const cid = await mkCommunity(label, 'curated');
        await addOwner(cid, owner);
        const root = await mkConcept(label + ' root', cid);
        await mkEdge(null, root, []);
        for (let i = 0; i < urls.length; i++) {
          const q = await mkConcept(label + ' q' + i, cid);
          const e = await mkEdge(root, q, [root], opts.edge || {});
          await mkAnswer(e, urls[i], opts.answer || {});
        }
        return cid;
      }
      const CA = await buildCommunity('G-A', shared);
      const CB = await buildCommunity('G-B', shared); // 4 shared papers, 0 shared questions
      const CC = await buildCommunity('G-C', [shared[0], 'https://p84g.example/' + uniq(), 'https://p84g.example/' + uniq()]); // 1 shared
      const CE = await buildCommunity('G-E', shared, { answer: { legalHold: true } }); // legal-held answers → not counted
      const CH = await buildCommunity('G-H', shared, { edge: { hidden: true } }); // hidden edges → not counted

      const relA = await api('GET', `/communities/${CA}/related`, null);
      const idsA = (relA.data.related || []).map((r) => r.id);
      const cbRow = (relA.data.related || []).find((r) => r.id === CB);
      check('G: same papers, different wording → related (papersInCommon 4, questionsInCommon 0)',
        relA.status === 200 && cbRow && cbRow.papersInCommon === 4 && cbRow.questionsInCommon === 0, JSON.stringify(cbRow));
      check('G: one shared paper is not enough', !idsA.includes(CC), JSON.stringify(idsA));
      check('G: legal-held answers are never counted (CE not related)', !idsA.includes(CE), JSON.stringify(idsA));
      check('G: hidden edges are never counted (CH not related)', !idsA.includes(CH), JSON.stringify(idsA));

      // Untouched copy of CA is not listed on CA's page until differs is filled in.
      const cp = await copyCommunity(CA, ownerTok);
      const CP = cp.data.community.id;
      const relA2 = await api('GET', `/communities/${CA}/related`, null);
      check('G: an untouched copy is not listed on the original', !(relA2.data.related || []).some((r) => r.id === CP), JSON.stringify((relA2.data.related || []).map((r) => r.id)));

      // The original shows on the copy's page either way (before differs).
      const relP1 = await api('GET', `/communities/${CP}/related`, null);
      const caOnP1 = (relP1.data.related || []).find((r) => r.id === CA);
      check("G: the original shows on an untouched copy's page (relation original)", caOnP1 && caOnP1.relation === 'original', JSON.stringify(caOnP1));

      // Fill differs → the copy is now listed on the original.
      await api('POST', `/communities/${CP}/method`, ownerTok, { method: { differs: 'A different arrangement' } });
      const relA3 = await api('GET', `/communities/${CA}/related`, null);
      const cpRow = (relA3.data.related || []).find((r) => r.id === CP);
      check('G: once differs is filled in, the copy is listed on the original (with its differs)',
        !!cpRow && cpRow.relation === 'copy' && cpRow.differs === 'A different arrangement', JSON.stringify(cpRow));
      const relP2 = await api('GET', `/communities/${CP}/related`, null);
      check('G: the original still shows on the copy\'s page after differs is set',
        (relP2.data.related || []).some((r) => r.id === CA && r.relation === 'original'), JSON.stringify((relP2.data.related || []).map((r) => r.id)));

      // Hiding: CB disappears for readers/guests, stays for the owner (hidden:true).
      await api('POST', `/communities/${CA}/related/hide`, ownerTok, { communityId: CB, hidden: true });
      const guestRel = await api('GET', `/communities/${CA}/related`, null);
      check('G: a hidden related community disappears for guests', !(guestRel.data.related || []).some((r) => r.id === CB), JSON.stringify((guestRel.data.related || []).map((r) => r.id)));
      const readerRel = await api('GET', `/communities/${CA}/related`, readerTok);
      check('G: a hidden related community disappears for readers', !(readerRel.data.related || []).some((r) => r.id === CB), JSON.stringify((readerRel.data.related || []).map((r) => r.id)));
      const ownerRel = await api('GET', `/communities/${CA}/related`, ownerTok);
      const cbForOwner = (ownerRel.data.related || []).find((r) => r.id === CB);
      check('G: the owner still sees the hidden one with hidden:true', cbForOwner && cbForOwner.hidden === true, JSON.stringify(cbForOwner));

      // Open community → empty related.
      const Copen = await mkCommunity('G-open', 'open');
      await addOwner(Copen, owner);
      const relOpen = await api('GET', `/communities/${Copen}/related`, null);
      check('G: an open community returns an empty related list', relOpen.status === 200 && Array.isArray(relOpen.data.related) && relOpen.data.related.length === 0, JSON.stringify(relOpen.data));
      check('G: unknown community → 404', (await api('GET', `/communities/99999999/related`, null)).status === 404);

      // Timing on the local DB (should be well under 300ms).
      const t0 = Date.now();
      await api('GET', `/communities/${CA}/related`, null);
      const ms = Date.now() - t0;
      check(`G: related query is fast on the local DB (${ms}ms < 300ms)`, ms < 300, `${ms}ms`);
      results.push(`  (related query time: ${ms}ms)`);
    }

    // ===================================================================
    // H. Phase 84d corrections.
    // ===================================================================
    {
      // Fresh copier users per sub-section: the real-copy daily limit is per user, and
      // `owner` has already made several copies in sections A–G. The copier of each copy
      // is the owner of that copy, so method edits on a copy use its copier's token.
      const copierH1 = await mkUser('p84h1'); const tokH1 = tokenFor(copierH1);
      const copierH2 = await mkUser('p84h2'); const tokH2 = tokenFor(copierH2);
      const copierH3 = await mkUser('p84h3'); const tokH3 = tokenFor(copierH3);

      // H1: the page of a copy of an untouched copy lists its original (relation original).
      const CA = await buildUrlCommunity('H1-A', ['https://p84h.example/' + uniq()], owner);
      const cp1 = await copyCommunity(CA, tokH1); // untouched copy of CA (no differs)
      const CP1 = cp1.data.community.id;
      const cp2 = await copyCommunity(CP1, tokH1); // copy of the untouched copy
      const CP2 = cp2.data.community.id;
      const relCP2 = await api('GET', `/communities/${CP2}/related`, null);
      const origRow = (relCP2.data.related || []).find((r) => r.id === CP1);
      check('H1: a copy of an untouched copy lists its original (relation original)',
        !!origRow && origRow.relation === 'original', JSON.stringify((relCP2.data.related || []).map((r) => ({ id: r.id, rel: r.relation }))));

      // H2: on a copy's page, an independent community with more papers in common comes
      // before another (listed) copy with fewer. Tests the COALESCE(..., false) order.
      const urls8 = Array.from({ length: 8 }, () => 'https://p84h2.example/' + uniq());
      const BIG = await buildUrlCommunity('H2-BIG', urls8, owner); // the "original"
      const meCopy = await copyCommunity(BIG, tokH2); // me: a copy of BIG (8 papers)
      const ME = meCopy.data.community.id;
      const IND = await buildUrlCommunity('H2-IND', urls8, owner); // independent, 8 shared, relation null
      const SMALL = await buildUrlCommunity('H2-SMALL', urls8.slice(0, 4), owner); // 4 papers
      const ocopy = await copyCommunity(SMALL, tokH2); // copy of SMALL (4 papers), relation null on ME's page
      const OTHERCOPY = ocopy.data.community.id;
      await api('POST', `/communities/${OTHERCOPY}/method`, tokH2, { method: { differs: 'listed copy' } }); // so it is not excluded
      const relME = await api('GET', `/communities/${ME}/related`, null);
      const ids = (relME.data.related || []).map((r) => r.id);
      const iInd = ids.indexOf(IND);
      const iOther = ids.indexOf(OTHERCOPY);
      check('H2: both the independent community and the listed copy appear on the copy\'s page',
        iInd !== -1 && iOther !== -1, JSON.stringify(ids));
      check('H2: the independent community (more papers) comes before the copy (fewer papers)',
        iInd !== -1 && iOther !== -1 && iInd < iOther, `indInd=${iInd} indOther=${iOther}`);

      // H3: a copy whose original was deleted can still save differs; an untouched copy
      // whose original was deleted is not listed.
      const CA3 = await buildUrlCommunity('H3-A', ['https://p84h3.example/' + uniq(), 'https://p84h3.example/' + uniq()], owner);
      const cpMethod = await copyCommunity(CA3, tokH3); // will save differs after deletion
      const CPM = cpMethod.data.community.id;
      const urls3 = ['https://p84h3b.example/' + uniq(), 'https://p84h3b.example/' + uniq(), 'https://p84h3b.example/' + uniq()];
      const CA3b = await buildUrlCommunity('H3-Ab', urls3, owner);
      const cpUntouched = await copyCommunity(CA3b, tokH3); // untouched copy (no differs)
      const CPU = cpUntouched.data.community.id;
      const IND3 = await buildUrlCommunity('H3-IND', urls3, owner); // shares papers with CPU
      // Delete both originals (their copied_from_id becomes NULL; copied_from_name stays).
      await deleteCommunity(CA3);
      await deleteCommunity(CA3b);
      const saveAfterDelete = await api('POST', `/communities/${CPM}/method`, tokH3, { method: { differs: 'still works', papers: 'x' } });
      check('H3: a copy whose original was deleted can still save a method with differs',
        saveAfterDelete.status === 200 && saveAfterDelete.data.method && saveAfterDelete.data.method.differs === 'still works', JSON.stringify(saveAfterDelete.data));
      const relIND3 = await api('GET', `/communities/${IND3}/related`, null);
      check('H3: an untouched copy whose original was deleted is not listed',
        !(relIND3.data.related || []).some((r) => r.id === CPU), JSON.stringify((relIND3.data.related || []).map((r) => r.id)));
    }

    console.log(`\n${passed} passed, ${failed} failed.`);
  } catch (err) {
    console.error(err);
    check('test harness ran to completion', false, err.message);
  } finally {
    if (serverProc) { try { serverProc.kill(); } catch (_) {} }
    for (const id of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [id]).catch(() => {});
      await pool.query('DELETE FROM community_owners WHERE community_id=$1', [id]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [id]).catch(() => {});
    }
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-phase84.md'), `# Phase 84 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
