// Phase 80b scripted tests — the email-update digests, the email, the scheduled
// sender, and one-click unsubscribe. NOTHING is ever sent to Resend: every send goes
// through an injected stub (or preview mode). Builds throwaway users/communities on
// the shared dev database, exercises every rule in PHASE_80_EMAIL_UPDATES.md, verifies
// via SQL and against buildUpdateEmail directly, then cleans up. Spawns its own server
// on PORT 5085 for the few HTTP checks (the stop routes + a login-rejection check).
//
// Re-run:  node phase80b-test.js      (it starts and stops its own server)
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const conceptsController = require('./src/controllers/conceptsController');
const votesController = require('./src/controllers/votesController');
const tagsController = require('./src/controllers/tagsController');
const changeHistory = require('./src/utils/changeHistory');
const changeDigest = require('./src/utils/changeDigest');
const updateSender = require('./src/utils/updateSender');
const updateEmail = require('./src/utils/updateEmail');
const emailStopToken = require('./src/utils/emailStopToken');

const PORT = 5085;
const BASE = `http://localhost:${PORT}/api`;
const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}

// ── infra ──
const created = { communities: [], users: [] };
let ctr = 0;
let ATTR = null;
async function attr() { if (ATTR == null) ATTR = (await pool.query("SELECT id FROM attributes WHERE name='question'")).rows[0].id; return ATTR; }
async function mkUser(u0, verified = true) {
  const u = u0 + Date.now() + (ctr++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id, email_verified_at)
     VALUES ($1,$2,'x',$3,${verified ? 'now()' : 'NULL'}) RETURNING id`,
    [u, u + '@t.local', '0000-0000-0000-' + String(1000 + Math.floor(Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id); return r.rows[0].id;
}
function tokenFor(id) { return jwt.sign({ userId: id }, process.env.JWT_SECRET); }
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query('INSERT INTO communities (name, slug, mode, created_by) VALUES ($1,$2,$3,NULL) RETURNING id, slug', [`${name} ${uniq}`, 'p80b-' + uniq, mode]);
  created.communities.push(r.rows[0].id); return r.rows[0];
}
async function addOwner(cid, uid) { await pool.query('INSERT INTO community_owners (community_id,user_id,is_lead) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [cid, uid]); }
async function insQ(cid, owner, a, name, parentFullPath) {
  const conceptId = (await pool.query('INSERT INTO concepts (name,created_by,community_id) VALUES ($1,$2,$3) RETURNING id', [name, owner, cid])).rows[0].id;
  const root = parentFullPath.length === 0;
  const edgeId = (await pool.query('INSERT INTO edges (parent_id,child_id,graph_path,attribute_id,created_by) VALUES ($1,$2,$3::int[],$4,$5) RETURNING id',
    [root ? null : parentFullPath[parentFullPath.length - 1], conceptId, '{' + parentFullPath.join(',') + '}', a, owner])).rows[0].id;
  return { conceptId, edgeId, fullPath: [...parentFullPath, conceptId] };
}
async function insA(edgeId, owner, o) {
  return (await pool.query(
    `INSERT INTO concept_links (edge_id,url,title,comment,published_on,publisher,added_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [edgeId, o.url, o.title, o.comment, o.publishedOn, o.publisher, owner]
  )).rows[0].id;
}
function mockRes() { return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } }; }
async function call(fn, { params = {}, body = {}, query = {}, userId }) {
  const req = { params, body, query, user: userId ? { userId } : undefined };
  const res = mockRes(); await fn(req, res);
  if (res.statusCode >= 400) throw new Error(`${fn.name} ${res.statusCode} ${JSON.stringify(res.body)}`);
  return res.body;
}
async function writeBaseline(cid) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); await changeHistory.writeBaseline(client, { communityId: cid, userId: null, source: 'baseline', action: 'baseline' }); await client.query('COMMIT'); }
  finally { client.release(); }
}
async function backdate(cid, ts) {
  const b = (await pool.query("SELECT id FROM change_batches WHERE community_id=$1 AND source IN ('user','import') ORDER BY id DESC LIMIT 1", [cid])).rows[0];
  await pool.query('UPDATE change_events SET created_at=$1 WHERE batch_id=$2', [ts, b.id]);
  await pool.query('UPDATE change_batches SET created_at=$1 WHERE id=$2', [ts, b.id]);
  return b.id;
}
async function backdateBaseline(cid, ts) {
  await pool.query("UPDATE change_events SET created_at=$1 WHERE batch_id IN (SELECT id FROM change_batches WHERE community_id=$2 AND source='baseline')", [ts, cid]);
  await pool.query("UPDATE change_batches SET created_at=$1 WHERE community_id=$2 AND source='baseline'", [ts, cid]);
}
const sentThrough = async (id) => (await pool.query('SELECT sent_through FROM update_follows WHERE id=$1', [id])).rows[0]?.sent_through;
async function mkFollow(uid, cid, edgeId, freq, sentThroughTs) {
  const r = await pool.query('INSERT INTO update_follows (user_id,community_id,edge_id,frequency,sent_through) VALUES ($1,$2,$3,$4,$5) RETURNING id', [uid, cid, edgeId, freq, sentThroughTs]);
  return r.rows[0].id;
}

// A send stub with idempotency dedup (as Resend behaves). Tracks real sends.
function makeStub() {
  const seen = new Map();
  const stub = {
    emails: [], realSends: 0, attempts: 0,
    async send(args) {
      stub.attempts++;
      if (args.idempotencyKey && seen.has(args.idempotencyKey)) return { ...seen.get(args.idempotencyKey), deduped: true };
      stub.realSends++;
      stub.emails.push(args);
      const res = { success: true, id: 'stub-' + stub.realSends };
      if (args.idempotencyKey) seen.set(args.idempotencyKey, res);
      return res;
    },
  };
  return stub;
}
async function run(now, userIds, stub, extra = {}) {
  return updateSender.runOnce(now, {
    pool, baseUrl: 'http://test.local', perDay: extra.perDay != null ? extra.perDay : 1000,
    previewDir: null, sleep: () => Promise.resolve(), logger: { warn() {}, error() {}, log() {} },
    sendEmail: stub ? (a) => stub.send(a) : undefined, userIds, ...extra,
  });
}

