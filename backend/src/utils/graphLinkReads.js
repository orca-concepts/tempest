// Phase 85b: read helpers for the "links inside the graph" stored in 85a
// (graph_links: drawn_from / names / bears_on, and concept_links.code_url). Reading
// only — nothing here writes. Curated communities only; callers gate on mode.
//
// Every count and every list uses the SAME visibility rule as same-paper (both ends
// of a link must be visible), imported from samePaperReads so a number can never
// differ from the list it opens. Each helper runs a FIXED number of queries for a
// page, however many questions or answers it has.
const pool = require('../config/database');
const { answerVisibleSql, edgeVisibleSql, loadSamePaperQuestions, shapeQuestionRows } = require('./samePaperReads');

// edgeId -> count of drawn_from links FROM that question (an AI-written question is
// "drawn from" N source questions). Both ends are edges; both must be visible.
async function loadDrawnFromCounts(edgeIds, communityId) {
  const byEdge = new Map();
  if (!edgeIds || edgeIds.length === 0) return byEdge;
  const res = await pool.query(
    `SELECT gl.from_edge_id AS edge_id, COUNT(*)::int AS n
       FROM graph_links gl
       JOIN edges fe ON fe.id = gl.from_edge_id
       JOIN concepts fc ON fc.id = fe.child_id
       JOIN edges te ON te.id = gl.to_edge_id
       JOIN concepts tc ON tc.id = te.child_id
      WHERE gl.kind = 'drawn_from'
        AND gl.community_id = $2
        AND gl.from_edge_id = ANY($1::int[])
        AND ${edgeVisibleSql('fe', 'fc')}
        AND ${edgeVisibleSql('te', 'tc')}
      GROUP BY gl.from_edge_id`,
    [edgeIds, communityId]
  );
  for (const r of res.rows) byEdge.set(r.edge_id, r.n);
  return byEdge;
}

