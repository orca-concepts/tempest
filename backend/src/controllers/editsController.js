// Phase 90a: GET /api/communities/:slug/edits?source=<source key> (guest-readable).
// What people changed in a curated graph since the last import of this source, so that
// the tool's next run can build on it. Reading only. The work is in
// utils/ownerEdits.readOwnerEdits.
//
// Conventions: optionalAuth for the public read; parameterized queries only.
const pool = require('../config/database');
const { readOwnerEdits } = require('../utils/ownerEdits');

const SOURCE_KEY_MAX = 255;

const editsController = {
  // Registered before the /:slug catch-all.
  getEdits: async (req, res) => {
    const { slug } = req.params;
    const source = typeof req.query.source === 'string' ? req.query.source.trim() : '';
    if (!source || source.length > SOURCE_KEY_MAX) {
      return res.status(400).json({
        error: `source is required: the source.key of the import file, at most ${SOURCE_KEY_MAX} characters.`,
        code: 'invalid_source',
      });
    }
    try {
      const row = await pool.query('SELECT id, mode FROM communities WHERE LOWER(slug) = LOWER($1)', [slug]);
      if (row.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = row.rows[0];
      if (community.mode !== 'curated') {
        return res.status(404).json({ error: 'This is only for curated communities.', code: 'curated_only' });
      }
      const edits = await readOwnerEdits(pool, community, source);
      if (!edits) {
        return res.status(404).json({ error: 'Nothing was imported here from this source.', code: 'no_import' });
      }
      return res.json(edits);
    } catch (error) {
      console.error('Error loading edits:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = editsController;
