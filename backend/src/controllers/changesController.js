// Phase 89: the owner's week note and the public change download, for the "What
// changed" page. getCommunityChanges (the digest read) stays in communitiesController
// and gains `note`/`canEditNote`; the Monday/future check and the "weeks that have
// changes" query are shared in utils/changeWeeks.js, used in all three places.

const pool = require('../config/database');
const { assertCuratedOwner } = require('../utils/communityAccess');
const { mondayUTC, ymdUTC, fetchChangeWeeks, parseWeekParam } = require('../utils/changeWeeks');
const changeDigest = require('../utils/changeDigest');
const changeExport = require('../utils/changeExport');

const NOTE_MAX = 1000;

const changesController = {
  // PUT /api/communities/:id/changes/note  (owners; the admin may only remove).
  // Body { week: 'YYYY-MM-DD', body }. An empty body (after trimming) removes the note.
  // Returns { note: { body } | null }. Only the current text is kept — no earlier
  // version is written anywhere.
  saveWeekNote: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { week, body } = req.body || {};
    try {
      if (!Number.isInteger(communityId)) return res.status(404).json({ error: 'Community not found' });
      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      if (!commRow.rows.length) return res.status(404).json({ error: 'Community not found' });
      const community = commRow.rows[0];
      const userId = req.user.userId;

      // What the caller asked for (trim to decide set vs remove).
      const isString = typeof body === 'string';
      const trimmed = isString ? body.trim() : '';
      const removing = trimmed.length === 0;

      // Permission: owners may set or remove; the site admin may ONLY remove.
      const adminUserId = parseInt(process.env.ADMIN_USER_ID || '0', 10);
      const isAdmin = adminUserId > 0 && userId === adminUserId;
      const ownerCheck = await assertCuratedOwner(community, userId);
      if (!ownerCheck.ok) {
        if (!(isAdmin && community.mode === 'curated' && removing)) {
          return res.status(ownerCheck.status).json({ error: ownerCheck.error, code: ownerCheck.code });
        }
      }

      // Note validation (after permission, so a non-owner learns nothing).
      if (body != null && !isString) return res.status(400).json({ error: 'A note must be text.', code: 'invalid_note' });
      if (trimmed.length > NOTE_MAX) return res.status(400).json({ error: `A note can be at most ${NOTE_MAX} characters.`, code: 'invalid_note' });

      // Week validation: a Monday not in the future, AND a week that has changes.
      const currentMonday = mondayUTC(new Date());
      const parsed = typeof week === 'string' ? parseWeekParam(week, currentMonday) : { ok: false };
      if (!parsed.ok) return res.status(400).json({ error: 'Invalid week', code: 'invalid_week' });
      const changeWeeks = await fetchChangeWeeks(pool, community.id);
      if (!changeWeeks.includes(parsed.week)) {
        return res.status(400).json({ error: 'That week has no changes.', code: 'no_changes' });
      }

      if (removing) {
        await pool.query('DELETE FROM community_week_notes WHERE community_id = $1 AND week = $2', [community.id, parsed.week]);
        return res.json({ note: null });
      }
      await pool.query(
        `INSERT INTO community_week_notes (community_id, week, body, author_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, now(), now())
         ON CONFLICT (community_id, week)
         DO UPDATE SET body = EXCLUDED.body, author_id = EXCLUDED.author_id, updated_at = now()`,
        [community.id, parsed.week, trimmed, userId]
      );
      return res.json({ note: { body: trimmed } });
    } catch (err) {
      console.error('Error saving week note:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/communities/:id/changes/sentences/:sentenceId/hide  (owners and the admin).
  // Phase 91: takes an AI-written sentence away for good. It stays away for as long as the
  // source sends the same sentence (the import keeps the row and its hidden_at). No undo.
  hideSentence: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    try {
      if (!Number.isInteger(communityId)) return res.status(404).json({ error: 'Community not found' });
      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      if (!commRow.rows.length) return res.status(404).json({ error: 'Community not found' });
      const community = commRow.rows[0];
      const userId = req.user.userId;

      const adminUserId = parseInt(process.env.ADMIN_USER_ID || '0', 10);
      const isAdmin = adminUserId > 0 && userId === adminUserId;
      const ownerCheck = await assertCuratedOwner(community, userId);
      if (!ownerCheck.ok && !(isAdmin && community.mode === 'curated')) {
        return res.status(ownerCheck.status).json({ error: ownerCheck.error, code: ownerCheck.code });
      }

      // Anything that is not an id of this community's sentences is simply not found.
      const sentenceId = /^\d{1,10}$/.test(req.params.sentenceId) ? Number(req.params.sentenceId) : 0;
      const hidden = sentenceId > 0 && sentenceId <= 2147483647
        ? await pool.query(
          'UPDATE import_sentences SET hidden_at = COALESCE(hidden_at, now()) WHERE id = $1 AND community_id = $2',
          [sentenceId, community.id]
        )
        : { rowCount: 0 };
      if (!hidden.rowCount) return res.status(404).json({ error: 'This sentence is no longer here.', code: 'sentence_not_found' });
      return res.json({ hidden: true });
    } catch (err) {
      console.error('Error hiding a sentence:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/communities/:slug/changes/download?format=csv|json&week=YYYY-MM-DD (guest).
  // Without `week`, every week with changes, oldest first. The content comes from
  // buildDigest week by week (never from change_events), so the file and the page count
  // the same and nothing removed/hidden/legally-held/erased is in it.
  downloadChanges: async (req, res) => {
    const { slug } = req.params;
    const format = String(req.query.format || '').toLowerCase();
    const weekParam = req.query.week;
    try {
      if (format !== 'csv' && format !== 'json') {
        return res.status(400).json({ error: 'Invalid format', code: 'invalid_format' });
      }
      const commRow = await pool.query(
        'SELECT id, name, slug, mode FROM communities WHERE LOWER(slug) = LOWER($1)',
        [slug]
      );
      if (!commRow.rows.length) return res.status(404).json({ error: 'Community not found' });
      const community = commRow.rows[0];
      if (community.mode !== 'curated') {
        return res.status(404).json({ error: 'Change history is only kept for curated communities.', code: 'curated_only' });
      }

      const currentMonday = mondayUTC(new Date());
      const base = (process.env.FRONTEND_BASE_URL || 'https://orcaconcepts.org').replace(/\/+$/, '');

      let weekStrs;
      let single = null;
      if (weekParam !== undefined && weekParam !== null && String(weekParam).length > 0) {
        const parsed = parseWeekParam(weekParam, currentMonday);
        if (!parsed.ok) return res.status(400).json({ error: 'Invalid week', code: 'invalid_week' });
        single = parsed.week;
        weekStrs = [parsed.week];
      } else {
        weekStrs = await fetchChangeWeeks(pool, community.id); // oldest first
      }

      const hsRes = await pool.query('SELECT MIN(created_at) AS t FROM change_batches WHERE community_id = $1', [community.id]);
      const historyStartedOn = hsRes.rows[0].t ? ymdUTC(new Date(hsRes.rows[0].t)) : null;

      // Build the weeks one after another (not concurrently): buildDigest is cached, and
      // a whole-history download should not launch every week's digest at once.
      const weeks = [];
      for (const w of weekStrs) {
        const from = new Date(w + 'T00:00:00.000Z');
        const to = new Date(from.getTime() + 7 * 86400000);
        // eslint-disable-next-line no-await-in-loop
        const digest = await changeDigest.buildDigest(pool, { communityId: community.id, from, to });
        weeks.push(changeExport.weekEntry({
          digest, week: w, weekEnd: ymdUTC(to),
          complete: from.getTime() !== currentMonday.getTime(), base,
        }));
      }

      const obj = changeExport.buildExportObject({
        communityName: community.name, slug: community.slug, weeks,
        historyStartedOn, generatedOn: ymdUTC(new Date()), base,
      });

      const filePart = single ? single : 'all';
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${community.slug}-changes-${filePart}.json"`);
        return res.send(JSON.stringify(obj, null, 2));
      }
      const csv = changeExport.toCsv(obj);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${community.slug}-changes-${filePart}.csv"`);
      return res.send(csv);
    } catch (err) {
      console.error('Error building change download:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = changesController;
