// Graph-view edge-cap tests — the December 2026 raise of GRAPH_EDGE_CAP from
// 2000 to 10000, plus the new totalQuestions field when the cap is hit.
//
// In the style of phase81-test.js: self-starting — it spawns its OWN backend on
// PORT 5096 and drives GET /api/concepts/graph as a guest over HTTP; it also
// calls getGraph in-process (patching the shared pool's query) to prove the
// query count does not grow with graph size. It builds large throwaway open and
// curated communities directly in SQL (bulk unnest inserts — the generate_series
// approach, but with per-node graph_path control), checks everything, and then
// deletes every row it created even on failure. Read-only against the largest
// existing curated community.
//
// It REFUSES to run if DATABASE_URL is set, so it can never touch production.
//
// Re-run: node graph-view-limit-test.js   (it spawns its own server on 5096)
require('dotenv').config();

if (process.env.DATABASE_URL) {
  console.error('REFUSING TO RUN: DATABASE_URL is set. This test is local-only.');
  process.exit(1);
}

const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const PORT = 5096;
const BASE = `http://127.0.0.1:${PORT}/api`;
const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
});

const results = [];
const timings = [];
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
async function getGraphApi(cid, rootConceptId) {
  const q = rootConceptId ? `?communityId=${cid}&rootConceptId=${rootConceptId}` : `?communityId=${cid}`;
  const t0 = Date.now();
  const r = await api('GET', '/concepts/graph' + q, null);
  const ms = Date.now() - t0;
  return { ...r, ms, bytes: Buffer.byteLength(JSON.stringify(r.data || {})) };
}

const created = { communities: [] };
let ctr = 0;
const uniq = () => `${Date.now()}-${ctr++}`;
let attrId;

async function mkCommunity(name, mode) {
  const u = uniq();
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${u}`, 'gvlt-' + u, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}

// ── Build a single-root tree in SQL. breadths = children per level after the
//    root (so [7,7,7,8] => root + 4 levels = depth 5). Three bulk inserts total.
//    Returns { rootConceptId, rootEdgeId, total, deepestEdgeIds, dates }.
async function buildTree(cid, breadths, { papers } = { papers: false }) {
  // 1. node list with parent keys (key 0 is the root)
  const nodes = [{ key: 0, parentKey: null }];
  let frontier = [0];
  let nextKey = 1;
  for (const b of breadths) {
    const nextFrontier = [];
    for (const pk of frontier) {
      for (let j = 0; j < b; j++) { const k = nextKey++; nodes.push({ key: k, parentKey: pk }); nextFrontier.push(k); }
    }
    frontier = nextFrontier;
  }
  const deepest = frontier;

  // 2. concepts (unique name per community)
  const names = nodes.map((n) => `q${n.key}`);
  const cres = await pool.query(
    `INSERT INTO concepts (name, community_id, created_by)
       SELECT n, $2, NULL FROM unnest($1::text[]) AS n
     RETURNING id, name`,
    [names, cid]
  );
  const keyToConcept = new Map();
  for (const row of cres.rows) keyToConcept.set(parseInt(row.name.slice(1), 10), row.id);

  // 3. edges — graph_path is root-to-parent inclusive (ancestor concept ids)
  const parentOf = new Map(nodes.map((n) => [n.key, n.parentKey]));
  const ownPath = (key) => {
    const chain = [];
    let p = parentOf.get(key);
    while (p !== null && p !== undefined) { chain.push(keyToConcept.get(p)); p = parentOf.get(p); }
    return chain.reverse();
  };
  const pArr = [], cArr = [], gpArr = [];
  for (const n of nodes) {
    cArr.push(keyToConcept.get(n.key));
    pArr.push(n.parentKey === null ? null : keyToConcept.get(n.parentKey));
    gpArr.push('{' + ownPath(n.key).join(',') + '}');
  }
  const eres = await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, is_hidden, deleted_at)
       SELECT p, c, gp::int[], $4, false, NULL
       FROM unnest($1::int[], $2::int[], $3::text[]) AS t(p, c, gp)
     RETURNING id, child_id`,
    [pArr, cArr, gpArr, attrId]
  );
  const conceptToEdge = new Map();
  for (const row of eres.rows) conceptToEdge.set(row.child_id, row.id);
  const keyToEdge = (key) => conceptToEdge.get(keyToConcept.get(key));

  const rootConceptId = keyToConcept.get(0);
  const rootEdgeId = keyToEdge(0);
  const deepestEdgeIds = deepest.map(keyToEdge);

  // 4. papers on the deepest questions (one distinct URL each, increasing dates)
  const dates = [];
  if (papers) {
    const base = Date.parse('2020-01-01T00:00:00Z');
    const eArr = [], uArr = [], tArr = [], dArr = [];
    deepest.forEach((k, i) => {
      const d = new Date(base + i * 86400000).toISOString().slice(0, 10);
      dates.push(d);
      eArr.push(keyToEdge(k));
      uArr.push(`http://example.com/${cid}/paper-${k}`);
      tArr.push(`Paper ${k}`);
      dArr.push(d);
    });
    // chunk to stay well under any parameter ceiling
    const CH = 2000;
    for (let i = 0; i < eArr.length; i += CH) {
      await pool.query(
        `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by, legal_hold)
           SELECT e, u, t, 'ans', d::date, 'Venue', NULL, false
           FROM unnest($1::int[], $2::text[], $3::text[], $4::text[]) AS x(e, u, t, d)`,
        [eArr.slice(i, i + CH), uArr.slice(i, i + CH), tArr.slice(i, i + CH), dArr.slice(i, i + CH)]
      );
    }
  }

  return { rootConceptId, rootEdgeId, total: nodes.length, deepest, deepestEdgeIds, keyToConcept, keyToEdge, dates };
}

