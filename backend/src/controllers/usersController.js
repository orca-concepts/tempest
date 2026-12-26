const pool = require('../config/database');
const { PRIVACY_CONTACT_EMAIL } = require('../config/constants');
const { orcidForDisplay } = require('../utils/orcidValidator');

const ORCID_PATTERN = /^\d{4}(-\d{4}){0,2}(-\d{3}[\dX])?$/;

const usersController = {
  // GET /api/users/search?q=... — search by username or ORCID
  searchUsers: async (req, res) => {
    try {
      const query = (req.query.q || '').trim();
      const userId = req.user.userId;

      if (query.length < 2) {
        return res.status(400).json({ error: 'Search query must be at least 2 characters' });
      }

      let result;
      if (ORCID_PATTERN.test(query)) {
        // ORCID search — exact or prefix match
        if (query.length === 19) {
          result = await pool.query(
            'SELECT id, username, orcid_id FROM users WHERE orcid_id = $1 AND id != $2 LIMIT 10',
            [query, userId]
          );
        } else {
          result = await pool.query(
            'SELECT id, username, orcid_id FROM users WHERE orcid_id LIKE $1 AND id != $2 LIMIT 10',
            [query + '%', userId]
          );
        }
      } else {
        result = await pool.query(
          'SELECT id, username, orcid_id FROM users WHERE username ILIKE $1 AND id != $2 LIMIT 10',
          [query + '%', userId]
        );
      }

      res.json({
        users: result.rows.map(r => ({
          id: r.id,
          username: r.username,
          orcidId: orcidForDisplay(r.orcid_id),
        })),
      });
    } catch (error) {
      console.error('Search users error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/users/:id/profile — public profile data
  getUserProfile: async (req, res) => {
    try {
      const userId = parseInt(req.params.id, 10);
      if (isNaN(userId)) {
        return res.status(400).json({ error: 'Invalid user ID' });
      }

      const userResult = await pool.query(
        'SELECT id, username, email, orcid_id, created_at FROM users WHERE id = $1',
        [userId]
      );

      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const user = userResult.rows[0];

      // Get counts
      const comboResult = await pool.query(
        'SELECT COUNT(*) FROM combos WHERE created_by = $1', [userId]
      );

      const payload = {
        id: user.id,
        username: user.username,
        orcidId: orcidForDisplay(user.orcid_id),
        createdAt: user.created_at,
        comboCount: Number(comboResult.rows[0].count),
      };

      // The email address is private — only the account's own user sees it.
      // Everyone else (readers and guests) gets no email field.
      if (req.user && req.user.userId === userId) {
        payload.email = user.email || null;
      }

      res.json(payload);
    } catch (error) {
      console.error('Get user profile error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // PATCH /api/users/me — update correctable profile fields (Phase 52b)
  updateMyProfile: async (req, res) => {
    try {
      const userId = req.user.userId;
      const { email } = req.body;

      if (email === undefined) {
        return res.status(400).json({ error: 'No fields to update.' });
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      const trimmed = (email || '').trim().toLowerCase();
      if (!trimmed || trimmed.length > 255 || !emailRegex.test(trimmed)) {
        return res.status(400).json({ error: 'Invalid email address.' });
      }

      const result = await pool.query(
        'UPDATE users SET email = $1 WHERE id = $2 RETURNING id, username, email',
        [trimmed, userId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      res.json({ user: result.rows[0] });
    } catch (error) {
      console.error('Update profile error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/users/me/export-status — check export usage count (Phase 52b)
  getExportStatus: async (req, res) => {
    try {
      const userId = req.user.userId;
      const result = await pool.query(
        `SELECT COUNT(*)::int AS count FROM data_export_requests
         WHERE user_id = $1 AND requested_at > NOW() - INTERVAL '1 year'`,
        [userId]
      );
      res.json({
        exports_used: result.rows[0].count,
        limit: 2,
        period: '12 months',
      });
    } catch (error) {
      console.error('Export status error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/users/me/export — self-service data export (Phase 52a)
  // Colorado Privacy Act: max 2 exports per rolling 12-month period
  exportMyData: async (req, res) => {
    try {
      const userId = req.user.userId;

      // Rate limit check — 2 per rolling 12 months
      const rateLimitResult = await pool.query(
        `SELECT COUNT(*)::int AS count FROM data_export_requests
         WHERE user_id = $1 AND requested_at > NOW() - INTERVAL '1 year'`,
        [userId]
      );
      const exportsUsed = rateLimitResult.rows[0].count;
      if (exportsUsed >= 2) {
        return res.status(429).json({
          error: `You have reached the limit of 2 data exports per 12-month period. Please contact ${PRIVACY_CONTACT_EMAIL} if you need additional access.`,
          exports_used: exportsUsed,
          limit: 2,
        });
      }

      // Fetch account info (never include password_hash)
      const accountResult = await pool.query(
        `SELECT username, email, created_at, age_verified_at, tos_accepted_at, tos_version_accepted, orcid_id
         FROM users WHERE id = $1`,
        [userId]
      );
      if (accountResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }
      const acct = accountResult.rows[0];

      // Run all data queries in parallel with .catch fallbacks
      const [
        webLinks, pageComments, moderationComments, situations,
        graphVotes, swapVotes, linkVotes,
        webLinkVotes, flagVotes, tunnelVotes, pageCommentVotes,
        comboSubs, graphTabs,
        feedbackItems, feedbackReplies, feedbackVotes, linkAddenda,
        communitiesGoverned, conceptsCreated, edgesCreated,
      ] = await Promise.all([
        // Web links added by user
        pool.query(
          `SELECT cl.id, e.child_id AS concept_id, c.name AS concept_name, cl.url,
                  to_char(cl.published_on, 'YYYY-MM-DD') AS published_on, cl.publisher, cl.created_at
           FROM concept_links cl
           LEFT JOIN edges e ON e.id = cl.edge_id
           LEFT JOIN concepts c ON c.id = e.child_id
           -- Security sweep: a legally-removed link, or a link on a legally-removed
           -- edge/question (whose name would otherwise show), is not re-served.
           WHERE cl.added_by = $1 AND cl.legal_hold = false
             AND (e.legal_hold = false OR e.legal_hold IS NULL)
             AND (c.legal_hold = false OR c.legal_hold IS NULL)`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: web_links failed:', e.message); return []; }),

        // Page comments
        pool.query(
          `SELECT id, page_slug, body, parent_comment_id, created_at
           FROM page_comments WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: page_comments failed:', e.message); return []; }),

        // Moderation comments
        pool.query(
          `SELECT id, edge_id AS target_id, 'edge' AS target_type, body, created_at
           FROM moderation_comments WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: moderation_comments failed:', e.message); return []; }),

        // Situations (combos) owned
        pool.query(
          `SELECT cb.id, cb.name, cb.created_at,
                  (SELECT COUNT(*)::int FROM combo_subscriptions cs WHERE cs.combo_id = cb.id) AS subscriber_count
           FROM combos cb WHERE cb.created_by = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: situations failed:', e.message); return []; }),

        // Graph votes (saves)
        pool.query(
          `SELECT v.edge_id, e.graph_path AS edge_graph_path, c.name AS edge_concept_name, v.created_at
           FROM votes v
           LEFT JOIN edges e ON e.id = v.edge_id
           LEFT JOIN concepts c ON c.id = e.child_id
           -- Security sweep: omit a save whose edge/question is legally removed, so its
           -- name is not re-served through the export.
           WHERE v.user_id = $1
             AND (e.legal_hold = false OR e.legal_hold IS NULL)
             AND (c.legal_hold = false OR c.legal_hold IS NULL)`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: graph_votes failed:', e.message); return []; }),

        // Swap votes
        pool.query(
          `SELECT edge_id, replacement_edge_id, created_at
           FROM replace_votes WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: swap_votes failed:', e.message); return []; }),

        // Link votes (similarity votes)
        pool.query(
          `SELECT sv.id, sv.origin_edge_id, sv.similar_edge_id, sv.created_at
           FROM similarity_votes sv WHERE sv.user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: link_votes failed:', e.message); return []; }),

        // Web link votes
        pool.query(
          `SELECT concept_link_id, created_at
           FROM concept_link_votes WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: web_link_votes failed:', e.message); return []; }),

        // Flag votes (concept_flags)
        pool.query(
          `SELECT id AS flag_id, edge_id AS target_id, 'edge' AS target_type, created_at
           FROM concept_flags WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: flag_votes failed:', e.message); return []; }),

        // Tunnel votes
        pool.query(
          `SELECT tv.tunnel_link_id, tl.origin_edge_id AS source_edge_id, tl.linked_edge_id AS target_edge_id, tv.created_at
           FROM tunnel_votes tv
           LEFT JOIN tunnel_links tl ON tl.id = tv.tunnel_link_id
           WHERE tv.user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: tunnel_votes failed:', e.message); return []; }),

        // Page comment votes
        pool.query(
          `SELECT comment_id, created_at
           FROM page_comment_votes WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: page_comment_votes failed:', e.message); return []; }),

        // Combo subscriptions
        pool.query(
          `SELECT cs.combo_id, cb.name AS combo_name, cs.created_at
           FROM combo_subscriptions cs
           LEFT JOIN combos cb ON cb.id = cs.combo_id
           WHERE cs.user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: combo_subs failed:', e.message); return []; }),

        // Graph tabs
        pool.query(
          `SELECT id, label AS name, 'graph_tab' AS type, created_at
           FROM graph_tabs WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: graph_tabs failed:', e.message); return []; }),

        // Feedback items authored (include this user's own hidden items — it is their data)
        pool.query(
          `SELECT fi.id, fi.kind, fi.comment, fi.proposal, fi.snapshot,
                  fi.status, fi.is_hidden, fi.created_at, fi.updated_at,
                  comm.name AS community_name, comm.slug AS community_slug
           FROM feedback_items fi
           LEFT JOIN communities comm ON comm.id = fi.community_id
           WHERE fi.author_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: feedback_items failed:', e.message); return []; }),

        // Feedback replies authored
        pool.query(
          `SELECT id, feedback_id, body, is_hidden, created_at, updated_at
           FROM feedback_replies WHERE author_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: feedback_replies failed:', e.message); return []; }),

        // Feedback votes cast
        pool.query(
          `SELECT feedback_id, created_at
           FROM feedback_votes WHERE user_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: feedback_votes failed:', e.message); return []; }),

        // Link addenda authored
        pool.query(
          `SELECT id, concept_link_id AS link_id, body, created_at
           FROM concept_link_addenda WHERE author_id = $1`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: link_addenda failed:', e.message); return []; }),

        // Communities created or owned (role = creator/owner)
        pool.query(
          `SELECT comm.id, comm.name, comm.slug, comm.mode, comm.created_at,
                  (comm.created_by = $1) AS is_creator,
                  (co.user_id IS NOT NULL) AS is_owner,
                  co.created_at AS owner_added_at,
                  (cc.user_id IS NOT NULL) AS is_contributor,
                  cc.created_at AS contributor_added_at
           FROM communities comm
           LEFT JOIN community_owners co
             ON co.community_id = comm.id AND co.user_id = $1
           LEFT JOIN community_contributors cc
             ON cc.community_id = comm.id AND cc.user_id = $1
           WHERE comm.created_by = $1 OR co.user_id IS NOT NULL OR cc.user_id IS NOT NULL`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: communities_governed failed:', e.message); return []; }),

        // Questions created — concept rows (concepts.created_by)
        pool.query(
          `SELECT c.id AS concept_id, c.name, c.created_at,
                  comm.name AS community_name, comm.slug AS community_slug
           FROM concepts c
           LEFT JOIN communities comm ON comm.id = c.community_id
           -- Security sweep: omit legally-held questions from the export.
           WHERE c.created_by = $1 AND c.legal_hold = false`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: concepts_created failed:', e.message); return []; }),

        // Questions placed — edge rows (edges.created_by); include soft-deleted edges
        pool.query(
          `SELECT e.id AS edge_id, e.child_id AS concept_id, c.name AS concept_name,
                  e.parent_id, e.graph_path, e.created_at, e.deleted_at,
                  comm.name AS community_name, comm.slug AS community_slug
           FROM edges e
           LEFT JOIN concepts c ON c.id = e.child_id
           LEFT JOIN communities comm ON comm.id = c.community_id
           -- Security sweep: keep soft-deleted edges (owner delete) but omit legally
           -- held ones (edge- or concept-level) — removed content is not re-served.
           WHERE e.created_by = $1 AND e.legal_hold = false AND (c.legal_hold = false OR c.legal_hold IS NULL)`,
          [userId]
        ).then(r => r.rows).catch(e => { console.error('export: edges_created failed:', e.message); return []; }),
      ]);

      // Record the export request (after successful data collection)
      await pool.query(
        'INSERT INTO data_export_requests (user_id) VALUES ($1)',
        [userId]
      );

      const exportObj = {
        exported_at: new Date().toISOString(),
        export_version: '2.0',
        account: {
          username: acct.username,
          email: acct.email,
          created_at: acct.created_at,
          age_verified_at: acct.age_verified_at,
          tos_accepted_at: acct.tos_accepted_at,
          tos_version_accepted: acct.tos_version_accepted,
          orcid_id: acct.orcid_id || null,
        },
        contributions: {
          web_links: webLinks,
          page_comments: pageComments,
          moderation_comments: moderationComments,
          situations_owned: situations,
          feedback_items: feedbackItems,
          feedback_replies: feedbackReplies,
          link_addenda: linkAddenda,
          concepts_created: conceptsCreated,
          edges_created: edgesCreated,
        },
        votes_and_subscriptions: {
          graph_votes: graphVotes,
          swap_votes: swapVotes,
          link_votes: linkVotes,
          web_link_votes: webLinkVotes,
          flag_votes: flagVotes,
          tunnel_votes: tunnelVotes,
          page_comment_votes: pageCommentVotes,
          combo_subscriptions: comboSubs,
          graph_tabs: graphTabs,
          feedback_votes: feedbackVotes,
        },
        communities: communitiesGoverned.map((c) => ({
          id: c.id,
          name: c.name,
          slug: c.slug,
          mode: c.mode,
          role: c.is_creator ? 'creator' : 'owner',
          is_creator: c.is_creator,
          is_owner: c.is_owner,
          created_at: c.created_at,
          added_at: c.owner_added_at,
        })),
      };

      const isoDate = new Date().toISOString().split('T')[0];
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="orca-export-${acct.username}-${isoDate}.json"`);
      res.send(JSON.stringify(exportObj, null, 2));
    } catch (error) {
      console.error('Export my data error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = usersController;
