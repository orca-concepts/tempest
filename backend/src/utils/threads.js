// Phase 88: Threads — how questions travel through a graph. A paper asks, a later
// paper answers and asks the next. Curated communities only; reading only, nothing
// in the graph changes. No AI, no new table.
//
// readThreads(pool, community) runs THREE queries (visible edges, raised-by rows,
// visible answers) and feeds the pure buildThreads. The "visible" rule is the shared
// one from samePaperReads.js, so nothing removed, hidden or legally held shows, not
// even as a number. The pure functions firstPublic/buildThreads are taken from
// docs/mockups/phase88-threads-reference.js, tried on the real graph; the test feeds
// them made-up rows. readThreads serializes buildThreads' output into the page shape
// under "Backend" in PHASE_88_THREADS.md.
const { edgeVisibleSql, answerVisibleSql } = require('./samePaperReads');
const { firstSentence } = require('./changeDigest');

// The day a paper became public, for putting papers in order. A paper on arXiv is
// often listed with the date of the conference months later; the number in its arXiv
// address says in which month it appeared, and counts when it is earlier.
function firstPublic(url, date) {
  const m = /arxiv\.org\/(?:abs|pdf)\/(\d\d)(0[1-9]|1[0-2])\.\d{4,5}/i.exec(url || '');
  const ax = m ? `20${m[1]}-${m[2]}-01` : null;
  if (!date) return ax;
  return ax && ax.slice(0, 7) < date.slice(0, 7) ? ax : date;
}
const plusDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const LATER = 30; // days: two papers of the same month did not follow each other

