// Phase 88: Threads — GET /api/communities/:slug/threads (guest-readable). How
// questions travel through a curated graph. 404 for an unknown community, 404
// curated_only for an open one. Reading only; nothing in the graph changes. The work
// is in utils/threads.readThreads (three queries, one pure function).
//
// Conventions: optionalAuth for the public read; parameterized queries only.
const pool = require('../config/database');
const threads = require('../utils/threads');

const threadsController = {
  // GET /api/communities/:slug/threads — registered before the /:slug catch-all.
  getThreads: async (req, res) => {
    const { slug } = req.params;
    try {
      const row = await pool.query(
        'SELECT id, name, slug, mode FROM communities WHERE LOWER(slug) = LOWER($1)',
        [slug]
      );
      if (row.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = row.rows[0];
      // The page exists only for curated communities (like the changes and how pages).
      if (community.mode !== 'curated') {
        return res.status(404).json({ error: 'This page is only for curated communities.', code: 'curated_only' });
      }

      const data = await threads.readThreads(pool, community);
      return res.json(data);
    } catch (error) {
      console.error('Error loading threads:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = threadsController;
