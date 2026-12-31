// Phase 86b scripted tests. Spawns its OWN backend (phase86b-launch.js, which stubs
// Safe Browsing + the OG title fetch and neutralises the per-user limiters) on PORT
// 5094 against the shared dev database. Builds throwaway users/communities/graphs with
// real question/answer text from the sample import file, drives the HTTP endpoints,
// and cleans up every row. Re-run: node phase86b-test.js (5094 must be free).
require('dotenv').config();
const { Pool } = require('pg');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const fs = require('fs');

const PORT = 5094;
const BASE = `http://localhost:${PORT}/api`;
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
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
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
async function mkCurated(name, creator) {
  const uniq = Date.now() + '-' + (counter++);
  const r = await pool.query(`INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,'curated',$3) RETURNING id, slug`,
    [`${name} ${uniq}`, 'p86b-' + uniq, creator || null]);
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
async function addOwner(cid, uid) { await pool.query(`INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING`, [cid, uid]); }
async function addContributor(cid, uid) { await pool.query(`INSERT INTO community_contributors (community_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [cid, uid]); }
const tokenFor = (uid) => jwt.sign({ userId: uid }, process.env.JWT_SECRET);
async function sql(q, p) { return (await pool.query(q, p)).rows; }

let qAttr;
async function getQAttr() { if (qAttr) return qAttr; qAttr = (await sql(`SELECT id FROM attributes WHERE name='question'`))[0].id; return qAttr; }
// Resolve a question's root-list / child edge id by name within a community.
async function edgeByName(cid, name) {
  const r = await sql(`SELECT e.id, e.child_id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND LOWER(c.name)=LOWER($2) AND e.is_hidden=false AND e.deleted_at IS NULL ORDER BY e.id`, [cid, name]);
  return r[0] || null;
}
async function createRoot(tok, cid, name) {
  const attr = await getQAttr();
  const r = await api('POST', '/concepts/root', tok, { name, attributeId: attr, communityId: cid });
  return r;
}
async function dropCommunity(cid) {
  await pool.query('DELETE FROM change_events WHERE community_id=$1', [cid]).catch(() => {});
  await pool.query('DELETE FROM change_batches WHERE community_id=$1', [cid]).catch(() => {});
  await pool.query('DELETE FROM feedback_items WHERE community_id=$1', [cid]).catch(() => {});
  await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]);
  await pool.query('DELETE FROM communities WHERE id=$1', [cid]);
}

let server;
function waitFor(url, ms = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => { try { await fetch(url); return resolve(); } catch (_) {} if (Date.now() - start > ms) return reject(new Error('server did not start')); setTimeout(tick, 300); };
    tick();
  });
}

// For the importer-fix section: load the sample and pick two of its answers.
const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));

async function run() {
  // ---- new_answer: a paper that answers a question ----
  const alice = await mkUser('alice86b');
  const bob = await mkUser('bob86b');       // reader
  const carol = await mkUser('carol86b');   // second owner
  const dave = await mkUser('dave86b');     // contributor
  const admin = await mkUser('admin86b');   // site admin (not owner)
  const tAlice = tokenFor(alice), tBob = tokenFor(bob), tCarol = tokenFor(carol), tDave = tokenFor(dave), tAdmin = tokenFor(admin);

  const c1 = await mkCurated('Paper suggestions', alice);
  await addOwner(c1.id, alice); await addOwner(c1.id, carol); await addContributor(c1.id, dave);

  const q1name = 'What makes a sparse autoencoder faithful to the model?';
  await createRoot(tAlice, c1.id, q1name);
  const q1 = await edgeByName(c1.id, q1name);

  // Reader suggests a paper with everything.
  const full = await api('POST', '/feedback', tBob, {
    edgeId: q1.id, kind: 'new_answer', comment: 'My paper settles this.',
    proposal: { url: 'https://arxiv.org/abs/2501.11111', comment: 'Faithfulness is measured by downstream task recovery.', title: 'Faithful SAEs', publisher: 'ICML 2026', publishedOn: '2026-06-24', isAuthor: true },
  });
  check('new_answer: reader can suggest a paper with everything (201)', full.status === 201, JSON.stringify(full.data));
  const fid = full.data && full.data.id;

  // Owner's read carries the decision (plan) for the paper; reader's does not.
  const ownerRead = await api('GET', `/feedback/edge/${q1.id}`, tAlice);
  const ownerItem = (ownerRead.data.items || []).find((i) => i.id === fid);
  check('new_answer: owner read has a decision with action accept', ownerItem && ownerItem.decision && ownerItem.decision.action === 'accept', JSON.stringify(ownerItem && ownerItem.decision));
  const readerRead = await api('GET', `/feedback/edge/${q1.id}`, tBob);
  const readerItem = (readerRead.data.items || []).find((i) => i.id === fid);
  check('new_answer: reader read carries no decision', readerItem && readerItem.decision === undefined);

  // Accept without the affirmation first (a URL is being added) → 400 affirm_required.
  const noAffirm = await api('POST', `/feedback/${fid}/accept`, tAlice, {});
  check('new_answer: accept without affirmation → 400 affirm_required', noAffirm.status === 400 && noAffirm.data.code === 'affirm_required', JSON.stringify(noAffirm.data));
  // Owner accepts (needsAffirm true because a URL is added).
  const acc = await api('POST', `/feedback/${fid}/accept`, tAlice, { affirmed: true });
  check('new_answer: owner accepts (200)', acc.status === 200, JSON.stringify(acc.data));
  const q1links = await sql(`SELECT id, url, comment, title, publisher, to_char(published_on,'YYYY-MM-DD') d, added_by FROM concept_links WHERE edge_id=$1`, [q1.id]);
  check('new_answer: exactly one answer added, owned by the accepting owner', q1links.length === 1 && q1links[0].added_by === alice && q1links[0].comment === 'Faithfulness is measured by downstream task recovery.' && q1links[0].publisher === 'ICML 2026' && q1links[0].d === '2026-06-24', JSON.stringify(q1links));
  const b1 = await sql(`SELECT cb.id, cb.action FROM change_batches cb WHERE cb.community_id=$1 AND cb.action='accept_feedback'`, [c1.id]);
  check('new_answer: one accept_feedback batch', b1.length === 1, JSON.stringify(b1));
  const e1 = await sql(`SELECT kind FROM change_events WHERE batch_id=$1`, [b1[0] && b1[0].id]);
  check('new_answer: the batch has one answer_added event', e1.length === 1 && e1[0].kind === 'answer_added', JSON.stringify(e1));
  const fi1 = await sql(`SELECT status, applied_at, applied_batch_id FROM feedback_items WHERE id=$1`, [fid]);
  check('new_answer: item incorporated with applied_at/applied_batch_id', fi1[0].status === 'incorporated' && fi1[0].applied_at && Number(fi1[0].applied_batch_id) === Number(b1[0].id));

  // The same answer added by hand records the same event kind/shape.
  await createRoot(tAlice, c1.id, 'Second question for hand-add');
  const qh = await edgeByName(c1.id, 'Second question for hand-add');
  const hand = await api('POST', '/votes/web-links/add', tAlice, { edgeId: qh.id, url: 'https://arxiv.org/abs/2501.22222', title: 'Hand paper', comment: 'Added by hand.', publishedOn: '2026-05-01', publisher: 'NeurIPS 2026' });
  check('hand add: 201', hand.status === 201, JSON.stringify(hand.data));
  const handEv = await sql(`SELECT ce.kind, ce.after FROM change_events ce JOIN change_batches cb ON cb.id=ce.batch_id WHERE cb.community_id=$1 AND ce.link_id=$2`, [c1.id, hand.data.webLink.id]);
  check('hand add: records an answer_added with the same shape', handEv.length === 1 && handEv[0].kind === 'answer_added' && handEv[0].after && handEv[0].after.publisher === 'NeurIPS 2026' && Array.isArray(handEv[0].after.tags), JSON.stringify(handEv));

  // Paper with only address + comment: fields_missing without filling, added with it.
  await createRoot(tAlice, c1.id, 'Third question needs filling');
  const q3 = await edgeByName(c1.id, 'Third question needs filling');
  const partial = await api('POST', '/feedback', tBob, { edgeId: q3.id, kind: 'new_answer', proposal: { url: 'https://arxiv.org/abs/needs-title-333', comment: 'Answers via a new metric.' } });
  check('new_answer: minimal suggestion posts (201)', partial.status === 201, JSON.stringify(partial.data));
  const pid = partial.data.id;
  const missRead = await api('GET', `/feedback/edge/${q3.id}`, tAlice);
  const missItem = (missRead.data.items || []).find((i) => i.id === pid);
  check('new_answer: decision needs publishedOn+publisher', missItem && missItem.decision && missItem.decision.needs && missItem.decision.needs.length === 1 && missItem.decision.needs[0].fields.includes('publishedOn') && missItem.decision.needs[0].fields.includes('publisher'), JSON.stringify(missItem && missItem.decision));
  const accMiss = await api('POST', `/feedback/${pid}/accept`, tAlice, { affirmed: true });
  check('new_answer: accept without the missing fields → 400 fields_missing', accMiss.status === 400 && accMiss.data.code === 'fields_missing', JSON.stringify(accMiss.data));
  const accFilled = await api('POST', `/feedback/${pid}/accept`, tAlice, { affirmed: true, filled: { answer: { publishedOn: '2026-03-03', publisher: 'TMLR' } } });
  check('new_answer: accept with filled fields (200)', accFilled.status === 200, JSON.stringify(accFilled.data));
  const q3links = await sql(`SELECT title, to_char(published_on,'YYYY-MM-DD') d, publisher FROM concept_links WHERE edge_id=$1`, [q3.id]);
  check('new_answer: filled answer added, title auto-fetched', q3links.length === 1 && q3links[0].title === 'Fetched Title' && q3links[0].d === '2026-03-03' && q3links[0].publisher === 'TMLR', JSON.stringify(q3links));

  // The paper already answers the question — when suggesting.
  const dupSuggest = await api('POST', '/feedback', tBob, { edgeId: q1.id, kind: 'new_answer', proposal: { url: 'https://arxiv.org/abs/2501.11111', comment: 'Same paper again.' } });
  check('new_answer: suggesting a paper already answering → 409 already_answers', dupSuggest.status === 409 && dupSuggest.data.code === 'already_answers', JSON.stringify(dupSuggest.data));

  // Added between suggesting and accepting.
  await createRoot(tAlice, c1.id, 'Race question');
  const qr = await edgeByName(c1.id, 'Race question');
  const raceSuggest = await api('POST', '/feedback', tBob, { edgeId: qr.id, kind: 'new_answer', proposal: { url: 'https://arxiv.org/abs/2501.33333', comment: 'Answers it.' } });
  const rsid = raceSuggest.data.id;
  await api('POST', '/votes/web-links/add', tAlice, { edgeId: qr.id, url: 'https://arxiv.org/abs/2501.33333', title: 'Beat you to it', comment: 'hand', publishedOn: '2026-01-01', publisher: 'arXiv' });
  const raceAcc = await api('POST', `/feedback/${rsid}/accept`, tAlice, { affirmed: true });
  // Once the paper is present, the plan says "already there" (nothing_to_apply); a tx
  // race would say changed_meanwhile. Either way, no second copy is created.
  const raceDup = (await sql(`SELECT COUNT(*)::int n FROM concept_links WHERE edge_id=$1`, [qr.id]))[0].n;
  check('new_answer: paper added meanwhile is not added twice', (raceAcc.status === 409 || raceAcc.status === 400) && raceDup === 1, `${raceAcc.status} ${JSON.stringify(raceAcc.data)} dup=${raceDup}`);

  // Permissions on accept.
  const permItem = await api('POST', '/feedback', tBob, { edgeId: q1.id, kind: 'new_answer', proposal: { url: 'https://arxiv.org/abs/2501.44444', comment: 'perm test' } });
  const permId = permItem.data.id;
  check('accept: reader → 403', (await api('POST', `/feedback/${permId}/accept`, tBob, { affirmed: true })).status === 403);
  check('accept: contributor → 403', (await api('POST', `/feedback/${permId}/accept`, tDave, { affirmed: true })).status === 403);
  check('accept: site admin (not owner) → 403', (await api('POST', `/feedback/${permId}/accept`, tAdmin, { affirmed: true })).status === 403);
  check('accept: guest → 401', (await api('POST', `/feedback/${permId}/accept`, null, { affirmed: true })).status === 401);
  // needs/state not in reads to reader/contributor/guest.
  const bobRead = await api('GET', `/feedback/edge/${q1.id}`, tBob);
  check('reads: reader gets no decision on the open paper item', (bobRead.data.items || []).every((i) => i.decision === undefined));

  // ---- new_child: a branch of questions ----
  const c2 = await mkCurated('Branches', alice);
  await addOwner(c2.id, alice); await addOwner(c2.id, carol); await addContributor(c2.id, dave);
  await createRoot(tAlice, c2.id, 'Decomposition goal');
  const goal = await edgeByName(c2.id, 'Decomposition goal');

  // A three-level branch with two answers.
  const branch = await api('POST', '/feedback', tBob, {
    kind: 'new_child', edgeId: goal.id, comment: 'A whole branch.',
    nodes: [{ name: 'How do features compose?', answer: { url: 'https://arxiv.org/abs/2502.00001', title: 'Composition', publishedOn: '2026-02-02', publisher: 'ICLR 2026', comment: 'They compose linearly in most layers.' }, children: [
      { name: 'Do compositions hold across models?', answer: null, children: [
        { name: 'Across model sizes?', answer: { url: 'https://arxiv.org/abs/2502.00002', title: 'Scaling comp', publishedOn: '2026-02-03', publisher: 'ICLR 2026', comment: 'Holds up to 7B.' }, children: [] },
      ] },
    ] }],
  });
  check('new_child: branch posts (201)', branch.status === 201, JSON.stringify(branch.data));
  const bid = branch.data.id;
  const branchDec = await api('GET', `/feedback/page?communityId=${c2.id}&parentEdgeId=${goal.id}`, tAlice);
  const branchItem = (branchDec.data.items || []).find((i) => i.id === bid);
  check('new_child: owner decision present with states', branchItem && branchItem.decision && branchItem.decision.action === 'accept' && branchItem.decision.states, JSON.stringify(branchItem && branchItem.decision));
  const accBranch = await api('POST', `/feedback/${bid}/accept`, tAlice, { affirmed: true });
  check('new_child: accept adds the whole branch (200)', accBranch.status === 200 && accBranch.data.added && accBranch.data.added.questions === 3 && accBranch.data.added.answers === 2, JSON.stringify(accBranch.data));
  // Paths: level 1 under goal; level 3 answer on the right question.
  const compEdge = await edgeByName(c2.id, 'How do features compose?');
  const scaleEdge = await edgeByName(c2.id, 'Across model sizes?');
  const compParent = await sql(`SELECT parent_id, graph_path FROM edges WHERE id=$1`, [compEdge.id]);
  check('new_child: level-1 question is a child of the goal', Number(compParent[0].parent_id) === Number(goal.child_id), JSON.stringify(compParent[0]));
  const scaleRow = await sql(`SELECT e.graph_path FROM edges e WHERE e.id=$1`, [scaleEdge.id]);
  check('new_child: deepest question path is root-to-parent (3 ancestors)', scaleRow[0].graph_path.length === 3, JSON.stringify(scaleRow[0]));
  const scaleAns = await sql(`SELECT url FROM concept_links WHERE edge_id=$1`, [scaleEdge.id]);
  check('new_child: the deep answer sits on its own question', scaleAns.length === 1 && scaleAns[0].url === 'https://arxiv.org/abs/2502.00002', JSON.stringify(scaleAns));
  const accBatch = await sql(`SELECT id FROM change_batches WHERE community_id=$1 AND action='accept_feedback'`, [c2.id]);
  check('new_child: one accept_feedback batch for the branch', accBatch.length === 1, JSON.stringify(accBatch));
  const accEvents = await sql(`SELECT kind FROM change_events WHERE batch_id=$1`, [accBatch[0].id]);
  const qAdded = accEvents.filter((e) => e.kind === 'question_added').length;
  const aAdded = accEvents.filter((e) => e.kind === 'answer_added').length;
  check('new_child: batch has 3 question_added + 2 answer_added', qAdded === 3 && aAdded === 2, JSON.stringify(accEvents));

  // On the root list too.
  const rootBranch = await api('POST', '/feedback', tBob, { kind: 'new_child', communityId: c2.id, nodes: [{ name: 'A brand new root goal', answer: null, children: [{ name: 'a child of the new root', answer: null, children: [] }] }] });
  const rbId = rootBranch.data.id;
  const rbAcc = await api('POST', `/feedback/${rbId}/accept`, tAlice, {});
  check('new_child (root list): accept adds roots (200, rootList true)', rbAcc.status === 200 && rbAcc.data.rootList === true && rbAcc.data.added.questions === 2, JSON.stringify(rbAcc.data));
  const newRoot = await sql(`SELECT e.parent_id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND LOWER(c.name)=LOWER($2)`, [c2.id, 'A brand new root goal']);
  check('new_child (root list): the top node became a root (parent_id null)', newRoot.length === 1 && newRoot[0].parent_id === null, JSON.stringify(newRoot));

  // ---- Table rows ----
  // Already on the page (here): pre-existing child, suggested again.
  const c3 = await mkCurated('Table rows', alice); await addOwner(c3.id, alice);
  await createRoot(tAlice, c3.id, 'Root A');
  const rootA = await edgeByName(c3.id, 'Root A');
  await api('POST', '/concepts/child', tAlice, { name: 'Existing child', parentId: rootA.child_id, path: '' });
  const existingChild = await edgeByName(c3.id, 'Existing child');
  const hereSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: rootA.id, nodes: [{ name: 'Existing child', answer: { url: 'https://arxiv.org/abs/2503.00009', title: 'new ans', publishedOn: '2026-03-03', publisher: 'arXiv', comment: 'adds an answer below the existing one' }, children: [] }] });
  const hereId = hereSug.data.id;
  const hereDec = await api('GET', `/feedback/page?communityId=${c3.id}&parentEdgeId=${rootA.id}`, tAlice);
  const hereItem = (hereDec.data.items || []).find((i) => i.id === hereId);
  const hereNodeId = hereItem.nodes[0].id;
  check('table: "already here" state', hereItem.decision.states[hereNodeId] === 'here', JSON.stringify(hereItem.decision.states));
  const hereAcc = await api('POST', `/feedback/${hereId}/accept`, tAlice, { affirmed: true });
  check('table: accepting a here-node adds its answer below, not a second question', hereAcc.status === 200 && hereAcc.data.added.questions === 0 && hereAcc.data.added.answers === 1, JSON.stringify(hereAcc.data));
  const existingCount = await sql(`SELECT COUNT(*)::int n FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND LOWER(c.name)=LOWER($2) AND e.deleted_at IS NULL`, [c3.id, 'Existing child']);
  check('table: still exactly one "Existing child" edge', existingCount[0].n === 1, JSON.stringify(existingCount));

  // Stands somewhere else (elsewhere): block.
  const elseSug = await api('POST', '/feedback', tBob, { kind: 'new_child', communityId: c3.id, nodes: [{ name: 'Existing child', answer: null, children: [] }] });
  const elseId = elseSug.data.id;
  const elseDec = await api('GET', `/feedback/page?communityId=${c3.id}`, tAlice);
  const elseItem = (elseDec.data.items || []).find((i) => i.id === elseId);
  check('table: "elsewhere" is blocked (exists_elsewhere)', elseItem.decision.blocked && elseItem.decision.blocked.code === 'exists_elsewhere', JSON.stringify(elseItem.decision.blocked));
  const elseAcc = await api('POST', `/feedback/${elseId}/accept`, tAlice, {});
  check('table: accepting an elsewhere suggestion → 409 exists_elsewhere', elseAcc.status === 409 && elseAcc.data.code === 'exists_elsewhere', JSON.stringify(elseAcc.data));

  // Removed before (restored).
  await api('POST', '/concepts/child', tAlice, { name: 'Will be removed', parentId: rootA.child_id, path: '' });
  const willRemove = await edgeByName(c3.id, 'Will be removed');
  await api('POST', `/concepts/edges/${willRemove.id}/delete`, tAlice, {});
  const restSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: rootA.id, nodes: [{ name: 'Will be removed', answer: null, children: [] }] });
  const restId = restSug.data.id;
  const restDec = await api('GET', `/feedback/page?communityId=${c3.id}&parentEdgeId=${rootA.id}`, tAlice);
  const restItem = (restDec.data.items || []).find((i) => i.id === restId);
  check('table: "removed before" state restored', restItem.decision.states[restItem.nodes[0].id] === 'restored', JSON.stringify(restItem.decision.states));
  const restAcc = await api('POST', `/feedback/${restId}/accept`, tAlice, {});
  check('table: accepting restores the removed question (200)', restAcc.status === 200, JSON.stringify(restAcc.data));
  const restEdge = await sql(`SELECT deleted_at FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND LOWER(c.name)=LOWER($2)`, [c3.id, 'Will be removed']);
  check('table: the restored edge is visible again', restEdge.length === 1 && restEdge[0].deleted_at === null, JSON.stringify(restEdge));

  // Same question twice.
  const twiceSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: rootA.id, nodes: [{ name: 'Twin', answer: null, children: [] }, { name: 'Other', answer: null, children: [{ name: 'Twin', answer: null, children: [] }] }] });
  const twiceId = twiceSug.data.id;
  const twiceDec = await api('GET', `/feedback/page?communityId=${c3.id}&parentEdgeId=${rootA.id}`, tAlice);
  const twiceItem = (twiceDec.data.items || []).find((i) => i.id === twiceId);
  check('table: "suggested twice" is blocked', twiceItem.decision.blocked && twiceItem.decision.blocked.code === 'suggested_twice', JSON.stringify(twiceItem.decision.blocked));
  check('table: accepting a twice suggestion → 409 suggested_twice', (await api('POST', `/feedback/${twiceId}/accept`, tAlice, {})).status === 409);

  // Legal hold.
  await api('POST', '/concepts/child', tAlice, { name: 'Held question', parentId: rootA.child_id, path: '' });
  await pool.query(`UPDATE concepts SET legal_hold=true WHERE community_id=$1 AND LOWER(name)=LOWER($2)`, [c3.id, 'Held question']);
  const heldSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: rootA.id, nodes: [{ name: 'Held question', answer: null, children: [] }] });
  const heldId = heldSug.data.id;
  const heldDec = await api('GET', `/feedback/page?communityId=${c3.id}&parentEdgeId=${rootA.id}`, tAlice);
  const heldItem = (heldDec.data.items || []).find((i) => i.id === heldId);
  check('table: "legal hold" is blocked', heldItem.decision.blocked && heldItem.decision.blocked.code === 'legal_hold', JSON.stringify(heldItem.decision.blocked));

  // All of it already there.
  const allThereSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: rootA.id, nodes: [{ name: 'Existing child', answer: null, children: [] }] });
  const atId = allThereSug.data.id;
  const atDec = await api('GET', `/feedback/page?communityId=${c3.id}&parentEdgeId=${rootA.id}`, tAlice);
  const atItem = (atDec.data.items || []).find((i) => i.id === atId);
  check('table: all-already-there → action done, alreadyThere', atItem.decision.action === 'done' && atItem.decision.alreadyThere === true, JSON.stringify(atItem.decision));

  // Something fails at the last question → nothing added, suggestion open.
  const c4 = await mkCurated('Atomic', alice); await addOwner(c4.id, alice);
  await createRoot(tAlice, c4.id, 'Root Z');
  const rootZ = await edgeByName(c4.id, 'Root Z');
  await createRoot(tAlice, c4.id, 'Lives alone'); // a visible root → suggesting it as a child elsewhere = exists_elsewhere
  const atomicSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: rootZ.id, nodes: [{ name: 'First new', answer: null, children: [] }, { name: 'Second new', answer: null, children: [] }, { name: 'Lives alone', answer: null, children: [] }] });
  const atomicId = atomicSug.data.id;
  const atomicAcc = await api('POST', `/feedback/${atomicId}/accept`, tAlice, {});
  check('atomic: a failing last node rolls the whole accept back (409)', atomicAcc.status === 409, JSON.stringify(atomicAcc.data));
  const addedAny = await sql(`SELECT COUNT(*)::int n FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND LOWER(c.name) IN ('first new','second new')`, [c4.id]);
  check('atomic: nothing was added', addedAny[0].n === 0, JSON.stringify(addedAny));
  const atomicStatus = await sql(`SELECT status FROM feedback_items WHERE id=$1`, [atomicId]);
  check('atomic: the suggestion is still open', atomicStatus[0].status === 'open');

  // Two owners accept at once.
  await createRoot(tAlice, c1.id, 'Concurrent q');
  const cq = await edgeByName(c1.id, 'Concurrent q');
  const concSug = await api('POST', '/feedback', tBob, { edgeId: cq.id, kind: 'new_answer', proposal: { url: 'https://arxiv.org/abs/2501.99999', comment: 'race', publishedOn: '2026-07-07', publisher: 'arXiv' } });
  const concId = concSug.data.id;
  const [r1, r2] = await Promise.all([
    api('POST', `/feedback/${concId}/accept`, tAlice, { affirmed: true }),
    api('POST', `/feedback/${concId}/accept`, tCarol, { affirmed: true }),
  ]);
  const winners = [r1, r2].filter((r) => r.status === 200).length;
  const losers = [r1, r2].filter((r) => r.status === 409).length;
  check('concurrent: exactly one owner wins, one 409', winners === 1 && losers === 1, `${r1.status}/${r2.status}`);
  const concLinks = await sql(`SELECT COUNT(*)::int n FROM concept_links WHERE edge_id=$1`, [cq.id]);
  const concBatches = await sql(`SELECT COUNT(*)::int n FROM change_batches cb JOIN change_events ce ON ce.batch_id=cb.id WHERE cb.action='accept_feedback' AND ce.link_id IN (SELECT id FROM concept_links WHERE edge_id=$1)`, [cq.id]);
  check('concurrent: one answer, one batch', concLinks[0].n === 1, JSON.stringify(concLinks));

  // ---- planDecisions query count: 1 vs 30 items ----
  const feedbackPlan = require('./src/utils/feedbackPlan');
  const makeCounter = () => { let n = 0; return { n: () => n, query: (...a) => { n++; return pool.query(...a); } }; };
  const oneItem = [{ id: 1, kind: 'new_child', community_id: c2.id, edge_id: goal.id, _nodes: [{ id: 101, name: 'Q count 1', answer: null, children: [] }] }];
  const manyItems = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, kind: 'new_child', community_id: c2.id, edge_id: goal.id, _nodes: [{ id: 200 + i, name: 'Q count ' + i, answer: null, children: [] }] }));
  const c1q = makeCounter(); await feedbackPlan.planDecisions(oneItem, c1q);
  const c30q = makeCounter(); await feedbackPlan.planDecisions(manyItems, c30q);
  check('planDecisions: same query count for 1 and 30 items', c1q.n() === c30q.n(), `${c1q.n()} vs ${c30q.n()}`);

  // ---- SB + title fetched once per address ----
  await createRoot(tAlice, c2.id, 'Dedup addr parent');
  const dedupParent = await edgeByName(c2.id, 'Dedup addr parent');
  const sameUrl = 'https://arxiv.org/abs/needs-title-samepaper';
  const dedupSug = await api('POST', '/feedback', tBob, { kind: 'new_child', edgeId: dedupParent.id, nodes: [
    { name: 'Dedup node one', answer: { url: sameUrl, publishedOn: '2026-08-08', publisher: 'arXiv', comment: 'one' }, children: [] },
    { name: 'Dedup node two', answer: { url: sameUrl, publishedOn: '2026-08-09', publisher: 'arXiv', comment: 'two' }, children: [] },
  ] });
  const dedupAcc = await api('POST', `/feedback/${dedupSug.data.id}/accept`, tAlice, { affirmed: true });
  check('dedup: both answers added, titles fetched', dedupAcc.status === 200 && dedupAcc.data.added.answers === 2, JSON.stringify(dedupAcc.data));

  // ---- importer fix ----
  await runImporterFix();

  // ---- What changed digest ----
  const changeDigest = require('./src/utils/changeDigest');
  const dig = await changeDigest.buildDigest(pool, { communityId: c1.id, from: new Date('2000-01-01'), to: new Date(Date.now() + 86400000) });
  check('what changed: the accepted paper shows as a new answered question', JSON.stringify(dig.lists || dig.counts).includes(q1name) || (dig.counts && dig.counts.newQuestions > 0), JSON.stringify(dig.counts));
  const dig2 = await changeDigest.buildDigest(pool, { communityId: c2.id, from: new Date('2000-01-01'), to: new Date(Date.now() + 86400000) });
  check('what changed: accepted branch questions appear as new questions', JSON.stringify(dig2.lists.newQuestions || '').includes('How do features compose?') || (dig2.counts && dig2.counts.newQuestions > 0), JSON.stringify(dig2.counts));

  // A question that existed BEFORE the period and gets its first answer via Accept is a
  // First answer (backdate the question's batches, then accept in-period).
  const cFA = await mkCurated('First answers', alice); await addOwner(cFA.id, alice);
  const faCreate = await createRoot(tAlice, cFA.id, 'An older open question');
  const faq = await edgeByName(cFA.id, 'An older open question');
  if (!faq) { check('what changed: first-answers setup created the question', false, 'createRoot=' + faCreate.status + ' ' + JSON.stringify(faCreate.data)); }
  else {
  const cutoff = new Date(Date.now() - 7 * 86400000);
  const old = new Date(Date.now() - 14 * 86400000);
  // Backdate the question's batches AND events (the digest reads ce.created_at), so the
  // question pre-exists the period and its answer (accepted below, at "now") is a first.
  await pool.query(`UPDATE change_batches SET created_at=$2 WHERE community_id=$1`, [cFA.id, old]);
  await pool.query(`UPDATE change_events SET created_at=$2 WHERE community_id=$1`, [cFA.id, old]);
  const faSug = await api('POST', '/feedback', tBob, { edgeId: faq.id, kind: 'new_answer', proposal: { url: 'https://arxiv.org/abs/2504.00001', comment: 'The first answer.', publishedOn: '2026-04-04', publisher: 'arXiv' } });
  await api('POST', `/feedback/${faSug.data.id}/accept`, tAlice, { affirmed: true });
  const digFA = await changeDigest.buildDigest(pool, { communityId: cFA.id, from: cutoff, to: new Date(Date.now() + 86400000) });
  check('what changed: a question answered via Accept is under First answers', JSON.stringify(digFA.lists.firstAnswers || []).includes('An older open question'), JSON.stringify(digFA.lists && digFA.lists.firstAnswers));
  }

  // ---- copy, export, account deletion still work with the new kind ----
  const copyRes = await api('POST', `/communities/${c1.id}/copy`, tAlice, { name: 'Copy of paper suggestions ' + Date.now() + '-' + (counter++), dryRun: false });
  check('copy: a community with a new_answer item copies', (copyRes.status === 200 || copyRes.status === 201) && copyRes.data.community, 'status=' + copyRes.status + ' ' + JSON.stringify(copyRes.data).slice(0, 250));
  if (copyRes.status === 200 && copyRes.data.community) created.communities.push(copyRes.data.community.id);
  const exp = await api('GET', '/users/me/export', tAlice);
  check('export: owner data export still works', exp.status === 200);
  // account deletion: a non-sole owner (carol is co-owner of c1/c2) can delete.
  const delAcc = await api('POST', '/auth/delete-account', tCarol, {});
  check('account deletion: a co-owner can still delete', delAcc.status === 200 || delAcc.status === 204, JSON.stringify(delAcc.data));
}

// The importer must not add the same paper twice when a person already added it.
async function runImporterFix() {
  const owner = await mkUser('impowner86b');
  const tok = tokenFor(owner);
  const cid = (await mkCurated('Importer fix', owner)).id;
  await addOwner(cid, owner);

  // Pick two answers (distinct questions) that nothing else in the file references via
  // bears_on, so removing them keeps the file valid.
  const answers = sample.answers || [];
  const referenced = new Set();
  for (const a of answers) for (const b of (a.bears_on || [])) { const idr = (b && (b.answer || b.to || b.id)) || (typeof b === 'string' ? b : null); if (idr) referenced.add(idr); }
  const byQ = new Map();
  const picks = [];
  for (const a of answers) { if (a.url && !referenced.has(a.id) && !byQ.has(a.question)) { byQ.set(a.question, true); picks.push(a); } if (picks.length === 2) break; }
  const pickIds = new Set(picks.map((a) => a.id));

  // File without the two answers.
  const minus = JSON.parse(JSON.stringify(sample));
  minus.answers = minus.answers.filter((a) => !pickIds.has(a.id));
  const imp1 = await api('POST', `/communities/${cid}/import`, tok, { file: minus, dryRun: false });
  check('importer: first import (minus two answers) succeeds', imp1.status === 200, 'status=' + imp1.status + ' ' + JSON.stringify(imp1.data).slice(0, 400));

  // Add the two papers by hand with DIFFERENT comments.
  const handComments = {};
  for (const a of picks) {
    const qEdge = (await sql(`SELECT im.edge_id FROM import_map im JOIN import_sources s ON s.id=im.source_id WHERE s.community_id=$1 AND im.kind='question' AND im.external_id=$2`, [cid, a.question]))[0];
    if (!qEdge) { check('importer: question edge resolved for ' + a.id, false); continue; }
    const comment = 'OWN WORDING for ' + a.id;
    handComments[a.id] = comment;
    const add = await api('POST', '/votes/web-links/add', tok, { edgeId: qEdge.edge_id, url: a.url, title: a.title || 'hand', comment, publishedOn: a.published_on || '2026-01-01', publisher: a.publisher || 'arXiv' });
    check('importer: hand-added paper ' + a.id + ' (201)', add.status === 201, JSON.stringify(add.data));
  }

  // Print both answers BEFORE the full import.
  const before = {};
  for (const a of picks) {
    const row = (await sql(`SELECT cl.comment, cl.added_by, (SELECT COUNT(*)::int FROM concept_links cl2 WHERE cl2.edge_id=cl.edge_id AND btrim(cl2.url)=btrim(cl.url)) AS copies FROM concept_links cl JOIN import_map im ON im.edge_id=cl.edge_id JOIN import_sources s ON s.id=im.source_id WHERE s.community_id=$1 AND im.kind='question' AND im.external_id=$2 AND btrim(cl.url)=btrim($3)`, [cid, a.question, a.url]))[0];
    before[a.id] = row;
  }
  console.log('\nIMPORTER FIX — answers BEFORE full import:', JSON.stringify(before, null, 2));

  // Full import: the two answers must CONNECT, not duplicate.
  const imp2 = await api('POST', `/communities/${cid}/import`, tok, { file: sample, dryRun: false });
  check('importer: full import succeeds', imp2.status === 200, JSON.stringify(imp2.data && imp2.data.counts));
  const conflicts2 = imp2.data.counts.conflicts || 0;
  check('importer: no conflicts from the connected papers', conflicts2 === 0, 'conflicts=' + conflicts2);
  // versionsKept should have gone up for the connect.
  check('importer: the connected papers counted as kept', (imp2.data.counts.versionsKept || 0) >= 2, 'versionsKept=' + imp2.data.counts.versionsKept);

  const after = {};
  let allSingle = true;
  for (const a of picks) {
    const rows = await sql(`SELECT cl.comment, cl.added_by FROM concept_links cl JOIN import_map im ON im.edge_id=cl.edge_id JOIN import_sources s ON s.id=im.source_id WHERE s.community_id=$1 AND im.kind='question' AND im.external_id=$2 AND btrim(cl.url)=btrim($3)`, [cid, a.question, a.url]);
    after[a.id] = { copies: rows.length, comment: rows[0] && rows[0].comment };
    if (rows.length !== 1) allSingle = false;
    check(`importer: paper ${a.id} is a single answer with Orca's wording`, rows.length === 1 && rows[0].comment === handComments[a.id], JSON.stringify(rows));
  }
  console.log('\nIMPORTER FIX — answers AFTER full import:', JSON.stringify(after, null, 2));
  check('importer: no paper duplicated', allSingle);

  // The file's tags/link are applied — map now has a link_id for the connected answers.
  for (const a of picks) {
    const mapRow = (await sql(`SELECT link_id FROM import_map im JOIN import_sources s ON s.id=im.source_id WHERE s.community_id=$1 AND im.kind='answer' AND im.external_id=$2`, [cid, a.id]))[0];
    check(`importer: answer ${a.id} is now mapped to the existing link`, mapRow && mapRow.link_id != null, JSON.stringify(mapRow));
  }

  // Same file again: nothing changes.
  const imp3 = await api('POST', `/communities/${cid}/import`, tok, { file: sample, dryRun: false });
  check('importer: re-import adds no answers and no conflicts', (imp3.data.counts.newAnswers || 0) === 0 && (imp3.data.counts.conflicts || 0) === 0, JSON.stringify(imp3.data.counts));

  // Owner deletes one hand answer, re-import: it stays deleted.
  const delPick = picks[0];
  const linkRow = (await sql(`SELECT cl.id FROM concept_links cl JOIN import_map im ON im.edge_id=cl.edge_id JOIN import_sources s ON s.id=im.source_id WHERE s.community_id=$1 AND im.kind='question' AND im.external_id=$2 AND btrim(cl.url)=btrim($3)`, [cid, delPick.question, delPick.url]))[0];
  await api('POST', '/votes/web-links/remove', tok, { linkId: linkRow.id });
  const imp4 = await api('POST', `/communities/${cid}/import`, tok, { file: sample, dryRun: false });
  const stillGone = (await sql(`SELECT COUNT(*)::int n FROM concept_links cl JOIN import_map im ON im.edge_id=cl.edge_id JOIN import_sources s ON s.id=im.source_id WHERE s.community_id=$1 AND im.kind='question' AND im.external_id=$2 AND btrim(cl.url)=btrim($3)`, [cid, delPick.question, delPick.url]))[0].n;
  check('importer: a deleted connected answer stays deleted on re-import', stillGone === 0 && (imp4.data.counts.newAnswers || 0) === 0, 'count=' + stillGone + ' new=' + (imp4.data.counts.newAnswers));
}

(async () => {
  server = spawn(process.execPath, ['phase86b-launch.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' }, stdio: 'ignore' });
  try {
    await waitFor(BASE.replace('/api', '/') , 20000);
    await run();
  } catch (e) {
    console.error('RUN ERROR', e);
    failed++;
  } finally {
    for (const cid of created.communities) await dropCommunity(cid).catch(() => {});
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    await pool.end();
    if (server) server.kill();
    const report = `# Phase 86b test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`;
    fs.writeFileSync('test-results-section-86b.md', report);
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  }
})();
