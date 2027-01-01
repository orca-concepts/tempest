// Phase 79a: the change-digest engine. Given a curated community and a period
// [from, to), buildDigest returns everything the weekly "What changed" page shows:
// counts, rule-picked highlights, additions grouped by goal, and edits — computed by
// REPLAYING change_events into two states and diffing them (PHASE_79_WHAT_CHANGED.md).
//
// Principles baked in here:
//   - Net changes, not a log: added-then-removed, moved-and-moved-back and
//     reworded-twice resolve themselves because we diff two states.
//   - baseline/copy batches are the starting point, never changes (always folded
//     into both states).
//   - The page never shows anything not visible in the graph today: every output is
//     joined to the live tables and dropped if the question/answer (or an ancestor)
//     is now deleted, hidden or legally held. Legally-held events are still replayed
//     (so the state stays correct) but their text is never emitted.
//
// Nothing here assumes seven days — the email digests (later) reuse buildDigest for a
// day or a single batch. No usernames, user ids or batch ids are ever output.

const RECENT_DAYS = 60;            // a paper is "recent" if published within 60 days before `from`
const DISPUTE_LABEL = 'dispute';   // tag value label (case-insensitive, any group) marking a disagreement
const MOST_NEW_WORK_STEP = 0.6;    // step into a child goal while it holds >= 60% of the additions
const CACHE_MAX = 200;
// Phase 80c: the simpler email/page highlight list. At most 8 entries, each with one
// of the six change icons.
const TOP_CHANGES_MAX = 8;

const key = (arr) => (arr || []).join(',');
const startsWith = (p, fp) => p.length >= fp.length && fp.every((v, i) => p[i] === v);
const ymd = (d) => d.toISOString().slice(0, 10);

// The single definition of "an edge is self-visible" (not hidden, not deleted, not
// legally held, and its concept not legally held). loadLive and isEdgeVisible both
// use it, so there is one rule, not two. The row must carry is_hidden, deleted_at,
// legal_hold and concept_legal.
const selfVisible = (e) => !e.is_hidden && e.deleted_at == null && !e.legal_hold && !e.concept_legal;

// ── Replay ───────────────────────────────────────────────────────────────────
// Replay change_events (id-ordered) into a state keyed by edge id. Each node holds
// the question's place (path = concept ids root-to-this inclusive), wording, tags,
// raised-by and answers (keyed by link id). `opts.until` (Date | null): include only
// events created before it, PLUS every baseline/copy event regardless (they are the
// starting point). null includes everything. This is the ONE replay implementation —
// phase78a-test.js's replay check calls it too.
function replay(events, { until = null } = {}) {
  const st = new Map(); // edgeId -> { conceptId, path, text, tags, raisedBy, answers: Map(linkId -> {...}) }
  for (const e of events) {
    const include = until == null
      ? true
      : (e.source === 'baseline' || e.source === 'copy' || new Date(e.created_at) < until);
    if (!include) continue;
    const a = e.after || {};
    const b = e.before || {};
    switch (e.kind) {
      case 'question_added':
        st.set(e.edge_id, { conceptId: e.concept_id, path: (e.path || []).slice(), text: a.text, tags: a.tags || [], raisedBy: a.raisedBy || [], answers: new Map() });
        break;
      case 'question_restored': {
        const answers = new Map();
        for (const an of (a.answers || [])) answers.set(an.linkId, { url: an.url, title: an.title, comment: an.comment, publishedOn: an.publishedOn, publisher: an.publisher, tags: an.tags || [] });
        st.set(e.edge_id, { conceptId: e.concept_id, path: (e.path || []).slice(), text: a.text, tags: a.tags || [], raisedBy: a.raisedBy || [], answers });
        break;
      }
      case 'question_reworded':
        if (st.has(e.edge_id)) st.get(e.edge_id).text = a.text;
        break;
      case 'question_moved': {
        const beforePath = b.path || [], afterPath = a.path || [];
        if (st.has(e.edge_id)) st.get(e.edge_id).path = afterPath.slice();
        for (const de of (b.affectedEdgeIds || [])) {
          if (st.has(de)) { const p = st.get(de).path; st.get(de).path = [...afterPath, ...p.slice(beforePath.length)]; }
        }
        break;
      }
      case 'question_removed':
        st.delete(e.edge_id);
        for (const de of (b.affectedEdgeIds || [])) st.delete(de);
        break;
      case 'answer_added':
        if (st.has(e.edge_id)) st.get(e.edge_id).answers.set(e.link_id, { url: a.url, title: a.title, comment: a.comment, publishedOn: a.publishedOn, publisher: a.publisher, tags: a.tags || [] });
        break;
      case 'answer_edited': {
        const n = st.get(e.edge_id);
        // Phase 81a: an erase marks the payload with "erased": true — a bookkeeping
        // flag, not an answer field. Skip it so it never lands in the answer object.
        if (n && n.answers.has(e.link_id)) { const an = n.answers.get(e.link_id); for (const k of Object.keys(a)) { if (k === 'erased') continue; an[k] = a[k]; } }
        break;
      }
      case 'answer_removed': {
        const n = st.get(e.edge_id); if (n) n.answers.delete(e.link_id);
        break;
      }
      case 'question_tags_changed':
        if (st.has(e.edge_id)) st.get(e.edge_id).tags = a.tags || [];
        break;
      case 'answer_tags_changed': {
        const n = st.get(e.edge_id); if (n && n.answers.has(e.link_id)) n.answers.get(e.link_id).tags = a.tags || [];
        break;
      }
      case 'raised_by_changed':
        if (st.has(e.edge_id)) st.get(e.edge_id).raisedBy = a.raisedBy || [];
        break;
      // tag_definitions_changed: community-level; no per-question state.
    }
  }
  return st;
}

async function loadEvents(client, communityId) {
  const r = await client.query(
    `SELECT ce.id, ce.kind, ce.concept_id, ce.edge_id, ce.link_id, ce.path,
            ce.before, ce.after, ce.created_at, ce.legal_removal_id, ce.reason, ce.new_angle, ce.cause, cb.source
       FROM change_events ce
       JOIN change_batches cb ON cb.id = ce.batch_id
      WHERE ce.community_id = $1
      ORDER BY ce.id`,
    [communityId]
  );
  return r.rows;
}

// Live tables → what is visible NOW (the join from step 4). An edge is visible when
// it is not hidden/deleted/legal-held, its concept is not legal-held, and every
// ancestor edge on its path is likewise visible. A link is visible when it still
// exists, is not legal-held, and sits on a visible edge.
async function loadLive(client, communityId) {
  const edgesRes = await client.query(
    `SELECT e.id, e.child_id, e.graph_path, e.is_hidden, e.deleted_at, e.legal_hold,
            c.legal_hold AS concept_legal, c.name
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1`,
    [communityId]
  );
  const byFullPath = new Map(); // key(fullPath) -> edge row
  for (const e of edgesRes.rows) {
    e.fullPath = [...(e.graph_path || []), e.child_id];
    byFullPath.set(key(e.fullPath), e);
  }
  const memo = new Map();
  const visible = (e) => {
    if (memo.has(e.id)) return memo.get(e.id);
    memo.set(e.id, false); // guard (no cycles, but safe)
    let ok = selfVisible(e);
    if (ok && (e.graph_path || []).length > 0) {
      const parent = byFullPath.get(key(e.graph_path));
      ok = !!parent && visible(parent);
    }
    memo.set(e.id, ok);
    return ok;
  };
  const visibleEdgeIds = new Set();
  const edgeInfo = new Map();       // edgeId -> { path, conceptId, name }
  const fullPathToEdge = new Map(); // key(fullPath) -> edgeId  (visible only)
  for (const e of edgesRes.rows) {
    if (visible(e)) {
      visibleEdgeIds.add(e.id);
      edgeInfo.set(e.id, { path: e.fullPath, conceptId: e.child_id, name: e.name });
      fullPathToEdge.set(key(e.fullPath), e.id);
    }
  }

  const linksRes = await client.query(
    `SELECT cl.id, cl.edge_id, cl.url, cl.title, cl.comment,
            to_char(cl.published_on, 'YYYY-MM-DD') AS published_on, cl.publisher, cl.legal_hold
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1`,
    [communityId]
  );
  const liveLink = new Map(); // linkId -> {...} (visible answers only)
  for (const l of linksRes.rows) {
    if (!l.legal_hold && visibleEdgeIds.has(l.edge_id)) {
      liveLink.set(l.id, { edgeId: l.edge_id, url: l.url, title: l.title, comment: l.comment, publishedOn: l.published_on, publisher: l.publisher });
    }
  }
  const tagsRes = await client.query(
    `SELECT lt.link_id, g.name AS grp, v.label AS val
       FROM link_tags lt
       JOIN tag_values v ON v.id = lt.value_id
       JOIN tag_groups g ON g.id = v.group_id
       JOIN concept_links cl ON cl.id = lt.link_id
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1
      ORDER BY g.position, g.id, v.position, v.id`,
    [communityId]
  );
  const linkTags = new Map(); // linkId -> [{group,value}]
  for (const t of tagsRes.rows) {
    if (!linkTags.has(t.link_id)) linkTags.set(t.link_id, []);
    linkTags.get(t.link_id).push({ group: t.grp, value: t.val });
  }
  return { visibleEdgeIds, edgeInfo, fullPathToEdge, liveLink, linkTags };
}

