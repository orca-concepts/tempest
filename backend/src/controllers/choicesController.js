// Phase 87a: "How this graph is made" — the public page of a curated community's
// choices. GET /api/communities/:slug/how (guest-readable). It reads everything the
// page needs (choices with versions, examples resolved to cards, open-comment counts,
// the cross-community "Other ways of doing this" card, the tool link and dates) from
// communityChoices.readPageData. No user name or id is ever sent.
//
// Conventions: optionalAuth for the public read; req.user.userId for identity;
// parameterized queries only; the curated-owner boundary through communityAccess.
const pool = require('../config/database');
const communityAccess = require('../utils/communityAccess');
const communityChoices = require('../utils/communityChoices');

const choicesController = {
  // GET /api/communities/:slug/how — registered before the /:slug catch-all.
  getHow: async (req, res) => {
    const { slug } = req.params;
    try {
      const row = await pool.query(
        `SELECT id, name, slug, mode, copied_from_name, method, choices_sheet
           FROM communities WHERE LOWER(slug) = LOWER($1)`,
        [slug]
      );
      if (row.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = row.rows[0];
      // The page exists only for curated communities (like the changes page).
      if (community.mode !== 'curated') {
        return res.status(404).json({ error: 'This page is only for curated communities.', code: 'curated_only' });
      }

      const userId = req.user ? req.user.userId : null;
      const isOwner = userId ? await communityAccess.isOwner(community.id, userId) : false;

      const data = await communityChoices.readPageData(pool, community, { isOwner });
      return res.json(data);
    } catch (error) {
      console.error('Error loading how-this-graph-is-made:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = choicesController;