function buildThreads({ edges, raisedBy, answers, today }) {
  const E = new Map(edges.map((e) => [e.edgeId, { ...e, kids: [], answers: [] }]));
  for (const e of E.values()) if (e.parentEdgeId != null && E.has(e.parentEdgeId)) E.get(e.parentEdgeId).kids.push(e);
  const papers = new Map(); // url -> { url, title, date } (oldest date wins)
  for (const a of answers) {
    if (!E.has(a.edgeId)) continue;
    E.get(a.edgeId).answers.push(a);
    const d = firstPublic(a.url, a.date); const p = papers.get(a.url);
    if (!p) papers.set(a.url, { url: a.url, title: a.title, date: d }); else if (d && (!p.date || d < p.date)) p.date = d;
  }
  // Asked: a question raised by a paper that is itself in the graph, with a date.
  const asked = new Map(); // edgeId -> { edge, askers, date, picks: [{ paper, edge, answer }] }
  const askedBy = new Map(); // url -> [edgeId]
  for (const r of raisedBy) {
    const p = papers.get(r.url); if (!p || !p.date || !E.has(r.edgeId)) continue;
    if (!asked.has(r.edgeId)) asked.set(r.edgeId, { edge: E.get(r.edgeId), askers: [], picks: [] });
    asked.get(r.edgeId).askers.push(p);
  }
  for (const q of asked.values()) {
    q.askers.sort((a, b) => a.date.localeCompare(b.date) || a.url.localeCompare(b.url)); q.date = q.askers[0].date;
    const own = new Set(q.askers.map((p) => p.url)); const seen = new Set();
    const cand = [q.edge, ...q.edge.kids].flatMap((e) => e.answers.map((a) => ({ paper: papers.get(a.url), edge: e, answer: a })))
      .filter((c) => c.paper && c.paper.date && !own.has(c.paper.url) && c.paper.date >= plusDays(q.date, LATER))
      .sort((a, b) => a.paper.date.localeCompare(b.paper.date) || a.answer.linkId - b.answer.linkId);
    for (const c of cand) if (!seen.has(c.paper.url)) { seen.add(c.paper.url); q.picks.push(c); }
    for (const p of q.askers) { if (!askedBy.has(p.url)) askedBy.set(p.url, []); askedBy.get(p.url).push(q); }
  }
  // Picked up most.
  const picked = [...asked.values()].filter((q) => q.picks.length >= 3).sort((a, b) => b.picks.length - a.picks.length || b.date.localeCompare(a.date));
  // What grew out of it: the papers that answered, the questions they asked, the papers
  // that answered those, and so on. Each paper and each question counts once.
  const grow = (q) => {
    const ps = new Set(); const qs = new Set([q]); const queue = [q];
    while (queue.length) for (const c of queue.shift().picks) {
      if (ps.has(c.paper.url)) continue;
      ps.add(c.paper.url);
      for (const y of askedBy.get(c.paper.url) || []) if (!qs.has(y)) { qs.add(y); queue.push(y); }
    }
    return { papers: ps.size, morePapers: ps.size - q.picks.length, moreQuestions: qs.size - 1, questions: qs };
  };
  const inside = new Set(); const grew = [];
  for (const g of [...asked.values()].map((q) => ({ q, ...grow(q) })).filter((g) => g.morePapers >= 1)
    .sort((a, b) => b.morePapers - a.morePapers || b.papers - a.papers || b.q.date.localeCompare(a.q.date) || a.q.edge.edgeId - b.q.edge.edgeId)) {
    if (inside.has(g.q)) continue; // already part of one listed above
    grew.push(g); g.questions.forEach((x) => inside.add(x));
  }
  // The same as a tree, for "Show how". A question or paper that came before is not repeated.
  const tree = (q, seenQ = new Set([q]), seenP = new Set()) => ({ q, picks: q.picks.filter((c) => !seenP.has(c.paper.url) && seenP.add(c.paper.url)).map((c) => {
    const own = (askedBy.get(c.paper.url) || []).filter((y) => !seenQ.has(y)); own.forEach((y) => seenQ.add(y));
    return { c, next: own.filter((y) => y.picks.length).map((y) => tree(y, seenQ, seenP)), unanswered: own.filter((y) => !y.picks.length).length };
  }) });
  // Passed by: no answer, at least six months old, neighbours answered since.
  const half = new Date(new Date(today + 'T00:00:00Z').getTime() - 183 * 864e5).toISOString().slice(0, 10);
  const passed = [...asked.values()].filter((q) => !q.edge.answers.length && !q.edge.kids.some((k) => k.answers.length || k.kids.length) && q.date <= half && E.has(q.edge.parentEdgeId))
    .map((q) => { const sib = E.get(q.edge.parentEdgeId).kids; return { q, beside: sib.filter((s) => s !== q.edge && s.answers.some((a) => papers.get(a.url).date >= plusDays(q.date, LATER))).length, of: sib.length - 1 }; })
    .filter((x) => x.beside >= 5).sort((a, b) => b.beside - a.beside || a.q.date.localeCompare(b.q.date))
    .filter((x, i, all) => all.findIndex((y) => y.q.edge.parentEdgeId === x.q.edge.parentEdgeId) === i); // one for each group
  return { total: asked.size, pickedUp: [...asked.values()].filter((q) => q.picks.length).length, picked, grew, passed, tree };
}

// The first sentence of an answer's comment, reusing firstSentence; the next sentence
// is added when the first has fewer than 60 characters.
function answerText(comment) {
  const s = String(comment == null ? '' : comment).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  let out = firstSentence(s);
  if (out.length < 60 && out.length < s.length) {
    const rest = s.slice(out.length).replace(/^\s+/, '');
    const more = firstSentence(rest);
    if (more) out = (out + ' ' + more).trim();
  }
  return out;
}

const LIST_CAP = 50; // at most 50 entries in each list; the total is sent beside it

