// Phase 81a/81b scripted tests — erasing TEXT from the change history, and the
// update-email postal address. In the style of phase78a-test.js, but self-starting:
// this script spawns its OWN backend on PORT 5081 (with ADMIN_USER_ID set to a
// throwaway admin it creates), drives the real curated endpoints over HTTP to build
// change history, then exercises POST /api/admin/legal/history/search and /erase. It also
// spawns two short-lived servers to check the UPDATE_EMAILS_POSTAL_ADDRESS start
// guard, and builds update emails with updateEmail.buildUpdateEmail directly. Cleans
// up every row and process. Writes test-results-phase81.md.
//
// Re-run: node phase81-test.js   (it spawns its own server on 5081)
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const changeDigest = require('./src/utils/changeDigest');
const { buildUpdateEmail } = require('./src/utils/updateEmail');

const PORT = 5081;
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
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const created = { communities: [], users: [], removals: [] };
let ctr = 0;
const uniq = () => `${Date.now()}-${ctr++}-${Math.floor(Math.random() * 1e6)}`;
let attrId;

async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${u}`, 'p81-' + u, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
async function mkUser(username) {
  const u = username + uniq();
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at)
     VALUES ($1, $2, 'x', $3, now()) RETURNING id, username`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0];
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function addOwner(cid, uid) {
  await pool.query(
    `INSERT INTO community_owners (community_id, user_id, is_lead)
     VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead))
     ON CONFLICT DO NOTHING`, [cid, uid]);
}
const rootEdgeOf = async (conceptId) =>
  (await pool.query('SELECT id FROM edges WHERE parent_id IS NULL AND child_id=$1 AND graph_path=$2', [conceptId, '{}'])).rows[0]?.id;
const edgeOf = async (conceptId, gp) =>
  (await pool.query('SELECT id FROM edges WHERE child_id=$1 AND graph_path=$2', [conceptId, '{' + gp.join(',') + '}'])).rows[0]?.id;
const eventsFor = async (cid) => (await pool.query('SELECT * FROM change_events WHERE community_id=$1 ORDER BY id', [cid])).rows;
const linkRow = async (id) => (await pool.query('SELECT * FROM concept_links WHERE id=$1', [id])).rows[0] || null;

// Does the serialized before/after/question_text of ANY event in the community
// contain `needle`? Used to prove erased text is gone.
async function textAppears(cid, needle) {
  const evs = await eventsFor(cid);
  return evs.some((e) =>
    (e.question_text && e.question_text.includes(needle)) ||
    (e.before && JSON.stringify(e.before).includes(needle)) ||
    (e.after && JSON.stringify(e.after).includes(needle)));
}

// Replay vs live, projected to the visible graph (the "current visible state").
const J = (o) => JSON.stringify(o);
async function liveSnapshot(cid) {
  const rows = (await pool.query(
    `SELECT e.id, (e.graph_path || e.child_id) AS fullpath, c.name
       FROM edges e JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 AND e.is_hidden=false AND e.deleted_at IS NULL AND e.legal_hold=false AND c.legal_hold=false`, [cid])).rows;
  const out = new Map();
  for (const row of rows) {
    const ans = (await pool.query(
      `SELECT url, title, to_char(published_on,'YYYY-MM-DD') d FROM concept_links WHERE edge_id=$1 AND legal_hold=false`, [row.id])).rows
      .map((a) => ({ url: a.url, title: a.title, publishedOn: a.d })).sort((p, q) => J(p).localeCompare(J(q)));
    out.set(J(row.fullpath), { text: row.name, answers: ans });
  }
  return out;
}
async function replaySnapshot(cid) {
  const events = (await pool.query(
    `SELECT ce.*, cb.source FROM change_events ce JOIN change_batches cb ON cb.id=ce.batch_id
      WHERE ce.community_id=$1 ORDER BY ce.id`, [cid])).rows;
  const visIds = new Set((await pool.query(
    `SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 AND e.is_hidden=false AND e.deleted_at IS NULL AND e.legal_hold=false AND c.legal_hold=false`, [cid])).rows.map((r) => r.id));
  const liveLinkIds = new Set((await pool.query(
    `SELECT cl.id FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 AND cl.legal_hold=false AND e.is_hidden=false AND e.deleted_at IS NULL AND e.legal_hold=false AND c.legal_hold=false`, [cid])).rows.map((r) => r.id));
  const st = changeDigest.replay(events);
  const out = new Map();
  for (const [eid, n] of st) {
    if (!visIds.has(eid)) continue;
    const answers = [...n.answers.entries()].filter(([lid]) => liveLinkIds.has(lid))
      .map(([, a]) => ({ url: a.url, title: a.title, publishedOn: a.publishedOn })).sort((p, q) => J(p).localeCompare(J(q)));
    out.set(J(n.path), { text: n.text, answers });
  }
  return out;
}
const snapKey = (m) => J([...m.entries()].sort());
async function snapshotsMatch(cid) { return snapKey(await replaySnapshot(cid)) === snapKey(await liveSnapshot(cid)); }