// linkId -> { codeUrl, namedWorks, laterCount, bearsOnCount } for a set of answers
// on a page. Fixed number of queries. codeUrl from concept_links; namedWorks from
// graph_links 'names'; laterCount/bearsOnCount from graph_links 'bears_on'.
async function loadAnswerGraphInfo(answerIds, communityId) {
  const byLink = new Map();
  if (!answerIds || answerIds.length === 0) return byLink;
  const info = (id) => {
    if (!byLink.has(id)) byLink.set(id, { codeUrl: null, namedWorks: [], laterCount: 0, bearsOnCount: 0 });
    return byLink.get(id);
  };

  // code_url (the authors' own repository).
  const codeRes = await pool.query(
    `SELECT id, code_url FROM concept_links WHERE id = ANY($1::int[]) AND code_url IS NOT NULL`,
    [answerIds]
  );
  for (const r of codeRes.rows) info(r.id).codeUrl = r.code_url;

  // named works (the earlier work an answer disputes/replicates). The answer end
  // must be visible; the named work itself is external text/url/title.
  const namedRes = await pool.query(
    `SELECT gl.id, gl.from_link_id AS link_id, gl.relation, gl.text, gl.url, gl.title
       FROM graph_links gl
       JOIN concept_links cl ON cl.id = gl.from_link_id
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE gl.kind = 'names'
        AND gl.community_id = $2
        AND gl.from_link_id = ANY($1::int[])
        AND ${answerVisibleSql('cl', 'e', 'c')}
      ORDER BY gl.from_link_id, gl.position, gl.id`,
    [answerIds, communityId]
  );
  // "That paper answers N other questions here" for named works with a url: count of
  // OTHER visible questions whose answer url matches, excluding the answer's own edge.
  // Run unconditionally (returns nothing when no named work has a url) so a page runs
  // the SAME fixed number of queries whatever its answers contain.
  const otherByNamed = new Map();
  const oqRes = await pool.query(
    `SELECT gl.id AS named_id, COUNT(DISTINCT e.id)::int AS n
       FROM graph_links gl
       JOIN concept_links fl ON fl.id = gl.from_link_id
       JOIN edges fe ON fe.id = fl.edge_id
       JOIN concept_links cl ON btrim(cl.url) = btrim(gl.url)
       JOIN edges e ON e.id = cl.edge_id AND e.id <> fe.id
       JOIN concepts c ON c.id = e.child_id
      WHERE gl.kind = 'names' AND gl.url IS NOT NULL
        AND gl.community_id = $2
        AND c.community_id = $2
        AND gl.from_link_id = ANY($1::int[])
        AND ${answerVisibleSql('cl', 'e', 'c')}
      GROUP BY gl.id`,
    [answerIds, communityId]
  );
  for (const r of oqRes.rows) otherByNamed.set(r.named_id, r.n);
  for (const r of namedRes.rows) {
    info(r.link_id).namedWorks.push({
      id: r.id,
      relation: r.relation,
      text: r.text,
      title: r.title,
      url: r.url,
      otherQuestionCount: otherByNamed.get(r.id) || 0,
    });
  }

  // "Later work bears on this (N)": this answer is the EARLIER one (to_link_id). Both
  // the later answer (from) and this answer (to) must be visible.
  const laterRes = await pool.query(
    `SELECT gl.to_link_id AS link_id, COUNT(*)::int AS n
       FROM graph_links gl
       JOIN concept_links cl ON cl.id = gl.from_link_id
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
       JOIN concept_links tl ON tl.id = gl.to_link_id
       JOIN edges te ON te.id = tl.edge_id
       JOIN concepts tc ON tc.id = te.child_id
      WHERE gl.kind = 'bears_on'
        AND gl.community_id = $2
        AND gl.to_link_id = ANY($1::int[])
        AND ${answerVisibleSql('cl', 'e', 'c')}
        AND ${answerVisibleSql('tl', 'te', 'tc')}
      GROUP BY gl.to_link_id`,
    [answerIds, communityId]
  );
  for (const r of laterRes.rows) info(r.link_id).laterCount = r.n;

  // "Bears on N earlier answers": this answer is the LATER one (from_link_id).
  const bearsRes = await pool.query(
    `SELECT gl.from_link_id AS link_id, COUNT(*)::int AS n
       FROM graph_links gl
       JOIN concept_links cl ON cl.id = gl.to_link_id
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
       JOIN concept_links fl ON fl.id = gl.from_link_id
       JOIN edges fe ON fe.id = fl.edge_id
       JOIN concepts fc ON fc.id = fe.child_id
      WHERE gl.kind = 'bears_on'
        AND gl.community_id = $2
        AND gl.from_link_id = ANY($1::int[])
        AND ${answerVisibleSql('cl', 'e', 'c')}
        AND ${answerVisibleSql('fl', 'fe', 'fc')}
      GROUP BY gl.from_link_id`,
    [answerIds, communityId]
  );
  for (const r of bearsRes.rows) info(r.link_id).bearsOnCount = r.n;

  return byLink;
}

// Attach drawnFromCount to question rows and { codeUrl, namedWorks, laterCount,
// bearsOnCount } to each answer. Mutates the rows (same shape everywhere this is
// used). Curated only — callers gate on mode. Two fixed-count helpers.
async function attachGraphLinks(rows, communityId) {
  if (!rows || rows.length === 0) return;
  const edgeIds = rows.map((r) => r.edge_id);
  const answerIds = [];
  for (const r of rows) for (const a of (r.answers || [])) answerIds.push(a.id);
  const drawnByEdge = await loadDrawnFromCounts(edgeIds, communityId);
  const infoByLink = await loadAnswerGraphInfo(answerIds, communityId);
  for (const r of rows) {
    r.drawnFromCount = drawnByEdge.get(r.edge_id) || 0;
    for (const a of (r.answers || [])) applyAnswerGraphInfo(a, infoByLink.get(a.id));
  }
}

// Write the four answer fields onto an answer object from a loadAnswerGraphInfo entry
// (or the empty defaults when absent). Shared so every surface emits the same shape.
function applyAnswerGraphInfo(a, entry) {
  const e = entry || { codeUrl: null, namedWorks: [], laterCount: 0, bearsOnCount: 0 };
  a.codeUrl = e.codeUrl || null;
  a.namedWorks = e.namedWorks || [];
  a.laterCount = e.laterCount || 0;
  a.bearsOnCount = e.bearsOnCount || 0;
}