// ── spawn server for HTTP checks ──
let serverProc = null;
async function startServer() {
  serverProc = spawn(process.execPath, ['src/server.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT), UPDATE_EMAILS_ENABLED: 'false' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://localhost:${PORT}/health`); if (r.ok) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start on ' + PORT);
}

(async () => {
  const a = await attr();
  const Mon = updateSender.mondayUTC(new Date(Date.UTC(2027, 0, 6, 14, 0, 0))); // a fixed week
  const W = Mon;                                   // this week's Monday 00:00 UTC
  const now = new Date(Date.UTC(2027, 0, 6, 14, 0, 0)); // Wed 14:00 UTC (weekly+daily both due after 13:00)
  try {
    await startServer();

    // ════════════════════════════════════════════════════════════════════════
    // 1) SCOPED DIGEST — move into, out of and within the scope question.
    //    Hand-authored (baseline + one move batch) so the three move directions
    //    are exact; verified against buildDigest with and without scopeEdgeId.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s1', true);
      const c = await mkCommunity('S1 Scoped', 'curated'); await addOwner(c.id, owner);
      const R = await insQ(c.id, owner, a, 'S1 root', []);
      const G = await insQ(c.id, owner, a, 'S1 goal G (scope)', R.fullPath);
      const H = await insQ(c.id, owner, a, 'S1 goal H', R.fullPath);
      const B = await insQ(c.id, owner, a, 'S1 B under G', G.fullPath);            // intermediate under G
      const Hsub = await insQ(c.id, owner, a, 'S1 Hsub under H', H.fullPath);      // intermediate under H
      // Questions placed at their FINAL (live) positions; baseline records old places.
      const Qin = await insQ(c.id, owner, a, 'S1 Qin (moved into G)', G.fullPath);         // final under G; was under H
      const Qout = await insQ(c.id, owner, a, 'S1 Qout (moved out of G)', H.fullPath);     // final under H; was under G
      const Qwithin = await insQ(c.id, owner, a, 'S1 Qwithin (moved within G)', B.fullPath); // final under B; was under G
      const Qoutside = await insQ(c.id, owner, a, 'S1 Qoutside (moved, all outside G)', Hsub.fullPath); // final under Hsub; was under H

      const T0 = new Date(now.getTime() - 20 * 86400000);
      const T1 = new Date(now.getTime() - 5 * 86400000);
      const addEvent = async (batchId, ev) => pool.query(
        `INSERT INTO change_events (batch_id,community_id,kind,concept_id,edge_id,path,before,after,created_at)
         VALUES ($1,$2,$3,$4,$5,$6::int[],$7,$8,$9)`,
        [batchId, c.id, ev.kind, ev.conceptId ?? null, ev.edgeId ?? null, '{' + (ev.path || []).join(',') + '}',
          ev.before ? JSON.stringify(ev.before) : null, ev.after ? JSON.stringify(ev.after) : null, ev.createdAt]
      );
      // Baseline batch: every node at its OLD place.
      const bBatch = (await pool.query("INSERT INTO change_batches (community_id,user_id,source,action,created_at) VALUES ($1,NULL,'baseline','baseline',$2) RETURNING id", [c.id, T0])).rows[0].id;
      const added = async (node, pathIds, name) => addEvent(bBatch, { kind: 'question_added', conceptId: node.conceptId, edgeId: node.edgeId, path: pathIds, after: { text: name, tags: [], raisedBy: [], addedAt: T0.toISOString() }, createdAt: T0 });
      await added(R, [R.conceptId], 'S1 root');
      await added(G, [R.conceptId, G.conceptId], 'S1 goal G (scope)');
      await added(H, [R.conceptId, H.conceptId], 'S1 goal H');
      await added(B, [R.conceptId, G.conceptId, B.conceptId], 'S1 B under G');
      await added(Hsub, [R.conceptId, H.conceptId, Hsub.conceptId], 'S1 Hsub under H');
      await added(Qin, [R.conceptId, H.conceptId, Qin.conceptId], 'S1 Qin (moved into G)');       // OLD: under H
      await added(Qout, [R.conceptId, G.conceptId, Qout.conceptId], 'S1 Qout (moved out of G)');  // OLD: under G
      await added(Qwithin, [R.conceptId, G.conceptId, Qwithin.conceptId], 'S1 Qwithin (moved within G)'); // OLD: directly under G
      await added(Qoutside, [R.conceptId, H.conceptId, Qoutside.conceptId], 'S1 Qoutside (moved, all outside G)'); // OLD: under H

      // Move batch (in period): each question to its NEW place.
      const mBatch = (await pool.query("INSERT INTO change_batches (community_id,user_id,source,action,created_at) VALUES ($1,$2,'user','move',$3) RETURNING id", [c.id, owner, T1])).rows[0].id;
      const moved = (node, oldPath, newPath) => addEvent(mBatch, { kind: 'question_moved', conceptId: node.conceptId, edgeId: node.edgeId, path: newPath, before: { path: oldPath, affectedEdgeIds: [] }, after: { path: newPath }, createdAt: T1 });
      await moved(Qin, [R.conceptId, H.conceptId, Qin.conceptId], [R.conceptId, G.conceptId, Qin.conceptId]);
      await moved(Qout, [R.conceptId, G.conceptId, Qout.conceptId], [R.conceptId, H.conceptId, Qout.conceptId]);
      await moved(Qwithin, [R.conceptId, G.conceptId, Qwithin.conceptId], [R.conceptId, G.conceptId, B.conceptId, Qwithin.conceptId]);
      await moved(Qoutside, [R.conceptId, H.conceptId, Qoutside.conceptId], [R.conceptId, H.conceptId, Hsub.conceptId, Qoutside.conceptId]);

      const from = T0, to = now;
      const unscoped = await changeDigest.buildDigest(pool, { communityId: c.id, from, to });
      const scoped = await changeDigest.buildDigest(pool, { communityId: c.id, from, to, scopeEdgeId: G.edgeId });
      const movedTexts = (d) => d.edits.moved.map((m) => m.questionText).sort();
      check('S1 unscoped sees all four moves', unscoped.edits.moved.length === 4, `${unscoped.edits.moved.length}: ${JSON.stringify(movedTexts(unscoped))}`);
      const sTexts = movedTexts(scoped);
      check('S1 scoped includes move INTO the scope', sTexts.includes('S1 Qin (moved into G)'), JSON.stringify(sTexts));
      check('S1 scoped includes move OUT of the scope', sTexts.includes('S1 Qout (moved out of G)'), JSON.stringify(sTexts));
      check('S1 scoped includes move WITHIN the scope', sTexts.includes('S1 Qwithin (moved within G)'), JSON.stringify(sTexts));
      check('S1 scoped EXCLUDES a move entirely outside the scope', !sTexts.includes('S1 Qoutside (moved, all outside G)'), JSON.stringify(sTexts));

      // A scope that is not visible now → empty digest.
      await pool.query('UPDATE edges SET is_hidden=true, legal_hold=true WHERE id=$1', [G.edgeId]);
      await pool.query('UPDATE concepts SET legal_hold=true WHERE id=$1', [G.conceptId]);
      changeDigest._clearCache();
      const emptyScoped = await changeDigest.buildDigest(pool, { communityId: c.id, from, to, scopeEdgeId: G.edgeId });
      check('S1 a scope not visible now gives an empty digest', emptyScoped.edits.moved.length === 0 && emptyScoped.counts.newQuestions === 0 && emptyScoped.groups.length === 0);
      await pool.query('UPDATE edges SET is_hidden=false, legal_hold=false WHERE id=$1', [G.edgeId]);
      await pool.query('UPDATE concepts SET legal_hold=false WHERE id=$1', [G.conceptId]);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 2) DUE RULES just before and just after the time, each frequency.
    // ════════════════════════════════════════════════════════════════════════
    {
      const h13 = 13 * 3600 * 1000;
      // weekly
      const wf = { frequency: 'weekly', sent_through: new Date(W.getTime() - 86400000) };
      check('weekly: not due 1 min before W+13h', !updateSender.computeDue(wf, new Date(W.getTime() + h13 - 60000)).due);
      const wd = updateSender.computeDue(wf, new Date(W.getTime() + h13 + 60000));
      check('weekly: due 1 min after W+13h, to=W', wd.due && wd.to.getTime() === W.getTime());
      check('weekly: not due again once sent_through >= W', !updateSender.computeDue({ frequency: 'weekly', sent_through: new Date(W.getTime() + 1000) }, new Date(W.getTime() + h13 + 60000)).due);
      // daily
      const D = updateSender.dayUTC(now);
      const df = { frequency: 'daily', sent_through: new Date(D.getTime() - 86400000) };
      check('daily: not due 1 min before D+13h', !updateSender.computeDue(df, new Date(D.getTime() + h13 - 60000)).due);
      const dd = updateSender.computeDue(df, new Date(D.getTime() + h13 + 60000));
      check('daily: due 1 min after D+13h, to=D', dd.due && dd.to.getTime() === D.getTime());
      // every (30-min quiet)
      const st = new Date(now.getTime() - 4 * 3600 * 1000);
      const batch29 = [new Date(now.getTime() - 29 * 60000)];
      check('every: not due while newest batch is 29 min old (and <3h total)', !updateSender.computeDue({ frequency: 'every', sent_through: st }, now, batch29).due);
      const batch31 = [new Date(now.getTime() - 31 * 60000)];
      const e31 = updateSender.computeDue({ frequency: 'every', sent_through: st }, now, batch31);
      check('every: due once newest batch is 31 min old; to = batch+1ms', e31.due && e31.to.getTime() === batch31[0].getTime() + 1);
      // every (3-hour cap with ongoing edits): newest is recent (<10min), oldest > 3h
      const ongoing = [new Date(now.getTime() - 3 * 3600 * 1000 - 60000), new Date(now.getTime() - 5 * 60000)];
      const eo = updateSender.computeDue({ frequency: 'every', sent_through: st }, now, ongoing);
      check('every: due when oldest > 3h though newest is recent; to = newest batch >10min old +1ms', eo.due && eo.to.getTime() === ongoing[0].getTime() + 1);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 3) An import that FINISHES LATE is not skipped (`to` is never "now").
    //    A very recent import batch (<10 min old) must not be covered this run.
    // ════════════════════════════════════════════════════════════════════════
    {
      const st = new Date(now.getTime() - 5 * 3600 * 1000);
      const oldChange = new Date(now.getTime() - 3 * 3600 * 1000 - 5 * 60000); // >3h → due
      const recentImport = new Date(now.getTime() - 2 * 60000);                // 2 min old (may have committed late)
      const d = updateSender.computeDue({ frequency: 'every', sent_through: st }, now, [oldChange, recentImport]);
      check('import finishing late: run is due', d.due);
      check('import finishing late: `to` stops before the recent import (not skipped)', d.to.getTime() < recentImport.getTime() && d.to.getTime() === oldChange.getTime() + 1, `to=${d.to && d.to.toISOString()}`);
    }

    // ════════════════════════════════════════════════════════════════════════
    // Shared builder: a curated community whose ONLY in-period change is adding a
    // sub-question with an answer under a goal (so the digest is worth sending).
    // ════════════════════════════════════════════════════════════════════════
    async function worthCommunity(owner, label) {
      const c = await mkCommunity(label, 'curated'); await addOwner(c.id, owner);
      const R = await insQ(c.id, owner, a, `${label} root`, []);
      const G = await insQ(c.id, owner, a, `${label} goal`, R.fullPath);
      await writeBaseline(c.id);
      await backdateBaseline(c.id, new Date(W.getTime() - 30 * 86400000));
      // One in-period change (previous week): add a child + an answer under G. Each
      // controller op is its own batch, so backdate BOTH into the period.
      const inPeriod = new Date(W.getTime() - 2 * 86400000);
      const child = await call(conceptsController.createChildConcept, { body: { name: `${label} new Q`, parentId: G.conceptId, path: `${R.conceptId}` }, userId: owner });
      await backdate(c.id, inPeriod);
      const childEdge = child.edge.id;
      await call(votesController.addWebLink, { body: { edgeId: childEdge, url: `https://arxiv.org/abs/2411.${1000 + ctr}`, title: `${label} paper`, comment: `${label} finding.`, publishedOn: '2024-11-15', publisher: 'arXiv' }, userId: owner });
      await backdate(c.id, inPeriod);
      return { c, R, G, childEdge };
    }

    // ════════════════════════════════════════════════════════════════════════
    // 4) A whole-community follow covers its questions (one email, one section).
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s4', true);
      const { c, childEdge } = await worthCommunity(owner, 'S4');
      const commFollow = await mkFollow(owner, c.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const qFollow = await mkFollow(owner, c.id, childEdge, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      await run(now, [owner], stub);
      check('S4 whole-community follow → exactly one email', stub.realSends === 1, `${stub.realSends}`);
      check('S4 the email is a single (community) section', stub.emails[0] && !/Updates (in|to)/.test(stub.emails[0].subject), stub.emails[0] && stub.emails[0].subject);
      check('S4 both the community follow and the question follow advanced', String(await sentThrough(commFollow)) === String(W) && String(await sentThrough(qFollow)) === String(W));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 5) Nested questions merge — the ancestor section covers the descendant.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s5', true);
      const c = await mkCommunity('S5', 'curated'); await addOwner(c.id, owner);
      const R = await insQ(c.id, owner, a, 'S5 root', []);
      const G = await insQ(c.id, owner, a, 'S5 ancestor goal', R.fullPath);
      const Mid = await insQ(c.id, owner, a, 'S5 mid', G.fullPath);
      await writeBaseline(c.id); await backdateBaseline(c.id, new Date(W.getTime() - 30 * 86400000));
      // add a child under Mid with an answer (worth, beneath both G and Mid)
      const s5InPeriod = new Date(W.getTime() - 2 * 86400000);
      const child = await call(conceptsController.createChildConcept, { body: { name: 'S5 new Q', parentId: Mid.conceptId, path: `${R.conceptId},${G.conceptId}` }, userId: owner });
      await backdate(c.id, s5InPeriod);
      await call(votesController.addWebLink, { body: { edgeId: child.edge.id, url: `https://arxiv.org/abs/2411.${5000 + ctr}`, title: 'S5 paper', comment: 'S5 finding.', publishedOn: '2024-11-15', publisher: 'arXiv' }, userId: owner });
      await backdate(c.id, s5InPeriod);
      const fG = await mkFollow(owner, c.id, G.edgeId, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const fMid = await mkFollow(owner, c.id, Mid.edgeId, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      await run(now, [owner], stub);
      check('S5 nested question follows → one email', stub.realSends === 1, `${stub.realSends}`);
      check('S5 one section (the ancestor), not "Updates to 2 questions"', stub.emails[0] && stub.emails[0].subject.startsWith('S5 ancestor goal'), stub.emails[0] && stub.emails[0].subject);
      check('S5 both follows advanced', String(await sentThrough(fG)) === String(W) && String(await sentThrough(fMid)) === String(W));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 6) Tag-only change → nothing sent, but sent_through still moves on.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s6', true);
      const c = await mkCommunity('S6', 'curated'); await addOwner(c.id, owner);
      const R = await insQ(c.id, owner, a, 'S6 root', []);
      const Q = await insQ(c.id, owner, a, 'S6 q', R.fullPath);
      const lid = await insA(Q.edgeId, owner, { url: 'https://arxiv.org/abs/2401.0001', title: 'S6 paper', comment: 'c', publishedOn: '2024-01-01', publisher: 'arXiv' });
      const grp = (await pool.query("INSERT INTO tag_groups (community_id,name,applies_to,multi,show_on_cards,position,created_by) VALUES ($1,'Flags','answer',true,true,0,$2) RETURNING id", [c.id, owner])).rows[0].id;
      const val = (await pool.query("INSERT INTO tag_values (group_id,label,position) VALUES ($1,'Note',0) RETURNING id", [grp])).rows[0].id;
      await writeBaseline(c.id); await backdateBaseline(c.id, new Date(W.getTime() - 30 * 86400000));
      await call(tagsController.setLinkTags, { params: { linkId: lid }, body: { groupId: grp, valueIds: [val] }, userId: owner });
      await backdate(c.id, new Date(W.getTime() - 2 * 86400000));
      const f = await mkFollow(owner, c.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      await run(now, [owner], stub);
      check('S6 tag-only change sends no email', stub.realSends === 0);
      check('S6 but sent_through still moved to W', String(await sentThrough(f)) === String(W));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 7) Daily limit leaves the rest due, longest waiting first.
    // ════════════════════════════════════════════════════════════════════════
    {
      const uA = await mkUser('p80b_s7a', true);
      const uB = await mkUser('p80b_s7b', true);
      const { c: cA } = await worthCommunity(uA, 'S7A');
      const { c: cB } = await worthCommunity(uB, 'S7B');
      const fA = await mkFollow(uA, cA.id, null, 'weekly', new Date(W.getTime() - 14 * 86400000)); // waiting longer
      const fB = await mkFollow(uB, cB.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      // Run on a later day in the same week so earlier scenarios' sends (stamped on the
      // base day) do not count against this day's cap.
      const nowS7 = new Date(now.getTime() + 2 * 86400000);
      await run(nowS7, [uA, uB], stub, { perDay: 1 });
      check('S7 daily limit of 1 sends exactly one email', stub.realSends === 1, `${stub.realSends}`);
      check('S7 the longest-waiting user (A) is the one sent; B stays due', String(await sentThrough(fA)) === String(W) && stub.emails[0].to.startsWith('p80b_s7a'), stub.emails[0] && stub.emails[0].to);
      check('S7 B is left due (sent_through unchanged)', String(await sentThrough(fB)) === String(new Date(W.getTime() - 7 * 86400000)));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 8) A failed send leaves sent_through alone, retries after an hour, gives up
    //    after 5.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s8', true);
      const { c } = await worthCommunity(owner, 'S8');
      const stThrough = new Date(W.getTime() - 7 * 86400000);
      const f = await mkFollow(owner, c.id, null, 'weekly', stThrough);
      const failStub = { attempts: 0, realSends: 0, emails: [], async send() { this.attempts++; return { success: false, error: 'boom' }; } };
      await run(now, [owner], failStub);
      check('S8 a failed send records a failed row and does not advance', failStub.attempts === 1 && String(await sentThrough(f)) === String(stThrough) &&
        (await pool.query("SELECT COUNT(*)::int c FROM update_emails WHERE user_id=$1 AND status='failed'", [owner])).rows[0].c === 1);
      // within the hour → no retry
      await run(new Date(now.getTime() + 30 * 60000), [owner], failStub);
      check('S8 within the hour it does not retry', failStub.attempts === 1);
      // after the hour → retry
      await run(new Date(now.getTime() + 61 * 60000), [owner], failStub);
      check('S8 after an hour it retries', failStub.attempts === 2);
      // give up after 5 failures for the same period: seed up to 5 old failed rows.
      await pool.query("DELETE FROM update_emails WHERE user_id=$1", [owner]);
      const periodFrom = stThrough, periodTo = W;
      for (let i = 0; i < 5; i++) await pool.query("INSERT INTO update_emails (user_id,follow_ids,period_from,period_to,status,error,created_at) VALUES ($1,$2,$3,$4,'failed','boom',$5)", [owner, [f], periodFrom, periodTo, new Date(now.getTime() - (10 + i) * 3600 * 1000)]);
      const giveUp = { attempts: 0, async send() { this.attempts++; return { success: false, error: 'boom' }; } };
      await run(new Date(now.getTime() + 10 * 3600 * 1000), [owner], giveUp);
      check('S8 after 5 failures it gives up (no new attempt)', giveUp.attempts === 0);
      check('S8 giving up moves sent_through on (stops retrying forever)', String(await sentThrough(f)) === String(W));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 9) A crash after sending does not send twice (idempotency key + rebuild).
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s9', true);
      const { c } = await worthCommunity(owner, 'S9');
      const f = await mkFollow(owner, c.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      let crashed = false;
      await run(now, [owner], stub, { onBeforeRecord: () => { if (!crashed) { crashed = true; throw new Error('crash after send'); } } });
      check('S9 first run sent once but the crash prevented recording', stub.realSends === 1 && String(await sentThrough(f)) === String(new Date(W.getTime() - 7 * 86400000)) &&
        (await pool.query("SELECT COUNT(*)::int c FROM update_emails WHERE user_id=$1", [owner])).rows[0].c === 0);
      await run(now, [owner], stub); // rebuilds the same email; same idempotency key
      check('S9 the rerun does NOT send again (deduped) and records the send', stub.realSends === 1 && stub.attempts === 2 &&
        String(await sentThrough(f)) === String(W) &&
        (await pool.query("SELECT COUNT(*)::int c FROM update_emails WHERE user_id=$1 AND status='sent'", [owner])).rows[0].c === 1);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 10) Two copies running at once send once (the advisory lock).
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s10', true);
      const { c } = await worthCommunity(owner, 'S10');
      const f = await mkFollow(owner, c.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      // Hold the lock a moment so the second run collides with the first.
      const slowSend = async (args) => { await new Promise((r) => setTimeout(r, 150)); return stub.send(args); };
      const [r1, r2] = await Promise.all([
        run(now, [owner], null, { sendEmail: slowSend }),
        run(now, [owner], null, { sendEmail: slowSend }),
      ]);
      const oneLocked = r1.skipped === 'locked' || r2.skipped === 'locked';
      check('S10 two concurrent runs → one is skipped (locked)', oneLocked, `${JSON.stringify([r1, r2])}`);
      check('S10 the email is sent exactly once', stub.realSends === 1, `${stub.realSends}`);
      check('S10 the follow advanced once', String(await sentThrough(f)) === String(W));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 11) Unverified and deleted users get nothing.
    // ════════════════════════════════════════════════════════════════════════
    {
      const unver = await mkUser('p80b_s11u', false);
      const { c } = await worthCommunity(await mkUser('p80b_s11o', true), 'S11');
      // insert a follow directly (bypassing the API's verification gate)
      const f = await mkFollow(unver, c.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const stub = makeStub();
      await run(now, [unver], stub);
      check('S11 an unverified user is never emailed', stub.realSends === 0);
      check('S11 and their follow is left due (not advanced)', String(await sentThrough(f)) === String(new Date(W.getTime() - 7 * 86400000)));

      // Deleted user: CASCADE removes their follows and send log.
      const delUser = await mkUser('p80b_s11d', true);
      const fd = await mkFollow(delUser, c.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      await pool.query("INSERT INTO update_emails (user_id,follow_ids,period_from,period_to,status) VALUES ($1,$2,$3,$4,'sent')", [delUser, [fd], new Date(W.getTime() - 7 * 86400000), W]);
      await pool.query('DELETE FROM users WHERE id=$1', [delUser]);
      created.users = created.users.filter((u) => u !== delUser);
      check('S11 deleting the account removes its follows (CASCADE)', (await pool.query('SELECT COUNT(*)::int c FROM update_follows WHERE user_id=$1', [delUser])).rows[0].c === 0);
      check('S11 deleting the account removes its send log (CASCADE)', (await pool.query('SELECT COUNT(*)::int c FROM update_emails WHERE user_id=$1', [delUser])).rows[0].c === 0);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 12) A legally removed question never appears in a digest.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s12', true);
      const c = await mkCommunity('S12', 'curated'); await addOwner(c.id, owner);
      const R = await insQ(c.id, owner, a, 'S12 root', []);
      await writeBaseline(c.id); await backdateBaseline(c.id, new Date(W.getTime() - 30 * 86400000));
      const secret = 'S12 SECRET legally removed question text';
      const s12InPeriod = new Date(W.getTime() - 2 * 86400000);
      const child = await call(conceptsController.createChildConcept, { body: { name: secret, parentId: R.conceptId, path: '' }, userId: owner });
      await backdate(c.id, s12InPeriod);
      await call(votesController.addWebLink, { body: { edgeId: child.edge.id, url: 'https://arxiv.org/abs/2411.9999', title: 'S12 paper', comment: 'S12 finding.', publishedOn: '2024-11-15', publisher: 'arXiv' }, userId: owner });
      await backdate(c.id, s12InPeriod);
      // Before removal it is an added question.
      let d = await changeDigest.buildDigest(pool, { communityId: c.id, from: new Date(W.getTime() - 7 * 86400000), to: W });
      check('S12 before removal the question is counted', d.counts.newQuestions === 1 && JSON.stringify(d).includes(secret));
      // Legally remove (concept + edge held and hidden, as adminLegalController does).
      await pool.query('UPDATE concepts SET legal_hold=true WHERE id=$1', [child.concept.id]);
      await pool.query('UPDATE edges SET legal_hold=true, is_hidden=true WHERE id=$1', [child.edge.id]);
      changeDigest._clearCache();
      d = await changeDigest.buildDigest(pool, { communityId: c.id, from: new Date(W.getTime() - 7 * 86400000), to: W });
      check('S12 after legal removal the question never appears (text absent, not counted)', d.counts.newQuestions === 0 && !JSON.stringify(d).includes(secret), `newQ=${d.counts.newQuestions}`);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 13) EMAIL CONTENT — escaping, javascript: links, size limit.
    // ════════════════════════════════════════════════════════════════════════
    {
      const nasty = 'Attack <script>alert(1)</script> "quoted" & ampersand\nwith a line break';
      const digest = {
        counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 1, newAnsweredQuestions: 1, newOpenQuestions: 0, newAnswersOnExisting: 0 },
        highlights: { mostNewWork: [], mostNewWorkMore: 0, disputes: [], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 },
        groups: [{
          key: 'root', goalEdgeId: null, goalConceptId: null, goalText: null, goalPath: [], parentGoalText: null, itemCount: 1,
          items: [{
            edgeId: 1, conceptId: 1, path: [], livePath: [1], questionText: nasty, isOpen: false, newPaperOnExisting: false,
            answers: [
              { linkId: 1, comment: nasty, title: 'Evil link', url: 'javascript:alert(1)', publisher: 'X & Y', publishedOn: '2024-01-01', dispute: false },
              { linkId: 2, comment: 'ok', title: 'Good paper', url: 'https://example.com/p?a=1&b=2', publisher: 'arXiv', publishedOn: '2024-02-02', dispute: false },
            ],
          }],
        }],
        edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 },
        sinceRemoved: 0,
      };
      const em = updateEmail.buildUpdateEmail({
        sections: [{ kind: 'community', title: 'Nasty & "Community" <x>', slug: 'nasty', communityId: 1, frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', digest }],
        baseUrl: 'http://test.local', stopUrl: 'http://test.local/email-updates/stop?token=t', profileUrl: 'http://test.local/profile/1',
      });
      check('13 raw <script> is escaped (no live tag in the HTML)', em.html.includes('&lt;script&gt;') && !em.html.includes('<script>alert'), '');
      check('13 ampersands are escaped', em.html.includes('&amp;'));
      check('13 the community name is escaped in the body', em.html.includes('Nasty &amp; &quot;Community&quot; &lt;x&gt;'));
      check('13 a javascript: URL is NOT a link (shown as text)', !/href="javascript:/i.test(em.html) && em.html.includes('Evil link'));
      check('13 an https URL IS a link', em.html.includes('href="https://example.com/p?a=1&amp;b=2"'));
      check('13 subject has line breaks removed', !/[\n\r]/.test(em.subject));

      // Size: a digest far too long stays under 85 KB and reports the right remainder.
      const bigGroups = [];
      let totalItems = 0;
      const longComment = 'x'.repeat(400);
      for (let g = 0; g < 400; g++) {
        const items = [];
        for (let i = 0; i < 3; i++) {
          items.push({ edgeId: g * 10 + i, conceptId: g * 10 + i, path: [1], livePath: [1, g * 10 + i], questionText: `Question ${g}-${i} ` + 'y'.repeat(120), isOpen: false, newPaperOnExisting: false, answers: [{ linkId: g * 10 + i, comment: longComment, title: `Paper ${g}-${i}`, url: `https://example.com/${g}/${i}`, publisher: 'arXiv', publishedOn: '2024-01-01', dispute: false }] });
          totalItems++;
        }
        bigGroups.push({ key: `g${g}`, goalEdgeId: g + 100000, goalConceptId: g + 100000, goalText: `Goal ${g}`, goalPath: [1], parentGoalText: null, itemCount: 3, items });
      }
      const bigDigest = { counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: totalItems, newAnsweredQuestions: totalItems, newOpenQuestions: 0, newAnswersOnExisting: 0 }, highlights: { mostNewWork: [], mostNewWorkMore: 0, disputes: [], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 }, groups: bigGroups, edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const bigEm = updateEmail.buildUpdateEmail({ sections: [{ kind: 'community', title: 'Big', slug: 'big', communityId: 1, frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', digest: bigDigest }], baseUrl: 'http://test.local', stopUrl: 'http://test.local/email-updates/stop?token=t', profileUrl: 'http://test.local/profile/1' });
      const bytes = Buffer.byteLength(bigEm.html, 'utf8');
      check('13 an over-long digest stays under 85 KB', bytes <= 85 * 1024, `${bytes} bytes`);
      const shownItems = (bigEm.html.match(/border-left:2px solid #e3e1dc/g) || []).length;
      const m = bigEm.html.match(/(\d+) more changes under (\d+) goals?\./);
      check('13 it shows "N more changes under M goals"', !!m, bigEm.html.slice(-300));
      check('13 the remaining count is exactly total minus shown', m && parseInt(m[1], 10) === totalItems - shownItems, m ? `N=${m[1]} total=${totalItems} shown=${shownItems}` : 'no match');
    }

    // ════════════════════════════════════════════════════════════════════════
    // 14) TOKENS — altered refused; not a login; opening removes nothing; POST works
    //     logged out and twice.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s14', true);
      const c = await mkCommunity('S14', 'curated'); await addOwner(c.id, owner);
      const R = await insQ(c.id, owner, a, 'S14 root', []);
      const f1 = await mkFollow(owner, c.id, null, 'weekly', now);
      const token = emailStopToken.create([f1]);
      check('14 verify round-trips the follow ids', JSON.stringify(emailStopToken.verify(token)) === JSON.stringify([f1]));
      check('14 an altered signature is refused', emailStopToken.verify(token.slice(0, -2) + (token.slice(-2) === 'aa' ? 'bb' : 'aa')) === null);
      check('14 an altered body is refused', emailStopToken.verify(`v1.${f1 + 1}.${token.split('.')[2]}`) === null);
      const jwtTok = jwt.sign({ userId: owner }, process.env.JWT_SECRET);
      check('14 a login JWT is not a valid stop token', emailStopToken.verify(jwtTok) === null);

      // Not accepted as a login (HTTP).
      let r = await fetch(`${BASE}/auth/me`, { headers: { Authorization: 'Bearer ' + token } });
      check('14 the stop token is rejected as a login token (401/403)', r.status === 401 || r.status === 403, `${r.status}`);

      // GET stop-info and GET stop (redirect) change nothing.
      r = await fetch(`${BASE}/follows/stop-info?token=${encodeURIComponent(token)}`);
      const info = await r.json();
      check('14 stop-info lists what would stop without login', r.status === 200 && Array.isArray(info.follows) && info.follows.length === 1, JSON.stringify(info));
      check('14 opening stop-info removes nothing', (await pool.query('SELECT COUNT(*)::int c FROM update_follows WHERE id=$1', [f1])).rows[0].c === 1);
      r = await fetch(`${BASE}/follows/stop?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
      check('14 GET /stop redirects to the page', r.status >= 300 && r.status < 400, `${r.status}`);
      check('14 opening the GET address removes nothing', (await pool.query('SELECT COUNT(*)::int c FROM update_follows WHERE id=$1', [f1])).rows[0].c === 1);

      // bad token → 400
      r = await fetch(`${BASE}/follows/stop-info?token=not-a-token`);
      check('14 a bad token → 400 invalid_token (stop-info)', r.status === 400 && (await r.json()).code === 'invalid_token', `${r.status}`);
      r = await fetch(`${BASE}/follows/stop?token=not-a-token`, { method: 'POST' });
      check('14 a bad token → 400 invalid_token (POST)', r.status === 400 && (await r.json()).code === 'invalid_token', `${r.status}`);

      // POST works logged out, and a second time (200, removed 0).
      r = await fetch(`${BASE}/follows/stop?token=${encodeURIComponent(token)}`, { method: 'POST' });
      let body = await r.json();
      check('14 POST /stop works logged out and removes the follow', r.status === 200 && body.removed === 1, JSON.stringify(body));
      r = await fetch(`${BASE}/follows/stop?token=${encodeURIComponent(token)}`, { method: 'POST' });
      body = await r.json();
      check('14 POST /stop a second time still 200 (removed 0)', r.status === 200 && body.removed === 0, JSON.stringify(body));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 15) countsSentence matches the Phase 79 spec examples.
    // ════════════════════════════════════════════════════════════════════════
    {
      const cs = updateEmail.countsSentence;
      check('15 counts: 8 papers (6 recent, 2 older) + 28 questions',
        cs({ papers: { recent: 6, older: 2, undated: 0, total: 8 }, newQuestions: 28, newAnswersOnExisting: 0 }) === '8 papers added (6 recent, 2 older), bringing 28 new questions.',
        cs({ papers: { recent: 6, older: 2, undated: 0, total: 8 }, newQuestions: 28, newAnswersOnExisting: 0 }));
      check('15 counts: no new papers, N new questions',
        cs({ papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 5, newAnswersOnExisting: 0 }) === 'No new papers, 5 new questions.',
        cs({ papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 5, newAnswersOnExisting: 0 }));
      check('15 counts: one kind of paper',
        cs({ papers: { recent: 2, older: 0, undated: 0, total: 2 }, newQuestions: 0, newAnswersOnExisting: 0 }) === '2 recent papers added.',
        cs({ papers: { recent: 2, older: 0, undated: 0, total: 2 }, newQuestions: 0, newAnswersOnExisting: 0 }));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 16) Non-scoped digest is UNCHANGED (equal to a scopeEdgeId:null call) — the
    //     Phase 79a contract.
    // ════════════════════════════════════════════════════════════════════════
    {
      const owner = await mkUser('p80b_s16', true);
      const { c } = await worthCommunity(owner, 'S16');
      const from = new Date(W.getTime() - 7 * 86400000);
      changeDigest._clearCache();
      const d1 = await changeDigest.buildDigest(pool, { communityId: c.id, from, to: W });
      changeDigest._clearCache();
      const d2 = await changeDigest.buildDigest(pool, { communityId: c.id, from, to: W, scopeEdgeId: null });
      check('16 buildDigest with scopeEdgeId:null equals the no-scope call', JSON.stringify(d1) === JSON.stringify(d2));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 17) Fix 1 — dollar signs and other replacement specials survive intact in both
    //     HTML and text (no String.replace with user content).
    // ════════════════════════════════════════════════════════════════════════
    {
      const dollars = `Does $& $$ $' $\` $L_0$ matter?`;
      const dig = {
        counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 1, newAnsweredQuestions: 1, newOpenQuestions: 0, newAnswersOnExisting: 0 },
        highlights: { mostNewWork: [], mostNewWorkMore: 0, disputes: [], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 },
        groups: [{ key: 'root', goalEdgeId: null, goalConceptId: null, goalText: null, goalPath: [], parentGoalText: null, itemCount: 1,
          items: [{ edgeId: 1, conceptId: 1, path: [], livePath: [1], questionText: dollars, isOpen: false, newPaperOnExisting: false,
            answers: [{ linkId: 1, comment: dollars, title: dollars, url: 'https://example.com/x', publisher: 'arXiv', publishedOn: '2024-01-01', dispute: false }] }] }],
        edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 },
        sinceRemoved: 0,
      };
      const em = updateEmail.buildUpdateEmail({
        sections: [{ kind: 'community', title: dollars, slug: 'd', communityId: 1, frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', spansWeeks: false, digest: dig }],
        baseUrl: 'http://test.local', stopUrl: 'http://test.local/email-updates/stop?token=t', profileUrl: 'http://test.local/profile/1',
      });
      // escapeHtml leaves $ untouched; ' → &#39;, & → &amp;. So the dollar specials appear verbatim.
      const htmlForm = `Does $&amp; $$ $&#39; $\` $L_0$ matter?`;
      const htmlOccurrences = em.html.split(htmlForm).length - 1;
      check('17 $-specials survive in the HTML (title, question, comment, paper title)', htmlOccurrences >= 4, `occurrences=${htmlOccurrences}`);
      const textOccurrences = em.text.split(dollars).length - 1;
      check('17 $-specials survive verbatim in the plain text', textOccurrences >= 4, `occurrences=${textOccurrences}`);
      check('17 the placeholder was never left behind', !em.html.includes('@@') && !em.text.includes('@@'));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 18) Fix 3 — a merge keeps the earliest start, so a change between the two starts
    //     is in the one weekly email, and the dates begin on the earliest Monday.
    // ════════════════════════════════════════════════════════════════════════
    {
      const prevMon = new Date(W.getTime() - 7 * 86400000);
      const prevTue = new Date(W.getTime() - 6 * 86400000);
      const prevThu = new Date(W.getTime() - 4 * 86400000);
      const expectDates = updateEmail.formatPeriod(prevMon, W);

      // (a) community (followed Thursday) + a question (followed Monday).
      {
        const owner = await mkUser('p80b_s18a', true);
        const c = await mkCommunity('S18A', 'curated'); await addOwner(c.id, owner);
        const R = await insQ(c.id, owner, a, 'S18A root', []);
        const G = await insQ(c.id, owner, a, 'S18A goal', R.fullPath);
        await writeBaseline(c.id); await backdateBaseline(c.id, new Date(W.getTime() - 40 * 86400000));
        const child = await call(conceptsController.createChildConcept, { body: { name: 'S18A TUESDAY QUESTION', parentId: G.conceptId, path: `${R.conceptId}` }, userId: owner });
        await backdate(c.id, prevTue);
        await call(votesController.addWebLink, { body: { edgeId: child.edge.id, url: `https://arxiv.org/abs/2411.18${ctr}`, title: 'Tue paper', comment: 'tue finding', publishedOn: '2024-11-15', publisher: 'arXiv' }, userId: owner });
        await backdate(c.id, prevTue);
        await mkFollow(owner, c.id, G.edgeId, 'weekly', prevMon);  // question followed Monday
        await mkFollow(owner, c.id, null, 'weekly', prevThu);      // community followed Thursday
        const stub = makeStub();
        await run(now, [owner], stub);
        check('18a one weekly email', stub.realSends === 1, `${stub.realSends}`);
        check('18a the Tuesday change (before the community start) is included', !!stub.emails[0] && stub.emails[0].html.includes('S18A TUESDAY QUESTION'));
        check('18a the dates begin on the earliest (Monday) start', !!stub.emails[0] && stub.emails[0].html.includes(expectDates), expectDates);
      }
      // (b) two nested questions, deeper one followed Thursday, ancestor Monday.
      {
        const owner = await mkUser('p80b_s18b', true);
        const c = await mkCommunity('S18B', 'curated'); await addOwner(c.id, owner);
        const R = await insQ(c.id, owner, a, 'S18B root', []);
        const G = await insQ(c.id, owner, a, 'S18B ancestor', R.fullPath);
        const Mid = await insQ(c.id, owner, a, 'S18B mid', G.fullPath);
        await writeBaseline(c.id); await backdateBaseline(c.id, new Date(W.getTime() - 40 * 86400000));
        const child = await call(conceptsController.createChildConcept, { body: { name: 'S18B TUESDAY QUESTION', parentId: Mid.conceptId, path: `${R.conceptId},${G.conceptId}` }, userId: owner });
        await backdate(c.id, prevTue);
        await call(votesController.addWebLink, { body: { edgeId: child.edge.id, url: `https://arxiv.org/abs/2411.188${ctr}`, title: 'Tue paper', comment: 'tue finding', publishedOn: '2024-11-15', publisher: 'arXiv' }, userId: owner });
        await backdate(c.id, prevTue);
        await mkFollow(owner, c.id, G.edgeId, 'weekly', prevMon);    // ancestor followed Monday
        await mkFollow(owner, c.id, Mid.edgeId, 'weekly', prevThu);  // deeper followed Thursday
        const stub = makeStub();
        await run(now, [owner], stub);
        check('18b one weekly email, merged into the ancestor', stub.realSends === 1, `${stub.realSends}`);
        check('18b the Tuesday change (before the deeper start) is included', !!stub.emails[0] && stub.emails[0].html.includes('S18B TUESDAY QUESTION'));
        check('18b the dates begin on the earliest (Monday) start', !!stub.emails[0] && stub.emails[0].html.includes(expectDates));
      }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 19) Fix 4 — the whole HTML stays under 85 KB and the "more" counts are exact.
    // ════════════════════════════════════════════════════════════════════════
    {
      const sect = (over) => ({ kind: 'question', title: 'Sized section', slug: 's', communityId: 1, conceptId: 1, path: [], frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', spansWeeks: false, digest: over });
      const emptyCounts = { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 0, newAnsweredQuestions: 0, newOpenQuestions: 0, newAnswersOnExisting: 0 };
      const emptyHi = { mostNewWork: [], mostNewWorkMore: 0, disputes: [], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 };

      // (a) 600 moved questions in one section → edits capped at 10 + "and 590 more moved questions".
      const moved = [];
      for (let i = 0; i < 600; i++) moved.push({ edgeId: i, conceptId: i, path: [1], questionText: `Moved question ${i} ` + 'z'.repeat(60), fromGoal: 'Old goal', fromGoalRemoved: false, toGoal: 'New goal' });
      const movedDigest = { counts: emptyCounts, highlights: emptyHi, groups: [], edits: { moved, reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      const emMoved = updateEmail.buildUpdateEmail({ sections: [sect(movedDigest)], baseUrl: 'http://test.local', stopUrl: 'http://test.local/s?token=t', profileUrl: 'http://test.local/profile/1' });
      check('19a 600 moved questions: HTML under 85 KB', Buffer.byteLength(emMoved.html, 'utf8') <= 85 * 1024, `${Buffer.byteLength(emMoved.html, 'utf8')}`);
      const mm = emMoved.html.match(/and (\d+) more moved questions/);
      check('19a edits capped at 10 with the exact remainder (590)', !!mm && parseInt(mm[1], 10) === 590, mm ? mm[1] : 'no match');

      // (b) 50 followed questions with changes. The first carries a long list of new
      //     questions (its "All changes" truncates with an exact count); the rest carry
      //     edits only (no list items), so there is exactly one truncation block to
      //     check and the shown-item count belongs to it alone. The budget shrinks the
      //     later sections, but all 50 still appear.
      const ITEMS_PER = 100;
      const bigGroups2 = [];
      for (let g = 0; g < 20; g++) {
        const items = [];
        for (let i = 0; i < 5; i++) items.push({ edgeId: `0-${g}-${i}`, conceptId: 1, path: [1], livePath: [1], questionText: `Q ${g}-${i} ` + 'y'.repeat(80), isOpen: false, newPaperOnExisting: false, answers: [{ linkId: 1, comment: 'c'.repeat(500), title: 'Paper', url: 'https://example.com/p', publisher: 'arXiv', publishedOn: '2024-01-01', dispute: false }] });
        bigGroups2.push({ key: `g${g}`, goalEdgeId: g, goalConceptId: g, goalText: `Goal ${g}`, goalPath: [1], parentGoalText: null, itemCount: 5, items });
      }
      const section0Digest = { counts: { ...emptyCounts, newQuestions: ITEMS_PER }, highlights: emptyHi, groups: bigGroups2, edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      // The other sections: edits only (reworded), no list items → no "All changes" block.
      const editsOnlyDigest = (s) => ({ counts: emptyCounts, highlights: emptyHi, groups: [], edits: { moved: [], reworded: [{ edgeId: s, conceptId: s, path: [], from: 'old wording', to: `new wording ${s}` }, { edgeId: s + 1000, conceptId: s + 1000, path: [], from: 'old', to: 'new' }], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 });
      const manySections = [{ kind: 'question', title: 'Followed question 0', slug: 's', communityId: 1, conceptId: 0, path: [], frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', spansWeeks: false, digest: section0Digest }];
      for (let s = 1; s < 50; s++) manySections.push({ kind: 'question', title: `Followed question ${s}`, slug: 's', communityId: 1, conceptId: s, path: [], frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', spansWeeks: false, digest: editsOnlyDigest(s) });
      const emMany = updateEmail.buildUpdateEmail({ sections: manySections, baseUrl: 'http://test.local', stopUrl: 'http://test.local/s?token=t', profileUrl: 'http://test.local/profile/1' });
      const manyBytes = Buffer.byteLength(emMany.html, 'utf8');
      check('19b 50 sections: HTML under 85 KB', manyBytes <= 85 * 1024, `${manyBytes}`);
      const shown = (emMany.html.match(/border-left:2px solid #e3e1dc/g) || []).length;
      const moreMatches = [...emMany.html.matchAll(/(\d+) more changes under (\d+) goals?\./g)];
      check('19b exactly one all-changes block is truncated', moreMatches.length === 1, `${moreMatches.length}`);
      check('19b its remaining count equals total minus the shown items', moreMatches.length === 1 && parseInt(moreMatches[0][1], 10) === ITEMS_PER - shown, moreMatches.length ? `N=${moreMatches[0][1]} shown=${shown}` : 'no match');
      const panels = (emMany.html.match(/border-radius:4px;padding:24px 20px 28px/g) || []).length;
      const tail = emMany.html.match(/and (\d+) more followed questions?/);
      check('19b all 50 sections appear (panels + any tail count sum to 50)', panels + (tail ? parseInt(tail[1], 10) : 0) === 50, `panels=${panels} tail=${tail ? tail[1] : 0}`);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 20) Fix 5 — a digest that throws records one failed row, no retry within the hour,
    //     gives up after 5, and other users still get their email.
    // ════════════════════════════════════════════════════════════════════════
    {
      const failedCount = async (uid) => (await pool.query("SELECT COUNT(*)::int c FROM update_emails WHERE user_id=$1 AND status='failed'", [uid])).rows[0].c;
      const uThrow = await mkUser('p80b_s20t', true);
      const uOk = await mkUser('p80b_s20o', true);
      const { c: cThrow } = await worthCommunity(uThrow, 'S20T');
      const { c: cOk } = await worthCommunity(uOk, 'S20O');
      const st14 = new Date(W.getTime() - 14 * 86400000);
      const fThrow = await mkFollow(uThrow, cThrow.id, null, 'weekly', st14); // earlier → processed first
      await mkFollow(uOk, cOk.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const orig = changeDigest.buildDigest;
      changeDigest.buildDigest = async (client, opts) => { if (opts.communityId === cThrow.id) throw new Error('digest boom'); return orig(client, opts); };
      try {
        const stub = makeStub();
        await run(now, [uThrow, uOk], stub);
        check('20 a throwing digest records one failed row', (await failedCount(uThrow)) === 1);
        check('20 the throwing user is not advanced', String(await sentThrough(fThrow)) === String(st14));
        check('20 other users still get their email', stub.realSends === 1 && stub.emails[0].to.startsWith('p80b_s20o'), stub.emails[0] && stub.emails[0].to);
        // within the hour: no retry (no new failed row).
        const stub2 = makeStub();
        await run(new Date(now.getTime() + 30 * 60000), [uThrow], stub2);
        check('20 within the hour it does not retry', (await failedCount(uThrow)) === 1 && stub2.realSends === 0);
        // give up after 5: seed 5 old failed rows for the user's period, then run.
        await pool.query('DELETE FROM update_emails WHERE user_id=$1', [uThrow]);
        for (let i = 0; i < 5; i++) await pool.query("INSERT INTO update_emails (user_id,follow_ids,period_from,period_to,status,error,created_at) VALUES ($1,$2,$3,$4,'failed','boom',$5)", [uThrow, [fThrow], st14, W, new Date(now.getTime() - (10 + i) * 3600 * 1000)]);
        await run(new Date(now.getTime() + 10 * 3600 * 1000), [uThrow], makeStub());
        check('20 after 5 failures it gives up and advances (stops retrying forever)', String(await sentThrough(fThrow)) === String(W));
      } finally {
        changeDigest.buildDigest = orig;
      }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 21) Fix 6 — a multi-week section links highlights to each question's own page and
    //     its button to /c/<slug>/changes; a single-week section keeps the week anchors.
    // ════════════════════════════════════════════════════════════════════════
    {
      const digestWithHi = {
        counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 1, newAnsweredQuestions: 1, newOpenQuestions: 0, newAnswersOnExisting: 0 },
        highlights: { mostNewWork: [{ edgeId: 5, conceptId: 7, path: [1], text: 'Goal A', count: 3 }], mostNewWorkMore: 0, disputes: [{ edgeId: 9, conceptId: 9, path: [1], questionText: 'Q disp' }], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 },
        groups: [], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0,
      };
      const base = { kind: 'community', title: 'Span', slug: 'span', communityId: 1, frequency: 'weekly', changesWeekMonday: '2026-12-14', digest: digestWithHi };
      const emSpan = updateEmail.buildUpdateEmail({ sections: [{ ...base, periodFrom: new Date(Date.UTC(2026, 10, 30)), periodTo: new Date(Date.UTC(2026, 11, 21)), spansWeeks: true }], baseUrl: 'http://test.local', stopUrl: 'http://test.local/s?token=t', profileUrl: 'http://test.local/profile/1' });
      check('21 multi-week: highlight links to the question own page (not a week anchor)', emSpan.html.includes('href="http://test.local/concept/7?path=1"') && !emSpan.html.includes('#goal-5'), '');
      check('21 multi-week: button → /c/<slug>/changes, "See what changed on Orca"', emSpan.html.includes('href="http://test.local/c/span/changes"') && emSpan.html.includes('See what changed on Orca'), '');
      const emWeek = updateEmail.buildUpdateEmail({ sections: [{ ...base, periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), spansWeeks: false }], baseUrl: 'http://test.local', stopUrl: 'http://test.local/s?token=t', profileUrl: 'http://test.local/profile/1' });
      check('21 single-week: highlight links to the week page anchor', emWeek.html.includes('href="http://test.local/c/span/changes/2026-12-14#goal-5"'), '');
      check('21 single-week: button → "See this week on Orca"', emWeek.html.includes('See this week on Orca') && emWeek.html.includes('href="http://test.local/c/span/changes/2026-12-14"'), '');
    }

    // ════════════════════════════════════════════════════════════════════════
    // 22) Fix 1 — many sections: the whole HTML stays under 85 KB, sections shown plus
    //     the tail count equals the total, and at least one section always shows.
    // ════════════════════════════════════════════════════════════════════════
    {
      const emptyHi = { mostNewWork: [], mostNewWorkMore: 0, disputes: [], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 };
      const threeChangeDigest = (tag) => {
        const items = [];
        for (let i = 0; i < 3; i++) items.push({ edgeId: `${tag}-${i}`, conceptId: 1, path: [1], livePath: [1], questionText: `Q ${tag}-${i}`, isOpen: false, newPaperOnExisting: false, answers: [{ linkId: 1, comment: 'A finding.', title: 'Paper', url: 'https://example.com/p', publisher: 'arXiv', publishedOn: '2024-01-01', dispute: false }] });
        return { counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 3, newAnsweredQuestions: 3, newOpenQuestions: 0, newAnswersOnExisting: 0 }, highlights: emptyHi, groups: [{ key: `${tag}-g`, goalEdgeId: 1, goalConceptId: 1, goalText: `Goal ${tag}`, goalPath: [1], parentGoalText: null, itemCount: 3, items }], edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, tagsOrRaisedByChanged: 0 }, sinceRemoved: 0 };
      };
      const mkSections = (n) => Array.from({ length: n }, (_, s) => ({ kind: 'question', title: `Followed question ${s}`, slug: 's', communityId: 1, conceptId: s, path: [], frequency: 'weekly', periodFrom: new Date(Date.UTC(2026, 11, 14)), periodTo: new Date(Date.UTC(2026, 11, 21)), changesWeekMonday: '2026-12-14', spansWeeks: false, digest: threeChangeDigest(s) }));
      for (const n of [30, 50, 80, 200]) {
        const em = updateEmail.buildUpdateEmail({ sections: mkSections(n), baseUrl: 'http://test.local', stopUrl: 'http://test.local/s?token=t', profileUrl: 'http://test.local/profile/1' });
        const bytes = Buffer.byteLength(em.html, 'utf8');
        const panels = (em.html.match(/border-radius:4px;padding:24px 20px 28px/g) || []).length;
        const tm = em.html.match(/and (\d+) more followed questions?/);
        const tail = tm ? parseInt(tm[1], 10) : 0;
        check(`22 (${n}) HTML under 85 KB`, bytes <= 85 * 1024, `${bytes} bytes`);
        check(`22 (${n}) shown + tail equals the total`, panels + tail === n, `panels=${panels} tail=${tail}`);
        check(`22 (${n}) at least one section is shown`, panels >= 1, `panels=${panels}`);
        if (n === 30) check('22 (30) all 30 are shown', panels === 30, `panels=${panels}`);
        if (n === 80 || n === 200) check(`22 (${n}) more than 50 are shown`, panels > 50, `panels=${panels}`);
      }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 23) Fix 4 — an isEdgeVisible error for one user does not stop the others, and
    //     that user gets one failed row (a build failure).
    // ════════════════════════════════════════════════════════════════════════
    {
      const failedCount = async (uid) => (await pool.query("SELECT COUNT(*)::int c FROM update_emails WHERE user_id=$1 AND status='failed'", [uid])).rows[0].c;
      const uThrow = await mkUser('p80b_s23t', true);
      const uOk = await mkUser('p80b_s23o', true);
      const { c: cThrow, G: Gt } = await worthCommunity(uThrow, 'S23T');
      const { c: cOk } = await worthCommunity(uOk, 'S23O');
      const fThrow = await mkFollow(uThrow, cThrow.id, Gt.edgeId, 'weekly', new Date(W.getTime() - 14 * 86400000)); // edge follow → isEdgeVisible is called; earlier → processed first
      await mkFollow(uOk, cOk.id, null, 'weekly', new Date(W.getTime() - 7 * 86400000));
      const orig = changeDigest.isEdgeVisible;
      changeDigest.isEdgeVisible = async (client, edgeId) => { if (edgeId === Gt.edgeId) throw new Error('isEdgeVisible boom'); return orig(client, edgeId); };
      try {
        const stub = makeStub();
        await run(now, [uThrow, uOk], stub);
        check('23 an isEdgeVisible throw records one failed row for that user', (await failedCount(uThrow)) === 1);
        check('23 the throwing user is not advanced', String(await sentThrough(fThrow)) === String(new Date(W.getTime() - 14 * 86400000)));
        check('23 the other user still gets their email', stub.realSends === 1 && stub.emails[0].to.startsWith('p80b_s23o'), stub.emails[0] && stub.emails[0].to);
      } finally {
        changeDigest.isEdgeVisible = orig;
      }
    }

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    if (serverProc) { try { serverProc.kill(); } catch (_) {} }
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-section-80b.md'), `# Phase 80b test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
