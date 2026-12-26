// Phase 77 scripted API tests — Contributor role for curated communities.
// Runs against a normal backend on PORT 5055 and the shared dev database. Builds a
// throwaway curated community (owner + contributor + reader) and an open community,
// exercises the contributor permission boundary end to end, verifies via SQL, then
// cleans everything up. Writes test-results-section-77.md.
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:5055/api';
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

const created = { communities: [], users: [] };
let ctr = 0;
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${uniq}`, 'p77-' + uniq, mode]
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
async function rootEdgeOf(conceptId) {
  const r = await pool.query('SELECT id FROM edges WHERE parent_id IS NULL AND child_id=$1 AND graph_path=$2', [conceptId, '{}']);
  return r.rows[0]?.id;
}

(async () => {
  try {
    const attr = await questionAttr();

    // ---- actors ----
    const owner = await mkUser('p77owner');
    const contrib = await mkUser('p77contrib');
    const reader = await mkUser('p77reader');
    const tOwner = tokenFor(owner.id), tContrib = tokenFor(contrib.id), tReader = tokenFor(reader.id);

    const curated = await mkCommunity('P77 Curated', 'curated');
    await addOwner(curated.id, owner.id);
    const open = await mkCommunity('P77 Open', 'open');
    await addOwner(open.id, owner.id);

    // ---- contributor management ----
    let r = await api('POST', `/communities/${curated.id}/contributors/add`, tOwner, { username: contrib.username });
    check('owner adds contributor (201)', r.status === 201, `status ${r.status}`);
    r = await api('POST', `/communities/${curated.id}/contributors/add`, tOwner, { username: contrib.username });
    check('add contributor idempotent (201)', r.status === 201, `status ${r.status}`);
    r = await api('POST', `/communities/${curated.id}/contributors/add`, tReader, { username: reader.username });
    check('reader cannot add contributor (403 owner_only)', r.status === 403 && r.data?.code === 'owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/communities/${curated.id}/contributors/add`, tOwner, { username: owner.username });
    check('adding an existing owner as contributor (409 already_owner)', r.status === 409 && r.data?.code === 'already_owner', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/communities/${open.id}/contributors/add`, tOwner, { username: contrib.username });
    check('open community contributors/add (403 curated_only)', r.status === 403 && r.data?.code === 'curated_only', `status ${r.status} ${r.data?.code}`);

    // slug roster: contributor sees is_contributor; reader/guest no roster
    r = await api('GET', `/communities/${curated.slug}`, tContrib);
    check('contributor sees is_contributor true', r.data?.community?.is_contributor === true && r.data?.community?.is_owner === false, JSON.stringify(r.data?.community && { o: r.data.community.is_owner, c: r.data.community.is_contributor }));
    r = await api('GET', `/communities/${curated.slug}`, tOwner);
    check('owner gets contributors roster', Array.isArray(r.data?.community?.contributors) && r.data.community.contributors.some((c) => c.userId === contrib.id), JSON.stringify(r.data?.community?.contributors));
    r = await api('GET', `/communities/${curated.slug}`, tReader);
    check('reader gets NO contributors roster', r.data?.community && r.data.community.contributors === undefined && r.data.community.owners === undefined, JSON.stringify(Object.keys(r.data?.community || {})));
    r = await api('GET', `/communities/${curated.slug}`, null);
    check('guest gets NO contributors roster', r.data?.community && r.data.community.contributors === undefined, 'guest');

    // ---- contributor adds content ----
    r = await api('POST', '/concepts/root', tContrib, { name: 'Contrib Root ' + ctr, attributeId: attr, communityId: curated.id });
    check('contributor creates a root (201)', r.status === 201, `status ${r.status} ${JSON.stringify(r.data)}`);
    const contribRootConceptId = r.data?.concept?.id;
    const contribRootEdgeId = await rootEdgeOf(contribRootConceptId);

    r = await api('POST', '/concepts/child', tContrib, { name: 'Contrib Child ' + ctr, parentId: contribRootConceptId, path: '' });
    check('contributor creates a sub-question (201)', r.status === 201, `status ${r.status} ${JSON.stringify(r.data)}`);
    const contribChildEdgeId = r.data?.edge?.id;

    r = await api('POST', '/votes/web-links/add', tContrib, { edgeId: contribRootEdgeId, url: 'https://example.com/contrib-paper', title: 'Contrib Paper', publishedOn: '2024-01-01', publisher: 'Test Journal' });
    check('contributor adds an answer (201)', r.status === 201, `status ${r.status} ${JSON.stringify(r.data)}`);
    const contribAnswerId = r.data?.webLink?.id;

    // curated add requires publisher + date
    r = await api('POST', '/votes/web-links/add', tContrib, { edgeId: contribRootEdgeId, url: 'https://example.com/x', publishedOn: '2024-01-01' });
    check('contributor add answer without publisher (400)', r.status === 400, `status ${r.status}`);

    // ---- contributor edits/tags/raised-by/deletes OWN ----
    r = await api('POST', `/concepts/${contribRootConceptId}/rename`, tContrib, { name: 'Contrib Root Renamed ' + ctr });
    check('contributor renames own concept (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

    r = await api('POST', `/votes/web-links/${contribAnswerId}/edit`, tContrib, { title: 'Edited by contributor' });
    check('contributor edits own answer (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

    // owner creates a tag group (contributor cannot); contributor tags own edge
    r = await api('POST', '/tags/groups', tOwner, { communityId: curated.id, name: 'Kind ' + ctr, appliesTo: 'both', multi: false, showOnCards: true, values: ['Goal', 'Open'] });
    check('owner creates a tag group (200/201)', r.status === 200 || r.status === 201, `status ${r.status} ${JSON.stringify(r.data)}`);
    const groupRow = (await pool.query('SELECT id FROM tag_groups WHERE community_id=$1 ORDER BY id DESC LIMIT 1', [curated.id])).rows[0];
    const valRow = (await pool.query('SELECT id FROM tag_values WHERE group_id=$1 ORDER BY position LIMIT 1', [groupRow.id])).rows[0];

    r = await api('POST', '/tags/groups', tContrib, { communityId: curated.id, name: 'Contrib Group ' + ctr, appliesTo: 'question', multi: false, showOnCards: true, values: ['x'] });
    check('contributor cannot create a tag group (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);

    r = await api('POST', `/tags/edges/${contribRootEdgeId}/set`, tContrib, { groupId: groupRow.id, valueIds: [valRow.id] });
    check('contributor tags own question (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

    r = await api('POST', `/tags/links/${contribAnswerId}/set`, tContrib, { groupId: groupRow.id, valueIds: [valRow.id] });
    check('contributor tags own answer (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

    r = await api('POST', `/raised-by/edges/${contribRootEdgeId}/set`, tContrib, { items: [{ url: 'https://example.com/raised', title: 'R' }] });
    check('contributor sets raised-by on own question (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

    // ---- owner's items ----
    r = await api('POST', '/concepts/root', tOwner, { name: 'Owner Root ' + ctr, attributeId: attr, communityId: curated.id });
    const ownerRootConceptId = r.data?.concept?.id;
    const ownerRootEdgeId = await rootEdgeOf(ownerRootConceptId);
    r = await api('POST', '/votes/web-links/add', tOwner, { edgeId: ownerRootEdgeId, url: 'https://example.com/owner-paper', title: 'Owner Paper', publishedOn: '2024-02-02', publisher: 'Owner Journal' });
    const ownerAnswerId = r.data?.webLink?.id;

    r = await api('POST', `/concepts/${ownerRootConceptId}/rename`, tContrib, { name: 'Hijack ' + ctr });
    check('contributor cannot rename owner concept (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/votes/web-links/${ownerAnswerId}/edit`, tContrib, { title: 'Hijack' });
    check('contributor cannot edit owner answer (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/tags/edges/${ownerRootEdgeId}/set`, tContrib, { groupId: groupRow.id, valueIds: [valRow.id] });
    check('contributor cannot tag owner question (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/raised-by/edges/${ownerRootEdgeId}/set`, tContrib, { items: [{ url: 'https://example.com/x' }] });
    check('contributor cannot set raised-by on owner question (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/concepts/edges/${ownerRootEdgeId}/delete`, tContrib, {});
    check('contributor cannot delete owner question (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);

    // ---- owner adds a sub-question beneath contributor's root → contributor cannot delete it ----
    r = await api('POST', '/concepts/child', tOwner, { name: 'Owner Child under contrib ' + ctr, parentId: contribRootConceptId, path: '' });
    check('owner adds a sub-question under contributor root (201)', r.status === 201, `status ${r.status}`);
    r = await api('POST', `/concepts/edges/${contribRootEdgeId}/delete`, tContrib, {});
    check('contributor cannot delete own question with an owner sub-question beneath (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);

    // ---- rename blocked when a concept also has an owner-made placement ----
    // Place the contributor's child concept under the owner root via an owner-created edge.
    const contribChildConceptId = (await pool.query('SELECT child_id FROM edges WHERE id=$1', [contribChildEdgeId])).rows[0].child_id;
    await pool.query(
      `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1,$2,$3,$4,$5)`,
      [ownerRootConceptId, contribChildConceptId, [ownerRootConceptId], attr, owner.id]
    );
    r = await api('POST', `/concepts/${contribChildConceptId}/rename`, tContrib, { name: 'Rename blocked ' + ctr });
    check('contributor cannot rename a concept with an owner-made placement (403 not_own)', r.status === 403 && r.data?.code === 'not_own', `status ${r.status} ${r.data?.code}`);

    // ---- owner-only actions refused for contributor ----
    r = await api('POST', '/concepts/group-under-new-parent', tContrib, { selectedEdgeIds: [contribChildEdgeId], name: 'G', dryRun: true });
    check('contributor cannot group (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', '/concepts/move-into-sibling', tContrib, { selectedEdgeIds: [contribChildEdgeId], targetEdgeId: contribRootEdgeId, dryRun: true });
    check('contributor cannot move (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/concepts/edges/${contribChildEdgeId}/ungroup`, tContrib, { dryRun: true });
    check('contributor cannot ungroup (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/communities/${curated.id}/import`, tContrib, { file: { format: 'orca-import/1' }, dryRun: true });
    check('contributor cannot import (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/communities/${curated.id}/contributors/add`, tContrib, { username: reader.username });
    check('contributor cannot add contributors (403 owner_only)', r.status === 403 && r.data?.code === 'owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('GET', `/feedback/contributions?communityId=${curated.id}`, tContrib);
    check('contributor cannot view contributions (403)', r.status === 403, `status ${r.status}`);

    // ---- reader refused everything ----
    r = await api('POST', '/concepts/root', tReader, { name: 'Reader Root ' + ctr, attributeId: attr, communityId: curated.id });
    check('reader cannot create a root (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', '/votes/web-links/add', tReader, { edgeId: contribRootEdgeId, url: 'https://example.com/r', publishedOn: '2024-01-01', publisher: 'J' });
    check('reader cannot add an answer (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);
    r = await api('POST', `/concepts/${contribRootConceptId}/rename`, tReader, { name: 'Reader rename' });
    check('reader cannot rename (403 curated_owner_only)', r.status === 403 && r.data?.code === 'curated_owner_only', `status ${r.status} ${r.data?.code}`);

    // ---- owner manages contributor's items ----
    r = await api('POST', `/votes/web-links/${contribAnswerId}/edit`, tOwner, { title: 'Owner edited contributor answer' });
    check('owner edits contributor answer (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);
    r = await api('POST', `/concepts/edges/${contribChildEdgeId}/delete`, tOwner, {});
    check('owner deletes contributor question (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);

    // contributions view (owner) lists the contributor's additions
    r = await api('GET', `/feedback/contributions?communityId=${curated.id}`, tOwner);
    const hasContribQ = Array.isArray(r.data?.items) && r.data.items.some((i) => i.type === 'question' && i.contributor?.userId === contrib.id);
    const hasContribA = Array.isArray(r.data?.items) && r.data.items.some((i) => i.type === 'answer' && i.contributor?.userId === contrib.id);
    check('contributions view lists contributor question + answer', hasContribQ && hasContribA, JSON.stringify((r.data?.items || []).map((i) => [i.type, i.contributor?.userId])));

    // ---- added-by attribution in reads ----
    r = await api('GET', `/concepts/root?communityId=${curated.id}`, tReader);
    const contribRootRow = (r.data?.concepts || []).find((c) => c.id === contribRootConceptId);
    check('reader sees Added by on contributor root', contribRootRow && contribRootRow.addedByUsername === contrib.username, JSON.stringify(contribRootRow && { n: contribRootRow.name, by: contribRootRow.addedByUsername }));
    const ownerRootRow = (r.data?.concepts || []).find((c) => c.id === ownerRootConceptId);
    check('owner root carries NO addedByUsername', ownerRootRow && !ownerRootRow.addedByUsername, JSON.stringify(ownerRootRow && { by: ownerRootRow.addedByUsername }));

    // ---- contributor leaves ----
    r = await api('POST', `/communities/${curated.id}/contributors/remove`, tContrib, { userId: contrib.id });
    check('contributor can leave (200)', r.status === 200, `status ${r.status} ${JSON.stringify(r.data)}`);
    const stillContrib = (await pool.query('SELECT 1 FROM community_contributors WHERE community_id=$1 AND user_id=$2', [curated.id, contrib.id])).rows.length;
    check('contributor row gone after leave', stillContrib === 0, `rows ${stillContrib}`);

    // ---- promoting contributor to owner removes the contributor row ----
    await pool.query('INSERT INTO community_contributors (community_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [curated.id, reader.id]);
    r = await api('POST', `/communities/${curated.id}/owners/add`, tOwner, { username: reader.username });
    check('owner promotes a user who was a contributor (201)', r.status === 201, `status ${r.status}`);
    const afterPromote = (await pool.query('SELECT 1 FROM community_contributors WHERE community_id=$1 AND user_id=$2', [curated.id, reader.id])).rows.length;
    check('contributor row removed on promotion to owner', afterPromote === 0, `rows ${afterPromote}`);

  } catch (err) {
    check('test harness ran without throwing', false, err.message);
    console.error(err);
  } finally {
    // cleanup — delete communities (CASCADE edges/links/tags/contributors) and users.
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});

    const summary = `# Phase 77 test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-77.md'), summary);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
