// Phase 85d scripted tests ("approaches in colour", reading only). Spawns its OWN
// backend (phase85a-launch.js) on PORT 5095 against the shared dev database, imports
// the real Dec-28 file and the sample into a throwaway curated community, and checks:
// the spec's 11-page / 44-approach table (colours included), one-question-shows-the-
// card's-numbers, a made-up file (positions, a question in two approaches, a paper
// answering two questions of one approach, a trailing-space address, a deeper paper),
// deletion/restore, owner move/group, legal hold, a copy, open/null/query-count/parity.
// Cleans up every throwaway row. Writes test-results-section-85d.md.
// Re-run: node phase85d-test.js (5095 must be free; dev DB migrated).
require('dotenv').config();
const { Pool } = require('pg');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5095;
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
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let d = null; try { d = await res.json(); } catch (_) {}
  return { status: res.status, data: d };
}
const created = { communities: [], users: [] };
let counter = 0;
function orcid() { const d = String(Date.now()).slice(-7) + String(1000 + (counter % 9000)); return `${d.slice(0,4)}-${d.slice(4,8)}-${d.slice(8,12)}-${d.slice(12,15).padEnd(4,'0')}`; }
async function mkUser(u) { const uniq = Date.now() + '-' + (counter++); const r = await pool.query(`INSERT INTO users (username,email,password_hash,orcid_id,email_verified_at) VALUES ($1,$2,'x',$3,now()) RETURNING id`, [u + uniq, u + uniq + '@t.local', orcid()]); created.users.push(r.rows[0].id); return r.rows[0].id; }
async function mkCommunity(n, m, c) { const uniq = Date.now() + '-' + (counter++); const r = await pool.query(`INSERT INTO communities (name,slug,mode,created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [`${n} ${uniq}`, 'p85d-' + uniq, m, c]); created.communities.push(r.rows[0].id); return r.rows[0].id; }
async function addOwner(cid, uid) { await pool.query(`INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [cid, uid]); }
const tokenFor = (uid) => jwt.sign({ userId: uid }, process.env.JWT_SECRET);
async function sql(q, p) { return (await pool.query(q, p)).rows; }
function waitFor(url, ms = 20000) { const s = Date.now(); return new Promise((res, rej) => { const t = async () => { try { await fetch(url); return res(); } catch (_) {} if (Date.now() - s > ms) return rej(new Error('no server')); setTimeout(t, 300); }; t(); }); }

// GET a page's response by the question's external id (edge → concept + path).
async function getPage(qEdge, extId, token) {
  const edge = qEdge.get(extId);
  const row = (await sql('SELECT child_id, graph_path FROM edges WHERE id=$1', [edge]))[0];
  const p = (row.graph_path || []).join(',');
  const r = await api('GET', `/concepts/${row.child_id}${p ? `?path=${p}` : ''}`, token);
  return r.data;
}

// The spec's table: [sub-questions, no-color, [[q,papers,newest], ...]]
const TABLE = {
  o8: [44, 11, [[11,18,'2026-12-22'],[2,13,'2026-12-14'],[6,8,'2026-12-14'],[8,8,'2026-11-30'],[2,9,'2026-11-18'],[1,3,'2026-12-12'],[2,4,'2026-10-13'],[1,3,'2026-06-08']]],
  o218: [10, 3, [[1,2,'2026-08-27'],[3,1,'2026-06-16'],[2,1,'2025-11-20'],[1,1,'2026-09-14']]],
  o263: [7, 1, [[2,4,'2026-09-28'],[3,1,'2026-07-19'],[1,1,'2026-06-26']]],
  o267: [9, 1, [[5,1,'2026-03-06'],[2,1,'2026-04-20'],[1,1,'2026-04-30']]],
  o332: [4, 1, [[1,1,'2026-06-15'],[1,1,'2026-10-22'],[1,1,'2026-12-04']]],
  o471: [24, 3, [[15,9,'2026-09-27'],[3,1,'2026-02-10'],[2,2,'2026-01-31'],[1,1,'2025-05-30']]],
  o480: [19, 10, [[4,2,'2026-05-24'],[3,3,'2026-02-23'],[2,1,'2026-06-24']]],
  o540: [7, 1, [[2,4,'2026-04-30'],[1,0,null],[1,0,null],[1,1,'2026-06-08'],[1,1,'2026-05-27']]],
  o598: [5, 0, [[3,1,'2026-05-21'],[1,1,'2026-06-10'],[1,1,'2026-05-14']]],
  o599: [4, 0, [[1,1,'2026-09-21'],[1,1,'2026-09-27'],[1,0,null],[1,0,null]]],
  o1121: [8, 1, [[3,1,'2026-02-01'],[2,2,'2026-05-17'],[1,1,'2026-05-09'],[1,1,'2025-06-30']]],
};