// readThreads(pool, community): three queries, then buildThreads, then the page shape.
// community is { id, name, slug }. Q = { conceptId, path, name }, P = { title, url,
// month: "YYYY-MM" }. No names or ids of users.
async function readThreads(pool, community) {
  const cid = community.id;
  // 1) Visible edges. parentEdgeId is derived from graph_path (AD #137), like getGraph.
  const edgeRes = await pool.query(
    `SELECT e.id AS edge_id, e.parent_id, e.child_id, e.graph_path, c.name
       FROM edges e
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1
        AND ${edgeVisibleSql('e', 'c')}`,
    [cid]
  );
  const edgeByChildPath = new Map();
  for (const r of edgeRes.rows) edgeByChildPath.set(`${r.child_id}|${(r.graph_path || []).join(',')}`, r.edge_id);
  const parentEdgeIdOf = (r) => {
    const gp = r.graph_path || [];
    if (r.parent_id === null || gp.length === 0) return null;
    const found = edgeByChildPath.get(`${gp[gp.length - 1]}|${gp.slice(0, -1).join(',')}`);
    return found === undefined ? null : found;
  };
  const edges = edgeRes.rows.map((r) => ({
    edgeId: r.edge_id,
    parentEdgeId: parentEdgeIdOf(r),
    conceptId: r.child_id,
    graphPath: r.graph_path || [],
    name: r.name,
  }));

  // 2) Raised-by rows on visible questions (a paper is an answer address, trimmed).
  const raisedRes = await pool.query(
    `SELECT rb.edge_id, btrim(rb.url) AS url
       FROM edge_raised_by rb
       JOIN edges e ON e.id = rb.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1
        AND ${edgeVisibleSql('e', 'c')}`,
    [cid]
  );
  const raisedBy = raisedRes.rows.map((r) => ({ edgeId: r.edge_id, url: r.url }));

  // 3) Visible answers. Ordered by link id so the paper's title (its first answer)
  //    is deterministic.
  const ansRes = await pool.query(
    `SELECT cl.edge_id, btrim(cl.url) AS url, cl.title,
            to_char(cl.published_on, 'YYYY-MM-DD') AS date, cl.id AS link_id, cl.comment
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1
        AND ${answerVisibleSql('cl', 'e', 'c')}
      ORDER BY cl.id`,
    [cid]
  );
  const answers = ansRes.rows.map((r) => ({
    edgeId: r.edge_id, url: r.url, title: r.title, date: r.date, linkId: r.link_id, comment: r.comment,
  }));

  const today = new Date().toISOString().slice(0, 10);
  const built = buildThreads({ edges, raisedBy, answers, today });

  const Q = (edge) => ({ conceptId: edge.conceptId, path: edge.graphPath || [], name: edge.name });
  const P = (paper) => ({ title: paper.title, url: paper.url, month: paper.date ? paper.date.slice(0, 7) : null });
  const serTree = (t) => ({
    question: Q(t.q.edge),
    asker: P(t.q.askers[0]),
    answers: t.picks.map((item) => ({
      paper: P(item.c.paper),
      question: Q(item.c.edge),
      answer: answerText(item.c.answer.comment),
      linkId: item.c.answer.linkId,
      next: item.next.map(serTree),
      unanswered: item.unanswered,
    })),
  });

  const grown = built.grew.slice(0, LIST_CAP).map((g) => ({
    papers: g.papers,
    direct: g.q.picks.length,
    tree: serTree(built.tree(g.q)),
  }));
  const picked = built.picked.slice(0, LIST_CAP).map((q) => ({
    count: q.picks.length,
    question: Q(q.edge),
    asker: P(q.askers[0]),
    answers: q.picks.map((c) => ({ paper: P(c.paper), question: Q(c.edge) })),
  }));
  const passed = built.passed.slice(0, LIST_CAP).map((x) => ({
    beside: x.beside,
    of: x.of,
    question: Q(x.q.edge),
    asker: P(x.q.askers[0]),
  }));

  return {
    community: { id: community.id, name: community.name, slug: community.slug },
    asked: built.total,
    answered: built.pickedUp,
    grown,
    grownTotal: built.grew.length,
    picked,
    pickedTotal: built.picked.length,
    passed,
    passedTotal: built.passed.length,
  };
}

module.exports = { buildThreads, firstPublic, answerText, readThreads };
