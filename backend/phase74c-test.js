// Phase 74c scripted API tests. Runs against a backend on PORT 5050 and the shared
// dev database. Creates throwaway curated/open communities + users, writes fixture
// files to a temp folder, exercises validation / first import / re-import / removal /
// permissions, verifies via SQL, then cleans up. Writes test-results-section-74c.md.
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:5050/api';
const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
});

const TMP = path.join(__dirname, 'tmp-74c-fixtures');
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
let commCounter = 0;
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (commCounter++) + '-' + Math.floor(Math.random() * 100000);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id`,
    [`${name} ${uniq}`, 'p74c-' + uniq, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0].id;
}
async function mkUser(username) {
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id`,
    [username + Date.now() + commCounter, username + Date.now() + commCounter + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0].id;
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
async function addOwner(communityId, userId) {
  await pool.query(`INSERT INTO community_owners (community_id, user_id, is_lead) VALUES ($1, $2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id = $1 AND is_lead)) ON CONFLICT DO NOTHING`, [communityId, userId]);
}

// Write a fixture to the temp folder and return the parsed object (mirrors the
// browser reading the file and POSTing the parsed JSON).
function fixture(nameSlug, obj) {
  if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(path.join(TMP, nameSlug + '.json'), JSON.stringify(obj, null, 2));
  return JSON.parse(fs.readFileSync(path.join(TMP, nameSlug + '.json'), 'utf8'));
}

async function sql(q, params) { return (await pool.query(q, params)).rows; }
async function conceptCount(cid) { return (await sql('SELECT COUNT(*)::int c FROM concepts WHERE community_id=$1', [cid]))[0].c; }
async function sourceCount(cid) { return (await sql('SELECT COUNT(*)::int c FROM import_sources WHERE community_id=$1', [cid]))[0].c; }
async function edgeByText(cid, text) {
  return (await sql(
    `SELECT e.id, e.parent_id, e.graph_path, e.child_id, e.deleted_at
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id=$1 AND c.name=$2`, [cid, text]))[0] || null;
}