// Visibility of ONE edge, without loading the whole community. Uses the same rule as
// loadLive (selfVisible plus every ancestor edge on the path self-visible). Returns
// null if the edge does not exist, else { visible, communityId, conceptId, name,
// graphPath } where graphPath is root-to-parent (for the /concept link). One query:
// the edge and its ancestor chain (self + the edge at each path prefix) are fetched
// together; the edge is visible only when every one of them is present and
// self-visible (a missing ancestor means not visible, matching loadLive).
async function isEdgeVisible(client, edgeId) {
  const base = await client.query(
    `SELECT e.child_id, e.graph_path, c.community_id, c.name
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE e.id = $1`,
    [edgeId]
  );
  if (base.rows.length === 0) return null;
  const { child_id: conceptId, graph_path: graphPathRaw, community_id: communityId, name } = base.rows[0];
  const graphPath = graphPathRaw || [];
  const fullPath = [...graphPath, conceptId];
  // (child, graph_path) of the edge itself and every ancestor edge on the path.
  const pairs = [];
  for (let j = 1; j <= fullPath.length; j++) {
    pairs.push({ child: fullPath[j - 1], gp: fullPath.slice(0, j - 1) });
  }
  const valuesSql = pairs.map((_, i) => `($${2 * i + 1}::int, $${2 * i + 2}::int[])`).join(', ');
  const params = pairs.flatMap((p) => [p.child, '{' + p.gp.join(',') + '}']);
  const chain = await client.query(
    `SELECT e.is_hidden, e.deleted_at, e.legal_hold, c.legal_hold AS concept_legal
       FROM (VALUES ${valuesSql}) AS w(child, gp)
       JOIN edges e ON e.child_id = w.child AND e.graph_path = w.gp
       JOIN concepts c ON c.id = e.child_id`,
    params
  );
  const visible = chain.rows.length === pairs.length && chain.rows.every(selfVisible);
  return { visible, communityId, conceptId, name, graphPath };
}

// Phase 81a: the legal/visibility flags of an edge's whole chain (the edge itself and
// every ancestor edge on its path, with their concepts). isEdgeVisible returns only a
// boolean; erasing needs to tell apart three invisible cases — held by a legal removal
// above it, soft-deleted, or hidden for another reason. Same chain query as
// isEdgeVisible. Returns null if the edge does not exist.
async function edgeChainFlags(client, edgeId) {
  const base = await client.query('SELECT child_id, graph_path FROM edges WHERE id = $1', [edgeId]);
  if (base.rows.length === 0) return null;
  const graphPath = base.rows[0].graph_path || [];
  const fullPath = [...graphPath, base.rows[0].child_id];
  const pairs = [];
  for (let j = 1; j <= fullPath.length; j++) pairs.push({ child: fullPath[j - 1], gp: fullPath.slice(0, j - 1) });
  const valuesSql = pairs.map((_, i) => `($${2 * i + 1}::int, $${2 * i + 2}::int[])`).join(', ');
  const params = pairs.flatMap((p) => [p.child, '{' + p.gp.join(',') + '}']);
  const chain = await client.query(
    `SELECT e.is_hidden, e.deleted_at, e.legal_hold, c.legal_hold AS concept_legal
       FROM (VALUES ${valuesSql}) AS w(child, gp)
       JOIN edges e ON e.child_id = w.child AND e.graph_path = w.gp
       JOIN concepts c ON c.id = e.child_id`,
    params
  );
  const exists = chain.rows.length === pairs.length;
  return {
    exists,
    visible: exists && chain.rows.every(selfVisible),
    anyLegalHold: chain.rows.some((r) => r.legal_hold || r.concept_legal),
    anyDeleted: chain.rows.some((r) => r.deleted_at != null),
    anyHidden: chain.rows.some((r) => r.is_hidden),
  };
}

const linkHasDispute = (linkTags, linkId) =>
  (linkTags.get(linkId) || []).some((t) => (t.value || '').toLowerCase() === DISPUTE_LABEL);

// The /concept link target for a question: its concept id + root-to-parent ids.
const questionLink = (livePath) => ({ conceptId: livePath[livePath.length - 1], path: livePath.slice(0, -1) });

// Restrict a replay state to what is visible now; answers to links visible now.
function effectiveState(state, visibleEdgeIds, liveLink) {
  const eff = new Map();
  for (const [eid, node] of state) {
    if (!visibleEdgeIds.has(eid)) continue;
    const answers = new Map();
    for (const [lid, ans] of node.answers) if (liveLink.has(lid)) answers.set(lid, ans);
    eff.set(eid, { path: node.path, answers });
  }
  return eff;
}

// The set of edges that are "answered" (self or a visible descendant has an answer),
// computed over an effective state.
function answeredSet(eff) {
  const pathToEdge = new Map();
  for (const [eid, n] of eff) pathToEdge.set(key(n.path), eid);
  const answered = new Set();
  for (const [, n] of eff) {
    if (n.answers.size === 0) continue;
    for (let k = 1; k <= n.path.length; k++) {
      const anc = pathToEdge.get(key(n.path.slice(0, k)));
      if (anc !== undefined) answered.add(anc);
    }
  }
  return answered;
}

const answerFields = (ans) => ({ url: ans.url, title: ans.title, comment: ans.comment ?? null, publishedOn: ans.publishedOn ?? null, publisher: ans.publisher ?? null });
const FIELD_LABEL = { url: 'link', title: 'title', comment: 'comment', publishedOn: 'date', publisher: '"Published in"' };

function sortedTags(tags) { return JSON.stringify((tags || []).map((t) => `${t.group}\u0000${t.value}`).sort()); }
function sameRaisedBy(a, b) {
  const norm = (x) => JSON.stringify((x || []).map((r) => `${r.url}\u0000${r.title || ''}`).sort());
  return norm(a) === norm(b);
}