// Backdate a batch (and its events) so digest periods can straddle it.
async function setBatchTime(batchId, iso) {
  await pool.query('UPDATE change_batches SET created_at=$2 WHERE id=$1', [batchId, iso]);
  await pool.query('UPDATE change_events SET created_at=$2 WHERE batch_id=$1', [batchId, iso]);
}
const batchesOf = async (cid) => (await pool.query('SELECT id FROM change_batches WHERE community_id=$1 ORDER BY id', [cid])).rows.map((r) => r.id);

// ── curated content helpers (real endpoints) ──
async function addRoot(name, cid, token) {
  const r = await api('POST', '/concepts/root', token, { name, attributeId: attrId, communityId: cid });
  return r;
}
async function addAnswer(edgeId, { url, title, comment, publishedOn = '2024-01-01', publisher = 'Venue' }, token) {
  const r = await api('POST', '/votes/web-links/add', token, { edgeId, url, title, comment, publishedOn, publisher });
  return r.data.webLink ? r.data.webLink.id : null;
}

let serverProc;
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}
function startServer(port, extraEnv, waitFor = 'Server is running on port') {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['src/server.js'], {
      cwd: __dirname,
      env: { ...process.env, PORT: String(port), NODE_ENV: 'development', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const onData = (d) => { out += d.toString(); if (out.includes(waitFor)) resolve({ proc, out: () => out }); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (d) => { out += d.toString(); });
    setTimeout(() => resolve({ proc, out: () => out }), 6000); // resolve anyway; caller inspects out()
    proc.on('error', reject);
  });
}

