// Phase 75b: raised-by links (curated communities only). The papers that raised a
// question, stored on the edge. Owners set the list; everyone reads it. Writes are
// gated by the communityAccess helpers (curated owners only) and rate-limited.
const pool = require('../config/database');
const communityAccess = require('../utils/communityAccess');
const safeBrowsing = require('../utils/safeBrowsing');
const changeHistory = require('../utils/changeHistory');

// Compare two raised-by lists by url+title, order-independent (a reorder is not a
// change, but a changed title for the same URL is).
const rbKey = (list) => JSON.stringify([...list].map((x) => ({ url: x.url, title: x.title || null })).sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)));

const MAX_ITEMS = 20;
const URL_MAX = 2048;
const TITLE_MAX = 255;

module.exports = {
  // POST /api/raised-by/edges/:edgeId/set (curated owner). Body { items: [{ url, title? }] }.
  // Replaces the edge's raised-by list. URLs validated (http/https, <=2048),
  // deduplicated after trimming, Safe Browsing-checked (unsafe -> 400 unsafe_url),
  // at most 20 (400 raised_by_limit).
  setEdgeRaisedBy: async (req, res) => {
    const client = await pool.connect();
    let began = false;
    try {
      const edgeId = parseInt(req.params.edgeId, 10);
      if (!edgeId || isNaN(edgeId)) return res.status(400).json({ error: 'edgeId is required' });

      // Phase 77: owners set raised-by on anything; contributors only on questions
      // they added.
      const community = await communityAccess.getCommunityForEdge(edgeId);
      const gate = await communityAccess.assertCuratedEditor(community, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      if (gate.role === 'contributor' && !(await communityAccess.edgeOwnedBy(edgeId, req.user.userId))) {
        return res.status(403).json({ error: 'You can only set raised-by on questions you added.', code: 'not_own' });
      }

      const edgeRow = (await pool.query('SELECT deleted_at FROM edges WHERE id = $1', [edgeId])).rows[0];
      if (!edgeRow) return res.status(404).json({ error: 'Question not found' });
      if (edgeRow.deleted_at) return res.status(409).json({ error: 'This question has been removed.', code: 'edge_deleted' });

      const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
      // Validate + dedupe (case-sensitive exact URL after trim; first title wins).
      const seen = new Set();
      const items = [];
      for (const it of rawItems) {
        const url = (it && it.url != null ? String(it.url) : '').trim();
        if (!url) continue;
        if (!/^https?:\/\/.+/i.test(url)) {
          return res.status(400).json({ error: 'Each paper link must start with http:// or https://', code: 'invalid_url' });
        }
        if (url.length > URL_MAX) {
          return res.status(400).json({ error: `A paper link is too long (max ${URL_MAX} characters).`, code: 'invalid_url' });
        }
        if (seen.has(url)) continue;
        seen.add(url);
        let title = it && it.title != null ? String(it.title).trim() : '';
        if (title.length > TITLE_MAX) title = title.slice(0, TITLE_MAX);
        items.push({ url, title: title || null });
      }
      if (items.length > MAX_ITEMS) {
        return res.status(400).json({ error: `A question may have at most ${MAX_ITEMS} raised-by papers.`, code: 'raised_by_limit' });
      }

      // Safe Browsing (batch). Fails open without a key. Any unsafe URL rejects.
      if (items.length > 0) {
        const unsafe = await safeBrowsing.checkUrls(items.map((i) => i.url));
        if (unsafe.size > 0) {
          return res.status(400).json({ error: 'One or more paper links were flagged as unsafe.', code: 'unsafe_url', unsafe: [...unsafe.keys()] });
        }
      }

      await client.query('BEGIN'); began = true;
      // Phase 78a: raised_by_changed (curated only). before/after = the list of
      // { url, title }. A no-op (same set) writes nothing (Rule 4).
      const beforeList = await changeHistory.raisedByForEdge(client, edgeId);
      await client.query('DELETE FROM edge_raised_by WHERE edge_id = $1', [edgeId]);
      for (const it of items) {
        await client.query(
          `INSERT INTO edge_raised_by (edge_id, url, title, added_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (edge_id, url) DO NOTHING`,
          [edgeId, it.url, it.title, req.user.userId]
        );
      }
      const afterList = items.map((it) => ({ url: it.url, title: it.title }));
      if (rbKey(beforeList) !== rbKey(afterList)) {
        const eRow = (await client.query(
          'SELECT e.graph_path, e.child_id, c.name FROM edges e JOIN concepts c ON c.id = e.child_id WHERE e.id = $1',
          [edgeId]
        )).rows[0];
        const rec = changeHistory.startBatch(client, { communityId: community.id, userId: req.user.userId, source: 'user', action: 'set_raised_by' });
        rec.add({
          kind: 'raised_by_changed', conceptId: eRow.child_id, edgeId,
          path: [...(eRow.graph_path || []), eRow.child_id], questionText: eRow.name,
          before: { raisedBy: beforeList }, after: { raisedBy: afterList },
        });
        await rec.flush();
      }
      await client.query('COMMIT'); began = false;
      res.json({ ok: true, count: items.length });
    } catch (error) {
      if (began) await client.query('ROLLBACK').catch(() => {});
      console.error('Error setting raised-by:', error);
      res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // GET /api/raised-by/papers?communityId=&q= (guest). Papers already in the
  // community for the picker: distinct trimmed answer URLs with their most recent
  // title, matching q in title or URL (case-insensitive), at most 20. Curated only
  // (empty list otherwise).
  getPapers: async (req, res) => {
    try {
      const cid = parseInt(req.query.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
      const q = (req.query.q != null ? String(req.query.q) : '').trim();

      const commRow = await pool.query('SELECT mode FROM communities WHERE id = $1', [cid]);
      if (commRow.rows.length === 0) return res.status(404).json({ error: 'Community not found' });
      if (commRow.rows[0].mode !== 'curated') return res.json({ papers: [] });

      const result = await pool.query(
        `SELECT s.url, s.title FROM (
            SELECT DISTINCT ON (btrim(cl.url)) btrim(cl.url) AS url, cl.title AS title, cl.created_at
              FROM concept_links cl
              JOIN edges e ON e.id = cl.edge_id
              JOIN concepts c ON c.id = e.child_id
             WHERE c.community_id = $1
               AND cl.legal_hold = false
               AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
             ORDER BY btrim(cl.url), cl.created_at DESC
         ) s
         WHERE ($2 = '' OR s.url ILIKE '%' || $2 || '%' OR s.title ILIKE '%' || $2 || '%')
         ORDER BY s.title NULLS LAST, s.url
         LIMIT 20`,
        [cid, q]
      );
      res.json({ papers: result.rows.map((r) => ({ url: r.url, title: r.title || null })) });
    } catch (error) {
      console.error('Error fetching raised-by papers:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};
