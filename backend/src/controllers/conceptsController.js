const pool = require('../config/database');
const communityAccess = require('../utils/communityAccess');
const { orcidForDisplay } = require('../utils/orcidValidator');
const { loadEdgeTagValueIds, loadLinkTagValueIds } = require('../utils/tagReads');
const { loadRaisedByForEdges, loadRaisedQuestionsForLinks } = require('../utils/raisedByReads');
const { loadSamePaperCounts } = require('../utils/samePaperReads');
const graphLinkReads = require('../utils/graphLinkReads');
const approachReads = require('../utils/approachReads');
const { loadContributorUsernames, attachContributorAttribution } = require('../utils/contributorReads');
const changeHistory = require('../utils/changeHistory');
const { findLegallySuppressedConceptIds, isConceptLegallySuppressed, namesForIds } = require('../utils/legalVisibility');

// Phase 74b: attach tagValueIds (edges) and per-answer tagValueIds (links) to a
// set of curated card rows that already carry answers[]. One edge query + one
// link query; mutates the rows in place.
async function attachCuratedTags(rows) {
  if (!rows || rows.length === 0) return;
  const edgeIds = rows.map((r) => r.edge_id);
  const edgeTags = await loadEdgeTagValueIds(edgeIds);
  const answerIds = [];
  for (const r of rows) for (const a of (r.answers || [])) answerIds.push(a.id);
  const linkTags = await loadLinkTagValueIds(answerIds);
  for (const r of rows) {
    r.tagValueIds = edgeTags.get(r.edge_id) || [];
    for (const a of (r.answers || [])) a.tagValueIds = linkTags.get(a.id) || [];
  }
}

// Phase 75b: attach raisedBy (per question row) and raisedQuestions/raisedCount
// (per answer) to curated card rows. One edge lookup + one answer lookup; mutates
// in place. Curated only — callers gate on mode.
async function attachCuratedRaisedBy(rows, communityId) {
  if (!rows || rows.length === 0) return;
  const edgeIds = rows.map((r) => r.edge_id);
  const rbByEdge = await loadRaisedByForEdges(edgeIds, communityId);
  const answerIds = [];
  for (const r of rows) for (const a of (r.answers || [])) answerIds.push(a.id);
  const rqByLink = await loadRaisedQuestionsForLinks(answerIds, communityId);
  // Phase 83b: per-answer count of OTHER questions this paper answers.
  const spByLink = await loadSamePaperCounts(answerIds, communityId);
  for (const r of rows) {
    r.raisedBy = rbByEdge.get(r.edge_id) || [];
    for (const a of (r.answers || [])) {
      const rq = rqByLink.get(a.id) || { questions: [], count: 0 };
      a.raisedQuestions = rq.questions;
      a.raisedCount = rq.count;
      a.samePaperCount = spByLink.get(a.id) || 0;
    }
  }
  // Phase 85b: drawnFromCount per question and code/named/bears-on per answer.
  await graphLinkReads.attachGraphLinks(rows, communityId);
}

// ============================================================
// Phase 72b: curated answers + recency sorting (shared helpers)
// ============================================================

// Fetch all non-legal-held answers on the given edges and return a Map of
// edge_id → answers[], each list newest publication date first (ties: newest
// created_at). One query, no N+1. Dates are returned as 'YYYY-MM-DD' strings
// (lexicographically == chronologically comparable).
async function loadAnswersByEdge(edgeIds) {
  const byEdge = new Map();
  if (!edgeIds || edgeIds.length === 0) return byEdge;
  const result = await pool.query(
    `SELECT cl.id, cl.edge_id, cl.url, cl.title, cl.comment,
            to_char(cl.published_on, 'YYYY-MM-DD') AS published_on, cl.publisher,
            cl.source_location, cl.created_at, cl.added_by
       FROM concept_links cl
      WHERE cl.edge_id = ANY($1::int[]) AND cl.legal_hold = false
      ORDER BY cl.published_on DESC NULLS LAST, cl.created_at DESC`,
    [edgeIds]
  );
  for (const row of result.rows) {
    if (!byEdge.has(row.edge_id)) byEdge.set(row.edge_id, []);
    byEdge.get(row.edge_id).push({
      id: row.id,
      edgeId: row.edge_id,
      url: row.url,
      title: row.title,
      comment: row.comment,
      publishedOn: row.published_on,
      publisher: row.publisher,
      // Phase 85e: where in the paper this answer comes from (null when not set).
      sourceLocation: row.source_location,
      createdAt: row.created_at,
      addedBy: row.added_by,
    });
  }
  return byEdge;
}

// Order rows by the curated recency rule, in two groups:
//   a. Open questions FIRST — no answer on the row's own edge and none on any
//      descendant edge (recency == null). Ordered by edge created_at DESC.
//   b. Answered questions NEXT — ordered by recency date (own newest answer,
//      else newest descendant answer) DESC, then edge created_at DESC.
// recencyOf(row) → 'YYYY-MM-DD' | null; createdAtOf(row) → timestamp value.
// Mutates and returns the array.
function sortByRecency(rows, recencyOf, createdAtOf) {
  return rows.sort((a, b) => {
    const ra = recencyOf(a);
    const rb = recencyOf(b);
    const aOpen = !ra;
    const bOpen = !rb;
    if (aOpen !== bOpen) return aOpen ? -1 : 1; // open questions first
    if (!aOpen && !bOpen && ra !== rb) return ra < rb ? 1 : -1; // answered: date desc
    const ca = createdAtOf(a);
    const cb = createdAtOf(b);
    if (ca < cb) return 1;
    if (ca > cb) return -1;
    return 0;
  });
}

// Phase 76: chronological max of two 'YYYY-MM-DD' strings (either may be null).
// The fixed format makes lexicographic comparison == chronological. Returns null
// only when both are null — so a card with no paper at or below it stays "open"
// (sortByRecency keeps it in the open-questions-first group).
function maxYmd(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return a >= b ? a : b;
}

// Phase 72e-1: open-feedback count per edge for curated cards. One grouped query;
// counts only live (status = 'open'), not-hidden items. Returns Map edgeId → int.
async function loadOpenFeedbackCountByEdge(edgeIds) {
  const byEdge = new Map();
  if (!edgeIds || edgeIds.length === 0) return byEdge;
  const result = await pool.query(
    `SELECT edge_id, COUNT(*)::int AS cnt
       FROM feedback_items
      WHERE edge_id = ANY($1::int[]) AND is_hidden = false AND status = 'open'
        AND kind <> 'new_child'
      GROUP BY edge_id`,
    [edgeIds]
  );
  for (const row of result.rows) byEdge.set(row.edge_id, row.cnt);
  return byEdge;
}

// Phase 72f: top link per edge for OPEN-community cards and root rows — the
// highest-voted link (ties: newest created_at), legal-held excluded. One query
// with DISTINCT ON, no N+1. Returns Map edgeId → topLink | (absent). Shape mirrors
// the GET /votes/web-links/:edgeId link shape the frontend already renders.
async function loadTopLinkByEdge(edgeIds, userId) {
  const byEdge = new Map();
  if (!edgeIds || edgeIds.length === 0) return byEdge;
  const result = await pool.query(
    `SELECT DISTINCT ON (cl.edge_id)
            cl.id, cl.edge_id, cl.url, cl.title, cl.comment, cl.created_at,
            cl.added_by, u.username AS added_by_username, u.orcid_id AS author_orcid_id,
            COALESCE(vc.cnt, 0) AS vote_count,
            EXISTS (SELECT 1 FROM concept_link_votes clv
                     WHERE clv.concept_link_id = cl.id AND clv.user_id = $2) AS user_voted
       FROM concept_links cl
       LEFT JOIN users u ON u.id = cl.added_by
       LEFT JOIN (SELECT concept_link_id, COUNT(*) AS cnt
                    FROM concept_link_votes GROUP BY concept_link_id) vc
         ON vc.concept_link_id = cl.id
      WHERE cl.edge_id = ANY($1::int[]) AND cl.legal_hold = false
      ORDER BY cl.edge_id, COALESCE(vc.cnt, 0) DESC, cl.created_at DESC`,
    [edgeIds, userId]
  );
  for (const row of result.rows) {
    byEdge.set(row.edge_id, {
      id: row.id,
      edgeId: row.edge_id,
      url: row.url,
      title: row.title,
      comment: row.comment,
      voteCount: parseInt(row.vote_count, 10),
      userVoted: row.user_voted || false,
      addedBy: row.added_by,
      addedByUsername: row.added_by_username,
      authorOrcidId: orcidForDisplay(row.author_orcid_id),
      createdAt: row.created_at,
    });
  }
  return byEdge;
}

// ============================================================
// Phase 73: restructuring curated graphs (group / move / ungroup)
// Shared path-rewrite helpers. These run INSIDE the caller's transaction on a
// client that has already issued BEGIN. Edge ids are never changed — only
// graph_path and parent_id are rewritten (keeping answers and feedback attached),
// plus every user's graph_tabs path for tabs inside a
// moved subtree. Path-scoped matching only (graph_path prefix), never by concept
// id alone (CLAUDE.md). graph_path is root-to-parent inclusive; graph_tabs store
// `path` = the viewed edge's graph_path (the parent prefix) and `concept_id` =
// the viewed child, so the full node path is `path || concept_id`.
// ============================================================

const RESTRUCTURE_EDGE_CAP = 1000;

// Lock (FOR UPDATE) the "moved set" for a group/move: the selected top edges plus
// every path-scoped descendant, INCLUDING soft-deleted ones (so restore-by-re-add
// keeps working at the new location). G = the shared graph_path of the selected
// siblings; selectedChildIds = their child concepts. A descendant of a selected
// concept C_i has graph_path[1:L] = G and graph_path[L+1] = C_i.
async function lockMovedSet(client, selectedEdgeIds, G, selectedChildIds) {
  const L = G.length;
  const gLiteral = '{' + G.join(',') + '}';
  const result = await client.query(
    `SELECT id, child_id, graph_path, attribute_id, legal_hold, deleted_at
       FROM edges e
      WHERE e.id = ANY($1::int[])
         OR (e.graph_path[1:$2] = $3::integer[] AND e.graph_path[$4] = ANY($5::int[]))
      ORDER BY COALESCE(array_length(e.graph_path, 1), 0)
      FOR UPDATE`,
    [selectedEdgeIds, L, gLiteral, L + 1, selectedChildIds]
  );
  return result.rows;
}

// Any legal hold on the given edges or their links blocks a restructure.
async function anyLegalHoldInSet(client, edgeIds) {
  if (!edgeIds.length) return false;
  const e = await client.query(
    'SELECT 1 FROM edges WHERE id = ANY($1::int[]) AND legal_hold = true LIMIT 1', [edgeIds]
  );
  if (e.rows.length) return true;
  const l = await client.query(
    'SELECT 1 FROM concept_links WHERE edge_id = ANY($1::int[]) AND legal_hold = true LIMIT 1', [edgeIds]
  );
  return l.rows.length > 0;
}

// Rewrite graph_path + parent_id for a set of edges (ids kept) and the matching
// graph_tabs rows. computeNewPath(oldPathArr) -> newPathArr. Throws a tagged error
// (err.restructureCode = 'conflict', err.conflictNames) if a rewritten identity
// would collide with an edge outside the set (visible OR soft-deleted). New paths
// are disjoint from every edge's old path in a valid move (the inserted/removed
// element differs), so sequential per-edge UPDATEs never transiently violate the
// (parent_id, child_id, graph_path, attribute_id) unique constraint.
async function applyPathRewrite(client, movedRows, computeNewPath) {
  const idArr = movedRows.map((r) => r.id);
  for (const r of movedRows) {
    const newPath = computeNewPath(r.graph_path || []);
    const literal = '{' + newPath.join(',') + '}';
    const clash = await client.query(
      `SELECT c.name
         FROM edges e JOIN concepts c ON c.id = e.child_id
        WHERE e.child_id = $1 AND e.graph_path = $2::integer[] AND e.id <> ALL($3::int[])
        LIMIT 1`,
      [r.child_id, literal, idArr]
    );
    if (clash.rows.length) {
      const err = new Error('conflict');
      err.restructureCode = 'conflict';
      err.conflictNames = [clash.rows[0].name];
      throw err;
    }
  }
  for (const r of movedRows) {
    const oldPath = r.graph_path || [];
    const newPath = computeNewPath(oldPath);
    const newParent = newPath.length ? newPath[newPath.length - 1] : null;
    const newLiteral = '{' + newPath.join(',') + '}';
    const oldLiteral = '{' + oldPath.join(',') + '}';
    await client.query(
      'UPDATE edges SET graph_path = $1::integer[], parent_id = $2 WHERE id = $3',
      [newLiteral, newParent, r.id]
    );
    // Rewrite tabs pointing at this edge's OLD identity (path + concept_id) so no
    // tab inside a moved subtree goes blank.
    await client.query(
      'UPDATE graph_tabs SET path = $1::integer[], updated_at = CURRENT_TIMESTAMP WHERE concept_id = $2 AND path = $3::integer[]',
      [newLiteral, r.child_id, oldLiteral]
    );
  }
}

// Validate + lock the selected sibling edges for a group/move. They must all
// exist, be visible (not hidden), not soft-deleted, and share parent_id,
// graph_path and attribute. At the root level (parent_id NULL, graph_path '{}')
// they must also share a community. Returns either { ok, rows, G, selectedChildIds,
// attributeId, communityId, parentForLevel } or { ok:false, status, code, error }.
async function validateSelectedSiblings(client, selectedEdgeIds) {
  if (!selectedEdgeIds.length) {
    return { ok: false, status: 400, code: 'not_siblings', error: 'Select at least one question.' };
  }
  const sel = await client.query(
    `SELECT e.id, e.parent_id, e.graph_path, e.child_id, e.attribute_id,
            e.is_hidden, e.deleted_at, c.community_id
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE e.id = ANY($1::int[])
      FOR UPDATE`,
    [selectedEdgeIds]
  );
  if (sel.rows.length !== selectedEdgeIds.length) {
    return { ok: false, status: 400, code: 'not_siblings', error: 'Some selected questions no longer exist.' };
  }
  if (sel.rows.some((r) => r.deleted_at)) {
    return { ok: false, status: 409, code: 'edge_deleted', error: 'One of the selected questions has been deleted.' };
  }
  if (sel.rows.some((r) => r.is_hidden)) {
    return { ok: false, status: 400, code: 'not_siblings', error: 'One of the selected questions is hidden.' };
  }
  const first = sel.rows[0];
  const samePath = (a) => (a.graph_path || []).join(',') === (first.graph_path || []).join(',');
  const sameParent = (a) => (a.parent_id === null ? first.parent_id === null : a.parent_id === first.parent_id);
  if (!sel.rows.every((r) => samePath(r) && sameParent(r))) {
    return { ok: false, status: 400, code: 'not_siblings', error: 'The selected questions are not all siblings.' };
  }
  if (new Set(sel.rows.map((r) => r.attribute_id)).size > 1) {
    return { ok: false, status: 400, code: 'not_siblings', error: 'The selected questions do not share the same attribute.' };
  }
  const isRoot = first.parent_id === null;
  if (isRoot && new Set(sel.rows.map((r) => r.community_id)).size > 1) {
    return { ok: false, status: 400, code: 'not_siblings', error: 'The selected questions must be in the same community.' };
  }
  const G = first.graph_path || [];
  return {
    ok: true,
    rows: sel.rows,
    G,
    selectedChildIds: sel.rows.map((r) => r.child_id),
    attributeId: first.attribute_id,
    communityId: first.community_id,
    parentForLevel: G.length ? G[G.length - 1] : null,
  };
}

