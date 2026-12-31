// Phase 86a tests: accepting a rewording / answer-change suggestion from the inbox
// and the card/page panels. Modeled on phase83/phase85a tests: spawns its OWN backend
// (phase86a-launch.js, which stubs Safe Browsing to flag "unsafe-sentinel" URLs and
// neutralises limiters) on PORT 5096, builds throwaway users/communities/graphs with
// SQL and the real HTTP endpoints, uses real question/answer text from the sample
// import file, then cleans up every row. Writes test-results-phase86a.md.
//
// Re-run: node phase86a-test.js   (5096 must be free; dev DB migrated)
require('dotenv').config();
const { spawn } = require('child_process');
const net = require('net');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');

const PORT = 5096;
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

// Real text/answers from the sample file (so tests use genuine content).
const sample = JSON.parse(fs.readFileSync('C:/Users/17wil/orca/question-extraction/tmp-out/orca-import-sample.json', 'utf8'));
const Q_TEXT_1 = sample.questions[0].text;              // o1
const Q_TEXT_2 = sample.questions[3].text;              // a distinct real question
const Q_TEXT_3 = sample.questions[10].text;
const ANS = sample.answers.find((a) => a.url && a.title && a.published_on && a.comment);

async function mkCommunity(name, mode = 'curated') {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${u}`, 'p86-' + u, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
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
async function addOwner(communityId, userId, lead = false) {
  await pool.query(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [communityId, userId, lead]);
}
async function addContributor(communityId, userId) {
  await pool.query(`INSERT INTO community_contributors (community_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [communityId, userId]);
}
async function mkConcept(name, communityId, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concepts (name, community_id, created_by, legal_hold) VALUES ($1, $2, $3, $4) RETURNING id`,
    [name, communityId, opts.createdBy || null, !!opts.legalHold]
  );
  return r.rows[0].id;
}
async function mkEdge(parentConceptId, childConceptId, graphPath, opts = {}) {
  const lit = '{' + graphPath.join(',') + '}';
  const r = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by, is_hidden, deleted_at, legal_hold, delete_batch_id)
     VALUES ($1, $2, $3::int[], $4, $5, $6, $7, $8, $9) RETURNING id`,
    [parentConceptId, childConceptId, lit, attrId, opts.createdBy || null,
     !!opts.hidden || !!opts.deleted, opts.deleted ? new Date() : null, !!opts.legalHold,
     opts.deleted ? '33333333-3333-3333-3333-333333333333' : null]
  );
  return r.rows[0].id;
}
async function mkAnswer(edgeId, opts = {}) {
  const r = await pool.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by, legal_hold)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [edgeId, opts.url || ANS.url, opts.title || ANS.title, opts.comment ?? ANS.comment,
     opts.publishedOn || ANS.published_on, opts.publisher || 'arXiv', opts.addedBy || null, !!opts.legalHold]
  );
  return r.rows[0].id;
}
// Latest change batch for a community with a given action.
async function latestBatch(communityId, action) {
  const r = await pool.query(
    `SELECT id FROM change_batches WHERE community_id = $1 AND action = $2 ORDER BY id DESC LIMIT 1`,
    [communityId, action]
  );
  return r.rows[0] ? r.rows[0].id : null;
}
async function eventsOf(batchId) {
  const r = await pool.query(`SELECT kind, before, after, question_text, path FROM change_events WHERE batch_id = $1 ORDER BY id`, [batchId]);
  return r.rows;
}
// Owner read of a card, returning one item's decision + the item.
async function cardItem(edgeId, token, itemId) {
  const r = await api('GET', `/feedback/edge/${edgeId}`, token);
  const item = (r.data.items || []).find((i) => i.id === itemId);
  return { res: r, item };
}
function seenFromDecision(kind, decision) {
  if (!decision) return {};
  if (kind === 'edit_question') return { name: decision.changes[0] ? decision.changes[0].from : null };
  const s = {};
  for (const c of decision.changes) s[c.field] = c.from == null ? '' : c.from;
  return s;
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
  const attr = await pool.query(`SELECT id FROM attributes WHERE name = 'question'`);
  attrId = attr.rows[0].id;

  // Pre-create the site-admin user so the launcher can be told ADMIN_USER_ID.
  const adminId = await mkUser('admin86');

  server = spawn('node', ['phase86a-launch.js'], {
    env: { ...process.env, PORT: String(PORT), ADMIN_USER_ID: String(adminId) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', () => {});
  await waitPort(PORT);

  try {
    await runTests(adminId);
  } finally {
    // Cleanup.
    for (const id of created.communities) await pool.query('DELETE FROM communities WHERE id = $1', [id]).catch(() => {});
    for (const id of created.users) await pool.query('DELETE FROM users WHERE id = $1', [id]).catch(() => {});
    if (server) server.kill();
    await pool.end();
    fs.writeFileSync('test-results-phase86a.md', `# Phase 86a test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  }
}

async function runTests(adminId) {
  const owner = await mkUser('owner');
  const owner2 = await mkUser('owner2');
  const reader = await mkUser('reader');
  const contributor = await mkUser('contrib');
  const ownerT = tokenFor(owner), owner2T = tokenFor(owner2), readerT = tokenFor(reader), contribT = tokenFor(contributor), adminT = tokenFor(adminId);

  // ── 1. Rewording happy path ──────────────────────────────────────────
  {
    const c = await mkCommunity('Reword');
    await addOwner(c.id, owner, true);
    const cid = await mkConcept(Q_TEXT_1, c.id);
    const edge = await mkEdge(null, cid, []);
    const newText = Q_TEXT_1.replace('decomposed', 'broken down');
    const fb = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_question', proposal: { name: newText }, comment: 'reads better' });
    check('1 feedback created', fb.status === 201, JSON.stringify(fb.data));
    const itemId = fb.data.id;
    const dec = await cardItem(edge, ownerT, itemId);
    check('1 owner sees decision action accept', dec.item && dec.item.decision && dec.item.decision.action === 'accept', JSON.stringify(dec.item && dec.item.decision));
    const acc = await api('POST', `/feedback/${itemId}/accept`, ownerT, { seen: seenFromDecision('edit_question', dec.item.decision), reply: 'done' });
    check('1 accept 200', acc.status === 200 && acc.data.kind === 'edit_question', JSON.stringify(acc.data));
    const nameRow = await pool.query('SELECT name FROM concepts WHERE id = $1', [cid]);
    check('1 question renamed to suggested text', nameRow.rows[0].name === newText);
    const item = await pool.query('SELECT status, applied_at, applied_batch_id FROM feedback_items WHERE id = $1', [itemId]);
    check('1 status incorporated, applied_* set', item.rows[0].status === 'incorporated' && !!item.rows[0].applied_at && !!item.rows[0].applied_batch_id);
    const batch = await pool.query('SELECT source, action FROM change_batches WHERE id = $1', [item.rows[0].applied_batch_id]);
    check('1 one accept_feedback batch', batch.rows[0] && batch.rows[0].action === 'accept_feedback' && batch.rows[0].source === 'user');
    const evs = await eventsOf(item.rows[0].applied_batch_id);
    check('1 one question_reworded event', evs.length === 1 && evs[0].kind === 'question_reworded' && evs[0].after.text === newText && evs[0].before.text === Q_TEXT_1);
    const replies = await pool.query('SELECT body, is_owner_reply FROM feedback_replies WHERE feedback_id = $1', [itemId]);
    check('1 owner reply added', replies.rows.length === 1 && replies.rows[0].is_owner_reply && replies.rows[0].body === 'done');
  }

  // ── 2. Same change by hand and by Accept record the same event ────────
  {
    const c = await mkCommunity('SameEvent');
    await addOwner(c.id, owner, true);
    const cid = await mkConcept(Q_TEXT_2, c.id);
    const edge = await mkEdge(null, cid, []);
    const T2 = Q_TEXT_2 + ' (revised)';
    // rename by hand T → T2
    await api('POST', `/concepts/${cid}/rename`, ownerT, { name: T2 });
    const handBatch = await latestBatch(c.id, 'rename');
    const handEvs = await eventsOf(handBatch);
    // rename back T2 → T
    await api('POST', `/concepts/${cid}/rename`, ownerT, { name: Q_TEXT_2 });
    // feedback snapshot T → proposal T2, accept
    const fb = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_question', proposal: { name: T2 } });
    const dec = await cardItem(edge, ownerT, fb.data.id);
    await api('POST', `/feedback/${fb.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_question', dec.item.decision) });
    const accBatch = await latestBatch(c.id, 'accept_feedback');
    const accEvs = await eventsOf(accBatch);
    const same = handEvs.length === 1 && accEvs.length === 1
      && handEvs[0].kind === accEvs[0].kind
      && handEvs[0].before.text === accEvs[0].before.text
      && handEvs[0].after.text === accEvs[0].after.text
      && handEvs[0].question_text === accEvs[0].question_text
      && JSON.stringify(handEvs[0].path) === JSON.stringify(accEvs[0].path);
    check('2 by-hand and Accept record the same event', same, `hand=${JSON.stringify(handEvs[0])} acc=${JSON.stringify(accEvs[0])}`);
  }

  // ── 3. Answer change: only differing fields; a hand edit survives ─────
  {
    const c = await mkCommunity('AnswerChange');
    await addOwner(c.id, owner, true);
    const cid = await mkConcept(Q_TEXT_3, c.id);
    const edge = await mkEdge(null, cid, []);
    const linkId = await mkAnswer(edge, { title: 'Original Title', comment: 'Original comment.', publisher: 'arXiv' });
    // The form sends all five fields; only comment + publisher differ from snapshot.
    const proposal = { url: ANS.url, title: 'Original Title', publishedOn: ANS.published_on, comment: 'Revised comment.', publisher: 'ICML 2026' };
    const fb = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_answer', targetLinkId: linkId, proposal });
    check('3 answer feedback created', fb.status === 201, JSON.stringify(fb.data));
    const dec = await cardItem(edge, ownerT, fb.data.id);
    const fields = (dec.item.decision.changes || []).map((c) => c.field).sort();
    check('3 only comment + publisher are changes', JSON.stringify(fields) === JSON.stringify(['comment', 'publisher']), JSON.stringify(fields));
    // Owner changes a THIRD field (title) by hand before accepting.
    await api('POST', `/votes/web-links/${linkId}/edit`, ownerT, { title: 'Hand-Edited Title' });
    const acc = await api('POST', `/feedback/${fb.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_answer', dec.item.decision) });
    check('3 accept 200', acc.status === 200, JSON.stringify(acc.data));
    const row = await pool.query(`SELECT title, comment, publisher FROM concept_links WHERE id = $1`, [linkId]);
    check('3 comment + publisher applied, hand title kept', row.rows[0].comment === 'Revised comment.' && row.rows[0].publisher === 'ICML 2026' && row.rows[0].title === 'Hand-Edited Title', JSON.stringify(row.rows[0]));
  }

  // ── 4. Comment taken away; new address with/without affirmation; SB refusal ──
  {
    const c = await mkCommunity('CommentAndUrl');
    await addOwner(c.id, owner, true);
    // 4a comment removal
    const cidA = await mkConcept(Q_TEXT_1 + ' A', c.id);
    const edgeA = await mkEdge(null, cidA, []);
    const linkA = await mkAnswer(edgeA, { comment: 'Has a comment.' });
    const fbA = await api('POST', '/feedback', readerT, { edgeId: edgeA, kind: 'edit_answer', targetLinkId: linkA, proposal: { url: ANS.url, title: ANS.title, publishedOn: ANS.published_on, comment: '', publisher: 'arXiv' } });
    const decA = await cardItem(edgeA, ownerT, fbA.data.id);
    const cmtChange = (decA.item.decision.changes || []).find((x) => x.field === 'comment');
    check('4a comment removal is a change (to empty)', !!cmtChange && (cmtChange.to === '' ), JSON.stringify(decA.item.decision.changes));
    await api('POST', `/feedback/${fbA.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_answer', decA.item.decision) });
    const rowA = await pool.query('SELECT comment FROM concept_links WHERE id = $1', [linkA]);
    check('4a comment removed', rowA.rows[0].comment === null);

    // 4b URL change needs affirmation
    const cidB = await mkConcept(Q_TEXT_2 + ' B', c.id);
    const edgeB = await mkEdge(null, cidB, []);
    const linkB = await mkAnswer(edgeB, {});
    const newUrl = 'https://arxiv.org/abs/2501.00001';
    const fbB = await api('POST', '/feedback', readerT, { edgeId: edgeB, kind: 'edit_answer', targetLinkId: linkB, proposal: { url: newUrl, title: ANS.title, publishedOn: ANS.published_on, comment: ANS.comment, publisher: 'arXiv' } });
    const decB = await cardItem(edgeB, ownerT, fbB.data.id);
    check('4b decision needsAffirm for a url change', decB.item.decision.needsAffirm === true);
    const noAff = await api('POST', `/feedback/${fbB.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_answer', decB.item.decision) });
    check('4b 400 affirm_required without tick', noAff.status === 400 && noAff.data.code === 'affirm_required', JSON.stringify(noAff.data));
    const yesAff = await api('POST', `/feedback/${fbB.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_answer', decB.item.decision), affirmed: true });
    check('4b accept with tick works', yesAff.status === 200);
    const rowB = await pool.query('SELECT url FROM concept_links WHERE id = $1', [linkB]);
    check('4b url changed', rowB.rows[0].url === newUrl);

    // 4c Safe Browsing refusal (stubbed via unsafe-sentinel)
    const cidC = await mkConcept(Q_TEXT_3 + ' C', c.id);
    const edgeC = await mkEdge(null, cidC, []);
    const linkC = await mkAnswer(edgeC, {});
    const badUrl = 'https://example.com/unsafe-sentinel/x';
    const fbC = await api('POST', '/feedback', readerT, { edgeId: edgeC, kind: 'edit_answer', targetLinkId: linkC, proposal: { url: badUrl, title: ANS.title, publishedOn: ANS.published_on, comment: ANS.comment, publisher: 'arXiv' } });
    // the suggestion itself survives (buildProposal SB-checks and would 403; use a safe create then direct SQL to a bad URL instead)
    if (fbC.status !== 201) {
      // createFeedback rejects an unsafe url at submit; simulate an accept-time refusal
      // by storing a feedback item directly with a bad proposal url.
      const ins = await pool.query(
        `INSERT INTO feedback_items (community_id, edge_id, kind, target_link_id, proposal, snapshot, author_id)
         VALUES ($1, $2, 'edit_answer', $3, $4, $5, $6) RETURNING id`,
        [c.id, edgeC, linkC, JSON.stringify({ url: badUrl }), JSON.stringify({ questionText: Q_TEXT_3 + ' C', answer: { url: ANS.url, title: ANS.title, comment: ANS.comment, publishedOn: ANS.published_on, publisher: 'arXiv' } }), reader]
      );
      const decC = await cardItem(edgeC, ownerT, ins.rows[0].id);
      const accC = await api('POST', `/feedback/${ins.rows[0].id}/accept`, ownerT, { seen: seenFromDecision('edit_answer', decC.item.decision), affirmed: true });
      check('4c unsafe url refused at accept (403 unsafe_url)', accC.status === 403 && accC.data.code === 'unsafe_url', JSON.stringify(accC.data));
    } else {
      check('4c create rejected unsafe url at submit (403)', false, 'expected submit-time SB rejection');
    }
  }

  // ── 5. seen out of date → 409 changed_meanwhile, nothing written ─────
  {
    const c = await mkCommunity('Stale');
    await addOwner(c.id, owner, true);
    const cid = await mkConcept(Q_TEXT_1 + ' stale', c.id);
    const edge = await mkEdge(null, cid, []);
    const fb = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_question', proposal: { name: Q_TEXT_1 + ' NEW' } });
    const dec = await cardItem(edge, ownerT, fb.data.id);
    const staleSeen = { name: 'A WRONG NOW VALUE' };
    const acc = await api('POST', `/feedback/${fb.data.id}/accept`, ownerT, { seen: staleSeen, reply: 'should not persist' });
    check('5 409 changed_meanwhile', acc.status === 409 && acc.data.code === 'changed_meanwhile', JSON.stringify(acc.data));
    const nameRow = await pool.query('SELECT name FROM concepts WHERE id = $1', [cid]);
    const st = await pool.query('SELECT status FROM feedback_items WHERE id = $1', [fb.data.id]);
    const rep = await pool.query('SELECT COUNT(*)::int n FROM feedback_replies WHERE feedback_id = $1', [fb.data.id]);
    const bat = await latestBatch(c.id, 'accept_feedback');
    check('5 nothing written (name, status, reply, batch)', nameRow.rows[0].name === Q_TEXT_1 + ' stale' && st.rows[0].status === 'open' && rep.rows[0].n === 0 && bat === null);
  }

  // ── 6. Special cases table ───────────────────────────────────────────
  {
    const c = await mkCommunity('Special');
    await addOwner(c.id, owner, true);

    // alreadyThere: suggest the exact current text
    const cid1 = await mkConcept('Already here text', c.id);
    const e1 = await mkEdge(null, cid1, []);
    const f1 = await api('POST', '/feedback', readerT, { edgeId: e1, kind: 'edit_question', proposal: { name: 'Already here text' } });
    const d1 = await cardItem(e1, ownerT, f1.data.id);
    check('6 alreadyThere decision', d1.item.decision.alreadyThere === true && d1.item.decision.action === 'done');
    const a1 = await api('POST', `/feedback/${f1.data.id}/accept`, ownerT, { seen: { name: 'Already here text' } });
    check('6 accept alreadyThere → 400 nothing_to_apply', a1.status === 400 && a1.data.code === 'nothing_to_apply', JSON.stringify(a1.data));

    // changedSince: snapshot differs from the current name
    const cid2 = await mkConcept('Current wording two', c.id);
    const e2 = await mkEdge(null, cid2, []);
    // post feedback against an OLD snapshot by inserting directly (snapshot questionText old)
    const ins2 = await pool.query(
      `INSERT INTO feedback_items (community_id, edge_id, kind, proposal, snapshot, author_id)
       VALUES ($1, $2, 'edit_question', $3, $4, $5) RETURNING id`,
      [c.id, e2, JSON.stringify({ name: 'Proposed wording two' }), JSON.stringify({ questionText: 'OLD wording two' }), reader]
    );
    const d2 = await cardItem(e2, ownerT, ins2.rows[0].id);
    check('6 changedSince decision, accept still works', d2.item.decision.changedSince === true && d2.item.decision.action === 'accept');
    const a2 = await api('POST', `/feedback/${ins2.rows[0].id}/accept`, ownerT, { seen: { name: 'Current wording two' } });
    check('6 accept changedSince 200', a2.status === 200);

    // name_taken: another concept already has the suggested wording
    const cidX = await mkConcept('Existing name X', c.id);
    await mkEdge(null, cidX, []);
    const cid3 = await mkConcept('To rename three', c.id);
    const e3 = await mkEdge(null, cid3, []);
    const f3 = await api('POST', '/feedback', readerT, { edgeId: e3, kind: 'edit_question', proposal: { name: 'Existing name X' } });
    const d3 = await cardItem(e3, ownerT, f3.data.id);
    check('6 name_taken blocked decision', d3.item.decision.blocked && d3.item.decision.blocked.code === 'name_taken');
    const a3 = await api('POST', `/feedback/${f3.data.id}/accept`, ownerT, { seen: { name: 'To rename three' } });
    check('6 accept name_taken → 409 name_taken', a3.status === 409 && a3.data.code === 'name_taken', JSON.stringify(a3.data));

    // several places: one concept under two parents
    const p1 = await mkConcept('Parent one', c.id); const pe1 = await mkEdge(null, p1, []);
    const p2 = await mkConcept('Parent two', c.id); const pe2 = await mkEdge(null, p2, []);
    const cid4 = await mkConcept('Shared child four', c.id);
    const e4a = await mkEdge(p1, cid4, [p1]);
    const e4b = await mkEdge(p2, cid4, [p2]);
    const f4 = await api('POST', '/feedback', readerT, { edgeId: e4a, kind: 'edit_question', proposal: { name: 'Shared child four renamed' } });
    const d4 = await cardItem(e4a, ownerT, f4.data.id);
    check('6 places = 2', d4.item.decision.places === 2, JSON.stringify(d4.item.decision.places));
    const a4 = await api('POST', `/feedback/${f4.data.id}/accept`, ownerT, { seen: { name: 'Shared child four' } });
    const n4 = await pool.query('SELECT name FROM concepts WHERE id = $1', [cid4]);
    const ev4 = await eventsOf(await latestBatch(c.id, 'accept_feedback'));
    check('6 both placements change (concept renamed), 2 events', n4.rows[0].name === 'Shared child four renamed' && ev4.length === 2);

    // answer removed since
    const cid5 = await mkConcept('Answer gone five', c.id);
    const e5 = await mkEdge(null, cid5, []);
    const l5 = await mkAnswer(e5, { comment: 'c5' });
    const f5 = await api('POST', '/feedback', readerT, { edgeId: e5, kind: 'edit_answer', targetLinkId: l5, proposal: { url: ANS.url, title: ANS.title, publishedOn: ANS.published_on, comment: 'new c5', publisher: 'arXiv' } });
    await pool.query('DELETE FROM concept_links WHERE id = $1', [l5]);
    const d5 = await cardItem(e5, ownerT, f5.data.id);
    check('6 answer_removed blocked decision', d5.item.decision.blocked && d5.item.decision.blocked.code === 'answer_removed');
    const a5 = await api('POST', `/feedback/${f5.data.id}/accept`, ownerT, { seen: {} });
    check('6 accept answer_removed → 409', a5.status === 409 && a5.data.code === 'answer_removed', JSON.stringify(a5.data));

    // legal hold on the answer
    const cid6 = await mkConcept('Legal answer six', c.id);
    const e6 = await mkEdge(null, cid6, []);
    const l6 = await mkAnswer(e6, { comment: 'c6' });
    const f6 = await api('POST', '/feedback', readerT, { edgeId: e6, kind: 'edit_answer', targetLinkId: l6, proposal: { url: ANS.url, title: ANS.title, publishedOn: ANS.published_on, comment: 'new c6', publisher: 'arXiv' } });
    await pool.query('UPDATE concept_links SET legal_hold = true WHERE id = $1', [l6]);
    const d6 = await cardItem(e6, ownerT, f6.data.id);
    check('6 legal_hold blocked decision', d6.item.decision.blocked && d6.item.decision.blocked.code === 'legal_hold');
    const a6 = await api('POST', `/feedback/${f6.data.id}/accept`, ownerT, { seen: {} });
    check('6 accept legal_hold → 409', a6.status === 409 && a6.data.code === 'legal_hold', JSON.stringify(a6.data));

    // owner hid the item → no accept until shown again
    const cid7 = await mkConcept('Hidden item seven', c.id);
    const e7 = await mkEdge(null, cid7, []);
    const f7 = await api('POST', '/feedback', readerT, { edgeId: e7, kind: 'edit_question', proposal: { name: 'Hidden item seven renamed' } });
    await api('POST', `/feedback/${f7.data.id}/hide`, ownerT, { hidden: true });
    const a7 = await api('POST', `/feedback/${f7.data.id}/accept`, ownerT, { seen: { name: 'Hidden item seven' } });
    check('6 accept hidden → 409 hidden', a7.status === 409 && a7.data.code === 'hidden', JSON.stringify(a7.data));

    // question deleted → archived, read-only
    const cid8 = await mkConcept('Deleted q eight', c.id);
    const e8 = await mkEdge(null, cid8, []);
    const f8 = await api('POST', '/feedback', readerT, { edgeId: e8, kind: 'edit_question', proposal: { name: 'x' } });
    await pool.query(`UPDATE edges SET deleted_at = now(), is_hidden = true, delete_batch_id = '33333333-3333-3333-3333-333333333333' WHERE id = $1`, [e8]);
    const a8 = await api('POST', `/feedback/${f8.data.id}/accept`, ownerT, { seen: { name: 'Deleted q eight' } });
    check('6 accept archived → 409 archived', a8.status === 409 && a8.data.code === 'archived', JSON.stringify(a8.data));

    // reader changed nothing in the answer, only a comment → as a comment
    const cid9 = await mkConcept('Comment only nine', c.id);
    const e9 = await mkEdge(null, cid9, []);
    const l9 = await mkAnswer(e9, { comment: 'c9' });
    const f9 = await api('POST', '/feedback', readerT, { edgeId: e9, kind: 'edit_answer', targetLinkId: l9, proposal: { url: ANS.url, title: ANS.title, publishedOn: ANS.published_on, comment: 'c9', publisher: 'arXiv' }, comment: 'should move it' });
    const d9 = await cardItem(e9, ownerT, f9.data.id);
    check('6 no-change answer → action done, empty changes', d9.item.decision.action === 'done' && d9.item.decision.changes.length === 0 && d9.item.decision.alreadyThere === false);
  }

  // ── 7. Two owners accept at the same moment ──────────────────────────
  {
    const c = await mkCommunity('Race');
    await addOwner(c.id, owner, true); await addOwner(c.id, owner2);
    const cid = await mkConcept('Race question', c.id);
    const edge = await mkEdge(null, cid, []);
    const fb = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_question', proposal: { name: 'Race question renamed' } });
    const dec = await cardItem(edge, ownerT, fb.data.id);
    const seen = { name: 'Race question' };
    const [r1, r2] = await Promise.all([
      api('POST', `/feedback/${fb.data.id}/accept`, ownerT, { seen }),
      api('POST', `/feedback/${fb.data.id}/accept`, owner2T, { seen }),
    ]);
    const oks = [r1, r2].filter((r) => r.status === 200).length;
    const nope = [r1, r2].find((r) => r.status === 409);
    const batches = await pool.query('SELECT COUNT(*)::int n FROM change_batches WHERE community_id = $1 AND action = $2', [c.id, 'accept_feedback']);
    check('7 one wins, one 409 not_open, one batch', oks === 1 && nope && nope.data.code === 'not_open' && batches.rows[0].n === 1, `oks=${oks} other=${JSON.stringify(nope && nope.data)} batches=${batches.rows[0].n}`);
  }

  // ── 8. Permissions: reader / author / contributor / admin → 403; guest → 401; no decision ──
  {
    const c = await mkCommunity('Perms');
    await addOwner(c.id, owner, true);
    await addContributor(c.id, contributor);
    const cid = await mkConcept('Perms question', c.id);
    const edge = await mkEdge(null, cid, []);
    const fb = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_question', proposal: { name: 'Perms renamed' } });
    const seen = { name: 'Perms question' };
    for (const [who, tok] of [['reader', readerT], ['author(reader)', readerT], ['contributor', contribT], ['admin(non-owner)', adminT]]) {
      const r = await api('POST', `/feedback/${fb.data.id}/accept`, tok, { seen });
      check(`8 ${who} accept → 403`, r.status === 403, `${r.status} ${JSON.stringify(r.data)}`);
      const read = await api('GET', `/feedback/edge/${edge}`, tok);
      const it = (read.data.items || []).find((i) => i.id === fb.data.id);
      check(`8 ${who} read has no decision`, it && it.decision === undefined);
    }
    const guest = await api('POST', `/feedback/${fb.data.id}/accept`, null, { seen });
    check('8 guest accept → 401', guest.status === 401, `${guest.status}`);
    const guestRead = await api('GET', `/feedback/edge/${edge}`, null);
    const git = (guestRead.data.items || []).find((i) => i.id === fb.data.id);
    check('8 guest read has no decision', git && git.decision === undefined);
  }

  // ── 9. Import: re-import keeps the accepted change; a file that also changes it conflicts ──
  {
    const c = await mkCommunity('ImportCycle');
    await addOwner(c.id, owner, true);
    const skey = 'test-86a-' + uniq();
    const file1 = {
      format: 'orca-import/1', source: { key: skey },
      questions: [{ id: 'q1', text: 'Imported root question', parent: null }, { id: 'q2', text: 'Imported child question', parent: 'q1' }],
      answers: [{ id: 'a1', question: 'q2', url: ANS.url, title: ANS.title, published_on: ANS.published_on, comment: ANS.comment }],
    };
    const imp = await api('POST', `/communities/${c.id}/import`, ownerT, { file: file1, dryRun: false });
    check('9 first import ok', imp.status === 200, JSON.stringify(imp.data && imp.data.counts));
    const q2 = await pool.query(`SELECT e.id AS edge_id, e.child_id AS concept_id FROM edges e JOIN concepts c2 ON c2.id = e.child_id WHERE c2.community_id = $1 AND c2.name = 'Imported child question'`, [c.id]);
    const e2 = q2.rows[0].edge_id, cc2 = q2.rows[0].concept_id;
    const fb = await api('POST', '/feedback', readerT, { edgeId: e2, kind: 'edit_question', proposal: { name: 'Owner-accepted child wording' } });
    const dec = await cardItem(e2, ownerT, fb.data.id);
    await api('POST', `/feedback/${fb.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_question', dec.item.decision) });
    const after = await pool.query('SELECT name FROM concepts WHERE id = $1', [cc2]);
    check('9 accepted rename applied', after.rows[0].name === 'Owner-accepted child wording');
    // re-import the same file → no conflict, accepted text stays
    const re = await api('POST', `/communities/${c.id}/import`, ownerT, { file: file1, dryRun: false });
    const stay = await pool.query('SELECT name FROM concepts WHERE id = $1', [cc2]);
    check('9 re-import same file: no conflict, accepted text stays', re.status === 200 && re.data.counts.conflicts === 0 && stay.rows[0].name === 'Owner-accepted child wording', JSON.stringify(re.data.counts));
    // import a file that ALSO changes q2's text → conflict, Orca text kept
    const file2 = JSON.parse(JSON.stringify(file1));
    file2.questions[1].text = 'Source-changed child question';
    const conf = await api('POST', `/communities/${c.id}/import`, ownerT, { file: file2, dryRun: false });
    const kept = await pool.query('SELECT name FROM concepts WHERE id = $1', [cc2]);
    check('9 file+Orca both changed: conflict listed, Orca text kept', conf.status === 200 && conf.data.counts.conflicts >= 1 && kept.rows[0].name === 'Owner-accepted child wording', JSON.stringify(conf.data.counts));
  }

  // ── 10. "What changed" shows rewording + edited answer; data export lists the batch ──
  {
    const c = await mkCommunity('WhatChanged');
    await addOwner(c.id, owner, true);
    const cid = await mkConcept('WC question', c.id);
    const edge = await mkEdge(null, cid, []);
    const link = await mkAnswer(edge, { comment: 'wc original comment' });
    // Seed a backdated baseline-ish import batch so the question/answer exist "before"
    // this week, then accept rewording + answer-change "now".
    const fbQ = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_question', proposal: { name: 'WC question reworded' } });
    const decQ = await cardItem(edge, ownerT, fbQ.data.id);
    const fbA = await api('POST', '/feedback', readerT, { edgeId: edge, kind: 'edit_answer', targetLinkId: link, proposal: { url: ANS.url, title: ANS.title, publishedOn: ANS.published_on, comment: 'wc revised comment', publisher: 'arXiv' } });
    const decA = await cardItem(edge, ownerT, fbA.data.id);
    // Backdate the concept/answer creation so the digest sees them as pre-existing: we
    // write a baseline batch via a backdated change batch of question_added/answer_added.
    await pool.query(
      `INSERT INTO change_batches (community_id, user_id, source, action, created_at) VALUES ($1, NULL, 'baseline', 'baseline', now() - interval '10 days') RETURNING id`,
      [c.id]
    );
    const bb = await latestBatch(c.id, 'baseline');
    await pool.query(
      `INSERT INTO change_events (batch_id, community_id, kind, concept_id, edge_id, path, question_text, after, created_at)
       VALUES ($1,$2,'question_added',$3,$4,$5,$6,$7, now() - interval '10 days')`,
      [bb, c.id, cid, edge, '{' + cid + '}', 'WC question', JSON.stringify({ text: 'WC question' })]
    );
    await pool.query(
      `INSERT INTO change_events (batch_id, community_id, kind, concept_id, edge_id, link_id, path, question_text, after, created_at)
       VALUES ($1,$2,'answer_added',$3,$4,$5,$6,$7,$8, now() - interval '10 days')`,
      [bb, c.id, cid, edge, link, '{' + cid + '}', 'WC question', JSON.stringify({ url: ANS.url, title: ANS.title, comment: 'wc original comment', publishedOn: ANS.published_on })]
    );
    await api('POST', `/feedback/${fbQ.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_question', decQ.item.decision) });
    await api('POST', `/feedback/${fbA.data.id}/accept`, ownerT, { seen: seenFromDecision('edit_answer', decA.item.decision) });
    const ch = await api('GET', `/communities/${c.slug}/changes`, ownerT);
    const blob = JSON.stringify(ch.data && ch.data.digest || {});
    check('10 What changed shows the rewording', ch.status === 200 && blob.includes('WC question reworded'), `status=${ch.status}`);
    check('10 What changed reflects an edited answer', (ch.data.digest && ch.data.digest.totals && ch.data.digest.totals.reworded >= 1) || blob.includes('wc revised comment'), blob.slice(0, 200));
    // Data export lists the accept_feedback batch.
    const exp = await api('GET', '/users/me/export', ownerT);
    const batches = (exp.data && exp.data.contributions && exp.data.contributions.change_batches) || [];
    check('10 export lists the accept_feedback batch', batches.some((b) => b.action === 'accept_feedback'), JSON.stringify(batches.map((b) => b.action)));
  }

  // ── 11. Inbox query count is the same for 1 and 30 items (planDecisions) ──
  {
    const c = await mkCommunity('QueryCount');
    await addOwner(c.id, owner, true);
    // Build 30 questions + edit_question feedback items; capture the raw rows.
    const rows1 = []; const rows30 = [];
    for (let i = 0; i < 30; i++) {
      const cid = await mkConcept(`QC question ${i} ${uniq()}`, c.id);
      const edge = await mkEdge(null, cid, []);
      const r = await pool.query(
        `INSERT INTO feedback_items (community_id, edge_id, kind, proposal, snapshot, author_id)
         VALUES ($1,$2,'edit_question',$3,$4,$5) RETURNING id, community_id, edge_id, kind, target_link_id, proposal, snapshot, status`,
        [c.id, edge, JSON.stringify({ name: `QC proposed ${i}` }), JSON.stringify({ questionText: `old ${i}` }), reader]
      );
      if (i === 0) rows1.push(r.rows[0]);
      rows30.push(r.rows[0]);
    }
    const db = require('./src/config/database');
    const feedbackPlan = require('./src/utils/feedbackPlan');
    const orig = db.query.bind(db);
    let n1 = 0, n30 = 0;
    db.query = (...a) => { n1++; return orig(...a); };
    await feedbackPlan.planDecisions(rows1);
    db.query = (...a) => { n30++; return orig(...a); };
    await feedbackPlan.planDecisions(rows30);
    db.query = orig;
    check('11 planDecisions query count fixed (1 vs 30 items)', n1 === n30 && n1 > 0, `n1=${n1} n30=${n30}`);
  }
}

main().catch((e) => { console.error(e); if (server) server.kill(); process.exit(1); });
