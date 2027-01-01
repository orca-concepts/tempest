// Phase 72e-1: reader feedback for curated communities.
//
// A feedback item is a public suggestion attached to one question card (edge):
// reword the question, change an answer, or just a free-text note (plus branch
// suggestions, new_child). Items are visible immediately; owners
// can hide items or replies and set a status (open / incorporated / declined).
// Readers reply and upvote. Every item snapshots the text it was written against
// so the thread stays legible after the owner edits the question.
//
// House conventions: optionalAuth on GET (guests read), authenticateToken on all
// writes; req.user.userId for identity; LEFT JOIN users through the SET NULL
// author columns; communityAccess helpers for the curated/owner boundary; the
// Safe Browsing util for suggested answer URLs. Never throw to the client.

const pool = require('../config/database');
const crypto = require('crypto');
const communityAccess = require('../utils/communityAccess');
const safeBrowsing = require('../utils/safeBrowsing');
const applyEdits = require('../utils/applyEdits');
const feedbackPlan = require('../utils/feedbackPlan');
const changeHistory = require('../utils/changeHistory');
const communityChoices = require('../utils/communityChoices');
const { fetchOgTitle } = require('../utils/ogTitleFetcher');

const KINDS = new Set([
  'edit_question', 'edit_answer', 'new_child', 'general',
  // Phase 86b: a reader suggests a paper that answers the card's question.
  'new_answer',
]);
const STATUSES = new Set(['open', 'incorporated', 'declined']);
const MAX_COMMENT = 2000;

function isSiteAdmin(userId) {
  const adminUserId = parseInt(process.env.ADMIN_USER_ID || '0', 10);
  return !!adminUserId && userId === adminUserId;
}

// Mirrors votesController.validatePublishedOn (strict YYYY-MM-DD calendar date,
// not more than a year ahead). Kept local to avoid coupling the two controllers.
function validatePublishedOn(raw) {
  const s = String(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return { ok: false, error: 'Publication date must be in YYYY-MM-DD format.' };
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return { ok: false, error: 'Publication date is not a valid calendar date.' };
  }
  const oneYearAhead = new Date();
  oneYearAhead.setUTCFullYear(oneYearAhead.getUTCFullYear() + 1);
  if (d.getTime() > oneYearAhead.getTime()) {
    return { ok: false, error: 'Publication date cannot be more than a year in the future.' };
  }
  return { ok: true, value: s };
}

// One edge lookup with its community + concept name (the edge's community is its
// child concept's). deleted_at drives the archived rule; is_hidden excludes
// moderated edges from being feedback targets.
async function loadEdge(edgeId) {
  const r = await pool.query(
    `SELECT e.id, e.parent_id, e.graph_path, e.child_id, e.deleted_at, e.is_hidden,
            e.legal_hold, c.legal_hold AS concept_legal_hold,
            c.community_id, c.name AS concept_name, comm.mode
       FROM edges e
       JOIN concepts c ON c.id = e.child_id
       JOIN communities comm ON comm.id = c.community_id
      WHERE e.id = $1`,
    [edgeId]
  );
  return r.rows[0] || null;
}

// Validate + normalize the kind-specific proposal (edit_question, edit_answer).
// Other kinds carry no proposal. Async because a suggested answer URL is checked
// against Safe Browsing. Returns { ok, proposal } or { ok:false, status, code, error }.
async function buildProposal(kind, proposalInput, userId) {
  const src = proposalInput || {};
  if (kind === 'edit_question') {
    const name = (src.name == null ? '' : String(src.name)).trim();
    if (!name) return { ok: false, status: 400, code: 'name_required', error: 'A proposed question is required.' };
    if (name.length > 255) return { ok: false, status: 400, code: 'name_too_long', error: 'Proposed question is too long (max 255 characters).' };
    return { ok: true, proposal: { name } };
  }
  if (kind === 'edit_answer') {
    const p = {};
    let any = false;
    if (src.url !== undefined && String(src.url).trim() !== '') {
      const url = String(src.url).trim();
      if (!/^https?:\/\/.+/i.test(url)) return { ok: false, status: 400, code: 'invalid_url', error: 'URL must start with http:// or https://' };
      if (url.length > 2048) return { ok: false, status: 400, code: 'invalid_url', error: 'URL is too long (max 2048 characters).' };
      const sb = await safeBrowsing.checkUrl(url);
      if (!sb.safe) {
        const urlHash = crypto.createHash('sha256').update(url.toLowerCase()).digest('hex');
        await pool.query(
          `INSERT INTO safe_browsing_rejections (attempted_by_user_id, url_hash, threat_types, source)
           VALUES ($1, $2, $3, $4)`,
          [userId, urlHash, sb.threats, 'feedback']
        );
        return { ok: false, status: 403, code: 'unsafe_url', error: 'This URL was flagged by Google Safe Browsing and cannot be posted.' };
      }
      p.url = url; any = true;
    }
    if (src.title !== undefined && String(src.title).trim() !== '') {
      p.title = String(src.title).trim().substring(0, 255); any = true;
    }
    if (src.comment !== undefined) {
      p.comment = String(src.comment).trim().substring(0, MAX_COMMENT); any = true;
    }
    if (src.publishedOn !== undefined && String(src.publishedOn).trim() !== '') {
      const v = validatePublishedOn(String(src.publishedOn).trim());
      if (!v.ok) return { ok: false, status: 400, code: 'invalid_published_on', error: v.error };
      p.publishedOn = v.value; any = true;
    }
    if (src.publisher !== undefined && String(src.publisher).trim() !== '') {
      const venue = String(src.publisher).trim();
      if (venue.length > 200) return { ok: false, status: 400, code: 'publisher_too_long', error: 'Publication venue is too long (max 200 characters).' };
      p.publisher = venue; any = true;
    }
    if (!any) return { ok: false, status: 400, code: 'empty_proposal', error: 'Suggest at least one change to the answer.' };
    return { ok: true, proposal: p };
  }
  if (kind === 'new_answer') {
    // Phase 86b: "a paper that answers this question." Address and comment ("what does
    // the paper answer?") are required; title / "Published in" / date are optional and
    // the owner fills what is missing when accepting. isAuthor is the reader's claim.
    const url = (src.url == null ? '' : String(src.url)).trim();
    if (!url) return { ok: false, status: 400, code: 'url_required', error: 'A paper address is required.' };
    if (!/^https?:\/\/.+/i.test(url)) return { ok: false, status: 400, code: 'invalid_url', error: 'URL must start with http:// or https://' };
    if (url.length > 2048) return { ok: false, status: 400, code: 'invalid_url', error: 'URL is too long (max 2048 characters).' };
    const sb = await safeBrowsing.checkUrl(url);
    if (!sb.safe) {
      const urlHash = crypto.createHash('sha256').update(url.toLowerCase()).digest('hex');
      await pool.query(
        `INSERT INTO safe_browsing_rejections (attempted_by_user_id, url_hash, threat_types, source) VALUES ($1, $2, $3, $4)`,
        [userId, urlHash, sb.threats, 'feedback']
      );
      return { ok: false, status: 403, code: 'unsafe_url', error: 'This URL was flagged by Google Safe Browsing and cannot be posted.' };
    }
    const comment = (src.comment == null ? '' : String(src.comment)).trim();
    if (!comment) return { ok: false, status: 400, code: 'comment_required', error: 'Say what the paper answers.' };
    if (comment.length > MAX_COMMENT) return { ok: false, status: 400, code: 'comment_too_long', error: `Comment is too long (max ${MAX_COMMENT} characters).` };
    const p = { url, comment };
    if (src.title !== undefined && String(src.title).trim() !== '') p.title = String(src.title).trim().substring(0, 255);
    if (src.publishedOn !== undefined && String(src.publishedOn).trim() !== '') {
      const v = validatePublishedOn(String(src.publishedOn).trim());
      if (!v.ok) return { ok: false, status: 400, code: 'invalid_published_on', error: v.error };
      p.publishedOn = v.value;
    }
    if (src.publisher !== undefined && String(src.publisher).trim() !== '') {
      const venue = String(src.publisher).trim();
      if (venue.length > 200) return { ok: false, status: 400, code: 'publisher_too_long', error: 'Publication venue is too long (max 200 characters).' };
      p.publisher = venue;
    }
    if (src.isAuthor === true || src.isAuthor === 'true') p.isAuthor = true;
    return { ok: true, proposal: p };
  }
  return { ok: true, proposal: null };
}

function authorOf(row) {
  if (!row.author_id) return null;
  return { id: row.author_id, username: row.author_username || null, orcidId: row.author_orcid_id || null };
}

// Phase 72e-2: load a community row by id (for root-list new_child suggestions,
// which have no edge to resolve the community from).
async function loadCommunity(communityId) {
  const r = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
  return r.rows[0] || null;
}

// Phase 72e-2: validate a nested branch-suggestion tree (new_child). Enforces at
// least one node, a 50-node cap, non-empty names ≤255, and — per node — an
// optional answer whose URL (when present) is http(s), length-capped, Safe
// Browsing-clean, with a valid publication date. Async because of Safe Browsing.
// Returns { ok, count } or { ok:false, status, code, error }.
async function validateSuggestedNodes(nodes, userId) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return { ok: false, status: 400, code: 'nodes_required', error: 'Suggest at least one question.' };
  }
  let count = 0;
  const walk = async (list) => {
    if (!Array.isArray(list)) return { ok: true };
    for (const node of list) {
      count += 1;
      if (count > 50) return { ok: false, status: 400, code: 'too_many_nodes', error: 'A suggestion can have at most 50 questions.' };
      const name = (node && node.name != null ? String(node.name) : '').trim();
      if (!name) return { ok: false, status: 400, code: 'name_required', error: 'Every suggested question needs text.' };
      if (name.length > 255) return { ok: false, status: 400, code: 'name_too_long', error: 'A suggested question is too long (max 255 characters).' };
      const ans = node && node.answer;
      if (ans && ans.url != null && String(ans.url).trim() !== '') {
        const url = String(ans.url).trim();
        if (!/^https?:\/\/.+/i.test(url)) return { ok: false, status: 400, code: 'invalid_url', error: 'Answer URL must start with http:// or https://' };
        if (url.length > 2048) return { ok: false, status: 400, code: 'invalid_url', error: 'Answer URL is too long (max 2048 characters).' };
        const sb = await safeBrowsing.checkUrl(url);
        if (!sb.safe) {
          const urlHash = crypto.createHash('sha256').update(url.toLowerCase()).digest('hex');
          await pool.query(
            `INSERT INTO safe_browsing_rejections (attempted_by_user_id, url_hash, threat_types, source)
             VALUES ($1, $2, $3, $4)`,
            [userId, urlHash, sb.threats, 'feedback']
          );
          return { ok: false, status: 403, code: 'unsafe_url', error: 'An answer URL was flagged by Google Safe Browsing and cannot be posted.' };
        }
        if (ans.publishedOn != null && String(ans.publishedOn).trim() !== '') {
          const v = validatePublishedOn(String(ans.publishedOn).trim());
          if (!v.ok) return { ok: false, status: 400, code: 'invalid_published_on', error: v.error };
        }
        if (ans.comment != null && String(ans.comment).length > MAX_COMMENT) {
          return { ok: false, status: 400, code: 'comment_too_long', error: `An answer comment is too long (max ${MAX_COMMENT} characters).` };
        }
        if (ans.title != null && String(ans.title).length > 255) {
          return { ok: false, status: 400, code: 'title_too_long', error: 'An answer title is too long (max 255 characters).' };
        }
        if (ans.publisher != null && String(ans.publisher).trim().length > 200) {
          return { ok: false, status: 400, code: 'publisher_too_long', error: 'A publication venue is too long (max 200 characters).' };
        }
      }
      const r = await walk(node.children);
      if (!r.ok) return r;
    }
    return { ok: true };
  };
  const res = await walk(nodes);
  if (!res.ok) return res;
  return { ok: true, count };
}

