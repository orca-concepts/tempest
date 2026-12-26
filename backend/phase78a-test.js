// Phase 78a scripted API tests — change history for curated communities.
// Runs against a backend on PORT 5078 and the shared dev database. Builds throwaway
// curated + open communities, exercises every row of the "Where changes happen"
// table, checks events in SQL, tests legal marking / restore / account-deletion and
// the same-transaction rollback guarantee directly via the helper, replays a built
// community from its events alone, and runs a small import (first / re-import /
// unchanged). Cleans everything up. Writes test-results-section-78a.md.
//
// Re-run: PORT=5078 node src/server.js   then   node phase78a-test.js
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const changeHistory = require('./src/utils/changeHistory');

const BASE = 'http://localhost:5078/api';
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
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const created = { communities: [], users: [] };
let ctr = 0;
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${uniq}`, 'p78-' + uniq, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
async function mkUser(username) {
  const u = username + Date.now() + (ctr++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id, username`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0];
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING', [cid, uid]); }
async function addContributor(cid, uid) { await pool.query('INSERT INTO community_contributors (community_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [cid, uid]); }
async function rootEdgeOf(conceptId) {
  const r = await pool.query('SELECT id FROM edges WHERE parent_id IS NULL AND child_id=$1 AND graph_path=$2', [conceptId, '{}']);
  return r.rows[0]?.id;
}
const batchesFor = async (cid) => (await pool.query('SELECT * FROM change_batches WHERE community_id=$1 ORDER BY id', [cid])).rows;
const eventsFor = async (cid) => (await pool.query('SELECT * FROM change_events WHERE community_id=$1 ORDER BY id', [cid])).rows;
const eventsOfBatch = async (bid) => (await pool.query('SELECT * FROM change_events WHERE batch_id=$1 ORDER BY id', [bid])).rows;
const lastBatch = async (cid) => (await pool.query('SELECT * FROM change_batches WHERE community_id=$1 ORDER BY id DESC LIMIT 1', [cid])).rows[0];
const countBatches = async (cid) => (await pool.query('SELECT COUNT(*)::int c FROM change_batches WHERE community_id=$1', [cid])).rows[0].c;
const J = (o) => JSON.stringify(o);

// Replay every change_event of a community (any source, id order) into a state keyed
// by edge id, tracking text, tags, raisedBy and answers (each with its tags). Returns
// a path→{ text, tags, raisedBy, answers } map (answers sorted) for comparison.
async function replaySnapshot(cid) {
  const st = new Map(); // edgeId -> { path, text, tags, raisedBy, answers: Map(linkId->{...}) }
  const events = (await pool.query('SELECT * FROM change_events WHERE community_id=$1 ORDER BY id', [cid])).rows;
  for (const e of events) {
    const a = e.after || {};
    if (e.kind === 'question_added') {
      st.set(e.edge_id, { path: e.path.slice(), text: a.text, tags: a.tags || [], raisedBy: a.raisedBy || [], answers: new Map() });
    } else if (e.kind === 'question_restored') {
      const answers = new Map();
      for (const an of (a.answers || [])) answers.set(an.linkId, { url: an.url, title: an.title, comment: an.comment, publishedOn: an.publishedOn, publisher: an.publisher, tags: an.tags || [] });
      st.set(e.edge_id, { path: e.path.slice(), text: a.text, tags: a.tags || [], raisedBy: a.raisedBy || [], answers });
    } else if (e.kind === 'question_reworded') {
      if (st.has(e.edge_id)) st.get(e.edge_id).text = a.text;
    } else if (e.kind === 'question_moved') {
      const before = e.before.path, after = e.after.path;
      if (st.has(e.edge_id)) st.get(e.edge_id).path = after.slice();
      for (const de of (e.before.affectedEdgeIds || [])) {
        if (st.has(de)) { const p = st.get(de).path; st.get(de).path = [...after, ...p.slice(before.length)]; }
      }
    } else if (e.kind === 'question_removed') {
      st.delete(e.edge_id);
      for (const de of (e.before.affectedEdgeIds || [])) st.delete(de);
    } else if (e.kind === 'answer_added') {
      if (st.has(e.edge_id)) st.get(e.edge_id).answers.set(e.link_id, { url: a.url, title: a.title, comment: a.comment, publishedOn: a.publishedOn, publisher: a.publisher, tags: a.tags || [] });
    } else if (e.kind === 'answer_edited') {
      const n = st.get(e.edge_id); if (n && n.answers.has(e.link_id)) { const an = n.answers.get(e.link_id); for (const k of Object.keys(a)) an[k] = a[k]; }
    } else if (e.kind === 'answer_removed') {
      const n = st.get(e.edge_id); if (n) n.answers.delete(e.link_id);
    } else if (e.kind === 'question_tags_changed') {
      if (st.has(e.edge_id)) st.get(e.edge_id).tags = a.tags || [];
    } else if (e.kind === 'answer_tags_changed') {
      const n = st.get(e.edge_id); if (n && n.answers.has(e.link_id)) n.answers.get(e.link_id).tags = a.tags || [];
    } else if (e.kind === 'raised_by_changed') {
      if (st.has(e.edge_id)) st.get(e.edge_id).raisedBy = a.raisedBy || [];
    }
    // tag_definitions_changed: not needed for the question/answer snapshot.
  }
  const out = new Map();
  for (const n of st.values()) {
    const answers = [...n.answers.values()].map((x) => ({ url: x.url, title: x.title, publishedOn: x.publishedOn, tags: x.tags }))
      .sort((p, q) => J(p).localeCompare(J(q)));
    out.set(J(n.path), { text: n.text, tags: n.tags, raisedBy: n.raisedBy, answers });
  }
  return out;
}

// The live state of a curated community in the same shape, for comparison.
async function liveSnapshot(cid) {
  const tagForEdge = async (eid) => (await pool.query(
    `SELECT g.name grp, v.label val FROM edge_tags et JOIN tag_values v ON v.id=et.value_id JOIN tag_groups g ON g.id=v.group_id
      WHERE et.edge_id=$1 ORDER BY g.position,g.id,v.position,v.id`, [eid])).rows.map(r => ({ group: r.grp, value: r.val }));
  const tagForLink = async (lid) => (await pool.query(
    `SELECT g.name grp, v.label val FROM link_tags lt JOIN tag_values v ON v.id=lt.value_id JOIN tag_groups g ON g.id=v.group_id
      WHERE lt.link_id=$1 ORDER BY g.position,g.id,v.position,v.id`, [lid])).rows.map(r => ({ group: r.grp, value: r.val }));
  const rows = (await pool.query(
    `SELECT e.id, (e.graph_path || e.child_id) AS fullpath, c.name FROM edges e JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 AND e.is_hidden=false AND e.deleted_at IS NULL AND e.legal_hold=false`, [cid])).rows;
  const out = new Map();
  for (const row of rows) {
    const raisedBy = (await pool.query('SELECT url,title FROM edge_raised_by WHERE edge_id=$1 ORDER BY id', [row.id])).rows.map(x => ({ url: x.url, title: x.title }));
    const ans = (await pool.query(
      `SELECT id, url, title, to_char(published_on,'YYYY-MM-DD') AS d FROM concept_links WHERE edge_id=$1 AND legal_hold=false`, [row.id])).rows;
    const answers = [];
    for (const al of ans) answers.push({ url: al.url, title: al.title, publishedOn: al.d, tags: await tagForLink(al.id) });
    answers.sort((p, q) => J(p).localeCompare(J(q)));
    out.set(J(row.fullpath), { text: row.name, tags: await tagForEdge(row.id), raisedBy, answers });
  }
  return out;
}
const snapKey = (m) => J([...m.entries()].sort());

(async () => {
  try {
    const attr = await questionAttr();
    const owner = await mkUser('p78owner');
    const contrib = await mkUser('p78contrib');
    const reader = await mkUser('p78reader');
    const tOwner = tokenFor(owner.id), tContrib = tokenFor(contrib.id), tReader = tokenFor(reader.id);

    // ========================================================================
    // 1. Per-row "Where changes happen" coverage in an ops community.
    // ========================================================================
    const cur = await mkCommunity('P78 Curated', 'curated');
    await addOwner(cur.id, owner.id);
    await addContributor(cur.id, contrib.id);

    // create root → question_added
    let r = await api('POST', '/concepts/root', tOwner, { name: 'Ops Root', attributeId: attr, communityId: cur.id });
    const rootC = r.data.concept.id; const rootE = await rootEdgeOf(rootC);
    let ev = await eventsFor(cur.id);
    check('create root → question_added', ev.length === 1 && ev[0].kind === 'question_added' && ev[0].concept_id === rootC && JSON.stringify(ev[0].path) === JSON.stringify([rootC]), JSON.stringify(ev.map(e => e.kind)));
    check('question_added batch is source=user', (await lastBatch(cur.id)).source === 'user');

    // create child → question_added
    r = await api('POST', '/concepts/child', tOwner, { name: 'Ops A', parentId: rootC, path: '' });
    const aConcept = r.data.concept.id; const aEdge = r.data.edge.id;
    r = await api('POST', '/concepts/child', tOwner, { name: 'Ops B', parentId: rootC, path: '' });
    const bConcept = r.data.concept.id; const bEdge = r.data.edge.id;
    ev = await eventsFor(cur.id);
    check('create child → question_added (path root→child)', ev.some(e => e.kind === 'question_added' && e.concept_id === aConcept && JSON.stringify(e.path) === JSON.stringify([rootC, aConcept])));

    // add answer → answer_added
    r = await api('POST', '/votes/web-links/add', tOwner, { edgeId: aEdge, url: 'https://ex/ops-a1', title: 'OpsA1', publishedOn: '2024-03-03', publisher: 'J' });
    const aAnswerId = r.data.webLink.id;
    let last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('add answer → answer_added', last.length === 1 && last[0].kind === 'answer_added' && last[0].link_id === aAnswerId && last[0].after.url === 'https://ex/ops-a1' && Array.isArray(last[0].after.tags), JSON.stringify(last[0] && last[0].after));

    // edit answer (title) → answer_edited, changed fields only
    r = await api('POST', `/votes/web-links/${aAnswerId}/edit`, tOwner, { title: 'OpsA1-edited' });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('edit answer → answer_edited (changed fields only)', last.length === 1 && last[0].kind === 'answer_edited' && last[0].before.title === 'OpsA1' && last[0].after.title === 'OpsA1-edited' && last[0].after.url === undefined, JSON.stringify(last[0] && { b: last[0].before, a: last[0].after }));

    // no-op edit → no new batch
    let bc = await countBatches(cur.id);
    r = await api('POST', `/votes/web-links/${aAnswerId}/edit`, tOwner, { title: 'OpsA1-edited' });
    check('no-op answer edit writes no batch', r.status === 200 && (await countBatches(cur.id)) === bc, `status ${r.status}`);

    // tags: create group → tag_definitions_changed
    r = await api('POST', '/tags/groups', tOwner, { communityId: cur.id, name: 'Kind', appliesTo: 'both', multi: false, showOnCards: true, values: ['Goal', 'Open'] });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('create tag group → tag_definitions_changed (before null)', last.length === 1 && last[0].kind === 'tag_definitions_changed' && last[0].before === null && last[0].after.group === 'Kind' && last[0].concept_id === null && last[0].path === null, JSON.stringify(last[0] && last[0].after));
    const grp = (await pool.query('SELECT id FROM tag_groups WHERE community_id=$1 AND name=$2', [cur.id, 'Kind'])).rows[0].id;
    const vals = (await pool.query('SELECT id,label FROM tag_values WHERE group_id=$1 ORDER BY position', [grp])).rows;

    // set edge tags → question_tags_changed
    r = await api('POST', `/tags/edges/${aEdge}/set`, tOwner, { groupId: grp, valueIds: [vals[0].id] });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('set edge tags → question_tags_changed', last.length === 1 && last[0].kind === 'question_tags_changed' && last[0].after.tags.length === 1 && last[0].after.tags[0].value === 'Goal', JSON.stringify(last[0] && last[0].after));
    // no-op set same tags
    bc = await countBatches(cur.id);
    await api('POST', `/tags/edges/${aEdge}/set`, tOwner, { groupId: grp, valueIds: [vals[0].id] });
    check('no-op set edge tags writes no batch', (await countBatches(cur.id)) === bc);

    // set link tags → answer_tags_changed
    r = await api('POST', `/tags/links/${aAnswerId}/set`, tOwner, { groupId: grp, valueIds: [vals[1].id] });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('set link tags → answer_tags_changed', last.length === 1 && last[0].kind === 'answer_tags_changed' && last[0].link_id === aAnswerId, JSON.stringify(last[0] && last[0].kind));

    // edit group (rename value) → tag_definitions_changed
    r = await api('POST', `/tags/groups/${grp}/edit`, tOwner, { values: { renameValues: [{ id: vals[0].id, label: 'Goal!' }] } });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('edit tag group → tag_definitions_changed', last.length === 1 && last[0].kind === 'tag_definitions_changed' && last[0].before.values.includes('Goal') && last[0].after.values.includes('Goal!'));
    // delete value → tag_definitions_changed
    r = await api('POST', `/tags/values/${vals[1].id}/delete`, tOwner, { dryRun: false });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('delete tag value → tag_definitions_changed', last.length === 1 && last[0].kind === 'tag_definitions_changed' && !last[0].after.values.includes('Open'));

    // raised-by → raised_by_changed
    r = await api('POST', `/raised-by/edges/${aEdge}/set`, tOwner, { items: [{ url: 'https://ex/raised1', title: 'R1' }] });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('set raised-by → raised_by_changed', last.length === 1 && last[0].kind === 'raised_by_changed' && last[0].after.raisedBy[0].url === 'https://ex/raised1', JSON.stringify(last[0] && last[0].after));
    bc = await countBatches(cur.id);
    await api('POST', `/raised-by/edges/${aEdge}/set`, tOwner, { items: [{ url: 'https://ex/raised1', title: 'R1' }] });
    check('no-op raised-by writes no batch', (await countBatches(cur.id)) === bc);

    // delete group → tag_definitions_changed (after null)
    r = await api('POST', `/tags/groups/${grp}/delete`, tOwner, { dryRun: false });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('delete tag group → tag_definitions_changed (after null)', last.length === 1 && last[0].kind === 'tag_definitions_changed' && last[0].after === null);

    // copy answer to a descendant → answer_added. Make B a descendant of A? copy needs
    // dest to be a descendant of the source concept. Create child under A first.
    r = await api('POST', '/concepts/child', tOwner, { name: 'Ops A child', parentId: aConcept, path: String(rootC) });
    const aChildEdge = r.data.edge.id;
    r = await api('POST', '/votes/web-links/copy', tOwner, { sourceLinkId: aAnswerId, destEdgeId: aChildEdge });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('copy answer → answer_added', last.length === 1 && last[0].kind === 'answer_added' && last[0].edge_id === aChildEdge, JSON.stringify(last[0] && last[0].kind));

    // remove answer → answer_removed
    r = await api('POST', '/votes/web-links/remove', tOwner, { linkId: aAnswerId });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('remove answer → answer_removed', last.length === 1 && last[0].kind === 'answer_removed' && last[0].before.url === 'https://ex/ops-a1');

    // dry run group → no batch
    bc = await countBatches(cur.id);
    r = await api('POST', '/concepts/group-under-new-parent', tOwner, { selectedEdgeIds: [aEdge, bEdge], name: 'DryGoal', dryRun: true });
    check('dry-run group writes no batch', r.status === 200 && (await countBatches(cur.id)) === bc, `status ${r.status}`);

    // move-into-sibling → question_moved
    r = await api('POST', '/concepts/move-into-sibling', tOwner, { selectedEdgeIds: [bEdge], targetEdgeId: aEdge });
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('move-into-sibling → question_moved', last.length === 1 && last[0].kind === 'question_moved' && last[0].concept_id === bConcept && JSON.stringify(last[0].after.path) === JSON.stringify([rootC, aConcept, bConcept]), JSON.stringify(last[0] && last[0].after));

    // ungroup A (now has children: A child, B) → removed(ungrouped) + moved for each child
    r = await api('POST', `/concepts/edges/${aEdge}/ungroup`, tOwner, {});
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    const removedUg = last.find(e => e.kind === 'question_removed');
    const movedUg = last.filter(e => e.kind === 'question_moved');
    check('ungroup → one question_removed (reason ungrouped)', removedUg && removedUg.before.reason === 'ungrouped' && removedUg.concept_id === aConcept, JSON.stringify(last.map(e => e.kind)));
    check('ungroup → moved for each former child (2)', movedUg.length === 2, `moved=${movedUg.length}`);

    // refused edit (reader rename) → no batch
    bc = await countBatches(cur.id);
    r = await api('POST', `/concepts/${rootC}/rename`, tReader, { name: 'Hijack' });
    check('refused rename (reader 403) writes no batch', r.status === 403 && (await countBatches(cur.id)) === bc, `status ${r.status}`);

    // contributor edit recorded under the contributor
    r = await api('POST', '/concepts/root', tContrib, { name: 'Contrib Root', attributeId: attr, communityId: cur.id });
    const contribRoot = r.data.concept.id;
    const cb = await lastBatch(cur.id);
    check('contributor add recorded under the contributor', cb.user_id === contrib.id && cb.source === 'user', `user_id=${cb.user_id}`);

    // softDelete with descendants → removed(deleted) with affectedEdgeIds
    r = await api('POST', '/concepts/child', tOwner, { name: 'Del Parent', parentId: rootC, path: '' });
    const delP = r.data.concept.id; const delPEdge = r.data.edge.id;
    r = await api('POST', '/concepts/child', tOwner, { name: 'Del Child', parentId: delP, path: String(rootC) });
    const delChildEdge = r.data.edge.id;
    r = await api('POST', `/concepts/edges/${delPEdge}/delete`, tOwner, {});
    last = await eventsOfBatch((await lastBatch(cur.id)).id);
    check('softDelete → one question_removed (deleted) with descendant affectedEdgeIds', last.length === 1 && last[0].kind === 'question_removed' && last[0].before.reason === 'deleted' && JSON.stringify(last[0].before.affectedEdgeIds) === JSON.stringify([delChildEdge]), JSON.stringify(last[0] && last[0].before));

    // ========================================================================
    // 2. Group with a descendant → one moved event with the right affectedEdgeIds.
    //    Also used as the REPLAY community.
    // ========================================================================
    const rep = await mkCommunity('P78 Replay', 'curated');
    await addOwner(rep.id, owner.id);
    r = await api('POST', '/concepts/root', tOwner, { name: 'RQ Root', attributeId: attr, communityId: rep.id });
    const RQ = r.data.concept.id; const RQe = await rootEdgeOf(RQ);
    r = await api('POST', '/concepts/child', tOwner, { name: 'RA', parentId: RQ, path: '' });
    const RA = r.data.concept.id; const RAe = r.data.edge.id;
    r = await api('POST', '/concepts/child', tOwner, { name: 'RB', parentId: RQ, path: '' });
    const RB = r.data.concept.id; const RBe = r.data.edge.id;
    r = await api('POST', '/concepts/child', tOwner, { name: 'RA1', parentId: RA, path: String(RQ) });
    const RA1 = r.data.concept.id; const RA1e = r.data.edge.id;
    await api('POST', '/votes/web-links/add', tOwner, { edgeId: RA1e, url: 'https://ex/rep-a1', title: 'RepA1', publishedOn: '2024-05-05', publisher: 'J' });
    r = await api('POST', '/concepts/group-under-new-parent', tOwner, { selectedEdgeIds: [RAe, RBe], name: 'RGoal' });
    const RGoal = r.data.newConceptId;
    last = await eventsOfBatch((await lastBatch(rep.id)).id);
    const addedGoal = last.find(e => e.kind === 'question_added' && e.concept_id === RGoal);
    const movedRA = last.find(e => e.kind === 'question_moved' && e.concept_id === RA);
    const movedRB = last.find(e => e.kind === 'question_moved' && e.concept_id === RB);
    check('group → added(goal) + moved per selected (one batch)', !!addedGoal && !!movedRA && !!movedRB && last.length === 3, JSON.stringify(last.map(e => e.kind)));
    check('group moved RA carries its descendant edge as affectedEdgeIds', JSON.stringify(movedRA.before.affectedEdgeIds) === JSON.stringify([RA1e]) && JSON.stringify(movedRB.before.affectedEdgeIds) === JSON.stringify([]), JSON.stringify(movedRA.before.affectedEdgeIds));
    // rename RB (single placement here)
    await api('POST', `/concepts/${RB}/rename`, tOwner, { name: 'RB renamed' });
    // tags + raised-by on RA1 (so replay must reproduce them)
    r = await api('POST', '/tags/groups', tOwner, { communityId: rep.id, name: 'Kind', appliesTo: 'both', multi: false, showOnCards: true, values: ['Goal', 'Open'] });
    const repGrp = (await pool.query('SELECT id FROM tag_groups WHERE community_id=$1 AND name=$2', [rep.id, 'Kind'])).rows[0].id;
    const repVals = (await pool.query('SELECT id,label FROM tag_values WHERE group_id=$1 ORDER BY position', [repGrp])).rows;
    await api('POST', `/tags/edges/${RA1e}/set`, tOwner, { groupId: repGrp, valueIds: [repVals[0].id] });
    const repAnsId = (await pool.query('SELECT id FROM concept_links WHERE edge_id=$1 LIMIT 1', [RA1e])).rows[0].id;
    await api('POST', `/tags/links/${repAnsId}/set`, tOwner, { groupId: repGrp, valueIds: [repVals[1].id] });
    await api('POST', `/raised-by/edges/${RA1e}/set`, tOwner, { items: [{ url: 'https://ex/rep-raised', title: 'RR' }] });
    // add a child under RA then delete it
    r = await api('POST', '/concepts/child', tOwner, { name: 'RC', parentId: RA, path: `${RQ},${RGoal}` });
    const RCe = r.data.edge.id;
    await api('POST', `/concepts/edges/${RCe}/delete`, tOwner, {});

    // delete + restore a question that has two tagged answers (fix #6). RDel is a
    // child of RQ, so it is restored by re-adding at the same parent + path.
    r = await api('POST', '/concepts/child', tOwner, { name: 'RDel', parentId: RQ, path: '' });
    const RDel = r.data.concept.id; const RDelE = r.data.edge.id;
    r = await api('POST', '/votes/web-links/add', tOwner, { edgeId: RDelE, url: 'https://ex/rdel-1', title: 'RDel1', publishedOn: '2024-01-01', publisher: 'J' });
    const rdelA1 = r.data.webLink.id;
    r = await api('POST', '/votes/web-links/add', tOwner, { edgeId: RDelE, url: 'https://ex/rdel-2', title: 'RDel2', publishedOn: '2024-02-02', publisher: 'J' });
    const rdelA2 = r.data.webLink.id;
    await api('POST', `/tags/links/${rdelA1}/set`, tOwner, { groupId: repGrp, valueIds: [repVals[0].id] });
    await api('POST', `/tags/links/${rdelA2}/set`, tOwner, { groupId: repGrp, valueIds: [repVals[1].id] });
    await api('POST', `/concepts/edges/${RDelE}/delete`, tOwner, {});
    // restore by re-adding the same child concept under the same parent + path
    r = await api('POST', '/concepts/child', tOwner, { name: 'RDel', parentId: RQ, path: '' });
    check('re-add restores the soft-deleted edge', r.data && r.data.restored === true, J(r.data));
    const restoreBatch = await lastBatch(rep.id);
    const restoreEv = await eventsOfBatch(restoreBatch.id);
    const restoredQ = restoreEv.find(e => e.kind === 'question_restored');
    check('question_restored carries the two tagged answers it comes back with',
      restoredQ && Array.isArray(restoredQ.after.answers) && restoredQ.after.answers.length === 2
        && restoredQ.after.answers.every(an => Array.isArray(an.tags) && an.tags.length === 1),
      J(restoredQ && restoredQ.after.answers));

    // ---- Replay from events alone (now incl. tags + raised-by + restore answers) ----
    check('replay reproduces live questions, places, answers, tags AND raised-by',
      snapKey(await replaySnapshot(rep.id)) === snapKey(await liveSnapshot(rep.id)),
      'replay != live');

    // ---- Copy the community: its `copy` baseline, replayed, equals the copy's live ----
    r = await api('POST', `/communities/${rep.id}/copy`, tOwner, { name: 'P78 Replay Copy ' + ctr, dryRun: false });
    const copyId = r.data && r.data.community && r.data.community.id;
    created.communities.push(copyId);
    const copyBatches = await batchesFor(copyId);
    check('community copy writes one copy baseline batch', copyBatches.length === 1 && copyBatches[0].source === 'copy', J(copyBatches.map(b => b.source)));
    check('copy baseline carries tags and raised-by (not empty)',
      (await eventsFor(copyId)).some(e => e.kind === 'question_added' && Array.isArray(e.after.raisedBy) && e.after.raisedBy.length > 0)
        && (await eventsFor(copyId)).some(e => e.kind === 'answer_added' && Array.isArray(e.after.tags) && e.after.tags.length > 0)
        && (await eventsFor(copyId)).some(e => e.kind === 'tag_definitions_changed'),
      'copy baseline missing tags/raisedBy/tag_definitions');
    check('replay of the copy baseline reproduces the copy live',
      snapKey(await replaySnapshot(copyId)) === snapKey(await liveSnapshot(copyId)),
      'copy replay != copy live');

    // ========================================================================
    // 3. Rename with two placements → two reworded events in one batch; no-op rename none.
    // ========================================================================
    const two = await mkCommunity('P78 TwoPlace', 'curated');
    await addOwner(two.id, owner.id);
    r = await api('POST', '/concepts/root', tOwner, { name: 'P1', attributeId: attr, communityId: two.id });
    const P1 = r.data.concept.id;
    r = await api('POST', '/concepts/root', tOwner, { name: 'P2', attributeId: attr, communityId: two.id });
    const P2 = r.data.concept.id;
    // place concept X under both P1 and P2 (reuse by same name)
    r = await api('POST', '/concepts/child', tOwner, { name: 'Shared X', parentId: P1, path: '' });
    const X = r.data.concept.id;
    await api('POST', '/concepts/child', tOwner, { name: 'Shared X', parentId: P2, path: '' });
    let before = await countBatches(two.id);
    r = await api('POST', `/concepts/${X}/rename`, tOwner, { name: 'Shared X renamed' });
    const renBatch = await lastBatch(two.id);
    const renEv = await eventsOfBatch(renBatch.id);
    check('rename two placements → two reworded events, one batch', renEv.length === 2 && renEv.every(e => e.kind === 'question_reworded' && e.concept_id === X) && (await countBatches(two.id)) === before + 1, JSON.stringify(renEv.map(e => e.kind)));
    before = await countBatches(two.id);
    r = await api('POST', `/concepts/${X}/rename`, tOwner, { name: 'Shared X renamed' });
    check('no-op rename writes no batch', r.status === 200 && (await countBatches(two.id)) === before, `status ${r.status}`);

    // ========================================================================
    // 4. Open community writes nothing.
    // ========================================================================
    const open = await mkCommunity('P78 Open', 'open');
    await addOwner(open.id, owner.id);
    r = await api('POST', '/concepts/root', tOwner, { name: 'Open Root', attributeId: attr, communityId: open.id });
    const openRoot = r.data.concept.id; const openRootE = await rootEdgeOf(openRoot);
    await api('POST', '/votes/web-links/add', tReader, { edgeId: openRootE, url: 'https://ex/open', title: 'o' });
    check('open community writes no change history', (await countBatches(open.id)) === 0);

    // ========================================================================
    // 5. Same-transaction rollback: force an error while recording.
    // ========================================================================
    {
      const client = await pool.connect();
      const origName = (await pool.query('SELECT name FROM concepts WHERE id=$1', [rootC])).rows[0].name;
      let threw = false;
      try {
        await client.query('BEGIN');
        await client.query('UPDATE concepts SET name=$1 WHERE id=$2', ['SHOULD_ROLL_BACK', rootC]);
        const rec = changeHistory.startBatch(client, { communityId: cur.id, userId: owner.id, source: 'user', action: 'x' });
        rec.add({ kind: 'INVALID_KIND_TRIGGERS_CHECK', conceptId: rootC, path: [rootC], questionText: 'x', after: { text: 'x' } });
        await rec.flush(); // CHECK violation
        await client.query('COMMIT');
      } catch (e) { threw = true; await client.query('ROLLBACK'); } finally { client.release(); }
      const after = (await pool.query('SELECT name FROM concepts WHERE id=$1', [rootC])).rows[0].name;
      check('recording error rolls the edit back (same transaction)', threw && after === origName, `threw=${threw} name=${after}`);
    }

    // ========================================================================
    // 6. Legal removal / restore (helpers directly) + account deletion.
    // ========================================================================
    {
      // Use the replay community. Mark a removal on concept RA1 (which has events).
      const ins = async (type, id) => (await pool.query(
        `INSERT INTO legal_removals (target_type, target_id, removal_reason, removed_by) VALUES ($1,$2,'illegal_content',$3) RETURNING id`,
        [type, id, owner.id])).rows[0].id;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const rm1 = await ins('concept', RA1);
        await changeHistory.markEventsForRemoval(client, { target_type: 'concept', target_id: RA1 }, rm1);
        await client.query('COMMIT');
        const marked = (await pool.query('SELECT COUNT(*)::int c FROM change_events WHERE concept_id=$1 AND legal_removal_id=$2', [RA1, rm1])).rows[0].c;
        const totalRA1 = (await pool.query('SELECT COUNT(*)::int c FROM change_events WHERE concept_id=$1', [RA1])).rows[0].c;
        check('legal removal marks a question\'s events', marked > 0 && marked === totalRA1, `marked=${marked}/${totalRA1}`);

        // Overlapping removal: also remove the edge RQe (the root), whose full path is
        // a prefix of RA1's events' path → covers RA1 events too.
        await client.query('BEGIN');
        const rm2 = await ins('edge', RQe);
        await changeHistory.markEventsForRemoval(client, { target_type: 'edge', target_id: RQe }, rm2);
        await client.query('COMMIT');
        // rm2 should NOT clobber rm1's marks (only NULL ones); RA1 events keep rm1.
        const stillRm1 = (await pool.query('SELECT COUNT(*)::int c FROM change_events WHERE concept_id=$1 AND legal_removal_id=$2', [RA1, rm1])).rows[0].c;
        check('overlapping removal does not clobber existing mark', stillRm1 === marked, `stillRm1=${stillRm1}`);

        // Restore rm1: its RA1 events are re-covered by rm2 (the edge removal).
        await client.query('BEGIN');
        await client.query('UPDATE legal_removals SET restored_at=NOW() WHERE id=$1', [rm1]);
        await changeHistory.clearEventsForRemoval(client, rm1);
        await client.query('COMMIT');
        const afterRestore = (await pool.query('SELECT COUNT(*)::int c FROM change_events WHERE concept_id=$1 AND legal_removal_id=$2', [RA1, rm2])).rows[0].c;
        const noneRm1 = (await pool.query('SELECT COUNT(*)::int c FROM change_events WHERE legal_removal_id=$1', [rm1])).rows[0].c;
        check('restore re-applies the other active removal to the events', noneRm1 === 0 && afterRestore === marked, `rm1=${noneRm1} rm2=${afterRestore}`);
      } finally { client.release(); }

      // Legal removal of an answer marks link events.
      const ansRow = (await pool.query('SELECT link_id FROM change_events WHERE community_id=$1 AND kind=$2 LIMIT 1', [cur.id, 'answer_added'])).rows[0];
      if (ansRow) {
        const client2 = await pool.connect();
        try {
          await client2.query('BEGIN');
          const rmA = (await client2.query(`INSERT INTO legal_removals (target_type,target_id,removal_reason,removed_by) VALUES ('web_link',$1,'illegal_content',$2) RETURNING id`, [ansRow.link_id, owner.id])).rows[0].id;
          await changeHistory.markEventsForRemoval(client2, { target_type: 'web_link', target_id: ansRow.link_id }, rmA);
          await client2.query('COMMIT');
          const m = (await pool.query('SELECT COUNT(*)::int c FROM change_events WHERE link_id=$1 AND legal_removal_id=$2', [ansRow.link_id, rmA])).rows[0].c;
          check('legal removal marks an answer\'s events', m > 0, `m=${m}`);
        } finally { client2.release(); }
      }

      // Account deletion leaves history with NULL user.
      const victim = await mkUser('p78victim');
      await addOwner(cur.id, victim.id);
      r = await api('POST', '/concepts/root', tokenFor(victim.id), { name: 'Victim Q', attributeId: attr, communityId: cur.id });
      const vBatch = await lastBatch(cur.id);
      check('victim batch recorded under victim', vBatch.user_id === victim.id);
      await pool.query('DELETE FROM users WHERE id=$1', [victim.id]);
      created.users = created.users.filter(u => u !== victim.id);
      const vAfter = (await pool.query('SELECT user_id FROM change_batches WHERE id=$1', [vBatch.id])).rows[0];
      check('account deletion leaves history with NULL user', vAfter && vAfter.user_id === null, `user_id=${vAfter && vAfter.user_id}`);
    }

    // ========================================================================
    // 7. Import: first import, re-import (rename+move+edit), ticked removal, unchanged.
    // ========================================================================
    const imp = await mkCommunity('P78 Import', 'curated');
    await addOwner(imp.id, owner.id);
    const srcKey = 'p78-src-' + ctr;
    const file1 = {
      format: 'orca-import/1', source: { key: srcKey },
      questions: [{ id: 'q1', text: 'Imp Q1', parent: null }, { id: 'q2', text: 'Imp Q2', parent: 'q1' }],
      answers: [{ id: 'a1', question: 'q2', url: 'https://ex/imp-a1', title: 'Imp A1', published_on: '2024-01-01' }],
    };
    r = await api('POST', `/communities/${imp.id}/import`, tOwner, { file: file1, dryRun: false });
    let impBatches = await batchesFor(imp.id);
    check('first import → one batch, source=import, import_run_id set', impBatches.length === 1 && impBatches[0].source === 'import' && impBatches[0].import_run_id != null, JSON.stringify(impBatches.map(b => ({ s: b.source, run: b.import_run_id }))));
    let impEv = await eventsOfBatch(impBatches[0].id);
    const kinds1 = impEv.map(e => e.kind).sort();
    check('first import events: 2 question_added + 1 answer_added', JSON.stringify(kinds1) === JSON.stringify(['answer_added', 'question_added', 'question_added']), JSON.stringify(kinds1));

    // re-import: q2 renamed + moved to root; q3 new under q1; a1 title changed
    const file2 = {
      format: 'orca-import/1', source: { key: srcKey },
      questions: [{ id: 'q1', text: 'Imp Q1', parent: null }, { id: 'q2', text: 'Imp Q2b', parent: null }, { id: 'q3', text: 'Imp Q3', parent: 'q1' }],
      answers: [{ id: 'a1', question: 'q2', url: 'https://ex/imp-a1', title: 'Imp A1b', published_on: '2024-01-01' }],
    };
    r = await api('POST', `/communities/${imp.id}/import`, tOwner, { file: file2, dryRun: false });
    const b2 = await lastBatch(imp.id);
    const ev2 = await eventsOfBatch(b2.id);
    const k2 = ev2.map(e => e.kind).sort();
    check('re-import batch has reworded + moved + added + answer_edited', k2.includes('question_reworded') && k2.includes('question_moved') && k2.includes('question_added') && k2.includes('answer_edited'), JSON.stringify(k2));
    check('re-import batch linked to its import_run_id', b2.import_run_id != null && b2.source === 'import');

    // ticked removal of q3
    const file3 = {
      format: 'orca-import/1', source: { key: srcKey },
      questions: [{ id: 'q1', text: 'Imp Q1', parent: null }, { id: 'q2', text: 'Imp Q2b', parent: null }],
      answers: [{ id: 'a1', question: 'q2', url: 'https://ex/imp-a1', title: 'Imp A1b', published_on: '2024-01-01' }],
    };
    r = await api('POST', `/communities/${imp.id}/import`, tOwner, { file: file3, dryRun: false, removeIds: ['q3'] });
    const b3 = await lastBatch(imp.id);
    const ev3 = await eventsOfBatch(b3.id);
    check('ticked removal → question_removed (import_removed)', ev3.some(e => e.kind === 'question_removed' && e.before.reason === 'import_removed'), JSON.stringify(ev3.map(e => e.kind)));

    // unchanged re-import → no new batch
    const nBatches = (await batchesFor(imp.id)).length;
    const runsBefore = (await pool.query('SELECT COUNT(*)::int c FROM import_runs ir JOIN import_sources s ON s.id=ir.source_id WHERE s.community_id=$1', [imp.id])).rows[0].c;
    r = await api('POST', `/communities/${imp.id}/import`, tOwner, { file: file3, dryRun: false });
    const runsAfter = (await pool.query('SELECT COUNT(*)::int c FROM import_runs ir JOIN import_sources s ON s.id=ir.source_id WHERE s.community_id=$1', [imp.id])).rows[0].c;
    check('unchanged re-import → no new batch (but run still recorded)', (await batchesFor(imp.id)).length === nBatches && runsAfter === runsBefore + 1, `batches ${nBatches}→${(await batchesFor(imp.id)).length} runs ${runsBefore}→${runsAfter}`);

    // every real-import batch is linked to an import_run_id
    const allImp = await batchesFor(imp.id);
    check('every import batch has a non-null import_run_id', allImp.every(b => b.import_run_id != null), JSON.stringify(allImp.map(b => b.import_run_id)));

    // ========================================================================
    // 8. Fix-pass import cases: tag_definitions on create/extend, folded tags +
    //    raised-by, answer-tags-only change, matched-existing (rule 8), legal edit.
    // ========================================================================
    const fx = await mkCommunity('P78 Fix', 'curated');
    await addOwner(fx.id, owner.id);
    const fkey = 'p78fix-A-' + ctr;
    const fileA = {
      format: 'orca-import/1', source: { key: fkey },
      tag_groups: [{ key: 'kind', name: 'Kind', applies_to: 'both', multi: false, values: [{ key: 'goal', label: 'Goal' }, { key: 'open', label: 'Open' }] }],
      questions: [
        { id: 'q1', text: 'Fix Q1', parent: null, tags: { kind: ['goal'] }, raised_by: [{ url: 'https://ex/fix-raised', title: 'FR' }] },
        { id: 'q2', text: 'Fix Q2', parent: 'q1' },
      ],
      answers: [{ id: 'a1', question: 'q2', url: 'https://ex/fix-a1', title: 'Fix A1', published_on: '2024-01-01', tags: { kind: ['goal'] } }],
    };
    r = await api('POST', `/communities/${fx.id}/import`, tOwner, { file: fileA, dryRun: false });
    let fev = await eventsOfBatch((await lastBatch(fx.id)).id);
    check('first import creates a tag group → tag_definitions_changed (fix #3)', fev.some(e => e.kind === 'tag_definitions_changed' && e.before === null && e.after.group === 'Kind' && e.after.appliesTo === 'both' && e.after.multi === false), J(fev.filter(e => e.kind === 'tag_definitions_changed').map(e => e.after)));
    const qa1 = fev.find(e => e.kind === 'question_added' && e.question_text === 'Fix Q1');
    check('new question folds its tags and raised-by into question_added (rule 7)', qa1 && qa1.after.tags.length === 1 && qa1.after.tags[0].value === 'Goal' && qa1.after.raisedBy.length === 1 && qa1.after.raisedBy[0].url === 'https://ex/fix-raised', J(qa1 && qa1.after));
    const aa1 = fev.find(e => e.kind === 'answer_added');
    check('new answer folds its tags into answer_added', aa1 && aa1.after.tags.length === 1 && aa1.after.tags[0].value === 'Goal', J(aa1 && aa1.after));

    // Re-import changing ONLY the answer's tags (same url/title/date/comment).
    const fileB = {
      format: 'orca-import/1', source: { key: fkey },
      tag_groups: [{ key: 'kind', name: 'Kind', applies_to: 'both', multi: false, values: [{ key: 'goal', label: 'Goal' }, { key: 'open', label: 'Open' }] }],
      questions: [{ id: 'q1', text: 'Fix Q1', parent: null, tags: { kind: ['goal'] }, raised_by: [{ url: 'https://ex/fix-raised', title: 'FR' }] }, { id: 'q2', text: 'Fix Q2', parent: 'q1' }],
      answers: [{ id: 'a1', question: 'q2', url: 'https://ex/fix-a1', title: 'Fix A1', published_on: '2024-01-01', tags: { kind: ['open'] } }],
    };
    r = await api('POST', `/communities/${fx.id}/import`, tOwner, { file: fileB, dryRun: false });
    fev = await eventsOfBatch((await lastBatch(fx.id)).id);
    check('re-import changing only an answer\'s tags → answer_tags_changed, not answer_edited (fix #2)',
      fev.some(e => e.kind === 'answer_tags_changed') && !fev.some(e => e.kind === 'answer_edited') && !fev.some(e => e.kind === 'question_added'), J(fev.map(e => e.kind)));

    // Re-import adding a new tag value → tag_definitions_changed (extend).
    const fileC = {
      format: 'orca-import/1', source: { key: fkey },
      tag_groups: [{ key: 'kind', name: 'Kind', applies_to: 'both', multi: false, values: [{ key: 'goal', label: 'Goal' }, { key: 'open', label: 'Open' }, { key: 'method', label: 'Method' }] }],
      questions: [{ id: 'q1', text: 'Fix Q1', parent: null, tags: { kind: ['goal'] }, raised_by: [{ url: 'https://ex/fix-raised', title: 'FR' }] }, { id: 'q2', text: 'Fix Q2', parent: 'q1' }],
      answers: [{ id: 'a1', question: 'q2', url: 'https://ex/fix-a1', title: 'Fix A1', published_on: '2024-01-01', tags: { kind: ['open'] } }],
    };
    r = await api('POST', `/communities/${fx.id}/import`, tOwner, { file: fileC, dryRun: false });
    fev = await eventsOfBatch((await lastBatch(fx.id)).id);
    check('import adding a tag value → tag_definitions_changed (fix #3)',
      fev.some(e => e.kind === 'tag_definitions_changed' && e.after.values.includes('Method')), J(fev.filter(e => e.kind === 'tag_definitions_changed').map(e => e.after)));

    // Different source.key into a community that already has the same questions:
    // matched existing (rule 8) → no question_added; q1's tag change is its own event.
    const fileD = {
      format: 'orca-import/1', source: { key: 'p78fix-B-' + ctr },
      tag_groups: [{ key: 'kind', name: 'Kind', applies_to: 'both', multi: false, values: [{ key: 'goal', label: 'Goal' }, { key: 'open', label: 'Open' }] }],
      questions: [{ id: 'x1', text: 'Fix Q1', parent: null, tags: { kind: ['open'] } }, { id: 'x2', text: 'Fix Q2', parent: 'x1' }],
    };
    r = await api('POST', `/communities/${fx.id}/import`, tOwner, { file: fileD, dryRun: false });
    fev = await eventsOfBatch((await lastBatch(fx.id)).id);
    check('import under a new source.key matching existing questions writes no question_added (fix #4/rule 8)',
      !fev.some(e => e.kind === 'question_added') && fev.some(e => e.kind === 'question_tags_changed'), J(fev.map(e => e.kind)));

    // Import move of a question with one visible + one soft-deleted child: only the
    // visible child is in affectedEdgeIds (the path rewrite still moves both).
    const mvc = await mkCommunity('P78 MoveDel', 'curated');
    await addOwner(mvc.id, owner.id);
    const mkey = 'p78move-' + ctr;
    const mFile1 = {
      format: 'orca-import/1', source: { key: mkey },
      questions: [
        { id: 'g', text: 'MG ' + ctr, parent: null },
        { id: 'p', text: 'MP ' + ctr, parent: 'g' },
        { id: 'c1', text: 'MC1 ' + ctr, parent: 'p' },
        { id: 'c2', text: 'MC2 ' + ctr, parent: 'p' },
      ],
      answers: [],
    };
    await api('POST', `/communities/${mvc.id}/import`, tOwner, { file: mFile1, dryRun: false });
    const edgeByName = async (name) => (await pool.query(
      `SELECT e.id FROM edges e JOIN concepts c ON c.id=e.child_id
        WHERE c.community_id=$1 AND c.name=$2 AND e.deleted_at IS NULL LIMIT 1`, [mvc.id, name])).rows[0]?.id;
    const c1Edge = await edgeByName('MC1 ' + ctr);
    const c2Edge = await edgeByName('MC2 ' + ctr);
    await api('POST', `/concepts/edges/${c2Edge}/delete`, tOwner, {}); // soft-delete one child
    const mFile2 = {
      format: 'orca-import/1', source: { key: mkey },
      questions: [
        { id: 'g', text: 'MG ' + ctr, parent: null },
        { id: 'p', text: 'MP ' + ctr, parent: null }, // moved to root
        { id: 'c1', text: 'MC1 ' + ctr, parent: 'p' },
        { id: 'c2', text: 'MC2 ' + ctr, parent: 'p' },
      ],
      answers: [],
    };
    await api('POST', `/communities/${mvc.id}/import`, tOwner, { file: mFile2, dryRun: false });
    const mMoved = (await eventsOfBatch((await lastBatch(mvc.id)).id)).find(e => e.kind === 'question_moved' && e.question_text === 'MP ' + ctr);
    check('import move excludes an already soft-deleted child from affectedEdgeIds (fix #7)',
      mMoved && J(mMoved.before.affectedEdgeIds) === J([c1Edge]), J(mMoved && mMoved.before.affectedEdgeIds));

    // Legal-held edit is refused and writes nothing (fix #8 — legal recheck under lock).
    const fixA1 = (await pool.query(
      `SELECT cl.id FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
        WHERE c.community_id=$1 AND cl.url='https://ex/fix-a1' LIMIT 1`, [fx.id])).rows[0].id;
    await pool.query('UPDATE concept_links SET legal_hold=true WHERE id=$1', [fixA1]);
    bc = await countBatches(fx.id);
    r = await api('POST', `/votes/web-links/${fixA1}/edit`, tOwner, { title: 'Should not record' });
    check('legal-held answer edit → 403 legal_hold, writes no batch (fix #8)', r.status === 403 && r.data?.code === 'legal_hold' && (await countBatches(fx.id)) === bc, `status ${r.status} ${r.data?.code}`);
    await pool.query('UPDATE concept_links SET legal_hold=false WHERE id=$1', [fixA1]);

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    // legal_removals rows (no community FK) created by the test — remove by their
    // test author before deleting the users, so no orphans linger in the dev DB.
    if (created.users.length) {
      await pool.query('DELETE FROM legal_removals WHERE removed_by = ANY($1::int[])', [created.users]).catch(() => {});
    }
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    const summary = `# Phase 78a test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-78a.md'), summary);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