// A hidden question and a soft-deleted question directly under a root.
async function addHiddenAndDeleted(cid, rootConceptId) {
  const u = uniq();
  const h = await pool.query(`INSERT INTO concepts (name, community_id) VALUES ($1,$2) RETURNING id`, [`hidden-${u}`, cid]);
  const d = await pool.query(`INSERT INTO concepts (name, community_id) VALUES ($1,$2) RETURNING id`, [`deleted-${u}`, cid]);
  await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, is_hidden)
     VALUES ($1,$2,$3,$4,true)`,
    [rootConceptId, h.rows[0].id, '{' + rootConceptId + '}', attrId]
  );
  await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, is_hidden, deleted_at)
     VALUES ($1,$2,$3,$4,true, now())`,
    [rootConceptId, d.rows[0].id, '{' + rootConceptId + '}', attrId]
  );
  return { hiddenConceptId: h.rows[0].id, deletedConceptId: d.rows[0].id };
}

// A second small root in the same community.
async function addSecondRoot(cid, childCount) {
  const u = uniq();
  const r = await pool.query(`INSERT INTO concepts (name, community_id) VALUES ($1,$2) RETURNING id`, [`root2-${u}`, cid]);
  const rc = r.rows[0].id;
  await pool.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, is_hidden) VALUES (NULL,$1,'{}',$2,false)`,
    [rc, attrId]
  );
  for (let i = 0; i < childCount; i++) {
    const c = await pool.query(`INSERT INTO concepts (name, community_id) VALUES ($1,$2) RETURNING id`, [`root2c-${u}-${i}`, cid]);
    await pool.query(
      `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, is_hidden) VALUES ($1,$2,$3,$4,false)`,
      [rc, c.rows[0].id, '{' + rc + '}', attrId]
    );
  }
  return { rootConceptId: rc, total: 1 + childCount };
}

// ── childCount must equal the number of children each row actually has in the
//    response (step 1).
function childCountsConsistent(nodes) {
  const byParent = new Map();
  for (const n of nodes) {
    if (n.parentEdgeId != null) byParent.set(n.parentEdgeId, (byParent.get(n.parentEdgeId) || 0) + 1);
  }
  return nodes.every((n) => n.childCount === (byParent.get(n.edgeId) || 0));
}
// Every non-root node has a parentEdgeId that is present in the response.
function noOrphans(nodes) {
  const ids = new Set(nodes.map((n) => n.edgeId));
  return nodes.every((n) => (n.graphPath || []).length === 0 ? n.parentEdgeId == null : (n.parentEdgeId != null && ids.has(n.parentEdgeId)));
}

let serverProc;
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}
function startServer(port) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['src/server.js'], {
      cwd: __dirname,
      env: { ...process.env, PORT: String(port), NODE_ENV: 'development' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const onData = (d) => { out += d.toString(); if (out.includes('Server is running on port')) resolve({ proc }); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (d) => { out += d.toString(); });
    setTimeout(() => resolve({ proc }), 8000);
    proc.on('error', reject);
  });
}

(async () => {
  try {
    attrId = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id;
    if (!(await portFree(PORT))) throw new Error(`port ${PORT} busy`);
    const started = await startServer(PORT);
    serverProc = started.proc;
    await new Promise((r) => setTimeout(r, 500));

    // ================================================================
    // STEP 1 — open + curated communities, > 2000 questions over 5
    //          levels, papers on the deepest; not truncated.
    // ================================================================
    const breadths1 = [7, 7, 7, 8]; // root + 4 levels; 1+7+49+343+2744 = 3144
    for (const mode of ['open', 'curated']) {
      const comm = await mkCommunity('GVLimit S1 ' + mode, mode);
      const tree = await buildTree(comm.id, breadths1, { papers: true });
      check(`S1/${mode}: tree built with 5 levels and >2000 questions`, tree.total === 3144, `total=${tree.total}`);
      // a legal-held link on a visible deepest edge — must never be counted
      await pool.query(
        `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, legal_hold)
         VALUES ($1,$2,'held','x','2024-01-01','Venue',true)`,
        [tree.deepestEdgeIds[0], `http://example.com/${comm.id}/HELD`]
      );
      // hidden + deleted questions under the root — must never appear
      const hd = await addHiddenAndDeleted(comm.id, tree.rootConceptId);

      const whole = await getGraphApi(comm.id);
      check(`S1/${mode}: graph 200`, whole.status === 200, JSON.stringify(whole.data).slice(0, 200));
      const nodes = whole.data.nodes || [];
      check(`S1/${mode}: every question comes back (nodes = total)`, nodes.length === tree.total, `nodes=${nodes.length} total=${tree.total}`);
      check(`S1/${mode}: truncated is false`, whole.data.truncated === false);
      check(`S1/${mode}: no totalQuestions when not truncated`, !('totalQuestions' in whole.data));

      const rootNode = nodes.find((n) => n.conceptId === tree.rootConceptId);
      const nullParents = nodes.filter((n) => n.parentEdgeId == null);
      check(`S1/${mode}: exactly one node (the top) has no parentEdgeId`, nullParents.length === 1 && nullParents[0].conceptId === tree.rootConceptId);
      check(`S1/${mode}: every other node has a parentEdgeId present in the response`, noOrphans(nodes));
      check(`S1/${mode}: every row's childCount equals its children in the response`, childCountsConsistent(nodes));

      // hidden + deleted stay out
      const conceptIds = new Set(nodes.map((n) => n.conceptId));
      check(`S1/${mode}: the hidden and deleted questions stay out`, !conceptIds.has(hd.hiddenConceptId) && !conceptIds.has(hd.deletedConceptId));

      // top descendantLinkCount == community page's, and legal-held excluded
      const roots = await api('GET', `/concepts/root?communityId=${comm.id}`, null);
      const rootRow = roots.data.concepts.find((c) => c.id === tree.rootConceptId);
      const deepestCount = tree.deepest.length; // 2744 distinct non-held URLs
      check(`S1/${mode}: top descendantLinkCount matches the root endpoint`, rootNode.descendantLinkCount === rootRow.descendantLinkCount, `graph=${rootNode.descendantLinkCount} root=${rootRow.descendantLinkCount}`);
      check(`S1/${mode}: top descendantLinkCount excludes the legal-held link`, rootNode.descendantLinkCount === deepestCount, `got=${rootNode.descendantLinkCount} expected=${deepestCount}`);

      if (mode === 'curated') {
        const expectedMax = tree.dates.reduce((a, b) => (a >= b ? a : b));
        check('S1/curated: top sortDate matches the root endpoint and is the newest deepest paper', rootNode.sortDate === rootRow.sortDate && rootNode.sortDate === expectedMax, `graph=${rootNode.sortDate} root=${rootRow.sortDate} expected=${expectedMax}`);
      }

      // same with and without rootConceptId
      const scoped = await getGraphApi(comm.id, tree.rootConceptId);
      const a = new Set(nodes.map((n) => n.edgeId));
      const b = new Set((scoped.data.nodes || []).map((n) => n.edgeId));
      const sameSet = a.size === b.size && [...a].every((x) => b.has(x));
      check(`S1/${mode}: result is the same with and without rootConceptId`, scoped.status === 200 && scoped.data.truncated === false && sameSet, `with=${b.size} without=${a.size}`);

      timings.push(`${mode} ~3,000 (returned ${nodes.length}): ${whole.ms} ms, ${(whole.bytes / 1024).toFixed(0)} KB`);
    }

    // ================================================================
    // STEP 2 — grow one past 10,000; exactly 10,000 come back, truncated,
    //          totalQuestions is the true total, scope honours rootConceptId.
    // ================================================================
    const big = await mkCommunity('GVLimit S2 big', 'curated');
    const bigTree = await buildTree(big.id, [10, 10, 10, 10], { papers: false }); // 1+10+100+1000+10000 = 11111
    check('S2: big tree total is 11111', bigTree.total === 11111, `total=${bigTree.total}`);
    const second = await addSecondRoot(big.id, 4); // +5
    const hdBig = await addHiddenAndDeleted(big.id, bigTree.rootConceptId); // not counted
    const visibleTotal = bigTree.total + second.total; // 11116

    const bigWhole = await getGraphApi(big.id);
    check('S2: exactly 10,000 nodes come back', (bigWhole.data.nodes || []).length === 10000, `nodes=${(bigWhole.data.nodes || []).length}`);
    check('S2: truncated is true', bigWhole.data.truncated === true);
    check('S2: totalQuestions is the true total, excluding the hidden and deleted', bigWhole.data.totalQuestions === visibleTotal, `got=${bigWhole.data.totalQuestions} expected=${visibleTotal}`);
    check('S2: no question comes back without its parent', noOrphans(bigWhole.data.nodes || []));
    {
      const ids = new Set((bigWhole.data.nodes || []).map((n) => n.conceptId));
      check('S2: the hidden and deleted questions stay out of the capped graph', !ids.has(hdBig.hiddenConceptId) && !ids.has(hdBig.deletedConceptId));
    }

    const bigScoped = await getGraphApi(big.id, bigTree.rootConceptId);
    check('S2: rootConceptId scope still returns 10,000, truncated', (bigScoped.data.nodes || []).length === 10000 && bigScoped.data.truncated === true);
    check('S2: rootConceptId scope totalQuestions excludes the second top question', bigScoped.data.totalQuestions === bigTree.total, `got=${bigScoped.data.totalQuestions} expected=${bigTree.total}`);
    timings.push(`curated ~10,000 (returned 10,000 of ${visibleTotal}): ${bigWhole.ms} ms, ${(bigWhole.bytes / 1024).toFixed(0)} KB`);

    // ================================================================
    // STEP 3 — the query count does not grow with graph size (in-process,
    //          patching the shared pool so the controller's queries count).
    // ================================================================
    {
      const cpool = require('./src/config/database');
      const orig = cpool.query.bind(cpool);
      let qcount = 0;
      cpool.query = (...args) => { qcount++; return orig(...args); };
      const controller = require('./src/controllers/conceptsController');
      const callGraph = (query) => new Promise((resolve) => {
        const res = { status(c) { this._s = c; return this; }, json(p) { resolve({ status: this._s || 200, data: p }); } };
        controller.getGraph({ query, user: null }, res);
      });

      const small = await mkCommunity('GVLimit S3 small', 'curated');
      const smallTree = await buildTree(small.id, [3, 3, 3, 3], { papers: true }); // 1+3+9+27+81 = 121

      qcount = 0; const rSmall = await callGraph({ communityId: String(small.id) }); const qSmall = qcount;
      // reuse the curated step-1 community (~3144) for the large, non-truncated case
      const curatedS1 = created.communities.find((id, i) => i === 1); // second created community is curated S1
      qcount = 0; const rLarge = await callGraph({ communityId: String(curatedS1) }); const qLarge = qcount;

      check('S3: both in-process calls succeeded and are non-truncated', rSmall.status === 200 && rLarge.status === 200 && !rSmall.data.truncated && !rLarge.data.truncated);
      check('S3: query count is identical for a 121-node and a 3,144-node curated graph', qSmall === qLarge && qSmall > 0, `small=${qSmall} large=${qLarge}`);
      timings.push(`query count (curated, non-truncated): ${qSmall} queries at 121 nodes == ${qLarge} queries at 3,144 nodes`);

      cpool.query = orig;
    }

    // ================================================================
    // STEP 5 — read-only: largest existing curated community.
    // ================================================================
    {
      const biggest = await pool.query(
        `SELECT c.community_id AS cid, COUNT(*)::int AS n
           FROM edges e JOIN concepts c ON c.id = e.child_id
           JOIN communities cm ON cm.id = c.community_id
          WHERE cm.mode = 'curated' AND e.is_hidden = false AND e.deleted_at IS NULL
            AND c.community_id <> ALL($1::int[])
          GROUP BY c.community_id ORDER BY n DESC LIMIT 1`,
        [created.communities.length ? created.communities : [-1]]
      );
      if (biggest.rows.length === 0) {
        check('S5: an existing curated community was found', false, 'none present locally');
      } else {
        const cid = biggest.rows[0].cid;
        const sqlCount = biggest.rows[0].n;
        const g = await getGraphApi(cid);
        const n = (g.data.nodes || []).length;
        if (g.data.truncated) {
          check('S5: truncated — nodes = 10,000 and totalQuestions = direct SQL count', n === 10000 && g.data.totalQuestions === sqlCount, `nodes=${n} total=${g.data.totalQuestions} sql=${sqlCount}`);
        } else {
          check('S5: graph question count equals the direct SQL count', n === sqlCount, `nodes=${n} sql=${sqlCount}`);
        }
        // top question's paper count: graph vs community page, for the largest root
        const roots = await api('GET', `/concepts/root?communityId=${cid}`, null);
        const topRoot = (roots.data.concepts || []).slice().sort((a, b) => (b.descendantLinkCount || 0) - (a.descendantLinkCount || 0))[0];
        if (topRoot) {
          const gRoot = (g.data.nodes || []).find((x) => x.conceptId === topRoot.id);
          if (gRoot) {
            check("S5: top question's paper count matches between graph view and community page", gRoot.descendantLinkCount === topRoot.descendantLinkCount, `graph=${gRoot.descendantLinkCount} page=${topRoot.descendantLinkCount}`);
          } else {
            check('S5: the top root is present in the (non-truncated) graph', g.data.truncated === true, 'top root beyond the cap — expected only if truncated');
          }
        }
        timings.push(`existing curated community id=${cid}: ${n} of ${sqlCount} questions, ${g.ms} ms, ${(g.bytes / 1024).toFixed(0)} KB`);
      }
    }

  } catch (err) {
    check('test harness ran without throwing', false, err.stack || err.message);
  } finally {
    // ── cleanup (always) ──
    try {
      for (const cid of created.communities) {
        await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
        await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
      }
      // confirm nothing is left
      let leftover = 0;
      for (const cid of created.communities) {
        const r = await pool.query('SELECT (SELECT COUNT(*) FROM communities WHERE id=$1) + (SELECT COUNT(*) FROM concepts WHERE community_id=$1) AS n', [cid]);
        leftover += parseInt(r.rows[0].n, 10);
      }
      check('cleanup: every created community and its rows are gone', leftover === 0, `leftover rows=${leftover}`);
    } catch (e) {
      check('cleanup ran without throwing', false, e.message);
    }
    try { if (serverProc) serverProc.kill(); } catch (_) {}
    await pool.end();
    const report = `# Graph-view edge-cap test results\n\n${passed} passed, ${failed} failed.\n\n## Checks\n${results.join('\n')}\n\n## Timings & sizes\n${timings.map((t) => '- ' + t).join('\n')}\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-graph-view-limit.md'), report);
    console.log(`\n${passed} passed, ${failed} failed. Report: test-results-graph-view-limit.md`);
    console.log(timings.join('\n'));
    process.exit(failed ? 1 : 0);
  }
})();
