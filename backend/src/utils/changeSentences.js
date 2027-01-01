// Phase 91: the AI-written sentences above the sections of "What changed".
//
// No week is stored with a sentence. It belongs to the week whose list of its section
// holds ALL the questions it cites, and it is shown only while everything it rests on
// still stands: each cited question is in that list with an answer that can be seen, and
// each answer in its `basis` is visible and still has the comment the sentence was
// written from. So nothing has to be cleaned up when a question is removed, an answer is
// corrected or something is taken down: the sentence is then simply not shown.
const crypto = require('crypto');
const { answerVisibleSql } = require('./samePaperReads');

// The name of a section in the import file → the key of its card on the page.
const CARD_OF = {
  disagreements: 'disagreements',
  new_angles: 'newAngles',
  first_answers: 'firstAnswers',
  new_questions: 'newQuestions',
};

// The hash of an answer's comment, for `basis`. The importer uses it too.
const commentHash = (comment) => crypto.createHash('sha256').update(String(comment == null ? '' : comment).trim()).digest('hex');

// The questions of one section's list that a sentence can rest on: edge id → entry.
// An entry without a `finding` has no answer to show. A new answer on an older question
// (`onExisting`) does not make that question new again.
function citable(lists, section) {
  let entries = [];
  if (section === 'disagreements') entries = lists.disagreements;
  else if (section === 'first_answers') entries = lists.firstAnswers;
  else if (section === 'new_angles') entries = lists.newAngles.flatMap((a) => a.questions);
  else if (section === 'new_questions') entries = lists.newQuestions.papers.flatMap((p) => p.entries).filter((e) => !e.onExisting);
  return new Map(entries.filter((e) => e.finding).map((e) => [e.edgeId, e]));
}

// The rows whose questions are all in this week's lists.
function candidates(lists, rows) {
  const bySection = {};
  return rows.filter((r) => {
    if (r.hidden_at || r.position == null || !r.edge_ids.length || !r.basis.length) return false;
    if (!bySection[r.section]) bySection[r.section] = citable(lists, r.section);
    return r.edge_ids.every((id) => bySection[r.section].has(id));
  });
}

// Pure. `lists` from the digest (only read), `rows` of import_sentences in the file's
// order, `liveAnswers`: link id → hash of its comment today, for the answers that can be
// seen. Returns { <card key>: { id, text, questions: [{ edgeId, conceptId, path, text }] } },
// with the first sentence that fits each section.
function sentencesFor(lists, rows, liveAnswers) {
  const out = {};
  for (const r of candidates(lists, rows)) {
    const card = CARD_OF[r.section];
    if (out[card]) continue;
    if (!r.basis.every((b) => liveAnswers.get(b.link_id) === b.hash)) continue;
    const entries = citable(lists, r.section);
    out[card] = {
      id: r.id,
      text: r.text,
      questions: r.edge_ids.map((id) => {
        const e = entries.get(id);
        return { edgeId: e.edgeId, conceptId: e.conceptId, path: e.path, text: e.text };
      }),
    };
  }
  return out;
}

// The sentences for one week's lists: one query for the rows, and one for the answers
// behind those that could be shown this week.
async function loadSentences(db, communityId, lists) {
  const { rows } = await db.query(
    `SELECT id, section, text, edge_ids, basis, position, hidden_at FROM import_sentences
      WHERE community_id = $1 AND hidden_at IS NULL AND position IS NOT NULL
      ORDER BY source_id, position, id`,
    [communityId]
  );
  const fits = candidates(lists, rows);
  if (!fits.length) return {};
  const linkIds = [...new Set(fits.flatMap((r) => r.basis.map((b) => b.link_id)))];
  const live = await db.query(
    `SELECT cl.id, cl.comment
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE cl.id = ANY($1::int[]) AND ${answerVisibleSql('cl', 'e', 'c')}`,
    [linkIds]
  );
  return sentencesFor(lists, fits, new Map(live.rows.map((r) => [r.id, commentHash(r.comment)])));
}

module.exports = { sentencesFor, loadSentences, commentHash };