const conceptsController = {
  // Get all root concepts (concepts with no parents)
  getRootConcepts: async (req, res) => {
    try {
      const { sort, communityId } = req.query; // 'new' or default (saves)

      // Phase 71: roots are scoped to a community.
      const cid = parseInt(communityId, 10);
      if (!cid || isNaN(cid)) {
        return res.status(400).json({ error: 'communityId is required' });
      }

      const orderClause = sort === 'new'
        ? 'ORDER BY root_e.created_at DESC, c.name'
        : 'ORDER BY vote_count DESC, c.name';

      const query = `
        SELECT DISTINCT c.id, c.name, c.created_at,
          COALESCE(COUNT(DISTINCT child_e.id), 0) as child_count,
          root_e.id as edge_id,
          root_e.created_at as edge_created_at,
          root_e.created_by as created_by,
          a.id as attribute_id,
          a.name as attribute_name,
          COALESCE(COUNT(DISTINCT v.id), 0) as vote_count,
          BOOL_OR(v.user_id = $1) as user_voted,
          (SELECT COUNT(DISTINCT rv.user_id) FROM replace_votes rv WHERE rv.edge_id = root_e.id) as swap_count,
          (SELECT COUNT(*) > 0 FROM replace_votes rv WHERE rv.edge_id = root_e.id AND rv.user_id = $1) as user_swapped,
          (SELECT COUNT(*) FROM concept_flags cf WHERE cf.edge_id = root_e.id) as flag_count,
          (SELECT COUNT(*) > 0 FROM concept_flags cf WHERE cf.edge_id = root_e.id AND cf.user_id = $1) as user_flagged,
          (SELECT COUNT(*) FROM concept_links cl
           WHERE cl.edge_id = root_e.id AND cl.legal_hold = false) as link_count
        FROM concepts c
        LEFT JOIN edges child_e ON c.id = child_e.parent_id AND child_e.graph_path = ARRAY[c.id] AND child_e.is_hidden = false
        LEFT JOIN edges root_e ON root_e.child_id = c.id AND root_e.parent_id IS NULL AND root_e.graph_path = '{}' AND root_e.is_hidden = false
        LEFT JOIN attributes a ON root_e.attribute_id = a.id
        LEFT JOIN votes v ON root_e.id = v.edge_id
        WHERE root_e.id IS NOT NULL AND c.community_id = $2
        GROUP BY c.id, c.name, c.created_at, root_e.id, root_e.created_at, root_e.created_by, a.id, a.name
        ${orderClause};
      `;

      const result = await pool.query(query, [req.user ? req.user.userId : -1, cid]);

      // Phase 72b: in curated communities, attach per-root answers[] and sortDate
      // and re-order by the recency rule (sort param ignored). Open communities
      // return exactly what they returned before (no new fields, SQL order kept).
      const modeRow = await pool.query('SELECT mode FROM communities WHERE id = $1', [cid]);
      if (modeRow.rows[0]?.mode === 'curated' && result.rows.length > 0) {
        const rootEdgeIds = result.rows.map((r) => r.edge_id);
        const rootConceptIds = result.rows.map((r) => r.id);

        const answersByEdge = await loadAnswersByEdge(rootEdgeIds);

        // Newest answer date on any descendant edge of each root. A root's
        // descendants have graph_path starting with [rootConceptId].
        const descResult = await pool.query(
          `SELECT e.graph_path[1] AS root_id,
                  to_char(MAX(cl.published_on), 'YYYY-MM-DD') AS max_date
             FROM edges e
             JOIN concept_links cl ON cl.edge_id = e.id AND cl.legal_hold = false
            WHERE e.graph_path[1] = ANY($1::int[])
              AND array_length(e.graph_path, 1) >= 1
              AND e.is_hidden = false
            GROUP BY e.graph_path[1]`,
          [rootConceptIds]
        );
        const descDateByRoot = new Map();
        for (const row of descResult.rows) descDateByRoot.set(row.root_id, row.max_date);

        for (const root of result.rows) {
          const answers = answersByEdge.get(root.edge_id) || [];
          root.answers = answers;
          const ownDate = answers.length > 0 ? answers[0].publishedOn : null;
          // Phase 76: most recent paper = newest of own and any descendant answer.
          const recency = maxYmd(ownDate, descDateByRoot.get(root.id) || null);
          // Open questions (no own or descendant answer) have a null sortDate —
          // they are not ranked by date but sorted first by created_at (see
          // sortByRecency). Do not fall back to created_at in the returned field.
          root.sortDate = recency;
          root._recency = recency;
        }
        sortByRecency(
          result.rows,
          (r) => r._recency,
          (r) => r.edge_created_at
        );
        for (const root of result.rows) delete root._recency;

        // Phase 72e-1: open-feedback count per curated card.
        const feedbackByEdge = await loadOpenFeedbackCountByEdge(rootEdgeIds);
        for (const root of result.rows) {
          root.openFeedbackCount = feedbackByEdge.get(root.edge_id) || 0;
        }

        // Phase 74b: tagValueIds per root question and per answer (curated only).
        await attachCuratedTags(result.rows);
        // Phase 75b: raisedBy per root question and raisedQuestions per answer.
        await attachCuratedRaisedBy(result.rows, cid);
        // Phase 77: "Added by <username>" for contributor-created roots and answers.
        await attachContributorAttribution(result.rows, cid);
      } else if (modeRow.rows[0]?.mode !== 'curated' && result.rows.length > 0) {
        // Phase 72f: open communities attach the top link per root row for the
        // in-card link preview. link_count is already selected above.
        const rootEdgeIds = result.rows.map((r) => r.edge_id);
        const topLinkByEdge = await loadTopLinkByEdge(rootEdgeIds, req.user ? req.user.userId : -1);
        for (const root of result.rows) {
          root.topLink = topLinkByEdge.get(root.edge_id) || null;
        }
      }

      // Phase 74a-2: descendantLinkCount per root — distinct trimmed URLs of links
      // on the root's own edge and every path-scoped descendant edge (visible edges
      // only; legal-held/legal-removed links excluded). One query for all roots.
      // A graph_path never crosses communities, so scoping by the child concept's
      // community is enough; root edges key on child_id, descendants on graph_path[1].
      if (result.rows.length > 0) {
        const descLinkRes = await pool.query(
          `SELECT COALESCE(e.graph_path[1], e.child_id) AS root_concept_id,
                  COUNT(DISTINCT btrim(cl.url))::int AS cnt
             FROM edges e
             JOIN concepts c ON c.id = e.child_id
             JOIN concept_links cl ON cl.edge_id = e.id AND cl.legal_hold = false
            WHERE c.community_id = $1
              AND e.is_hidden = false AND e.deleted_at IS NULL
            GROUP BY COALESCE(e.graph_path[1], e.child_id)`,
          [cid]
        );
        const descLinkByRoot = new Map();
        for (const row of descLinkRes.rows) descLinkByRoot.set(row.root_concept_id, row.cnt);
        for (const root of result.rows) {
          root.descendantLinkCount = descLinkByRoot.get(root.id) || 0;
        }
      }

      const userCountResult = await pool.query('SELECT COUNT(*) as total_users FROM users');
      const totalUsers = parseInt(userCountResult.rows[0].total_users);

      res.json({ concepts: result.rows, totalUsers });
    } catch (error) {
      console.error('Error fetching root concepts:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Minimal public lookup of a concept's community, so a guest deep link
  // (/concept/:id, /link/:id) can adopt the question's community — the same
  // community_id the logged-in createGraphTab path reads. Visibility matches the
  // other concept GETs (concept existence): a missing concept returns 404.
  getConceptCommunity: async (req, res) => {
    const { id } = req.params;
    try {
      const result = await pool.query(
        'SELECT community_id FROM concepts WHERE id = $1',
        [id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Concept not found' });
      }
      res.json({ communityId: result.rows[0].community_id ?? null });
    } catch (error) {
      console.error('Error fetching concept community:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Resolve where a question link should actually open. A link is
  // /concept/<id>?path=<root-to-parent ids>; if the question or a goal above it
  // was later moved (an import or Edit-mode restructure), that exact path no
  // longer has an edge and getConceptWithChildren returns the question with no
  // answers and no sub-questions. This read-only lookup finds the question's own
  // edges, checks the paths above them, and returns the best path to open plus a
  // status. It does NOT walk the whole community tree (search does); it uses a
  // fixed number of queries because it runs on every link open. `path` has the
  // same meaning as in the link (root-to-parent ids, not the question itself;
  // empty/absent for a root). Response { path, status } where `path` is an edge's
  // graph_path (root-to-parent, never with the question's own id appended).
  getConceptPlacement: async (req, res) => {
    const { id } = req.params;
    const conceptId = Number(id);
    // 404 for a non-positive-integer id, matching getConceptWithChildren's refusal
    // to serve a question that cannot exist.
    if (!Number.isInteger(conceptId) || conceptId <= 0) {
      return res.status(404).json({ error: 'Concept not found' });
    }

    try {
      const conceptResult = await pool.query(
        `SELECT co.mode
           FROM concepts c
           JOIN communities co ON co.id = c.community_id
          WHERE c.id = $1`,
        [conceptId]
      );
      if (conceptResult.rows.length === 0) {
        return res.status(404).json({ error: 'Concept not found' });
      }
      // Phase 83: the community mode and, for a resolvable placement, the number of
      // visible sub-questions directly beneath the question at the returned path,
      // counted with the same conditions as the child_count on that question's card
      // (direct child edges, is_hidden = false). AppShell uses this to decide rule 2
      // (a question with sub-questions opens its own page). 0 for removed/none.
      const communityMode = conceptResult.rows[0].mode || null;
      const countSubQuestions = async (parentPath) => {
        // The sub-question edges sit at graph_path = <question's own path> || conceptId,
        // with parent_id = conceptId. (parentPath || conceptId is never empty.)
        const r = await pool.query(
          `SELECT COUNT(*)::int AS n
             FROM edges
            WHERE parent_id = $1 AND graph_path = $2::int[] AND is_hidden = false`,
          [conceptId, [...parentPath, conceptId]]
        );
        return r.rows[0].n;
      };
      // A legally-removed question is not placeable; 404 exactly as
      // getConceptWithChildren does (so the link leaks nothing).
      if (await isConceptLegallySuppressed(conceptId)) {
        return res.status(404).json({ error: 'Concept not found' });
      }

      // Requested path: ignore entries that are not positive integers, and use at
      // most the first 50 (bounds junk like a 200-entry path).
      const { path } = req.query;
      const requested = (typeof path === 'string' && path.length > 0 ? path.split(',') : [])
        .slice(0, 50)
        .map((s) => parseInt(s, 10))
        .filter((n) => Number.isInteger(n) && n > 0);
      const toText = (arr) => '{' + arr.join(',') + '}';
      const requestedText = toText(requested);

      // 1. The question's own edges (every placement, including hidden/soft-deleted
      //    /legal-held ones — we classify them below). One query.
      const ownEdges = (await pool.query(
        `SELECT id, graph_path, is_hidden, deleted_at, legal_hold
         FROM edges WHERE child_id = $1`,
        [conceptId]
      )).rows;

      // 2. The ancestor edges on the path above each own edge. An own edge with
      //    graph_path [p1..pk] sits under the edges (child = p_i, graph_path =
      //    [p1..p(i-1)]) for i = 1..k. Collect the distinct (child_id, path) pairs
      //    and fetch them by FULL path (never by concept id alone) in one query.
      const wantChild = [];
      const wantPath = [];
      const seen = new Set();
      for (const e of ownEdges) {
        const gp = (e.graph_path || []).map(Number);
        for (let i = 0; i < gp.length; i++) {
          const ancText = toText(gp.slice(0, i));
          const key = gp[i] + ':' + ancText;
          if (seen.has(key)) continue;
          seen.add(key);
          wantChild.push(gp[i]);
          wantPath.push(ancText);
        }
      }
      const ancVisible = new Map(); // "childId:{path}" -> true when that ancestor edge is visible
      if (wantChild.length > 0) {
        const ancRows = (await pool.query(
          `SELECT e.child_id, e.graph_path, e.is_hidden, e.deleted_at, e.legal_hold
           FROM edges e
           JOIN unnest($1::int[], $2::text[]) AS w(child_id, gp)
             ON e.child_id = w.child_id AND e.graph_path::text = w.gp`,
          [wantChild, wantPath]
        )).rows;
        for (const row of ancRows) {
          const key = row.child_id + ':' + toText((row.graph_path || []).map(Number));
          const visible = row.is_hidden === false && row.deleted_at === null && row.legal_hold === false;
          ancVisible.set(key, (ancVisible.get(key) !== false) && visible);
        }
      }
      // "Visible" (same rule as search placements): the edge AND every edge on the
      // path above it are is_hidden = false, deleted_at IS NULL, legal_hold = false.
      // A missing ancestor edge (broken path) counts as not visible.
      const ancestorsAllVisible = (gp) => {
        for (let i = 0; i < gp.length; i++) {
          if (ancVisible.get(gp[i] + ':' + toText(gp.slice(0, i))) !== true) return false;
        }
        return true;
      };

      // Classify the own edges.
      const sharedIds = (gp) => {
        const reqSet = new Set(requested);
        let n = 0;
        for (const x of new Set(gp)) if (reqSet.has(x)) n++;
        return n;
      };
      const sameParent = (gp) => (gp.length ? gp[gp.length - 1] : null) === (requested.length ? requested[requested.length - 1] : null);

      let exactEdge = null;
      const visible = [];
      const removed = [];
      for (const e of ownEdges) {
        const gp = (e.graph_path || []).map(Number);
        const isDeleted = e.deleted_at !== null;
        const isHeld = e.legal_hold === true;
        const isHidden = e.is_hidden === true;
        const cand = { edgeId: e.id, graphPath: gp };
        // Step 1: exact requested path, neither soft-deleted nor legal-held
        // (keeps today's behavior for every link that still works). is_hidden is
        // not checked here, matching getConceptWithChildren.
        if (toText(gp) === requestedText && !isDeleted && !isHeld) exactEdge = gp;
        if (!isHidden && !isDeleted && !isHeld && ancestorsAllVisible(gp)) visible.push(cand);
        if (isDeleted && !isHeld) removed.push(cand);
      }

      if (exactEdge !== null) {
        return res.json({ path: exactEdge, status: 'exact', communityMode, subQuestionCount: await countSubQuestions(exactEdge) });
      }
      // Tie-break: most ids shared with the requested path, then same direct
      // parent, then the lowest edge id.
      const byBest = (a, b) => {
        const sa = sharedIds(a.graphPath), sb = sharedIds(b.graphPath);
        if (sa !== sb) return sb - sa;
        const pa = sameParent(a.graphPath) ? 0 : 1, pb = sameParent(b.graphPath) ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return a.edgeId - b.edgeId;
      };
      if (visible.length > 0) {
        const movedPath = visible.slice().sort(byBest)[0].graphPath;
        return res.json({ path: movedPath, status: 'moved', communityMode, subQuestionCount: await countSubQuestions(movedPath) });
      }
      if (removed.length > 0) {
        // Prefer a soft-deleted edge at exactly the requested path, then the same
        // tie-break as above.
        const best = removed.slice().sort((a, b) => {
          const ea = toText(a.graphPath) === requestedText ? 0 : 1;
          const eb = toText(b.graphPath) === requestedText ? 0 : 1;
          if (ea !== eb) return ea - eb;
          return byBest(a, b);
        })[0];
        return res.json({ path: best.graphPath, status: 'removed', communityMode, subQuestionCount: 0 });
      }
      return res.json({ path: requested, status: 'none', communityMode, subQuestionCount: 0 });
    } catch (error) {
      console.error('Error resolving concept placement:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Get a concept by ID with its children in a specific context
  getConceptWithChildren: async (req, res) => {
    const { id } = req.params;
    const { path, sort } = req.query;

    try {
      const conceptResult = await pool.query(
        'SELECT * FROM concepts WHERE id = $1',
        [id]
      );

      if (conceptResult.rows.length === 0) {
        return res.status(404).json({ error: 'Concept not found' });
      }

      // Security sweep: a legally-removed question must not be fetchable by id. 404
      // when the concept is itself held, or when all its placements are held with
      // none left visible. An owner-soft-deleted question is NOT suppressed, so the
      // "removed" notice and restore flows keep working.
      if (await isConceptLegallySuppressed(id)) {
        return res.status(404).json({ error: 'Concept not found' });
      }

      const concept = conceptResult.rows[0];
      const graphPath = path ? path.split(',').map(Number) : [];
      graphPath.push(parseInt(id));

      const orderClause = sort === 'new'
        ? 'ORDER BY e.created_at DESC, c.name'
        : 'ORDER BY vote_count DESC, c.name';

      const childrenQuery = `
        SELECT
          c.id,
          c.name,
          e.id as edge_id,
          e.graph_path,
          e.created_at as edge_created_at,
          e.created_by as created_by,
          a.id as attribute_id,
          a.name as attribute_name,
          COUNT(DISTINCT v.id) as vote_count,
          BOOL_OR(v.user_id = $2) as user_voted,
          COUNT(DISTINCT child_edges.id) as child_count,
          (SELECT COUNT(DISTINCT rv.user_id) FROM replace_votes rv WHERE rv.edge_id = e.id) as swap_count,
          (SELECT COUNT(*) > 0 FROM replace_votes rv WHERE rv.edge_id = e.id AND rv.user_id = $2) as user_swapped,
          (SELECT COUNT(*) FROM concept_flags cf WHERE cf.edge_id = e.id) as flag_count,
          (SELECT COUNT(*) > 0 FROM concept_flags cf WHERE cf.edge_id = e.id AND cf.user_id = $2) as user_flagged,
          (SELECT COUNT(*) FROM concept_links cl
           WHERE cl.edge_id = e.id AND cl.legal_hold = false) as link_count
        FROM edges e
        JOIN concepts c ON e.child_id = c.id
        JOIN attributes a ON e.attribute_id = a.id
        LEFT JOIN votes v ON e.id = v.edge_id
        LEFT JOIN edges child_edges ON child_edges.parent_id = c.id AND child_edges.graph_path = e.graph_path || c.id AND child_edges.is_hidden = false
        WHERE e.parent_id = $1 AND e.graph_path = $3 AND e.is_hidden = false
        GROUP BY c.id, c.name, e.id, e.graph_path, e.created_at, e.created_by, a.id, a.name
        ${orderClause};
      `;

      const childrenResult = await pool.query(childrenQuery, [
        id,
        req.user ? req.user.userId : -1,
        graphPath
      ]);

      // Feature (Phase 69): cross-sibling-descendant flag. For each direct child,
      // find any occurrence of that same concept DEEPER in this concept's subtree
      // (a longer graph_path sharing this concept's full path as a prefix). Within
      // this subtree a deeper occurrence can only sit under a sibling (cycles are
      // prevented), so this is exactly "also a descendant of one of its siblings".
      // graphPath here IS the children's graph_path (root-to-this-concept inclusive).
      const childIds = childrenResult.rows.map((r) => r.id);
      if (childIds.length > 0) {
        const nestedResult = await pool.query(
          `SELECT e.child_id, e.id AS edge_id, e.graph_path, e.parent_id
           FROM edges e
           JOIN concepts pc ON pc.id = e.parent_id
           WHERE e.graph_path[1:$1] = $2::int[]
             AND array_length(e.graph_path, 1) > $1
             AND e.is_hidden = false
             AND e.child_id = ANY($3::int[])`,
          [graphPath.length, graphPath, childIds]
        );
        // Security sweep (item 4): the sibling parent name can be a legally-removed
        // question, so resolve it through the shared name helper ("Removed question").
        const nestedParentNames = await namesForIds(nestedResult.rows.map((r) => r.parent_id));
        const nestedByChild = new Map();
        for (const row of nestedResult.rows) {
          if (!nestedByChild.has(row.child_id)) nestedByChild.set(row.child_id, []);
          nestedByChild.get(row.child_id).push({
            edgeId: row.edge_id,
            graphPath: row.graph_path,
            parentName: nestedParentNames.get(row.parent_id) || null,
          });
        }
        for (const child of childrenResult.rows) {
          child.nestedLocations = nestedByChild.get(child.id) || [];
        }
      }

      let currentEdgeVoteCount = null;
      let currentAttribute = null;
      let currentEdgeId = null;
      let currentEdgeCreatedBy = null;
      // Phase 73 follow-up: whether the current edge is soft-deleted. The edge
      // lookups below carry no is_hidden/deleted_at filter, so they still resolve a
      // deleted edge (e.g. a question opened from an old sidebar tab); the frontend
      // uses this to show a "removed" notice instead of empty content.
      let currentEdgeDeleted = false;
      if (graphPath.length >= 2) {
        const parentId = graphPath[graphPath.length - 2];
        const parentPath = graphPath.slice(0, -1);

        const edgeVoteQuery = `
          SELECT e.id as edge_id, e.deleted_at, e.created_by, COUNT(DISTINCT v.id) as vote_count, a.id as attribute_id, a.name as attribute_name
          FROM edges e
          JOIN attributes a ON e.attribute_id = a.id
          LEFT JOIN votes v ON e.id = v.edge_id
          WHERE e.parent_id = $1 AND e.child_id = $2 AND e.graph_path = $3
          GROUP BY e.id, e.deleted_at, e.created_by, a.id, a.name
        `;

        const edgeVoteResult = await pool.query(edgeVoteQuery, [parentId, id, parentPath]);
        if (edgeVoteResult.rows.length > 0) {
          currentEdgeId = edgeVoteResult.rows[0].edge_id;
          currentEdgeCreatedBy = edgeVoteResult.rows[0].created_by;
          currentEdgeDeleted = !!edgeVoteResult.rows[0].deleted_at;
          currentEdgeVoteCount = parseInt(edgeVoteResult.rows[0].vote_count || 0);
          currentAttribute = {
            id: edgeVoteResult.rows[0].attribute_id,
            name: edgeVoteResult.rows[0].attribute_name
          };
        }
      } else if (graphPath.length === 1) {
        const edgeVoteQuery = `
          SELECT e.id as edge_id, e.deleted_at, e.created_by, COUNT(DISTINCT v.id) as vote_count, a.id as attribute_id, a.name as attribute_name
          FROM edges e
          JOIN attributes a ON e.attribute_id = a.id
          LEFT JOIN votes v ON e.id = v.edge_id
          WHERE e.parent_id IS NULL AND e.child_id = $1 AND e.graph_path = '{}'
          GROUP BY e.id, e.deleted_at, e.created_by, a.id, a.name
        `;

        const edgeVoteResult = await pool.query(edgeVoteQuery, [id]);
        if (edgeVoteResult.rows.length > 0) {
          currentEdgeId = edgeVoteResult.rows[0].edge_id;
          currentEdgeCreatedBy = edgeVoteResult.rows[0].created_by;
          currentEdgeDeleted = !!edgeVoteResult.rows[0].deleted_at;
          currentEdgeVoteCount = parseInt(edgeVoteResult.rows[0].vote_count || 0);
          currentAttribute = {
            id: edgeVoteResult.rows[0].attribute_id,
            name: edgeVoteResult.rows[0].attribute_name
          };
        }
      }

      // Feature (Phase 69): altParentCount backs the edit-mode "also appears under
      // N" note; tunnelLinkCount backs the (retired) tunnel view.
      // altParentCount = other non-root parent contexts for this concept (matches
      // getConceptParents, which JOINs the parent concept and so excludes root
      // edges), minus the current context if it is itself a non-root parent.
      const altParentResult = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM edges e
         WHERE e.child_id = $1 AND e.parent_id IS NOT NULL AND e.is_hidden = false`,
        [id]
      );
      const altParentCount = Math.max(
        0,
        (altParentResult.rows[0].cnt || 0) - (graphPath.length >= 2 ? 1 : 0)
      );

      let tunnelLinkCount = 0;
      if (currentEdgeId) {
        const tunnelCountResult = await pool.query(
          'SELECT COUNT(*)::int AS cnt FROM tunnel_links WHERE origin_edge_id = $1',
          [currentEdgeId]
        );
        tunnelLinkCount = tunnelCountResult.rows[0].cnt || 0;
      }

      // Phase 72a: surface the owning community's mode + the caller's ownership
      // so the frontend can gate write/vote affordances on the concept page.
      let communityMode = null;
      let isCommunityOwner = false;
      let communityRole = null; // Phase 77: 'owner' | 'contributor' | null
      if (concept.community_id) {
        const commRow = await pool.query(
          'SELECT mode FROM communities WHERE id = $1',
          [concept.community_id]
        );
        communityMode = commRow.rows[0]?.mode || null;
        if (req.user) {
          communityRole = await communityAccess.roleInCommunity(concept.community_id, req.user.userId);
          isCommunityOwner = communityRole === 'owner';
        }
      }

      // Phase 72b: in curated communities, attach per-child answers[] and sortDate
      // and re-order by the recency rule. The sort param is ignored here. Open
      // communities return exactly what they returned before (no new fields).
      if (communityMode === 'curated' && childrenResult.rows.length > 0) {
        const childEdgeIds = childrenResult.rows.map((r) => r.edge_id);
        const childIds = childrenResult.rows.map((r) => r.id);

        const answersByEdge = await loadAnswersByEdge(childEdgeIds);

        // Newest answer date on any descendant edge, keyed by which direct child's
        // subtree it falls in. A descendant's graph_path extends the children's
        // graph_path (length L) by the child's id at position L+1, then deeper ids.
        const L = graphPath.length;
        const marker = L + 1;
        const descResult = await pool.query(
          `SELECT e.graph_path[${marker}] AS child_id,
                  to_char(MAX(cl.published_on), 'YYYY-MM-DD') AS max_date
             FROM edges e
             JOIN concept_links cl ON cl.edge_id = e.id AND cl.legal_hold = false
            WHERE e.graph_path[1:${L}] = $1::int[]
              AND array_length(e.graph_path, 1) > ${L}
              AND e.is_hidden = false
              AND e.graph_path[${marker}] = ANY($2::int[])
            GROUP BY e.graph_path[${marker}]`,
          [graphPath, childIds]
        );
        const descDateByChild = new Map();
        for (const row of descResult.rows) descDateByChild.set(row.child_id, row.max_date);

        for (const child of childrenResult.rows) {
          const answers = answersByEdge.get(child.edge_id) || [];
          child.answers = answers;
          const ownDate = answers.length > 0 ? answers[0].publishedOn : null;
          // Phase 76: most recent paper = newest of own and any descendant answer.
          const recency = maxYmd(ownDate, descDateByChild.get(child.id) || null);
          // Open questions (no own or descendant answer) have a null sortDate —
          // they are not ranked by date but sorted first by created_at (see
          // sortByRecency). Do not fall back to created_at in the returned field.
          child.sortDate = recency;
          child._recency = recency;
        }
        sortByRecency(
          childrenResult.rows,
          (r) => r._recency,
          (r) => r.edge_created_at
        );
        for (const child of childrenResult.rows) delete child._recency;

        // Phase 72e-1: open-feedback count per curated card.
        const feedbackByEdge = await loadOpenFeedbackCountByEdge(childEdgeIds);
        for (const child of childrenResult.rows) {
          child.openFeedbackCount = feedbackByEdge.get(child.edge_id) || 0;
        }

        // Phase 74b: tagValueIds per child question and per answer (curated only).
        await attachCuratedTags(childrenResult.rows);
        // Phase 75b: raisedBy per child question and raisedQuestions per answer.
        await attachCuratedRaisedBy(childrenResult.rows, concept.community_id);
        // Phase 77: "Added by <username>" for contributor-created children and answers.
        await attachContributorAttribution(childrenResult.rows, concept.community_id);
      } else if (communityMode !== 'curated' && childrenResult.rows.length > 0) {
        // Phase 72f: open communities attach the top link per child row for the
        // in-card link preview. link_count is already selected above.
        const childEdgeIds = childrenResult.rows.map((r) => r.edge_id);
        const topLinkByEdge = await loadTopLinkByEdge(childEdgeIds, req.user ? req.user.userId : -1);
        for (const child of childrenResult.rows) {
          child.topLink = topLinkByEdge.get(child.edge_id) || null;
        }
      }

      // Phase 74a-2: descendantLinkCount per direct child — distinct trimmed URLs
      // of links on the child's own edge and every path-scoped descendant edge
      // (visible edges only; legal-held/legal-removed links excluded). One query,
      // scoped to this concept's subtree (graph_path prefix, AD #137). A descendant
      // is keyed to the direct child whose id sits at position L+1 of its path;
      // the child's own edge (length L) keys on its child_id. Both modes.
      if (childrenResult.rows.length > 0) {
        const L = graphPath.length;
        const marker = L + 1;
        const descLinkRes = await pool.query(
          `SELECT COALESCE(e.graph_path[${marker}], e.child_id) AS child_concept_id,
                  COUNT(DISTINCT btrim(cl.url))::int AS cnt
             FROM edges e
             JOIN concept_links cl ON cl.edge_id = e.id AND cl.legal_hold = false
            WHERE e.graph_path[1:${L}] = $1::int[]
              AND e.is_hidden = false AND e.deleted_at IS NULL
              AND COALESCE(e.graph_path[${marker}], e.child_id) = ANY($2::int[])
            GROUP BY COALESCE(e.graph_path[${marker}], e.child_id)`,
          [graphPath, childrenResult.rows.map((r) => r.id)]
        );
        const descLinkByChild = new Map();
        for (const row of descLinkRes.rows) descLinkByChild.set(row.child_concept_id, row.cnt);
        for (const child of childrenResult.rows) {
          child.descendantLinkCount = descLinkByChild.get(child.id) || 0;
        }
      }

      // Phase 72f: curated own-page section shows the current question's OWN
      // answers under its title (leaf questions have no child rows). One small
      // indexed query; same shape as the children answers[].
      let currentAnswers = null;
      let currentTagValueIds = null;
      let currentRaisedBy = null;
      let currentDrawnFromCount = 0;
      let currentAddedByUsername = null;
      if (communityMode === 'curated' && currentEdgeId) {
        const m = await loadAnswersByEdge([currentEdgeId]);
        currentAnswers = m.get(currentEdgeId) || [];
        // Phase 74b: the page's own question tags + its answers' tags.
        const edgeTags = await loadEdgeTagValueIds([currentEdgeId]);
        currentTagValueIds = edgeTags.get(currentEdgeId) || [];
        const linkTags = await loadLinkTagValueIds(currentAnswers.map((a) => a.id));
        for (const a of currentAnswers) a.tagValueIds = linkTags.get(a.id) || [];
        // Phase 75b: the page's own question raised-by + its answers' raised questions.
        const rbByEdge = await loadRaisedByForEdges([currentEdgeId], concept.community_id);
        currentRaisedBy = rbByEdge.get(currentEdgeId) || [];
        const rqByLink = await loadRaisedQuestionsForLinks(currentAnswers.map((a) => a.id), concept.community_id);
        // Phase 83b: per-answer count of OTHER questions this paper answers.
        const spByLink = await loadSamePaperCounts(currentAnswers.map((a) => a.id), concept.community_id);
        // Phase 85b: the page's own question drawnFromCount, and per-answer
        // code/named/bears-on fields.
        const cdfByEdge = await graphLinkReads.loadDrawnFromCounts([currentEdgeId], concept.community_id);
        currentDrawnFromCount = cdfByEdge.get(currentEdgeId) || 0;
        const glByLink = await graphLinkReads.loadAnswerGraphInfo(currentAnswers.map((a) => a.id), concept.community_id);
        for (const a of currentAnswers) {
          const rq = rqByLink.get(a.id) || { questions: [], count: 0 };
          a.raisedQuestions = rq.questions;
          a.raisedCount = rq.count;
          a.samePaperCount = spByLink.get(a.id) || 0;
          graphLinkReads.applyAnswerGraphInfo(a, glByLink.get(a.id));
        }
        // Phase 77: "Added by <username>" for the page's own question and answers
        // when added by a contributor (not an owner).
        const contribMap = await loadContributorUsernames(concept.community_id);
        if (contribMap.size > 0) {
          if (currentEdgeCreatedBy != null && contribMap.has(currentEdgeCreatedBy)) {
            currentAddedByUsername = contribMap.get(currentEdgeCreatedBy);
          }
          for (const a of currentAnswers) {
            if (a.addedBy != null && contribMap.has(a.addedBy)) a.addedByUsername = contribMap.get(a.addedBy);
          }
        }
      }

      // Phase 85d: approaches in colour for the sub-questions on this page (curated
      // only). null in open communities, on pages with no sub-questions, and when
      // fewer than two approaches still have a question here. One query on a page
      // without a set; at most three with one.
      let approaches = null;
      if (communityMode === 'curated' && currentEdgeId && childrenResult.rows.length > 0) {
        approaches = await approachReads.loadPageApproaches(currentEdgeId, concept.community_id);
      }

      res.json({
        concept,
        path: graphPath,
        children: childrenResult.rows,
        approaches,
        currentEdgeVoteCount,
        currentAttribute,
        currentEdgeId,
        currentEdgeDeleted,
        currentAnswers,
        currentTagValueIds,
        currentRaisedBy,
        currentDrawnFromCount,
        currentAddedByUsername,
        // Phase 77: whether the current question's edge was created by the caller
        // (gates a contributor's own-item edit controls on the question's own page).
        currentEdgeMine: req.user ? currentEdgeCreatedBy === req.user.userId : false,
        altParentCount,
        tunnelLinkCount,
        communityId: concept.community_id,
        communityMode,
        isCommunityOwner,
        communityRole,
      });
    } catch (error) {
      console.error('Error fetching concept:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Get all parent contexts for a concept (used by the Diff modal; also backs the
  // "also asked in" bridge target resolution).
  getConceptParents: async (req, res) => {
    const { id } = req.params;
    const { originPath } = req.query;

    try {
      const conceptResult = await pool.query(
        'SELECT * FROM concepts WHERE id = $1',
        [id]
      );

      if (conceptResult.rows.length === 0) {
        return res.status(404).json({ error: 'Concept not found' });
      }

      // Security sweep: this returns the concept row (its name) and its parents'
      // names, so a legally-removed question must 404 here too.
      if (await isConceptLegallySuppressed(id)) {
        return res.status(404).json({ error: 'Concept not found' });
      }

      const concept = conceptResult.rows[0];

      let originEdgeId = null;
      let originParentId = null;
      let originGraphPath = null;
      if (originPath) {
        const pathArray = originPath.split(',').map(Number);

        if (pathArray.length > 0) {
          originParentId = pathArray[pathArray.length - 1];
          originGraphPath = pathArray;

          const originEdgeResult = await pool.query(
            'SELECT id FROM edges WHERE parent_id = $1 AND child_id = $2 AND graph_path = $3',
            [originParentId, id, originGraphPath]
          );

          if (originEdgeResult.rows.length > 0) {
            originEdgeId = originEdgeResult.rows[0].id;
          }
        }
      }

      let parentsQuery;
      let parentsParams;

      if (originEdgeId) {
        parentsQuery = `
          SELECT
            c.id,
            c.name,
            e.id as edge_id,
            e.graph_path,
            a.id as attribute_id,
            a.name as attribute_name,
            COUNT(DISTINCT v.id) as vote_count,
            BOOL_OR(v.user_id = $2) as user_voted,
            COUNT(DISTINCT sv.id) as link_count,
            BOOL_OR(sv.user_id = $2) as user_linked
          FROM edges e
          JOIN concepts c ON e.parent_id = c.id
          JOIN attributes a ON e.attribute_id = a.id
          LEFT JOIN votes v ON e.id = v.edge_id
          LEFT JOIN similarity_votes sv ON sv.origin_edge_id = $3 AND sv.similar_edge_id = e.id
          WHERE e.child_id = $1 AND e.is_hidden = false AND e.legal_hold = false
          GROUP BY c.id, c.name, e.id, e.graph_path, a.id, a.name
          ORDER BY link_count DESC, vote_count DESC, c.name;
        `;
        parentsParams = [id, req.user ? req.user.userId : -1, originEdgeId];
      } else {
        parentsQuery = `
          SELECT
            c.id,
            c.name,
            e.id as edge_id,
            e.graph_path,
            a.id as attribute_id,
            a.name as attribute_name,
            COUNT(DISTINCT v.id) as vote_count,
            BOOL_OR(v.user_id = $2) as user_voted,
            0 as link_count,
            false as user_linked
          FROM edges e
          JOIN concepts c ON e.parent_id = c.id
          JOIN attributes a ON e.attribute_id = a.id
          LEFT JOIN votes v ON e.id = v.edge_id
          WHERE e.child_id = $1 AND e.is_hidden = false AND e.legal_hold = false
          GROUP BY c.id, c.name, e.id, e.graph_path, a.id, a.name
          ORDER BY vote_count DESC, c.name;
        `;
        parentsParams = [id, req.user ? req.user.userId : -1];
      }

      const parentsResult = await pool.query(parentsQuery, parentsParams);

      // Security sweep: a legally-removed question can still be the PARENT of a
      // visible child, so drop any parent whose concept name is suppressed (its
      // placements hidden by item 2 don't cover the edge where it is the parent).
      const parentConceptIds = parentsResult.rows.map((r) => r.id);
      const suppressedParents = await findLegallySuppressedConceptIds(parentConceptIds);
      parentsResult.rows = parentsResult.rows.filter((r) => !suppressedParents.has(r.id));

      let parentsWithSimilarity = parentsResult.rows;

      if (originEdgeId && originParentId && originGraphPath) {
        const originChildPath = [...originGraphPath, parseInt(id)];

        const originChildrenResult = await pool.query(
          'SELECT DISTINCT child_id FROM edges WHERE parent_id = $1 AND graph_path = $2 AND is_hidden = false',
          [id, originChildPath]
        );
        const originChildIds = new Set(originChildrenResult.rows.map(r => r.child_id));

        parentsWithSimilarity = await Promise.all(
          parentsResult.rows.map(async (parent) => {
            const altChildPath = [...parent.graph_path, parseInt(id)];

            const altChildrenResult = await pool.query(
              'SELECT DISTINCT child_id FROM edges WHERE parent_id = $1 AND graph_path = $2 AND is_hidden = false',
              [id, altChildPath]
            );
            const altChildIds = new Set(altChildrenResult.rows.map(r => r.child_id));

            let similarity = null;
            const unionSize = new Set([...originChildIds, ...altChildIds]).size;
            if (unionSize > 0) {
              let intersectionCount = 0;
              for (const childId of originChildIds) {
                if (altChildIds.has(childId)) {
                  intersectionCount++;
                }
              }
              similarity = Math.round((intersectionCount / unionSize) * 100);
            }

            return {
              ...parent,
              similarity_percentage: similarity
            };
          })
        );
      }

      res.json({
        concept,
        parents: parentsWithSimilarity,
        originPath: originPath || null,
        originEdgeId: originEdgeId
      });
    } catch (error) {
      console.error('Error fetching concept parents:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Search concepts by name (text matching + trigram similarity)
  searchConcepts: async (req, res) => {
    const { q, parentId, path, attributeId, communityId } = req.query;

    try {
      if (!q || q.trim().length === 0) {
        return res.json({ results: [] });
      }

      const searchTerm = q.trim();

      // Phase 71: search is scoped to a community.
      const cid = parseInt(communityId, 10);
      if (!cid || isNaN(cid)) {
        return res.status(400).json({ error: 'communityId is required' });
      }

      const attrFilter = attributeId
        ? `AND EXISTS (SELECT 1 FROM edges e_attr WHERE e_attr.child_id = c.id AND e_attr.attribute_id = ${parseInt(attributeId)} AND e_attr.is_hidden = false)`
        : '';

      // Phase 72c-1: a concept whose every edge is hidden (moderation or soft
      // delete — deleted edges carry is_hidden = true) has no live placement in
      // the graph, so it should not surface in search.
      const visibleFilter = `AND EXISTS (SELECT 1 FROM edges e_vis WHERE e_vis.child_id = c.id AND e_vis.is_hidden = false)`;

      // Phase 76: whole-word search. Split the query into words (whitespace; drop
      // words under 2 characters; at most 8), and match a concept when EVERY word
      // appears anywhere in its name, case-insensitive. Each word becomes an ILIKE
      // '%word%' with LIKE metacharacters (\ % _) escaped. Ranking:
      //   1. names starting with the full query,
      //   2. then all-words matches by word_similarity(q, name) DESC,
      //   3. then (only to fill up to 20) typo-tolerant word_similarity(q, name) > 0.4
      //      matches not already included.
      // Params: $1 = full query, $2 = communityId, $3.. = word ILIKE patterns.
      const rawWords = searchTerm.split(/\s+/).filter((w) => w.length >= 2).slice(0, 8);
      const escapeLike = (w) => w.replace(/([\\%_])/g, '\\$1');
      const wordPatterns = rawWords.map((w) => `%${escapeLike(w)}%`);
      const queryParams = [searchTerm, cid, ...wordPatterns];
      // The all-words membership test. With no qualifying word (query too short),
      // fall back to a prefix match so the group is still meaningful.
      const wordFilter = wordPatterns.length > 0
        ? `AND (${wordPatterns.map((_, i) => `c.name ILIKE $${i + 3}`).join(' AND ')})`
        : `AND LOWER(c.name) LIKE LOWER($1) || '%'`;

      const searchQuery = `
        WITH all_words AS (
          SELECT c.id, c.name,
                 word_similarity($1, c.name) AS relevance,
                 (LOWER(c.name) LIKE LOWER($1) || '%') AS is_prefix
          FROM concepts c
          WHERE c.community_id = $2
          ${visibleFilter}
          ${attrFilter}
          ${wordFilter}
        ),
        typo AS (
          SELECT c.id, c.name,
                 word_similarity($1, c.name) AS relevance,
                 false AS is_prefix
          FROM concepts c
          WHERE c.community_id = $2
            AND word_similarity($1, c.name) > 0.4
            AND c.id NOT IN (SELECT id FROM all_words)
          ${visibleFilter}
          ${attrFilter}
        ),
        combined AS (
          SELECT id, name, 1 AS match_type, relevance, is_prefix FROM all_words
          UNION ALL
          SELECT id, name, 2 AS match_type, relevance, is_prefix FROM typo
        )
        SELECT id, name, match_type, relevance
        FROM combined
        ORDER BY match_type ASC, is_prefix DESC, relevance DESC, name ASC
        LIMIT 20;
      `;

      const result = await pool.query(searchQuery, queryParams);

      // If we have a parentId and path, check which results are already children
      let childInfo = {};
      if (parentId && path !== undefined) {
        const graphPath = path ? path.split(',').map(Number) : [];
        graphPath.push(parseInt(parentId));

        const childCheckQuery = `
          SELECT e.child_id, a.name as attribute_name
          FROM edges e
          JOIN attributes a ON e.attribute_id = a.id
          WHERE e.parent_id = $1 AND e.graph_path = $2 AND e.is_hidden = false
        `;

        const childResult = await pool.query(childCheckQuery, [parentId, graphPath]);
        for (const row of childResult.rows) {
          if (!childInfo[row.child_id]) {
            childInfo[row.child_id] = [];
          }
          childInfo[row.child_id].push(row.attribute_name);
        }
      }

      // If user is logged in, check which results appear in their saved tabs
      let savedTabInfo = {};
      if (req.user && result.rows.length > 0) {
        const conceptIds = result.rows.map(r => r.id);
        // Check if user has voted on any edge where child_id matches
        const savedQuery = `
          SELECT DISTINCT e.child_id AS concept_id
          FROM votes v
          JOIN edges e ON v.edge_id = e.id
          WHERE v.user_id = $1 AND e.child_id = ANY($2::integer[])
        `;
        const savedResult = await pool.query(savedQuery, [req.user.userId, conceptIds]);
        for (const row of savedResult.rows) {
          savedTabInfo[row.concept_id] = [{ tabId: 0, tabName: 'Voted' }];
        }
      }

      // Phase 75a: resolve every visible placement of each result concept within
      // the active community, so search can open a question where it actually sits
      // (not as a decontextualized root with path []). A visible placement is an
      // edge that is itself visible (is_hidden = false, deleted_at IS NULL,
      // legal_hold = false) AND has no hidden, soft-deleted or legal-held edge on
      // the path above it. We walk the community's visible edge tree once with a
      // recursive CTE that descends only through visible edges (so any broken link
      // in the chain prunes the branch), then keep the edges whose child is a
      // result concept. Fixed at two extra queries regardless of result count.
      let placementsByConcept = {};
      if (result.rows.length > 0) {
        const conceptIds = result.rows.map(r => r.id);
        const placementQuery = `
          WITH RECURSIVE visible_tree AS (
            SELECT e.id AS edge_id, e.child_id, e.graph_path
            FROM edges e
            JOIN concepts c ON e.child_id = c.id
            WHERE e.parent_id IS NULL
              AND e.graph_path = '{}'
              AND c.community_id = $1
              AND e.is_hidden = false
              AND e.deleted_at IS NULL
              AND e.legal_hold = false
            UNION ALL
            SELECT e.id, e.child_id, e.graph_path
            FROM edges e
            JOIN visible_tree vt
              ON e.parent_id = vt.child_id
             AND e.graph_path = vt.graph_path || vt.child_id
            WHERE e.is_hidden = false
              AND e.deleted_at IS NULL
              AND e.legal_hold = false
          )
          SELECT p.edge_id, p.child_id, p.graph_path,
            (SELECT COUNT(*) FROM visible_tree ch
              WHERE ch.graph_path = p.graph_path || p.child_id) AS child_count
          FROM visible_tree p
          WHERE p.child_id = ANY($2::integer[])
          ORDER BY COALESCE(array_length(p.graph_path, 1), 0), p.edge_id
        `;
        const placementResult = await pool.query(placementQuery, [cid, conceptIds]);

        // Resolve every ancestor concept id named in any placement path. Security
        // sweep (item 4): a path name can be a legally-removed question, so use the
        // shared helper ("Removed question"). (Placements only descend through visible
        // edges, so this is belt-and-suspenders, but applied for one consistent rule.)
        const nameIds = new Set();
        for (const prow of placementResult.rows) {
          for (const pid of prow.graph_path) nameIds.add(pid);
        }
        const nameMapM = await namesForIds([...nameIds]);
        const nameMap = {};
        for (const [id, nm] of nameMapM) nameMap[id] = nm;

        for (const prow of placementResult.rows) {
          if (!placementsByConcept[prow.child_id]) placementsByConcept[prow.child_id] = [];
          placementsByConcept[prow.child_id].push({
            edgeId: prow.edge_id,
            graphPath: prow.graph_path,
            ancestorNames: prow.graph_path.map(pid => nameMap[pid] || ''),
            childCount: parseInt(prow.child_count, 10) || 0,
          });
        }
      }

      const results = result.rows.map(row => {
        const allPlacements = placementsByConcept[row.id] || [];
        return {
          id: row.id,
          name: row.name,
          matchType: row.match_type === 1 ? 'exact' : 'similar',
          isChild: !!childInfo[row.id],
          childAttributes: childInfo[row.id] || [],
          savedTabs: savedTabInfo[row.id] || [],
          // Phase 75a: at most 10 placements per result, plus the full count.
          placements: allPlacements.slice(0, 10),
          placementCount: allPlacements.length,
        };
      });

      // Sort: results with saved votes first
      results.sort((a, b) => {
        const aHasContext = a.savedTabs.length > 0 ? 0 : 1;
        const bHasContext = b.savedTabs.length > 0 ? 0 : 1;
        if (aHasContext !== bHasContext) return aHasContext - bHasContext;
        return 0;
      });

      const exactMatch = result.rows.some(
        r => r.name.toLowerCase() === searchTerm.toLowerCase()
      );

      let exactMatchRootAttributes = [];
      if (exactMatch) {
        const exactRow = result.rows.find(r => r.name.toLowerCase() === searchTerm.toLowerCase());
        if (exactRow) {
          const rootEdgeCheck = await pool.query(
            `SELECT a.id as attribute_id, a.name as attribute_name
             FROM edges e JOIN attributes a ON e.attribute_id = a.id
             WHERE e.child_id = $1 AND e.parent_id IS NULL AND e.graph_path = '{}'`,
            [exactRow.id]
          );
          exactMatchRootAttributes = rootEdgeCheck.rows.map(r => r.attribute_name);
        }
      }

      res.json({ results, exactMatch, exactMatchRootAttributes });
    } catch (error) {
      console.error('Error searching concepts:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Get all available attributes
  getAttributes: async (req, res) => {
    try {
      const enabled = process.env.ENABLED_ATTRIBUTES;
      let result;
      if (enabled) {
        const names = enabled.split(',').map(n => n.trim()).filter(Boolean);
        result = await pool.query(
          'SELECT id, name FROM attributes WHERE name = ANY($1) ORDER BY id',
          [names]
        );
      } else {
        result = await pool.query(
          'SELECT id, name FROM attributes ORDER BY id'
        );
      }
      res.json({ attributes: result.rows });
    } catch (error) {
      console.error('Error fetching attributes:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Create a new concept as a child of a parent in a specific context
  createChildConcept: async (req, res) => {
    const { name, parentId, path } = req.body;

    try {
      if (!name || !parentId) {
        return res.status(400).json({ error: 'Name and parentId are required' });
      }

      if (name.length > 255) {
        return res.status(400).json({ error: 'Concept name must be 255 characters or fewer' });
      }

      const graphPath = path ? path.split(',').map(Number) : [];
      graphPath.push(parseInt(parentId));

      const rootConceptId = graphPath[0];
      const rootEdgeResult = await pool.query(
        'SELECT attribute_id FROM edges WHERE parent_id IS NULL AND child_id = $1',
        [rootConceptId]
      );
      if (rootEdgeResult.rows.length === 0) {
        return res.status(400).json({ error: 'Could not find root edge to determine attribute' });
      }
      const attributeId = rootEdgeResult.rows[0].attribute_id;

      // Phase 71: a child concept belongs to the same community as its root graph.
      const rootConceptRow = await pool.query(
        'SELECT community_id FROM concepts WHERE id = $1',
        [rootConceptId]
      );
      if (rootConceptRow.rows.length === 0) {
        return res.status(400).json({ error: 'Could not determine community for this graph' });
      }
      const communityId = rootConceptRow.rows[0].community_id;

      // Phase 72a: curated communities are owner-write-only.
      const commModeRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      const writeCheck = await communityAccess.assertCanWriteStructure(commModeRow.rows[0] || null, req.user.userId);
      if (!writeCheck.ok) {
        return res.status(writeCheck.status).json({ error: writeCheck.error, code: writeCheck.code });
      }

      const attrResult = await pool.query('SELECT id FROM attributes WHERE id = $1', [attributeId]);
      if (attrResult.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid attribute on root edge' });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        let conceptResult = await client.query(
          'SELECT * FROM concepts WHERE LOWER(name) = LOWER($1) AND community_id = $2',
          [name, communityId]
        );

        let conceptId;
        if (conceptResult.rows.length > 0) {
          conceptId = conceptResult.rows[0].id;
          // Security sweep (item 6): never create a new placement of a legally-held
          // question by reusing its concept row.
          if (conceptResult.rows[0].legal_hold) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              error: 'A question with that name is held for legal reasons.', code: 'legal_hold'
            });
          }
          if (graphPath.includes(conceptId)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: 'Cannot add concept: would create a cycle in the graph'
            });
          }
        } else {
          conceptResult = await client.query(
            'INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING *',
            [name, req.user.userId, communityId]
          );
          conceptId = conceptResult.rows[0].id;
        }

        const existingEdge = await client.query(
          'SELECT * FROM edges WHERE parent_id = $1 AND child_id = $2 AND graph_path = $3 AND attribute_id = $4',
          [parentId, conceptId, graphPath, attributeId]
        );

        if (existingEdge.rows.length > 0) {
          // Phase 72c-1: re-adding a soft-deleted question under the same
          // parent+path restores just that one edge (not its former subtree),
          // rather than colliding with the unique constraint.
          if (existingEdge.rows[0].deleted_at) {
            const restored = await client.query(
              `UPDATE edges
                  SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false
                WHERE id = $1
                RETURNING *`,
              [existingEdge.rows[0].id]
            );
            // Phase 78a: record a question_restored (curated only). change_events.path
            // is root-to-this-question inclusive (graph_path || child_id).
            if (commModeRow.rows[0] && commModeRow.rows[0].mode === 'curated') {
              const qText = conceptResult.rows[0].name;
              // Rule: a restored question brings back its tags, raised-by and own
              // answers (read after the edge is un-hidden above).
              const payload = await changeHistory.restoredPayload(client, existingEdge.rows[0].id, conceptId);
              const rec = changeHistory.startBatch(client, { communityId, userId: req.user.userId, source: 'user', action: 'add_question' });
              rec.add({ kind: 'question_restored', conceptId, edgeId: existingEdge.rows[0].id, path: [...graphPath, conceptId], questionText: qText, after: payload });
              await rec.flush();
            }
            await client.query('COMMIT');
            const attrName = (await pool.query('SELECT name FROM attributes WHERE id = $1', [attributeId])).rows[0].name;
            return res.status(201).json({
              message: 'Child concept restored',
              concept: conceptResult.rows[0],
              edge: restored.rows[0],
              attribute: { id: parseInt(attributeId), name: attrName },
              restored: true,
            });
          }
          if (existingEdge.rows[0].is_hidden) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              error: 'This concept exists but has been hidden by the community'
            });
          }
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'This concept with this attribute is already a child in this context'
          });
        }

        const edgeResult = await client.query(
          'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *',
          [parentId, conceptId, graphPath, attributeId, req.user.userId]
        );

        // Phase 78a: record a question_added (curated only). Rule 7 — a new question
        // carries its (empty) tags and raised-by in the added event.
        if (commModeRow.rows[0] && commModeRow.rows[0].mode === 'curated') {
          const qText = conceptResult.rows[0].name;
          const rec = changeHistory.startBatch(client, { communityId, userId: req.user.userId, source: 'user', action: 'add_question' });
          rec.add({ kind: 'question_added', conceptId, edgeId: edgeResult.rows[0].id, path: [...graphPath, conceptId], questionText: qText, after: { text: qText, tags: [], raisedBy: [] } });
          await rec.flush();
        }

        await client.query('COMMIT');

        const attrName = (await pool.query('SELECT name FROM attributes WHERE id = $1', [attributeId])).rows[0].name;

        res.status(201).json({
          message: 'Child concept added successfully',
          concept: conceptResult.rows[0],
          edge: edgeResult.rows[0],
          attribute: { id: parseInt(attributeId), name: attrName }
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error creating child concept:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Get concept names by IDs (for breadcrumbs)
  getConceptNames: async (req, res) => {
    const { ids } = req.query;

    try {
      if (!ids) {
        return res.json({ concepts: [] });
      }

      const idArray = ids.split(',').map(Number).filter(id => !isNaN(id));

      if (idArray.length === 0) {
        return res.json({ concepts: [] });
      }

      // Security sweep: never return the real text of a legally-removed question.
      // The shared helper substitutes "Removed question" for a concept that is itself
      // held, or whose placements are all held with none left visible. Owner-soft-
      // deleted questions keep their name (breadcrumbs and restore screens need it).
      const nameMap = await namesForIds(idArray);

      const orderedConcepts = idArray.map(id => ({
        id,
        name: nameMap.has(id) ? nameMap.get(id) : `Concept ${id}`
      }));

      res.json({ concepts: orderedConcepts });
    } catch (error) {
      console.error('Error fetching concept names:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Create a root concept
  createRootConcept: async (req, res) => {
    const { name, attributeId, communityId } = req.body;

    try {
      if (!name || !attributeId) {
        return res.status(400).json({ error: 'Name and attributeId are required' });
      }

      if (name.length > 255) {
        return res.status(400).json({ error: 'Concept name must be 255 characters or fewer' });
      }

      // Phase 71: a root concept is created inside a community.
      const cid = parseInt(communityId, 10);
      if (!cid || isNaN(cid)) {
        return res.status(400).json({ error: 'communityId is required' });
      }
      const communityCheck = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [cid]);
      if (communityCheck.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid community' });
      }

      // Phase 72a: curated communities are owner-write-only.
      const writeCheck = await communityAccess.assertCanWriteStructure(communityCheck.rows[0], req.user.userId);
      if (!writeCheck.ok) {
        return res.status(writeCheck.status).json({ error: writeCheck.error, code: writeCheck.code });
      }

      const attrResult = await pool.query('SELECT id FROM attributes WHERE id = $1', [attributeId]);
      if (attrResult.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid attribute' });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const existingConcept = await client.query(
          'SELECT id, name, legal_hold FROM concepts WHERE LOWER(name) = LOWER($1) AND community_id = $2',
          [name, cid]
        );

        let conceptId;
        let conceptRow;

        if (existingConcept.rows.length > 0) {
          conceptId = existingConcept.rows[0].id;
          conceptRow = existingConcept.rows[0];

          // Security sweep (item 6): never create a new placement of a legally-held
          // question by reusing its concept row.
          if (existingConcept.rows[0].legal_hold) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              error: 'A question with that name is held for legal reasons.', code: 'legal_hold'
            });
          }

          const existingRootEdge = await client.query(
            'SELECT id, deleted_at FROM edges WHERE parent_id IS NULL AND child_id = $1 AND attribute_id = $2',
            [conceptId, attributeId]
          );
          if (existingRootEdge.rows.length > 0) {
            // Phase 72c-1: re-adding a soft-deleted root question restores that
            // single root edge instead of colliding with the unique constraint.
            if (existingRootEdge.rows[0].deleted_at) {
              await client.query(
                `UPDATE edges
                    SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false
                  WHERE id = $1`,
                [existingRootEdge.rows[0].id]
              );
              // Phase 78a: record a question_restored (curated only). path for a
              // root question is just [conceptId] (graph_path '{}' || child_id).
              if (communityCheck.rows[0] && communityCheck.rows[0].mode === 'curated') {
                const payload = await changeHistory.restoredPayload(client, existingRootEdge.rows[0].id, conceptId);
                const rec = changeHistory.startBatch(client, { communityId: cid, userId: req.user.userId, source: 'user', action: 'add_question' });
                rec.add({ kind: 'question_restored', conceptId, edgeId: existingRootEdge.rows[0].id, path: [conceptId], questionText: conceptRow.name, after: payload });
                await rec.flush();
              }
              await client.query('COMMIT');
              const attrName = (await pool.query('SELECT name FROM attributes WHERE id = $1', [attributeId])).rows[0].name;
              return res.status(201).json({
                message: 'Root concept restored',
                concept: conceptRow,
                attribute: { id: parseInt(attributeId), name: attrName },
                restored: true,
              });
            }
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: 'A root concept with this name and attribute already exists'
            });
          }
        } else {
          const result = await client.query(
            'INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING *',
            [name, req.user.userId, cid]
          );
          conceptId = result.rows[0].id;
          conceptRow = result.rows[0];
        }

        const rootEdgeInsert = await client.query(
          'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES (NULL, $1, $2, $3, $4) RETURNING id',
          [conceptId, '{}', attributeId, req.user.userId]
        );

        // Phase 78a: record a question_added (curated only). Rule 7 — a new question
        // carries its (empty) tags and raised-by in the added event.
        if (communityCheck.rows[0] && communityCheck.rows[0].mode === 'curated') {
          const rec = changeHistory.startBatch(client, { communityId: cid, userId: req.user.userId, source: 'user', action: 'add_question' });
          rec.add({ kind: 'question_added', conceptId, edgeId: rootEdgeInsert.rows[0].id, path: [conceptId], questionText: conceptRow.name, after: { text: conceptRow.name, tags: [], raisedBy: [] } });
          await rec.flush();
        }

        await client.query('COMMIT');

        const attrName = (await pool.query('SELECT name FROM attributes WHERE id = $1', [attributeId])).rows[0].name;

        res.status(201).json({
          message: 'Root concept created successfully',
          concept: conceptRow,
          attribute: { id: parseInt(attributeId), name: attrName }
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error creating root concept:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Get identical vote sets for children of a concept in a specific context
  getVoteSets: async (req, res) => {
    const { id } = req.params;
    const { path } = req.query;

    try {
      const graphPath = path ? path.split(',').map(Number) : [];
      graphPath.push(parseInt(id));

      const voteSetsQuery = `
        WITH user_saved_children AS (
          SELECT
            v.user_id,
            array_agg(e.id ORDER BY e.id) as saved_edge_ids,
            array_agg(e.child_id ORDER BY e.id) as saved_child_ids
          FROM votes v
          JOIN edges e ON v.edge_id = e.id
          WHERE e.parent_id = $1 AND e.graph_path = $2 AND e.is_hidden = false
          GROUP BY v.user_id
        ),
        vote_set_groups AS (
          SELECT
            saved_edge_ids,
            saved_child_ids,
            array_agg(user_id ORDER BY user_id) as user_ids,
            COUNT(*) as user_count
          FROM user_saved_children
          GROUP BY saved_edge_ids, saved_child_ids
        )
        SELECT
          saved_edge_ids,
          saved_child_ids,
          user_ids,
          user_count
        FROM vote_set_groups
        ORDER BY user_count DESC;
      `;

      const result = await pool.query(voteSetsQuery, [id, graphPath]);

      let parentEdgeId = null;
      if (graphPath.length >= 2) {
        const parentId = graphPath[graphPath.length - 2];
        const parentPath = graphPath.slice(0, -1);
        const peResult = await pool.query(
          'SELECT id FROM edges WHERE parent_id = $1 AND child_id = $2 AND graph_path = $3 LIMIT 1',
          [parentId, id, parentPath]
        );
        if (peResult.rows.length > 0) parentEdgeId = peResult.rows[0].id;
      } else if (graphPath.length === 1) {
        const peResult = await pool.query(
          "SELECT id FROM edges WHERE parent_id IS NULL AND child_id = $1 AND graph_path = '{}' LIMIT 1",
          [id]
        );
        if (peResult.rows.length > 0) parentEdgeId = peResult.rows[0].id;
      }

      const VOTE_SET_THRESHOLD = 2;
      const rawSets = result.rows.map((row) => ({
        edgeIds: row.saved_edge_ids,
        childIds: row.saved_child_ids,
        userCount: parseInt(row.user_count),
        userIds: row.user_ids,
        voteSetKey: [...row.saved_edge_ids].sort((a, b) => a - b).join(','),
      }));

      const voteSets = rawSets
        .filter(set => set.userCount >= VOTE_SET_THRESHOLD)
        .map((set, index) => ({ ...set, setIndex: index }));

      const edgeToSets = {};
      voteSets.forEach((set) => {
        set.edgeIds.forEach((edgeId) => {
          if (!edgeToSets[edgeId]) {
            edgeToSets[edgeId] = [];
          }
          edgeToSets[edgeId].push(set.setIndex);
        });
      });

      const currentUserId = req.user ? req.user.userId : null;
      let userSetIndex = null;
      if (currentUserId !== null) {
        for (const set of voteSets) {
          if (set.userIds.some(uid => uid == currentUserId)) {
            userSetIndex = set.setIndex;
            break;
          }
        }
      }

      res.json({ voteSets, edgeToSets, userSetIndex, parentEdgeId });
    } catch (error) {
      console.error('Error fetching vote sets:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 14a: Get children (with grandchildren names) for multiple concepts in batch
  getBatchChildrenForDiff: async (req, res) => {
    try {
      const { panes } = req.body;

      if (!panes || !Array.isArray(panes) || panes.length === 0) {
        return res.status(400).json({ error: 'panes array is required' });
      }

      if (panes.length > 10) {
        return res.status(400).json({ error: 'Maximum 10 panes allowed' });
      }

      const results = [];

      for (const pane of panes) {
        const { conceptId, path } = pane;

        if (!conceptId || path === undefined || path === null) {
          results.push({ conceptId, path, children: [], error: 'Missing conceptId or path' });
          continue;
        }

        const pathArray = typeof path === 'string' ? path.split(',').filter(Boolean).map(Number) : path;
        const graphPath = [...pathArray, parseInt(conceptId)];

        const childrenResult = await pool.query(
          `SELECT e.id as edge_id, e.child_id, c.name as child_name,
                  a.name as child_attribute,
                  COUNT(DISTINCT v.user_id) as save_count
           FROM edges e
           JOIN concepts c ON e.child_id = c.id
           JOIN attributes a ON e.attribute_id = a.id
           LEFT JOIN votes v ON v.edge_id = e.id
           WHERE e.parent_id = $1
             AND e.graph_path = $2
             AND e.is_hidden = false
             AND e.legal_hold = false
           GROUP BY e.id, e.child_id, c.name, a.name
           ORDER BY save_count DESC, c.name`,
          [conceptId, `{${graphPath.join(',')}}`]
        );

        const children = [];
        for (const child of childrenResult.rows) {
          const grandchildPath = [...graphPath, child.child_id];
          const grandchildrenResult = await pool.query(
            `SELECT c.name, a.name as attribute_name
             FROM edges e
             JOIN concepts c ON e.child_id = c.id
             JOIN attributes a ON e.attribute_id = a.id
             WHERE e.parent_id = $1
               AND e.graph_path = $2
               AND e.is_hidden = false
               AND e.legal_hold = false`,
            [child.child_id, `{${grandchildPath.join(',')}}`]
          );

          children.push({
            edgeId: child.edge_id,
            childId: child.child_id,
            name: child.child_name,
            attribute: child.child_attribute,
            saveCount: parseInt(child.save_count),
            grandchildren: grandchildrenResult.rows.map(gc => `${gc.name} [${gc.attribute_name}]`)
          });
        }

        results.push({
          conceptId: parseInt(conceptId),
          path: pathArray,
          children
        });
      }

      res.json({ results });
    } catch (error) {
      console.error('Error in getBatchChildrenForDiff:', error);
      res.status(500).json({ error: 'Failed to get batch children for diff' });
    }
  },

  // Phase 85b: the source questions an AI-written question was "Drawn from". Opened
  // on demand (optionalAuth). Same opaque-404 and open-community rules as same-paper:
  // an unknown/hidden/deleted/held edge → 404; an open community → empty.
  getDrawnFrom: async (req, res) => {
    const edgeId = parseInt(req.params.edgeId, 10);
    if (!Number.isFinite(edgeId)) return res.status(404).json({ error: 'Not found' });
    try {
      const t = await pool.query(
        `SELECT e.graph_path, comm.id AS community_id, comm.mode
           FROM edges e
           JOIN concepts c ON c.id = e.child_id
           JOIN communities comm ON comm.id = c.community_id
          WHERE e.id = $1
            AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
            AND c.legal_hold = false`,
        [edgeId]
      );
      if (t.rowCount === 0) return res.status(404).json({ error: 'Not found' });
      const row = t.rows[0];
      if (row.mode !== 'curated') return res.json({ count: 0, questions: [] });
      const targetParent = (row.graph_path && row.graph_path.length)
        ? row.graph_path[row.graph_path.length - 1] : null;
      const questions = await graphLinkReads.loadDrawnFromQuestions(edgeId, row.community_id, targetParent);
      return res.json({ count: questions.length, questions: questions.slice(0, 50) });
    } catch (err) {
      console.error('getDrawnFrom error:', err);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },

  getSubtree: async (req, res) => {
    const { id } = req.params;
    const { path } = req.query;
    const SUBTREE_LIMIT = 500;

    try {
      if (!id) return res.status(400).json({ error: 'Concept ID is required' });

      // Build the graph_path context for direct children of this concept.
      // Children's edges have graph_path = [...parentPath, conceptId].
      const pathIds = path ? path.split(',').filter(Boolean).map(Number) : [];
      const childGraphPath = [...pathIds, parseInt(id)];
      const childGraphPathLiteral = '{' + childGraphPath.join(',') + '}';

      const result = await pool.query(
        `WITH RECURSIVE subtree AS (
          SELECT e.id AS edge_id, e.child_id, e.parent_id, e.graph_path, e.attribute_id,
                 c.name AS concept_name, a.name AS attribute_name, 1 AS depth
          FROM edges e
          JOIN concepts c ON c.id = e.child_id
          LEFT JOIN attributes a ON a.id = e.attribute_id
          WHERE e.parent_id = $1
            AND e.graph_path = $3::integer[]
            AND e.is_hidden = false
            AND e.legal_hold = false
          UNION ALL
          SELECT e.id, e.child_id, e.parent_id, e.graph_path, e.attribute_id,
                 c.name, a.name, st.depth + 1
          FROM edges e
          JOIN concepts c ON c.id = e.child_id
          LEFT JOIN attributes a ON a.id = e.attribute_id
          JOIN subtree st ON e.parent_id = st.child_id
            AND e.graph_path = st.graph_path || st.child_id
          WHERE e.is_hidden = false
            AND e.legal_hold = false
            AND st.depth < 50
        )
        SELECT edge_id, child_id, parent_id, concept_name, graph_path, attribute_name, depth
        FROM subtree
        ORDER BY depth, concept_name
        LIMIT $2`,
        [id, SUBTREE_LIMIT + 1, childGraphPathLiteral]
      );

      const truncated = result.rows.length > SUBTREE_LIMIT;
      const edges = (truncated ? result.rows.slice(0, SUBTREE_LIMIT) : result.rows).map(row => ({
        edge_id: row.edge_id,
        child_id: row.child_id,
        parent_id: row.parent_id,
        concept_name: row.concept_name,
        graph_path: row.graph_path,
        attribute_name: row.attribute_name,
        depth: row.depth,
      }));

      res.json({ edges, truncated });
    } catch (error) {
      console.error('Error fetching subtree:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Copy one or more sibling questions' full subtrees (descendant edges + links)
  // under another sibling question ("nest under sibling"). Additive copy — originals
  // are untouched. Copied edges/links preserve their original author.
  nestUnderSibling: async (req, res) => {
    const NEST_EDGE_CAP = 1000;
    let { parentConceptId, path, selectedEdgeIds, targetEdgeId } = req.body;

    try {
      parentConceptId = parseInt(parentConceptId);
      targetEdgeId = parseInt(targetEdgeId);
      // P = graph_path of the sibling edges on the page (root-to-parent inclusive).
      // Empty P => the root-list page: siblings are root edges (parent_id NULL, graph_path '{}').
      const P = Array.isArray(path)
        ? path.map(Number)
        : (path ? String(path).split(',').filter(Boolean).map(Number) : []);
      const rootMode = P.length === 0;
      const selectedIds = Array.isArray(selectedEdgeIds)
        ? [...new Set(selectedEdgeIds.map(Number).filter((n) => !isNaN(n)))]
        : [];

      if (!rootMode && (!parentConceptId || isNaN(parentConceptId))) {
        return res.status(400).json({ error: 'parentConceptId is required' });
      }
      if (!targetEdgeId || isNaN(targetEdgeId)) {
        return res.status(400).json({ error: 'targetEdgeId is required' });
      }
      if (selectedIds.length === 0) {
        return res.status(400).json({ error: 'Select at least one question to nest' });
      }
      if (selectedIds.includes(targetEdgeId)) {
        return res.status(400).json({ error: 'The target cannot be one of the selected questions' });
      }
      if (P.some((n) => isNaN(n))) {
        return res.status(400).json({ error: 'Invalid path' });
      }

      const pLiteral = '{' + P.join(',') + '}';

      // All selected edges + the target edge must be real siblings on this page.
      // Root-list page: parent_id IS NULL, graph_path '{}'. Concept page: parent_id = C,
      // graph_path = P. (not hidden either way)
      const allEdgeIds = [...selectedIds, targetEdgeId];
      const siblingResult = rootMode
        ? await pool.query(
            `SELECT id, child_id, attribute_id
               FROM edges
              WHERE id = ANY($1::int[])
                AND parent_id IS NULL
                AND graph_path = '{}'::integer[]
                AND is_hidden = false`,
            [allEdgeIds]
          )
        : await pool.query(
            `SELECT id, child_id, attribute_id
               FROM edges
              WHERE id = ANY($1::int[])
                AND parent_id = $2
                AND graph_path = $3::integer[]
                AND is_hidden = false`,
            [allEdgeIds, parentConceptId, pLiteral]
          );
      if (siblingResult.rows.length !== allEdgeIds.length) {
        return res.status(400).json({ error: 'Selected questions and target must all be siblings on this page' });
      }

      // Preserve the single-attribute-graph invariant: everything must share one attribute.
      // (Always true within one concept graph; the real guard is on the root-list page,
      // where different roots could belong to different attributes.)
      const attributeIds = new Set(siblingResult.rows.map((r) => r.attribute_id));
      if (attributeIds.size > 1) {
        return res.status(400).json({ error: 'Selected questions and target must share the same attribute' });
      }

      // Phase 72a: everything must be in the same community. Matters on the
      // root-list page (rootMode), where root edges from different communities
      // pass the sibling check (both parent_id NULL, graph_path '{}') but a
      // graph_path must never cross communities.
      const childConceptIds = siblingResult.rows.map((r) => r.child_id);
      const communityRows = await pool.query(
        'SELECT DISTINCT community_id FROM concepts WHERE id = ANY($1::int[])',
        [childConceptIds]
      );
      if (communityRows.rows.length > 1) {
        return res.status(400).json({ error: 'Selected questions and target must be in the same community' });
      }

      const targetRow = siblingResult.rows.find((r) => r.id === targetEdgeId);
      const T = targetRow.child_id;
      const targetName = (await pool.query('SELECT name FROM concepts WHERE id = $1', [T])).rows[0]?.name || null;

      // Phase 73: nest-under-sibling (a copy) is open-communities only. In curated
      // communities "Move into…" (a true move) replaces it, so refuse here for
      // everyone, owners included.
      const nestCommunity = await communityAccess.getCommunityForEdge(targetEdgeId);
      if (nestCommunity && nestCommunity.mode === 'curated') {
        return res.status(403).json({
          error: 'Nest under sibling is only available in open communities. Use “Move into…” to restructure a curated graph.',
          code: 'open_only',
        });
      }
      // Phase 72a: open communities still require a logged-in writer.
      const nestWriteCheck = await communityAccess.assertCanWriteStructure(nestCommunity, req.user.userId);
      if (!nestWriteCheck.ok) {
        return res.status(nestWriteCheck.status).json({ error: nestWriteCheck.error, code: nestWriteCheck.code });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        let copiedEdges = 0;
        let copiedLinks = 0;
        let totalSourceEdges = 0;

        for (const sel of siblingResult.rows) {
          if (sel.id === targetEdgeId) continue;
          const X = sel.child_id;
          const N = P.length + 1;
          const prefixWithX = '{' + [...P, X].join(',') + '}';

          // Source edges = the selected (X) edge itself + all its descendants in this context.
          const srcResult = await client.query(
            `SELECT id AS edge_id, parent_id, child_id, graph_path, attribute_id, created_by
               FROM edges
              WHERE is_hidden = false
                AND (id = $1 OR graph_path[1:$2] = $3::integer[])
              ORDER BY array_length(graph_path, 1) NULLS FIRST`,
            [sel.id, N, prefixWithX]
          );

          totalSourceEdges += srcResult.rows.length;
          if (totalSourceEdges > NEST_EDGE_CAP) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: `Too many questions to copy (limit ${NEST_EDGE_CAP})` });
          }

          // oldEdgeId -> { newEdgeId, isNew }. Links are copied only for newly-created
          // edges so a repeated nest is fully idempotent (no duplicate links).
          const edgeIdMap = new Map();

          for (const src of srcResult.rows) {
            const gp = src.graph_path || [];
            // Splice T in at position P.length: newPath = P + [T] + gp.slice(P.length)
            const newPath = [...P, T, ...gp.slice(P.length)];
            const newParent = newPath[newPath.length - 1];

            // Cycle guard: a concept cannot appear in its own ancestor path.
            if (newPath.includes(src.child_id)) {
              await client.query('ROLLBACK');
              return res.status(400).json({ error: 'Cannot nest: would create a cycle in the graph' });
            }

            const newPathLiteral = '{' + newPath.join(',') + '}';
            const insertResult = await client.query(
              `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by)
               VALUES ($1, $2, $3::integer[], $4, $5)
               ON CONFLICT (parent_id, child_id, graph_path, attribute_id) DO NOTHING
               RETURNING id`,
              [newParent, src.child_id, newPathLiteral, src.attribute_id, src.created_by]
            );

            let newEdgeId;
            let isNew;
            if (insertResult.rows.length > 0) {
              newEdgeId = insertResult.rows[0].id;
              isNew = true;
              copiedEdges += 1;
            } else {
              const existing = await client.query(
                `SELECT id FROM edges
                  WHERE parent_id = $1 AND child_id = $2 AND graph_path = $3::integer[] AND attribute_id = $4`,
                [newParent, src.child_id, newPathLiteral, src.attribute_id]
              );
              newEdgeId = existing.rows[0].id;
              isNew = false;
            }
            edgeIdMap.set(src.edge_id, { newEdgeId, isNew });
          }

          // Copy links from each source edge to its mapped new edge (preserve original
          // author), but only for edges we just created — keeps re-nesting idempotent.
          for (const [oldEdgeId, { newEdgeId, isNew }] of edgeIdMap.entries()) {
            if (!isNew) continue;
            const linkResult = await client.query(
              `INSERT INTO concept_links (edge_id, url, title, comment, added_by)
               SELECT $1, url, title, comment, added_by
                 FROM concept_links
                WHERE edge_id = $2 AND legal_hold = false
               RETURNING id`,
              [newEdgeId, oldEdgeId]
            );
            copiedLinks += linkResult.rows.length;
          }
        }

        await client.query('COMMIT');

        res.status(201).json({
          message: 'Nested under sibling',
          copiedEdges,
          copiedLinks,
          target: { edgeId: targetEdgeId, name: targetName },
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error nesting under sibling:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 73: group selected sibling questions under a NEW parent question.
  // Curated-owner-only. Inserts a goal question at this level and moves the
  // selection (with their subtrees) under it. Supports dryRun (every check, no
  // writes). Body: { selectedEdgeIds, name, dryRun? }.
  groupUnderNewParent: async (req, res) => {
    const selectedEdgeIds = Array.isArray(req.body.selectedEdgeIds)
      ? [...new Set(req.body.selectedEdgeIds.map(Number).filter((n) => !isNaN(n)))]
      : [];
    const dryRun = !!req.body.dryRun;
    const rawName = typeof req.body.name === 'string' ? req.body.name : '';
    const trimmed = rawName.trim();
    // Phase 82a: an optional reason (why the goal was added), shown on the What changed
    // page. Trimmed, at most 300 characters. Stored on the new goal's event.
    const reasonText = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const v = await validateSelectedSiblings(client, selectedEdgeIds);
      if (!v.ok) { await client.query('ROLLBACK'); return res.status(v.status).json({ error: v.error, code: v.code }); }

      // Curated-owner gating (open → curated_only, non-owner → curated_owner_only).
      const community = await communityAccess.getCommunityForConcept(v.selectedChildIds[0]);
      const gate = await communityAccess.assertCuratedOwner(community, req.user.userId);
      if (!gate.ok) { await client.query('ROLLBACK'); return res.status(gate.status).json({ error: gate.error, code: gate.code }); }

      if (!trimmed) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'A name is required.', code: 'empty_name' }); }
      if (trimmed.length > 255) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The name must be 255 characters or fewer.', code: 'name_too_long' }); }
      if (reasonText.length > 300) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The reason must be 300 characters or fewer.', code: 'reason_too_long' }); }

      const movedRows = await lockMovedSet(client, selectedEdgeIds, v.G, v.selectedChildIds);
      if (movedRows.length > RESTRUCTURE_EDGE_CAP) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Too many questions to move (limit ${RESTRUCTURE_EDGE_CAP}).`, code: 'too_large' });
      }
      if (await anyLegalHoldInSet(client, movedRows.map((r) => r.id))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'One of these questions (or its links) is held for legal reasons.', code: 'legal_hold' });
      }

      const gLiteral = '{' + v.G.join(',') + '}';
      const parentForLevel = v.parentForLevel;

      // Resolve the new parent concept N (reuse an existing same-name concept, as
      // /child does; otherwise create it).
      let N = null;
      let newEdgeId = null;
      const existingConcept = await client.query(
        'SELECT id, legal_hold FROM concepts WHERE community_id = $1 AND LOWER(name) = LOWER($2)',
        [v.communityId, trimmed]
      );
      if (existingConcept.rows.length) {
        N = existingConcept.rows[0].id;
        if (existingConcept.rows[0].legal_hold) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'A question with that name is held for legal reasons.', code: 'legal_hold' });
        }
        const existingEdge = await client.query(
          'SELECT id, deleted_at FROM edges WHERE child_id = $1 AND graph_path = $2::integer[] AND (parent_id IS NOT DISTINCT FROM $3)',
          [N, gLiteral, parentForLevel]
        );
        if (existingEdge.rows.length) {
          if (!existingEdge.rows[0].deleted_at) {
            await client.query('ROLLBACK');
            return res.status(409).json({
              error: 'A question with that name is already here. Use “Move into…” to group the selection under it.',
              code: 'sibling_exists',
              edgeId: existingEdge.rows[0].id,
            });
          }
          // Restore the soft-deleted edge as the new parent edge.
          newEdgeId = existingEdge.rows[0].id;
        }
      }

      // Cycle: N must not be an ancestor (in G) nor appear inside any moved subtree.
      const forbidden = new Set(v.G);
      for (const r of movedRows) { forbidden.add(r.child_id); for (const g of (r.graph_path || [])) forbidden.add(g); }
      if (N !== null && forbidden.has(N)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'That would place a question inside itself.', code: 'cycle' });
      }

      // Create or restore N's edge at this level.
      if (N === null) {
        const created = await client.query(
          'INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING id',
          [trimmed, req.user.userId, v.communityId]
        );
        N = created.rows[0].id;
      }
      const parentWasRestored = newEdgeId !== null;
      if (newEdgeId === null) {
        const ce = await client.query(
          'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1, $2, $3::integer[], $4, $5) RETURNING id',
          [parentForLevel, N, gLiteral, v.attributeId, req.user.userId]
        );
        newEdgeId = ce.rows[0].id;
      } else {
        await client.query(
          'UPDATE edges SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false WHERE id = $1',
          [newEdgeId]
        );
      }

      // Rewrite: insert N right after the shared prefix G for every moved edge.
      const L = v.G.length;
      const insertN = (oldPath) => [...oldPath.slice(0, L), N, ...oldPath.slice(L)];
      try {
        await applyPathRewrite(client, movedRows, insertN);
      } catch (e) {
        if (e.restructureCode === 'conflict') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'A question with the same name already exists at the destination.', code: 'conflict', names: e.conflictNames });
        }
        throw e;
      }

      const movedCount = selectedEdgeIds.length;
      const descendantCount = movedRows.length - movedCount;

      if (dryRun) {
        await client.query('ROLLBACK');
        return res.json({ dryRun: true, movedCount, descendantCount, answersRemoved: 0 });
      }

      // Phase 78a: one batch — added (or restored) for the new goal question, then a
      // moved event per selected question (Rule 5: one event each, with its subtree's
      // edge ids as affectedEdgeIds). change_events.path is root-to-this inclusive,
      // after the change. (Curated only — reached only through assertCuratedOwner.)
      {
        const rec = changeHistory.startBatch(client, { communityId: v.communityId, userId: req.user.userId, source: 'user', action: 'group' });
        const Lg = v.G.length;
        const goalName = (await client.query('SELECT name FROM concepts WHERE id = $1', [N])).rows[0].name;
        const goalPath = [...v.G, N];
        rec.add(parentWasRestored
          ? { kind: 'question_restored', conceptId: N, edgeId: newEdgeId, path: goalPath, questionText: goalName, reason: reasonText || null, after: await changeHistory.restoredPayload(client, newEdgeId, N) }
          : { kind: 'question_added', conceptId: N, edgeId: newEdgeId, path: goalPath, questionText: goalName, reason: reasonText || null, after: { text: goalName, tags: [], raisedBy: [] } });
        // Names for the selected top questions.
        const nameRows = await client.query('SELECT id, name FROM concepts WHERE id = ANY($1::int[])', [v.selectedChildIds]);
        const nameById = new Map(nameRows.rows.map((r) => [r.id, r.name]));
        const selSet = new Set(selectedEdgeIds);
        // Partition descendants (pre-rewrite paths) by their top selected concept,
        // which sits at 0-indexed position Lg of the descendant's graph_path.
        // Fix #7: affectedEdgeIds leaves out descendants that were already soft-deleted
        // before the move (the path rewrite still moved them, via movedRows).
        const descByTop = new Map();
        for (const r of movedRows) {
          const gp = r.graph_path || [];
          if (gp.length > Lg && !r.deleted_at) {
            const topChild = gp[Lg];
            if (!descByTop.has(topChild)) descByTop.set(topChild, []);
            descByTop.get(topChild).push(r.id);
          }
        }
        for (const r of movedRows) {
          if (!selSet.has(r.id)) continue; // tops only
          const childId = r.child_id;
          const oldFull = [...v.G, childId];
          const newFull = [...v.G, N, childId];
          rec.add({
            kind: 'question_moved', conceptId: childId, edgeId: r.id, path: newFull,
            questionText: nameById.get(childId) || null,
            before: { path: oldFull, affectedEdgeIds: descByTop.get(childId) || [] },
            after: { path: newFull },
          });
        }
        await rec.flush();
      }

      await client.query('COMMIT');
      return res.status(201).json({
        message: 'Grouped under a new question',
        newEdgeId, newConceptId: N, movedCount, descendantCount,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error in groupUnderNewParent:', error);
      return res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // Phase 73: move selected sibling questions INTO an existing sibling (the
  // target becomes their new parent). Curated-owner-only. Supports dryRun.
  // Body: { selectedEdgeIds, targetEdgeId, dryRun? }.
  moveIntoSibling: async (req, res) => {
    const selectedEdgeIds = Array.isArray(req.body.selectedEdgeIds)
      ? [...new Set(req.body.selectedEdgeIds.map(Number).filter((n) => !isNaN(n)))]
      : [];
    const targetEdgeId = parseInt(req.body.targetEdgeId, 10);
    const dryRun = !!req.body.dryRun;
    // Phase 82a: an optional reason (why the questions were moved here), stored on each
    // moved question's event. Trimmed, at most 300 characters.
    const reasonText = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';

    if (!targetEdgeId || isNaN(targetEdgeId)) {
      return res.status(400).json({ error: 'A target question is required.', code: 'not_siblings' });
    }
    if (selectedEdgeIds.includes(targetEdgeId)) {
      return res.status(400).json({ error: 'The target cannot be one of the selected questions.', code: 'target_selected' });
    }
    if (reasonText.length > 300) {
      return res.status(400).json({ error: 'The reason must be 300 characters or fewer.', code: 'reason_too_long' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const v = await validateSelectedSiblings(client, selectedEdgeIds);
      if (!v.ok) { await client.query('ROLLBACK'); return res.status(v.status).json({ error: v.error, code: v.code }); }

      const community = await communityAccess.getCommunityForConcept(v.selectedChildIds[0]);
      const gate = await communityAccess.assertCuratedOwner(community, req.user.userId);
      if (!gate.ok) { await client.query('ROLLBACK'); return res.status(gate.status).json({ error: gate.error, code: gate.code }); }

      // The target must be a visible, non-deleted sibling on the same level.
      const tRes = await client.query(
        `SELECT id, parent_id, graph_path, child_id, is_hidden, deleted_at
           FROM edges WHERE id = $1 FOR UPDATE`,
        [targetEdgeId]
      );
      if (tRes.rows.length === 0) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The target question no longer exists.', code: 'not_siblings' }); }
      const target = tRes.rows[0];
      const targetSamePath = (target.graph_path || []).join(',') === v.G.join(',');
      const targetSameParent = (target.parent_id === null ? v.parentForLevel === null : target.parent_id === v.parentForLevel);
      if (target.deleted_at || target.is_hidden || !targetSamePath || !targetSameParent) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'The target must be a sibling of the selected questions.', code: 'not_siblings' });
      }
      const N = target.child_id;

      const movedRows = await lockMovedSet(client, selectedEdgeIds, v.G, v.selectedChildIds);
      if (movedRows.length > RESTRUCTURE_EDGE_CAP) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Too many questions to move (limit ${RESTRUCTURE_EDGE_CAP}).`, code: 'too_large' });
      }
      if (await anyLegalHoldInSet(client, movedRows.map((r) => r.id))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'One of these questions (or its links) is held for legal reasons.', code: 'legal_hold' });
      }

      // Cycle: the target concept must not appear inside any moved subtree.
      const forbidden = new Set(v.G);
      for (const r of movedRows) { forbidden.add(r.child_id); for (const g of (r.graph_path || [])) forbidden.add(g); }
      if (forbidden.has(N)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'That would place a question inside itself.', code: 'cycle' });
      }

      const L = v.G.length;
      const insertN = (oldPath) => [...oldPath.slice(0, L), N, ...oldPath.slice(L)];
      try {
        await applyPathRewrite(client, movedRows, insertN);
      } catch (e) {
        if (e.restructureCode === 'conflict') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'A question with the same name already exists under the target.', code: 'conflict', names: e.conflictNames });
        }
        throw e;
      }

      const movedCount = selectedEdgeIds.length;
      const descendantCount = movedRows.length - movedCount;

      if (dryRun) {
        await client.query('ROLLBACK');
        return res.json({ dryRun: true, movedCount, descendantCount, answersRemoved: 0 });
      }

      // Phase 78a: a moved event per selected question (Rule 5). N = the target's
      // concept, inserted after the shared prefix G. (Curated only.)
      {
        const rec = changeHistory.startBatch(client, { communityId: v.communityId, userId: req.user.userId, source: 'user', action: 'move' });
        const Lg = v.G.length;
        const nameRows = await client.query('SELECT id, name FROM concepts WHERE id = ANY($1::int[])', [v.selectedChildIds]);
        const nameById = new Map(nameRows.rows.map((r) => [r.id, r.name]));
        const selSet = new Set(selectedEdgeIds);
        // Fix #7: exclude already-soft-deleted descendants from affectedEdgeIds.
        const descByTop = new Map();
        for (const r of movedRows) {
          const gp = r.graph_path || [];
          if (gp.length > Lg && !r.deleted_at) {
            const topChild = gp[Lg];
            if (!descByTop.has(topChild)) descByTop.set(topChild, []);
            descByTop.get(topChild).push(r.id);
          }
        }
        for (const r of movedRows) {
          if (!selSet.has(r.id)) continue;
          const childId = r.child_id;
          const oldFull = [...v.G, childId];
          const newFull = [...v.G, N, childId];
          rec.add({
            kind: 'question_moved', conceptId: childId, edgeId: r.id, path: newFull,
            questionText: nameById.get(childId) || null,
            reason: reasonText || null,
            before: { path: oldFull, affectedEdgeIds: descByTop.get(childId) || [] },
            after: { path: newFull },
          });
        }
        await rec.flush();
      }

      await client.query('COMMIT');
      return res.status(200).json({
        message: 'Moved into the target question',
        targetEdgeId, movedCount, descendantCount,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error in moveIntoSibling:', error);
      return res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // Phase 73: ungroup a question — move its children up one level and soft-delete
  // it. Curated-owner-only. Supports dryRun. Body: { dryRun? }.
  ungroupEdge: async (req, res) => {
    const edgeId = parseInt(req.params.edgeId, 10);
    const dryRun = !!req.body.dryRun;
    if (!edgeId || isNaN(edgeId)) {
      return res.status(400).json({ error: 'Invalid edge id' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const qRes = await client.query(
        'SELECT id, parent_id, graph_path, child_id, deleted_at FROM edges WHERE id = $1 FOR UPDATE',
        [edgeId]
      );
      if (qRes.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Question not found' }); }
      const Qe = qRes.rows[0];
      if (Qe.deleted_at) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'This question has been deleted.', code: 'edge_deleted' }); }

      const community = await communityAccess.getCommunityForEdge(edgeId);
      const gate = await communityAccess.assertCuratedOwner(community, req.user.userId);
      if (!gate.ok) { await client.query('ROLLBACK'); return res.status(gate.status).json({ error: gate.error, code: gate.code }); }

      const G = Qe.graph_path || [];           // root-to-parent of Q
      const Q = Qe.child_id;
      const fullQ = [...G, Q];                   // children live at graph_path = fullQ
      const LQ = fullQ.length;                   // = G.length + 1
      const fullQLiteral = '{' + fullQ.join(',') + '}';

      // Lock the whole subtree under Q (children + deeper, including soft-deleted).
      const movedRows = (await client.query(
        `SELECT id, child_id, graph_path, legal_hold, deleted_at
           FROM edges e
          WHERE e.graph_path[1:$1] = $2::integer[]
          ORDER BY COALESCE(array_length(e.graph_path, 1), 0)
          FOR UPDATE`,
        [LQ, fullQLiteral]
      )).rows;

      // At least one VISIBLE direct child is required.
      const directChildren = movedRows.filter((r) => (r.graph_path || []).length === LQ && !r.deleted_at);
      const visibleDirect = (await client.query(
        `SELECT 1 FROM edges WHERE graph_path = $1::integer[] AND is_hidden = false AND deleted_at IS NULL LIMIT 1`,
        [fullQLiteral]
      )).rows;
      if (visibleDirect.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'This question has no children to ungroup.', code: 'no_children' });
      }

      if (movedRows.length + 1 > RESTRUCTURE_EDGE_CAP) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Too many questions to move (limit ${RESTRUCTURE_EDGE_CAP}).`, code: 'too_large' });
      }
      if (await anyLegalHoldInSet(client, [Qe.id, ...movedRows.map((r) => r.id)])) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This question (or part of its subtree, or a link) is held for legal reasons.', code: 'legal_hold' });
      }

      // Rewrite: drop the Q element at position LQ (0-indexed = G.length) for every
      // edge under Q, so children move up to level G.
      const Lg = G.length;
      const removeQ = (oldPath) => [...oldPath.slice(0, Lg), ...oldPath.slice(Lg + 1)];
      try {
        await applyPathRewrite(client, movedRows, removeQ);
      } catch (e) {
        if (e.restructureCode === 'conflict') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'A question with the same name already exists at the upper level.', code: 'conflict', names: e.conflictNames });
        }
        throw e;
      }

      // Soft-delete Q's edge (its answers hide with it).
      await client.query(
        `WITH b AS (SELECT gen_random_uuid() AS batch_id)
         UPDATE edges SET deleted_at = CURRENT_TIMESTAMP, deleted_by = $2,
                          delete_batch_id = (SELECT batch_id FROM b), is_hidden = true
          WHERE id = $1`,
        [Qe.id, req.user.userId]
      );

      const answersRemoved = parseInt((await client.query(
        'SELECT COUNT(*)::int AS c FROM concept_links WHERE edge_id = $1', [Qe.id]
      )).rows[0].c, 10);
      // Q's feedback becomes archived (computed from its deleted_at) when Q is
      // soft-deleted. Count the non-hidden items on Q's edge (any status, any kind).
      const feedbackArchived = parseInt((await client.query(
        'SELECT COUNT(*)::int AS c FROM feedback_items WHERE edge_id = $1 AND is_hidden = false', [Qe.id]
      )).rows[0].c, 10);

      const movedCount = directChildren.length;
      const descendantCount = movedRows.length - directChildren.length;

      if (dryRun) {
        await client.query('ROLLBACK');
        return res.json({ dryRun: true, movedCount, descendantCount, answersRemoved, feedbackArchived });
      }

      // Phase 78a: one batch — removed (ungrouped) for Q, then a moved event for each
      // former direct child (Rule 5: its subtree edge ids are affectedEdgeIds). Q is
      // removed but its children moved out first, so Q's own affectedEdgeIds is []
      // and affectedLinkCount is its own answers. (Curated only.)
      {
        const rec = changeHistory.startBatch(client, { communityId: community.id, userId: req.user.userId, source: 'user', action: 'ungroup' });
        const qName = (await client.query('SELECT name FROM concepts WHERE id = $1', [Q])).rows[0]?.name || null;
        rec.add({
          kind: 'question_removed', conceptId: Q, edgeId: Qe.id, path: fullQ, questionText: qName,
          before: { text: qName, path: fullQ, reason: 'ungrouped', affectedEdgeIds: [], affectedLinkCount: answersRemoved },
          after: null,
        });
        const dcChildIds = directChildren.map((r) => r.child_id);
        const dcNameRows = dcChildIds.length ? (await client.query('SELECT id, name FROM concepts WHERE id = ANY($1::int[])', [dcChildIds])).rows : [];
        const dcNameById = new Map(dcNameRows.map((r) => [r.id, r.name]));
        // Descendants (pre-rewrite) grouped by their direct-child concept, which sits
        // at 0-indexed position LQ of the descendant's graph_path. Fix #7: leave out
        // descendants already soft-deleted before the ungroup (still path-rewritten).
        const descByDC = new Map();
        for (const r of movedRows) {
          const gp = r.graph_path || [];
          if (gp.length > LQ && !r.deleted_at) {
            const dc = gp[LQ];
            if (!descByDC.has(dc)) descByDC.set(dc, []);
            descByDC.get(dc).push(r.id);
          }
        }
        for (const dc of directChildren) {
          const childId = dc.child_id;
          const oldFull = [...fullQ, childId];   // [...G, Q, childId]
          const newFull = [...G, childId];       // Q dropped — moved up one level
          rec.add({
            kind: 'question_moved', conceptId: childId, edgeId: dc.id, path: newFull,
            questionText: dcNameById.get(childId) || null,
            before: { path: oldFull, affectedEdgeIds: descByDC.get(childId) || [] },
            after: { path: newFull },
          });
        }
        await rec.flush();
      }

      await client.query('COMMIT');
      return res.status(200).json({
        message: 'Ungrouped',
        movedCount, descendantCount, deletedEdgeId: Qe.id,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error in ungroupEdge:', error);
      return res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // Phase 72c-1: rename a question. Concept identity is community-scoped, so a
  // rename changes the name everywhere the concept appears in that community.
  // Curated-owner-only. A collision with another name in the community is 409
  // name_taken (with the clashing concept id); a legal-held concept is refused.
  renameConcept: async (req, res) => {
    const { id } = req.params;
    const { name } = req.body;

    try {
      const conceptId = parseInt(id, 10);
      if (!conceptId || isNaN(conceptId)) {
        return res.status(400).json({ error: 'Invalid concept id' });
      }
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (!trimmed) {
        return res.status(400).json({ error: 'A name is required' });
      }
      if (trimmed.length > 255) {
        return res.status(400).json({ error: 'Concept name must be 255 characters or fewer' });
      }

      const conceptRow = await pool.query(
        'SELECT id, name, community_id, legal_hold FROM concepts WHERE id = $1',
        [conceptId]
      );
      if (conceptRow.rows.length === 0) {
        return res.status(404).json({ error: 'Concept not found' });
      }
      const concept = conceptRow.rows[0];

      // Curated editor gating (open → curated_only, reader → curated_owner_only).
      // Phase 77: a contributor may rename only a concept whose every visible edge
      // in this community is theirs (otherwise 403 not_own).
      const community = await communityAccess.getCommunityForConcept(conceptId);
      const gate = await communityAccess.assertCuratedEditor(community, req.user.userId);
      if (!gate.ok) {
        return res.status(gate.status).json({ error: gate.error, code: gate.code });
      }
      if (gate.role === 'contributor') {
        const ownsAll = await communityAccess.conceptAllVisibleEdgesOwnedBy(conceptId, req.user.userId);
        if (!ownsAll) {
          return res.status(403).json({
            error: 'You can only rename questions you added. This question also appears in a place added by someone else.',
            code: 'not_own',
          });
        }
      }

      if (concept.legal_hold) {
        return res.status(403).json({ error: 'This question has been held for legal reasons and cannot be renamed.', code: 'legal_hold' });
      }

      // No-op rename (same text) short-circuits — avoids a self-collision on the
      // case-insensitive unique index.
      if (concept.name.toLowerCase() !== trimmed.toLowerCase()) {
        const clash = await pool.query(
          'SELECT id FROM concepts WHERE community_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3',
          [concept.community_id, trimmed, conceptId]
        );
        if (clash.rows.length > 0) {
          return res.status(409).json({
            error: 'Another question in this community already has this name.',
            code: 'name_taken',
            conceptId: clash.rows[0].id,
          });
        }
      }

      // Phase 78a (fix #8): read the authoritative "before" name under a row lock
      // and recheck legal_hold INSIDE the transaction, so the write, the before-read
      // and the recording cannot half-happen or race a concurrent edit. A true no-op
      // (same exact text) writes nothing (Rule 4). A rename is one question_reworded
      // event per VISIBLE placement of the concept, all in one batch (Rule 6).
      // renameConcept is curated-only, so no mode check is needed. Responses and
      // error codes are unchanged (the pre-transaction legal_hold / clash checks are
      // kept as a fast path; this is the authoritative recheck).
      const client = await pool.connect();
      let updated;
      try {
        await client.query('BEGIN');
        const curRow = await client.query('SELECT name, legal_hold FROM concepts WHERE id = $1 FOR UPDATE', [conceptId]);
        if (curRow.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Concept not found' });
        }
        const cur = curRow.rows[0];
        if (cur.legal_hold) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'This question has been held for legal reasons and cannot be renamed.', code: 'legal_hold' });
        }
        const nameChanged = cur.name !== trimmed;
        updated = await client.query(
          'UPDATE concepts SET name = $1 WHERE id = $2 RETURNING id, name',
          [trimmed, conceptId]
        );
        if (nameChanged) {
          const placements = await client.query(
            `SELECT id AS edge_id, graph_path, child_id FROM edges
              WHERE child_id = $1 AND is_hidden = false AND deleted_at IS NULL`,
            [conceptId]
          );
          const rec = changeHistory.startBatch(client, { communityId: concept.community_id, userId: req.user.userId, source: 'user', action: 'rename' });
          for (const p of placements.rows) {
            // change_events.path = graph_path || child_id (root-to-this inclusive).
            const path = [...(p.graph_path || []), p.child_id];
            rec.add({ kind: 'question_reworded', conceptId, edgeId: p.edge_id, path, questionText: trimmed, before: { text: cur.name }, after: { text: trimmed } });
          }
          await rec.flush();
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }

      res.json({ message: 'Question renamed', concept: updated.rows[0] });
    } catch (error) {
      console.error('Error renaming concept:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 72c-1: soft-delete an edge and its path-scoped subtree in a curated
  // community. Curated-owner-only. All affected edges (this edge + every edge
  // whose graph_path starts with this edge's full path) are stamped with one
  // delete_batch_id, get deleted_at/deleted_by set, and are hidden. Refused with
  // 409 legal_hold if any affected edge or link is held. One transaction.
  softDeleteEdge: async (req, res) => {
    const { edgeId } = req.params;

    try {
      const eid = parseInt(edgeId, 10);
      if (!eid || isNaN(eid)) {
        return res.status(400).json({ error: 'Invalid edge id' });
      }

      const edgeRow = await pool.query(
        'SELECT id, child_id, graph_path, deleted_at FROM edges WHERE id = $1',
        [eid]
      );
      if (edgeRow.rows.length === 0) {
        return res.status(404).json({ error: 'Edge not found' });
      }
      const edge = edgeRow.rows[0];
      if (edge.deleted_at) {
        return res.status(400).json({ error: 'This question is already deleted' });
      }

      // Curated editor gating (open → curated_only, reader → curated_owner_only).
      const community = await communityAccess.getCommunityForEdge(eid);
      const gate = await communityAccess.assertCuratedEditor(community, req.user.userId);
      if (!gate.ok) {
        return res.status(gate.status).json({ error: gate.error, code: gate.code });
      }

      // The affected set = this edge + every edge whose graph_path begins with
      // this edge's FULL path (root-to-this-concept inclusive). Path-scoped per
      // the recursive-descendant AD: a prefix match on graph_path never leaks
      // across sibling contexts.
      const fullPath = [...(edge.graph_path || []), edge.child_id];
      const N = fullPath.length;
      const fullPathLiteral = '{' + fullPath.join(',') + '}';
      // Match-either predicate reused for the legal-hold scan and the update.
      const affectedPredicate = '(e.id = $1 OR e.graph_path[1:$2] = $3::integer[])';

      // Phase 77: a contributor may delete only a subtree that is entirely theirs —
      // this edge AND every VISIBLE descendant edge AND every VISIBLE answer in it
      // must be their own. Owners may delete anything.
      if (gate.role === 'contributor') {
        const foreignEdge = await pool.query(
          `SELECT 1 FROM edges e
            WHERE ${affectedPredicate}
              AND e.is_hidden = false AND e.deleted_at IS NULL
              AND e.created_by IS DISTINCT FROM $4
            LIMIT 1`,
          [eid, N, fullPathLiteral, req.user.userId]
        );
        if (foreignEdge.rows.length > 0) {
          return res.status(403).json({
            error: 'You can only delete questions you added. Someone else has added a sub-question beneath this one.',
            code: 'not_own',
          });
        }
        const foreignAnswer = await pool.query(
          `SELECT 1 FROM concept_links cl
             JOIN edges e ON e.id = cl.edge_id
            WHERE ${affectedPredicate}
              AND e.is_hidden = false AND e.deleted_at IS NULL
              AND cl.added_by IS DISTINCT FROM $4
            LIMIT 1`,
          [eid, N, fullPathLiteral, req.user.userId]
        );
        if (foreignAnswer.rows.length > 0) {
          return res.status(403).json({
            error: 'You can only delete questions you added. Someone else has added an answer beneath this one.',
            code: 'not_own',
          });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Refuse if any affected edge is legally held.
        const heldEdge = await client.query(
          `SELECT 1 FROM edges e WHERE ${affectedPredicate} AND e.legal_hold = true LIMIT 1`,
          [eid, N, fullPathLiteral]
        );
        if (heldEdge.rows.length > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This question (or part of its subtree) is held for legal reasons and cannot be deleted.', code: 'legal_hold' });
        }

        // Refuse if any link on any affected edge is legally held.
        const heldLink = await client.query(
          `SELECT 1 FROM concept_links cl
             JOIN edges e ON e.id = cl.edge_id
            WHERE ${affectedPredicate} AND cl.legal_hold = true LIMIT 1`,
          [eid, N, fullPathLiteral]
        );
        if (heldLink.rows.length > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'A link on this question (or its subtree) is held for legal reasons, so it cannot be deleted.', code: 'legal_hold' });
        }

        // One shared batch id for the whole delete action.
        const updateResult = await client.query(
          `WITH b AS (SELECT gen_random_uuid() AS batch_id)
           UPDATE edges e
              SET deleted_at = CURRENT_TIMESTAMP,
                  deleted_by = $4,
                  delete_batch_id = (SELECT batch_id FROM b),
                  is_hidden = true
            WHERE ${affectedPredicate} AND e.deleted_at IS NULL
           RETURNING e.id, e.delete_batch_id`,
          [eid, N, fullPathLiteral, req.user.userId]
        );

        // Phase 78a: one question_removed (reason 'deleted') for the whole action —
        // its subtree's edge ids are affectedEdgeIds (Rule 5). change_events.path is
        // the question's own full path (graph_path || child_id). Curated only.
        {
          const allDeletedIds = updateResult.rows.map((r) => r.id);
          const affectedEdgeIds = allDeletedIds.filter((rid) => rid !== eid);
          const affectedLinkCount = allDeletedIds.length
            ? parseInt((await client.query('SELECT COUNT(*)::int AS c FROM concept_links WHERE edge_id = ANY($1::int[])', [allDeletedIds])).rows[0].c, 10)
            : 0;
          const qName = (await client.query('SELECT name FROM concepts WHERE id = $1', [edge.child_id])).rows[0]?.name || null;
          const rec = changeHistory.startBatch(client, { communityId: community.id, userId: req.user.userId, source: 'user', action: 'delete' });
          rec.add({
            kind: 'question_removed', conceptId: edge.child_id, edgeId: eid, path: fullPath, questionText: qName,
            before: { text: qName, path: fullPath, reason: 'deleted', affectedEdgeIds, affectedLinkCount },
            after: null,
          });
          await rec.flush();
        }

        await client.query('COMMIT');

        res.json({
          message: 'Question deleted',
          deletedCount: updateResult.rows.length,
          batchId: updateResult.rows[0]?.delete_batch_id || null,
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error deleting edge:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 72d: the whole graph (collapsible tree) for the graph-view overlay.
  // Guest-accessible. Scope is either ONE root's graph (rootConceptId given:
  // the root edge + every descendant, matched by graph_path prefix) or the
  // WHOLE community (every root and descendant). Deleted and hidden edges, and
  // legal-held links, never appear. A small, fixed number of queries regardless
  // of graph size (no per-node queries): one community-mode lookup, an optional
  // root-validation lookup, one edges query (with correlated count subqueries),
  // and — in curated — one answers query. parentEdgeId and sortDate are derived
  // in JS. Capped at 10000 edges (truncated: true if hit; raised from 2000 in
  // December 2026 so a large community shows every question). When the cap is
  // hit we also return totalQuestions (the true count in scope) via one extra
  // count query, run only in that case.
  getGraph: async (req, res) => {
    const GRAPH_EDGE_CAP = 10000;
    try {
      const cid = parseInt(req.query.communityId, 10);
      if (!cid || isNaN(cid)) {
        return res.status(400).json({ error: 'communityId is required' });
      }

      const commRow = await pool.query('SELECT mode FROM communities WHERE id = $1', [cid]);
      if (commRow.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const mode = commRow.rows[0].mode;
      const curated = mode === 'curated';

      // rootConceptId is optional. When present it must be a live root of THIS
      // community (a non-hidden, non-deleted root edge).
      let rootConceptId = null;
      const ridRaw = req.query.rootConceptId;
      if (ridRaw !== undefined && ridRaw !== null && String(ridRaw).trim().length > 0) {
        rootConceptId = parseInt(ridRaw, 10);
        if (!rootConceptId || isNaN(rootConceptId)) {
          return res.status(400).json({ error: 'Invalid rootConceptId' });
        }
        const rootCheck = await pool.query(
          `SELECT 1 FROM edges e
             JOIN concepts c ON c.id = e.child_id
            WHERE e.parent_id IS NULL AND e.child_id = $1
              AND e.is_hidden = false AND e.deleted_at IS NULL
              AND c.community_id = $2`,
          [rootConceptId, cid]
        );
        if (rootCheck.rows.length === 0) {
          return res.status(404).json({ error: 'Root question not found in this community' });
        }
      }

      // One edges query. The per-edge counts are correlated subqueries (one SQL
      // statement — not a JS loop). Ordered shallow-to-deep so, if we hit the
      // cap, the dropped rows are the deepest leaves and a kept child always has
      // its parent kept (no orphans above a missing parent).
      const selectCols = `
        e.id AS edge_id, e.parent_id, e.child_id, e.graph_path, e.created_at,
        c.name,
        (SELECT COUNT(*) FROM concept_links cl WHERE cl.edge_id = e.id AND cl.legal_hold = false)::int AS link_count,
        (SELECT COUNT(*) FROM votes v WHERE v.edge_id = e.id)::int AS save_count,
        (SELECT COUNT(*) FROM edges ce
           WHERE ce.parent_id = e.child_id
             AND ce.graph_path = e.graph_path || e.child_id
             AND ce.is_hidden = false)::int AS child_count`;

      let edgeResult;
      if (rootConceptId) {
        // Root edge (graph_path '{}') OR any edge whose graph_path starts with
        // this root concept. A graph_path never crosses communities, so this is
        // automatically community-safe.
        edgeResult = await pool.query(
          `SELECT ${selectCols}
             FROM edges e
             JOIN concepts c ON c.id = e.child_id
            WHERE ((e.parent_id IS NULL AND e.child_id = $1) OR e.graph_path[1] = $1)
              AND e.is_hidden = false AND e.deleted_at IS NULL
            ORDER BY array_length(e.graph_path, 1) NULLS FIRST, e.id
            LIMIT $2`,
          [rootConceptId, GRAPH_EDGE_CAP + 1]
        );
      } else {
        edgeResult = await pool.query(
          `SELECT ${selectCols}
             FROM edges e
             JOIN concepts c ON c.id = e.child_id
            WHERE c.community_id = $1
              AND e.is_hidden = false AND e.deleted_at IS NULL
            ORDER BY array_length(e.graph_path, 1) NULLS FIRST, e.id
            LIMIT $2`,
          [cid, GRAPH_EDGE_CAP + 1]
        );
      }

      const truncated = edgeResult.rows.length > GRAPH_EDGE_CAP;
      const rows = truncated ? edgeResult.rows.slice(0, GRAPH_EDGE_CAP) : edgeResult.rows;

      // Derive parentEdgeId from graph_path (AD #137): the parent edge is the
      // one whose child is graph_path[last] with path graph_path[0..last-1].
      const edgeByChildPath = new Map();
      for (const r of rows) {
        edgeByChildPath.set(`${r.child_id}|${(r.graph_path || []).join(',')}`, r.edge_id);
      }
      const parentEdgeIdOf = (r) => {
        const gp = r.graph_path || [];
        if (r.parent_id === null || gp.length === 0) return null;
        const parentChild = gp[gp.length - 1];
        const parentPath = gp.slice(0, -1);
        const found = edgeByChildPath.get(`${parentChild}|${parentPath.join(',')}`);
        return found === undefined ? null : found;
      };

      const nodes = rows.map((r) => {
        const node = {
          edgeId: r.edge_id,
          parentEdgeId: parentEdgeIdOf(r),
          conceptId: r.child_id,
          name: r.name,
          graphPath: r.graph_path || [],
          childCount: r.child_count,
          linkCount: r.link_count,
          createdAt: r.created_at,
        };
        if (!curated) node.saveCount = r.save_count;
        return node;
      });

      if (curated) {
        const edgeIds = rows.map((r) => r.edge_id);
        const answersByEdge = await loadAnswersByEdge(edgeIds);
        const nodeByEdge = new Map(nodes.map((n) => [n.edgeId, n]));

        for (const n of nodes) {
          const answers = answersByEdge.get(n.edgeId) || [];
          n.answers = answers;
          n._ownDate = answers.length > 0 ? answers[0].publishedOn : null;
        }

        // children keyed by parentEdgeId, for a subtree-date aggregation pass.
        const childrenByParent = new Map();
        for (const n of nodes) {
          if (n.parentEdgeId != null) {
            if (!childrenByParent.has(n.parentEdgeId)) childrenByParent.set(n.parentEdgeId, []);
            childrenByParent.get(n.parentEdgeId).push(n.edgeId);
          }
        }

        // Dates are 'YYYY-MM-DD' strings — lexicographic max == chronological max.
        const maxDate = (a, b) => (!a ? (b || null) : (!b ? a : (a >= b ? a : b)));
        const computeSubtree = (edgeId) => {
          const n = nodeByEdge.get(edgeId);
          let descMax = null;
          for (const k of (childrenByParent.get(edgeId) || [])) {
            descMax = maxDate(descMax, computeSubtree(k));
          }
          n._descMax = descMax;
          return maxDate(n._ownDate, descMax);
        };
        // Forest roots: no parent in the fetched set.
        for (const n of nodes) {
          if (n.parentEdgeId == null || !nodeByEdge.has(n.parentEdgeId)) {
            computeSubtree(n.edgeId);
          }
        }
        for (const n of nodes) {
          // Phase 72b/76 recency rule: most recent paper = newest of own and any
          // descendant answer date; null when the question (and its whole subtree)
          // has no answers.
          n.sortDate = maxYmd(n._ownDate, n._descMax);
          delete n._ownDate;
          delete n._descMax;
        }
      }

      // Phase 74a-2: descendantLinkCount per node — distinct trimmed URLs of links
      // on the node's own edge and every descendant edge in the fetched set (both
      // modes). The edge query already excludes hidden/deleted edges, so an edge
      // under a hidden ancestor is orphaned (counts only for itself), never rolled
      // up. One URL query; aggregated bottom-up over the parentEdgeId tree.
      {
        const edgeIds = rows.map((r) => r.edge_id);
        const ownUrls = new Map(); // edgeId -> Set(trimmed url)
        if (edgeIds.length > 0) {
          const urlRes = await pool.query(
            `SELECT edge_id, btrim(url) AS url FROM concept_links
              WHERE edge_id = ANY($1::int[]) AND legal_hold = false`,
            [edgeIds]
          );
          for (const row of urlRes.rows) {
            if (!ownUrls.has(row.edge_id)) ownUrls.set(row.edge_id, new Set());
            ownUrls.get(row.edge_id).add(row.url);
          }
        }
        const kidsByParent = new Map();
        for (const n of nodes) {
          if (n.parentEdgeId != null && n.parentEdgeId !== n.edgeId) {
            if (!kidsByParent.has(n.parentEdgeId)) kidsByParent.set(n.parentEdgeId, []);
            kidsByParent.get(n.parentEdgeId).push(n.edgeId);
          }
        }
        const subtreeUrls = new Map(); // memo edgeId -> Set
        const computeUrls = (edgeId) => {
          if (subtreeUrls.has(edgeId)) return subtreeUrls.get(edgeId);
          const s = new Set(ownUrls.get(edgeId) || []);
          subtreeUrls.set(edgeId, s); // set first (cycles are impossible, but guards re-entry)
          for (const k of (kidsByParent.get(edgeId) || [])) {
            for (const u of computeUrls(k)) s.add(u);
          }
          return s;
        };
        for (const n of nodes) {
          n.descendantLinkCount = computeUrls(n.edgeId).size;
        }
      }

      // Only when the cap was hit: count the questions in scope with exactly
      // the same conditions as the edges query (same community/root scope, not
      // hidden, not deleted), so the overlay can show "first N of TOTAL".
      const payload = { mode, truncated, nodes };
      if (truncated) {
        let totalResult;
        if (rootConceptId) {
          totalResult = await pool.query(
            `SELECT COUNT(*)::int AS n
               FROM edges e
               JOIN concepts c ON c.id = e.child_id
              WHERE ((e.parent_id IS NULL AND e.child_id = $1) OR e.graph_path[1] = $1)
                AND e.is_hidden = false AND e.deleted_at IS NULL`,
            [rootConceptId]
          );
        } else {
          totalResult = await pool.query(
            `SELECT COUNT(*)::int AS n
               FROM edges e
               JOIN concepts c ON c.id = e.child_id
              WHERE c.community_id = $1
                AND e.is_hidden = false AND e.deleted_at IS NULL`,
            [cid]
          );
        }
        payload.totalQuestions = totalResult.rows[0].n;
      }

      res.json(payload);
    } catch (error) {
      console.error('Error fetching graph:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 71: cross-community exact-name bridge. For the concept being viewed,
  // find same-normalized-name concepts in OTHER communities. `viewMode` is a legacy
  // field (Flip View is retired): the frontend now opens every bridge target in the
  // normal children view, so the value is informational only.
  getConceptBridges: async (req, res) => {
    const { id } = req.params;

    try {
      const conceptResult = await pool.query(
        'SELECT id, community_id, normalized_name FROM concepts WHERE id = $1',
        [id]
      );
      if (conceptResult.rows.length === 0) {
        return res.status(404).json({ error: 'Concept not found' });
      }
      const { community_id, normalized_name } = conceptResult.rows[0];

      const bridgesResult = await pool.query(
        `SELECT c.id AS concept_id,
                c.community_id,
                comm.name AS community_name,
                comm.slug AS community_slug,
                EXISTS (
                  SELECT 1 FROM edges e
                  WHERE e.child_id = c.id AND e.parent_id IS NOT NULL AND e.is_hidden = false
                ) AS has_nonroot_placement
         FROM concepts c
         JOIN communities comm ON comm.id = c.community_id
         WHERE c.normalized_name = $1 AND c.community_id <> $2
           -- Security sweep: only bridge to a question that actually has a visible
           -- placement in the other community, and never to a legally-held one, so the
           -- badge can't confirm that removed/hidden text exists elsewhere.
           AND c.legal_hold = false
           AND EXISTS (
             SELECT 1 FROM edges e
             WHERE e.child_id = c.id
               AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
           )
         ORDER BY comm.name`,
        [normalized_name, community_id]
      );

      const bridges = bridgesResult.rows.map((row) => ({
        conceptId: row.concept_id,
        communityId: row.community_id,
        communityName: row.community_name,
        communitySlug: row.community_slug,
        viewMode: row.has_nonroot_placement ? 'flip' : 'root',
      }));

      res.json({ bridges });
    } catch (error) {
      console.error('Error fetching concept bridges:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};

// Phase 74c: the import controller reuses the Phase 73 in-place path-rewrite
// machinery (so an import "move" keeps edge ids and rewrites graph_tabs just like
// an owner move does). Exposed as a sibling export rather than inlining a second
// copy of the rewrite logic.
conceptsController._restructure = {
  applyPathRewrite,
  anyLegalHoldInSet,
  RESTRUCTURE_EDGE_CAP,
};

module.exports = conceptsController;