let server;
async function run() {
  server = spawn('node', ['phase85a-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  await waitFor(`http://localhost:${PORT}/api/communities`);
  const owner = await mkUser('p85downer');
  const reader = await mkUser('p85dreader');
  const ownerTok = tokenFor(owner), readerTok = tokenFor(reader);

  const realFile = JSON.parse(fs.readFileSync(REAL, 'utf8'));
  const sampleFile = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  const cid = await mkCommunity('P85d', 'curated', owner);
  await addOwner(cid, owner);
  await api('POST', `/communities/${cid}/import`, ownerTok, { file: realFile, dryRun: false });
  const imp = await api('POST', `/communities/${cid}/import`, ownerTok, { file: sampleFile, dryRun: false });
  check('sample imports: 11 questions with approaches', imp.data?.counts?.questionsWithApproaches === 11, JSON.stringify(imp.data?.counts));

  const [{ id: sourceId }] = await sql(`SELECT id FROM import_sources WHERE community_id=$1`, [cid]);
  const mapRows = await sql(`SELECT external_id, edge_id FROM import_map WHERE source_id=$1 AND kind='question' AND edge_id IS NOT NULL`, [sourceId]);
  const qEdge = new Map(mapRows.map((m) => [m.external_id, m.edge_id]));

  // ============ PART A: the spec's table, all 11 pages, colours ============
  let tableOk = true;
  for (const [ext, [subq, nocol, expected]] of Object.entries(TABLE)) {
    const d = await getPage(qEdge, ext, null);
    const ap = d.approaches;
    if (!ap || !ap.items) { check(`${ext}: approaches present`, false, 'null'); tableOk = false; continue; }
    // Build [q, papers, newest] in order and compare.
    const got = ap.items.map((it) => [it.edgeIds.length, it.papers, it.newest]);
    const same = got.length === expected.length && got.every((g, i) => g[0] === expected[i][0] && g[1] === expected[i][1] && (g[2] || null) === (expected[i][2] || null));
    check(`${ext}: ${expected.length} approaches match [q/papers/newest]`, same, `got ${JSON.stringify(got)}`);
    if (!same) tableOk = false;
    // colours: each 0..7, distinct within the page.
    const colors = ap.items.map((it) => it.color);
    const colOk = colors.every((c) => Number.isInteger(c) && c >= 0 && c <= 7) && new Set(colors).size === colors.length;
    check(`${ext}: colours 0..7 and distinct`, colOk, JSON.stringify(colors));
    // sub-question count and no-color count
    const colored = new Set(); for (const it of ap.items) for (const e of it.edgeIds) colored.add(e);
    const noColor = d.children.filter((c) => !colored.has(c.edge_id)).length;
    check(`${ext}: ${subq} sub-questions, ${nocol} no-color`, d.children.length === subq && noColor === nocol, `children ${d.children.length}, noColor ${noColor}`);
  }
  check('PART A: all 11 pages / 44 approaches match the table', tableOk);

  // ============ PART B: one question shows the card's numbers (o332) ============
  {
    const d = await getPage(qEdge, 'o332', null);
    let ok = true;
    for (const it of d.approaches.items) {
      const child = d.children.find((c) => c.edge_id === it.edgeIds[0]);
      if (!(it.edgeIds.length === 1 && it.papers === Number(child.descendantLinkCount) && (it.newest || null) === (child.sortDate || null))) ok = false;
    }
    check('PART B: each single-question approach shows that card\'s papers/newest', ok);
  }

  // ============ PART H: a copy shows the same (built from the pristine source) ============
  {
    const cp = await api('POST', `/communities/${cid}/copy`, ownerTok, { name: 'P85d Copy ' + (counter++), dryRun: false });
    check('copy created', (cp.status === 200 || cp.status === 201) && cp.data.community, JSON.stringify(cp.data?.error));
    if (cp.data?.community) {
      const copyId = cp.data.community.id; created.communities.push(copyId);
      const [{ id: copySrc }] = await sql(`SELECT id FROM import_sources WHERE community_id=$1`, [copyId]);
      const cmap = new Map((await sql(`SELECT external_id, edge_id FROM import_map WHERE source_id=$1 AND kind='question' AND edge_id IS NOT NULL`, [copySrc])).map((m) => [m.external_id, m.edge_id]));
      const d = await getPage(cmap, 'o480', null);
      const got = (d.approaches?.items || []).map((it) => [it.edgeIds.length, it.papers, it.newest]);
      const exp = TABLE.o480[2];
      check('PART H: the copy\'s o480 shows the same approaches', JSON.stringify(got) === JSON.stringify(exp), JSON.stringify(got));
    }
  }

  // ============ PART I: open community + page without approaches → null ============
  {
    const ocid = await mkCommunity('P85d Open', 'open', owner);
    const cc = (await sql(`INSERT INTO concepts (name,community_id,created_by) VALUES ('Open G ${counter++}',$1,$2) RETURNING id`, [ocid, owner]))[0];
    const ce = (await sql(`INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES (NULL,$1,'{}',(SELECT id FROM attributes WHERE name='question'),$2) RETURNING id`, [cc.id, owner]))[0];
    await sql(`INSERT INTO concepts (name,community_id,created_by) VALUES ('Open child ${counter++}',$1,$2) RETURNING id`, [ocid, owner]);
    const od = await api('GET', `/concepts/${cc.id}`, null);
    check('PART I: open community approaches === null', od.data.approaches === null || od.data.approaches === undefined, JSON.stringify(od.data.approaches));
    // a curated page without a set → null (use any goal in cid that has children but no set)
    const noSet = (await sql(`SELECT e.id, e.child_id, e.graph_path FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND e.is_hidden=false AND e.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM approach_sets s WHERE s.edge_id=e.id) AND EXISTS (SELECT 1 FROM edges ce WHERE ce.parent_id=e.child_id AND ce.graph_path=e.graph_path||e.child_id AND ce.is_hidden=false) LIMIT 1`, [cid]))[0];
    const nd = await api('GET', `/concepts/${noSet.child_id}?path=${(noSet.graph_path || []).join(',')}`, null);
    check('PART I: curated page without a set → approaches null', nd.data.approaches === null, JSON.stringify(nd.data.approaches));
  }

  // ============ PART J: query count — o8 == o332, one more on a page without approaches ============
  {
    const approachReads = require('./src/utils/approachReads');
    const dbPool = require('./src/config/database');
    const orig = dbPool.query.bind(dbPool);
    async function countQ(edge) { let n = 0; dbPool.query = (...a) => { n++; return orig(...a); }; await approachReads.loadPageApproaches(edge, cid); dbPool.query = orig; return n; }
    const noSet = (await sql(`SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND e.is_hidden=false AND e.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM approach_sets s WHERE s.edge_id=e.id) AND EXISTS (SELECT 1 FROM edges ce WHERE ce.parent_id=e.child_id AND ce.graph_path=e.graph_path||e.child_id AND ce.is_hidden=false) LIMIT 1`, [cid]))[0];
    const q8 = await countQ(qEdge.get('o8'));
    const q332 = await countQ(qEdge.get('o332'));
    const qNo = await countQ(noSet.id);
    check(`PART J: query count o8 (${q8}) == o332 (${q332})`, q8 === q332, `${q8} vs ${q332}`);
    check(`PART J: a page without approaches runs 1 query (got ${qNo})`, qNo === 1, String(qNo));
  }

  // ============ PART K: guest/reader/owner see the same ============
  {
    const g = (await getPage(qEdge, 'o8', null)).approaches;
    const r = (await getPage(qEdge, 'o8', readerTok)).approaches;
    const o = (await getPage(qEdge, 'o8', ownerTok)).approaches;
    check('PART K: guest/reader/owner approaches identical', JSON.stringify(g) === JSON.stringify(r) && JSON.stringify(r) === JSON.stringify(o));
  }

  // ============ PART C/F/G: a made-up file ============
  {
    const mcid = await mkCommunity('P85d MadeUp', 'curated', owner);
    await addOwner(mcid, owner);
    const madeUp = {
      format: 'orca-import/1', provides: ['approaches'], source: { key: 'p85d-madeup' },
      questions: [
        { id: 'G', text: 'Made-up goal question', parent: null, approaches: { kind: 'positions', choice: 'Which position?', items: [
          { id: 'a1', name: 'Position one', description: 'first position', questions: ['Q1', 'Q2'] },
          { id: 'a2', name: 'Position two', description: 'second position', questions: ['Q2', 'Q3'] },
        ] } },
        { id: 'Q1', text: 'Made-up question one', parent: 'G' },
        { id: 'Q2', text: 'Made-up question two', parent: 'G' },
        { id: 'Q3', text: 'Made-up question three', parent: 'G' },
        { id: 'Q1a', text: 'Made-up deeper question', parent: 'Q1' },
      ],
      answers: [
        { id: 'A1', question: 'Q1', url: 'https://example.com/paperP1', title: 'Paper P1', published_on: '2026-01-01' },
        { id: 'A2', question: 'Q2', url: 'https://example.com/paperP1 ', title: 'Paper P1', published_on: '2026-02-01' },
        { id: 'A3', question: 'Q3', url: 'https://example.com/paperP2', title: 'Paper P2', published_on: '2026-03-01' },
        { id: 'A4', question: 'Q1a', url: 'https://example.com/paperP3', title: 'Paper P3', published_on: '2026-05-01' },
      ],
    };
    const mi = await api('POST', `/communities/${mcid}/import`, ownerTok, { file: madeUp, dryRun: false });
    check('made-up file imports', mi.status === 200, JSON.stringify(mi.data?.error || mi.data?.lists));
    const msrc = (await sql(`SELECT id FROM import_sources WHERE community_id=$1`, [mcid]))[0].id;
    const mmap = new Map((await sql(`SELECT external_id, edge_id FROM import_map WHERE source_id=$1 AND kind='question' AND edge_id IS NOT NULL`, [msrc])).map((m) => [m.external_id, m.edge_id]));
    const d = await getPage(mmap, 'G', null);
    const ap = d.approaches;
    check('made-up: kind positions, 2 approaches', ap && ap.kind === 'positions' && ap.items.length === 2, JSON.stringify(ap && { k: ap.kind, n: ap.items.length }));
    const a1 = ap && ap.items.find((i) => i.id === 'a1');
    const a2 = ap && ap.items.find((i) => i.id === 'a2');
    // a1 = {Q1,Q2}: 2 questions; papers = {P1 (once, trailing space trimmed), P3 (deeper)} = 2; newest 2026-05-01 (deeper).
    check('made-up a1: 2 questions, papers 2 (same paper once + deeper), newest deeper date', a1 && a1.edgeIds.length === 2 && a1.papers === 2 && a1.newest === '2026-05-01', JSON.stringify(a1 && { q: a1.edgeIds.length, p: a1.papers, n: a1.newest }));
    // a2 = {Q2,Q3}: 2 questions; papers {P1, P2} = 2; newest 2026-03-01.
    check('made-up a2: 2 questions, papers 2, newest 2026-03-01', a2 && a2.edgeIds.length === 2 && a2.papers === 2 && a2.newest === '2026-03-01', JSON.stringify(a2 && { q: a2.edgeIds.length, p: a2.papers, n: a2.newest }));
    // Q2 is in both approaches.
    const q2edge = mmap.get('Q2');
    check('made-up: Q2 is in both approaches', a1.edgeIds.includes(q2edge) && a2.edgeIds.includes(q2edge));

    // PART F: legal hold — a question under hold drops; an answer under hold is not counted.
    const q3concept = (await sql('SELECT child_id FROM edges WHERE id=$1', [mmap.get('Q3')]))[0].child_id;
    await sql('UPDATE concepts SET legal_hold=true WHERE id=$1', [q3concept]);
    let d2 = await getPage(mmap, 'G', null);
    const a2b = d2.approaches.items.find((i) => i.id === 'a2');
    check('made-up: a held question drops from its approach', a2b.edgeIds.length === 1 && !a2b.edgeIds.includes(mmap.get('Q3')), JSON.stringify(a2b.edgeIds.length));
    await sql('UPDATE concepts SET legal_hold=false WHERE id=$1', [q3concept]);
    // answer under hold: hold Q1's P1 answer → a1 papers drops to 1 (just P3).
    const q1link = (await sql(`SELECT cl.id FROM concept_links cl JOIN edges e ON e.id=cl.edge_id WHERE e.id=$1`, [mmap.get('Q1')]))[0].id;
    await sql('UPDATE concept_links SET legal_hold=true WHERE id=$1', [q1link]);
    let d3 = await getPage(mmap, 'G', null);
    const a1c = d3.approaches.items.find((i) => i.id === 'a1');
    // a1 papers after holding Q1's P1: Q1 has no visible paper, Q2 still has P1, Q1a has
    // P3 → {P1, P3} = 2, so papers stays 2. Then hold Q2's P1 too → a1 papers = {P3} = 1.
    check('made-up: holding one answer of a shared paper keeps papers (P1 still on Q2)', a1c.papers === 2, String(a1c.papers));
    const q2link = (await sql(`SELECT cl.id FROM concept_links cl WHERE cl.edge_id=$1`, [mmap.get('Q2')]))[0].id;
    await sql('UPDATE concept_links SET legal_hold=true WHERE id=$1', [q2link]);
    const a1d = (await getPage(mmap, 'G', null)).approaches.items.find((i) => i.id === 'a1');
    check('made-up: a held answer is not counted in papers (both P1 held → only P3 left)', a1d.papers === 1, String(a1d.papers));
    await sql('UPDATE concept_links SET legal_hold=false WHERE id = ANY($1::int[])', [[q1link, q2link]]);

    // ============ PART D: deletion / restore on o332 ============
    const d332 = await getPage(qEdge, 'o332', null);
    const edges332 = d332.approaches.items.map((it) => it.edgeIds[0]); // 3 single-question approaches
    await api('POST', `/concepts/edges/${edges332[0]}/delete`, ownerTok, {});
    let after1 = (await getPage(qEdge, 'o332', null)).approaches;
    check('PART D: deleting one approach\'s only question leaves the others (2 approaches)', after1 && after1.items.length === 2, JSON.stringify(after1 && after1.items.length));
    await api('POST', `/concepts/edges/${edges332[1]}/delete`, ownerTok, {});
    let after2 = (await getPage(qEdge, 'o332', null)).approaches;
    check('PART D: down to one approach → approaches null', after2 === null, JSON.stringify(after2));
    await sql('UPDATE edges SET deleted_at=NULL, is_hidden=false WHERE id = ANY($1::int[])', [[edges332[0], edges332[1]]]);
    let restored = (await getPage(qEdge, 'o332', null)).approaches;
    check('PART D: restoring brings all three approaches back', restored && restored.items.length === 3, JSON.stringify(restored && restored.items.length));
  }

  // ============ PART E: owner move / group — colour gone from the old page ============
  {
    const d480 = await getPage(qEdge, 'o480', ownerTok);
    const a0 = d480.approaches.items[0]; // "Reuse a text-trained SAE", 4 questions
    // group two of a0's questions under a new parent → a0 loses those two on o480.
    const grp = await api('POST', `/concepts/group-under-new-parent`, ownerTok, { selectedEdgeIds: [a0.edgeIds[0], a0.edgeIds[1]], name: 'P85d new group ' + (counter++) });
    check('group-under-new-parent succeeds', grp.status === 200 || grp.status === 201, `status ${grp.status} ` + JSON.stringify(grp.data));
    let a0b = (await getPage(qEdge, 'o480', null)).approaches.items.find((i) => i.id === a0.id);
    check('PART E: grouped questions leave the approach on the old page (4 → 2)', a0b && a0b.edgeIds.length === 2, JSON.stringify(a0b && a0b.edgeIds.length));
    // move one remaining a0 question into a no-color sibling of o480.
    const dNow = await getPage(qEdge, 'o480', ownerTok);
    const colored = new Set(); for (const it of dNow.approaches.items) for (const e of it.edgeIds) colored.add(e);
    const target = dNow.children.find((c) => !colored.has(c.edge_id));
    const a0now = dNow.approaches.items.find((i) => i.id === a0.id);
    const mv = await api('POST', `/concepts/move-into-sibling`, ownerTok, { selectedEdgeIds: [a0now.edgeIds[0]], targetEdgeId: target.edge_id });
    check('move-into-sibling succeeds', mv.status === 200 || mv.status === 201, `status ${mv.status} ` + JSON.stringify(mv.data?.error));
    let a0c = (await getPage(qEdge, 'o480', null)).approaches.items.find((i) => i.id === a0.id);
    check('PART E: a moved question leaves the approach on the old page (2 → 1)', a0c && a0c.edgeIds.length === 1, JSON.stringify(a0c && a0c.edgeIds.length));
    // the moved question's new page shows no approaches for it.
    const movedConcept = (await sql('SELECT child_id FROM edges WHERE id=$1', [a0now.edgeIds[0]]))[0].child_id;
    const targetRow = (await sql('SELECT child_id, graph_path FROM edges WHERE id=$1', [target.edge_id]))[0];
    const newPagePath = [...(targetRow.graph_path || []), targetRow.child_id];
    const np = await api('GET', `/concepts/${movedConcept}?path=${newPagePath.join(',')}`, null);
    check('PART E: the moved question\'s new page has no approaches (leaf)', np.data.approaches === null || np.data.approaches === undefined, JSON.stringify(np.data.approaches));
  }

  // ---- cleanup ----
  for (const c of created.communities) { await pool.query('DELETE FROM concepts WHERE community_id=$1', [c]); await pool.query('DELETE FROM communities WHERE id=$1', [c]); }
  for (const u of created.users) await pool.query('DELETE FROM users WHERE id=$1', [u]);

  results.unshift(`# Phase 85d test results\n\n${passed} passed, ${failed} failed.\n`);
  fs.writeFileSync(path.join(__dirname, 'test-results-section-85d.md'), results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed. → test-results-section-85d.md`);
}

run().catch((e) => { console.error(e); failed++; }).finally(async () => { try { if (server) server.kill(); } catch (_) {} await pool.end(); process.exit(failed ? 1 : 0); });
