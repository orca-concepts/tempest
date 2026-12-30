// Phase 75c scripted API tests. Backend A (PORT 5053, normal config) runs most
// checks; backend B (PORT 5054, phase75c-launch-small.js, maxEdges=1) runs the 413
// check. Builds throwaway source communities with hand-made edges/links/tags/
// raised-by/votes/feedback, copies them, verifies the copy matches the source's
// visible content and that excluded/uncopied things are handled, then cleans up.
// Writes test-results-section-75c.md.
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const A = 'http://localhost:5053/api';
const B = 'http://localhost:5054/api';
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
async function qattr() { if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; return ATTR; }

async function api(base, method, p, token, body) {
  const res = await fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const created = { communities: [], users: [] };
let ctr = 0;
async function mkCommunity(name, mode) {
  const u = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query(`INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id`, [`${name} ${u}`, 'p75c-' + u, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0].id;
}
async function mkUser(n) {
  const u = n + Date.now() + (ctr++);
  const r = await pool.query(`INSERT INTO users (username,email,password_hash,orcid_id) VALUES ($1,$2,'x',$3) RETURNING id`, [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]);
  created.users.push(r.rows[0].id); return r.rows[0].id;
}
const tok = (id) => jwt.sign({ userId: id }, process.env.JWT_SECRET);
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id=$1 AND is_lead)) ON CONFLICT DO NOTHING', [cid, uid]); }
async function mkConcept(cid, name) { return (await pool.query('INSERT INTO concepts (name,community_id,created_by) VALUES ($1,$2,$3) RETURNING id', [name, cid, null])).rows[0].id; }
async function mkConceptBy(cid, name, by) { return (await pool.query('INSERT INTO concepts (name,community_id,created_by) VALUES ($1,$2,$3) RETURNING id', [name, cid, by])).rows[0].id; }
async function mkEdge(parent, child, gp, opts = {}) {
  const a = await qattr();
  return (await pool.query(`INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by,is_hidden,legal_hold,deleted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [parent, child, gp, a, opts.by || null, !!opts.hidden, !!opts.legal, opts.deleted ? new Date() : null])).rows[0].id;
}
async function mkLink(edge, url, by, opts = {}) {
  return (await pool.query(`INSERT INTO concept_links (edge_id,url,title,comment,published_on,publisher,added_by,legal_hold) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [edge, url, opts.title || 'T', opts.comment || 'C', opts.published || null, opts.publisher || null, by || null, !!opts.legal])).rows[0].id;
}

