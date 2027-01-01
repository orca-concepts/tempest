const pool = require('../config/database');
const { isOwner, assertCuratedOwner } = require('../utils/communityAccess');
const communityCopy = require('../utils/communityCopy');
const pgRateLimitStore = require('../utils/pgRateLimitStore');
const changeDigest = require('../utils/changeDigest');
const { loadSentences } = require('../utils/changeSentences');
const safeBrowsing = require('../utils/safeBrowsing');
const { fetchChangeWeeks, parseWeekParam } = require('../utils/changeWeeks');

// Phase 84b: "How this graph is made". The allowed method parts and their character
// limits. Any other key is refused. `differs` may be set only on a copy.
const METHOD_PARTS = { differs: 300, papers: 1000, placement: 1000, answers: 1000, checks: 1000, tool: 200, tool_url: 2048 };
// Order-independent comparison, so a no-op save does not bump method_updated_at.
function normMethod(m) {
  if (!m || typeof m !== 'object') return null;
  const keys = Object.keys(m).sort();
  if (keys.length === 0) return null;
  const o = {};
  for (const k of keys) o[k] = m[k];
  return JSON.stringify(o);
}

// Phase 79a: a week runs Monday 00:00 UTC to the next Monday. mondayUTC returns the
// Monday 00:00 UTC of the week containing the given Date.
function mondayUTC(d) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = x.getUTCDay(); // 0 Sun .. 6 Sat
  x.setUTCDate(x.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return x;
}
const ymdUTC = (d) => d.toISOString().slice(0, 10);

// Derive a URL-safe slug from a community name. Uniqueness is enforced by the
// caller (append -2, -3, ... on collision).
function slugify(name) {
  return (
    String(name)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 255) || 'community'
  );
}

