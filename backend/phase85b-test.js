// Phase 85b scripted tests. Spawns its OWN backend (phase85a-launch.js) on PORT 5092
// against the shared dev database. Imports the real December-28 file and the 85b
// sample into a throwaway curated community, then checks the "Links and code" reads:
// the spec's table and totals, per-item count==list-length for every non-zero number,
// the one visibility rule on both ends, 404/400/open/parity, a copy, the comment
// trim (the shipped frontend util), and the fixed per-page query count. Cleans up
// every throwaway row. Writes test-results-section-85b.md.
// Re-run: node phase85b-test.js (5092 must be free). Assumes the dev DB is migrated.
require('dotenv').config();
const { Pool } = require('pg');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const PORT = 5092;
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
    [`${name} ${uniq}`, 'p85b-' + uniq, mode, creator || null]);
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function addOwner(cid, uid) { await pool.query(`INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING`, [cid, uid]); }
const tokenFor = (uid) => jwt.sign({ userId: uid }, process.env.JWT_SECRET);
async function sql(q, p) { return (await pool.query(q, p)).rows; }
const imp = (cid, tok, file, dryRun, removeIds) => api('POST', `/communities/${cid}/import`, tok, { file, dryRun, removeIds });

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
  server = spawn('node', ['phase85a-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  await waitFor(`http://localhost:${PORT}/api/communities`);

  const owner = await mkUser('p85bowner');
  const reader = await mkUser('p85breader');
  const ownerTok = tokenFor(owner), readerTok = tokenFor(reader);

  const realFile = JSON.parse(fs.readFileSync(REAL, 'utf8'));
  const sampleFile = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));

  // ---- import the Dec-28 file, then the 85b sample, into a curated community ----
  const cid = await mkCommunity('P85b', 'curated', owner);
  await addOwner(cid, owner);
  const r0 = await imp(cid, ownerTok, realFile, false);
  check('real Dec-28 file imports', r0.status === 200, JSON.stringify(r0.data && r0.data.counts));
  const tS = Date.now();
  const r1 = await imp(cid, ownerTok, sampleFile, false);
  const sampleMs = Date.now() - tS;
  check('85b sample imports: counts in the table', r1.status === 200
    && r1.data.counts.drawnFrom === 936 && r1.data.counts.named === 45 && r1.data.counts.bearsOn === 164
    && r1.data.counts.codeLinks === 53 && r1.data.counts.questionsWithApproaches === 11
    && r1.data.counts.conflicts === 0 && r1.data.counts.linksLeftOut === 0,
    JSON.stringify(r1.data && r1.data.counts));

  // ---- resolve external ids -> edges/links ----
  const [{ id: sourceId }] = await sql(`SELECT id FROM import_sources WHERE community_id=$1`, [cid]);
  const mapRows = await sql(`SELECT kind, external_id, edge_id, link_id FROM import_map WHERE source_id=$1`, [sourceId]);
  const qEdge = new Map(), aLink = new Map();
  for (const r of mapRows) {
    if (r.kind === 'question' && r.edge_id) qEdge.set(r.external_id, r.edge_id);
    if (r.kind === 'answer' && r.link_id) aLink.set(r.external_id, r.link_id);
  }
  async function edgeOf(linkId) { const r = await sql('SELECT edge_id FROM concept_links WHERE id=$1', [linkId]); return r[0] && r[0].edge_id; }
  async function pageOf(edgeId) { const r = await sql('SELECT child_id, graph_path FROM edges WHERE id=$1', [edgeId]); return r[0] ? { conceptId: r[0].child_id, path: (r[0].graph_path || []).join(',') } : null; }
  // Find an answer's { laterCount, bearsOnCount, namedCount, codeUrl } via getWebLinks.
  async function webLink(linkId) {
    const eid = await edgeOf(linkId);
    const { data } = await api('GET', `/votes/web-links/${eid}`, null);
    return (data.webLinks || []).find((w) => w.id === linkId);
  }

  // ===================== THE TABLE =====================
  // c35: Disputes once + later (3)
  {
    const l = aLink.get('c35:arxiv-2501.16615');
    const w = await webLink(l);
    check('o528 c35: 1 named work, laterCount 3, bearsOn 0',
      w && (w.namedWorks || []).length === 1 && w.laterCount === 3 && w.bearsOnCount === 0, JSON.stringify(w && { n: (w.namedWorks || []).length, l: w.laterCount, b: w.bearsOnCount }));
    const bl = await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, null);
    check('c35 bears-on later: count 3 == list length', bl.data.count === 3 && bl.data.items.length === 3, JSON.stringify(bl.data && bl.data.count));
  }
  // c94: later (4)
  {
    const l = aLink.get('c94:arxiv-2502.12892');
    const w = await webLink(l);
    check('o528 c94: laterCount 4', w && w.laterCount === 4, JSON.stringify(w && w.laterCount));
    const bl = await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, null);
    check('c94 bears-on later: count 4 == list length', bl.data.count === 4 && bl.data.items.length === 4);
  }
  // c653: Code, later (1), Bears on
  {
    const l = aLink.get('c653:arxiv-2510.07364');
    const w = await webLink(l);
    check('o528 c653: codeUrl set, laterCount 1, bearsOnCount 1',
      w && w.codeUrl && w.laterCount === 1 && w.bearsOnCount === 1, JSON.stringify(w && { c: !!w.codeUrl, l: w.laterCount, b: w.bearsOnCount }));
    const e = await api('GET', `/votes/web-links/${l}/bears-on?direction=earlier`, null);
    check('c653 bears-on earlier: count 1 == list length', e.data.count === 1 && e.data.items.length === 1);
  }
  // o800: Drawn from 2 questions (c35, c349)
  {
    const e = qEdge.get('o800');
    const df = await api('GET', `/concepts/edges/${e}/drawn-from`, null);
    const targetEdges = new Set((df.data.questions || []).map((q) => q.edgeId));
    check('o800 drawn-from: count 2 == list length, resolves c35 & c349',
      df.data.count === 2 && df.data.questions.length === 2
      && targetEdges.has(qEdge.get('c35')) && targetEdges.has(qEdge.get('c349')), JSON.stringify(df.data && df.data.count));
  }
  // o533 c93: Disputes with title + "That paper answers 4 other questions here"
  {
    const l = aLink.get('c93:arxiv-2606.02061');
    const w = await webLink(l);
    const nw = w && (w.namedWorks || [])[0];
    check('o533 c93: named disputes with title/url', nw && nw.relation === 'disputes' && nw.title && nw.url, JSON.stringify(nw && { r: nw.relation, t: !!nw.title }));
    check('o533 c93: otherQuestionCount 4', nw && nw.otherQuestionCount === 4, JSON.stringify(nw && nw.otherQuestionCount));
    if (nw) {
      const q = await api('GET', `/votes/web-links/named/${nw.id}/questions`, null);
      check('c93 named-work questions: count 4 == list length', q.data.count === 4 && q.data.questions.length === 4, JSON.stringify(q.data && q.data.count));
    }
  }
  // c2: later (5); each of the 5 later answers has "Bears on" at its own end
  {
    const l = aLink.get('c2:arxiv-2409.14507');
    const w = await webLink(l);
    check('c2: laterCount 5', w && w.laterCount === 5, JSON.stringify(w && w.laterCount));
    const bl = await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, null);
    check('c2 bears-on later: count 5 == list length', bl.data.count === 5 && bl.data.items.length === 5);
    let allBear = true;
    for (const it of (bl.data.items || [])) {
      const e = await api('GET', `/votes/web-links/${it.linkId}/bears-on?direction=earlier`, null);
      if (!(e.data.count >= 1)) allBear = false;
    }
    check('c2: each of the 5 later answers bears on >=1 earlier answer', allBear);
  }
  // o662: Drawn from 4 questions, then 3 after c166 deleted
  let o662edge = qEdge.get('o662');
  {
    const df = await api('GET', `/concepts/edges/${o662edge}/drawn-from`, null);
    check('o662 drawn-from: count 4 == list length', df.data.count === 4 && df.data.questions.length === 4, JSON.stringify(df.data && df.data.count));
  }

  // ===================== TOTALS (DB) =====================
  {
    const [bo] = await sql(`SELECT COUNT(*)::int n FROM graph_links WHERE source_id=$1 AND kind='bears_on'`, [sourceId]);
    check('totals: bears_on == 164 (later sum == bears-on sum)', bo.n === 164, String(bo.n));
    const [dr] = await sql(`SELECT COUNT(*)::int n, COUNT(DISTINCT from_edge_id)::int q FROM graph_links WHERE source_id=$1 AND kind='drawn_from'`, [sourceId]);
    check('totals: drawn_from 936 on 260 questions', dr.n === 936 && dr.q === 260, JSON.stringify(dr));
    const [nm] = await sql(`SELECT COUNT(*)::int n FROM graph_links WHERE source_id=$1 AND kind='names'`, [sourceId]);
    check('totals: 45 named works', nm.n === 45, String(nm.n));
    const [cd] = await sql(`SELECT COUNT(*)::int n FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND cl.code_url IS NOT NULL`, [cid]);
    check('totals: 53 answers with Code', cd.n === 53, String(cd.n));
  }

  // ===== every non-zero number equals its list length (ALL of them) =====
  {
    // drawn-from per from_edge
    const rows = await sql(`SELECT from_edge_id e, COUNT(*)::int n FROM graph_links WHERE source_id=$1 AND kind='drawn_from' GROUP BY from_edge_id`, [sourceId]);
    let ok = true, bad = null;
    for (const r of rows) {
      const df = await api('GET', `/concepts/edges/${r.e}/drawn-from`, null);
      if (df.data.count !== r.n || df.data.questions.length !== r.n) { ok = false; bad = `edge ${r.e}: api ${df.data.count}/${df.data.questions.length} != ${r.n}`; break; }
    }
    check(`drawn-from: all ${rows.length} non-zero counts == list length`, ok, bad);
  }
  {
    // bears-on later per to_link
    const rows = await sql(`SELECT to_link_id l, COUNT(*)::int n FROM graph_links WHERE source_id=$1 AND kind='bears_on' GROUP BY to_link_id`, [sourceId]);
    let ok = true, bad = null;
    for (const r of rows) {
      const bl = await api('GET', `/votes/web-links/${r.l}/bears-on?direction=later`, null);
      if (bl.data.count !== r.n || bl.data.items.length !== r.n) { ok = false; bad = `link ${r.l}: ${bl.data.count}/${bl.data.items.length} != ${r.n}`; break; }
    }
    check(`bears-on later: all ${rows.length} non-zero counts == list length`, ok, bad);
  }
  {
    // bears-on earlier per from_link
    const rows = await sql(`SELECT from_link_id l, COUNT(*)::int n FROM graph_links WHERE source_id=$1 AND kind='bears_on' GROUP BY from_link_id`, [sourceId]);
    let ok = true, bad = null;
    for (const r of rows) {
      const bl = await api('GET', `/votes/web-links/${r.l}/bears-on?direction=earlier`, null);
      if (bl.data.count !== r.n || bl.data.items.length !== r.n) { ok = false; bad = `link ${r.l}: ${bl.data.count}/${bl.data.items.length} != ${r.n}`; break; }
    }
    check(`bears-on earlier: all ${rows.length} non-zero counts == list length`, ok, bad);
  }
  {
    // named-work questions: for each named work with a url and otherQuestionCount>0,
    // count == list length (via the endpoint). Also verify per-answer namedWorks length.
    const named = await sql(`SELECT id, from_link_id l, url FROM graph_links WHERE source_id=$1 AND kind='names'`, [sourceId]);
    // per-answer named count
    const byLink = new Map();
    for (const n of named) byLink.set(n.l, (byLink.get(n.l) || 0) + 1);
    let okCount = true;
    for (const [l, n] of byLink) { const w = await webLink(l); if (!w || (w.namedWorks || []).length !== n) { okCount = false; break; } }
    check(`named: all ${byLink.size} answers' namedWorks length matches DB`, okCount);
    let okList = true, checkedUrls = 0;
    for (const n of named) {
      const q = await api('GET', `/votes/web-links/named/${n.id}/questions`, null);
      if (q.status !== 200 || q.data.count !== q.data.questions.length) { okList = false; break; }
      if (n.url) checkedUrls++;
    }
    check(`named-work questions: all ${named.length} endpoints return count == list length`, okList);
  }

  // ===================== ONE VISIBILITY RULE (both ends) =====================
  // Pick a bears_on pair F(later) -> T(earlier). Suppress each end three ways and
  // confirm both the number and the list drop it on BOTH sides, and return on undo.
  {
    const [pair] = await sql(`SELECT from_link_id f, to_link_id t FROM graph_links WHERE source_id=$1 AND kind='bears_on' LIMIT 1`, [sourceId]);
    const F = pair.f, T = pair.t;
    const Fedge = await edgeOf(F), Tedge = await edgeOf(T);
    const Tconcept = (await sql('SELECT child_id FROM edges WHERE id=$1', [Tedge]))[0].child_id;

    async function later(l) { return (await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, null)).data; }
    async function earlier(l) { return (await api('GET', `/votes/web-links/${l}/bears-on?direction=earlier`, null)).data; }
    // Baseline: F earlier-list contains T; T later-list contains F.
    const e0 = await earlier(F), l0 = await later(T);
    const baseOk = e0.items.some((i) => i.linkId === T) && l0.items.some((i) => i.linkId === F);
    check('visibility baseline: F→T visible both sides', baseOk);

    async function expectDropped(label) {
      const e = await earlier(F), l = await later(T);
      const fDrop = !e.items.some((i) => i.linkId === T) && e.count === e0.count - 1;
      // T's own endpoints 404 when T itself is not visible; when only T's end was
      // suppressed, F's side must drop it. (We check F's side, which is always valid.)
      check(`visibility ${label}: F earlier count+list drop T`, fDrop, JSON.stringify({ was: e0.count, now: e.count }));
    }
    async function expectBack() {
      const e = await earlier(F);
      check(`visibility undo: F earlier list restores T`, e.items.some((i) => i.linkId === T) && e.count === e0.count);
    }
    // 1) T's answer legal_hold
    await sql('UPDATE concept_links SET legal_hold=true WHERE id=$1', [T]);
    await expectDropped('T answer held'); await sql('UPDATE concept_links SET legal_hold=false WHERE id=$1', [T]); await expectBack();
    // 2) T's placement (edge) soft-deleted
    await sql('UPDATE edges SET deleted_at=now(), is_hidden=true WHERE id=$1', [Tedge]);
    await expectDropped('T edge deleted'); await sql('UPDATE edges SET deleted_at=NULL, is_hidden=false WHERE id=$1', [Tedge]); await expectBack();
    // 3) T's question (concept) legal_hold
    await sql('UPDATE concepts SET legal_hold=true WHERE id=$1', [Tconcept]);
    await expectDropped('T concept held'); await sql('UPDATE concepts SET legal_hold=false WHERE id=$1', [Tconcept]); await expectBack();

    // Suppress the OTHER end (F) and confirm T's later list drops F.
    const Fconcept = (await sql('SELECT child_id FROM edges WHERE id=$1', [Fedge]))[0].child_id;
    async function expectDroppedF(label) {
      const l = await later(T);
      check(`visibility ${label}: T later count+list drop F`, !l.items.some((i) => i.linkId === F) && l.count === l0.count - 1, JSON.stringify({ was: l0.count, now: l.count }));
    }
    await sql('UPDATE concept_links SET legal_hold=true WHERE id=$1', [F]);
    await expectDroppedF('F answer held'); await sql('UPDATE concept_links SET legal_hold=false WHERE id=$1', [F]);
    await sql('UPDATE edges SET deleted_at=now(), is_hidden=true WHERE id=$1', [Fedge]);
    await expectDroppedF('F edge deleted'); await sql('UPDATE edges SET deleted_at=NULL, is_hidden=false WHERE id=$1', [Fedge]);
    await sql('UPDATE concepts SET legal_hold=true WHERE id=$1', [Fconcept]);
    await expectDroppedF('F concept held'); await sql('UPDATE concepts SET legal_hold=false WHERE id=$1', [Fconcept]);
    const lBack = await later(T);
    check(`visibility undo (F): T later restores F`, lBack.items.some((i) => i.linkId === F) && lBack.count === l0.count);
  }

  // ===================== 404 / 400 / open / parity =====================
  {
    check('bears-on unknown link → 404', (await api('GET', `/votes/web-links/99999999/bears-on?direction=later`, null)).status === 404);
    check('named unknown id → 404', (await api('GET', `/votes/web-links/named/99999999/questions`, null)).status === 404);
    check('drawn-from unknown edge → 404', (await api('GET', `/concepts/edges/99999999/drawn-from`, null)).status === 404);
    const l = aLink.get('c35:arxiv-2501.16615');
    check('bears-on bad direction → 400', (await api('GET', `/votes/web-links/${l}/bears-on?direction=sideways`, null)).status === 400);
    // hidden/deleted/held target → 404
    const eid = await edgeOf(l);
    await sql('UPDATE concept_links SET legal_hold=true WHERE id=$1', [l]);
    check('bears-on held answer → 404', (await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, null)).status === 404);
    await sql('UPDATE concept_links SET legal_hold=false WHERE id=$1', [l]);
    await sql('UPDATE edges SET deleted_at=now(), is_hidden=true WHERE id=$1', [eid]);
    check('drawn-from deleted edge → 404', (await api('GET', `/concepts/edges/${eid}/drawn-from`, null)).status === 404);
    await sql('UPDATE edges SET deleted_at=NULL, is_hidden=false WHERE id=$1', [eid]);
  }
  {
    // open community gives nothing new
    const ocid = await mkCommunity('P85b Open', 'open', owner);
    const cc = await sql(`INSERT INTO concepts (name, community_id, created_by) VALUES ('Open Q ${counter++}', $1, $2) RETURNING id`, [ocid, owner]);
    const ce = await sql(`INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES (NULL, $1, '{}', (SELECT id FROM attributes WHERE name='question'), $2) RETURNING id`, [cc[0].id, owner]);
    const cl = await sql(`INSERT INTO concept_links (edge_id, url, title, added_by) VALUES ($1, 'https://example.com/open', 'Open', $2) RETURNING id`, [ce[0].id, owner]);
    const df = await api('GET', `/concepts/edges/${ce[0].id}/drawn-from`, null);
    const bo = await api('GET', `/votes/web-links/${cl[0].id}/bears-on?direction=later`, null);
    check('open community: drawn-from count 0, bears-on count 0',
      df.status === 200 && df.data.count === 0 && bo.status === 200 && bo.data.count === 0, JSON.stringify({ df: df.data, bo: bo.data }));
  }
  {
    // guest, reader, owner see the same
    const l = aLink.get('c35:arxiv-2501.16615');
    const g = await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, null);
    const r = await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, readerTok);
    const o = await api('GET', `/votes/web-links/${l}/bears-on?direction=later`, ownerTok);
    check('guest/reader/owner see the same bears-on', g.data.count === 3 && r.data.count === 3 && o.data.count === 3);
  }

  // ===================== COPY: links open in the copy, not the original =====================
  {
    const cp = await api('POST', `/communities/${cid}/copy`, ownerTok, { name: 'P85b Copy ' + (counter++), dryRun: false });
    check('copy created', (cp.status === 200 || cp.status === 201) && cp.data.community, `status ${cp.status} ` + JSON.stringify(cp.data && cp.data.error));
    if (cp.data && cp.data.community) {
      const copyId = cp.data.community.id;
      created.communities.push(copyId);
      const [{ id: copySrc }] = await sql(`SELECT id FROM import_sources WHERE community_id=$1`, [copyId]);
      // a drawn_from link in the copy: both ends must be edges in the copy community.
      const dr = await sql(`SELECT from_edge_id, to_edge_id FROM graph_links WHERE source_id=$1 AND kind='drawn_from' LIMIT 1`, [copySrc]);
      const df = await api('GET', `/concepts/edges/${dr[0].from_edge_id}/drawn-from`, null);
      const conceptIds = (df.data.questions || []).map((q) => q.conceptId);
      const inCopy = conceptIds.length > 0 && (await sql(`SELECT COUNT(*)::int n FROM concepts WHERE id=ANY($1::int[]) AND community_id=$2`, [conceptIds, copyId]))[0].n === conceptIds.length;
      const inOrig = (await sql(`SELECT COUNT(*)::int n FROM concepts WHERE id=ANY($1::int[]) AND community_id=$2`, [conceptIds, cid]))[0].n;
      check('copy drawn-from opens questions in the copy, never the original', inCopy && inOrig === 0, JSON.stringify({ conceptIds: conceptIds.length, inOrig }));
    }
  }

  // ===================== o662 after deleting c166 =====================
  {
    // delete c166 as the owner (soft delete its edge).
    const c166edge = qEdge.get('c166');
    const del = await api('POST', `/concepts/edges/${c166edge}/delete`, ownerTok, {});
    check('c166 soft-deleted', del.status === 200, JSON.stringify(del.data));
    const df = await api('GET', `/concepts/edges/${o662edge}/drawn-from`, null);
    const targets = new Set((df.data.questions || []).map((q) => q.edgeId));
    check('o662 drawn-from: 3 after c166 deleted, and c166 not in the list',
      df.data.count === 3 && df.data.questions.length === 3 && !targets.has(c166edge), JSON.stringify(df.data && df.data.count));
  }

  // ===================== COMMENT RULE (shipped util) =====================
  {
    const mod = await import('file://' + path.resolve(__dirname, '../frontend/src/utils/trimRepeatedNamedWork.js'));
    const displayComment = mod.displayComment;
    const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
    let trimmed = 0; const notTrimmed = [];
    for (const a of sample.answers || []) {
      if (a.names && a.names.length) {
        const nw = a.names.map((n) => ({ relation: n.kind, text: n.text }));
        const shown = displayComment(a.comment, nw);
        if (shown !== (a.comment || '')) trimmed++; else notTrimmed.push(a.id);
      }
    }
    check('comment rule: 43 answers trimmed, 2 not', trimmed === 43 && notTrimmed.length === 2, JSON.stringify(notTrimmed));
    check('comment rule: the 2 not trimmed are c38/c93', notTrimmed.includes('c38:arxiv-2505.20063') && notTrimmed.includes('c93:arxiv-2606.02061'), JSON.stringify(notTrimmed));
    check('comment rule: only-the-sentence → empty', displayComment('Conflicts with: X et al.', [{ relation: 'disputes', text: 'X et al.' }]) === '');
    check('comment rule: sentence in the middle stays', displayComment('Conflicts with: X. But we found Y.', [{ relation: 'disputes', text: 'X' }]) === 'Conflicts with: X. But we found Y.');
    check('comment rule: keeps previous sentence period', displayComment('Foo bar. Conflicts with: Zed.', [{ relation: 'disputes', text: 'Zed' }]) === 'Foo bar.');
  }

  // ===================== FIXED QUERY COUNT PER PAGE =====================
  {
    const graphLinkReads = require('./src/utils/graphLinkReads');
    const dbPool = require('./src/config/database');
    const orig = dbPool.query.bind(dbPool);
    let qCount = 0;
    dbPool.query = (...args) => { qCount++; return orig(...args); };
    // o528's child edges + their answers as rows.
    const o528edge = qEdge.get('o528');
    const o528concept = (await sql('SELECT child_id FROM edges WHERE id=$1', [o528edge]))[0].child_id;
    const o528path = (await sql('SELECT graph_path FROM edges WHERE id=$1', [o528edge]))[0].graph_path;
    const childFull = [...(o528path || []), o528concept];
    const childEdges = await sql(`SELECT id FROM edges WHERE graph_path=$1::int[] AND is_hidden=false AND deleted_at IS NULL ORDER BY id`, [childFull]);
    async function rowsFor(edges) {
      const rows = [];
      for (const e of edges) {
        const ans = await sql('SELECT id FROM concept_links WHERE edge_id=$1 AND legal_hold=false', [e.id]);
        rows.push({ edge_id: e.id, answers: ans.map((a) => ({ id: a.id })) });
      }
      return rows;
    }
    const manyRows = await rowsFor(childEdges);
    // Pick a single-question page that HAS an answer, so the query count matches the
    // multi-question page (a page with no answers skips the per-answer link queries).
    const oneRows = [manyRows.find((r) => r.answers.length) || manyRows[0]].filter(Boolean);
    qCount = 0; await graphLinkReads.attachGraphLinks(manyRows, cid); const qMany = qCount;
    qCount = 0; await graphLinkReads.attachGraphLinks(oneRows, cid); const qOne = qCount;
    dbPool.query = orig;
    check(`fixed query count: o528 (${childEdges.length} children) == 1-question page (${qMany} vs ${qOne})`, qMany === qOne, `${qMany} vs ${qOne}`);

    // response time, before vs after: time the full page GET (after), and the added
    // graphLinkReads cost in isolation (before ≈ after − added).
    const t0 = Date.now(); await api('GET', `/concepts/${o528concept}?path=${(o528path || []).join(',')}`, null); const pageMs = Date.now() - t0;
    const t1 = Date.now(); const cnt = 5; for (let i = 0; i < cnt; i++) await graphLinkReads.attachGraphLinks(manyRows, cid); const addedMs = (Date.now() - t1) / cnt;
    results.push(`\n**Timing:** o528 page GET ≈ ${pageMs} ms (after). graphLinkReads overhead ≈ ${addedMs.toFixed(1)} ms/page → before ≈ ${(pageMs - addedMs).toFixed(0)} ms. Sample import ${sampleMs} ms.`);
  }

  // ---- cleanup ----
  for (const c of created.communities) { await pool.query('DELETE FROM concepts WHERE community_id=$1', [c]); await pool.query('DELETE FROM communities WHERE id=$1', [c]); }
  for (const u of created.users) await pool.query('DELETE FROM users WHERE id=$1', [u]);

  results.unshift(`# Phase 85b test results\n\n${passed} passed, ${failed} failed.\n`);
  fs.writeFileSync(path.join(__dirname, 'test-results-section-85b.md'), results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed. Results → test-results-section-85b.md`);
}

run()
  .catch((e) => { console.error(e); failed++; })
  .finally(async () => {
    try { if (server) server.kill(); } catch (_) {}
    await pool.end();
    process.exit(failed ? 1 : 0);
  });