async function run() {
  const owner = await mkUser('owner');
  const reader = await mkUser('reader');
  const ownerTok = tokenFor(owner);
  const readerTok = tokenFor(reader);

  // ===== (a) INVALID FILES — each 400 invalid_import, nothing changed =====
  {
    const cid = await mkCommunity('Invalid', 'curated');
    await addOwner(cid, owner);
    const base = (over) => ({
      format: 'orca-import/1',
      source: { key: 'test:invalid' },
      tag_groups: [],
      questions: over.questions,
      answers: over.answers || [],
    });

    const cases = [
      ['wrong format', { ...base({ questions: [{ id: 'q1', text: 'R', parent: null }] }), format: 'nope' }, (d) => /format/.test(JSON.stringify(d.invalid))],
      ['duplicate id', base({ questions: [{ id: 'q1', text: 'A', parent: null }, { id: 'q1', text: 'B', parent: null }] }), (d) => d.invalid.some((e) => /Duplicate question id/.test(e.reason) && e.id === 'q1')],
      ['missing parent', base({ questions: [{ id: 'q1', text: 'A', parent: 'ghost' }] }), (d) => d.invalid.some((e) => /missing parent/.test(e.reason) && e.id === 'q1')],
      ['cycle', base({ questions: [{ id: 'q1', text: 'A', parent: 'q2' }, { id: 'q2', text: 'B', parent: 'q1' }] }), (d) => d.invalid.some((e) => /cycle/.test(e.reason))],
      ['over-long text', base({ questions: [{ id: 'q1', text: 'x'.repeat(256), parent: null }] }), (d) => d.invalid.some((e) => /too long/.test(e.reason) && e.id === 'q1')],
      ['answer without published_on', base({ questions: [{ id: 'q1', text: 'A', parent: null }], answers: [{ id: 'a1', question: 'q1', url: 'https://ex.com/x', title: 'T' }] }), (d) => d.invalid.some((e) => /published_on/.test(e.reason) && e.id === 'a1')],
    ];
    for (const [label, body, matcher] of cases) {
      const f = fixture('invalid-' + label.replace(/\s+/g, '-'), body);
      const r = await api('POST', `/communities/${cid}/import`, ownerTok, { file: f, dryRun: true });
      check(`invalid: ${label} → 400 invalid_import with the right item`,
        r.status === 400 && r.data.code === 'invalid_import' && matcher(r.data), JSON.stringify(r.data));
    }
    check('invalid files changed nothing (no source, no concepts)', (await sourceCount(cid)) === 0 && (await conceptCount(cid)) === 0);
  }

  // ===== (b) FIRST IMPORT into an empty curated community =====
  {
    const cid = await mkCommunity('First', 'curated');
    await addOwner(cid, owner);
    const file = fixture('first', {
      format: 'orca-import/1',
      source: { key: 'test:first', name: 't', version: '1', generated_on: '2026-12-18' },
      tag_groups: [{
        key: 'kind', name: 'Kind', applies_to: 'both', multi: false, show_on_cards: true,
        values: [{ key: 'goal', label: 'Goal' }, { key: 'answered', label: 'Answered question' }],
      }],
      questions: [
        { id: 'q1', text: 'Root goal one', parent: null, tags: { kind: ['goal'] } },
        { id: 'q2', text: 'Child A', parent: 'q1', tags: { kind: ['answered'] } },
        { id: 'q3', text: 'Grandchild', parent: 'q2' },
      ],
      answers: [
        { id: 'a1', question: 'q2', url: 'https://arxiv.org/abs/1234.5678', title: 'Paper A', published_on: '2024-03-01', comment: 'Yes.', tags: { kind: ['answered'] } },
      ],
    });

    // Dry run first — must report the real counts and leave nothing behind.
    const dry = await api('POST', `/communities/${cid}/import`, ownerTok, { file, dryRun: true });
    check('(b) dry run counts newQuestions=3 newAnswers=1', dry.status === 200 && dry.data.counts.newQuestions === 3 && dry.data.counts.newAnswers === 1, JSON.stringify(dry.data && dry.data.counts));
    check('(b) dry run left no rows', (await sourceCount(cid)) === 0 && (await conceptCount(cid)) === 0);

    const real = await api('POST', `/communities/${cid}/import`, ownerTok, { file, dryRun: false });
    check('(b) real import same counts', real.status === 200 && real.data.counts.newQuestions === 3 && real.data.counts.newAnswers === 1, JSON.stringify(real.data && real.data.counts));

    check('(b) 3 concepts created', (await conceptCount(cid)) === 3);
    const q1 = await edgeByText(cid, 'Root goal one');
    const q2 = await edgeByText(cid, 'Child A');
    const q3 = await edgeByText(cid, 'Grandchild');
    check('(b) root edge graph_path {}', q1 && q1.parent_id === null && (q1.graph_path || []).length === 0, JSON.stringify(q1));
    check('(b) q2 graph_path = [q1]', q2 && q2.parent_id === q1.child_id && JSON.stringify(q2.graph_path) === JSON.stringify([q1.child_id]), JSON.stringify(q2));
    check('(b) q3 graph_path = [q1,q2]', q3 && q3.parent_id === q2.child_id && JSON.stringify(q3.graph_path) === JSON.stringify([q1.child_id, q2.child_id]), JSON.stringify(q3));
    const ans = await sql(`SELECT url, to_char(published_on,'YYYY-MM-DD') d FROM concept_links WHERE edge_id=$1`, [q2.id]);
    check('(b) answer on q2 with date', ans.length === 1 && ans[0].d === '2024-03-01', JSON.stringify(ans));
    const q1tags = await sql(`SELECT v.label FROM edge_tags et JOIN tag_values v ON v.id=et.value_id WHERE et.edge_id=$1`, [q1.id]);
    const q2tags = await sql(`SELECT v.label FROM edge_tags et JOIN tag_values v ON v.id=et.value_id WHERE et.edge_id=$1`, [q2.id]);
    const atags = await sql(`SELECT v.label FROM link_tags lt JOIN tag_values v ON v.id=lt.value_id WHERE lt.link_id=$1`, [ans.length ? (await sql('SELECT id FROM concept_links WHERE edge_id=$1', [q2.id]))[0].id : 0]);
    check('(b) q1 tagged Goal', q1tags.length === 1 && q1tags[0].label === 'Goal', JSON.stringify(q1tags));
    check('(b) q2 tagged Answered question', q2tags.length === 1 && q2tags[0].label === 'Answered question', JSON.stringify(q2tags));
    check('(b) answer tagged Answered question', atags.length === 1 && atags[0].label === 'Answered question', JSON.stringify(atags));
  }

  // ===== (c) RE-IMPORT of a changed file =====
  {
    const cid = await mkCommunity('Reimport', 'curated');
    await addOwner(cid, owner);
    const baseFile = fixture('reimport-base', {
      format: 'orca-import/1',
      source: { key: 'test:reimport' },
      tag_groups: [],
      questions: [
        { id: 'q1', text: 'R', parent: null },
        { id: 'q2', text: 'Q2 original', parent: 'q1' },
        { id: 'q3', text: 'Q3 original', parent: 'q1' },
        { id: 'q4', text: 'Q4', parent: 'q2' },
        { id: 'q5', text: 'Q5', parent: 'q1' },
        { id: 'q6', text: 'Q6', parent: 'q1' },
      ],
      answers: [],
    });
    const first = await api('POST', `/communities/${cid}/import`, ownerTok, { file: baseFile, dryRun: false });
    check('(c) base import 6 new', first.status === 200 && first.data.counts.newQuestions === 6, JSON.stringify(first.data && first.data.counts));

    // Owner edits in Orca: rename q2's concept, soft-delete q5's edge.
    const q2 = await edgeByText(cid, 'Q2 original');
    await pool.query('UPDATE concepts SET name=$1 WHERE id=$2', ['Q2 OWNER EDIT', q2.child_id]);
    const q5 = await edgeByText(cid, 'Q5');
    await pool.query('UPDATE edges SET deleted_at=CURRENT_TIMESTAMP, is_hidden=true, delete_batch_id=gen_random_uuid() WHERE id=$1', [q5.id]);

    const changed = fixture('reimport-changed', {
      format: 'orca-import/1',
      source: { key: 'test:reimport' },
      tag_groups: [],
      questions: [
        { id: 'q1', text: 'R', parent: null },
        { id: 'q2', text: 'Q2 changed by source', parent: 'q1' }, // conflict (renamed in Orca)
        { id: 'q3', text: 'Q3 RENAMED', parent: 'q1' },           // rename applied
        { id: 'q4', text: 'Q4', parent: 'q3' },                   // move applied (q2 → q3)
        { id: 'q5', text: 'Q5', parent: 'q1' },                   // kept (deleted in Orca, file unchanged — Phase 85a fix 1)
        // q6 omitted → notInSource
      ],
      answers: [],
    });

    const dry = await api('POST', `/communities/${cid}/import`, ownerTok, { file: changed, dryRun: true });
    const real = await api('POST', `/communities/${cid}/import`, ownerTok, { file: changed, dryRun: false });
    check('(c) dry and real counts agree', JSON.stringify(dry.data.counts) === JSON.stringify(real.data.counts), JSON.stringify({ dry: dry.data.counts, real: real.data.counts }));
    check('(c) renamed=1 moved=1', real.data.counts.renamed === 1 && real.data.counts.moved === 1, JSON.stringify(real.data.counts));

    check('(c) q3 renamed applied', !!(await edgeByText(cid, 'Q3 RENAMED')));
    const q3 = await edgeByText(cid, 'Q3 RENAMED');
    const q4 = await edgeByText(cid, 'Q4');
    check('(c) q4 moved under q3', q4 && q4.parent_id === q3.child_id && JSON.stringify(q4.graph_path) === JSON.stringify([q3.graph_path[0], q3.child_id]), JSON.stringify({ q4, q3 }));

    const confIds = (real.data.lists.conflicts || []).map((x) => x.id);
    check('(c) q2 (renamed in Orca) is a conflict', confIds.includes('q2'), JSON.stringify(real.data.lists.conflicts));
    check('(c) q2 keeps owner name', !!(await edgeByText(cid, 'Q2 OWNER EDIT')) && !(await edgeByText(cid, 'Q2 changed by source')));
    // Phase 85a (fix 1): q5 is unchanged in the file, so its Orca deletion is "kept",
    // not a conflict — and it is still not re-added.
    const keptIds = (real.data.lists.versionsKept || []).map((x) => x.id);
    check('(c) q5 (deleted in Orca, file unchanged) is kept and not re-added (fix 1)', keptIds.includes('q5') && !confIds.includes('q5') && (await edgeByText(cid, 'Q5')).deleted_at !== null, JSON.stringify({ confIds, keptIds }));

    const nis = real.data.lists.notInSource || [];
    const q6entry = nis.find((x) => x.id === 'q6');
    check('(c) q6 listed as notInSource, kept (removed=false)', !!q6entry && q6entry.removed === false, JSON.stringify(nis));
    const q6edgeBefore = await edgeByText(cid, 'Q6');
    check('(c) q6 still live before removal', q6edgeBefore && q6edgeBefore.deleted_at === null);

    // Now remove q6 via removeIds.
    const removeRun = await api('POST', `/communities/${cid}/import`, ownerTok, { file: changed, dryRun: false, removeIds: ['q6'] });
    const q6after = await edgeByText(cid, 'Q6');
    const q6listed = (removeRun.data.lists.notInSource || []).find((x) => x.id === 'q6');
    check('(c) q6 removed when id in removeIds', q6after && q6after.deleted_at !== null && q6listed && q6listed.removed === true, JSON.stringify(q6listed));
  }

  // ===== (e) MOVE REFRESHES DESCENDANT STATE (the fix) =====
  // 1: move an ancestor; a new child under a moved descendant must land at the
  // descendant's NEW path, and the descendant must not be reported as a conflict.
  {
    const cid = await mkCommunity('MoveRefresh1', 'curated');
    await addOwner(cid, owner);
    const base = fixture('moveref1-base', {
      format: 'orca-import/1', source: { key: 'test:moveref1' }, tag_groups: [],
      questions: [
        { id: 'a', text: 'MR1 A', parent: null },
        { id: 'b', text: 'MR1 B', parent: 'a' },
        { id: 'c', text: 'MR1 C', parent: 'b' },
      ],
      answers: [],
    });
    await api('POST', `/communities/${cid}/import`, ownerTok, { file: base, dryRun: false });

    const changed = fixture('moveref1-changed', {
      format: 'orca-import/1', source: { key: 'test:moveref1' }, tag_groups: [],
      questions: [
        { id: 'a', text: 'MR1 A', parent: null },
        { id: 'd', text: 'MR1 D', parent: null },     // new root
        { id: 'b', text: 'MR1 B', parent: 'd' },       // B moved under D (rewrites C too)
        { id: 'c', text: 'MR1 C', parent: 'b' },       // unchanged in source; path changes
        { id: 'e', text: 'MR1 E', parent: 'c' },       // new child under the moved descendant
      ],
      answers: [],
    });
    const real = await api('POST', `/communities/${cid}/import`, ownerTok, { file: changed, dryRun: false });

    const D = await edgeByText(cid, 'MR1 D');
    const B = await edgeByText(cid, 'MR1 B');
    const C = await edgeByText(cid, 'MR1 C');
    const E = await edgeByText(cid, 'MR1 E');
    const confIds = (real.data.lists.conflicts || []).map((x) => x.id);
    check('(e1) E graph_path = C current path + C concept id',
      !!E && !!C && JSON.stringify(E.graph_path) === JSON.stringify([...(C.graph_path || []), C.child_id]),
      JSON.stringify({ E: E && E.graph_path, C: C && C.graph_path, Cid: C && C.child_id }));
    check('(e1) C is not a conflict', !confIds.includes('c'), JSON.stringify(real.data.lists.conflicts));
    check('(e1) moved subtree (B, C, E) all start with D',
      !!D && [B, C, E].every((x) => x && (x.graph_path || [])[0] === D.child_id),
      JSON.stringify({ D: D && D.child_id, B: B && B.graph_path, C: C && C.graph_path, E: E && E.graph_path }));
  }

  // 2: as (e1), plus a second question F whose new parent is the moved descendant C.
  // F's new path must be computed from C's CURRENT path.
  {
    const cid = await mkCommunity('MoveRefresh2', 'curated');
    await addOwner(cid, owner);
    const base = fixture('moveref2-base', {
      format: 'orca-import/1', source: { key: 'test:moveref2' }, tag_groups: [],
      questions: [
        { id: 'a', text: 'MR2 A', parent: null },
        { id: 'b', text: 'MR2 B', parent: 'a' },
        { id: 'c', text: 'MR2 C', parent: 'b' },
        { id: 'f', text: 'MR2 F', parent: 'a' },
      ],
      answers: [],
    });
    await api('POST', `/communities/${cid}/import`, ownerTok, { file: base, dryRun: false });

    const changed = fixture('moveref2-changed', {
      format: 'orca-import/1', source: { key: 'test:moveref2' }, tag_groups: [],
      questions: [
        { id: 'a', text: 'MR2 A', parent: null },
        { id: 'd', text: 'MR2 D', parent: null },
        { id: 'b', text: 'MR2 B', parent: 'd' },   // moved under D (rewrites C)
        { id: 'c', text: 'MR2 C', parent: 'b' },
        { id: 'e', text: 'MR2 E', parent: 'c' },   // new under C
        { id: 'f', text: 'MR2 F', parent: 'c' },   // moved so its new parent is C
      ],
      answers: [],
    });
    const real = await api('POST', `/communities/${cid}/import`, ownerTok, { file: changed, dryRun: false });

    const C = await edgeByText(cid, 'MR2 C');
    const F = await edgeByText(cid, 'MR2 F');
    const confIds = (real.data.lists.conflicts || []).map((x) => x.id);
    check('(e2) F graph_path computed from C current path',
      !!F && !!C && JSON.stringify(F.graph_path) === JSON.stringify([...(C.graph_path || []), C.child_id]) && F.parent_id === C.child_id,
      JSON.stringify({ F: F && F.graph_path, C: C && C.graph_path, Cid: C && C.child_id }));
    check('(e2) neither C nor F is a conflict', !confIds.includes('c') && !confIds.includes('f'), JSON.stringify(real.data.lists.conflicts));
  }

  // ===== (d) PERMISSIONS =====
  {
    const cid = await mkCommunity('Perms', 'curated');
    await addOwner(cid, owner);
    const openCid = await mkCommunity('PermsOpen', 'open');
    await addOwner(openCid, owner); // owner of an OPEN community
    const otherCid = await mkCommunity('PermsOther', 'curated'); // owner is NOT an owner here

    const file = fixture('perms', {
      format: 'orca-import/1', source: { key: 'test:perms' }, tag_groups: [],
      questions: [{ id: 'q1', text: 'R', parent: null }], answers: [],
    });

    const asOwner = await api('POST', `/communities/${cid}/import`, ownerTok, { file, dryRun: true });
    check('(d) owner → 200', asOwner.status === 200, JSON.stringify(asOwner.data));
    const asReader = await api('POST', `/communities/${cid}/import`, readerTok, { file, dryRun: true });
    check('(d) reader → 403 curated_owner_only', asReader.status === 403 && asReader.data.code === 'curated_owner_only', JSON.stringify(asReader.data));
    const asGuest = await api('POST', `/communities/${cid}/import`, null, { file, dryRun: true });
    check('(d) guest → 401', asGuest.status === 401, JSON.stringify(asGuest.data));
    const asOpen = await api('POST', `/communities/${openCid}/import`, ownerTok, { file, dryRun: true });
    check('(d) open community → 403 curated_only', asOpen.status === 403 && asOpen.data.code === 'curated_only', JSON.stringify(asOpen.data));
    const asOther = await api('POST', `/communities/${otherCid}/import`, ownerTok, { file, dryRun: true });
    check('(d) owner of a different community → 403 curated_owner_only', asOther.status === 403 && asOther.data.code === 'curated_owner_only', JSON.stringify(asOther.data));
  }

  const sbNote = process.env.GOOGLE_SAFE_BROWSING_API_KEY
    ? 'Safe Browsing key configured: URLs are checked in a batch; unsafe URLs would be skipped and listed.'
    : 'No GOOGLE_SAFE_BROWSING_API_KEY locally: checkUrls() fails open (returns an empty unsafe set), so no URL is skipped — the skip path is exercised by the code branch, not by a live rejection.';
  results.push('', '## Safe Browsing', sbNote);

  fs.writeFileSync('test-results-section-74c.md', `# Phase 74c API test results\n\nPassed: ${passed} / ${passed + failed}\n\n` + results.join('\n') + '\n');
  console.log(`\nPhase 74c: ${passed} passed, ${failed} failed. See test-results-section-74c.md`);
}

async function cleanup() {
  for (const cid of created.communities) {
    // import_sources / tag_groups cascade from the community; concepts need manual
    // removal (no ON DELETE CASCADE on concepts.community_id in this DB).
    await pool.query('DELETE FROM import_sources WHERE community_id=$1', [cid]).catch(() => {});
    await pool.query('DELETE FROM tag_groups WHERE community_id=$1', [cid]).catch(() => {});
    await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch((e) => console.error('cleanup concepts', e.message));
    await pool.query('DELETE FROM community_owners WHERE community_id=$1', [cid]).catch(() => {});
    await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch((e) => console.error('cleanup community', e.message));
  }
  for (const uid of created.users) {
    await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch((e) => console.error('cleanup user', e.message));
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
}

run().catch((e) => { console.error(e); results.push('- [ ] FATAL: ' + e.message); fs.writeFileSync('test-results-section-74c.md', results.join('\n')); })
  .finally(async () => { await cleanup(); await pool.end(); process.exit(failed > 0 ? 1 : 0); });