// Insert a validated branch-suggestion tree under one feedback item, in order.
// Runs inside a transaction (pass the connected client).
async function insertSuggestedNodes(client, feedbackId, nodes, parentNodeId) {
  if (!Array.isArray(nodes)) return;
  let position = 0;
  for (const node of nodes) {
    const name = String(node.name).trim();
    const ans = node && node.answer;
    const hasUrl = ans && ans.url != null && String(ans.url).trim() !== '';
    const url = hasUrl ? String(ans.url).trim() : null;
    const title = hasUrl && ans.title != null && String(ans.title).trim() !== '' ? String(ans.title).trim().substring(0, 255) : null;
    const publishedOn = hasUrl && ans.publishedOn != null && String(ans.publishedOn).trim() !== '' ? String(ans.publishedOn).trim() : null;
    const comment = hasUrl && ans.comment != null && String(ans.comment).trim() !== '' ? String(ans.comment).trim().substring(0, MAX_COMMENT) : null;
    // Phase 86b: optional "Published in" venue on a suggested answer.
    const publisher = hasUrl && ans.publisher != null && String(ans.publisher).trim() !== '' ? String(ans.publisher).trim().substring(0, 200) : null;
    const inserted = await client.query(
      `INSERT INTO feedback_suggested_nodes
         (feedback_id, parent_node_id, name, answer_url, answer_title, answer_published_on, answer_comment, answer_publisher, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [feedbackId, parentNodeId, name, url, title, publishedOn, comment, publisher, position]
    );
    position += 1;
    await insertSuggestedNodes(client, feedbackId, node.children, inserted.rows[0].id);
  }
}

// Load the suggested-node trees for a set of new_child items. One query; returns
// Map feedbackId → nested nodes [{ id, name, answer?, children: [...] }].
async function loadSuggestedNodesByItem(itemIds) {
  const byItem = new Map();
  if (!itemIds || itemIds.length === 0) return byItem;
  const r = await pool.query(
    `SELECT id, feedback_id, parent_node_id, name, answer_url, answer_title,
            to_char(answer_published_on, 'YYYY-MM-DD') AS answer_published_on,
            answer_comment, answer_publisher, position
       FROM feedback_suggested_nodes
      WHERE feedback_id = ANY($1::int[])
      ORDER BY position ASC, id ASC`,
    [itemIds]
  );
  // Group rows by item, then assemble each item's forest from its flat rows.
  const rowsByItem = new Map();
  for (const row of r.rows) {
    if (!rowsByItem.has(row.feedback_id)) rowsByItem.set(row.feedback_id, []);
    rowsByItem.get(row.feedback_id).push(row);
  }
  for (const [fid, rows] of rowsByItem.entries()) {
    const nodeById = new Map();
    for (const row of rows) {
      nodeById.set(row.id, {
        id: row.id,
        name: row.name,
        answer: row.answer_url
          ? { url: row.answer_url, title: row.answer_title, publishedOn: row.answer_published_on, comment: row.answer_comment, publisher: row.answer_publisher }
          : null,
        children: [],
      });
    }
    const roots = [];
    for (const row of rows) {
      const node = nodeById.get(row.id);
      if (row.parent_node_id != null && nodeById.has(row.parent_node_id)) {
        nodeById.get(row.parent_node_id).children.push(node);
      } else {
        roots.push(node);
      }
    }
    byItem.set(fid, roots);
  }
  return byItem;
}

// Load not-hidden-aware replies for a set of items. Returns Map itemId → rows.
async function loadRepliesByItem(itemIds) {
  const byItem = new Map();
  if (!itemIds || itemIds.length === 0) return byItem;
  const repliesResult = await pool.query(
    `SELECT fr.id, fr.feedback_id, fr.body, fr.is_owner_reply, fr.is_hidden,
            fr.author_id, fr.created_at, fr.updated_at,
            u.username AS author_username, u.orcid_id AS author_orcid_id
       FROM feedback_replies fr
       LEFT JOIN users u ON u.id = fr.author_id
      WHERE fr.feedback_id = ANY($1::int[])
      ORDER BY fr.created_at ASC`,
    [itemIds]
  );
  for (const r of repliesResult.rows) {
    if (!byItem.has(r.feedback_id)) byItem.set(r.feedback_id, []);
    byItem.get(r.feedback_id).push(r);
  }
  return byItem;
}

// Shape item rows into the client view (lock rule, replies, votes, canEdit, and
// — for new_child — nested nodes). Shared by the per-card and per-page reads.
// Sorted open-first, then votes desc, then newest.
function shapeItems(itemRows, { repliesByItem, nodesByItem, userId, canModerate, archived }) {
  const items = itemRows.map((row) => {
    const allReplies = repliesByItem.get(row.id) || [];
    const hasOwnerReply = allReplies.some((r) => r.is_owner_reply);
    const itemLocked = row.status !== 'open' || hasOwnerReply;
    const isAuthor = userId !== -1 && row.author_id === userId;
    const visibleReplies = allReplies
      .filter((r) => canModerate || !r.is_hidden)
      .map((r) => {
        const ownerReplyAfter = allReplies.some((o) => o.is_owner_reply && o.created_at > r.created_at);
        const replyLocked = row.status !== 'open' || ownerReplyAfter;
        return {
          id: r.id,
          body: r.body,
          isOwnerReply: r.is_owner_reply,
          author: authorOf(r),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          canEdit: userId !== -1 && r.author_id === userId && !replyLocked && !archived,
          ...(canModerate ? { isHidden: r.is_hidden } : {}),
        };
      });
    return {
      id: row.id,
      kind: row.kind,
      targetLinkId: row.target_link_id,
      targetEdgeId: row.target_edge_id,
      proposal: row.proposal,
      snapshot: row.snapshot,
      comment: row.comment,
      status: row.status,
      applied: !!row.applied_at,
      author: authorOf(row),
      voteCount: row.vote_count,
      userVoted: !!row.user_voted,
      locked: itemLocked,
      canEdit: isAuthor && !itemLocked && !archived,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(nodesByItem ? { nodes: nodesByItem.get(row.id) || [] } : {}),
      ...(canModerate ? { isHidden: row.is_hidden } : {}),
      replies: visibleReplies,
    };
  });
  items.sort((a, b) => {
    const ao = a.status === 'open' ? 0 : 1;
    const bo = b.status === 'open' ? 0 : 1;
    if (ao !== bo) return ao - bo;
    if (a.voteCount !== b.voteCount) return b.voteCount - a.voteCount;
    return new Date(b.createdAt) - new Date(a.createdAt);
  });
  return items;
}

// Security sweep (item 5): a feedback snapshot keeps a copy of the question text and,
// for edit_answer, the answer's title/url/comment. When the question is legally
// removed (its edge or concept held) the snapshot's questionText becomes "Removed
// question" and its answer fields "Removed"; when the referenced link is legally
// removed, its answer fields become "Removed" too. This mutates ONLY the in-memory
// response — the stored snapshot is never changed, so a restore brings the text back.
// Each row must carry `edge_id` (set by the caller when the query doesn't select it)
// and `target_link_id`.
async function redactRemovedSnapshots(rows) {
  if (!rows || rows.length === 0) return;
  const edgeIds = [...new Set(rows.map((r) => r.edge_id).filter((x) => x != null))];
  const linkIds = [...new Set(rows.map((r) => r.target_link_id).filter((x) => x != null))];
  const removedEdge = new Set();
  if (edgeIds.length) {
    const er = await pool.query(
      `SELECT e.id FROM edges e JOIN concepts c ON c.id = e.child_id
        WHERE e.id = ANY($1::int[]) AND (e.legal_hold = true OR c.legal_hold = true)`,
      [edgeIds]
    );
    for (const r of er.rows) removedEdge.add(r.id);
  }
  const removedLink = new Set();
  if (linkIds.length) {
    const lr = await pool.query('SELECT id FROM concept_links WHERE id = ANY($1::int[]) AND legal_hold = true', [linkIds]);
    for (const r of lr.rows) removedLink.add(r.id);
  }
  for (const row of rows) {
    const qRemoved = row.edge_id != null && removedEdge.has(row.edge_id);
    const lRemoved = row.target_link_id != null && removedLink.has(row.target_link_id);
    // Phase 86a: mark the row so the caller withholds its decision too.
    if (qRemoved || lRemoved) row._removed = true;
    const snap = row.snapshot;
    if (snap && typeof snap === 'object') {
      if (qRemoved && 'questionText' in snap) snap.questionText = 'Removed question';
      if ((qRemoved || lRemoved) && snap.answer && typeof snap.answer === 'object') {
        if ('title' in snap.answer) snap.answer.title = 'Removed';
        if ('url' in snap.answer) snap.answer.url = 'Removed';
        if ('comment' in snap.answer) snap.answer.comment = 'Removed';
      }
    }
    // Phase 86a: the reader's proposed text is also withheld when the target is
    // legally removed (the stored row is never changed — a restore brings it back).
    const prop = row.proposal;
    if (prop && typeof prop === 'object') {
      if (qRemoved && 'name' in prop) prop.name = 'Removed question';
      if (qRemoved || lRemoved) {
        for (const f of ['title', 'url', 'comment', 'publisher']) if (f in prop) prop[f] = 'Removed';
      }
    }
  }
}

// Phase 86a: attach `decision` (the accept plan) to open items for a community owner.
// `rows` are the raw item rows (carrying edge_id, kind, target_link_id, proposal,
// snapshot). A legally-removed item (flagged by redactRemovedSnapshots) gets no
// decision. Returns a Map id → decision. One batched planDecisions call.
async function decisionsForOwner(rows, isCommunityOwner) {
  const out = new Map();
  if (!isCommunityOwner) return out;
  const open = rows.filter((r) => r.status === 'open' && !r._removed
    && (r.kind === 'edit_question' || r.kind === 'edit_answer' || r.kind === 'general' || r.kind === 'new_child' || r.kind === 'new_answer'));
  if (open.length === 0) return out;
  const plans = await feedbackPlan.planDecisions(open);
  for (const r of open) if (plans.has(r.id)) out.set(r.id, plans.get(r.id));
  return out;
}

// Phase 86b: add a suggested-question tree (new_child) during Accept, inside the
// caller's transaction. Every write+record goes through applyEdits (one shared
// recorder → one accept_feedback batch). `placement` = { parentId, graphPath } of the
// node's edge (root-to-parent inclusive). A question already visible at its placement
// is reused ("Already here"); a soft-deleted one is restored; otherwise it is created
// — but a name visible ELSEWHERE in the graph throws `exists_elsewhere` (never a second
// placement). `answerFor(nodeId)` returns resolved answer fields (or null); an answer
// already on the edge (same trimmed url) is not added again. `counts` tallies additions.
async function addSuggestedTree(client, recorder, { nodes, placement, communityId, attributeId, userId, answerFor, counts }) {
  for (const node of (nodes || [])) {
    if (!node || !node.name) continue;
    const name = String(node.name).trim();
    const isRoot = placement.parentId == null && (placement.graphPath || []).length === 0;
    const pathLiteral = '{' + (placement.graphPath || []).join(',') + '}';

    const sel = await client.query(
      `SELECT c.id AS concept_id, c.legal_hold,
              e.id AS edge_id, e.deleted_at, e.is_hidden
         FROM concepts c
         LEFT JOIN edges e ON e.child_id = c.id
              AND e.parent_id IS NOT DISTINCT FROM $2
              AND e.graph_path = $3::int[]
              AND e.attribute_id = $4
        WHERE c.community_id = $5 AND LOWER(c.name) = LOWER($1)`,
      [name, placement.parentId, pathLiteral, attributeId, communityId]
    );
    let conceptExists = false, conceptLegal = false, edgeId = null, deleted = false, hidden = false, conceptId = null;
    for (const row of sel.rows) {
      conceptExists = true; conceptId = row.concept_id; conceptLegal = row.legal_hold;
      if (row.edge_id != null) { edgeId = row.edge_id; deleted = !!row.deleted_at; hidden = !!row.is_hidden; break; }
    }
    if (conceptExists && conceptLegal) throw { code: 'legal_hold' };

    let thisConceptId, thisEdgeId;
    if (edgeId != null && !deleted && !hidden) {
      thisConceptId = conceptId; thisEdgeId = edgeId; // reuse — already here
    } else {
      if (conceptExists && !(edgeId != null && deleted)) {
        // No usable edge at this placement; if the name is visible elsewhere, refuse.
        const vis = await client.query('SELECT 1 FROM edges WHERE child_id = $1 AND is_hidden = false AND deleted_at IS NULL LIMIT 1', [conceptId]);
        if (vis.rows.length) throw { code: 'exists_elsewhere' };
      }
      const created = isRoot
        ? await applyEdits.applyCreateRoot(client, recorder, { name, attributeId, communityId, isCurated: true, userId })
        : await applyEdits.applyCreateChild(client, recorder, { name, parentId: placement.parentId, graphPath: placement.graphPath, attributeId, communityId, isCurated: true, userId });
      if (!created.ok) throw { code: created.code || 'conflict' };
      thisConceptId = created.concept.id; thisEdgeId = created.edge.id; counts.questions += 1;
    }

    const ans = answerFor(node.id);
    if (ans && ans.url) {
      const present = await client.query('SELECT 1 FROM concept_links WHERE edge_id = $1 AND legal_hold = false AND btrim(url) = btrim($2) LIMIT 1', [thisEdgeId, ans.url]);
      if (!present.rows.length) {
        await applyEdits.applyAddAnswer(client, recorder, { edgeId: thisEdgeId, isCurated: true, userId, url: ans.url, title: ans.title, comment: ans.comment, publishedOn: ans.publishedOn, publisher: ans.publisher });
        counts.answers += 1;
      }
    }

    await addSuggestedTree(client, recorder, {
      nodes: node.children,
      placement: { parentId: thisConceptId, graphPath: [...(placement.graphPath || []), thisConceptId] },
      communityId, attributeId, userId, answerFor, counts,
    });
  }
}

const feedbackController = {
  // GET /api/feedback/edge/:edgeId — live feedback for one card (guest-readable).
  getFeedbackForEdge: async (req, res) => {
    try {
      const eid = parseInt(req.params.edgeId, 10);
      if (!eid || isNaN(eid)) return res.status(400).json({ error: 'Invalid edge id' });

      const edge = await loadEdge(eid);
      if (!edge) return res.status(404).json({ error: 'Question not found' });
      // Security sweep: feedback carries the live question text, so a legally-held
      // question (its edge or concept held) must 404 here. Owner-soft-deleted
      // questions stay readable (archived, read-only) as before.
      if (edge.legal_hold || edge.concept_legal_hold) {
        return res.status(404).json({ error: 'Question not found' });
      }

      const userId = req.user ? req.user.userId : -1;
      const isCommunityOwner = req.user ? await communityAccess.isOwner(edge.community_id, userId) : false;
      const canModerate = req.user ? (isSiteAdmin(userId) || isCommunityOwner) : false;
      const archived = !!edge.deleted_at;

      // Card feedback excludes new_child (branch) suggestions — those live on the
      // page-level panel (GET /page), not on the card whose edge they share.
      const itemsResult = await pool.query(
        `SELECT fi.id, fi.kind, fi.target_link_id, fi.target_edge_id, fi.proposal, fi.snapshot,
                fi.comment, fi.status, fi.is_hidden, fi.applied_at, fi.author_id, fi.created_at, fi.updated_at,
                u.username AS author_username, u.orcid_id AS author_orcid_id,
                (SELECT COUNT(*) FROM feedback_votes fv WHERE fv.feedback_id = fi.id)::int AS vote_count,
                ($2 <> -1 AND EXISTS (SELECT 1 FROM feedback_votes fv WHERE fv.feedback_id = fi.id AND fv.user_id = $2)) AS user_voted
           FROM feedback_items fi
           LEFT JOIN users u ON u.id = fi.author_id
          WHERE fi.edge_id = $1 AND fi.kind <> 'new_child' ${canModerate ? '' : 'AND fi.is_hidden = false'}`,
        [eid, userId]
      );

      const itemIds = itemsResult.rows.map((r) => r.id);
      const repliesByItem = await loadRepliesByItem(itemIds);
      // Redact snapshots of any item whose referenced answer was legally removed (the
      // card's own question is already not held — we 404 above — but a snapshotted
      // answer may since have been taken down). edge_id is implied by the query.
      for (const row of itemsResult.rows) { row.edge_id = eid; row.community_id = edge.community_id; }
      await redactRemovedSnapshots(itemsResult.rows);
      const items = shapeItems(itemsResult.rows, { repliesByItem, userId, canModerate, archived });

      // Phase 86a: an owner gets a `decision` on each open item (what Accept would do).
      // Archived cards are read-only, so no decision there.
      const decisions = archived ? new Map() : await decisionsForOwner(itemsResult.rows, isCommunityOwner);
      for (const item of items) if (decisions.has(item.id)) item.decision = decisions.get(item.id);

      res.json({
        edgeId: eid,
        communityMode: edge.mode,
        archived,
        canModerate,
        isOwner: isCommunityOwner,
        questionText: edge.concept_name,
        items,
      });
    } catch (error) {
      console.error('Error fetching feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback — create a feedback item on a card. Any logged-in user, in
  // a curated community, on a live (non-archived) target.
  createFeedback: async (req, res) => {
    try {
      const { edgeId, kind, targetLinkId, proposal, comment } = req.body;
      const userId = req.user.userId;

      // Phase 87a: a comment on a choice (the "How this graph is made" page) — a
      // general comment with choiceKey and no edge. Routed first, since there is no
      // edge to resolve the community from and it does not depend on `kind`.
      if (req.body.choiceKey != null && String(req.body.choiceKey).trim() !== '') {
        return feedbackController._createChoiceComment(req, res);
      }

      if (!KINDS.has(kind)) return res.status(400).json({ error: 'Unknown feedback kind', code: 'invalid_kind' });
      // Phase 72e-2: new_child (branch) suggestions carry a nested node tree and
      // may target a page's parent edge or the community root list (edgeId null).
      if (kind === 'new_child') return feedbackController._createNewChild(req, res);

      const eid = parseInt(edgeId, 10);
      if (!eid || isNaN(eid)) return res.status(400).json({ error: 'edgeId is required' });

      const edge = await loadEdge(eid);
      if (!edge) return res.status(404).json({ error: 'Question not found' });
      if (edge.mode !== 'curated') {
        return res.status(403).json({ error: 'Feedback is only available in curated communities.', code: 'curated_only' });
      }
      if (edge.deleted_at) {
        return res.status(409).json({ error: 'This question has been removed; its feedback is archived.', code: 'archived' });
      }
      if (edge.is_hidden) {
        return res.status(400).json({ error: 'Cannot add feedback to a hidden question.' });
      }

      const rawComment = comment != null ? String(comment).trim() : '';
      if (rawComment.length > MAX_COMMENT) {
        return res.status(400).json({ error: `Comment is too long (max ${MAX_COMMENT} characters).`, code: 'comment_too_long' });
      }
      if (kind === 'general' && !rawComment) {
        return res.status(400).json({ error: 'A comment is required.', code: 'comment_required' });
      }

      const snapshot = { questionText: edge.concept_name };
      let resolvedLinkId = null;
      let resolvedTargetEdgeId = null;

      // edit_answer always targets an answer; Phase 87a lets a general comment name one
      // answer too ("About" on the card form, for every curated community). The link
      // must be on this edge either way.
      const wantsAnswerTarget = kind === 'edit_answer'
        || (kind === 'general' && targetLinkId != null && String(targetLinkId).trim() !== '');
      if (wantsAnswerTarget) {
        const lid = parseInt(targetLinkId, 10);
        if (!lid || isNaN(lid)) return res.status(400).json({ error: 'targetLinkId is required', code: 'target_required' });
        const linkRow = await pool.query(
          `SELECT id, url, title, comment, to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher
             FROM concept_links WHERE id = $1 AND edge_id = $2 AND legal_hold = false`,
          [lid, eid]
        );
        if (linkRow.rows.length === 0) {
          return res.status(400).json({ error: 'That answer is not on this question.', code: 'link_not_on_edge' });
        }
        const link = linkRow.rows[0];
        snapshot.answer = { title: link.title, url: link.url, comment: link.comment, publishedOn: link.published_on, publisher: link.publisher };
        resolvedLinkId = lid;
      }

      const prop = await buildProposal(kind, proposal, userId);
      if (!prop.ok) return res.status(prop.status).json({ error: prop.error, code: prop.code });

      // Phase 86b: a "paper that answers this" suggestion is pointless if the paper is
      // already an answer here (same trimmed address) — do not post it.
      if (kind === 'new_answer') {
        const dup = await pool.query(
          'SELECT 1 FROM concept_links WHERE edge_id = $1 AND legal_hold = false AND btrim(url) = btrim($2) LIMIT 1',
          [eid, prop.proposal.url]
        );
        if (dup.rows.length > 0) {
          return res.status(409).json({ error: 'This paper already answers this question.', code: 'already_answers' });
        }
      }

      const inserted = await pool.query(
        `INSERT INTO feedback_items
           (community_id, edge_id, kind, target_link_id, target_edge_id, proposal, snapshot, comment, author_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          edge.community_id, eid, kind, resolvedLinkId, resolvedTargetEdgeId,
          prop.proposal ? JSON.stringify(prop.proposal) : null,
          JSON.stringify(snapshot),
          rawComment || null,
          userId,
        ]
      );
      res.status(201).json({ message: 'Feedback posted', id: inserted.rows[0].id });
    } catch (error) {
      console.error('Error creating feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback (kind = new_child) — a branch suggestion: one or more
  // suggested questions (each optionally with an answer), nested to any depth
  // (cap 50 nodes), attached to a page's parent edge or the community root list.
  _createNewChild: async (req, res) => {
    try {
      const { edgeId, communityId, nodes, comment } = req.body;
      const userId = req.user.userId;

      let targetCommunityId;
      let parentEdgeId = null;
      let snapshot;

      const hasEdge = edgeId !== undefined && edgeId !== null && edgeId !== '';
      if (hasEdge) {
        const eid = parseInt(edgeId, 10);
        if (!eid || isNaN(eid)) return res.status(400).json({ error: 'Invalid edgeId' });
        const edge = await loadEdge(eid);
        if (!edge) return res.status(404).json({ error: 'Question not found' });
        if (edge.mode !== 'curated') {
          return res.status(403).json({ error: 'Feedback is only available in curated communities.', code: 'curated_only' });
        }
        if (edge.deleted_at) {
          return res.status(409).json({ error: 'This question has been removed; its feedback is archived.', code: 'archived' });
        }
        if (edge.is_hidden) {
          return res.status(400).json({ error: 'Cannot add feedback to a hidden question.' });
        }
        targetCommunityId = edge.community_id;
        parentEdgeId = eid;
        snapshot = { questionText: edge.concept_name };
      } else {
        const cid = parseInt(communityId, 10);
        if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
        const comm = await loadCommunity(cid);
        if (!comm) return res.status(404).json({ error: 'Community not found' });
        if (comm.mode !== 'curated') {
          return res.status(403).json({ error: 'Feedback is only available in curated communities.', code: 'curated_only' });
        }
        targetCommunityId = cid;
        parentEdgeId = null;
        snapshot = { questionText: 'community root' };
      }

      const rawComment = comment != null ? String(comment).trim() : '';
      if (rawComment.length > MAX_COMMENT) {
        return res.status(400).json({ error: `Comment is too long (max ${MAX_COMMENT} characters).`, code: 'comment_too_long' });
      }

      const valid = await validateSuggestedNodes(nodes, userId);
      if (!valid.ok) return res.status(valid.status).json({ error: valid.error, code: valid.code });

      const client = await pool.connect();
      let newId;
      try {
        await client.query('BEGIN');
        const inserted = await client.query(
          `INSERT INTO feedback_items (community_id, edge_id, kind, snapshot, comment, author_id)
           VALUES ($1, $2, 'new_child', $3, $4, $5) RETURNING id`,
          [targetCommunityId, parentEdgeId, JSON.stringify(snapshot), rawComment || null, userId]
        );
        newId = inserted.rows[0].id;
        await insertSuggestedNodes(client, newId, nodes, null);
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      res.status(201).json({ message: 'Suggestion posted', id: newId });
    } catch (error) {
      console.error('Error creating branch suggestion:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 87a: POST /api/feedback with { communityId, choiceKey, comment } — a
  // discussion comment on a choice (stored as a general item with choice_key, no edge).
  // The server sets the version from the choice's current version. 404 unknown_choice
  // when the choice has no current version.
  _createChoiceComment: async (req, res) => {
    try {
      const userId = req.user.userId;
      const cid = parseInt(req.body.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
      const choiceKey = String(req.body.choiceKey).trim();
      const comm = await loadCommunity(cid);
      if (!comm) return res.status(404).json({ error: 'Community not found' });
      if (comm.mode !== 'curated') {
        return res.status(403).json({ error: 'Choices only exist in curated communities.', code: 'curated_only' });
      }

      const cur = await pool.query(
        `SELECT version, question, here, result FROM community_choice_versions
          WHERE community_id = $1 AND choice_key = $2 AND ended_at IS NULL`,
        [cid, choiceKey]
      );
      if (cur.rows.length === 0) {
        return res.status(404).json({ error: 'That choice is not part of this graph.', code: 'unknown_choice' });
      }
      const v = cur.rows[0];

      const rawComment = req.body.comment != null ? String(req.body.comment).trim() : '';
      if (!rawComment) return res.status(400).json({ error: 'A comment is required.', code: 'comment_required' });
      if (rawComment.length > MAX_COMMENT) return res.status(400).json({ error: `Comment is too long (max ${MAX_COMMENT} characters).`, code: 'comment_too_long' });

      // snapshot keeps what was on screen when written: the choice's question, what was
      // done then, and what had come out by then (so "When this was written" can show
      // an out-of-date number).
      const snapshot = { questionText: v.question, here: v.here, result: v.result };
      const inserted = await pool.query(
        `INSERT INTO feedback_items (community_id, edge_id, kind, choice_key, choice_version, snapshot, comment, author_id)
         VALUES ($1, NULL, 'general', $2, $3, $4, $5, $6) RETURNING id`,
        [cid, choiceKey, v.version, JSON.stringify(snapshot), rawComment, userId]
      );
      res.status(201).json({ message: 'Comment posted', id: inserted.rows[0].id });
    } catch (error) {
      console.error('Error creating choice comment:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/feedback/choice?communityId=&key= — the discussion of one choice
  // (guest-readable). Same item shape as the card read, plus each item's choiceVersion;
  // the panel groups current-version comments above earlier-version ones.
  getChoiceFeedback: async (req, res) => {
    try {
      const cid = parseInt(req.query.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
      const choiceKey = req.query.key != null ? String(req.query.key).trim() : '';
      if (!choiceKey) return res.status(400).json({ error: 'key is required' });
      const comm = await loadCommunity(cid);
      if (!comm) return res.status(404).json({ error: 'Community not found' });

      const userId = req.user ? req.user.userId : -1;
      const isCommunityOwner = req.user ? await communityAccess.isOwner(cid, userId) : false;
      const canModerate = req.user ? (isSiteAdmin(userId) || isCommunityOwner) : false;

      // The choice's versions (for headings and the "is it archived" check).
      const vrows = (await pool.query(
        `SELECT version, question, here, result,
                to_char(ended_at, 'YYYY-MM-DD') AS ended_at
           FROM community_choice_versions
          WHERE community_id = $1 AND choice_key = $2
          ORDER BY version`,
        [cid, choiceKey]
      )).rows;
      const current = vrows.find((r) => r.ended_at === null) || null;
      const archived = !current; // the choice is no longer in the graph

      const itemsResult = await pool.query(
        `SELECT fi.id, fi.kind, fi.target_link_id, fi.target_edge_id, fi.proposal, fi.snapshot,
                fi.comment, fi.status, fi.is_hidden, fi.applied_at, fi.choice_version, fi.author_id,
                fi.created_at, fi.updated_at,
                u.username AS author_username, u.orcid_id AS author_orcid_id,
                (SELECT COUNT(*) FROM feedback_votes fv WHERE fv.feedback_id = fi.id)::int AS vote_count,
                ($2 <> -1 AND EXISTS (SELECT 1 FROM feedback_votes fv WHERE fv.feedback_id = fi.id AND fv.user_id = $2)) AS user_voted
           FROM feedback_items fi
           LEFT JOIN users u ON u.id = fi.author_id
          WHERE fi.community_id = $1 AND fi.choice_key = $3 ${canModerate ? '' : 'AND fi.is_hidden = false'}`,
        [cid, userId, choiceKey]
      );
      const itemIds = itemsResult.rows.map((r) => r.id);
      const repliesByItem = await loadRepliesByItem(itemIds);
      const items = shapeItems(itemsResult.rows, { repliesByItem, userId, canModerate, archived });
      // Carry the choice and the version each comment belongs to (shapeItems does not
      // know about them).
      const versionById = new Map(itemsResult.rows.map((r) => [r.id, r.choice_version]));
      // Phase 87b: can this choice be changed on the page? (Its current change.kind is
      // one of words/number/date/list/pick.) The inbox decision note reads it.
      const sheetRow = (await pool.query('SELECT choices_sheet FROM communities WHERE id = $1', [cid])).rows[0];
      const choiceChangeable = communityChoices.changeableKeys(sheetRow && sheetRow.choices_sheet).has(choiceKey);
      for (const it of items) { it.choiceKey = choiceKey; it.choiceVersion = versionById.get(it.id) || null; it.choiceChangeable = choiceChangeable; }

      res.json({
        communityId: cid,
        choiceKey,
        choiceQuestion: current ? current.question : (vrows.length ? vrows[vrows.length - 1].question : null),
        currentVersion: current ? current.version : null,
        archived,
        canModerate,
        isOwner: isCommunityOwner,
        versions: vrows.map((r) => ({ version: r.version, here: r.here, result: r.result, until: r.ended_at })),
        items,
      });
    } catch (error) {
      console.error('Error fetching choice feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/feedback/page?communityId=&parentEdgeId= — new_child (branch)
  // suggestions for one page (a question's own edge) or the community root list
  // (parentEdgeId omitted). Guest-readable. Same shape/sort as the card read,
  // plus each item's nested nodes.
  getPageFeedback: async (req, res) => {
    try {
      const cid = parseInt(req.query.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
      const comm = await loadCommunity(cid);
      if (!comm) return res.status(404).json({ error: 'Community not found' });

      const hasParent = req.query.parentEdgeId !== undefined && req.query.parentEdgeId !== '' && req.query.parentEdgeId !== 'null';
      let parentEdgeId = null;
      let archived = false;
      if (hasParent) {
        parentEdgeId = parseInt(req.query.parentEdgeId, 10);
        if (!parentEdgeId || isNaN(parentEdgeId)) return res.status(400).json({ error: 'Invalid parentEdgeId' });
        const edge = await loadEdge(parentEdgeId);
        if (!edge) return res.status(404).json({ error: 'Question not found' });
        archived = !!edge.deleted_at;
      }

      const userId = req.user ? req.user.userId : -1;
      const isCommunityOwner = req.user ? await communityAccess.isOwner(cid, userId) : false;
      const canModerate = req.user ? (isSiteAdmin(userId) || isCommunityOwner) : false;

      // $1 = userId, $2 = communityId, $3 = parentEdgeId (only bound when present,
      // so Postgres never has to type an unused NULL parameter on the root list).
      const where = hasParent
        ? 'fi.edge_id = $3 AND fi.community_id = $2'
        : 'fi.edge_id IS NULL AND fi.community_id = $2';
      const params = hasParent ? [userId, cid, parentEdgeId] : [userId, cid];
      const itemsResult = await pool.query(
        `SELECT fi.id, fi.kind, fi.target_link_id, fi.target_edge_id, fi.proposal, fi.snapshot,
                fi.comment, fi.status, fi.is_hidden, fi.applied_at, fi.author_id, fi.created_at, fi.updated_at,
                u.username AS author_username, u.orcid_id AS author_orcid_id,
                (SELECT COUNT(*) FROM feedback_votes fv WHERE fv.feedback_id = fi.id)::int AS vote_count,
                ($1 <> -1 AND EXISTS (SELECT 1 FROM feedback_votes fv WHERE fv.feedback_id = fi.id AND fv.user_id = $1)) AS user_voted
           FROM feedback_items fi
           LEFT JOIN users u ON u.id = fi.author_id
          WHERE ${where} AND fi.kind = 'new_child' ${canModerate ? '' : 'AND fi.is_hidden = false'}`,
        params
      );

      const itemIds = itemsResult.rows.map((r) => r.id);
      const repliesByItem = await loadRepliesByItem(itemIds);
      const nodesByItem = await loadSuggestedNodesByItem(itemIds);
      // Redact snapshots for a legally-removed parent question / referenced answer.
      for (const row of itemsResult.rows) { row.edge_id = hasParent ? parentEdgeId : null; row.community_id = cid; }
      await redactRemovedSnapshots(itemsResult.rows);
      const items = shapeItems(itemsResult.rows, { repliesByItem, nodesByItem, userId, canModerate, archived });

      // Phase 86b: the plan for a branch suggestion needs its suggested-question tree.
      for (const row of itemsResult.rows) if (row.kind === 'new_child') row._nodes = nodesByItem.get(row.id) || [];
      // Phase 86a/86b: owner `decision` on open items (branch suggestions and papers
      // now plan to Accept).
      const decisions = archived ? new Map() : await decisionsForOwner(itemsResult.rows, isCommunityOwner);
      for (const item of items) if (decisions.has(item.id)) item.decision = decisions.get(item.id);

      res.json({
        communityId: cid,
        communityMode: comm.mode,
        parentEdgeId: hasParent ? parentEdgeId : null,
        archived,
        canModerate,
        isOwner: isCommunityOwner,
        items,
      });
    } catch (error) {
      console.error('Error fetching page feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/feedback/inbox?communityId=&status= — owners only. Every feedback
  // item in the community (all kinds), newest first, with per-status counts and a
  // navigation target so the overlay can open the item's card/page panel. The
  // status filter accepts open/incorporated/declined/archived; archived is
  // computed from the target edge's deleted_at, not stored.
  getInbox: async (req, res) => {
    try {
      const cid = parseInt(req.query.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
      const userId = req.user.userId;
      if (!(await communityAccess.isOwner(cid, userId))) {
        return res.status(403).json({ error: 'Only community owners can view the feedback inbox.', code: 'curated_owner_only' });
      }

      const statusFilter = req.query.status;
      const result = await pool.query(
        `SELECT fi.id, fi.kind, fi.edge_id, fi.target_link_id, fi.proposal, fi.snapshot, fi.comment, fi.status, fi.is_hidden, fi.applied_at,
                fi.choice_key, fi.choice_version, fi.author_id, fi.created_at, fi.updated_at,
                u.username AS author_username, u.orcid_id AS author_orcid_id,
                e.graph_path, e.child_id, e.deleted_at,
                (fi.choice_key IS NOT NULL AND EXISTS (
                   SELECT 1 FROM community_choice_versions v
                    WHERE v.community_id = fi.community_id AND v.choice_key = fi.choice_key AND v.ended_at IS NULL
                )) AS choice_live,
                (SELECT COUNT(*) FROM feedback_votes fv WHERE fv.feedback_id = fi.id)::int AS vote_count
           FROM feedback_items fi
           LEFT JOIN users u ON u.id = fi.author_id
           LEFT JOIN edges e ON e.id = fi.edge_id
          WHERE fi.community_id = $1
          ORDER BY fi.created_at DESC`,
        [cid]
      );

      // Security sweep (item 5): the inbox lists every item, including those on a
      // legally-removed question — redact their snapshot and proposal text (not the
      // stored row). Also flags row._removed so no decision leaks (Phase 86a).
      await redactRemovedSnapshots(result.rows);

      // Phase 87b: which choices can be changed on the page (current change.kind is
      // words/number/date/list/pick), so the decision note reads "open the choice and
      // press Change" rather than "change the choice in your file".
      const sheetRow = (await pool.query('SELECT choices_sheet FROM communities WHERE id = $1', [cid])).rows[0];
      const changeableChoiceKeys = communityChoices.changeableKeys(sheetRow && sheetRow.choices_sheet);

      // Phase 86a: the inbox is where owners decide, so it carries the suggested
      // questions (new_child) and the accept `decision` for open items. The inbox is
      // owners-only (checked above), so decisions are always computed here.
      const newChildIds = result.rows.filter((r) => r.kind === 'new_child' && !r.deleted_at).map((r) => r.id);
      const nodesByItem = await loadSuggestedNodesByItem(newChildIds);
      const decisions = new Map();
      const openForDecision = result.rows.filter((r) => r.status === 'open' && !r._removed
        && (r.choice_key != null ? r.choice_live : !r.deleted_at));
      // Phase 86b: the plan needs each row's community and (for a branch) its tree.
      for (const row of openForDecision) { row.community_id = cid; if (row.kind === 'new_child') row._nodes = nodesByItem.get(row.id) || []; }
      if (openForDecision.length) {
        const plans = await feedbackPlan.planDecisions(openForDecision);
        for (const r of openForDecision) if (plans.has(r.id)) decisions.set(r.id, plans.get(r.id));
      }

      const counts = { open: 0, incorporated: 0, declined: 0, archived: 0, total: 0 };
      const all = result.rows.map((row) => {
        // Phase 87a: a choice comment is archived when its choice is no longer in the
        // graph (no current version). Otherwise archived = the target question deleted;
        // root-list items (edge_id null, new_child) are never archived.
        const isChoice = row.choice_key != null;
        const archived = isChoice ? !row.choice_live : !!row.deleted_at;
        const bucket = archived ? 'archived' : row.status;
        if (counts[bucket] !== undefined) counts[bucket] += 1;
        counts.total += 1;

        // Navigation target: card items open their parent page's card panel; new_child
        // items open the page panel (the question's own page, or the root list); choice
        // comments open the "How this graph is made" page at that choice.
        const gp = Array.isArray(row.graph_path) ? row.graph_path : [];
        let nav;
        if (isChoice) {
          nav = { kind: 'choice', choiceKey: row.choice_key };
        } else if (row.kind === 'new_child') {
          if (row.edge_id == null) {
            nav = { kind: 'page', conceptId: null, path: [], parentEdgeId: null };
          } else {
            nav = { kind: 'page', conceptId: row.child_id, path: gp, parentEdgeId: row.edge_id };
          }
        } else if (row.edge_id == null) {
          nav = null;
        } else if (gp.length === 0) {
          nav = { kind: 'card', conceptId: null, path: [], cardEdgeId: row.edge_id };
        } else {
          nav = { kind: 'card', conceptId: gp[gp.length - 1], path: gp.slice(0, -1), cardEdgeId: row.edge_id };
        }

        return {
          id: row.id,
          kind: row.kind,
          snapshot: row.snapshot,
          proposal: row.proposal,
          comment: row.comment,
          status: row.status,
          applied: !!row.applied_at,
          archived,
          isHidden: row.is_hidden,
          author: authorOf(row),
          voteCount: row.vote_count,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          nav,
          // Phase 87a: a choice comment carries its key and the choice's question (from
          // the snapshot) so the inbox can show "On a choice" and "Open the choice".
          ...(isChoice ? { choiceKey: row.choice_key, choiceQuestion: (row.snapshot && row.snapshot.questionText) || null, choiceChangeable: changeableChoiceKeys.has(row.choice_key) } : {}),
          ...(row.kind === 'new_child' ? { nodes: nodesByItem.get(row.id) || [] } : {}),
          ...(decisions.has(row.id) ? { decision: decisions.get(row.id) } : {}),
        };
      });

      let items = all;
      if (statusFilter === 'archived') items = all.filter((i) => i.archived);
      else if (STATUSES.has(statusFilter)) items = all.filter((i) => !i.archived && i.status === statusFilter);

      res.json({ communityId: cid, counts, items });
    } catch (error) {
      console.error('Error fetching feedback inbox:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // GET /api/feedback/contributions?communityId= (Phase 77, owners only). The
  // questions and answers added by CONTRIBUTORS (not owners), newest first, each
  // with the contributor, date and a card nav target. Visible items only (not
  // hidden, not soft-deleted; legal-held answers excluded). Capped at 300 rows.
  getContributions: async (req, res) => {
    try {
      const cid = parseInt(req.query.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });
      const userId = req.user.userId;
      if (!(await communityAccess.isOwner(cid, userId))) {
        return res.status(403).json({ error: 'Only community owners can view contributions.', code: 'curated_owner_only' });
      }
      const CAP = 300;

      // "Contributor" = has a community_contributors row AND is not an owner.
      const notOwner = `NOT EXISTS (SELECT 1 FROM community_owners co
                          WHERE co.community_id = c.community_id AND co.user_id = cc.user_id)`;

      const questions = await pool.query(
        `SELECT e.id AS edge_id, e.graph_path, e.child_id, e.created_at,
                c.name AS question_name, cc.user_id AS contributor_id, u.username AS contributor_username
           FROM edges e
           JOIN concepts c ON c.id = e.child_id
           JOIN community_contributors cc ON cc.community_id = c.community_id AND cc.user_id = e.created_by
           LEFT JOIN users u ON u.id = cc.user_id
          WHERE c.community_id = $1
            AND e.is_hidden = false AND e.deleted_at IS NULL
            AND ${notOwner}
          ORDER BY e.created_at DESC
          LIMIT ${CAP}`,
        [cid]
      );

      const answers = await pool.query(
        `SELECT cl.id AS link_id, cl.title, cl.url, cl.created_at, cl.edge_id,
                e.graph_path, e.child_id, c.name AS question_name,
                cc.user_id AS contributor_id, u.username AS contributor_username
           FROM concept_links cl
           JOIN edges e ON e.id = cl.edge_id
           JOIN concepts c ON c.id = e.child_id
           JOIN community_contributors cc ON cc.community_id = c.community_id AND cc.user_id = cl.added_by
           LEFT JOIN users u ON u.id = cc.user_id
          WHERE c.community_id = $1
            AND e.is_hidden = false AND e.deleted_at IS NULL AND cl.legal_hold = false
            AND ${notOwner}
          ORDER BY cl.created_at DESC
          LIMIT ${CAP}`,
        [cid]
      );

      // Card nav target for an edge (mirrors getInbox's card nav).
      const cardNav = (gp, edgeId) => {
        const path = Array.isArray(gp) ? gp : [];
        if (path.length === 0) return { kind: 'card', conceptId: null, path: [], cardEdgeId: edgeId };
        return { kind: 'card', conceptId: path[path.length - 1], path: path.slice(0, -1), cardEdgeId: edgeId };
      };

      const items = [];
      for (const r of questions.rows) {
        items.push({
          type: 'question',
          id: `q-${r.edge_id}`,
          edgeId: r.edge_id,
          questionName: r.question_name,
          contributor: { userId: r.contributor_id, username: r.contributor_username },
          createdAt: r.created_at,
          nav: cardNav(r.graph_path, r.edge_id),
        });
      }
      for (const r of answers.rows) {
        items.push({
          type: 'answer',
          id: `a-${r.link_id}`,
          linkId: r.link_id,
          edgeId: r.edge_id,
          title: r.title,
          url: r.url,
          questionName: r.question_name,
          contributor: { userId: r.contributor_id, username: r.contributor_username },
          createdAt: r.created_at,
          nav: cardNav(r.graph_path, r.edge_id),
        });
      }
      // Newest first across both kinds.
      items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      const truncated = questions.rows.length >= CAP || answers.rows.length >= CAP;

      res.json({ communityId: cid, items: items.slice(0, CAP), truncated });
    } catch (error) {
      console.error('Error fetching contributions:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/edit — author edits their own item while unlocked.
  editFeedback: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const { comment, proposal, nodes } = req.body;

      const r = await pool.query('SELECT * FROM feedback_items WHERE id = $1', [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });
      const item = r.rows[0];
      if (item.author_id !== userId) return res.status(403).json({ error: 'Only the author can edit this.' });

      const gate = await feedbackController._itemEditGuards(item);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      // Phase 72e-2: editing a new_child suggestion may replace its node tree and
      // comment together (one transaction: delete old nodes, re-insert).
      if (item.kind === 'new_child' && nodes !== undefined) {
        const valid = await validateSuggestedNodes(nodes, userId);
        if (!valid.ok) return res.status(valid.status).json({ error: valid.error, code: valid.code });
        let newComment;
        if (comment !== undefined) {
          const c = String(comment).trim();
          if (c.length > MAX_COMMENT) return res.status(400).json({ error: `Comment is too long (max ${MAX_COMMENT} characters).`, code: 'comment_too_long' });
          newComment = c || null;
        }
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('DELETE FROM feedback_suggested_nodes WHERE feedback_id = $1', [id]);
          await insertSuggestedNodes(client, id, nodes, null);
          if (comment !== undefined) {
            await client.query('UPDATE feedback_items SET comment = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newComment, id]);
          } else {
            await client.query('UPDATE feedback_items SET updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id]);
          }
          await client.query('COMMIT');
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
        return res.json({ message: 'Feedback updated' });
      }

      const sets = [];
      const vals = [];
      let i = 1;
      if (comment !== undefined) {
        const c = String(comment).trim();
        if (c.length > MAX_COMMENT) return res.status(400).json({ error: `Comment is too long (max ${MAX_COMMENT} characters).`, code: 'comment_too_long' });
        if (item.kind === 'general' && !c) return res.status(400).json({ error: 'A comment is required.', code: 'comment_required' });
        sets.push(`comment = $${i++}`); vals.push(c || null);
      }
      if (proposal !== undefined && (item.kind === 'edit_question' || item.kind === 'edit_answer' || item.kind === 'new_answer')) {
        const prop = await buildProposal(item.kind, proposal, userId);
        if (!prop.ok) return res.status(prop.status).json({ error: prop.error, code: prop.code });
        sets.push(`proposal = $${i++}`); vals.push(prop.proposal ? JSON.stringify(prop.proposal) : null);
      }
      if (sets.length === 0) return res.status(400).json({ error: 'Nothing to update.' });
      sets.push('updated_at = CURRENT_TIMESTAMP');
      vals.push(id);
      await pool.query(`UPDATE feedback_items SET ${sets.join(', ')} WHERE id = $${i}`, vals);
      res.json({ message: 'Feedback updated' });
    } catch (error) {
      console.error('Error editing feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/delete — author hard-deletes their own item (self
  // authored) while unlocked. Replies and votes cascade.
  deleteFeedback: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const r = await pool.query('SELECT * FROM feedback_items WHERE id = $1', [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });
      const item = r.rows[0];
      if (item.author_id !== userId) return res.status(403).json({ error: 'Only the author can delete this.' });
      const gate = await feedbackController._itemEditGuards(item);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      await pool.query('DELETE FROM feedback_items WHERE id = $1', [id]);
      res.json({ message: 'Feedback deleted' });
    } catch (error) {
      console.error('Error deleting feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/replies — any logged-in user. is_owner_reply is set
  // server-side from the author's ownership at post time.
  addReply: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const body = req.body.body != null ? String(req.body.body).trim() : '';
      if (!body) return res.status(400).json({ error: 'A reply is required.', code: 'body_required' });
      if (body.length > MAX_COMMENT) return res.status(400).json({ error: `Reply is too long (max ${MAX_COMMENT} characters).`, code: 'body_too_long' });

      const r = await pool.query('SELECT id, community_id, edge_id FROM feedback_items WHERE id = $1', [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });
      const item = r.rows[0];

      // Archived (target edge deleted) blocks replies too.
      const gate = await feedbackController._writeGuards(item);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const isOwnerReply = await communityAccess.isOwner(item.community_id, userId);
      const inserted = await pool.query(
        `INSERT INTO feedback_replies (feedback_id, author_id, is_owner_reply, body)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [id, userId, isOwnerReply, body]
      );
      res.status(201).json({ message: 'Reply posted', id: inserted.rows[0].id });
    } catch (error) {
      console.error('Error adding reply:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/replies/:replyId/edit — author edits their reply while
  // unlocked (no later owner reply, item still open, not archived).
  editReply: async (req, res) => {
    try {
      const replyId = parseInt(req.params.replyId, 10);
      if (!replyId || isNaN(replyId)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const body = req.body.body != null ? String(req.body.body).trim() : '';
      if (!body) return res.status(400).json({ error: 'A reply is required.', code: 'body_required' });
      if (body.length > MAX_COMMENT) return res.status(400).json({ error: `Reply is too long (max ${MAX_COMMENT} characters).`, code: 'body_too_long' });

      const r = await pool.query('SELECT * FROM feedback_replies WHERE id = $1', [replyId]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Reply not found' });
      const reply = r.rows[0];
      if (reply.author_id !== userId) return res.status(403).json({ error: 'Only the author can edit this.' });

      const itemRow = await pool.query('SELECT * FROM feedback_items WHERE id = $1', [reply.feedback_id]);
      const item = itemRow.rows[0];
      const gate = await feedbackController._replyWriteGuards(item, reply);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      await pool.query('UPDATE feedback_replies SET body = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [body, replyId]);
      res.json({ message: 'Reply updated' });
    } catch (error) {
      console.error('Error editing reply:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/replies/:replyId/delete — author deletes their reply while unlocked.
  deleteReply: async (req, res) => {
    try {
      const replyId = parseInt(req.params.replyId, 10);
      if (!replyId || isNaN(replyId)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const r = await pool.query('SELECT * FROM feedback_replies WHERE id = $1', [replyId]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Reply not found' });
      const reply = r.rows[0];
      if (reply.author_id !== userId) return res.status(403).json({ error: 'Only the author can delete this.' });
      const itemRow = await pool.query('SELECT * FROM feedback_items WHERE id = $1', [reply.feedback_id]);
      const item = itemRow.rows[0];
      const gate = await feedbackController._replyWriteGuards(item, reply);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      await pool.query('DELETE FROM feedback_replies WHERE id = $1', [replyId]);
      res.json({ message: 'Reply deleted' });
    } catch (error) {
      console.error('Error deleting reply:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/vote — toggle one upvote per user per item.
  voteFeedback: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const r = await pool.query('SELECT id, edge_id FROM feedback_items WHERE id = $1', [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });

      const gate = await feedbackController._writeGuards(r.rows[0]);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const existing = await pool.query('SELECT 1 FROM feedback_votes WHERE feedback_id = $1 AND user_id = $2', [id, userId]);
      let voted;
      if (existing.rows.length > 0) {
        await pool.query('DELETE FROM feedback_votes WHERE feedback_id = $1 AND user_id = $2', [id, userId]);
        voted = false;
      } else {
        await pool.query('INSERT INTO feedback_votes (feedback_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, userId]);
        voted = true;
      }
      const count = await pool.query('SELECT COUNT(*)::int AS c FROM feedback_votes WHERE feedback_id = $1', [id]);
      res.json({ voted, voteCount: count.rows[0].c });
    } catch (error) {
      console.error('Error voting on feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/status — owners only. Optional reply posted as an owner
  // reply in the same transaction.
  setStatus: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const { status, reply } = req.body;
      if (!STATUSES.has(status)) return res.status(400).json({ error: 'Invalid status', code: 'invalid_status' });

      const r = await pool.query('SELECT id, community_id, edge_id FROM feedback_items WHERE id = $1', [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });
      const item = r.rows[0];
      if (!(await communityAccess.isOwner(item.community_id, userId))) {
        return res.status(403).json({ error: 'Only community owners can set a status.', code: 'curated_owner_only' });
      }
      const gate = await feedbackController._writeGuards(item);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const replyBody = reply != null ? String(reply).trim() : '';
      if (replyBody.length > MAX_COMMENT) return res.status(400).json({ error: `Reply is too long (max ${MAX_COMMENT} characters).`, code: 'body_too_long' });

      // Connect the client only for the transaction, after all guards have passed,
      // so the early returns above never touch (and double-release) a pooled client.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          'UPDATE feedback_items SET status = $1, status_by = $2, status_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $3',
          [status, userId, id]
        );
        if (replyBody) {
          await client.query(
            'INSERT INTO feedback_replies (feedback_id, author_id, is_owner_reply, body) VALUES ($1, $2, true, $3)',
            [id, userId, replyBody]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      res.json({ message: 'Status updated' });
    } catch (error) {
      console.error('Error setting feedback status:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/accept — Phase 86a. Owners only. Applies the change a
  // rewording or answer-change suggestion proposes (exactly what the owner saw), in
  // one transaction, records it in the change history with action 'accept_feedback',
  // sets the status to incorporated with applied_at/applied_batch_id, and posts the
  // optional reply. Comments and new questions use "Mark incorporated" instead.
  // Body: { seen, affirmed?, reply? }. `seen` holds the "Now" values the owner saw;
  // if the live text has moved on, nothing is written (409 changed_meanwhile).
  acceptFeedback: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const { seen, affirmed, reply, filled } = req.body;

      const r = await pool.query(
        `SELECT fi.id, fi.community_id, fi.edge_id, fi.kind, fi.target_link_id,
                fi.proposal, fi.snapshot, fi.status, fi.is_hidden,
                e.child_id, e.graph_path, e.attribute_id, e.deleted_at
           FROM feedback_items fi
           LEFT JOIN edges e ON e.id = fi.edge_id
          WHERE fi.id = $1`,
        [id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });
      const item = r.rows[0];

      // Owners only — not contributors, not the site admin.
      if (!(await communityAccess.isOwner(item.community_id, userId))) {
        return res.status(403).json({ error: 'Only community owners can accept a suggestion.', code: 'curated_owner_only' });
      }
      const ADDS = item.kind === 'new_answer' || item.kind === 'new_child';
      if (item.kind !== 'edit_question' && item.kind !== 'edit_answer' && !ADDS) {
        return res.status(400).json({ error: 'There is no change Orca can apply for this suggestion.', code: 'nothing_to_apply' });
      }
      if (item.edge_id != null && item.deleted_at) {
        return res.status(409).json({ error: 'This question has been removed; its feedback is archived.', code: 'archived' });
      }
      if (item.is_hidden) return res.status(409).json({ error: 'This suggestion is hidden. Show it again before accepting.', code: 'hidden' });
      if (item.status !== 'open') return res.status(409).json({ error: 'This suggestion is not open.', code: 'not_open' });

      // Phase 86b: a branch suggestion needs its suggested-question tree for the plan
      // and the add.
      let suggestedNodes = [];
      if (item.kind === 'new_child') {
        suggestedNodes = (await loadSuggestedNodesByItem([id])).get(id) || [];
        item._nodes = suggestedNodes;
      }

      // Plan — the same code the reads use.
      const plans = await feedbackPlan.planDecisions([item]);
      const plan = plans.get(item.id);
      if (plan && plan.blocked) {
        return res.status(409).json({ error: plan.blocked.message, code: plan.blocked.code });
      }
      if (!plan || plan.action !== 'accept') {
        // Two owners at the same moment: the other one's change is already in, so say so.
        const again = await pool.query('SELECT status FROM feedback_items WHERE id = $1', [id]);
        if (!again.rows[0] || again.rows[0].status !== 'open') return res.status(409).json({ error: 'This suggestion is not open.', code: 'not_open' });
        return res.status(400).json({ error: 'There is nothing to apply.', code: 'nothing_to_apply' });
      }
      if (plan.needsAffirm && !(affirmed === true || affirmed === 'true')) {
        return res.status(400).json({ error: 'Please affirm the URL before accepting.', code: 'affirm_required' });
      }

      // Safe Browsing on a new address, outside the transaction.
      let newUrl = null;
      if (item.kind === 'edit_answer' && plan.changes.some((c) => c.field === 'url')) {
        newUrl = String(item.proposal.url).trim();
        const sb = await safeBrowsing.checkUrl(newUrl);
        if (!sb.safe) {
          const urlHash = crypto.createHash('sha256').update(newUrl.toLowerCase()).digest('hex');
          await pool.query(
            `INSERT INTO safe_browsing_rejections (attempted_by_user_id, url_hash, threat_types, source)
             VALUES ($1, $2, $3, $4)`,
            [userId, urlHash, sb.threats, 'feedback']
          );
          return res.status(403).json({ error: 'This URL was flagged by Google Safe Browsing and cannot be posted.', code: 'unsafe_url' });
        }
      }

      // Phase 86b: resolve the answers an add would create (new_answer: one; new_child:
      // every node with an answer url), filling in what the owner supplied, checking
      // what is missing, and doing Safe Browsing + the title fetch once per address,
      // all before the transaction.
      let answerEntries = [];
      const filledObj = (filled && typeof filled === 'object') ? filled : {};
      if (item.kind === 'new_answer') {
        const p = item.proposal || {};
        answerEntries.push({ key: 'answer', nodeId: null, url: String(p.url).trim(), comment: (p.comment != null && String(p.comment).trim()) ? String(p.comment).trim() : null, title: p.title || null, publishedOn: p.publishedOn || null, publisher: p.publisher || null });
      } else if (item.kind === 'new_child') {
        const flat = []; const f = (ns) => { for (const n of (ns || [])) { flat.push(n); f(n.children); } }; f(suggestedNodes);
        for (const n of flat) if (n.answer && n.answer.url) {
          answerEntries.push({ key: String(n.id), nodeId: n.id, url: String(n.answer.url).trim(), comment: (n.answer.comment != null && String(n.answer.comment).trim()) ? String(n.answer.comment).trim() : null, title: n.answer.title || null, publishedOn: n.answer.publishedOn || null, publisher: n.answer.publisher || null });
      }
      }
      if (ADDS) {
        // Apply the owner's filled-in values.
        for (const a of answerEntries) {
          const fv = filledObj[a.key] || {};
          if (!a.publishedOn && fv.publishedOn != null && String(fv.publishedOn).trim() !== '') {
            const v = validatePublishedOn(String(fv.publishedOn).trim());
            if (!v.ok) return res.status(400).json({ error: v.error, code: 'invalid_published_on' });
            a.publishedOn = v.value;
          }
          if (!a.publisher && fv.publisher != null && String(fv.publisher).trim() !== '') {
            const s = String(fv.publisher).trim();
            if (s.length > 200) return res.status(400).json({ error: 'Publication venue is too long (max 200 characters).', code: 'publisher_too_long' });
            a.publisher = s;
          }
          if (!a.title && fv.title != null && String(fv.title).trim() !== '') a.title = String(fv.title).trim().substring(0, 255);
        }
        // What the plan said is still required (an answer being added needs a date and
        // a venue). A missing title is fetched below, not asked for.
        const missing = [];
        for (const need of (plan.needs || [])) {
          const key = need.nodeId == null ? 'answer' : String(need.nodeId);
          const a = answerEntries.find((x) => x.key === key);
          for (const field of need.fields) if (!a || !a[field]) missing.push({ key, field });
        }
        if (missing.length) return res.status(400).json({ error: 'Some answers still need a publication date and venue.', code: 'fields_missing', missing });

        // Safe Browsing, each address once.
        const urls = [...new Set(answerEntries.map((a) => a.url))];
        if (urls.length) {
          const unsafe = await safeBrowsing.checkUrls(urls);
          const bad = urls.find((u) => unsafe.has(u));
          if (bad) {
            const urlHash = crypto.createHash('sha256').update(bad.toLowerCase()).digest('hex');
            await pool.query(`INSERT INTO safe_browsing_rejections (attempted_by_user_id, url_hash, threat_types, source) VALUES ($1, $2, $3, $4)`, [userId, urlHash, [], 'feedback']);
            return res.status(403).json({ error: 'A paper address was flagged by Google Safe Browsing and cannot be posted.', code: 'unsafe_url' });
          }
        }
        // Title fetch (once per address) for answers with no title.
        const titleByUrl = new Map();
        for (const a of answerEntries) {
          if (a.title) continue;
          if (!titleByUrl.has(a.url)) titleByUrl.set(a.url, (await fetchOgTitle(a.url)) || null);
          a.title = titleByUrl.get(a.url) || a.url.substring(0, 255);
        }
      }

      const replyBody = reply != null ? String(reply).trim() : '';
      if (replyBody.length > MAX_COMMENT) return res.status(400).json({ error: `Reply is too long (max ${MAX_COMMENT} characters).`, code: 'body_too_long' });

      const seenObj = seen && typeof seen === 'object' ? seen : {};
      const conceptId = item.child_id;
      const rootList = item.kind === 'new_child' && item.edge_id == null;
      let renamed = null;
      const added = { questions: 0, answers: 0 };

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Lock the item to serialize two owners (one wins; the other sees not_open).
        const locked = await client.query('SELECT status, is_hidden FROM feedback_items WHERE id = $1 FOR UPDATE', [id]);
        if (locked.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Feedback not found' }); }
        if (locked.rows[0].is_hidden) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This suggestion is hidden.', code: 'hidden' }); }
        if (locked.rows[0].status !== 'open') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This suggestion is not open.', code: 'not_open' }); }

        let batchId = null;

        if (item.kind === 'new_answer' || item.kind === 'new_child') {
          // One accept_feedback batch covers every question and answer added.
          const rec = changeHistory.startBatch(client, { communityId: item.community_id, userId, source: 'user', action: 'accept_feedback' });
          if (item.kind === 'new_answer') {
            const a = answerEntries[0];
            // Re-check the paper was not added meanwhile (no second copy).
            const present = await client.query('SELECT 1 FROM concept_links WHERE edge_id = $1 AND legal_hold = false AND btrim(url) = btrim($2) LIMIT 1', [item.edge_id, a.url]);
            if (present.rows.length) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This paper was added a moment ago, so nothing was accepted.', code: 'changed_meanwhile' }); }
            await applyEdits.applyAddAnswer(client, rec, { edgeId: item.edge_id, isCurated: true, userId, url: a.url, title: a.title, comment: a.comment, publishedOn: a.publishedOn, publisher: a.publisher });
            added.answers = 1;
          } else {
            // Branch of questions. attribute: the parent graph's (page) or 'question'
            // (root list).
            let attributeId = item.attribute_id;
            if (attributeId == null) {
              const attr = await client.query("SELECT id FROM attributes WHERE name = 'question'");
              attributeId = attr.rows[0] ? attr.rows[0].id : null;
            }
            const base = item.edge_id == null
              ? { parentId: null, graphPath: [] }
              : { parentId: item.child_id, graphPath: [...(item.graph_path || []), item.child_id] };
            const answerFor = (nodeId) => answerEntries.find((x) => x.nodeId === nodeId) || null;
            try {
              await addSuggestedTree(client, rec, { nodes: suggestedNodes, placement: base, communityId: item.community_id, attributeId, userId, answerFor, counts: added });
            } catch (blockErr) {
              if (blockErr && typeof blockErr.code === 'string') {
                await client.query('ROLLBACK');
                const msg = blockErr.code === 'exists_elsewhere' ? 'A suggested question is already in the graph under another question.'
                  : blockErr.code === 'legal_hold' ? 'This is held for legal reasons.'
                  : blockErr.code === 'suggested_twice' ? 'A question is suggested twice.'
                  : 'The graph changed since this was suggested, so nothing was accepted.';
                return res.status(409).json({ error: msg, code: blockErr.code === 'conflict' ? 'changed_meanwhile' : blockErr.code });
              }
              throw blockErr;
            }
          }
          batchId = await rec.flush();
        } else if (item.kind === 'edit_question') {
          const newName = String(item.proposal.name).trim();
          // Seen check: the live wording must match what the owner saw.
          const liveNameRow = await client.query('SELECT name, legal_hold, community_id FROM concepts WHERE id = $1 FOR UPDATE', [conceptId]);
          if (liveNameRow.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Question not found' }); }
          const liveName = liveNameRow.rows[0].name;
          if (Object.prototype.hasOwnProperty.call(seenObj, 'name') && (seenObj.name == null ? '' : String(seenObj.name)) !== (liveName == null ? '' : liveName)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'The question changed since this was suggested.', code: 'changed_meanwhile' });
          }
          // Re-check the name clash inside the transaction (a clash could appear after the plan).
          const clash = await client.query(
            'SELECT id FROM concepts WHERE community_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3',
            [item.community_id, newName, conceptId]
          );
          if (clash.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Another question in this community already has this name.', code: 'name_taken', conceptId: clash.rows[0].id });
          }
          const result = await applyEdits.applyRename(client, { conceptId, communityId: item.community_id, newName, userId, action: 'accept_feedback' });
          if (!result.ok) { await client.query('ROLLBACK'); return res.status(result.status).json({ error: result.error, code: result.code }); }
          batchId = result.batchId;
          renamed = { conceptId, name: result.after };
        } else {
          // edit_answer: seen check against the locked answer, then apply only the
          // reader-changed fields that still differ from the live answer.
          const liveRow = await client.query(
            `SELECT edge_id, url, title, comment, legal_hold,
                    to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher
               FROM concept_links WHERE id = $1 FOR UPDATE`,
            [item.target_link_id]
          );
          if (liveRow.rows.length === 0) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This answer has been removed since.', code: 'answer_removed' }); }
          const live = liveRow.rows[0];
          if (live.legal_hold) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This is held for legal reasons.', code: 'legal_hold' }); }
          // Seen check across the shown "Now" fields.
          const liveMap = { url: live.url, title: live.title, comment: live.comment, publishedOn: live.published_on, publisher: live.publisher };
          for (const k of ['url', 'title', 'comment', 'publishedOn', 'publisher']) {
            if (!Object.prototype.hasOwnProperty.call(seenObj, k)) continue;
            const seenVal = seenObj[k] == null ? '' : String(seenObj[k]);
            const liveVal = liveMap[k] == null ? '' : String(liveMap[k]);
            if (seenVal !== liveVal) {
              await client.query('ROLLBACK');
              return res.status(409).json({ error: 'The answer changed since this was suggested.', code: 'changed_meanwhile' });
            }
          }
          // Apply only the reader-changed fields (plan.changes), resolved as editWebLink does.
          const prop = item.proposal || {};
          const provided = {};
          for (const c of plan.changes) {
            if (c.field === 'url') provided.url = newUrl != null ? newUrl : String(prop.url).trim();
            else if (c.field === 'title') provided.title = String(prop.title).trim().substring(0, 255);
            else if (c.field === 'comment') provided.comment = prop.comment != null && String(prop.comment).trim() ? String(prop.comment).trim() : null;
            else if (c.field === 'publishedOn') provided.publishedOn = String(prop.publishedOn).trim();
            else if (c.field === 'publisher') provided.publisher = String(prop.publisher).trim();
          }
          const result = await applyEdits.applyAnswerEdit(client, { linkId: item.target_link_id, communityId: item.community_id, userId, action: 'accept_feedback', provided });
          if (!result.ok) { await client.query('ROLLBACK'); return res.status(result.status).json({ error: result.error, code: result.code }); }
          batchId = result.batchId;
        }

        // Mark incorporated, stamp applied_*, post the optional owner reply.
        await client.query(
          `UPDATE feedback_items
              SET status = 'incorporated', status_by = $2, status_at = CURRENT_TIMESTAMP,
                  applied_at = CURRENT_TIMESTAMP, applied_batch_id = $3, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1`,
          [id, userId, batchId]
        );
        if (replyBody) {
          await client.query(
            'INSERT INTO feedback_replies (feedback_id, author_id, is_owner_reply, body) VALUES ($1, $2, true, $3)',
            [id, userId, replyBody]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      res.json({ message: 'Accepted', kind: item.kind, conceptId, renamed, rootList, added });
    } catch (error) {
      console.error('Error accepting feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/:id/hide — owners (and the site admin) hide/unhide an item.
  hideFeedback: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!id || isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const hidden = req.body.hidden === true || req.body.hidden === 'true';
      const r = await pool.query('SELECT id, community_id, edge_id FROM feedback_items WHERE id = $1', [id]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Feedback not found' });
      const item = r.rows[0];
      if (!isSiteAdmin(userId) && !(await communityAccess.isOwner(item.community_id, userId))) {
        return res.status(403).json({ error: 'Only community owners can hide feedback.', code: 'curated_owner_only' });
      }
      const gate = await feedbackController._writeGuards(item);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      await pool.query('UPDATE feedback_items SET is_hidden = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [hidden, id]);
      res.json({ message: hidden ? 'Feedback hidden' : 'Feedback shown' });
    } catch (error) {
      console.error('Error hiding feedback:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/feedback/replies/:replyId/hide — owners (and site admin) hide/unhide a reply.
  hideReply: async (req, res) => {
    try {
      const replyId = parseInt(req.params.replyId, 10);
      if (!replyId || isNaN(replyId)) return res.status(400).json({ error: 'Invalid id' });
      const userId = req.user.userId;
      const hidden = req.body.hidden === true || req.body.hidden === 'true';
      const r = await pool.query('SELECT * FROM feedback_replies WHERE id = $1', [replyId]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Reply not found' });
      const reply = r.rows[0];
      const itemRow = await pool.query('SELECT id, community_id, edge_id FROM feedback_items WHERE id = $1', [reply.feedback_id]);
      const item = itemRow.rows[0];
      if (!isSiteAdmin(userId) && !(await communityAccess.isOwner(item.community_id, userId))) {
        return res.status(403).json({ error: 'Only community owners can hide feedback.', code: 'curated_owner_only' });
      }
      const gate = await feedbackController._writeGuards(item);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      await pool.query('UPDATE feedback_replies SET is_hidden = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [hidden, replyId]);
      res.json({ message: hidden ? 'Reply hidden' : 'Reply shown' });
    } catch (error) {
      console.error('Error hiding reply:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Archived guard: reject when the target edge has been soft-deleted. Used by the
  // writes that stay allowed while a thread is locked (reply, vote, status, hide).
  // Returns { ok } or { ok:false, status, code, error }.
  _writeGuards: async (item) => {
    if (item.edge_id != null) {
      const e = await pool.query('SELECT deleted_at FROM edges WHERE id = $1', [item.edge_id]);
      if (e.rows.length > 0 && e.rows[0].deleted_at) {
        return { ok: false, status: 409, code: 'archived', error: 'This question has been removed; its feedback is archived.' };
      }
      return { ok: true };
    }
    // Phase 87a: no edge — a root-list branch suggestion (never archived) or a choice
    // comment (archived when its choice is no longer in the graph). Re-read the item's
    // choice_key, since several callers pass only { id, community_id, edge_id }.
    const r = await pool.query('SELECT choice_key, community_id FROM feedback_items WHERE id = $1', [item.id]);
    const row = r.rows[0];
    if (row && row.choice_key != null) {
      const v = await pool.query(
        'SELECT 1 FROM community_choice_versions WHERE community_id = $1 AND choice_key = $2 AND ended_at IS NULL LIMIT 1',
        [row.community_id, row.choice_key]
      );
      if (v.rows.length === 0) {
        return { ok: false, status: 409, code: 'archived', error: 'This choice is no longer in the graph; its comments are archived.' };
      }
    }
    return { ok: true };
  },

  // Item edit/delete guard: archived, then the lock rule — the status is no longer
  // open, or an owner reply exists in the thread.
  _itemEditGuards: async (item) => {
    const archived = await feedbackController._writeGuards(item);
    if (!archived.ok) return archived;
    if (item.status !== 'open') {
      return { ok: false, status: 409, code: 'locked', error: 'This thread is locked.' };
    }
    const ownerReply = await pool.query(
      'SELECT 1 FROM feedback_replies WHERE feedback_id = $1 AND is_owner_reply = true LIMIT 1',
      [item.id]
    );
    if (ownerReply.rows.length > 0) {
      return { ok: false, status: 409, code: 'locked', error: 'This thread is locked.' };
    }
    return { ok: true };
  },

  // Reply edit/delete guard: archived, then the lock rule — the status is no longer
  // open, or an owner reply was posted after this reply.
  _replyWriteGuards: async (item, reply) => {
    const archived = await feedbackController._writeGuards(item);
    if (!archived.ok) return archived;
    if (item.status !== 'open') {
      return { ok: false, status: 409, code: 'locked', error: 'This thread is locked.' };
    }
    const later = await pool.query(
      'SELECT 1 FROM feedback_replies WHERE feedback_id = $1 AND is_owner_reply = true AND created_at > $2 LIMIT 1',
      [reply.feedback_id, reply.created_at]
    );
    if (later.rows.length > 0) {
      return { ok: false, status: 409, code: 'locked', error: 'This reply can no longer be edited.' };
    }
    return { ok: true };
  },
};

module.exports = feedbackController;
