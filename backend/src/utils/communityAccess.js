// Phase 72a: shared community-access helpers.
//
// These resolve the community (id + mode) behind a concept / edge / link and
// answer two permission questions: may this user write structure, and is voting
// allowed at all. Following the house convention, helpers never throw to the
// client — controllers translate the returned result objects into responses
// (the two gating codes are 'curated_owner_only' and 'curated_no_votes', both 403).

const pool = require('../config/database');

// → { id, mode } or null
async function getCommunityForConcept(conceptId) {
  const r = await pool.query(
    `SELECT comm.id, comm.mode
       FROM concepts c
       JOIN communities comm ON comm.id = c.community_id
      WHERE c.id = $1`,
    [conceptId]
  );
  return r.rows[0] || null;
}

// Edges inherit their community from their child concept (true for root and
// non-root edges alike), so this one lookup covers every edge.
async function getCommunityForEdge(edgeId) {
  const r = await pool.query(
    `SELECT comm.id, comm.mode
       FROM edges e
       JOIN concepts c ON c.id = e.child_id
       JOIN communities comm ON comm.id = c.community_id
      WHERE e.id = $1`,
    [edgeId]
  );
  return r.rows[0] || null;
}

async function getCommunityForLink(linkId) {
  const r = await pool.query(
    `SELECT comm.id, comm.mode
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
       JOIN communities comm ON comm.id = c.community_id
      WHERE cl.id = $1`,
    [linkId]
  );
  return r.rows[0] || null;
}

async function isOwner(communityId, userId) {
  if (!communityId || !userId) return false;
  const r = await pool.query(
    'SELECT 1 FROM community_owners WHERE community_id = $1 AND user_id = $2',
    [communityId, userId]
  );
  return r.rows.length > 0;
}

// Phase 77: a contributor row (may also be an owner — the owner role outranks).
async function isContributor(communityId, userId) {
  if (!communityId || !userId) return false;
  const r = await pool.query(
    'SELECT 1 FROM community_contributors WHERE community_id = $1 AND user_id = $2',
    [communityId, userId]
  );
  return r.rows.length > 0;
}

// Phase 77: the caller's role in a community — 'owner' | 'contributor' | null.
// Owner outranks contributor (a user who is both is treated as an owner). This is
// the single source of truth for curated write permissions; controllers call it
// (directly or via assertCuratedEditor) instead of scattering role SQL.
async function roleInCommunity(communityId, userId) {
  if (!communityId || !userId) return null;
  if (await isOwner(communityId, userId)) return 'owner';
  if (await isContributor(communityId, userId)) return 'contributor';
  return null;
}

// Structure writes (create/add question, add/copy link, addendum).
// Open communities: anyone logged in. Curated: owners OR contributors (Phase 77 —
// adding new content has no own-item requirement). Returns { ok, role? } or a
// failure { ok: false, status, code, error }.
async function assertCanWriteStructure(community, userId) {
  if (!community) {
    return { ok: false, status: 404, code: 'community_not_found', error: 'Community not found' };
  }
  if (community.mode !== 'curated') return { ok: true };
  const role = await roleInCommunity(community.id, userId);
  if (role) return { ok: true, role };
  return {
    ok: false,
    status: 403,
    code: 'curated_owner_only',
    error: 'Only community owners and contributors can add content in a curated community.',
  };
}

// Phase 77: curated edit/delete/tag/raised-by actions. An owner may act on
// ANYTHING; a contributor may act only on their OWN items — the controller runs the
// per-item ownership check when the returned role is 'contributor' and sends 403
// not_own on failure. Gating failures mirror assertCuratedOwner:
//   - open community            → 403 'curated_only'
//   - curated, reader / guest    → 403 'curated_owner_only'
// Returns { ok: true, role } ('owner' | 'contributor') or { ok: false, ... }.
async function assertCuratedEditor(community, userId) {
  if (!community) {
    return { ok: false, status: 404, code: 'community_not_found', error: 'Community not found' };
  }
  if (community.mode !== 'curated') {
    return {
      ok: false,
      status: 403,
      code: 'curated_only',
      error: 'This action is only available in curated communities.',
    };
  }
  const role = await roleInCommunity(community.id, userId);
  if (role) return { ok: true, role };
  return {
    ok: false,
    status: 403,
    code: 'curated_owner_only',
    error: 'Only community owners can make changes in a curated community.',
  };
}

// Phase 77 ownership checks for the contributor own-item rules. All treat a visible
// item as one with is_hidden = false AND deleted_at IS NULL, and NULL created_by /
// added_by (a deleted account) as NOT owned by the caller.

// Rename: every VISIBLE edge of this concept in its community must be the caller's.
async function conceptAllVisibleEdgesOwnedBy(conceptId, userId) {
  const r = await pool.query(
    `SELECT 1 FROM edges
      WHERE child_id = $1 AND is_hidden = false AND deleted_at IS NULL
        AND created_by IS DISTINCT FROM $2
      LIMIT 1`,
    [conceptId, userId]
  );
  return r.rows.length === 0;
}

// Link (answer) belongs to the caller.
async function linkOwnedBy(linkId, userId) {
  const r = await pool.query('SELECT added_by FROM concept_links WHERE id = $1', [linkId]);
  return r.rows.length > 0 && r.rows[0].added_by === userId;
}

// Edge (question-in-its-place) belongs to the caller.
async function edgeOwnedBy(edgeId, userId) {
  const r = await pool.query('SELECT created_by FROM edges WHERE id = $1', [edgeId]);
  return r.rows.length > 0 && r.rows[0].created_by === userId;
}

// Curated-only owner actions (Phase 72c-1): rename a question, edit an answer,
// soft-delete an edge. These exist ONLY in curated communities and only for
// owners. Two distinct failure codes so the frontend can message precisely:
//   - open community            → 403 'curated_only'
//   - curated, non-owner / guest → 403 'curated_owner_only'
// Returns { ok: true } or { ok: false, status, code, error }.
async function assertCuratedOwner(community, userId) {
  if (!community) {
    return { ok: false, status: 404, code: 'community_not_found', error: 'Community not found' };
  }
  if (community.mode !== 'curated') {
    return {
      ok: false,
      status: 403,
      code: 'curated_only',
      error: 'This action is only available in curated communities.',
    };
  }
  if (await isOwner(community.id, userId)) return { ok: true };
  return {
    ok: false,
    status: 403,
    code: 'curated_owner_only',
    error: 'Only community owners can make changes in a curated community.',
  };
}

// Votes and flags. Rejected outright in curated communities (for everyone,
// owners included). Synchronous — no ownership lookup needed.
function assertVotingAllowed(community) {
  if (!community) {
    return { ok: false, status: 404, code: 'community_not_found', error: 'Community not found' };
  }
  if (community.mode === 'curated') {
    return {
      ok: false,
      status: 403,
      code: 'curated_no_votes',
      error: 'Voting is disabled in curated communities.',
    };
  }
  return { ok: true };
}

module.exports = {
  getCommunityForConcept,
  getCommunityForEdge,
  getCommunityForLink,
  isOwner,
  isContributor,
  roleInCommunity,
  assertCanWriteStructure,
  assertCuratedOwner,
  assertCuratedEditor,
  assertVotingAllowed,
  conceptAllVisibleEdgesOwnedBy,
  linkOwnedBy,
  edgeOwnedBy,
};