(async () => {
  try {
    attrId = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} busy`);

    const admin = await mkUser('p81admin');
    const owner = await mkUser('p81owner');
    const reader = await mkUser('p81reader');
    const tAdmin = tokenFor(admin.id), tOwner = tokenFor(owner.id), tReader = tokenFor(reader.id);

    const started = await startServer(PORT, { ADMIN_USER_ID: String(admin.id) });
    serverProc = started.proc;
    // Give it a moment if the banner came via the 6s fallback.
    await new Promise((r) => setTimeout(r, 400));

    // ====================================================================
    // Case A — removed answer: text gone from added/edited/removed AND a
    // question_restored payload.
    // ====================================================================
    const A = await mkCommunity('Erase A', 'curated');
    await addOwner(A.id, owner.id);
    const U_A = `http://example.com/a-${uniq()}`;
    const T1_A = `A-TITLE-ONE-${uniq()}`;
    const T2_A = `A-TITLE-TWO-${uniq()}`;
    const C_A = `A-COMMENT-${uniq()}`;
    {
      const rr = await addRoot('Qa ' + uniq(), A.id, tOwner);
      const qaConcept = rr.data.concept?.id || rr.data.id || rr.data.conceptId;
      const qaEdge = await rootEdgeOf(qaConcept);
      const linkId = await addAnswer(qaEdge, { url: U_A, title: T1_A, comment: C_A }, tOwner);
      await api('POST', `/votes/web-links/${linkId}/edit`, tOwner, { title: T2_A });
      await api('POST', `/concepts/edges/${qaEdge}/delete`, tOwner);              // soft-delete Qa
      await addRoot((await pool.query('SELECT name FROM concepts WHERE id=$1', [qaConcept])).rows[0].name, A.id, tOwner); // restore → question_restored (nested A)
      await api('POST', '/votes/web-links/remove', tOwner, { linkId });           // hard-remove A

      // sanity: the text is present before erasing
      const beforeHas = (await textAppears(A.id, U_A)) && (await textAppears(A.id, T1_A)) && (await textAppears(A.id, T2_A)) && (await textAppears(A.id, C_A));
      check('A: original answer text present in history before erase', beforeHas);
      const restoredHasA = (await eventsFor(A.id)).some((e) => e.kind === 'question_restored' && JSON.stringify(e.after || {}).includes(U_A));
      check('A: a question_restored payload references the answer', restoredHasA);

      const dry = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'user_request', dryRun: true });
      check('A: dry run reports events and changes nothing', dry.status === 200 && dry.data.eventsChanged >= 3 && dry.data.storedAnswerDeleted === false, J(dry.data));
      const stillThere = await textAppears(A.id, U_A);
      check('A: dry run left the text in place', stillThere === true);

      const er = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'user_request', notes: 'at user request', dryRun: false });
      check('A: erase succeeds', er.status === 200 && er.data.eventsChanged >= 3, J(er.data));
      const gone = !(await textAppears(A.id, U_A)) && !(await textAppears(A.id, T1_A)) && !(await textAppears(A.id, T2_A)) && !(await textAppears(A.id, C_A));
      check('A: url, both titles and comment gone from every event (added/edited/removed/restored)', gone);
      check('A: replay still equals the current visible state', await snapshotsMatch(A.id));
      const he = (await pool.query('SELECT * FROM history_erasures WHERE link_id=$1', [linkId])).rows[0];
      check('A: history_erasures row written, no text columns, notes kept', !!he && he.reason === 'user_request' && he.notes === 'at user request' && !('url' in he) && !J(he).includes(U_A), J(he));
      // erasing again → nothing_to_erase
      const again = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'user_request', dryRun: false });
      check('A: erasing again → 409 nothing_to_erase', again.status === 409 && again.data.code === 'nothing_to_erase', J(again.data));
    }

    // ====================================================================
    // Case B — live answer that was edited: only earlier values go.
    // ====================================================================
    const B = await mkCommunity('Erase B', 'curated');
    await addOwner(B.id, owner.id);
    {
      const rr = await addRoot('Qb ' + uniq(), B.id, tOwner);
      const concept = rr.data.concept?.id || rr.data.id;
      const edge = await rootEdgeOf(concept);
      const BT1 = `B-OLD-${uniq()}`, BT2 = `B-NEW-${uniq()}`, BC = `B-KEEPCOMMENT-${uniq()}`;
      const U_B = `http://example.com/b-${uniq()}`;
      const linkId = await addAnswer(edge, { url: U_B, title: BT1, comment: BC }, tOwner);
      await api('POST', `/votes/web-links/${linkId}/edit`, tOwner, { title: BT2 }); // current title BT2
      const er = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'legal', dryRun: false });
      check('B: erase earlier value succeeds (2 events)', er.status === 200 && er.data.eventsChanged === 2, J(er.data));
      check('B: the old title is gone from history', !(await textAppears(B.id, BT1)));
      check('B: the current title is still in history', await textAppears(B.id, BT2));
      const live = await linkRow(linkId);
      check('B: the live answer is unchanged (title, url, comment)', live && live.title === BT2 && live.url === U_B && live.comment === BC, J(live));
      check('B: replay still equals the current visible state', await snapshotsMatch(B.id));
    }

    // ====================================================================
    // Case C — answer under a removed question: row deleted, restore does not
    // bring it back.
    // ====================================================================
    const C = await mkCommunity('Erase C', 'curated');
    await addOwner(C.id, owner.id);
    {
      const rr = await addRoot('Qc ' + uniq(), C.id, tOwner);
      const concept = rr.data.concept?.id || rr.data.id;
      const name = (await pool.query('SELECT name FROM concepts WHERE id=$1', [concept])).rows[0].name;
      const edge = await rootEdgeOf(concept);
      const U_C = `http://example.com/c-${uniq()}`;
      const linkId = await addAnswer(edge, { url: U_C, title: `C-T-${uniq()}`, comment: 'c' }, tOwner);
      await api('POST', `/concepts/edges/${edge}/delete`, tOwner); // soft-delete the question (link row remains, hidden)
      check('C: the answer row still exists while the question is removed', !!(await linkRow(linkId)));
      const er = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'user_request', dryRun: false });
      check('C: erase reports storedAnswerDeleted', er.status === 200 && er.data.storedAnswerDeleted === true, J(er.data));
      check('C: the concept_links row is deleted', !(await linkRow(linkId)));
      const logRow = (await pool.query('SELECT * FROM link_removal_log WHERE removed_link_id=$1', [linkId])).rows[0];
      check('C: a link_removal_log row was written', !!logRow);
      // restore the question — the answer must NOT come back
      await addRoot(name, C.id, tOwner);
      const newEdge = await rootEdgeOf(concept);
      const ansAfter = (await pool.query('SELECT COUNT(*)::int c FROM concept_links WHERE edge_id=$1', [newEdge])).rows[0].c;
      check('C: restoring the question does not bring the answer back', ansAfter === 0, 'answers=' + ansAfter);
      check('C: replay still equals the current visible state', await snapshotsMatch(C.id));
    }

    // ====================================================================
    // Case D — earlier question wording, including a question in two places.
    // ====================================================================
    const D = await mkCommunity('Erase D', 'curated');
    await addOwner(D.id, owner.id);
    {
      // root goal + two sub-goal placements of the same child concept
      const g = await addRoot('Dgoal ' + uniq(), D.id, tOwner);
      const gConcept = g.data.concept?.id || g.data.id;
      const gEdge = await rootEdgeOf(gConcept);
      await api('POST', '/concepts/child', tOwner, { name: 'P1 ' + uniq(), parentId: gConcept, path: '' });
      await api('POST', '/concepts/child', tOwner, { name: 'P2 ' + uniq(), parentId: gConcept, path: '' });
      const p1 = (await pool.query("SELECT child_id FROM edges WHERE graph_path=$1 ORDER BY id LIMIT 1", ['{' + gConcept + '}'])).rows[0].child_id;
      const rowsP = (await pool.query("SELECT child_id FROM edges WHERE graph_path=$1 ORDER BY id", ['{' + gConcept + '}'])).rows;
      const p2 = rowsP[1].child_id;
      const W1 = `D-WORD-ONE-${uniq()}`;
      // same concept under both P1 and P2 (case-insensitive reuse → one concept, two edges)
      await api('POST', '/concepts/child', tOwner, { name: W1, parentId: p1, path: String(gConcept) });
      await api('POST', '/concepts/child', tOwner, { name: W1, parentId: p2, path: String(gConcept) });
      const qConcept = (await pool.query('SELECT id FROM concepts WHERE community_id=$1 AND LOWER(name)=LOWER($2)', [D.id, W1])).rows[0].id;
      const W2 = `D-WORD-TWO-${uniq()}`;
      await api('POST', `/concepts/${qConcept}/rename`, tOwner, { name: W2 }); // current name W2

      const placements = (await pool.query('SELECT COUNT(*)::int c FROM edges WHERE child_id=$1', [qConcept])).rows[0].c;
      check('D: the question sits in two places', placements === 2, 'placements=' + placements);
      check('D: the earlier wording is present in history before erase', await textAppears(D.id, W1));

      // erase the current name → refused
      const cur = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'question_wording', conceptId: qConcept, wording: W2, reason: 'user_request', dryRun: false });
      check('D: erasing the current name → 409 current_wording', cur.status === 409 && cur.data.code === 'current_wording', J(cur.data));

      const er = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'question_wording', conceptId: qConcept, wording: W1, reason: 'user_request', dryRun: false });
      check('D: erase earlier wording succeeds across both placements', er.status === 200 && er.data.eventsChanged >= 2, J(er.data));
      check('D: the earlier wording is gone from history', !(await textAppears(D.id, W1)));
      check('D: the current wording remains in history', await textAppears(D.id, W2));
      check('D: replay still equals the current visible state', await snapshotsMatch(D.id));
      // nothing left to erase for W1
      const again = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'question_wording', conceptId: qConcept, wording: W1, reason: 'user_request', dryRun: false });
      check('D: erasing the same wording again → 409 nothing_to_erase', again.status === 409 && again.data.code === 'nothing_to_erase', J(again.data));
    }

    // ====================================================================
    // Case E — legal hold blocks erasing; restore then erase works.
    // ====================================================================
    {
      const rr = await addRoot('Qe ' + uniq(), B.id, tOwner);
      const concept = rr.data.concept?.id || rr.data.id;
      const edge = await rootEdgeOf(concept);
      const ET = `E-TITLE-${uniq()}`, EU = `http://example.com/e-${uniq()}`;
      const linkId = await addAnswer(edge, { url: EU, title: ET, comment: 'e' }, tOwner);
      // legally remove the link (admin) — marks its events + sets legal_hold
      const rem = await api('POST', '/admin/legal-removal', tAdmin, { target_type: 'web_link', target_id: linkId, removal_reason: 'court_order' });
      check('E: legal removal of the link succeeds', rem.status === 200 && rem.data.legal_removal_id, J(rem.data));
      created.removals.push(rem.data.legal_removal_id);
      const blocked = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'legal', dryRun: false });
      check('E: erasing a legally-held answer → 409 legal_hold', blocked.status === 409 && blocked.data.code === 'legal_hold', J(blocked.data));
      check('E: the text is still present (held for a possible counter-notice)', await textAppears(B.id, ET));
      // restore the removal
      const res = await api('POST', `/admin/legal/removals/${rem.data.legal_removal_id}/restore`, tAdmin);
      check('E: restore succeeds and clears the hold', res.status === 200, J(res.data));
      const nowOk = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'legal', dryRun: false });
      // live visible answer with no earlier edits → nothing_to_erase (there is no earlier wording); prove the hold no longer blocks.
      check('E: after restore the legal hold no longer blocks (no longer 409 legal_hold)', nowOk.data.code !== 'legal_hold', J(nowOk.data));
    }

    // ====================================================================
    // Permissions + validation.
    // ====================================================================
    {
      const noTokenGet = await api('POST', '/admin/legal/history/search', null, { q: 'abc' });
      check('perm: search with no token → 401', noTokenGet.status === 401);
      const readerGet = await api('POST', '/admin/legal/history/search', tReader, { q: 'abc' });
      check('perm: search as non-admin → 403', readerGet.status === 403);
      const noTokenPost = await api('POST', '/admin/legal/history/erase', null, { targetType: 'answer', linkId: 1, reason: 'legal' });
      check('perm: POST erase with no token → 401', noTokenPost.status === 401);
      const readerPost = await api('POST', '/admin/legal/history/erase', tReader, { targetType: 'answer', linkId: 1, reason: 'legal' });
      check('perm: POST erase as non-admin → 403', readerPost.status === 403);
      const oldGet = await api('GET', '/admin/legal/history?q=abc', tAdmin);
      check('search: the old GET address is gone → 404', oldGet.status === 404);
      const noParams = await api('POST', '/admin/legal/history/search', tAdmin, {});
      check('validate: search without q or username → 400', noParams.status === 400);
      const shortQ = await api('POST', '/admin/legal/history/search', tAdmin, { q: 'ab' });
      check('validate: search with a 2-char q and no username → 400', shortQ.status === 400);
      const badType = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'nope', linkId: 1, reason: 'legal' });
      check('validate: bad targetType → 400', badType.status === 400);
      const badReason = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId: 1, reason: 'because' });
      check('validate: bad reason → 400', badReason.status === 400);
      const notFound = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId: 999999999, reason: 'legal', dryRun: true });
      check('validate: unknown link → 404 not_found', notFound.status === 404 && notFound.data.code === 'not_found', J(notFound.data));
      const noWording = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'question_wording', conceptId: 1, reason: 'legal' });
      check('validate: question_wording without wording → 400', noWording.status === 400);
    }

    // ====================================================================
    // Search: by text (with % and _), by id, by username; deleted user → null.
    // ====================================================================
    const S = await mkCommunity('Erase S', 'curated');
    await addOwner(S.id, owner.id);
    {
      const rr = await addRoot('Qs ' + uniq(), S.id, tOwner);
      const concept = rr.data.concept?.id || rr.data.id;
      const edge = await rootEdgeOf(concept);
      const search = (body) => api('POST', '/admin/legal/history/search', tAdmin, body);
      const special = `S_pct%mark-${uniq()}`;             // contains _ and %
      const url = `http://example.com/s-${uniq()}`;
      // two edits: SV1 (original) → SV2 → SV3 (current). SV1 and SV2 are earlier values.
      const SV2 = `S-mid-${uniq()}`, SV3 = `S-current-${uniq()}`;
      const linkId = await addAnswer(edge, { url, title: special, comment: 'keepme' }, tOwner);
      await api('POST', `/votes/web-links/${linkId}/edit`, tOwner, { title: SV2 });
      await api('POST', `/votes/web-links/${linkId}/edit`, tOwner, { title: SV3 });

      const byText = await search({ q: special });
      const itByText = (byText.data.items || []).find((it) => it.linkId === linkId);
      check('search: a query with % and _ finds the earlier title (literal match)', byText.status === 200 && !!itByText, J(byText.data));
      const titleVals = (itByText?.earlierValues || []).filter((e) => e.field === 'title').map((e) => e.value);
      check('search: earlierValues lists BOTH earlier titles and not the current one',
        titleVals.includes(special) && titleVals.includes(SV2) && !titleVals.includes(SV3), J(titleVals));

      const byId = await search({ q: String(linkId) });
      check('search: a whole number matches the link id', (byId.data.items || []).some((it) => it.linkId === linkId));

      const byUser = await search({ username: owner.username });
      check('search: by username finds the owner\'s items', (byUser.data.items || []).length >= 1 && (byUser.data.items || []).some((it) => it.addedBy === owner.username), J((byUser.data.items || []).slice(0, 2)));

      // deleted-user case: null out batch user + added_by, then search by text
      const delTitle = `S-DELUSER-${uniq()}`;
      const linkId2 = await addAnswer(edge, { url: `http://example.com/s2-${uniq()}`, title: delTitle, comment: 'x' }, tOwner);
      await api('POST', `/votes/web-links/${linkId2}/edit`, tOwner, { title: `S2-cur-${uniq()}` });
      await pool.query('UPDATE concept_links SET added_by=NULL WHERE id=$1', [linkId2]);
      await pool.query(`UPDATE change_batches SET user_id=NULL WHERE id IN (SELECT batch_id FROM change_events WHERE link_id=$1)`, [linkId2]);
      const delSearch = await search({ q: delTitle });
      const delItem = (delSearch.data.items || []).find((it) => it.linkId === linkId2);
      check('search: a deleted user\'s item shows a null name', !!delItem && delItem.addedBy === null, J(delItem));
    }

    // ====================================================================
    // G — a legal removal ABOVE the answer (never delete the row for good).
    // Parent P, child C with an answer; legally remove P (concept, then edge);
    // erasing C's answer is refused and the row/history are untouched; restore
    // makes it visible again.
    // ====================================================================
    for (const removalTargetType of ['concept', 'edge']) {
      const G = await mkCommunity('Erase G ' + removalTargetType, 'curated');
      const gOwner = await mkUser('p81gowner'); const tG = tokenFor(gOwner.id);
      await addOwner(G.id, gOwner.id);
      const other = await mkUser('p81other');
      await addOwner(G.id, other.id);
      const rr = await addRoot('Pgoal ' + uniq(), G.id, tG);
      const pConcept = rr.data.concept?.id || rr.data.id;
      const pEdge = await rootEdgeOf(pConcept);
      await api('POST', '/concepts/child', tokenFor(other.id), { name: 'Gchild ' + uniq(), parentId: pConcept, path: '' });
      const cConcept = (await pool.query("SELECT child_id FROM edges WHERE graph_path=$1 ORDER BY id LIMIT 1", ['{' + pConcept + '}'])).rows[0].child_id;
      const cEdge = await edgeOf(cConcept, [pConcept]);
      const GU = `http://example.com/g-${uniq()}`, GT = `G-TITLE-${uniq()}`;
      const linkId = await addAnswer(cEdge, { url: GU, title: GT, comment: 'g' }, tokenFor(other.id));

      // legally remove the PARENT (above the answer), not the answer or its edge
      const target_id = removalTargetType === 'concept' ? pConcept : pEdge;
      const rem = await api('POST', '/admin/legal-removal', tAdmin, { target_type: removalTargetType, target_id, removal_reason: 'court_order' });
      check(`G/${removalTargetType}: legal removal of the parent succeeds`, rem.status === 200 && rem.data.legal_removal_id, J(rem.data));
      created.removals.push(rem.data.legal_removal_id);

      const evBefore = JSON.stringify(await eventsFor(G.id));
      const dry = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'legal', dryRun: true });
      check(`G/${removalTargetType}: dry-run erase → 409 legal_hold`, dry.status === 409 && dry.data.code === 'legal_hold', J(dry.data));
      const real = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId, reason: 'legal', dryRun: false });
      check(`G/${removalTargetType}: real erase → 409 legal_hold`, real.status === 409 && real.data.code === 'legal_hold', J(real.data));
      check(`G/${removalTargetType}: the answer row is untouched`, !!(await linkRow(linkId)));
      check(`G/${removalTargetType}: the history is untouched`, JSON.stringify(await eventsFor(G.id)) === evBefore);

      const res = await api('POST', `/admin/legal/removals/${rem.data.legal_removal_id}/restore`, tAdmin);
      check(`G/${removalTargetType}: restore succeeds`, res.status === 200, J(res.data));
      const vis = await changeDigest.isEdgeVisible(pool, cEdge);
      check(`G/${removalTargetType}: the answer's question is visible again after restore`, vis && vis.visible, J(vis));
    }

    // ====================================================================
    // H — copiesElsewhere counts communities, not answers: an answer copied
    // twice inside ONE other community counts as 1.
    // ====================================================================
    {
      const hOwner = await mkUser('p81howner'); const tH = tokenFor(hOwner.id);
      const sharedUrl = `http://example.com/shared-${uniq()}`;
      const sharedComment = `shared-comment-${uniq()}`;
      // community H1 holds the answer we will erase.
      const H1 = await mkCommunity('Erase H1', 'curated'); await addOwner(H1.id, hOwner.id);
      const rrH = await addRoot('Qh ' + uniq(), H1.id, tH);
      const hConcept = rrH.data.concept?.id || rrH.data.id;
      const hEdge = await rootEdgeOf(hConcept);
      const hLink = await addAnswer(hEdge, { url: sharedUrl, title: 'H title', comment: sharedComment }, tH);
      await api('POST', `/votes/web-links/${hLink}/edit`, tH, { title: `H title new ${uniq()}` }); // an earlier value, so it is erasable (url+comment unchanged)
      // community H2 holds the SAME url+comment on TWO questions (two answers, one community).
      const H2 = await mkCommunity('Erase H2', 'curated'); await addOwner(H2.id, hOwner.id);
      const rrA = await addRoot('Qh2a ' + uniq(), H2.id, tH);
      const h2a = await rootEdgeOf(rrA.data.concept?.id || rrA.data.id);
      await addAnswer(h2a, { url: sharedUrl, title: 'copy a', comment: sharedComment }, tH);
      const rrB = await addRoot('Qh2b ' + uniq(), H2.id, tH);
      const h2b = await rootEdgeOf(rrB.data.concept?.id || rrB.data.id);
      await addAnswer(h2b, { url: sharedUrl, title: 'copy b', comment: sharedComment }, tH);

      const dry = await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'answer', linkId: hLink, reason: 'legal', dryRun: true });
      check('H: two copies in one other community count as 1', dry.status === 200 && dry.data.copiesElsewhere === 1, J(dry.data));
    }

    // ====================================================================
    // F — the weekly digest and the email show "earlier wording removed",
    // never "null". Uses backdated batches so the period straddles a rename.
    // ====================================================================
    const F = await mkCommunity('Erase F', 'curated');
    const fOwner = await mkUser('p81fowner'); const tF = tokenFor(fOwner.id);
    await addOwner(F.id, fOwner.id);
    {
      const W1 = `F-WORD-ONE-${uniq()}`, W2 = `F-WORD-TWO-${uniq()}`, W3 = `F-WORD-THREE-${uniq()}`;
      const rr = await addRoot(W1, F.id, tF);
      const concept = rr.data.concept?.id || rr.data.id;
      await api('POST', `/concepts/${concept}/rename`, tF, { name: W2 });
      await api('POST', `/concepts/${concept}/rename`, tF, { name: W3 });
      const [bAdd, bR1, bR2] = await batchesOf(F.id);
      await setBatchTime(bAdd, '2026-01-01T00:00:00Z');
      await setBatchTime(bR1, '2026-01-08T00:00:00Z');
      await setBatchTime(bR2, '2026-01-09T00:00:00Z');
      const slug = F.slug;
      const mkSection = (digest, from, to) => ({
        kind: 'community', title: 'F community', slug, communityId: F.id, conceptId: null, path: null,
        frequency: 'weekly', periodFrom: from, periodTo: to, changesWeekMonday: '2026-01-05', spansWeeks: true,
        digest, coveredFollowIds: [1],
      });
      const emailArgs = (section, postal) => ({
        sections: [section], baseUrl: 'http://localhost:5173',
        stopUrl: 'http://localhost:5173/email-updates/stop?token=t',
        profileUrl: 'http://localhost:5173/profile/1', postalAddress: postal,
      });

      // to-null case: period [day5, day8.5] shows W1→W2; erase W2 (earlier, since current is W3)
      changeDigest._clearCache();
      let dig = await changeDigest.buildDigest(pool, { communityId: F.id, from: new Date('2026-01-05T00:00:00Z'), to: new Date('2026-01-08T12:00:00Z') });
      check('F: pre-erase digest has a reworded W1 → W2', dig.edits.reworded.some((r) => r.from === W1 && r.to === W2), J(dig.edits.reworded));
      await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'question_wording', conceptId: concept, wording: W2, reason: 'legal', dryRun: false });
      changeDigest._clearCache();
      dig = await changeDigest.buildDigest(pool, { communityId: F.id, from: new Date('2026-01-05T00:00:00Z'), to: new Date('2026-01-08T12:00:00Z') });
      const rwToNull = dig.edits.reworded.find((r) => r.edgeId != null && r.to === null);
      check('F: after erasing the newer wording, reworded.to is null (not "null")', !!rwToNull && rwToNull.from === W1, J(dig.edits.reworded));
      const em1 = buildUpdateEmail(emailArgs(mkSection(dig, new Date('2026-01-05T00:00:00Z'), new Date('2026-01-08T12:00:00Z')), ''));
      check('F: to-null email links the current name, never literal "null"', em1.html.includes(W3) && !/&rarr;\s*null/i.test(em1.html) && !em1.text.includes('→ "null"'), 'see email');

      // from-null case: period [day5, day10] shows W1→W3; erase W1
      await api('POST', '/admin/legal/history/erase', tAdmin, { targetType: 'question_wording', conceptId: concept, wording: W1, reason: 'legal', dryRun: false });
      changeDigest._clearCache();
      dig = await changeDigest.buildDigest(pool, { communityId: F.id, from: new Date('2026-01-05T00:00:00Z'), to: new Date('2026-01-10T00:00:00Z') });
      const rwFromNull = dig.edits.reworded.find((r) => r.from === null);
      check('F: after erasing the earlier wording, reworded.from is null', !!rwFromNull && rwFromNull.to === W3, J(dig.edits.reworded));
      const em2 = buildUpdateEmail(emailArgs(mkSection(dig, new Date('2026-01-05T00:00:00Z'), new Date('2026-01-10T00:00:00Z')), 'PO Box 77, Testville'));
      // Phase 80c: the email no longer shows the old→new wording pair (that lived in the
      // retired "Edits to the graph" block). A reworded highlight now shows the CURRENT
      // name only, so the erased earlier wording and the word "null" never appear. The
      // "earlier wording removed" phrase remains on the "What changed" page.
      check('F: from-null email shows the current wording, never the erased text', em2.html.includes(W3) && !em2.html.includes(W1) && em2.text.includes(W3) && !em2.text.includes(W1));
      check('F: that email does not render the literal word null for the wording', !em2.html.includes('>null<') && !em2.text.includes('"null"') && !/&rarr;\s*null/i.test(em2.html));

      // 81b: the postal address shows when set, not when empty.
      check('F/81b: postal address shown in HTML and text when set', em2.html.includes('PO Box 77, Testville') && em2.text.includes('PO Box 77, Testville'));
      check('F/81b: no postal line when unset', !em1.html.includes('PO Box') && !em1.text.includes('PO Box'));
    }

    // ====================================================================
    // 81b — the start guard (spawn short-lived servers; never real-send).
    // ====================================================================
    {
      const previewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p81-prev-'));
      // (a) enabled, no postal, no preview → must NOT start.
      const sa = await startServer(5181, { UPDATE_EMAILS_ENABLED: 'true', UPDATE_EMAILS_POSTAL_ADDRESS: '', UPDATE_EMAIL_PREVIEW_DIR: '' }, 'NOT started');
      await new Promise((r) => setTimeout(r, 1500));
      const outA = sa.out();
      try { sa.proc.kill(); } catch (_) {}
      check('81b: sender does NOT start when enabled but postal address is missing', /UPDATE_EMAILS_POSTAL_ADDRESS is missing/.test(outA) && !/email-update sender started/.test(outA), outA.split('\n').filter((l) => l.includes('updateSender')).join(' | '));

      // (b) enabled, no postal, preview dir set → starts (preview mode works without postal).
      const sb = await startServer(5182, { UPDATE_EMAILS_ENABLED: 'true', UPDATE_EMAILS_POSTAL_ADDRESS: '', UPDATE_EMAIL_PREVIEW_DIR: previewDir }, 'email-update sender started');
      await new Promise((r) => setTimeout(r, 1500));
      const outB = sb.out();
      try { sb.proc.kill(); } catch (_) {}
      check('81b: preview mode still starts without a postal address', /email-update sender started/.test(outB), outB.split('\n').filter((l) => l.includes('updateSender')).join(' | '));
      try { fs.rmSync(previewDir, { recursive: true, force: true }); } catch (_) {}
    }

    // ====================================================================
    // 81c — Terms version is 2.0.
    // ====================================================================
    {
      const be = require('./src/config/constants');
      check('81c: backend CURRENT_TOS_VERSION is 2.0', be.CURRENT_TOS_VERSION === '2.0', be.CURRENT_TOS_VERSION);
    }

  } catch (err) {
    check('test harness ran without throwing', false, err.stack || err.message);
  } finally {
    // cleanup
    try {
      for (const id of created.removals) await pool.query('DELETE FROM legal_removals WHERE id=$1', [id]).catch(() => {});
      // concepts.community_id is a RESTRICT FK, so delete concepts (cascades edges,
      // links, tags…) before the community (which cascades batches/events/erasures/…).
      for (const cid of created.communities) {
        await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
        await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
      }
      for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    } catch (_) {}
    try { if (serverProc) serverProc.kill(); } catch (_) {}
    await pool.end();
    const report = `# Phase 81 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-phase81.md'), report);
    console.log(`\n${passed} passed, ${failed} failed. Report: test-results-phase81.md`);
    process.exit(failed ? 1 : 0);
  }
})();
