// Phase 80a: following a curated community or a question for email updates. This
// controller only stores what a person follows and at what frequency — it sends
// nothing (that is 80b). Visibility reuses changeDigest.isEdgeVisible so there is one
// definition of "visible in the graph today".
const pool = require('../config/database');
const changeDigest = require('../utils/changeDigest');
const emailStopToken = require('../utils/emailStopToken');

const FREQUENCIES = ['every', 'daily', 'weekly'];
const MAX_FOLLOWS = 200;
const FRONTEND_BASE_URL = process.env.FRONTEND_BASE_URL || 'http://localhost:5173';

const toInt = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && String(n) === String(v).trim() ? n : null;
};

const followsController = {
  // GET / — the user's follows, whole-community follows first. Edge follows carry the
  // question's text/conceptId/path when it is visible now; `available` is false (and
  // the text is null) when the question, or anything above it, is not visible.
  getFollows: async (req, res) => {
    try {
      const rows = (await pool.query(
        `SELECT f.id, f.community_id, f.edge_id, f.frequency,
                comm.name AS community_name, comm.slug AS community_slug
           FROM update_follows f
           JOIN communities comm ON comm.id = f.community_id
          WHERE f.user_id = $1
          ORDER BY (f.edge_id IS NULL) DESC, comm.name, f.id`,
        [req.user.userId]
      )).rows;

      const follows = [];
      for (const r of rows) {
        const base = {
          id: r.id,
          communityId: r.community_id,
          communityName: r.community_name,
          communitySlug: r.community_slug,
          edgeId: r.edge_id,
          frequency: r.frequency,
        };
        if (r.edge_id == null) {
          follows.push({ ...base, questionText: null, conceptId: null, path: null, available: true });
        } else {
          const v = await changeDigest.isEdgeVisible(pool, r.edge_id);
          const available = !!(v && v.visible);
          follows.push({
            ...base,
            questionText: available ? v.name : null,
            conceptId: available ? v.conceptId : null,
            path: available ? v.graphPath : null,
            available,
          });
        }
      }
      res.json({ follows });
    } catch (error) {
      console.error('Error listing follows:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /status?communityId= or ?edgeId= — the user's follow on the exact target, and
  // the follow on the whole community (so the question page can say it is already
  // covered). Exactly one query param.
  getStatus: async (req, res) => {
    try {
      const communityId = req.query.communityId != null ? toInt(req.query.communityId) : null;
      const edgeId = req.query.edgeId != null ? toInt(req.query.edgeId) : null;
      const hasC = req.query.communityId != null;
      const hasE = req.query.edgeId != null;
      if (hasC === hasE) return res.status(400).json({ error: 'Provide exactly one of communityId or edgeId', code: 'invalid_target' });
      if ((hasC && communityId == null) || (hasE && edgeId == null)) {
        return res.status(400).json({ error: 'Invalid target', code: 'invalid_target' });
      }

      let resolvedCommunityId;
      if (hasE) {
        const er = await pool.query(
          'SELECT c.community_id FROM edges e JOIN concepts c ON c.id = e.child_id WHERE e.id = $1',
          [edgeId]
        );
        if (er.rows.length === 0) return res.status(404).json({ error: 'Question not found' });
        resolvedCommunityId = er.rows[0].community_id;
      } else {
        const cr = await pool.query('SELECT id FROM communities WHERE id = $1', [communityId]);
        if (cr.rows.length === 0) return res.status(404).json({ error: 'Community not found' });
        resolvedCommunityId = communityId;
      }

      const communityFollow = (await pool.query(
        'SELECT id, frequency FROM update_follows WHERE user_id = $1 AND community_id = $2 AND edge_id IS NULL',
        [req.user.userId, resolvedCommunityId]
      )).rows[0] || null;

      let follow;
      if (hasE) {
        follow = (await pool.query(
          'SELECT id, frequency FROM update_follows WHERE user_id = $1 AND edge_id = $2',
          [req.user.userId, edgeId]
        )).rows[0] || null;
      } else {
        follow = communityFollow;
      }

      res.json({
        follow: follow ? { id: follow.id, frequency: follow.frequency } : null,
        community: communityFollow ? { id: communityFollow.id, frequency: communityFollow.frequency } : null,
      });
    } catch (error) {
      console.error('Error fetching follow status:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST / — create a follow or change its frequency. Body { communityId, frequency }
  // or { edgeId, frequency } (exactly one target). Changing frequency keeps
  // sent_through, so nothing is skipped or repeated.
  saveFollow: async (req, res) => {
    try {
      const { frequency } = req.body || {};
      const hasC = req.body && req.body.communityId != null;
      const hasE = req.body && req.body.edgeId != null;
      if (hasC === hasE) return res.status(400).json({ error: 'Provide exactly one of communityId or edgeId', code: 'invalid_target' });
      const communityId = hasC ? toInt(req.body.communityId) : null;
      const edgeId = hasE ? toInt(req.body.edgeId) : null;
      if ((hasC && communityId == null) || (hasE && edgeId == null)) {
        return res.status(400).json({ error: 'Invalid target', code: 'invalid_target' });
      }
      if (!FREQUENCIES.includes(frequency)) return res.status(400).json({ error: 'Invalid frequency', code: 'invalid_frequency' });

      // Email must be verified to receive updates.
      const uRow = await pool.query('SELECT email_verified_at FROM users WHERE id = $1', [req.user.userId]);
      if (uRow.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      if (uRow.rows[0].email_verified_at == null) {
        return res.status(403).json({ error: 'Verify your email address first.', code: 'email_unverified' });
      }

      // Resolve + validate the target.
      let resolvedCommunityId;
      let resolvedEdgeId = null;
      if (hasE) {
        const v = await changeDigest.isEdgeVisible(pool, edgeId);
        if (!v || !v.visible) return res.status(404).json({ error: 'Question not found' });
        resolvedCommunityId = v.communityId;
        resolvedEdgeId = edgeId;
      } else {
        const cr = await pool.query('SELECT id FROM communities WHERE id = $1', [communityId]);
        if (cr.rows.length === 0) return res.status(404).json({ error: 'Community not found' });
        resolvedCommunityId = communityId;
      }

      const modeRow = await pool.query('SELECT mode FROM communities WHERE id = $1', [resolvedCommunityId]);
      if (modeRow.rows.length === 0) return res.status(404).json({ error: 'Community not found' });
      if (modeRow.rows[0].mode !== 'curated') {
        return res.status(403).json({ error: 'Email updates are only for curated communities.', code: 'curated_only' });
      }

      // Existing follow for this exact target?
      const existing = resolvedEdgeId == null
        ? (await pool.query('SELECT id FROM update_follows WHERE user_id = $1 AND community_id = $2 AND edge_id IS NULL', [req.user.userId, resolvedCommunityId])).rows[0]
        : (await pool.query('SELECT id FROM update_follows WHERE user_id = $1 AND edge_id = $2', [req.user.userId, resolvedEdgeId])).rows[0];

      if (existing) {
        const upd = await pool.query(
          'UPDATE update_follows SET frequency = $1 WHERE id = $2 RETURNING id, frequency',
          [frequency, existing.id]
        );
        return res.json({ follow: { id: upd.rows[0].id, frequency: upd.rows[0].frequency }, updated: true });
      }

      // New follow — enforce the per-user cap.
      const cnt = parseInt((await pool.query('SELECT COUNT(*)::int AS c FROM update_follows WHERE user_id = $1', [req.user.userId])).rows[0].c, 10);
      if (cnt >= MAX_FOLLOWS) return res.status(409).json({ error: 'You are following too many things.', code: 'too_many' });

      const ins = await pool.query(
        'INSERT INTO update_follows (user_id, community_id, edge_id, frequency) VALUES ($1, $2, $3, $4) RETURNING id, frequency',
        [req.user.userId, resolvedCommunityId, resolvedEdgeId, frequency]
      );
      res.status(201).json({ follow: { id: ins.rows[0].id, frequency: ins.rows[0].frequency }, created: true });
    } catch (error) {
      console.error('Error saving follow:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /:id/remove — remove one of the user's own follows.
  removeFollow: async (req, res) => {
    try {
      const id = toInt(req.params.id);
      if (id == null) return res.status(400).json({ error: 'Invalid id' });
      const del = await pool.query(
        'DELETE FROM update_follows WHERE id = $1 AND user_id = $2 RETURNING id',
        [id, req.user.userId]
      );
      if (del.rows.length === 0) return res.status(404).json({ error: 'Follow not found' });
      res.json({ removed: id });
    } catch (error) {
      console.error('Error removing follow:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // ── One-click unsubscribe (Phase 80b), NO login. The token names the follow ids it
  // can stop; it is HMAC-signed with a key derived from JWT_SECRET (not a JWT) and
  // does not expire, so an old email still works. These three routes are registered
  // before /:id/remove. Opening the page or the GET address changes NOTHING (mail
  // scanners follow links); only the POST removes anything.

  // GET /stop?token= — redirect to the small logged-out confirm page.
  stopRedirect: (req, res) => {
    const token = req.query.token || '';
    res.redirect(`${FRONTEND_BASE_URL}/email-updates/stop?token=${encodeURIComponent(token)}`);
  },

  // GET /stop-info?token= — the names of what would stop (so the page can say so).
  // Changes nothing.
  stopInfo: async (req, res) => {
    try {
      const ids = emailStopToken.verify(req.query.token);
      if (ids == null) return res.status(400).json({ error: 'This link is not valid.', code: 'invalid_token' });
      if (ids.length === 0) return res.json({ follows: [] });
      const rows = (await pool.query(
        `SELECT f.id, f.edge_id, comm.name AS community_name, c.name AS question_text,
                c.legal_hold AS concept_legal
           FROM update_follows f
           JOIN communities comm ON comm.id = f.community_id
           LEFT JOIN edges e ON e.id = f.edge_id
           LEFT JOIN concepts c ON c.id = e.child_id
          WHERE f.id = ANY($1::int[])`,
        [ids]
      )).rows;
      const follows = rows.map((r) => ({
        id: r.id,
        communityName: r.community_name,
        // Never leak a legally-held question's text.
        questionText: r.edge_id == null ? null : (r.concept_legal ? 'Removed question' : (r.question_text || null)),
      }));
      res.json({ follows });
    } catch (error) {
      console.error('Error reading stop token:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /stop?token= — remove the follows in the token. 200 even when already gone, so
  // clicking twice is fine. A bad token → 400 invalid_token.
  stopPost: async (req, res) => {
    try {
      const token = (req.body && req.body.token) || req.query.token;
      const ids = emailStopToken.verify(token);
      if (ids == null) return res.status(400).json({ error: 'This link is not valid.', code: 'invalid_token' });
      if (ids.length === 0) return res.json({ removed: 0 });
      const del = await pool.query('DELETE FROM update_follows WHERE id = ANY($1::int[]) RETURNING id', [ids]);
      res.json({ removed: del.rows.length });
    } catch (error) {
      console.error('Error stopping follows:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /remove-all — remove all of the user's follows.
  removeAll: async (req, res) => {
    try {
      const del = await pool.query('DELETE FROM update_follows WHERE user_id = $1 RETURNING id', [req.user.userId]);
      res.json({ removed: del.rows.length });
    } catch (error) {
      console.error('Error removing all follows:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = followsController;
