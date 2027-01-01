// Phase 80b: the scheduled sender. Every few minutes it finds the follows that are
// due, builds one email per person, sends it (or writes a preview), then records the
// send and moves each covered follow's `sent_through` forward — in that order, so a
// crash never loses or repeats an email. It sends NOTHING unless the server started it
// (UPDATE_EMAILS_ENABLED=true); server.js owns that.
//
// Every function takes the current time as an argument so tests can set it. The
// database, the email sender, the preview folder, the daily cap and the clock are all
// injectable through `deps`.
//
// See PHASE_80_EMAIL_UPDATES.md for the rules encoded here (due times, coverage,
// retries, idempotency, the daily limit, preview mode).

const fs = require('fs');
const path = require('path');
const defaultPool = require('../config/database');
const changeDigest = require('./changeDigest');
const { buildUpdateEmail, digestWorthSending } = require('./updateEmail');
const emailStopToken = require('./emailStopToken');
const { sendRawEmail } = require('./email');

const RUN_INTERVAL_MS = 5 * 60 * 1000;      // run every 5 minutes
const ADVISORY_KEY = [8008, 80800];          // one sender at a time (pg_try_advisory_lock)
const RETENTION_DAYS = 90;                   // delete update_emails rows older than this
const MAX_FAILURES = 5;                       // give up after 5 failures in a row for a period
const RETRY_AFTER_MS = 60 * 60 * 1000;        // wait an hour before retrying a failed send
const SEND_SPACING_MS = 200;                  // <= 5 sends per second

const THIRTY_MIN = 30 * 60 * 1000;
const THREE_HOURS = 3 * 60 * 60 * 1000;
const TEN_MIN = 10 * 60 * 1000;
const THIRTEEN_HOURS = 13 * 60 * 60 * 1000;