// ── The three on-demand lists (controllers call these; each resolves the target,
// applies the single visibility rule, and returns at most 50 rows). ──

// drawn-from: the source questions an AI question was drawn from, in stored order.
// Same shape as same-paper (no answer to scroll to → linkId null).
async function loadDrawnFromQuestions(fromEdgeId, communityId, targetParent) {
  const res = await pool.query(
    `SELECT te.id AS edge_id, te.child_id AS concept_id, te.graph_path, tc.name,
            NULL::int AS link_id
       FROM graph_links gl
       JOIN edges fe ON fe.id = gl.from_edge_id
       JOIN concepts fc ON fc.id = fe.child_id
       JOIN edges te ON te.id = gl.to_edge_id
       JOIN concepts tc ON tc.id = te.child_id
      WHERE gl.kind = 'drawn_from'
        AND gl.community_id = $2
        AND gl.from_edge_id = $1
        AND ${edgeVisibleSql('fe', 'fc')}
        AND ${edgeVisibleSql('te', 'tc')}
      ORDER BY gl.position, gl.id`,
    [fromEdgeId, communityId]
  );
  return shapeQuestionRows(res.rows, targetParent, { sort: false });
}

// named-work: the other questions a named work's paper answers (same-paper over the
// named work's url, excluding the answer's own edge). Same shape as same-paper.
async function loadNamedWorkQuestions(namedUrl, excludeEdgeId, communityId, targetParent) {
  if (!namedUrl) return [];
  const rows = await loadSamePaperQuestions(namedUrl, excludeEdgeId, communityId);
  return shapeQuestionRows(rows, targetParent, { sort: true });
}

// bears-on: the answers at the other end of bears_on links. direction 'later' → the
// later answers that bear on THIS (earlier) answer; 'earlier' → the earlier answers
// THIS (later) answer bears on. Returns rows carrying the other answer and its
// question, the stored sentence and relation. Newest publication date first, null last.
async function loadBearsOn(linkId, direction, communityId, targetParent) {
  // 'later' selects on to_link_id (we are the earlier answer), joining the other end
  // (from_link_id). 'earlier' selects on from_link_id, joining to_link_id.
  const selectCol = direction === 'later' ? 'gl.to_link_id' : 'gl.from_link_id';
  const otherCol = direction === 'later' ? 'gl.from_link_id' : 'gl.to_link_id';
  const res = await pool.query(
    `SELECT gl.text, gl.relation,
            ol.id AS link_id, oe.id AS edge_id, oe.child_id AS concept_id, oe.graph_path,
            oc.name, ol.title AS answer_title,
            to_char(ol.published_on, 'YYYY-MM-DD') AS published_on
       FROM graph_links gl
       JOIN concept_links ol ON ol.id = ${otherCol}
       JOIN edges oe ON oe.id = ol.edge_id
       JOIN concepts oc ON oc.id = oe.child_id
      WHERE gl.kind = 'bears_on'
        AND gl.community_id = $2
        AND ${selectCol} = $1
        AND ${answerVisibleSql('ol', 'oe', 'oc')}
      ORDER BY gl.position, gl.id`,
    [linkId, communityId]
  );
  // Resolve parent names (legal-safe) and sameParent, then sort by publication date.
  const shaped = await shapeQuestionRows(res.rows, targetParent, { sort: false });
  const items = shaped.map((q, i) => ({
    ...q,
    text: res.rows[i].text,
    relation: res.rows[i].relation,
    answerTitle: res.rows[i].answer_title,
    publishedOn: res.rows[i].published_on,
  }));
  items.sort((a, b) => {
    if (!a.publishedOn && !b.publishedOn) return 0;
    if (!a.publishedOn) return 1; // nulls last
    if (!b.publishedOn) return -1;
    return a.publishedOn < b.publishedOn ? 1 : a.publishedOn > b.publishedOn ? -1 : 0;
  });
  return items;
}

module.exports = {
  loadDrawnFromCounts,
  loadAnswerGraphInfo,
  applyAnswerGraphInfo,
  attachGraphLinks,
  loadDrawnFromQuestions,
  loadNamedWorkQuestions,
  loadBearsOn,
};
