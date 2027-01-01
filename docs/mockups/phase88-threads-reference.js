// Reference for backend/src/utils/threads.js (Phase 88): how questions travel through a
// graph. Tested on the real graph; the rules are in PHASE_88_THREADS.md.
// Input: visible edges, raised-by rows, visible answers of one community. Pure.
// The day a paper became public, for putting papers in order. A paper on arXiv is often
// listed with the date of the conference months later; the number in its arXiv address
// says in which month it appeared.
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
module.exports = { buildThreads, firstPublic };