// Phase 80c: the first sentence of an answer's comment, used as a highlight's
// "finding". It never changes the words. A sentence ends at . ? or ! followed by a
// space and a capital, digit or opening quote/bracket (or the end of the text), but
// not after a short list of abbreviations, "No." before a digit, or a single initial.
// If the first sentence is under 40 characters ("Yes."), the next one is added. Over
// 240 characters it is cut at a word boundary with "…".
const SENTENCE_ABBR = /(?:e\.g|i\.e|vs|et al|al|Fig|Eq|Sec|cf|approx)$/i;
function firstSentence(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const isEnd = (c) => c === '.' || c === '?' || c === '!';
  const endsAt = (i) => {
    if (!isEnd(s[i])) return false;
    if (i !== s.length - 1) {
      if (s[i + 1] !== ' ') return false;
      if (!/[A-Z0-9"'(\[]/.test(s[i + 2] || '')) return false;
    }
    if (s[i] === '.') {
      const before = s.slice(0, i);
      if (SENTENCE_ABBR.test(before)) return false;                                 // e.g. / i.e. / vs. / Fig. …
      if (/(?:^|\s)No$/.test(before) && /[0-9]/.test(s[i + 2] || '')) return false; // No. 5
      if (/(?:^|\s)[A-Za-z]$/.test(before)) return false;                           // a single initial, "J."
    }
    return true;
  };
  const nextEnd = (from) => { for (let i = from; i < s.length; i++) if (endsAt(i)) return i; return -1; };
  let end = nextEnd(0);
  if (end === -1) end = s.length - 1;           // no end found → the whole string
  let out = s.slice(0, end + 1);
  if (out.length < 40) {                         // "Yes." → add the next sentence
    const e2 = nextEnd(end + 1);
    out = e2 === -1 ? s : s.slice(0, e2 + 1);
  }
  if (out.length > 240) {
    const cut = out.slice(0, 240);
    const sp = cut.lastIndexOf(' ');
    out = (sp > 0 ? cut.slice(0, sp) : cut).replace(/[\s,;:]+$/, '') + '…';
  }
  return out;
}

// ── The digest ────────────────────────────────────────────────────────────────
const cache = new Map();

// The shape of a digest with nothing in it — used for a community with no changes in
// the period and for a scope that is not visible now. Kept in one place so every
// caller sees the same keys.
function emptyResult() {
  return {
    counts: { papers: { recent: 0, older: 0, undated: 0, total: 0 }, newQuestions: 0, newAnsweredQuestions: 0, newOpenQuestions: 0, newAnswersOnExisting: 0 },
    highlights: { mostNewWork: [], mostNewWorkMore: 0, disputes: [], disputesMore: 0, firstAnswers: [], firstAnswersMore: 0, newGoals: [], newGoalsMore: 0 },
    topChanges: [],
    topChangesAreAll: true,
    totals: { firstAnswers: 0, disagreements: 0, moved: 0, grouped: 0, intermediates: 0, newAngles: 0, reworded: 0, removed: 0, broughtBack: 0, movedBy: { new_work: 0, by_hand: 0, unknown: 0 }, groupedBy: { new_work: 0, by_hand: 0, unknown: 0 } },
    lists: { disagreements: [], firstAnswers: [], newAngles: [], newQuestions: { papers: [], other: [] }, grouped: [], moved: [], byParent: [] },
    groups: [],
    edits: { moved: [], reworded: [], editedAnswers: [], questionsRemoved: 0, answersRemoved: 0, questionsBroughtBack: 0, broughtBack: [], datesCorrected: 0, tagsOrRaisedByChanged: 0, newTagGroups: [] },
    // Phase 85c: moves and groupings whose cause is tidy_up, folded out of the above.
    tidied: { grouped: 0, intermediates: 0, moved: 0, lists: { grouped: [], moved: [] } },
    sinceRemoved: 0,
  };
}

// buildDigest(client, { communityId, from, to, scopeEdgeId? }).
//
// Phase 80b: the optional `scopeEdgeId` restricts the digest to one question and
// everything beneath it (for a per-question follow email). "Beneath" is judged on the
// live path for additions, rewordings and edited answers; a move counts when its old
// OR new place is at/beneath the scope; removals are counted when they were at/beneath
// the scope in the state at the start. "New to the community" for papers stays a
// community-wide test. A scope that is not visible now gives an empty digest.
// WITHOUT scopeEdgeId the result is byte-for-byte what Phase 79a produced (inScope is
// then a constant true and the "most new work" walk still starts at the root []).
async function buildDigest(client, { communityId, from, to, scopeEdgeId = null }) {
  // Cheap key inputs first, so a cache hit does not load every event.
  const head = await client.query(
    `SELECT COALESCE(MAX(id), 0) AS maxid,
            COUNT(*) FILTER (WHERE legal_removal_id IS NOT NULL) AS legalcnt
       FROM change_events WHERE community_id = $1`,
    [communityId]
  );
  const maxEventId = parseInt(head.rows[0].maxid, 10);
  const legalCount = parseInt(head.rows[0].legalcnt, 10);
  const cacheKey = `${communityId}|${from.toISOString()}|${to.toISOString()}|${scopeEdgeId == null ? '' : scopeEdgeId}|${maxEventId}|${legalCount}|${Math.floor(Date.now() / 60000)}`;
  if (cache.has(cacheKey)) {
    const v = cache.get(cacheKey);
    cache.delete(cacheKey); cache.set(cacheKey, v); // LRU bump
    return v;
  }

  const events = await loadEvents(client, communityId);
  const live = await loadLive(client, communityId);
  const { visibleEdgeIds, edgeInfo, fullPathToEdge, liveLink, linkTags } = live;

  // Scope setup. `scope` is the scope question's live full path (concept ids,
  // root-to-this inclusive); inScope(p) tests whether a full path is at or beneath it.
  // With no scope, inScope is always true, so every filter below is a no-op.
  if (scopeEdgeId != null && !visibleEdgeIds.has(scopeEdgeId)) {
    const empty = emptyResult();
    cache.set(cacheKey, empty);
    if (cache.size > CACHE_MAX) { const oldest = cache.keys().next().value; cache.delete(oldest); }
    return empty;
  }
  const scope = scopeEdgeId != null ? edgeInfo.get(scopeEdgeId).path : null;
  const inScope = (p) => scope == null || startsWith(p, scope);

  const stateFrom = replay(events, { until: from });
  const stateTo = replay(events, { until: to });

  // Path→edge-id maps for each state, so a question's PARENT edge at `from` and at
  // `to` can be compared by edge id (a move is a change of parent edge, not of path —
  // a descendant of a moved question keeps the same parent edge, so it is not a move).
  const fromEdgeByPath = new Map();
  for (const [eid, n] of stateFrom) fromEdgeByPath.set(key(n.path), eid);
  const toEdgeByPath = new Map();
  for (const [eid, n] of stateTo) toEdgeByPath.set(key(n.path), eid);

  // Per-edge event history, to tell a brand-new question from one brought back.
  const eventsByEdge = new Map();
  for (const e of events) {
    if (e.edge_id == null) continue;
    if (!eventsByEdge.has(e.edge_id)) eventsByEdge.set(e.edge_id, []);
    eventsByEdge.get(e.edge_id).push(e);
  }
  const existedBefore = (eid) => (eventsByEdge.get(eid) || []).some((e) => e.source === 'baseline' || e.source === 'copy' || new Date(e.created_at) < from);
  const inPeriod = (eid) => (eventsByEdge.get(eid) || []).filter((e) => new Date(e.created_at) >= from && new Date(e.created_at) < to);

  const effFrom = effectiveState(stateFrom, visibleEdgeIds, liveLink);
  const effTo = effectiveState(stateTo, visibleEdgeIds, liveLink);
  const answeredFrom = answeredSet(effFrom);
  const answeredTo = answeredSet(effTo);

  // ── Phase 85c: tag groups CREATED in the period ──
  // A tag group is new when a tag_definitions_changed event with no `before` falls in
  // the period and is not from a baseline/copy batch. Renames in the same period are
  // chained by name (both names belong to it; the last is shown); a group deleted in the
  // same period is dropped. Every name the group ever had goes into newGroupExcludeNames,
  // so a question/answer that only gained a tag from a new group is NOT counted as a tag
  // change (a new value in an OLDER group still is). The group is LISTED as one line only
  // when at least one question/answer that existed at the start carries it now — a
  // community that was just filled does not list its first tag groups.
  const newGroupExcludeNames = new Set();
  const trackedGroups = new Map(); // currentName -> { names:Set, appliesTo, finalName }
  for (const ev of events) {
    if (ev.kind !== 'tag_definitions_changed') continue;
    if (ev.source === 'baseline' || ev.source === 'copy') continue;
    const t = new Date(ev.created_at);
    if (!(t >= from && t < to)) continue;
    const before = ev.before, after = ev.after;
    if (!before) {
      if (after && after.group) {
        trackedGroups.set(after.group, { names: new Set([after.group]), appliesTo: after.appliesTo, finalName: after.group });
        newGroupExcludeNames.add(after.group);
      }
    } else if (trackedGroups.has(before.group)) {
      const g = trackedGroups.get(before.group);
      if (!after) { trackedGroups.delete(before.group); }      // deleted in the period
      else {
        if (after.group !== before.group) { trackedGroups.delete(before.group); g.finalName = after.group; trackedGroups.set(after.group, g); }
        g.appliesTo = after.appliesTo;                          // value added / appliesTo change
        g.names.add(after.group); newGroupExcludeNames.add(after.group);
      }
    }
  }
  const filterNewGroupTags = (tags) => (newGroupExcludeNames.size ? (tags || []).filter((t) => !newGroupExcludeNames.has(t.group)) : (tags || []));
  // Build the listed new tag groups (only those a pre-existing, visible, in-scope item
  // carries now). The count is the visible items carrying it at the end of the period.
  const newTagGroups = [];
  for (const g of trackedGroups.values()) {
    let qCount = 0, aCount = 0, preExisting = false;
    for (const [eid, node] of stateTo) {
      if (!visibleEdgeIds.has(eid)) continue;
      if (!inScope(edgeInfo.get(eid).path)) continue;
      const existedStart = stateFrom.has(eid);
      if ((node.tags || []).some((t) => g.names.has(t.group))) { qCount++; if (existedStart) preExisting = true; }
      for (const [lid, ans] of node.answers) {
        if (!liveLink.has(lid)) continue;
        if ((ans.tags || []).some((t) => g.names.has(t.group))) {
          aCount++;
          const fromNode = stateFrom.get(eid);
          if (fromNode && fromNode.answers.has(lid)) preExisting = true;
        }
      }
    }
    if (!preExisting) continue;
    const count = g.appliesTo === 'answer' ? aCount : g.appliesTo === 'both' ? qCount + aCount : qCount;
    newTagGroups.push({ name: g.finalName, appliesTo: g.appliesTo, count });
  }

  // ── Classify questions ──
  const addedQuestions = [];   // edge ids (visible, genuinely new)
  const broughtBackQuestions = []; // edge ids (restored, not freshly added)
  let questionsRemoved = 0;
  let sinceRemovedQuestions = 0;

  for (const [eid, node] of stateTo) {
    if (stateFrom.has(eid)) continue; // present in both → not an addition
    if (!visibleEdgeIds.has(eid)) { if (inScope(node.path)) sinceRemovedQuestions++; continue; }
    if (!inScope(edgeInfo.get(eid).path)) continue;
    const per = inPeriod(eid);
    const hadRestore = per.some((e) => e.kind === 'question_restored');
    const hadAdd = per.some((e) => e.kind === 'question_added');
    if (hadRestore && !hadAdd && existedBefore(eid)) broughtBackQuestions.push(eid);
    else addedQuestions.push(eid);
  }
  const questionsBroughtBack = broughtBackQuestions.length;
  for (const [eid, node] of stateFrom) {
    if (!stateTo.has(eid) && inScope(node.path)) questionsRemoved++;
  }
  const addedQuestionSet = new Set(addedQuestions);

  // ── Answers: new on existing, removed, edited ──
  const newAnswersOnExisting = []; // { edgeId, linkId }
  let answersRemoved = 0;
  let sinceRemovedAnswers = 0;
  const editedAnswers = []; // { edgeId, linkId, fields:[labels] }
  // Answers where nothing but the paper's date changed (an import that corrects dates
  // touches every answer of a paper). Counted once per paper and shown as one line, not
  // as edited answers: keyed by the paper's address, or the answer when it has none.
  const datesCorrected = new Set();
  for (const [eid, toNode] of stateTo) {
    const fromNode = stateFrom.get(eid);
    if (!fromNode) continue; // the whole question is new; its answers belong to it
    if (!visibleEdgeIds.has(eid)) continue;
    // Additions and edits are judged on the live place; a removal on the start place.
    const liveIn = inScope(edgeInfo.get(eid).path);
    const fromIn = inScope(fromNode.path);
    for (const [lid, ans] of toNode.answers) {
      if (!fromNode.answers.has(lid)) {
        if (!liveIn) continue;
        if (!liveLink.has(lid)) { sinceRemovedAnswers++; continue; }
        newAnswersOnExisting.push({ edgeId: eid, linkId: lid });
      } else if (liveLink.has(lid) && liveIn) {
        // present in both → edited? compare stored fields.
        const a0 = answerFields(fromNode.answers.get(lid));
        const a1 = answerFields(ans);
        const fields = Object.keys(FIELD_LABEL).filter((k) => a0[k] !== a1[k]);
        if (fields.length === 1 && fields[0] === 'publishedOn') datesCorrected.add((ans.url || '').trim() || `link-${lid}`);
        else if (fields.length) editedAnswers.push({ edgeId: eid, linkId: lid, fields: fields.map((k) => FIELD_LABEL[k]) });
      }
    }
    if (fromIn) {
      for (const [lid] of fromNode.answers) {
        if (!toNode.answers.has(lid)) answersRemoved++;
      }
    }
  }

  // Phase 82b helpers for the grouped/moved split. A question is "new in the period"
  // when it appears only in the end state. parentEdgeInTo gives a node's parent edge id
  // in the end state. reasonOf reads the stored reason off a change_event (NULL or the
  // erased '' count as none).
  const newInPeriod = (eid) => stateTo.has(eid) && !stateFrom.has(eid);
  const parentEdgeInTo = (eid) => { const n = stateTo.get(eid); if (!n || n.path.length <= 1) return null; return toEdgeByPath.get(key(n.path.slice(0, -1))) ?? null; };
  // A reason (or new_angle) on a legally-held event is never shown — same rule as the
  // event's text. (legal_removal_id is loaded alongside the event.)
  const reasonOf = (ev) => (ev && ev.legal_removal_id == null && typeof ev.reason === 'string' && ev.reason.length ? ev.reason : null);
  const latestReasonInPeriod = (eid, kinds) => {
    const per = inPeriod(eid).filter((ev) => kinds.includes(ev.kind));
    for (let i = per.length - 1; i >= 0; i--) { const r = reasonOf(per[i]); if (r) return r; }
    return null;
  };
  const addedReasonOf = (eid) => {
    const evs = (eventsByEdge.get(eid) || []).filter((ev) => ev.kind === 'question_added');
    for (let i = evs.length - 1; i >= 0; i--) { const r = reasonOf(evs[i]); if (r) return r; }
    return null;
  };
  // The reason stored on an intermediate question's added/restored event (82b).
  const groupReasonOf = (eid) => {
    const evs = (eventsByEdge.get(eid) || []).filter((ev) => ev.kind === 'question_added' || ev.kind === 'question_restored');
    for (let i = evs.length - 1; i >= 0; i--) { const r = reasonOf(evs[i]); if (r) return r; }
    return null;
  };

  // Phase 85c: the cause of one change event. A user batch is always `by_hand`
  // (whatever `cause` the event carries); an import event uses its stored `cause`
  // (new_work / tidy_up); anything else — an imported event with no cause — is
  // `unknown`. A legally-held event's cause is a count, not text, so it is read as
  // normal (the reason/new_angle suppression does not apply to it).
  const causeOf = (ev) => {
    if (!ev) return 'unknown';
    if (ev.source === 'user') return 'by_hand';
    if (ev.cause === 'new_work') return 'new_work';
    if (ev.cause === 'tidy_up') return 'tidy_up';
    return 'unknown';
  };
  // A moved question's cause: its LAST question_moved event in the period.
  const movedCauseOf = (eid) => {
    const per = inPeriod(eid).filter((ev) => ev.kind === 'question_moved');
    return per.length ? causeOf(per[per.length - 1]) : 'unknown';
  };
  // A grouped question's cause: the new question it now sits under (its intermediate),
  // by that intermediate's LAST question_added / question_restored event in the period.
  // Never the grouped question's own cause (a question placed long ago and now put
  // under a new one still carries the cause of its own placing).
  const groupedCauseCache = new Map();
  const causeForIntermediate = (I) => {
    if (groupedCauseCache.has(I)) return groupedCauseCache.get(I);
    const per = inPeriod(I).filter((ev) => ev.kind === 'question_added' || ev.kind === 'question_restored');
    const c = per.length ? causeOf(per[per.length - 1]) : 'unknown';
    groupedCauseCache.set(I, c);
    return c;
  };

  // ── Moved / grouped, reworded, tag/raised-by changed (present in both, visible) ──
  const moved = [];
  const groupedRecords = []; // { edgeId, oldParent, intermediate, chain:[new edge ids] }
  const reworded = [];
  let tagsOrRaisedByChanged = 0;
  for (const [eid, toNode] of stateTo) {
    const fromNode = stateFrom.get(eid);
    if (!fromNode || !visibleEdgeIds.has(eid)) continue;
    const info = edgeInfo.get(eid);
    const liveIn = inScope(info.path);
    // A move = the question's PARENT edge changed between the two states.
    const parentFrom = fromNode.path.length > 1 ? (fromEdgeByPath.get(key(fromNode.path.slice(0, -1))) ?? null) : null;
    const parentTo = toNode.path.length > 1 ? (toEdgeByPath.get(key(toNode.path.slice(0, -1))) ?? null) : null;
    // A move is in scope when its old OR its new place is at/beneath the scope.
    if (parentFrom !== parentTo && (inScope(fromNode.path) || inScope(toNode.path))) {
      // Phase 82b: grouped vs moved. Start at the new parent; while the current node was
      // itself new in the period, step up to its parent. Reaching the old parent that
      // way, after at least one step, means a new intermediate was inserted between the
      // question and its old parent — GROUPED. Anything else is a real MOVE. Edge ids
      // are compared in the end state.
      let cur = parentTo, steps = 0, grouped = false;
      const seen = new Set(); const chain = [];
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (cur === parentFrom && steps >= 1) { grouped = true; break; }
        if (cur == null || seen.has(cur)) break;
        seen.add(cur);
        if (!newInPeriod(cur)) break;
        chain.push(cur); // a new node between the question and its old parent
        cur = parentEdgeInTo(cur);
        steps++;
      }
      if (grouped) {
        groupedRecords.push({ edgeId: eid, oldParent: parentFrom, intermediate: parentTo, chain });
      } else {
        // Resolve the old/new goal names and the old goal's current visibility from the
        // PARENT EDGE ID, not the old path — so a goal that was itself moved later keeps
        // its name (not "a goal since removed").
        const oldVisibleNow = parentFrom != null && visibleEdgeIds.has(parentFrom);
        const toGoalInfo = parentTo != null ? (edgeInfo.get(parentTo) || null) : null;
        const toGoal = toGoalInfo ? toGoalInfo.name : null;
        // Phase 82b reason: the latest reason on this question's move events in the
        // period; else, if the new parent is itself new, fall back to the question's
        // own reason or the new parent's added reason.
        let mReason = latestReasonInPeriod(eid, ['question_moved']);
        if (!mReason && parentTo != null && newInPeriod(parentTo)) {
          mReason = latestReasonInPeriod(eid, ['question_added', 'question_restored', 'question_moved']) || addedReasonOf(parentTo);
        }
        moved.push({
          edgeId: eid, ...questionLink(info.path), questionText: info.name, reason: mReason,
          fromGoal: parentFrom == null ? null : (oldVisibleNow ? edgeInfo.get(parentFrom).name : null),
          fromGoalRemoved: parentFrom != null && !oldVisibleNow,
          toGoal,
          toGoalEdgeId: parentTo != null ? parentTo : null,
          toGoalConceptId: toGoalInfo ? toGoalInfo.conceptId : null,
          toGoalPath: toGoalInfo ? toGoalInfo.path.slice(0, -1) : null,
        });
      }
    }
    if (liveIn && fromNode.text !== toNode.text) {
      // Phase 81a: carry the live current name so a reader can show it when `to` was
      // erased to null ("earlier wording removed" handling in the page and email).
      reworded.push({ edgeId: eid, ...questionLink(info.path), from: fromNode.text, to: toNode.text, questionText: info.name });
    }
    // Phase 85c: a tag from a group CREATED this period is left out of the comparison,
    // so gaining such a tag is not counted as a change (that group is its own line).
    if (liveIn && (sortedTags(filterNewGroupTags(fromNode.tags)) !== sortedTags(filterNewGroupTags(toNode.tags)) || !sameRaisedBy(fromNode.raisedBy, toNode.raisedBy))) tagsOrRaisedByChanged++;
    // answer tag changes
    if (liveIn) {
      for (const [lid, ans] of toNode.answers) {
        const prev = fromNode.answers.get(lid);
        if (prev && liveLink.has(lid) && sortedTags(filterNewGroupTags(prev.tags)) !== sortedTags(filterNewGroupTags(ans.tags))) tagsOrRaisedByChanged++;
      }
    }
  }

  // ── Phase 85c: classify each move and grouping by cause, then fold the tidy_up ones
  // into `tidied` so they leave the counts, lists, "All changes", edits and highlights.
  // `intermediateSet` below still spans ALL groupedRecords (so answerless intermediates
  // from folded groupings are still kept out of "new questions"); only the shown sets
  // drive the counts and lists.
  for (const m of moved) m.cause = movedCauseOf(m.edgeId);
  for (const g of groupedRecords) g.cause = causeForIntermediate(g.intermediate);
  const movedShown = moved.filter((m) => m.cause !== 'tidy_up');
  const movedTidied = moved.filter((m) => m.cause === 'tidy_up');
  const groupedShown = groupedRecords.filter((g) => g.cause !== 'tidy_up');
  const groupedTidied = groupedRecords.filter((g) => g.cause === 'tidy_up');
  const countBy = (records, causeFn) => { const by = { new_work: 0, by_hand: 0, unknown: 0 }; for (const r of records) by[causeFn(r)] = (by[causeFn(r)] || 0) + 1; return by; };
  const movedBy = countBy(movedShown, (m) => m.cause);
  const groupedBy = countBy(groupedShown, (g) => g.cause);

  // ── Papers (distinct trimmed URLs new to the community) ──
  const urlsAtFrom = new Set();
  for (const [, n] of stateFrom) for (const [, ans] of n.answers) if (ans.url) urlsAtFrom.add(ans.url.trim());
  // new answers = on added questions + on existing questions
  const newAnswerEntries = []; // { edgeId, linkId }
  for (const eid of addedQuestions) {
    const node = stateTo.get(eid);
    for (const [lid] of node.answers) if (liveLink.has(lid)) newAnswerEntries.push({ edgeId: eid, linkId: lid });
  }
  for (const na of newAnswersOnExisting) newAnswerEntries.push(na);
  const paperDate = new Map(); // trimmed url -> newest publishedOn seen (or null)
  for (const { linkId } of newAnswerEntries) {
    const l = liveLink.get(linkId);
    if (!l || !l.url) continue;
    const u = l.url.trim();
    if (urlsAtFrom.has(u)) continue; // not new to the community
    const prev = paperDate.has(u) ? paperDate.get(u) : undefined;
    const d = l.publishedOn || null;
    if (prev === undefined) paperDate.set(u, d);
    else if (d && (!prev || d > prev)) paperDate.set(u, d);
  }
  const recentCutoff = ymd(new Date(from.getTime() - RECENT_DAYS * 86400000));
  let papersRecent = 0, papersOlder = 0, papersUndated = 0;
  for (const [, d] of paperDate) {
    if (!d) papersUndated++;
    else if (d >= recentCutoff) papersRecent++;
    else papersOlder++;
  }

  // ── Build the item/group structure for "All changes" ──
  const items = new Map(); // questionEdgeId -> item
  const makeItem = (eid, newPaperOnExisting) => {
    const info = edgeInfo.get(eid);
    const link = questionLink(info.path);
    return { edgeId: eid, conceptId: link.conceptId, path: link.path, livePath: info.path, questionText: info.name, isOpen: !answeredTo.has(eid), newPaperOnExisting, answers: [] };
  };
  const pushAnswer = (item, linkId) => {
    const l = liveLink.get(linkId);
    if (!l) return;
    item.answers.push({ linkId, comment: l.comment, title: l.title, url: l.url, publisher: l.publisher, publishedOn: l.publishedOn, dispute: linkHasDispute(linkTags, linkId) });
  };
  for (const eid of addedQuestions) {
    const item = makeItem(eid, false);
    const node = stateTo.get(eid);
    // Fix 4: an answer added with this new question but since removed (gone from the
    // live tables while the question stayed) is counted as sinceRemoved, not shown.
    for (const [lid] of node.answers) {
      if (liveLink.has(lid)) pushAnswer(item, lid);
      else sinceRemovedAnswers++;
    }
    items.set(eid, item);
  }
  for (const { edgeId, linkId } of newAnswersOnExisting) {
    let item = items.get(edgeId);
    if (!item) { item = makeItem(edgeId, true); items.set(edgeId, item); }
    pushAnswer(item, linkId);
  }

  // Group each item by its current parent goal.
  const groups = new Map(); // goalKey -> group
  const goalKeyFor = (livePath) => (livePath.length > 1 ? key(livePath.slice(0, -1)) : 'root');
  for (const item of items.values()) {
    const gk = goalKeyFor(item.livePath);
    if (!groups.has(gk)) {
      let goalEdgeId = null, goalConceptId = null, goalText = null, goalPath = [], parentGoalText = null;
      if (gk !== 'root') {
        const parentFull = item.livePath.slice(0, -1);
        goalEdgeId = fullPathToEdge.get(key(parentFull)) ?? null;
        const gInfo = goalEdgeId != null ? edgeInfo.get(goalEdgeId) : null;
        if (gInfo) { goalConceptId = gInfo.conceptId; goalText = gInfo.name; goalPath = gInfo.path.slice(0, -1); }
        const grandFull = parentFull.slice(0, -1);
        if (grandFull.length > 0) {
          const gpe = fullPathToEdge.get(key(grandFull));
          if (gpe != null) parentGoalText = edgeInfo.get(gpe).name;
        }
      }
      groups.set(gk, { key: gk, goalEdgeId, goalConceptId, goalText, goalPath, parentGoalText, items: [] });
    }
    groups.get(gk).items.push(item);
  }
  const groupList = [...groups.values()].map((g) => ({ ...g, itemCount: g.items.length }))
    .sort((a, b) => b.itemCount - a.itemCount || (a.goalText || '').localeCompare(b.goalText || ''));

  // Phase 82b: intermediate questions — new questions that EXISTING questions were
  // grouped under. An answerless intermediate is scaffolding for a grouping, counted
  // under Grouped, not as a new question.
  const intermediateSet = new Set();
  for (const g of groupedRecords) for (const c of g.chain) intermediateSet.add(c);
  // Phase 85c: distinct intermediates for the shown and the folded (tidied) groupings.
  const shownIntermediateSet = new Set();
  for (const g of groupedShown) for (const c of g.chain) shownIntermediateSet.add(c);
  const tidiedIntermediateSet = new Set();
  for (const g of groupedTidied) for (const c of g.chain) tidiedIntermediateSet.add(c);
  const ownAnswerCount = (eid) => { const n = stateTo.get(eid); if (!n) return 0; let c = 0; for (const [lid] of n.answers) if (liveLink.has(lid)) c++; return c; };
  const answerlessIntermediate = (eid) => intermediateSet.has(eid) && ownAnswerCount(eid) === 0;
  const countedNewQuestions = addedQuestions.filter((eid) => !answerlessIntermediate(eid));

  // ── Counts ──
  let newAnsweredQuestions = 0, newOpenQuestions = 0;
  for (const eid of countedNewQuestions) { if (answeredTo.has(eid)) newAnsweredQuestions++; else newOpenQuestions++; }

  // ── Highlights ──
  // 1. Most new work. additions = new questions + new answers on existing, located
  //    at the question's current path.
  const additionPaths = [];
  for (const eid of addedQuestions) { const i = edgeInfo.get(eid); if (i) additionPaths.push(i.path); }
  for (const { edgeId } of newAnswersOnExisting) { const i = edgeInfo.get(edgeId); if (i) additionPaths.push(i.path); }
  const countUnder = (fp) => additionPaths.reduce((n, p) => n + (startsWith(p, fp) ? 1 : 0), 0);
  const childEdgesOf = (fp) => {
    const out = [];
    for (const [eid, info] of edgeInfo) {
      if (info.path.length === fp.length + 1 && startsWith(info.path, fp)) out.push({ edgeId: eid, path: info.path });
    }
    return out;
  };
  let mostNewWork = [];
  {
    // With a scope, "most new work" starts stepping down from the scope question;
    // otherwise from the (invisible) root [].
    let curFP = scope ? scope.slice() : [];
    // step down while one child holds >= 60% of the additions under the current node
    // (several roots are treated as children of one invisible root: curFP = []).
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const total = countUnder(curFP);
      if (total === 0) break;
      const kids = childEdgesOf(curFP);
      let stepped = null;
      for (const k of kids) { if (countUnder(k.path) >= MOST_NEW_WORK_STEP * total) { stepped = k; break; } }
      if (!stepped) break;
      curFP = stepped.path;
    }
    const ranked = childEdgesOf(curFP)
      .map((k) => ({ ...k, count: countUnder(k.path) }))
      .filter((k) => k.count >= 2)
      .sort((a, b) => b.count - a.count);
    mostNewWork = ranked.slice(0, 3).map((k) => { const i = edgeInfo.get(k.edgeId); const lk = questionLink(i.path); return { edgeId: k.edgeId, conceptId: lk.conceptId, path: lk.path, text: i.name, count: k.count }; });
    var mostNewWorkMore = Math.max(0, ranked.length - mostNewWork.length);
  }

  // 2. Disputes: new answers carrying a "Dispute" value.
  const disputesAll = [];
  for (const { edgeId, linkId } of newAnswerEntries) {
    if (!linkHasDispute(linkTags, linkId)) continue;
    const i = edgeInfo.get(edgeId); const l = liveLink.get(linkId); const lk = questionLink(i.path);
    disputesAll.push({ edgeId, conceptId: lk.conceptId, path: lk.path, questionText: i.name, paperTitle: l.title, paperUrl: l.url });
  }
  const disputes = disputesAll.slice(0, 5);
  const disputesMore = Math.max(0, disputesAll.length - disputes.length);

  // 3. Open questions with a first answer: existed and open at the start, answered at
  //    the end; keep only the deepest on each path.
  let firstAnswerCandidates = [];
  for (const [eid, n] of effFrom) {
    if (!stateFrom.has(eid)) continue;
    if (!inScope(n.path)) continue;
    if (answeredFrom.has(eid)) continue; // was already answered
    if (!effTo.has(eid) || !answeredTo.has(eid)) continue; // not answered now
    firstAnswerCandidates.push({ eid, path: n.path });
  }
  // drop any candidate that is an ancestor of another candidate (keep deepest)
  firstAnswerCandidates = firstAnswerCandidates.filter((c) =>
    !firstAnswerCandidates.some((o) => o !== c && o.path.length > c.path.length && startsWith(o.path, c.path)));
  const firstAnswersAll = firstAnswerCandidates.map((c) => { const i = edgeInfo.get(c.eid); const lk = questionLink(i.path); return { edgeId: c.eid, conceptId: lk.conceptId, path: lk.path, questionText: i.name }; });
  // Phase 80c: mark the "All changes" items that got a first answer, so the page can
  // show the ✓ icon on every one (not only the capped highlight list). The group items
  // reference the same objects, so this flows through.
  const firstAnswerEdgeSet = new Set(firstAnswerCandidates.map((c) => c.eid));
  for (const it of items.values()) it.gotFirstAnswer = firstAnswerEdgeSet.has(it.edgeId);
  const firstAnswers = firstAnswersAll.slice(0, 5);
  const firstAnswersMore = Math.max(0, firstAnswersAll.length - firstAnswers.length);

  // 4. New goals: added questions that have visible sub-questions at the end. Compare
  //    paths within ONE state (effTo) — the question's own effTo path against the
  //    effTo paths of other nodes — never mixing a live path with effTo paths.
  const newGoalsAll = [];
  for (const eid of addedQuestions) {
    const en = effTo.get(eid);
    if (!en) continue;
    let hasChild = false;
    for (const [oid, on] of effTo) { if (oid !== eid && on.path.length > en.path.length && startsWith(on.path, en.path)) { hasChild = true; break; } }
    if (hasChild) { const i = edgeInfo.get(eid); const lk = questionLink(i.path); newGoalsAll.push({ edgeId: eid, conceptId: lk.conceptId, path: lk.path, questionText: i.name }); }
  }
  const newGoals = newGoalsAll.slice(0, 3);
  const newGoalsMore = Math.max(0, newGoalsAll.length - newGoals.length);

  // ── Phase 80c: topChanges (the simpler highlight list, used by both the page and
  // the email) + totals. Each entry has one of the six change icons (`type`), a
  // `label`, the question/goal link, its text, an optional `finding` (the answer's
  // first sentence) and `paper`. A question appears once, under the first kind it fits.
  const newAnswersByEdge = new Map();
  for (const { edgeId, linkId } of newAnswerEntries) {
    if (!newAnswersByEdge.has(edgeId)) newAnswersByEdge.set(edgeId, []);
    newAnswersByEdge.get(edgeId).push(linkId);
  }
  const paperFor = (linkId) => { const l = liveLink.get(linkId); return l ? { title: l.title, url: l.url, publisher: l.publisher, publishedOn: l.publishedOn } : null; };
  const findingFor = (linkId) => { const l = liveLink.get(linkId); return l && l.comment ? firstSentence(l.comment) : null; };
  // newest publication first; undated last; ties by link id.
  const byDateThenId = (links) => links.slice().sort((x, y) => {
    const dx = (liveLink.get(x) || {}).publishedOn || '';
    const dy = (liveLink.get(y) || {}).publishedOn || '';
    if (dx !== dy) return dy < dx || dx === '' ? (dx === '' ? 1 : -1) : 1;
    return x - y;
  });
  const used = new Set();
  const makeEntry = (type, label, eid, linkId) => {
    const info = edgeInfo.get(eid);
    const lk = questionLink(info.path);
    return {
      type, label, conceptId: lk.conceptId, path: lk.path, edgeId: eid, text: info.name,
      finding: linkId != null ? findingFor(linkId) : null,
      paper: linkId != null ? paperFor(linkId) : null,
      _date: linkId != null ? ((liveLink.get(linkId) || {}).publishedOn || '') : '',
      _paperUrl: linkId != null ? (((liveLink.get(linkId) || {}).url || '').trim() || null) : null,
      _goalKey: info.path.length > 1 ? key(info.path.slice(0, -1)) : 'root',
    };
  };
  const sortEntries = (arr) => arr.sort((x, y) => (x._date !== y._date ? (y._date < x._date || x._date === '' ? (x._date === '' ? 1 : -1) : 1) : x.edgeId - y.edgeId));

  // 1. disagrees — a new answer tagged Dispute (one entry per question).
  const disputeByEdge = new Map();
  for (const { edgeId, linkId } of newAnswerEntries) {
    if (!linkHasDispute(linkTags, linkId)) continue;
    if (!disputeByEdge.has(edgeId)) disputeByEdge.set(edgeId, []);
    disputeByEdge.get(edgeId).push(linkId);
  }
  const disagrees = [];
  for (const [eid, links] of disputeByEdge) if (!used.has(eid)) disagrees.push(makeEntry('disagrees', 'Disagrees with earlier work', eid, byDateThenId(links)[0], 'q'));
  sortEntries(disagrees); disagrees.forEach((e) => used.add(e.edgeId));

  // 2. answered — an open question that got its first answer (with the answer that did it).
  const answered = [];
  for (const fa of firstAnswersAll) {
    if (used.has(fa.edgeId)) continue;
    const faPath = edgeInfo.get(fa.edgeId).path;
    const cands = newAnswerEntries.filter((na) => { const ni = edgeInfo.get(na.edgeId); return ni && startsWith(ni.path, faPath); }).map((na) => na.linkId);
    answered.push(makeEntry('answered', 'First answer', fa.edgeId, cands.length ? byDateThenId(cands)[0] : null, 'q'));
  }
  sortEntries(answered); answered.forEach((e) => used.add(e.edgeId));

  // 3. New answer on a question that already had one.
  const newAnswerExisting = [];
  for (const { edgeId } of newAnswersOnExisting) {
    if (used.has(edgeId)) continue;
    const fromNode = stateFrom.get(edgeId);
    if (!fromNode || fromNode.answers.size === 0) continue; // "already had one"
    newAnswerExisting.push(makeEntry('added', 'New answer', edgeId, byDateThenId(newAnswersByEdge.get(edgeId) || [])[0], 'q'));
    used.add(edgeId);
  }
  sortEntries(newAnswerExisting);

  // New goals (added questions with visible sub-questions) are not listed on their own.
  const newGoalSet = new Set(newGoalsAll.map((g) => g.edgeId));
  // 4. New question with an answer. 5. New open question with no sub-questions.
  const newQuestion = [], newOpen = [];
  for (const eid of addedQuestions) {
    if (used.has(eid) || newGoalSet.has(eid)) continue;
    const links = newAnswersByEdge.get(eid) || [];
    if (links.length) { newQuestion.push(makeEntry('added', 'New question', eid, byDateThenId(links)[0], 'q')); used.add(eid); }
    else { newOpen.push(makeEntry('added', 'New question, no answer yet', eid, null, 'q')); used.add(eid); }
  }
  sortEntries(newQuestion); sortEntries(newOpen);

  // 5b. Grouped (Phase 82b): one entry per intermediate question (a new question that
  // existing questions were grouped under), its reason as the finding, largest first.
  const intermediateDirectCount = new Map();
  for (const g of groupedShown) intermediateDirectCount.set(g.intermediate, (intermediateDirectCount.get(g.intermediate) || 0) + 1);
  const groupedEntries = [];
  for (const [I, n] of intermediateDirectCount) {
    const iinfo = edgeInfo.get(I); if (!iinfo) continue;
    const lk = questionLink(iinfo.path);
    groupedEntries.push({ type: 'grouped', label: `${n} question${n === 1 ? '' : 's'} grouped under this new question`, conceptId: lk.conceptId, path: lk.path, edgeId: I, text: iinfo.name, finding: groupReasonOf(I), paper: null, _date: '', _paperUrl: null, _goalKey: `grp${I}`, _count: n });
  }
  groupedEntries.sort((x, y) => (y._count - x._count) || (x.edgeId - y.edgeId));

  // 6. Moved questions, combined by destination goal. A single move shows its reason.
  const moveByDest = new Map();
  for (const m of movedShown) { const k = m.toGoalEdgeId == null ? 'top' : m.toGoalEdgeId; if (!moveByDest.has(k)) moveByDest.set(k, { count: 0, m }); moveByDest.get(k).count++; }
  const movedEntries = [];
  for (const [k, v] of moveByDest) {
    const n = v.count;
    const label = `${n} question${n === 1 ? '' : 's'} moved here`;
    const finding = n === 1 ? (v.m.reason || null) : null;
    if (k === 'top') movedEntries.push({ type: 'moved', label, conceptId: null, path: null, edgeId: null, text: 'The top level', finding, paper: null, _date: '', _paperUrl: null, _goalKey: 'top', _count: n });
    else movedEntries.push({ type: 'moved', label, conceptId: v.m.toGoalConceptId, path: v.m.toGoalPath, edgeId: v.m.toGoalEdgeId, text: v.m.toGoal, finding, paper: null, _date: '', _paperUrl: null, _goalKey: `g${k}`, _count: n });
  }
  movedEntries.sort((x, y) => (y._count - x._count) || ((x.edgeId || 0) - (y.edgeId || 0)));

  // 7. Reworded (its new wording; current name when the new wording was erased). 8. Answer edited.
  const rewordedEntries = [];
  for (const r of reworded) {
    if (used.has(r.edgeId)) continue;
    const info = edgeInfo.get(r.edgeId); const lk = questionLink(info.path);
    rewordedEntries.push({ type: 'reworded', label: 'Reworded', conceptId: lk.conceptId, path: lk.path, edgeId: r.edgeId, text: r.to == null ? (r.questionText || info.name) : r.to, finding: null, paper: null, _date: '', _paperUrl: null, _goalKey: '' });
    used.add(r.edgeId);
  }
  rewordedEntries.sort((x, y) => x.edgeId - y.edgeId);
  const editedAnswerEntries = [];
  for (const ea of editedAnswers) {
    if (used.has(ea.edgeId)) continue;
    const info = edgeInfo.get(ea.edgeId); const lk = questionLink(info.path);
    editedAnswerEntries.push({ type: 'reworded', label: 'Answer edited', conceptId: lk.conceptId, path: lk.path, edgeId: ea.edgeId, text: info.name, finding: null, paper: null, _date: '', _paperUrl: null, _goalKey: '' });
    used.add(ea.edgeId);
  }
  editedAnswerEntries.sort((x, y) => x.edgeId - y.edgeId);

  // 9. Brought back.
  const broughtBackEntries = [];
  for (const eid of broughtBackQuestions) {
    if (used.has(eid)) continue;
    const info = edgeInfo.get(eid); const lk = questionLink(info.path);
    broughtBackEntries.push({ type: 'added', label: 'Brought back', conceptId: lk.conceptId, path: lk.path, edgeId: eid, text: info.name, finding: null, paper: null, _date: '', _paperUrl: null, _goalKey: '' });
    used.add(eid);
  }

  // All candidates in display (kind) order. Phase 82b/82d: grouped comes just before moved.
  const allCand = [...disagrees, ...answered, ...newAnswerExisting, ...newQuestion, ...newOpen, ...groupedEntries, ...movedEntries, ...rewordedEntries, ...editedAnswerEntries, ...broughtBackEntries];

  // Pick entries in a FIXED priority order (one from each step in turn, skipping an empty
  // step), cap at TOP_CHANGES_MAX, and record each one's pick position as `rank`. The list
  // is RETURNED in kind order (allCand order); the email re-selects the lowest-rank few
  // when it can show fewer than all.
  const chosen = [];
  const chosenSet = new Set();
  const usedPapers = new Set();
  const usedGoals = new Set();
  const push = (en) => { if (!en || chosenSet.has(en) || chosen.length >= TOP_CHANGES_MAX) return; chosen.push(en); chosenSet.add(en); if (en._paperUrl) usedPapers.add(en._paperUrl); if (en._goalKey) usedGoals.add(en._goalKey); };
  const disagreePool = disagrees.slice();
  const firstAnswerPool = answered.slice();
  const groupPool = groupedEntries.slice();        // largest-first already
  const movePool = movedEntries.slice();          // largest-first already
  const openPool = newOpen.slice();
  const rewordPool = [...rewordedEntries, ...editedAnswerEntries];
  const newPool = [...newAnswerExisting, ...newQuestion];
  sortEntries(newPool);                            // newest paper first, ties by edge id
  const takeFrom = (pool) => { while (pool.length) { const en = pool.shift(); if (!chosenSet.has(en)) return en; } return null; };
  // A second disagreement prefers a different paper than the first.
  const takeDisagree = (otherPaper) => {
    if (otherPaper != null) { const i = disagreePool.findIndex((en) => !chosenSet.has(en) && en._paperUrl !== otherPaper); if (i !== -1) return disagreePool.splice(i, 1)[0]; }
    return takeFrom(disagreePool);
  };
  // New answers / new questions: one from each paper until every paper has had a turn;
  // among those, prefer a goal not already in the list.
  const takeNew = () => {
    const rem = newPool.filter((en) => !chosenSet.has(en));
    if (!rem.length) return null;
    const freshPaper = rem.filter((en) => en._paperUrl && !usedPapers.has(en._paperUrl));
    let cand = freshPaper.length ? freshPaper : rem;
    const freshGoal = cand.filter((en) => en._goalKey && !usedGoals.has(en._goalKey));
    if (freshGoal.length) cand = freshGoal;
    return cand[0]; // rem is already date-ordered
  };
  const firstDisagreePaper = disagreePool.length ? disagreePool[0]._paperUrl : null;
  push(takeFrom(disagreePool));              // 1  disagreement
  push(takeNew());                           // 2  new answer / new question
  push(takeFrom(firstAnswerPool));           // 3  first answer
  push(takeNew());                           // 4  new
  push(takeFrom(groupPool) || takeFrom(movePool)); // 5  the largest grouping, else the largest move
  push(takeNew());                           // 6  new
  push(takeDisagree(firstDisagreePaper));    // 7  a second disagreement (different paper)
  push(takeFrom(openPool));                  // 8  new open question
  push(takeFrom(rewordPool));                // 9  rewording / answer edit
  push(takeFrom(firstAnswerPool));           // 10 first answer
  while (chosen.length < TOP_CHANGES_MAX) { const en = takeNew(); if (!en) break; push(en); } // new until gone
  for (const en of allCand) { if (chosen.length >= TOP_CHANGES_MAX) break; push(en); }        // then anything left, kind order

  const rankOf = new Map();
  chosen.forEach((en, i) => rankOf.set(en, i + 1));
  // "Changes" (everything shown) only when every candidate is picked AND no new goal was
  // added in the period (new goals are never listed on their own).
  const topChangesAreAll = chosen.length === allCand.length && newGoalsAll.length === 0;
  const topChanges = allCand
    .filter((en) => rankOf.has(en))
    .map((en) => ({ type: en.type, label: en.label, conceptId: en.conceptId, path: en.path, edgeId: en.edgeId, text: en.text, finding: en.finding, paper: en.paper, rank: rankOf.get(en) }));

  // ── Phase 82b: the complete lists (never cut short) + the grouped structure +
  // "All changes by parent question". Entries have the topChanges shape (minus rank).
  const entryFor = (eid, linkId, label, type = 'added') => {
    const info = edgeInfo.get(eid); const lk = questionLink(info.path);
    return {
      type, label, conceptId: lk.conceptId, path: lk.path, edgeId: eid, text: info.name,
      finding: linkId != null ? findingFor(linkId) : null,
      paper: linkId != null ? paperFor(linkId) : null,
    };
  };
  const entryDate = (en) => (en.paper && en.paper.publishedOn) || '';
  const sortByPaper = (arr) => arr.sort((x, y) => {
    const dx = entryDate(x), dy = entryDate(y);
    if (dx !== dy) return dx === '' ? 1 : dy === '' ? -1 : (dy < dx ? -1 : 1); // newest first, undated last
    return x.edgeId - y.edgeId;
  });
  const liveParentEdge = (eid) => { const info = edgeInfo.get(eid); if (!info || info.path.length <= 1) return null; return fullPathToEdge.get(key(info.path.slice(0, -1))) ?? null; };

  // disagreements / firstAnswers: every one, newest paper first.
  const listDisagreements = [];
  for (const [eid, links] of disputeByEdge) listDisagreements.push(entryFor(eid, byDateThenId(links)[0], 'Disagrees with earlier work', 'disagrees'));
  sortByPaper(listDisagreements);
  const listFirstAnswers = [];
  for (const fa of firstAnswersAll) {
    const faPath = edgeInfo.get(fa.edgeId).path;
    const cands = newAnswerEntries.filter((na) => { const ni = edgeInfo.get(na.edgeId); return ni && startsWith(ni.path, faPath); }).map((na) => na.linkId);
    listFirstAnswers.push(entryFor(fa.edgeId, cands.length ? byDateThenId(cands)[0] : null, 'First answer', 'answered'));
  }
  sortByPaper(listFirstAnswers);

  // newAngles: a new question opening a side of an existing one (its question_added
  // event's new_angle). Group by (parent edge, text). Only for questions added in the
  // period; leave one out if its parent is not visible now.
  const angleByKey = new Map();
  for (const eid of addedQuestions) {
    // Never read new_angle off a legally-held event (same rule as its text/reason).
    const ev = (eventsByEdge.get(eid) || []).find((e2) => e2.kind === 'question_added' && e2.new_angle && e2.legal_removal_id == null);
    if (!ev) continue;
    const na = ev.new_angle;
    if (!na || na.parentEdgeId == null || !na.text) continue;
    if (!visibleEdgeIds.has(na.parentEdgeId)) continue;
    const k = `${na.parentEdgeId}|${na.text}`;
    if (!angleByKey.has(k)) angleByKey.set(k, { parentEdgeId: na.parentEdgeId, text: na.text, questions: [] });
    const links = newAnswersByEdge.get(eid) || [];
    angleByKey.get(k).questions.push(entryFor(eid, links.length ? byDateThenId(links)[0] : null, 'New question', 'added'));
  }
  const listNewAngles = [];
  for (const v of angleByKey.values()) {
    const pinfo = edgeInfo.get(v.parentEdgeId); const plk = questionLink(pinfo.path);
    sortByPaper(v.questions); // newest paper first within the group
    listNewAngles.push({ parent: { conceptId: plk.conceptId, path: plk.path, text: pinfo.name }, text: v.text, questions: v.questions });
  }
  // Newest paper first (the group's first question is already its newest paper), then text.
  const angleDate = (g) => (g.questions[0] && g.questions[0].paper && g.questions[0].paper.publishedOn) || '';
  listNewAngles.sort((a, b) => {
    const da = angleDate(a), db = angleDate(b);
    if (da !== db) return da === '' ? 1 : db === '' ? -1 : (db < da ? -1 : 1);
    return String(a.text).localeCompare(String(b.text));
  });

  // newQuestions: grouped by the paper that answers each (newest if several), else the
  // first raised-by paper, else "other". New answers on existing questions sit under
  // their paper too, marked onExisting. Answerless intermediates are left out.
  // The title/publisher/date for a paper come from ANY visible answer in the community
  // with the same trimmed URL (newest published date wins; ties by link id), so a new
  // OPEN question that reaches a paper only through its raised-by list still shows that
  // paper's real title and date instead of a bare address. The raised-by title is used
  // only when no answer supplies one.
  const urlMeta = new Map(); // trimmed url -> { title, publisher, publishedOn }
  {
    const best = new Map(); // url -> { date, linkId }
    for (const [lid, l] of liveLink) {
      if (!l.url) continue;
      const u = l.url.trim();
      const d = l.publishedOn || '';
      const prev = best.get(u);
      if (!prev || d > prev.date || (d === prev.date && lid < prev.linkId)) {
        best.set(u, { date: d, linkId: lid });
        urlMeta.set(u, { title: l.title || null, publisher: l.publisher || null, publishedOn: l.publishedOn || null });
      }
    }
  }
  const paperBuckets = new Map();
  const listOther = [];
  const pushToPaper = (paperMeta, entry) => {
    const u = paperMeta && paperMeta.url ? paperMeta.url.trim() : null;
    if (!u) { listOther.push(entry); return; }
    if (!paperBuckets.has(u)) {
      const meta = urlMeta.get(u);
      // Prefer an answer's title/publisher/date; fall back to what the entry carried
      // (e.g. a raised-by title) when the community has no answer for this URL.
      const paper = meta
        ? { title: meta.title || paperMeta.title || '', url: u, publisher: meta.publisher || paperMeta.publisher || null, publishedOn: meta.publishedOn || paperMeta.publishedOn || null }
        : { title: paperMeta.title || '', url: u, publisher: paperMeta.publisher || null, publishedOn: paperMeta.publishedOn || null };
      paperBuckets.set(u, { paper, entries: [] });
    }
    paperBuckets.get(u).entries.push(entry);
  };
  for (const eid of countedNewQuestions) {
    const links = newAnswersByEdge.get(eid) || [];
    if (links.length) {
      const lid = byDateThenId(links)[0];
      pushToPaper(paperFor(lid), entryFor(eid, lid, answeredTo.has(eid) ? 'New question' : 'New question, no answer yet', 'added'));
    } else {
      const info = edgeInfo.get(eid); const lk = questionLink(info.path);
      const entry = { type: 'added', label: 'New question, no answer yet', conceptId: lk.conceptId, path: lk.path, edgeId: eid, text: info.name, finding: null, paper: null };
      const rb = (stateTo.get(eid) || {}).raisedBy || [];
      if (rb.length && rb[0].url) { entry.paper = { title: rb[0].title || '', url: rb[0].url, publisher: null, publishedOn: null }; pushToPaper(entry.paper, entry); }
      else listOther.push(entry);
    }
  }
  for (const { edgeId, linkId } of newAnswersOnExisting) {
    const entry = entryFor(edgeId, linkId, 'New answer', 'added'); entry.onExisting = true;
    pushToPaper(paperFor(linkId), entry);
  }
  const papersSorted = [...paperBuckets.values()].sort((a, b) => {
    const da = a.paper.publishedOn || '', db = b.paper.publishedOn || '';
    if (da !== db) return da === '' ? 1 : db === '' ? -1 : (db < da ? -1 : 1);
    return String(a.paper.title || '').localeCompare(String(b.paper.title || ''));
  });
  const listNewQuestions = {
    papers: papersSorted.map((p) => ({ title: p.paper.title, url: p.paper.url, publisher: p.paper.publisher, publishedOn: p.paper.publishedOn, entries: p.entries })),
    other: listOther,
  };

  // grouped: by old parent, largest first; intermediates (new questions existing ones
  // were grouped under) largest first, each with its reason, cause and direct questions.
  // Phase 85c: one builder, used for the shown groupings and the folded (tidied) ones.
  const buildGroupedList = (records) => {
    const byOld = new Map();
    for (const g of records) {
      const k = g.oldParent == null ? 'top' : g.oldParent;
      if (!byOld.has(k)) byOld.set(k, { parentEdgeId: g.oldParent, questions: new Set(), intermediateQs: new Map(), intermediates: new Set() });
      const grp = byOld.get(k);
      grp.questions.add(g.edgeId);
      if (!grp.intermediateQs.has(g.intermediate)) grp.intermediateQs.set(g.intermediate, []);
      grp.intermediateQs.get(g.intermediate).push(g.edgeId);
      for (const c of g.chain) grp.intermediates.add(c);
    }
    const list = [];
    for (const grp of byOld.values()) {
      const intermediates = [];
      for (const I of grp.intermediates) {
        const iinfo = edgeInfo.get(I); if (!iinfo) continue;
        const ilk = questionLink(iinfo.path);
        const directQs = (grp.intermediateQs.get(I) || []).map((qe) => { const qi = edgeInfo.get(qe); const qlk = questionLink(qi.path); return { conceptId: qlk.conceptId, path: qlk.path, text: qi.name }; });
        intermediates.push({ conceptId: ilk.conceptId, path: ilk.path, text: iinfo.name, reason: groupReasonOf(I), cause: causeForIntermediate(I), questions: directQs });
      }
      intermediates.sort((a, b) => (b.questions.length - a.questions.length) || String(a.text).localeCompare(String(b.text)));
      let parent = null;
      if (grp.parentEdgeId != null) { const pinfo = edgeInfo.get(grp.parentEdgeId); if (pinfo) { const plk = questionLink(pinfo.path); parent = { conceptId: plk.conceptId, path: plk.path, text: pinfo.name }; } }
      list.push({ parent, count: grp.questions.size, intermediates });
    }
    list.sort((a, b) => (b.count - a.count) || String((a.parent && a.parent.text) || '').localeCompare(String((b.parent && b.parent.text) || '')));
    return { list, byOld };
  };
  // moved list: those with a reason first, then by question text. Each entry carries
  // its `cause` (Phase 85c).
  const buildMovedList = (moves) => moves.slice().sort((a, b) => {
    const ra = a.reason ? 0 : 1, rb = b.reason ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return String(a.questionText || '').localeCompare(String(b.questionText || ''));
  });

  const shownGrouped = buildGroupedList(groupedShown);
  const listGrouped = shownGrouped.list;
  const byOldParent = shownGrouped.byOld;     // drives "All changes" below
  const listMoved = buildMovedList(movedShown);
  const tidiedGroupedList = buildGroupedList(groupedTidied).list;
  const tidiedMovedList = buildMovedList(movedTidied);

  // byParent: one row per question something changed directly beneath. `added` leaves
  // out disagreements (a question counted once). Grouped counts the questions but lists
  // the intermediates as items. Sorted by (added+disagrees), then the rest, then text.
  const bp = new Map();
  const bpGet = (pe) => { const k = pe == null ? 'top' : pe; if (!bp.has(k)) bp.set(k, { parentEdgeId: pe, addedQ: new Set(), disagreeQ: new Set(), groupedCount: 0, intermediates: new Set(), movedQ: new Set(), rewordedQ: new Set() }); return bp.get(k); };
  const affectedQs = new Set([...countedNewQuestions, ...newAnswersOnExisting.map((x) => x.edgeId)]);
  for (const eid of affectedQs) {
    const row = bpGet(liveParentEdge(eid));
    if (disputeByEdge.has(eid)) row.disagreeQ.add(eid); else row.addedQ.add(eid);
  }
  for (const grp of byOldParent.values()) { const row = bpGet(grp.parentEdgeId); row.groupedCount += grp.questions.size; for (const I of grp.intermediates) row.intermediates.add(I); }
  for (const m of movedShown) bpGet(m.toGoalEdgeId == null ? null : m.toGoalEdgeId).movedQ.add(m.edgeId);
  for (const r of reworded) bpGet(liveParentEdge(r.edgeId)).rewordedQ.add(r.edgeId);
  for (const ea of editedAnswers) bpGet(liveParentEdge(ea.edgeId)).rewordedQ.add(ea.edgeId);
  const itemFor = (eid, kind) => { const info = edgeInfo.get(eid); if (!info) return null; const lk = questionLink(info.path); return { kind, edgeId: eid, conceptId: lk.conceptId, path: lk.path, text: info.name }; };
  const byParent = [];
  for (const row of bp.values()) {
    const items = [];
    for (const eid of row.addedQ) { const it = itemFor(eid, 'added'); if (it) items.push(it); }
    for (const eid of row.disagreeQ) { const it = itemFor(eid, 'disagrees'); if (it) items.push(it); }
    for (const I of row.intermediates) { const it = itemFor(I, 'grouped'); if (it) items.push(it); }
    for (const eid of row.movedQ) { const it = itemFor(eid, 'moved'); if (it) items.push(it); }
    for (const eid of row.rewordedQ) { const it = itemFor(eid, 'reworded'); if (it) items.push(it); }
    let parent = null;
    if (row.parentEdgeId != null) { const pinfo = edgeInfo.get(row.parentEdgeId); if (pinfo) { const plk = questionLink(pinfo.path); parent = { edgeId: row.parentEdgeId, conceptId: plk.conceptId, path: plk.path, text: pinfo.name }; } }
    byParent.push({
      parent, added: row.addedQ.size, disagrees: row.disagreeQ.size,
      grouped: row.groupedCount, moved: row.movedQ.size, reworded: row.rewordedQ.size, items,
    });
  }
  byParent.sort((a, b) => {
    const pa = a.added + a.disagrees, pb = b.added + b.disagrees;
    if (pa !== pb) return pb - pa;
    const ra = a.grouped + a.moved + a.reworded, rb = b.grouped + b.moved + b.reworded;
    if (ra !== rb) return rb - ra;
    return String((a.parent && a.parent.text) || '').localeCompare(String((b.parent && b.parent.text) || ''));
  });

  const totals = {
    firstAnswers: firstAnswersAll.length,
    disagreements: disputeByEdge.size,
    moved: movedShown.length,
    grouped: groupedShown.length,
    intermediates: shownIntermediateSet.size,
    newAngles: listNewAngles.length,
    reworded: reworded.length + editedAnswers.length,
    removed: questionsRemoved + answersRemoved,
    broughtBack: questionsBroughtBack,
    // Phase 85c: the shown moves/groupings split by cause (adds up to moved/grouped).
    movedBy,
    groupedBy,
  };

  const result = {
    counts: {
      papers: { recent: papersRecent, older: papersOlder, undated: papersUndated, total: papersRecent + papersOlder + papersUndated },
      newQuestions: countedNewQuestions.length,
      newAnsweredQuestions,
      newOpenQuestions,
      newAnswersOnExisting: newAnswersOnExisting.length,
    },
    highlights: {
      mostNewWork, mostNewWorkMore,
      disputes, disputesMore,
      firstAnswers, firstAnswersMore,
      newGoals, newGoalsMore,
    },
    topChanges,
    topChangesAreAll,
    totals,
    // Phase 82b: the complete lists the dashboard opens, each never cut short.
    lists: {
      disagreements: listDisagreements,
      firstAnswers: listFirstAnswers,
      newAngles: listNewAngles,
      newQuestions: listNewQuestions,
      grouped: listGrouped,
      moved: listMoved,
      byParent,
    },
    groups: groupList,
    edits: {
      moved: movedShown,
      reworded,
      editedAnswers: editedAnswers.map((e) => { const i = edgeInfo.get(e.edgeId); const lk = questionLink(i.path); return { edgeId: e.edgeId, linkId: e.linkId, conceptId: lk.conceptId, path: lk.path, questionText: i.name, fields: e.fields }; }),
      questionsRemoved,
      answersRemoved,
      questionsBroughtBack,
      // Every question brought back, for the download (topChanges shows only a few).
      broughtBack: broughtBackQuestions.map((eid) => { const i = edgeInfo.get(eid); const lk = questionLink(i.path); return { edgeId: eid, conceptId: lk.conceptId, path: lk.path, questionText: i.name }; }),
      // Papers whose date was corrected and nothing else (see datesCorrected above).
      datesCorrected: datesCorrected.size,
      tagsOrRaisedByChanged,
      // Phase 85c: tag groups created in the period (one line each, not thousands of edits).
      newTagGroups,
    },
    // Phase 85c: the moves/groupings folded away as "the graph was also tidied up".
    tidied: {
      grouped: groupedTidied.length,
      intermediates: tidiedIntermediateSet.size,
      moved: movedTidied.length,
      lists: { grouped: tidiedGroupedList, moved: tidiedMovedList },
    },
    sinceRemoved: sinceRemovedQuestions + sinceRemovedAnswers,
  };

  cache.set(cacheKey, result);
  if (cache.size > CACHE_MAX) { const oldest = cache.keys().next().value; cache.delete(oldest); }
  return result;
}

function _clearCache() { cache.clear(); }

module.exports = { replay, loadEvents, buildDigest, isEdgeVisible, edgeChainFlags, firstSentence, RECENT_DAYS, DISPUTE_LABEL, TOP_CHANGES_MAX, _clearCache };