const communitiesController = {
  // List all communities (guest-accessible) with concept + root counts.
  // Phase 72a: returns `mode`, and `is_owner` for the logged-in user.
  listCommunities: async (req, res) => {
    try {
      const userId = req.user ? req.user.userId : null;
      const result = await pool.query(
        `SELECT comm.id, comm.name, comm.slug, comm.description, comm.mode, comm.created_at,
                comm.copied_from_name, comm.copied_at, src.slug AS copied_from_slug,
                (SELECT COUNT(*) FROM concepts c WHERE c.community_id = comm.id) AS concept_count,
                (SELECT COUNT(*) FROM edges e
                   JOIN concepts c ON c.id = e.child_id
                  WHERE c.community_id = comm.id
                    AND e.parent_id IS NULL AND e.graph_path = '{}' AND e.is_hidden = false
                ) AS root_count,
                EXISTS (
                  SELECT 1 FROM community_owners co
                  WHERE co.community_id = comm.id AND co.user_id = $1
                ) AS is_owner,
                EXISTS (
                  SELECT 1 FROM community_contributors cc
                  WHERE cc.community_id = comm.id AND cc.user_id = $1
                ) AS is_contributor
         FROM communities comm
         LEFT JOIN communities src ON src.id = comm.copied_from_id
         ORDER BY comm.name`,
        [userId]
      );
      res.json({ communities: result.rows });
    } catch (error) {
      console.error('Error listing communities:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Resolve a slug to a community (guest-accessible). Frontend uses the id to
  // scope root/search/create calls. Phase 72a: returns `mode`, `is_owner`,
  // and the full `owners` list.
  getCommunityBySlug: async (req, res) => {
    const { slug } = req.params;
    try {
      const userId = req.user ? req.user.userId : null;
      const result = await pool.query(
        `SELECT comm.id, comm.name, comm.slug, comm.description, comm.mode, comm.created_at,
                comm.copied_from_name, comm.copied_at, src.slug AS copied_from_slug,
                comm.method, comm.method_updated_at,
                EXISTS (
                  SELECT 1 FROM community_owners co
                  WHERE co.community_id = comm.id AND co.user_id = $2
                ) AS is_owner,
                EXISTS (
                  SELECT 1 FROM community_contributors cc
                  WHERE cc.community_id = comm.id AND cc.user_id = $2
                ) AS is_contributor
         FROM communities comm
         LEFT JOIN communities src ON src.id = comm.copied_from_id
         WHERE LOWER(comm.slug) = LOWER($1)`,
        [slug, userId]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = result.rows[0];

      // Phase 84b: "How this graph is made" is shown only for curated communities.
      if (community.mode !== 'curated') {
        community.method = null;
        community.method_updated_at = null;
      }

      // Owner and contributor usernames are a membership detail; return the rosters
      // only to owners of this community. Readers and guests get is_owner /
      // is_contributor flags but no lists (Phase 77 mirrors the Phase 72a rule).
      if (userId && (await isOwner(community.id, userId))) {
        // LEFT JOIN users through the SET NULL added_by/user_id provenance.
        const owners = await pool.query(
          `SELECT co.user_id, co.is_lead, u.username, u.orcid_id
             FROM community_owners co
             LEFT JOIN users u ON u.id = co.user_id
            WHERE co.community_id = $1
            ORDER BY u.username`,
          [community.id]
        );
        community.owners = owners.rows.map((o) => ({
          userId: o.user_id,
          username: o.username,
          orcidId: o.orcid_id,
          isLead: o.is_lead, // Phase 78b
        }));
        const contributors = await pool.query(
          `SELECT cc.user_id, u.username, u.orcid_id
             FROM community_contributors cc
             LEFT JOIN users u ON u.id = cc.user_id
            WHERE cc.community_id = $1
            ORDER BY u.username`,
          [community.id]
        );
        community.contributors = contributors.rows.map((c) => ({
          userId: c.user_id,
          username: c.username,
          orcidId: c.orcid_id,
        }));
      }

      // Phase 79a: curated communities report when they were last changed (newest
      // batch that is not baseline/copy), so the community page can link to the
      // weekly "What changed" page. Null when there are no recorded changes yet.
      if (community.mode === 'curated') {
        const lc = await pool.query(
          `SELECT MAX(created_at) AS t FROM change_batches
            WHERE community_id = $1 AND source NOT IN ('baseline', 'copy')`,
          [community.id]
        );
        community.last_changed_at = lc.rows[0].t || null;
      }

      res.json({ community });
    } catch (error) {
      console.error('Error fetching community:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 79a: the weekly "What changed" digest for a curated community (guest).
  // GET /api/communities/:slug/changes[?week=YYYY-MM-DD]. A week is its Monday,
  // 00:00 UTC to the next Monday. Returns { community, week, weekEnd, isCurrentWeek,
  // previousWeek, nextWeek, lastChangedAt, historyStartedOn, digest }. No week param
  // → the most recent week that has changes (week: null if none). 400 invalid_week;
  // 404 unknown slug or open community (curated_only). No usernames/ids/batch ids.
  getCommunityChanges: async (req, res) => {
    const { slug } = req.params;
    const weekParam = req.query.week;
    try {
      const commRow = await pool.query(
        'SELECT id, name, slug, mode FROM communities WHERE LOWER(slug) = LOWER($1)',
        [slug]
      );
      if (commRow.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = commRow.rows[0];
      if (community.mode !== 'curated') {
        return res.status(404).json({ error: 'Change history is only kept for curated communities.', code: 'curated_only' });
      }

      const currentMonday = mondayUTC(new Date());

      // Weeks (Mondays, UTC) that have at least one real change (not baseline/copy).
      // Phase 89: the query lives in changeWeeks.js, shared with the note + download.
      const changeWeeks = await fetchChangeWeeks(pool, community.id);

      // lastChangedAt + historyStartedOn.
      const lcRes = await pool.query(
        `SELECT MAX(created_at) AS t FROM change_batches
          WHERE community_id = $1 AND source NOT IN ('baseline', 'copy')`,
        [community.id]
      );
      const lastChangedAt = lcRes.rows[0].t || null;
      const hsRes = await pool.query(
        `SELECT MIN(created_at) AS t FROM change_batches WHERE community_id = $1`,
        [community.id]
      );
      const historyStartedOn = hsRes.rows[0].t ? ymdUTC(new Date(hsRes.rows[0].t)) : null;

      // Resolve the week to show. Phase 89: the Monday/future check is in changeWeeks.js.
      let weekStr;
      if (weekParam !== undefined && weekParam !== null && String(weekParam).length > 0) {
        const parsed = parseWeekParam(weekParam, currentMonday);
        if (!parsed.ok) return res.status(400).json({ error: 'Invalid week', code: 'invalid_week' });
        weekStr = parsed.week;
      } else {
        // Most recent week with changes (or null if the community has no changes yet).
        weekStr = changeWeeks.length ? changeWeeks[changeWeeks.length - 1] : null;
      }

      // Phase 89a: the owner's note for the resolved week, and whether this requester
      // may edit it (an owner of the community). Only a week that has a page can carry
      // a note, so weekStr === null → no note. No author is ever returned.
      const userId = req.user ? req.user.userId : null;
      // Only where a note can be saved: a week opened by address may have no changes.
      const ownsIt = userId ? await isOwner(community.id, userId) : false;
      const canEditNote = ownsIt && weekStr !== null && changeWeeks.includes(weekStr);
      // Phase 91: owners and the site's admin can take an AI-written sentence away.
      const adminUserId = parseInt(process.env.ADMIN_USER_ID || '0', 10);
      const canHideSentences = ownsIt || (adminUserId > 0 && userId === adminUserId);
      let note = null;
      if (weekStr !== null) {
        const nr = await pool.query(
          'SELECT body FROM community_week_notes WHERE community_id = $1 AND week = $2',
          [community.id, weekStr]
        );
        if (nr.rows.length) note = { body: nr.rows[0].body };
      }

      if (weekStr === null) {
        return res.json({
          community: { id: community.id, name: community.name, slug: community.slug, mode: community.mode },
          week: null, weekEnd: null, isCurrentWeek: false,
          previousWeek: null, nextWeek: null, lastChangedAt, historyStartedOn, digest: null,
          note: null, canEditNote, canHideSentences,
        });
      }

      const from = new Date(weekStr + 'T00:00:00.000Z');
      const to = new Date(from.getTime() + 7 * 86400000);
      const full = await changeDigest.buildDigest(pool, { communityId: community.id, from, to });
      // Phase 82: the dashboard reads only counts, totals, lists, edits and sinceRemoved.
      // Drop the legacy `groups`, `highlights` and `topChanges` (the email builds its own
      // digest, so this does not affect it), and drop `edits.moved` since `lists.moved`
      // is the same list — the response repeated it otherwise.
      const { moved: _droppedMoved, ...editsRest } = full.edits;
      const digest = {
        counts: full.counts,
        totals: full.totals,
        lists: full.lists,
        edits: editsRest,
        // Phase 85c: the folded-up tidying (grouped/moved whose cause is tidy_up).
        tidied: full.tidied,
        sinceRemoved: full.sinceRemoved,
        // Phase 91: read on every request, never written into the cached digest.
        sentences: await loadSentences(pool, community.id, full.lists),
      };

      const previousWeek = [...changeWeeks].reverse().find((w) => w < weekStr) || null;
      const nextWeek = changeWeeks.find((w) => w > weekStr) || null;

      // Phase 82c: every week with changes, newest first, for the week menu.
      const weeks = [...changeWeeks].reverse().map((w) => ({
        week: w,
        weekEnd: ymdUTC(new Date(new Date(w + 'T00:00:00.000Z').getTime() + 7 * 86400000)),
      }));

      res.json({
        community: { id: community.id, name: community.name, slug: community.slug, mode: community.mode },
        week: weekStr,
        weekEnd: ymdUTC(to),
        isCurrentWeek: from.getTime() === currentMonday.getTime(),
        previousWeek,
        nextWeek,
        weeks,
        lastChangedAt,
        historyStartedOn,
        digest,
        note,
        canEditNote,
        canHideSentences,
      });
    } catch (error) {
      console.error('Error building change digest:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Create a community (requires login). Phase 72a: `mode` is chosen here and
  // fixed; the creator becomes the first owner in the same transaction.
  createCommunity: async (req, res) => {
    const { name, description, mode } = req.body;
    try {
      if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Name is required' });
      }
      if (name.length > 255) {
        return res.status(400).json({ error: 'Community name must be 255 characters or fewer' });
      }
      const communityMode = mode === undefined || mode === null ? 'open' : mode;
      if (communityMode !== 'open' && communityMode !== 'curated') {
        return res.status(400).json({ error: "mode must be 'open' or 'curated'" });
      }
      const trimmedName = name.trim();
      const baseSlug = slugify(trimmedName);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const nameClash = await client.query(
          'SELECT id FROM communities WHERE LOWER(name) = LOWER($1)',
          [trimmedName]
        );
        if (nameClash.rows.length > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'A community with this name already exists' });
        }

        // Ensure a unique slug (append -2, -3, ... on collision).
        let slug = baseSlug;
        let suffix = 2;
        // eslint-disable-next-line no-constant-condition
        while (true) {
          const slugClash = await client.query(
            'SELECT id FROM communities WHERE LOWER(slug) = LOWER($1)',
            [slug]
          );
          if (slugClash.rows.length === 0) break;
          slug = `${baseSlug}-${suffix++}`;
        }

        const insert = await client.query(
          `INSERT INTO communities (name, slug, description, mode, created_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, name, slug, description, mode, created_at`,
          [trimmedName, slug, description ? description.trim() : null, communityMode, req.user.userId]
        );

        // The creator is the first owner and the lead (Phase 78b), in both modes.
        await client.query(
          `INSERT INTO community_owners (community_id, user_id, added_by, is_lead)
           VALUES ($1, $2, $2, true) ON CONFLICT DO NOTHING`,
          [insert.rows[0].id, req.user.userId]
        );

        await client.query('COMMIT');
        const community = insert.rows[0];
        community.is_owner = true;
        res.status(201).json({ community });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error creating community:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Rename a curated community (owners only). The slug NEVER changes, so existing
  // /c/:slug share links keep working. Name follows the same rules as create
  // (trimmed, non-empty, ≤255, case-insensitive unique). Description is optional:
  // omitted leaves it unchanged; provided (incl. empty) replaces it.
  renameCommunity: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { name, description } = req.body;
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }

      // Load the community for its mode (needed by the curated-owner gate).
      const commRow = await pool.query(
        'SELECT id, mode FROM communities WHERE id = $1',
        [communityId]
      );
      if (commRow.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }

      // Curated-only, owners-only: open → 403 curated_only, non-owner → 403 curated_owner_only.
      const gate = await assertCuratedOwner(commRow.rows[0], req.user.userId);
      if (!gate.ok) {
        return res.status(gate.status).json({ error: gate.error, code: gate.code });
      }

      if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Name is required' });
      }
      if (name.length > 255) {
        return res.status(400).json({ error: 'Community name must be 255 characters or fewer' });
      }
      const trimmedName = name.trim();

      // Case-insensitive uniqueness, excluding this community itself.
      const nameClash = await pool.query(
        'SELECT id FROM communities WHERE LOWER(name) = LOWER($1) AND id <> $2',
        [trimmedName, communityId]
      );
      if (nameClash.rows.length > 0) {
        return res.status(409).json({ error: 'A community with this name already exists' });
      }

      // description: omitted → unchanged; provided → set (empty string becomes null).
      const descProvided = description !== undefined;
      const newDescription = descProvided ? (description && description.trim() ? description.trim() : null) : null;

      const updated = await pool.query(
        descProvided
          ? `UPDATE communities SET name = $1, description = $2 WHERE id = $3
             RETURNING id, name, slug, description, mode, created_at`
          : `UPDATE communities SET name = $1 WHERE id = $2
             RETURNING id, name, slug, description, mode, created_at`,
        descProvided ? [trimmedName, newDescription, communityId] : [trimmedName, communityId]
      );

      const community = updated.rows[0];
      community.is_owner = true;
      res.json({ community });
    } catch (error) {
      console.error('Error renaming community:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 72a: add another owner by username (owner-only; idempotent).
  addOwner: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { username } = req.body;
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      if (!username || !username.trim()) {
        return res.status(400).json({ error: 'username is required' });
      }

      const commCheck = await pool.query('SELECT id FROM communities WHERE id = $1', [communityId]);
      if (commCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }

      // Caller must be an owner.
      const callerOwner = await pool.query(
        'SELECT 1 FROM community_owners WHERE community_id = $1 AND user_id = $2',
        [communityId, req.user.userId]
      );
      if (callerOwner.rows.length === 0) {
        return res.status(403).json({ error: 'Only owners can add owners', code: 'owner_only' });
      }

      const userRow = await pool.query(
        'SELECT id, username FROM users WHERE LOWER(username) = LOWER($1)',
        [username.trim()]
      );
      if (userRow.rows.length === 0) {
        return res.status(404).json({ error: 'No user with that username' });
      }
      const newOwnerId = userRow.rows[0].id;

      // Phase 77: promoting a contributor to owner removes their contributor row in
      // the same transaction (owner outranks contributor, so a stale row is noise).
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO community_owners (community_id, user_id, added_by)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [communityId, newOwnerId, req.user.userId]
        );
        await client.query(
          'DELETE FROM community_contributors WHERE community_id = $1 AND user_id = $2',
          [communityId, newOwnerId]
        );
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }

      res.status(201).json({ message: 'Owner added', owner: { userId: newOwnerId, username: userRow.rows[0].username } });
    } catch (error) {
      console.error('Error adding community owner:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Remove an owner (owner-only). Phase 78b lead rules (both modes):
  //   - the last-owner rule is checked FIRST (400 last_owner);
  //   - only the lead may remove ANOTHER owner (non-lead → 403 lead_only);
  //   - any non-lead owner may remove themselves;
  //   - the lead cannot leave while other owners remain (409 lead_must_transfer) —
  //     they must hand off the role first.
  removeOwner: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { userId } = req.body;
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      const targetUserId = parseInt(userId, 10);
      if (!targetUserId || isNaN(targetUserId)) {
        return res.status(400).json({ error: 'userId is required' });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Caller must be an owner.
        const callerOwner = await client.query(
          'SELECT 1 FROM community_owners WHERE community_id = $1 AND user_id = $2',
          [communityId, req.user.userId]
        );
        if (callerOwner.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only owners can remove owners', code: 'owner_only' });
        }

        // Lock this community's owner rows so two concurrent removals cannot both
        // pass the last-owner check and leave the community ownerless.
        const lockedOwners = await client.query(
          'SELECT user_id, is_lead FROM community_owners WHERE community_id = $1 FOR UPDATE',
          [communityId]
        );
        // Last-owner rule FIRST (spec).
        if (lockedOwners.rows.length <= 1) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'A community must keep at least one owner', code: 'last_owner' });
        }

        // Target must actually be an owner.
        if (!lockedOwners.rows.some((o) => o.user_id === targetUserId)) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'That user is not an owner' });
        }

        const callerIsLead = lockedOwners.rows.some((o) => o.user_id === req.user.userId && o.is_lead);
        const removingSelf = targetUserId === req.user.userId;
        if (!removingSelf && !callerIsLead) {
          // Only the lead may remove another owner.
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only the lead owner can remove another owner', code: 'lead_only' });
        }
        if (removingSelf && callerIsLead) {
          // The lead cannot leave while other owners remain (length > 1 here).
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Choose a new lead before leaving.', code: 'lead_must_transfer' });
        }

        await client.query(
          'DELETE FROM community_owners WHERE community_id = $1 AND user_id = $2',
          [communityId, targetUserId]
        );

        await client.query('COMMIT');
        res.json({ message: 'Owner removed', userId: targetUserId });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error removing community owner:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 78b: hand the lead role to another owner (lead-only). One transaction with
  // the community's owner rows locked so concurrent transfers serialize and the
  // partial unique index never sees two leads. Body { userId } (the new lead).
  //   400 invalid ids / already_lead · 403 owner_only (caller not an owner) /
  //   lead_only (caller not the lead) · 404 community not found / target not an owner.
  transferLead: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { userId } = req.body;
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      const targetUserId = parseInt(userId, 10);
      if (!targetUserId || isNaN(targetUserId)) {
        return res.status(400).json({ error: 'userId is required' });
      }

      const commCheck = await pool.query('SELECT id FROM communities WHERE id = $1', [communityId]);
      if (commCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const owners = await client.query(
          'SELECT user_id, is_lead FROM community_owners WHERE community_id = $1 FOR UPDATE',
          [communityId]
        );
        const caller = owners.rows.find((o) => o.user_id === req.user.userId);
        if (!caller) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only owners can transfer the lead role', code: 'owner_only' });
        }
        if (!caller.is_lead) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only the lead owner can transfer the lead role', code: 'lead_only' });
        }
        const target = owners.rows.find((o) => o.user_id === targetUserId);
        if (!target) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'That user is not an owner', code: 'not_owner' });
        }
        if (target.is_lead) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'That owner is already the lead', code: 'already_lead' });
        }

        // Clear the old lead FIRST, then set the new one, so the partial unique index
        // never sees two leads in this transaction.
        await client.query(
          'UPDATE community_owners SET is_lead = false WHERE community_id = $1 AND user_id = $2',
          [communityId, req.user.userId]
        );
        await client.query(
          'UPDATE community_owners SET is_lead = true WHERE community_id = $1 AND user_id = $2',
          [communityId, targetUserId]
        );

        await client.query('COMMIT');
        res.json({ message: 'Lead transferred', userId: targetUserId });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error transferring lead:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 77: add a contributor by username (owner-only, curated-only; idempotent).
  // A contributor can add content and edit/delete their own; they are not an owner.
  // 409 already_owner if the target is already an owner (owner outranks contributor).
  addContributor: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { username } = req.body;
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      if (!username || !username.trim()) {
        return res.status(400).json({ error: 'username is required' });
      }

      const commCheck = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      if (commCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      if (commCheck.rows[0].mode !== 'curated') {
        return res.status(403).json({ error: 'Contributors only exist in curated communities.', code: 'curated_only' });
      }

      // Caller must be an owner.
      if (!(await isOwner(communityId, req.user.userId))) {
        return res.status(403).json({ error: 'Only owners can add contributors', code: 'owner_only' });
      }

      const userRow = await pool.query(
        'SELECT id, username FROM users WHERE LOWER(username) = LOWER($1)',
        [username.trim()]
      );
      if (userRow.rows.length === 0) {
        return res.status(404).json({ error: 'No user with that username' });
      }
      const newContributorId = userRow.rows[0].id;

      // Owners cannot also be listed as contributors (owner outranks).
      if (await isOwner(communityId, newContributorId)) {
        return res.status(409).json({ error: 'That user is already an owner', code: 'already_owner' });
      }

      await pool.query(
        `INSERT INTO community_contributors (community_id, user_id, added_by)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [communityId, newContributorId, req.user.userId]
      );

      res.status(201).json({ message: 'Contributor added', contributor: { userId: newContributorId, username: userRow.rows[0].username } });
    } catch (error) {
      console.error('Error adding community contributor:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 77: remove a contributor (owner-only, OR a contributor removing
  // themselves — "Leave"). Their content stays in the community. Body { userId }.
  removeContributor: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const { userId } = req.body;
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      const targetUserId = parseInt(userId, 10);
      if (!targetUserId || isNaN(targetUserId)) {
        return res.status(400).json({ error: 'userId is required' });
      }

      const commCheck = await pool.query('SELECT id FROM communities WHERE id = $1', [communityId]);
      if (commCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }

      // An owner may remove anyone; a contributor may remove only themselves (leave).
      const callerIsOwner = await isOwner(communityId, req.user.userId);
      if (!callerIsOwner && targetUserId !== req.user.userId) {
        return res.status(403).json({ error: 'Only owners can remove other contributors', code: 'owner_only' });
      }

      const del = await pool.query(
        'DELETE FROM community_contributors WHERE community_id = $1 AND user_id = $2 RETURNING user_id',
        [communityId, targetUserId]
      );
      if (del.rows.length === 0) {
        return res.status(404).json({ error: 'That user is not a contributor' });
      }

      res.json({ message: 'Contributor removed', userId: targetUserId });
    } catch (error) {
      console.error('Error removing community contributor:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 75c: copy any community the requester can see into a new CURATED
  // community owned only by the copier. Body { name, description?, dryRun }.
  // Dry run returns counts and creates nothing; a real copy creates everything in
  // one transaction. Shared logic lives in utils/communityCopy so preview and
  // result can never disagree. Rate-limited to 10 real copies/user/24h.
  copyCommunity: async (req, res) => {
    const sourceId = parseInt(req.params.id, 10);
    const { name, description, dryRun, differs } = req.body || {};
    const userId = req.user.userId;
    try {
      if (!sourceId || isNaN(sourceId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }

      // Phase 84b: an optional "What will you do differently?" stored as the copy's
      // method.differs. A copy is always a copy, so differs is always allowed here;
      // only its text is validated (string, ≤300 after trimming).
      let differsText = null;
      if (differs !== undefined && differs !== null && differs !== '') {
        if (typeof differs !== 'string') {
          return res.status(400).json({ error: 'What is different must be text.', code: 'invalid_method' });
        }
        const t = differs.trim();
        if (t.length > 300) {
          return res.status(400).json({ error: 'What is different must be 300 characters or fewer.', code: 'invalid_method' });
        }
        differsText = t || null;
      }

      // The source must exist (all communities are world-readable, so existence
      // == visibility).
      const srcRow = await pool.query('SELECT id, name, mode FROM communities WHERE id = $1', [sourceId]);
      if (srcRow.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const source = srcRow.rows[0];

      // Name: required, trimmed, ≤255, case-insensitively unique (same rules as create).
      if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Name is required' });
      }
      if (name.length > 255) {
        return res.status(400).json({ error: 'Community name must be 255 characters or fewer' });
      }
      const trimmedName = name.trim();
      const trimmedDesc = description != null && description.trim() ? description.trim() : null;
      const isDry = dryRun === true;

      // The name-clash check gates the real copy only: the dry run is a count
      // preview and must not fail on a name the user may still change.
      if (!isDry) {
        const nameClash = await pool.query('SELECT id FROM communities WHERE LOWER(name) = LOWER($1)', [trimmedName]);
        if (nameClash.rows.length > 0) {
          return res.status(409).json({ error: 'A community with this name already exists', code: 'name_taken' });
        }
      }

      // Rate limit real copies only (the overlay auto-runs a dry run on open).
      if (!isDry) {
        const key = `copy:u:${userId}`;
        const used = await pgRateLimitStore.getCount(key, communityCopy.config.windowMs);
        if (used >= communityCopy.config.maxCopiesPerDay) {
          return res.status(429).json({ error: 'You have reached the daily limit for copying communities. Please try again later.', code: 'rate_limited' });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await communityCopy.performCopy(client, {
          srcId: sourceId,
          srcMode: source.mode,
          name: trimmedName,
          description: trimmedDesc,
          userId,
          dryRun: isDry,
          differs: differsText,
        });

        if (isDry) {
          await client.query('ROLLBACK');
          return res.json({ dryRun: true, counts: result.counts });
        }

        await client.query('COMMIT');
        // Count this successful real copy against the daily limit.
        await pgRateLimitStore.increment(`copy:u:${userId}`, communityCopy.config.windowMs).catch(() => {});
        const community = { ...result.community, mode: 'curated', is_owner: true };
        return res.status(201).json({ dryRun: false, counts: result.counts, community });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error && error.copyCode === 'too_large') {
          return res.status(413).json({ error: `This community is too large to copy (over ${error.maxEdges} questions).`, code: 'too_large' });
        }
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error copying community:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 84b: POST /api/communities/:id/method (curated owners only). Body
  // { method: { differs?, papers?, placement?, answers?, checks?, tool?, tool_url? } }.
  // Replaces the whole set: each value is trimmed, empties are dropped, and if nothing
  // is left the method is stored as NULL. method_updated_at advances only when the set
  // actually changes. `differs` is allowed only on a copy; tool_url must be http/https
  // and passes Safe Browsing. Returns { method, methodUpdatedAt }.
  setMethod: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      const commRow = await pool.query('SELECT id, mode, copied_from_name, method FROM communities WHERE id = $1', [communityId]);
      if (commRow.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = commRow.rows[0];
      const gate = await assertCuratedOwner(community, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const method = req.body ? req.body.method : undefined;
      if (method != null && (typeof method !== 'object' || Array.isArray(method))) {
        return res.status(400).json({ error: 'method must be an object.', code: 'invalid_method' });
      }

      const cleaned = {};
      if (method) {
        for (const key of Object.keys(method)) {
          if (!Object.prototype.hasOwnProperty.call(METHOD_PARTS, key)) {
            return res.status(400).json({ error: `"${key}" is not a part of the method.`, code: 'invalid_method' });
          }
          const v = method[key];
          if (v == null || v === '') continue;
          if (typeof v !== 'string') {
            return res.status(400).json({ error: `"${key}" must be text.`, code: 'invalid_method' });
          }
          const t = v.trim();
          if (!t) continue;
          if (t.length > METHOD_PARTS[key]) {
            return res.status(400).json({ error: `"${key}" must be ${METHOD_PARTS[key]} characters or fewer.`, code: 'invalid_method' });
          }
          cleaned[key] = t;
        }
      }

      // Phase 84d-4: "is a copy" is copied_from_name NOT NULL, which survives the
      // original's deletion (copied_from_id becomes NULL then).
      if (cleaned.differs && !community.copied_from_name) {
        return res.status(400).json({ error: '"differs" can only be set on a community that is a copy.', code: 'invalid_method' });
      }
      if (cleaned.tool_url) {
        if (!/^https?:\/\/.+/i.test(cleaned.tool_url)) {
          return res.status(400).json({ error: 'The link to the tool must start with http:// or https://.', code: 'invalid_url' });
        }
        const unsafe = await safeBrowsing.checkUrls([cleaned.tool_url]);
        if (unsafe.size > 0) {
          return res.status(400).json({ error: 'The link to the tool was flagged as unsafe.', code: 'unsafe_url' });
        }
      }

      const finalMethod = Object.keys(cleaned).length ? cleaned : null;
      const changed = normMethod(finalMethod) !== normMethod(community.method);
      if (changed) {
        await pool.query(
          'UPDATE communities SET method = $1::jsonb, method_updated_at = CURRENT_TIMESTAMP WHERE id = $2',
          [finalMethod ? JSON.stringify(finalMethod) : null, communityId]
        );
      }
      const row = (await pool.query('SELECT method, method_updated_at FROM communities WHERE id = $1', [communityId])).rows[0];
      return res.json({ method: row.method || null, methodUpdatedAt: row.method_updated_at || null });
    } catch (error) {
      console.error('Error setting community method:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 84c: GET /api/communities/:id/related (guests allowed). Communities related
  // to this one: a copy either way, or ≥10% (and ≥3) papers in common, or ≥25 questions
  // in common — over visible items only. A candidate that is itself a copy with no
  // `differs` is left out (so untouched copies do not fill an original's page). At most
  // 10 visible, copies/originals first then by papers then questions. Owners also get
  // the ones they hid (hidden: true), which do not count towards the 10.
  getRelated: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      const me = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      if (me.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      // Related is shown only on curated communities' pages.
      if (me.rows[0].mode !== 'curated') {
        return res.json({ related: [] });
      }

      // One query. The VISIBLE predicate matches utils/samePaperReads.js: the answer,
      // its edge (placement) and its concept are not hidden, deleted or legally held.
      const result = await pool.query(
        `WITH me AS (SELECT id, copied_from_id FROM communities WHERE id = $1),
         my_papers AS (
           SELECT DISTINCT btrim(cl.url) AS url
             FROM concept_links cl
             JOIN edges e ON e.id = cl.edge_id
             JOIN concepts c ON c.id = e.child_id
            WHERE c.community_id = $1 AND cl.legal_hold = false
              AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
              AND c.legal_hold = false
         ),
         my_questions AS (
           SELECT DISTINCT c.normalized_name AS nn
             FROM concepts c
             JOIN edges e ON e.child_id = c.id
            WHERE c.community_id = $1
              AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
              AND c.legal_hold = false
         ),
         my_counts AS (SELECT (SELECT COUNT(*) FROM my_papers) AS papers),
         other_papers AS (
           SELECT c.community_id AS cid, btrim(cl.url) AS url
             FROM concept_links cl
             JOIN edges e ON e.id = cl.edge_id
             JOIN concepts c ON c.id = e.child_id
            WHERE c.community_id <> $1 AND cl.legal_hold = false
              AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
              AND c.legal_hold = false
            GROUP BY c.community_id, btrim(cl.url)
         ),
         other_paper_counts AS (SELECT cid, COUNT(*) AS papers FROM other_papers GROUP BY cid),
         papers_in_common AS (
           SELECT op.cid, COUNT(*) AS n
             FROM other_papers op JOIN my_papers mp ON mp.url = op.url
            GROUP BY op.cid
         ),
         other_questions AS (
           SELECT c.community_id AS cid, c.normalized_name AS nn
             FROM concepts c JOIN edges e ON e.child_id = c.id
            WHERE c.community_id <> $1
              AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
              AND c.legal_hold = false
            GROUP BY c.community_id, c.normalized_name
         ),
         questions_in_common AS (
           SELECT oq.cid, COUNT(*) AS n
             FROM other_questions oq JOIN my_questions mq ON mq.nn = oq.nn
            GROUP BY oq.cid
         )
         SELECT comm.id, comm.name, comm.slug, comm.mode,
                comm.method->>'differs' AS differs,
                CASE WHEN (SELECT copied_from_id FROM me) = comm.id THEN 'original'
                     WHEN comm.copied_from_id = $1 THEN 'copy'
                     ELSE NULL END AS relation,
                COALESCE(pic.n, 0)::int AS papers_in_common,
                COALESCE(qic.n, 0)::int AS questions_in_common,
                EXISTS (
                  SELECT 1 FROM community_related_hidden h
                   WHERE h.community_id = $1 AND h.hidden_community_id = comm.id
                ) AS hidden
           FROM communities comm
           LEFT JOIN papers_in_common pic ON pic.cid = comm.id
           LEFT JOIN questions_in_common qic ON qic.cid = comm.id
           LEFT JOIN other_paper_counts opc ON opc.cid = comm.id
          WHERE comm.id <> $1
            AND (
              (SELECT copied_from_id FROM me) = comm.id
              OR comm.copied_from_id = $1
              OR (COALESCE(pic.n, 0) >= 3 AND COALESCE(pic.n, 0) * 10 >= LEAST((SELECT papers FROM my_counts), COALESCE(opc.papers, 0)))
              OR COALESCE(qic.n, 0) >= 25
            )
            AND NOT (
              -- Phase 84d-4/5: an untouched copy ("is a copy" = copied_from_name NOT
              -- NULL, so it survives the original's deletion) is left out — EXCEPT the
              -- one row that is THIS community's own original, which is always shown.
              comm.copied_from_name IS NOT NULL
              AND COALESCE(NULLIF(btrim(comm.method->>'differs'), ''), '') = ''
              AND comm.id IS DISTINCT FROM (SELECT copied_from_id FROM me)
            )
          ORDER BY COALESCE(((SELECT copied_from_id FROM me) = comm.id OR comm.copied_from_id = $1), false) DESC,
                   papers_in_common DESC, questions_in_common DESC, comm.id ASC`,
        [communityId]
      );

      const toItem = (r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        mode: r.mode,
        relation: r.relation,
        papersInCommon: r.papers_in_common,
        questionsInCommon: r.questions_in_common,
        differs: r.differs || null,
      });

      const userId = req.user ? req.user.userId : null;
      const owner = userId ? await isOwner(communityId, userId) : false;

      const visible = result.rows.filter((r) => !r.hidden).slice(0, 10).map(toItem);
      if (!owner) {
        return res.json({ related: visible });
      }
      const hidden = result.rows.filter((r) => r.hidden).map((r) => ({ ...toItem(r), hidden: true }));
      return res.json({ related: visible.concat(hidden) });
    } catch (error) {
      console.error('Error loading related communities:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 84c: POST /api/communities/:id/related/hide (curated owners only).
  // Body { communityId, hidden }. Idempotent. 400 for a missing/non-boolean `hidden`
  // or hiding the community itself; 404 for an unknown community to hide.
  hideRelated: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const body = req.body || {};
    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }
      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      if (commRow.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const gate = await assertCuratedOwner(commRow.rows[0], req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      if (typeof body.hidden !== 'boolean') {
        return res.status(400).json({ error: 'hidden must be true or false.' });
      }
      const hiddenId = parseInt(body.communityId, 10);
      if (!hiddenId || isNaN(hiddenId)) {
        return res.status(400).json({ error: 'communityId is required.' });
      }
      if (hiddenId === communityId) {
        return res.status(400).json({ error: 'A community cannot hide itself.' });
      }
      const other = await pool.query('SELECT id FROM communities WHERE id = $1', [hiddenId]);
      if (other.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }

      if (body.hidden) {
        await pool.query(
          `INSERT INTO community_related_hidden (community_id, hidden_community_id, hidden_by)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [communityId, hiddenId, req.user.userId]
        );
      } else {
        await pool.query(
          'DELETE FROM community_related_hidden WHERE community_id = $1 AND hidden_community_id = $2',
          [communityId, hiddenId]
        );
      }
      return res.json({ ok: true, hidden: body.hidden });
    } catch (error) {
      console.error('Error hiding related community:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = communitiesController;