// ── Time helpers (UTC) ───────────────────────────────────────────────────────
function dayUTC(d) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }
function mondayUTC(d) {
  const x = dayUTC(d);
  const dow = x.getUTCDay();
  x.setUTCDate(x.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return x;
}
const ymd = (d) => d.toISOString().slice(0, 10);
const weekMondayFor = (to) => ymd(mondayUTC(new Date(to.getTime() - 1))); // the Monday of the week `to` ends in

// ── Due computation ────────────────────────────────────────────────────────
// Returns { due, from, to } (from = the follow's sent_through). For 'every', pass the
// community's user/import batch created_at list (>= sent_through, ascending).
function computeDue(follow, now, everyBatches) {
  const st = new Date(follow.sent_through);
  const t = now.getTime();
  if (follow.frequency === 'weekly') {
    const W = mondayUTC(now);
    if (t >= W.getTime() + THIRTEEN_HOURS && st < W) return { due: true, from: st, to: W };
    return { due: false };
  }
  if (follow.frequency === 'daily') {
    const D = dayUTC(now);
    if (t >= D.getTime() + THIRTEEN_HOURS && st < D) return { due: true, from: st, to: D };
    return { due: false };
  }
  // every
  const batches = (everyBatches || []).map((b) => new Date(b).getTime()).sort((a, b) => a - b);
  if (!batches.length) return { due: false };
  const newest = batches[batches.length - 1];
  const oldest = batches[0];
  const due = (t - newest) > THIRTY_MIN || (t - oldest) > THREE_HOURS;
  if (!due) return { due: false };
  // to = 1 ms after the newest batch that is more than 10 minutes old. NEVER the
  // current moment: a batch is stamped when its transaction starts, so a late-
  // finishing import could be skipped if the cutoff were "now".
  let cutoff = null;
  for (const b of batches) if (t - b > TEN_MIN && (cutoff == null || b > cutoff)) cutoff = b;
  if (cutoff == null) return { due: false };
  return { due: true, from: st, to: new Date(cutoff + 1) };
}

const isPrefix = (pre, full) => pre.length <= full.length && pre.every((v, i) => v === full[i]);

// ── Default email sender (Resend, or preview-to-disk) ─────────────────────────
function writePreview(dir, name, subject, html, text) {
  fs.mkdirSync(dir, { recursive: true });
  const safe = name.replace(/[^a-zA-Z0-9_.-]/g, '_');
  fs.writeFileSync(path.join(dir, `${safe}.html`), html, 'utf8');
  fs.writeFileSync(path.join(dir, `${safe}.txt`), `Subject: ${subject}\n\n${text}`, 'utf8');
}

// ── The run ──────────────────────────────────────────────────────────────────
// runOnce(now, deps) does one pass. deps (all optional):
//   pool, baseUrl, perDay, previewDir, sleep, logger, sendEmail, onBeforeRecord.
// Returns a summary { skipped?, sent, advanced, failed, limited }.
async function runOnce(now, deps = {}) {
  const pool = deps.pool || defaultPool;
  const baseUrl = (deps.baseUrl || process.env.FRONTEND_BASE_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const perDay = deps.perDay != null ? deps.perDay : parseInt(process.env.UPDATE_EMAILS_PER_DAY || '80', 10);
  const previewDir = deps.previewDir !== undefined ? deps.previewDir : (process.env.UPDATE_EMAIL_PREVIEW_DIR || null);
  // Phase 81b: the footer postal address (a PO box in production). Injectable for tests.
  const postalAddress = deps.postalAddress !== undefined ? deps.postalAddress : (process.env.UPDATE_EMAILS_POSTAL_ADDRESS || '');
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const logger = deps.logger || console;

  async function doSend(args) {
    if (deps.sendEmail) return deps.sendEmail(args);
    if (previewDir) {
      writePreview(previewDir, args.previewName, args.subject, args.html, args.text);
      return { success: true, id: 'preview', preview: true };
    }
    return sendRawEmail(args);
  }

  const summary = { sent: 0, advanced: 0, failed: 0, limited: false };

  // Only one sender at a time.
  const lockClient = await pool.connect();
  let locked = false;
  try {
    locked = (await lockClient.query('SELECT pg_try_advisory_lock($1, $2) AS ok', ADVISORY_KEY)).rows[0].ok;
    if (!locked) return { skipped: 'locked', ...summary };

    // 90-day cleanup of the send log.
    await pool.query('DELETE FROM update_emails WHERE created_at < $1', [new Date(now.getTime() - RETENTION_DAYS * 86400000)]);

    // Daily cap, counted from today's sent rows (UTC day).
    const dayStart = dayUTC(now);
    const sentTodayRow = await pool.query(
      "SELECT COUNT(*)::int AS c FROM update_emails WHERE status = 'sent' AND created_at >= $1",
      [dayStart]
    );
    const sentToday = sentTodayRow.rows[0].c;
    let localSent = 0;

    // Candidate users: those with a verified email address and at least one follow.
    let users = (await pool.query(
      `SELECT DISTINCT f.user_id, u.email
         FROM update_follows f JOIN users u ON u.id = f.user_id
        WHERE u.email IS NOT NULL AND u.email_verified_at IS NOT NULL`
    )).rows;
    // Test-only: restrict to specific users so one run does not touch unrelated data.
    if (Array.isArray(deps.userIds)) {
      const allow = new Set(deps.userIds);
      users = users.filter((u) => allow.has(u.user_id));
    }

    // Per-community batch cache (for 'every' follows), within this run.
    const everyBatchCache = new Map();
    async function everyBatches(communityId, sinceTs) {
      const keyC = `${communityId}`;
      let all = everyBatchCache.get(keyC);
      if (!all) {
        all = (await pool.query(
          `SELECT created_at FROM change_batches
            WHERE community_id = $1 AND source IN ('user','import')
            ORDER BY created_at`,
          [communityId]
        )).rows.map((r) => r.created_at);
        everyBatchCache.set(keyC, all);
      }
      return all.filter((c) => new Date(c) >= sinceTs);
    }

    // ── Phase A: determine each user's due follows (cheap; no digests), to order by
    // longest waiting first. ──
    const perUser = [];
    for (const u of users) {
      const follows = (await pool.query(
        `SELECT f.id, f.community_id, f.edge_id, f.frequency, f.sent_through,
                comm.slug AS community_slug, comm.name AS community_name, comm.mode
           FROM update_follows f JOIN communities comm ON comm.id = f.community_id
          WHERE f.user_id = $1`,
        [u.user_id]
      )).rows;
      const due = [];
      for (const f of follows) {
        if (f.mode !== 'curated') continue; // only curated communities
        const batches = f.frequency === 'every' ? await everyBatches(f.community_id, new Date(f.sent_through)) : null;
        const d = computeDue(f, now, batches);
        if (d.due) due.push({ follow: f, from: d.from, to: d.to });
      }
      if (due.length) {
        const minFrom = due.reduce((m, x) => (x.from < m ? x.from : m), due[0].from);
        perUser.push({ userId: u.user_id, email: u.email, due, minFrom });
      }
    }
    perUser.sort((a, b) => a.minFrom - b.minFrom); // longest waiting first

    // ── Phase B: process in order. ──
    for (const entry of perUser) {
      // The user's whole due period, from Phase A data (independent of isEdgeVisible),
      // so it is known even if resolving a follow's visibility throws. Used for the
      // retry gate and for any 'failed' row.
      const userPeriodFrom = entry.due.reduce((m, x) => (x.from < m ? x.from : m), entry.due[0].from);
      const userPeriodTo = entry.due.reduce((m, x) => (x.to > m ? x.to : m), entry.due[0].to);
      const allDueIds = entry.due.map((x) => x.follow.id).sort((a, b) => a - b);
      const ownToList = entry.due.map((x) => ({ id: x.follow.id, to: x.to }));

      // Fix 4: one user's failure must never end the whole run. The entire turn — the
      // retry-gate query, resolving visibility, building digests and the email, and the
      // advanceFollows calls — is wrapped. A throw is logged and recorded as a build
      // 'failed' row (one-hour wait, 5-try give-up), and the next user is processed.
      // Sending/recording keeps its own inner try that does NOT record a failed row (a
      // post-send crash should retry immediately via the idempotency key).
      try {
        // Retry gate, keyed on the user's period — checked BEFORE building any digest.
        const fails = (await pool.query(
          `SELECT created_at FROM update_emails
            WHERE user_id = $1 AND status = 'failed' AND period_from = $2 AND period_to = $3
            ORDER BY created_at DESC`,
          [entry.userId, userPeriodFrom, userPeriodTo]
        )).rows;
        if (fails.length >= MAX_FAILURES) {
          logger.warn(`[updateSender] giving up on user ${entry.userId} after ${fails.length} failures; moving on.`);
          await advanceFollows(pool, ownToList); // stop retrying this period
          summary.advanced += ownToList.length;
          continue;
        }
        if (fails.length >= 1 && (now.getTime() - new Date(fails[0].created_at).getTime()) < RETRY_AFTER_MS) {
          continue; // wait the hour; leave everything due
        }

        // Resolve each due follow's visibility and live path (BEFORE any digest), so
        // coverage can be decided before building digests (fix 3). An isEdgeVisible
        // throw here falls to the outer catch as a build failure (fix 4).
        const dueFollows = [];
        for (const d of entry.due) {
          const f = d.follow;
          let visible = false, conceptId = null, livePath = null, qName = null, qGraphPath = null;
          if (f.edge_id != null) {
            const v = await changeDigest.isEdgeVisible(pool, f.edge_id);
            if (v && v.visible) { visible = true; conceptId = v.conceptId; qName = v.name; qGraphPath = v.graphPath; livePath = [...v.graphPath, v.conceptId]; }
          } else {
            visible = true; // a whole-community follow is always "visible"
          }
          dueFollows.push({
            id: f.id, communityId: f.community_id, communitySlug: f.community_slug, communityName: f.community_name,
            frequency: f.frequency, edgeId: f.edge_id, from: d.from, to: d.to, visible, conceptId, livePath, qName, qGraphPath,
          });
        }

        // Coverage per (community, frequency) bucket — decided BEFORE building digests.
        const buckets = new Map();
        for (const df of dueFollows) {
          const k = `${df.communityId}|${df.frequency}`;
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k).push(df);
        }
        const specs = []; // { scopeEdgeId, kind, title, slug, communityId, conceptId, path, frequency, from, to, covered }
        const advanceTo = new Map(); // followId -> Date it advances to
        for (const bucket of buckets.values()) {
          const communityFollow = bucket.find((x) => x.edgeId == null);
          if (communityFollow) {
            // The community follow covers the whole bucket.
            const covered = bucket;
            const from = covered.reduce((m, x) => (x.from < m ? x.from : m), covered[0].from);
            const to = covered.reduce((m, x) => (x.to > m ? x.to : m), covered[0].to);
            covered.forEach((x) => advanceTo.set(x.id, to));
            specs.push({ scopeEdgeId: null, kind: 'community', title: communityFollow.communityName, slug: communityFollow.communitySlug, communityId: communityFollow.communityId, conceptId: null, path: null, frequency: communityFollow.frequency, from, to, covered });
          } else {
            // Each visible question follow is covered by its topmost visible followed
            // ancestor in the bucket (or itself). Invisible follows are advance-only.
            const visibleQ = bucket.filter((x) => x.visible && x.livePath);
            bucket.filter((x) => !(x.visible && x.livePath)).forEach((x) => advanceTo.set(x.id, x.to));
            const topmost = visibleQ.filter((v) => !visibleQ.some((o) => o !== v && isPrefix(o.livePath, v.livePath) && o.livePath.length < v.livePath.length));
            for (const S of topmost) {
              const covered = visibleQ.filter((v) => isPrefix(S.livePath, v.livePath) &&
                !topmost.some((o) => o !== S && isPrefix(o.livePath, v.livePath) && o.livePath.length > S.livePath.length));
              const from = covered.reduce((m, x) => (x.from < m ? x.from : m), S.from);
              const to = covered.reduce((m, x) => (x.to > m ? x.to : m), S.to);
              covered.forEach((x) => advanceTo.set(x.id, to));
              specs.push({ scopeEdgeId: S.edgeId, kind: 'question', title: S.qName, slug: S.communitySlug, communityId: S.communityId, conceptId: S.conceptId, path: S.qGraphPath, frequency: S.frequency, from, to, covered });
            }
          }
        }

        // Build ONE digest per section over its covered follows' [earliest from, latest
        // to]; keep only the worthy sections. The same range is shown as the dates.
        const sections = [];
        for (const spec of specs) {
          const digest = await changeDigest.buildDigest(pool, { communityId: spec.communityId, from: spec.from, to: spec.to, scopeEdgeId: spec.scopeEdgeId });
          if (!digestWorthSending(digest)) continue; // covered follows are advance-only (already in advanceTo)
          const wkMon = mondayUTC(new Date(spec.to.getTime() - 1));
          const spansWeeks = spec.from < wkMon;
          // Phase 89a: a community section covering one week carries that week's owner
          // note (its beginning is shown between the dates and the counts). Never for a
          // question section, and never when the section spans more than one week.
          let ownerNote = null;
          if (spec.kind === 'community' && !spansWeeks) {
            const nr = await pool.query(
              'SELECT body FROM community_week_notes WHERE community_id = $1 AND week = $2',
              [spec.communityId, ymd(wkMon)]
            );
            ownerNote = nr.rows[0] ? nr.rows[0].body : null;
          }
          sections.push({
            kind: spec.kind, title: spec.title, slug: spec.slug, communityId: spec.communityId,
            conceptId: spec.conceptId, path: spec.path, frequency: spec.frequency,
            periodFrom: spec.from, periodTo: spec.to,
            changesWeekMonday: ymd(wkMon), spansWeeks,
            digest, coveredFollowIds: spec.covered.map((x) => x.id), ownerNote,
          });
        }

        const advanceList = dueFollows.map((x) => ({ id: x.id, to: advanceTo.get(x.id) || x.to }));

        // Nothing worth sending → advance the covered follows without an email.
        if (sections.length === 0) {
          await advanceFollows(pool, advanceList);
          summary.advanced += advanceList.length;
          continue;
        }

        // Daily cap: stop the whole run (follows stay due, longest-waiting goes first
        // next time).
        if (sentToday + localSent >= perDay) {
          logger.warn(`[updateSender] daily limit of ${perDay} reached; some users remain. Stopping.`);
          summary.limited = true;
          break;
        }

        const allCovered = [...new Set(sections.flatMap((s) => s.coveredFollowIds))].sort((a, b) => a - b);
        const token = emailStopToken.create(allCovered);
        const email = buildUpdateEmail({
          sections, baseUrl,
          stopUrl: `${baseUrl}/email-updates/stop?token=${token}`,
          profileUrl: `${baseUrl}/profile/${entry.userId}`,
          postalAddress, // Phase 81b
          sizeLimit: deps.sizeLimit, // undefined → the default 85 KB (a demo may lower it)
        });
        const idempotencyKey = `${entry.userId}:${allCovered.join('-')}:${userPeriodTo.toISOString()}`;
        const headers = {
          'List-Unsubscribe': `<${baseUrl}/api/follows/stop?token=${token}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        };

        // Send and record. A crash here (e.g. between sending and recording) is only
        // logged — sent_through is left alone and the idempotency key stops a re-send on
        // the next run. It is NOT recorded as a 'failed' row (that is for build errors
        // and real send failures), so the retry is immediate.
        try {
          await sleep(SEND_SPACING_MS); // <= 5 sends/sec
          const result = await doSend({
            to: entry.email, subject: email.subject, html: email.html, text: email.text,
            headers, idempotencyKey, previewName: `${entry.userId}-${userPeriodTo.toISOString().replace(/[:.]/g, '-')}`,
          });

          // A crash between sending and recording must not re-send (the idempotency key
          // protects Resend). This hook lets a test simulate that crash.
          if (deps.onBeforeRecord) await deps.onBeforeRecord({ userId: entry.userId, idempotencyKey });

          if (result && result.success) {
            await recordSent(pool, { userId: entry.userId, followIds: allCovered, periodFrom: userPeriodFrom, periodTo: userPeriodTo, providerId: result.id || null, advanceList, now });
            localSent++;
            summary.sent++;
            summary.advanced += advanceList.length;
          } else {
            await pool.query(
              `INSERT INTO update_emails (user_id, follow_ids, period_from, period_to, status, error, created_at)
               VALUES ($1, $2, $3, $4, 'failed', $5, $6)`,
              [entry.userId, allDueIds, userPeriodFrom, userPeriodTo, (result && result.error) ? String(result.error).slice(0, 500) : 'unknown', now]
            );
            summary.failed++;
          }
        } catch (sendErr) {
          logger.error(`[updateSender] user ${entry.userId} send/record crashed:`, sendErr.message);
          // Leave sent_through alone so this user is retried next run (dedup protects it).
        }
      } catch (err) {
        // Build failure (incl. an isEdgeVisible, retry-query or advanceFollows error):
        // record a 'failed' row and move to the next user (fix 4 / fix 5).
        logger.error(`[updateSender] user ${entry.userId} failed:`, err.message);
        try {
          await pool.query(
            `INSERT INTO update_emails (user_id, follow_ids, period_from, period_to, status, error, created_at)
             VALUES ($1, $2, $3, $4, 'failed', $5, $6)`,
            [entry.userId, allDueIds, userPeriodFrom, userPeriodTo, String(err.message || 'build error').slice(0, 500), now]
          );
          summary.failed++;
        } catch (e2) { logger.error('[updateSender] could not record failure:', e2.message); }
        continue;
      }
    }

    return summary;
  } finally {
    if (locked) { try { await lockClient.query('SELECT pg_advisory_unlock($1, $2)', ADVISORY_KEY); } catch (_) {} }
    lockClient.release();
  }
}

// Move follows' sent_through forward, in one transaction. `advanceList` is
// [{ id, to }] — each follow advances to the `to` chosen for its section (so merged
// follows all move to the section's latest `to`), or its own `to` when advance-only.
async function advanceFollows(pool, advanceList) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const a of advanceList) {
      await client.query('UPDATE update_follows SET sent_through = $1 WHERE id = $2', [a.to, a.id]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Write the send log row AND advance every covered follow's sent_through — one
// transaction, so a crash cannot record a send without closing the period or vice
// versa.
async function recordSent(pool, { userId, followIds, periodFrom, periodTo, providerId, advanceList, now }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO update_emails (user_id, follow_ids, period_from, period_to, status, provider_id, created_at)
       VALUES ($1, $2, $3, $4, 'sent', $5, $6)`,
      [userId, followIds, periodFrom, periodTo, providerId, now || new Date()]
    );
    for (const a of advanceList) {
      await client.query('UPDATE update_follows SET sent_through = $1 WHERE id = $2', [a.to, a.id]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ── Timer control (server.js) ─────────────────────────────────────────────────
let timer = null;
function start(deps = {}) {
  if (timer) return timer;
  const tick = () => {
    runOnce(new Date(), deps).catch((err) => console.error('[updateSender] run error:', err.message));
  };
  timer = setInterval(tick, deps.intervalMs || RUN_INTERVAL_MS);
  if (timer.unref) timer.unref(); // don't keep the process alive just for this
  // Kick off a first run shortly after boot.
  const first = setTimeout(tick, 15 * 1000);
  if (first.unref) first.unref();
  return timer;
}
function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = {
  runOnce, start, stop, computeDue, mondayUTC, dayUTC, weekMondayFor,
  ADVISORY_KEY, RUN_INTERVAL_MS, RETENTION_DAYS, MAX_FAILURES,
};