async function run() {
  const owner = await mkUser('srcowner');
  const other = await mkUser('answerauthor');
  const copier = await mkUser('copier');
  const ownerTok = tok(owner), copierTok = tok(copier);

  // ===================== CURATED SOURCE =====================
  const SRC = await mkCommunity('Src Curated', 'curated');
  await addOwner(SRC, owner);
  await addOwner(SRC, other); // an extra owner — must NOT be copied

  const R = await mkConceptBy(SRC, 'RootGoal', owner); const Er = await mkEdge(null, R, [], { by: owner });
  const Aq = await mkConceptBy(SRC, 'MidGoal', owner); const Ea = await mkEdge(R, Aq, [R], { by: owner });
  const Bq = await mkConceptBy(SRC, 'LeafQ', owner); const Eb = await mkEdge(Aq, Bq, [R, Aq], { by: owner });

  // Answer on Eb: added_by = other (not the copier), with publisher + date.
  const ans = await mkLink(Eb, 'https://papers.test/leaf', other, { title: 'Leaf paper', comment: 'Ans', published: '2025-02-01', publisher: 'J. Test' });
  // Legal-held link on Ea — must be excluded.
  await mkLink(Ea, 'https://papers.test/held', other, { title: 'Held', published: '2025-01-01', publisher: 'J', legal: true });

  // Tags: a question group + an answer group.
  const qg = (await pool.query(`INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'Kind','question',false,true,0,$2) RETURNING id`, [SRC, owner])).rows[0].id;
  const qv = (await pool.query(`INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Goal',0) RETURNING id`, [qg])).rows[0].id;
  await pool.query('INSERT INTO edge_tags (edge_id,value_id,added_by) VALUES ($1,$2,$3)', [Eb, qv, owner]);
  const ag = (await pool.query(`INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'AnswerType','answer',false,true,1,$2) RETURNING id`, [SRC, owner])).rows[0].id;
  const av = (await pool.query(`INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Direct',0) RETURNING id`, [ag])).rows[0].id;
  await pool.query('INSERT INTO link_tags (link_id,value_id,added_by) VALUES ($1,$2,$3)', [ans, av, owner]);

  // Raised-by on Ea.
  await pool.query('INSERT INTO edge_raised_by (edge_id,url,title,added_by) VALUES ($1,$2,$3,$4)', [Ea, 'https://papers.test/raised', 'Raiser', owner]);

  // Excluded: hidden subtree, soft-deleted, legal-held subtree.
  const Hq = await mkConceptBy(SRC, 'HiddenQ', owner); const Eh = await mkEdge(R, Hq, [R], { by: owner, hidden: true });
  const Hc = await mkConceptBy(SRC, 'HiddenChild', owner); await mkEdge(Hq, Hc, [R, Hq], { by: owner }); // visible edge but under hidden → excluded
  const Dq = await mkConceptBy(SRC, 'DeletedQ', owner); await mkEdge(R, Dq, [R], { by: owner, deleted: true, hidden: true });
  const Lq = await mkConceptBy(SRC, 'LegalQ', owner); const El = await mkEdge(R, Lq, [R], { by: owner, legal: true });
  const Lc = await mkConceptBy(SRC, 'LegalChild', owner); await mkEdge(Lq, Lc, [R, Lq], { by: owner });

  // Not-copied extras: a vote, a feedback item on Eb.
  await pool.query('INSERT INTO votes (user_id,edge_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [owner, Eb]);
  await pool.query(`INSERT INTO feedback_items (community_id,edge_id,kind,snapshot,comment,author_id) VALUES ($1,$2,'general',$3,'fb',$4)`, [SRC, Eb, JSON.stringify({ questionText: 'LeafQ' }), owner]);
  // An import source for SRC — must NOT be copied.
  await pool.query('INSERT INTO import_sources (community_id,source_key,created_by) VALUES ($1,$2,$3)', [SRC, 'k', owner]);

  // ---- dry run then real copy; counts must match ----
  const dry = await api(A, 'POST', `/communities/${SRC}/copy`, copierTok, { name: 'Copy of Src ' + ctr, dryRun: true });
  const copyName = 'Copy of Src ' + (ctr++);
  const real = await api(A, 'POST', `/communities/${SRC}/copy`, copierTok, { name: copyName, dryRun: false });
  if (real.data && real.data.community) created.communities.push(real.data.community.id);

  check('dry-run counts equal real copy counts', dry.status === 200 && real.status === 201 &&
    JSON.stringify(dry.data.counts) === JSON.stringify(real.data.counts), JSON.stringify({ dry: dry.data.counts, real: real.data.counts }));

  const c = real.data.counts || {};
  check('counts: 3 visible questions, 1 answer, 2 tag groups, 1 raised-by', c.questions === 3 && c.answers === 1 && c.tagGroups === 2 && c.raisedBy === 1, JSON.stringify(c));
  check('counts: skippedHidden = 2 (hidden + soft-deleted), skippedLegalHold = 1', c.skippedHidden === 2 && c.skippedLegalHold === 1 && c.sourceMode === 'curated', JSON.stringify(c));

  const NC = real.data.community.id;
  // Structure + graph_path remap in the copy.
  const nr = (await pool.query(`SELECT e.id,e.parent_id,e.graph_path FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='RootGoal'`, [NC])).rows[0];
  const na = (await pool.query(`SELECT e.id,e.parent_id,e.graph_path,e.child_id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='MidGoal'`, [NC])).rows[0];
  const nb = (await pool.query(`SELECT e.id,e.parent_id,e.graph_path,e.child_id FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='LeafQ'`, [NC])).rows[0];
  const ncRoot = (await pool.query(`SELECT id FROM concepts WHERE community_id=$1 AND name='RootGoal'`, [NC])).rows[0].id;
  const ncMid = (await pool.query(`SELECT id FROM concepts WHERE community_id=$1 AND name='MidGoal'`, [NC])).rows[0].id;
  check('copy: root edge has null parent and empty path', nr && nr.parent_id === null && nr.graph_path.length === 0, JSON.stringify(nr));
  check('copy: mid edge parent=newRoot, path=[newRoot]', na && na.parent_id === ncRoot && na.graph_path.length === 1 && na.graph_path[0] === ncRoot, JSON.stringify(na));
  check('copy: leaf edge parent=newMid, path=[newRoot,newMid]', nb && nb.parent_id === ncMid && nb.graph_path.length === 2 && nb.graph_path[0] === ncRoot && nb.graph_path[1] === ncMid, JSON.stringify(nb));
  check('copy: new concept ids differ from source', ncRoot !== R && ncMid !== Aq, `${ncRoot},${ncMid}`);

  // Answer copied: fields kept; the COPIER is now the poster (added_by), the
  // original poster preserved in original_added_by; legal-held link excluded.
  const nAns = (await pool.query(`SELECT id,url,title,comment,to_char(published_on,'YYYY-MM-DD') pub,publisher,added_by,original_added_by FROM concept_links WHERE edge_id=$1`, [nb.id])).rows;
  check('copy: one answer on leaf, fields kept, added_by=copier, original_added_by=source poster, legal-held excluded', nAns.length === 1 &&
    nAns[0].url === 'https://papers.test/leaf' && nAns[0].publisher === 'J. Test' && nAns[0].pub === '2025-02-01' &&
    nAns[0].added_by === copier && nAns[0].original_added_by === other, JSON.stringify(nAns));
  const heldInCopy = (await pool.query(`SELECT COUNT(*)::int n FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND cl.url='https://papers.test/held'`, [NC])).rows[0].n;
  check('copy: legal-held link not present', heldInCopy === 0);

  // Phase 75c revised: the copier is the creator/poster of EVERYTHING in the copy.
  const creatorRows = (await pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM concepts WHERE community_id=$1 AND (created_by <> $2 OR created_by IS NULL)) AS bad_concepts,
       (SELECT COUNT(*)::int FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND (e.created_by <> $2 OR e.created_by IS NULL)) AS bad_edges,
       (SELECT COUNT(*)::int FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND (cl.added_by <> $2 OR cl.added_by IS NULL)) AS bad_links,
       (SELECT COUNT(*)::int FROM edge_tags et JOIN edges e ON e.id=et.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND (et.added_by <> $2 OR et.added_by IS NULL)) AS bad_edge_tags,
       (SELECT COUNT(*)::int FROM link_tags lt JOIN concept_links cl ON cl.id=lt.link_id JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND (lt.added_by <> $2 OR lt.added_by IS NULL)) AS bad_link_tags,
       (SELECT COUNT(*)::int FROM edge_raised_by rb JOIN edges e ON e.id=rb.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND (rb.added_by <> $2 OR rb.added_by IS NULL)) AS bad_raised,
       (SELECT COUNT(*)::int FROM tag_groups WHERE community_id=$1 AND (created_by <> $2 OR created_by IS NULL)) AS bad_groups`,
    [NC, copier]
  )).rows[0];
  check('copy: copier is the creator/poster of every concept, edge, link, tag and raised-by row',
    Object.values(creatorRows).every((v) => v === 0), JSON.stringify(creatorRows));

  // Tags recreated on question + answer.
  const etCopy = (await pool.query(`SELECT tv.label,tg.name FROM edge_tags et JOIN tag_values tv ON tv.id=et.value_id JOIN tag_groups tg ON tg.id=tv.group_id WHERE et.edge_id=$1`, [nb.id])).rows;
  check('copy: question tag recreated (Kind=Goal)', etCopy.length === 1 && etCopy[0].name === 'Kind' && etCopy[0].label === 'Goal', JSON.stringify(etCopy));
  const ltCopy = (await pool.query(`SELECT tv.label,tg.name FROM link_tags lt JOIN tag_values tv ON tv.id=lt.value_id JOIN tag_groups tg ON tg.id=tv.group_id WHERE lt.link_id=$1`, [nAns.length ? (await pool.query('SELECT id FROM concept_links WHERE edge_id=$1', [nb.id])).rows[0].id : -1])).rows;
  check('copy: answer tag recreated (AnswerType=Direct)', ltCopy.length === 1 && ltCopy[0].name === 'AnswerType' && ltCopy[0].label === 'Direct', JSON.stringify(ltCopy));

  // Raised-by recreated on mid edge.
  const rbCopy = (await pool.query(`SELECT url,title FROM edge_raised_by WHERE edge_id=$1`, [na.id])).rows;
  check('copy: raised-by recreated on mid edge', rbCopy.length === 1 && rbCopy[0].url === 'https://papers.test/raised', JSON.stringify(rbCopy));

  // Excluded subtrees absent.
  const hiddenInCopy = (await pool.query(`SELECT COUNT(*)::int n FROM concepts WHERE community_id=$1 AND name IN ('HiddenQ','HiddenChild','DeletedQ','LegalQ','LegalChild')`, [NC])).rows[0].n;
  check('copy: hidden/deleted/legal-held questions (and subtrees) absent', hiddenInCopy === 0);

  // Not copied: votes, feedback, extra owners. Phase 84a-3: the import record (import
  // sources + map) IS now carried, so a copy can be updated from newer files.
  const votesInCopy = (await pool.query(`SELECT COUNT(*)::int n FROM votes v JOIN edges e ON e.id=v.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1`, [NC])).rows[0].n;
  const fbInCopy = (await pool.query(`SELECT COUNT(*)::int n FROM feedback_items WHERE community_id=$1`, [NC])).rows[0].n;
  const impInCopy = (await pool.query(`SELECT COUNT(*)::int n FROM import_sources WHERE community_id=$1`, [NC])).rows[0].n;
  const ownersCopy = (await pool.query(`SELECT user_id FROM community_owners WHERE community_id=$1`, [NC])).rows;
  check('copy: no votes/feedback copied; import source carried (Phase 84a-3)', votesInCopy === 0 && fbInCopy === 0 && impInCopy === 1, `${votesInCopy},${fbInCopy},${impInCopy}`);
  check('copy: copier is the only owner', ownersCopy.length === 1 && ownersCopy[0].user_id === copier, JSON.stringify(ownersCopy));
  const modeRow = (await pool.query('SELECT mode, copied_from_id, copied_from_name FROM communities WHERE id=$1', [NC])).rows[0];
  check('copy: curated, copied_from_* set', modeRow.mode === 'curated' && modeRow.copied_from_id === SRC && /Src Curated/.test(modeRow.copied_from_name), JSON.stringify(modeRow));

  // Independence: edit the copy, source unchanged; edit source, copy unchanged.
  await pool.query(`UPDATE concepts SET name='LeafQ RENAMED' WHERE id=$1`, [ncMid === null ? -1 : (await pool.query(`SELECT id FROM concepts WHERE community_id=$1 AND name='LeafQ'`, [NC])).rows[0].id]);
  const srcLeafName = (await pool.query('SELECT name FROM concepts WHERE id=$1', [Bq])).rows[0].name;
  check('independence: renaming the copy does not change the source', srcLeafName === 'LeafQ', srcLeafName);

  // ---- Copy of a copy keeps the FIRST poster in original_added_by ----
  const copy2 = await api(A, 'POST', `/communities/${NC}/copy`, copierTok, { name: 'Copy of a copy ' + (ctr++), dryRun: false });
  if (copy2.data && copy2.data.community) created.communities.push(copy2.data.community.id);
  const NC2 = copy2.data.community.id;
  const nAns2 = (await pool.query(
    `SELECT cl.added_by, cl.original_added_by FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 AND cl.url='https://papers.test/leaf'`, [NC2])).rows;
  check('copy of a copy: added_by=copier, original_added_by still the first poster', nAns2.length === 1 &&
    nAns2[0].added_by === copier && nAns2[0].original_added_by === other, JSON.stringify(nAns2));

  // ---- Deleting the original poster's account nulls original_added_by (FK), copy otherwise intact ----
  const delRes = await api(A, 'POST', '/auth/delete-account', tok(other));
  const afterDel = (await pool.query(
    `SELECT cl.id, cl.url, cl.added_by, cl.original_added_by FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
      WHERE c.community_id=$1 AND cl.url='https://papers.test/leaf'`, [NC])).rows;
  check('delete original poster: original_added_by becomes NULL, link intact with copier as poster',
    delRes.status === 200 && afterDel.length === 1 && afterDel[0].original_added_by === null &&
    afterDel[0].added_by === copier && afterDel[0].url === 'https://papers.test/leaf',
    JSON.stringify({ delStatus: delRes.status, afterDel }));

  // ===================== TWO IDENTICAL TAGGED ANSWERS ON ONE EDGE =====================
  // concept_links has no uniqueness on (edge_id, url), so a question can carry two
  // identical answers. Each must keep only its own tags in the copy (the old
  // content-match join confused them). The copy must succeed.
  {
    const DUP = await mkCommunity('Dup Answers', 'curated');
    await addOwner(DUP, owner);
    const dq = await mkConceptBy(DUP, 'DupQ', owner); const de = await mkEdge(null, dq, [], { by: owner });
    // Two identical answers (same url/title/comment/date/publisher/poster).
    const opts = { title: 'Same paper', comment: 'Same comment', published: '2025-05-01', publisher: 'Same J' };
    const d1 = await mkLink(de, 'https://papers.test/dup', owner, opts);
    const d2 = await mkLink(de, 'https://papers.test/dup', owner, opts);
    // An answer tag group with two values; d1→A, d2→B.
    const dg = (await pool.query(`INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'AType','answer',false,true,0,$2) RETURNING id`, [DUP, owner])).rows[0].id;
    const vA = (await pool.query(`INSERT INTO tag_values (group_id,label,position) VALUES ($1,'A',0) RETURNING id`, [dg])).rows[0].id;
    const vB = (await pool.query(`INSERT INTO tag_values (group_id,label,position) VALUES ($1,'B',1) RETURNING id`, [dg])).rows[0].id;
    await pool.query('INSERT INTO link_tags (link_id,value_id,added_by) VALUES ($1,$2,$3)', [d1, vA, owner]);
    await pool.query('INSERT INTO link_tags (link_id,value_id,added_by) VALUES ($1,$2,$3)', [d2, vB, owner]);

    const dupCopy = await api(A, 'POST', `/communities/${DUP}/copy`, copierTok, { name: 'Copy of Dup ' + (ctr++), dryRun: false });
    if (dupCopy.data && dupCopy.data.community) created.communities.push(dupCopy.data.community.id);
    check('dup answers: copy succeeds', dupCopy.status === 201, JSON.stringify(dupCopy.data));

    if (dupCopy.status === 201) {
      const DC = dupCopy.data.community.id;
      const newLinks = (await pool.query(
        `SELECT cl.id FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
          WHERE c.community_id=$1 AND cl.url='https://papers.test/dup'`, [DC])).rows;
      // Per-link tag labels in the copy.
      const perLink = await Promise.all(newLinks.map((l) => pool.query(
        `SELECT tv.label FROM link_tags lt JOIN tag_values tv ON tv.id=lt.value_id WHERE lt.link_id=$1 ORDER BY tv.label`, [l.id])
        .then((r) => r.rows.map((x) => x.label)).catch(() => [])));
      const totalTags = (await pool.query(
        `SELECT COUNT(*)::int n FROM link_tags lt JOIN concept_links cl ON cl.id=lt.link_id JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id
          WHERE c.community_id=$1`, [DC])).rows[0].n;
      const labelSets = perLink.map((s) => s.join(',')).sort();
      check('dup answers: two answers copied, each carries exactly its own one tag ({A},{B}), 2 tags total',
        newLinks.length === 2 && totalTags === 2 && perLink.every((s) => s.length === 1) &&
        labelSets.length === 2 && labelSets[0] === 'A' && labelSets[1] === 'B',
        JSON.stringify({ perLink, totalTags }));
    }
  }

  // ===================== OPEN SOURCE, multi-parent =====================
  const OPN = await mkCommunity('Src Open', 'open');
  await addOwner(OPN, owner);
  const P1 = await mkConceptBy(OPN, 'ParentOne', owner); const Ep1 = await mkEdge(null, P1, [], { by: owner });
  const P2 = await mkConceptBy(OPN, 'ParentTwo', owner); const Ep2 = await mkEdge(null, P2, [], { by: owner });
  const Qq = await mkConceptBy(OPN, 'SharedQ', owner);
  const Eq1 = await mkEdge(P1, Qq, [P1], { by: owner });
  const Eq2 = await mkEdge(P2, Qq, [P2], { by: owner });
  // Open links (no published_on, no publisher) become curated answers.
  await mkLink(Eq1, 'https://papers.test/open1', owner, { title: 'Open paper 1' });
  await mkLink(Eq2, 'https://papers.test/open2', owner, { title: 'Open paper 2' });

  const openCopy = await api(A, 'POST', `/communities/${OPN}/copy`, copierTok, { name: 'Copy of Open ' + (ctr++), dryRun: false });
  if (openCopy.data && openCopy.data.community) created.communities.push(openCopy.data.community.id);
  const OC = openCopy.data.community.id;
  const sharedEdges = (await pool.query(`SELECT e.id,e.graph_path FROM edges e JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1 AND c.name='SharedQ'`, [OC])).rows;
  check('open copy: both placements of the shared question copied (one concept, two edges)', sharedEdges.length === 2, JSON.stringify(sharedEdges));
  const openAnswers = (await pool.query(`SELECT cl.published_on FROM concept_links cl JOIN edges e ON e.id=cl.edge_id JOIN concepts c ON c.id=e.child_id WHERE c.community_id=$1`, [OC])).rows;
  check('open copy: links became answers, undated (published_on null) allowed', openAnswers.length === 2 && openAnswers.every(a => a.published_on === null), JSON.stringify(openAnswers));
  const ocMode = (await pool.query('SELECT mode FROM communities WHERE id=$1', [OC])).rows[0].mode;
  check('open copy: result is curated', ocMode === 'curated', ocMode);

  // ===================== ERRORS =====================
  const guest = await api(A, 'POST', `/communities/${SRC}/copy`, null, { name: 'x' });
  check('401 for guest', guest.status === 401, JSON.stringify(guest));
  const notFound = await api(A, 'POST', `/communities/99999999/copy`, copierTok, { name: 'y' });
  check('404 unknown source', notFound.status === 404, JSON.stringify(notFound));
  const taken = await api(A, 'POST', `/communities/${SRC}/copy`, copierTok, { name: copyName });
  check('409 name_taken', taken.status === 409 && taken.data.code === 'name_taken', JSON.stringify(taken));

  // 429 after 10 copies: a fresh user, tiny source.
  const rlUser = await mkUser('rluser'); const rlTok = tok(rlUser);
  const TINY = await mkCommunity('Tiny', 'curated'); await addOwner(TINY, rlUser);
  const t1 = await mkConceptBy(TINY, 'Only', rlUser); await mkEdge(null, t1, [], { by: rlUser });
  let rl429 = null;
  for (let i = 0; i < 11; i++) {
    const r = await api(A, 'POST', `/communities/${TINY}/copy`, rlTok, { name: `RL copy ${Date.now()}-${i}`, dryRun: false });
    if (r.data && r.data.community) created.communities.push(r.data.community.id);
    if (i === 10) rl429 = r;
  }
  check('429 after 10 copies in the window', rl429 && rl429.status === 429 && rl429.data.code === 'rate_limited', JSON.stringify(rl429 && { s: rl429.status, d: rl429.data }));

  // 413 on backend B (maxEdges = 1).
  const tooLarge = await api(B, 'POST', `/communities/${SRC}/copy`, copierTok, { name: 'Too large ' + Date.now(), dryRun: false });
  check('413 too_large when over the edge cap', tooLarge.status === 413 && tooLarge.data.code === 'too_large', JSON.stringify(tooLarge));
}

async function cleanup() {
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
    const header = `# Phase 75c — Copying a community test results\n\nPassed: ${passed}, Failed: ${failed}\n\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-75c.md'), header + results.join('\n') + '\n');
    console.log(header + results.join('\n'));
    process.exit(failed > 0 ? 1 : 0);
  }
})();
