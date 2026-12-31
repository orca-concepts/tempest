// Phase 75b scripted API tests. Runs against the test launcher on PORT 5051
// (phase75b-launch.js, which mocks Safe Browsing to flag "unsafe-sentinel" URLs)
// and the shared dev database. Builds throwaway curated/open communities with
// hand-made edges + answers, exercises the raised-by set/read endpoints, the
// papers picker, the linkId rule, and import (new / re-import / owner-edit
// conflict / invalid), verifies via SQL, then cleans up.
// Writes test-results-section-75b.md.
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:5051/api';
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

let ATTR = null;
async function questionAttr() {
  if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
  return ATTR;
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

const created = { communities: [], users: [], concepts: [] };
let ctr = 0;
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id`,
    [`${name} ${uniq}`, 'p75b-' + uniq, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkUser(username) {
  const u = username + Date.now() + (ctr++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING', [cid, uid]); }

async function mkConcept(cid, name) {
  const r = await pool.query('INSERT INTO concepts (name, community_id, created_by) VALUES ($1,$2,NULL) RETURNING id', [name, cid]);
  created.concepts.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkEdge(parentId, childId, graphPath, opts = {}) {
  const attr = await questionAttr();
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by, is_hidden, legal_hold, deleted_at)
     VALUES ($1,$2,$3,$4,NULL,$5,$6,$7) RETURNING id`,
    [parentId, childId, graphPath, attr, !!opts.hidden, !!opts.legalHold, opts.deleted ? new Date() : null]
  );
  return r.rows[0].id;
}
async function mkAnswer(edgeId, url, title, ownerId, publishedOn = '2025-01-01') {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by)
     VALUES ($1,$2,$3,'',$4,'Venue',$5) RETURNING id`,
    [edgeId, url, title, publishedOn, ownerId]
  );
  return r.rows[0].id;
}
async function rbRows(edgeId) {
  return (await pool.query('SELECT url, title FROM edge_raised_by WHERE edge_id=$1 ORDER BY url', [edgeId])).rows;
}

async function run() {
  const owner = await mkUser('owner75b');
  const reader = await mkUser('reader75b');
  const ownerTok = tokenFor(owner);
  const readerTok = tokenFor(reader);

  const CUR = await mkCommunity('P75b Curated', 'curated');
  await addOwner(CUR, owner);
  const OPN = await mkCommunity('P75b Open', 'open');
  await addOwner(OPN, owner);

  const U1 = 'https://arxiv.org/abs/75b-0001';
  const U2 = 'https://arxiv.org/abs/75b-0002';

  // ===== A. set / replace / clear =====
  {
    const Q = await mkConcept(CUR, 'RB set target ' + ctr);
    const E = await mkEdge(null, Q, []);
    let r = await api('POST', `/raised-by/edges/${E}/set`, ownerTok, { items: [{ url: U1, title: 'Paper One' }, { url: U2 }] });
    check('set: owner sets two papers → 200 count 2', r.status === 200 && r.data.count === 2, JSON.stringify(r.data));
    let rows = await rbRows(E);
    check('set: DB has two rows with the first title', rows.length === 2 && rows.find(x => x.url === U1).title === 'Paper One' && rows.find(x => x.url === U2).title === null, JSON.stringify(rows));

    r = await api('POST', `/raised-by/edges/${E}/set`, ownerTok, { items: [{ url: U1 }] });
    rows = await rbRows(E);
    check('replace: list replaced down to one', r.status === 200 && rows.length === 1 && rows[0].url === U1, JSON.stringify(rows));

    r = await api('POST', `/raised-by/edges/${E}/set`, ownerTok, { items: [] });
    rows = await rbRows(E);
    check('clear: empty items clears the list', r.status === 200 && r.data.count === 0 && rows.length === 0, JSON.stringify(rows));
  }

  // ===== B. permissions =====
  {
    const Q = await mkConcept(CUR, 'RB perms ' + ctr);
    const E = await mkEdge(null, Q, []);
    const rReader = await api('POST', `/raised-by/edges/${E}/set`, readerTok, { items: [{ url: U1 }] });
    check('perms: reader → 403 curated_owner_only', rReader.status === 403 && rReader.data.code === 'curated_owner_only', JSON.stringify(rReader.data));
    const rGuest = await api('POST', `/raised-by/edges/${E}/set`, null, { items: [{ url: U1 }] });
    check('perms: guest → 401', rGuest.status === 401, JSON.stringify(rGuest));

    const Qo = await mkConcept(OPN, 'RB open ' + ctr);
    const Eo = await mkEdge(null, Qo, []);
    const rOpen = await api('POST', `/raised-by/edges/${Eo}/set`, ownerTok, { items: [{ url: U1 }] });
    check('perms: open community → 403 curated_only', rOpen.status === 403 && rOpen.data.code === 'curated_only', JSON.stringify(rOpen.data));
  }

  // ===== C. validation =====
  {
    const Q = await mkConcept(CUR, 'RB validation ' + ctr);
    const E = await mkEdge(null, Q, []);
    const rBad = await api('POST', `/raised-by/edges/${E}/set`, ownerTok, { items: [{ url: 'ftp://nope' }] });
    check('validation: bad URL → 400 invalid_url', rBad.status === 400 && rBad.data.code === 'invalid_url', JSON.stringify(rBad.data));
    const many = Array.from({ length: 21 }, (_, i) => ({ url: `https://ex.com/p${i}` }));
    const rMany = await api('POST', `/raised-by/edges/${E}/set`, ownerTok, { items: many });
    check('validation: >20 → 400 raised_by_limit', rMany.status === 400 && rMany.data.code === 'raised_by_limit', JSON.stringify(rMany.data));
    const rUnsafe = await api('POST', `/raised-by/edges/${E}/set`, ownerTok, { items: [{ url: 'https://unsafe-sentinel.example.com/x' }] });
    check('validation: unsafe URL → 400 unsafe_url (mocked SB)', rUnsafe.status === 400 && rUnsafe.data.code === 'unsafe_url', JSON.stringify(rUnsafe.data));
    check('validation: nothing stored after failures', (await rbRows(E)).length === 0);
  }

  // ===== D. papers picker =====
  {
    const Qa = await mkConcept(CUR, 'Papers A ' + ctr); const Ea = await mkEdge(null, Qa, []);
    const Qb = await mkConcept(CUR, 'Papers B ' + ctr); const Eb = await mkEdge(null, Qb, []);
    const P1 = 'https://papers.test/p-aaa';
    const P2 = 'https://papers.test/p-bbb';
    await mkAnswer(Ea, P1, 'Old title', owner, '2024-01-01');
    await mkAnswer(Eb, P1, 'New title', owner, '2025-06-01'); // same url, newer created_at
    await mkAnswer(Eb, P2, 'Second paper', owner, '2025-02-01');
    // an answer in the OPEN community must not leak into the curated picker
    const Qo = await mkConcept(OPN, 'Open paper ' + ctr); const Eo = await mkEdge(null, Qo, []);
    await mkAnswer(Eo, 'https://papers.test/open-only', 'Open only', owner, '2025-01-01');

    const r = await api('GET', `/raised-by/papers?communityId=${CUR}&q=`, ownerTok);
    const urls = (r.data.papers || []).map(p => p.url);
    const p1 = (r.data.papers || []).find(p => p.url === P1);
    check('papers: distinct URLs, most recent title, scoped to community', r.status === 200 &&
      urls.includes(P1) && urls.includes(P2) && !urls.includes('https://papers.test/open-only') &&
      urls.filter(u => u === P1).length === 1 && p1 && p1.title === 'New title', JSON.stringify(r.data.papers));
    const rq = await api('GET', `/raised-by/papers?communityId=${CUR}&q=second`, ownerTok);
    check('papers: q filters by title', (rq.data.papers || []).length === 1 && rq.data.papers[0].url === P2, JSON.stringify(rq.data.papers));
    const ro = await api('GET', `/raised-by/papers?communityId=${OPN}&q=`, ownerTok);
    check('papers: open community → empty', ro.status === 200 && (ro.data.papers || []).length === 0, JSON.stringify(ro.data));
  }

  // ===== E. read paths + linkId rule + hidden exclusion + title fallback =====
  {
    const G = await mkConcept(CUR, 'Goal E ' + ctr); const Eg = await mkEdge(null, G, []);
    const QA = await mkConcept(CUR, 'Raised question A ' + ctr); const Ea = await mkEdge(G, QA, [G]);
    const QB = await mkConcept(CUR, 'Sibling with answer ' + ctr); const Eb = await mkEdge(G, QB, [G]);
    const QD = await mkConcept(CUR, 'Unrelated root ' + ctr); const Ed = await mkEdge(null, QD, []);
    const QC = await mkConcept(CUR, 'Hidden raiser ' + ctr); const Ec = await mkEdge(G, QC, [G], { hidden: true });

    const paperU = 'https://arxiv.org/abs/75b-sibling';
    const siblingLink = await mkAnswer(Eb, paperU, 'Sibling paper title', owner); // sibling (graph_path [G])
    const rootLink = await mkAnswer(Ed, paperU, 'Root paper title', owner, '2024-01-01'); // root (graph_path []), created last → newest

    // QA raised_by = [paperU] with NO title → read path falls back to community title.
    await api('POST', `/raised-by/edges/${Ea}/set`, ownerTok, { items: [{ url: paperU }] });
    // QC (hidden) also raised_by paperU → must not appear in raisedQuestions.
    await api('POST', `/raised-by/edges/${Ec}/set`, ownerTok, { items: [{ url: paperU }] });

    const rc = await api('GET', `/concepts/${G}?path=`, ownerTok);
    const qaRow = (rc.data.children || []).find(c => c.id === QA);
    const ok = qaRow && Array.isArray(qaRow.raisedBy) && qaRow.raisedBy.length === 1;
    const rb0 = ok ? qaRow.raisedBy[0] : null;
    // linkId must be the SIBLING answer (longest shared leading graph_path), proving
    // the rule uses path proximity, not recency; the title falls back to the most
    // recently created answer with that URL (the root one, created last).
    check('read: raisedBy on child row — sibling linkId (by prefix), title fallback = most recent', ok &&
      rb0.url === paperU && rb0.linkId === siblingLink && rb0.title === 'Root paper title',
      JSON.stringify({ rb: qaRow && qaRow.raisedBy, siblingLink, rootLink }));

    // raisedQuestions on the sibling answer via GET /votes/web-links/:edge
    const rl = await api('GET', `/votes/web-links/${Eb}`, ownerTok);
    const ans = (rl.data.webLinks || []).find(l => l.id === siblingLink);
    const rqIds = ans && ans.raisedQuestions ? ans.raisedQuestions.map(q => q.conceptId) : [];
    check('read: answer.raisedQuestions lists visible raiser (QA), excludes hidden (QC)', ans &&
      rqIds.includes(QA) && !rqIds.includes(QC) && ans.raisedCount === rqIds.length && rqIds.length === 1,
      JSON.stringify(ans && ans.raisedQuestions));

    // open community omits both
    const Go = await mkConcept(OPN, 'Open goal ' + ctr); const Ego = await mkEdge(null, Go, []);
    const QAo = await mkConcept(OPN, 'Open child ' + ctr); await mkEdge(Go, QAo, [Go]);
    const rco = await api('GET', `/concepts/${Go}?path=`, ownerTok);
    const childo = (rco.data.children || [])[0];
    check('read: open community omits raisedBy', childo && childo.raisedBy === undefined, JSON.stringify(childo && Object.keys(childo)));
  }

  // ===== F. Import: new / re-import / owner-edit conflict / invalid =====
  {
    const IC = await mkCommunity('P75b Import', 'curated');
    await addOwner(IC, owner);
    const paper = 'https://arxiv.org/abs/75b-import';
    const paper2 = 'https://arxiv.org/abs/75b-import2';
    const base = (raisedBy) => ({
      format: 'orca-import/1',
      source: { key: 'p75b:import' },
      tag_groups: [],
      questions: [{ id: 'q1', text: 'Imported raiser ' + ctr, parent: null, raised_by: raisedBy }],
      answers: [{ id: 'a1', question: 'q1', url: paper, title: 'The paper', published_on: '2025-03-01' }],
    });

    // invalid raised_by (bad url) → 400, nothing changed
    const badFile = base(['ftp://bad']);
    const rBad = await api('POST', `/communities/${IC}/import`, ownerTok, { file: badFile, dryRun: true });
    check('import: invalid raised_by → 400 invalid_import', rBad.status === 400 && rBad.data.code === 'invalid_import', JSON.stringify(rBad.data));

    // first import sets raised_by (real run)
    const rNew = await api('POST', `/communities/${IC}/import`, ownerTok, { file: base([paper]), dryRun: false });
    check('import: new file applies, raisedByChanged counted', rNew.status === 200 && rNew.data.counts.raisedByChanged >= 1, JSON.stringify(rNew.data.counts));
    const q1edge = (await pool.query(
      `SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name LIKE 'Imported raiser%'`, [IC])).rows[0].id;
    let rows = await rbRows(q1edge);
    check('import: new question has raised-by with title from file answer', rows.length === 1 && rows[0].url === paper && rows[0].title === 'The paper', JSON.stringify(rows));

    // re-import with a changed set (add paper2), untouched in Orca → applies
    const reFile = base([paper, paper2]);
    reFile.answers.push({ id: 'a2', question: 'q1', url: paper2, title: 'Second paper', published_on: '2025-04-01' });
    const rRe = await api('POST', `/communities/${IC}/import`, ownerTok, { file: reFile, dryRun: false });
    rows = await rbRows(q1edge);
    check('import: re-import changed set applies', rRe.status === 200 && rows.length === 2 && rows.some(r => r.url === paper2), JSON.stringify(rows));

    // owner edits raised-by in Orca, then re-import same file → conflict, owner set kept
    await pool.query('DELETE FROM edge_raised_by WHERE edge_id=$1 AND url=$2', [q1edge, paper2]); // owner removes one
    const rConf = await api('POST', `/communities/${IC}/import`, ownerTok, { file: reFile, dryRun: false });
    rows = await rbRows(q1edge);
    // Phase 85a (fix 1): the file's raised-by set is unchanged, so the owner's edit is
    // "kept", not a conflict — and the owner set stays.
    const keptListed = (rConf.data.lists.versionsKept || []).some(c => /raised-by edited/.test(c.reason));
    check('import: after owner edit (file unchanged), re-import keeps owner set (fix 1)', rConf.status === 200 &&
      keptListed && (rConf.data.counts.conflicts === 0) && rows.length === 1 && rows[0].url === paper, JSON.stringify({ versionsKept: rConf.data.lists.versionsKept, rows }));
  }
}

async function cleanup() {
  if (created.concepts.length) {
    await pool.query('DELETE FROM edges WHERE child_id = ANY($1::int[]) OR parent_id = ANY($1::int[])', [created.concepts]);
    await pool.query('DELETE FROM concepts WHERE id = ANY($1::int[])', [created.concepts]);
  }
  // import created its own concepts/edges inside IC communities — drop by community.
  if (created.communities.length) {
    await pool.query('DELETE FROM concepts WHERE community_id = ANY($1::int[])', [created.communities]);
    await pool.query('DELETE FROM communities WHERE id = ANY($1::int[])', [created.communities]);
  }
  if (created.users.length) await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [created.users]);
}

(async () => {
  try { await run(); }
  catch (e) { check('test run completed without throwing', false, e.message + '\n' + e.stack); }
  finally {
    try { await cleanup(); } catch (e) { results.push('- [ ] cleanup error: ' + e.message); }
    await pool.end();
    const header = `# Phase 75b — Raised-by links test results\n\nPassed: ${passed}, Failed: ${failed}\n\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-75b.md'), header + results.join('\n') + '\n');
    console.log(header + results.join('\n'));
    process.exit(failed > 0 ? 1 : 0);
  }
})();
