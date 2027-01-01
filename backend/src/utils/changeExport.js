// Phase 89b: turn buildDigest output into the public change download (orca-changes/1),
// as JSON or CSV. PURE functions — no database, no dates of their own — so the file and
// the "What changed" page count from the same digest and nothing that may not be shown
// is in it (buildDigest already joins to the live tables and drops anything removed,
// hidden, legally held or erased before it reaches here).
//
// Rules baked in (PHASE_89_NOTE_AND_DOWNLOAD.md):
//   - New questions and answers come from `groups` (which holds EVERY answer), not
//     `lists.newQuestions` (one answer per question). A new question that existing ones
//     were only grouped under carries `"grouping": true` and is not a counted new
//     question, exactly as on the page.
//   - Reworded changes carry the wording of today (`questionText`), never `from`/`to`:
//     earlier wording must never reach the file.
//   - The owners' note and the reasons for a change are left out on purpose (a person
//     can ask for what they typed to be erased; a published copy cannot be recalled).
//   - What was folded away as tidying is still in the file, from `tidied.lists`, with
//     `cause: "tidying"`, and counted under `counts.tidied`.
//
// IMPORTANT: assemble the CSV by concatenation, never String.replace(x, userText) — a
// title like "Does $L_0$ matter?" would be mangled by the replacement specials.

const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';

// The card's address and the community's address. `path` is root-to-parent ids; the
// page always emits `?path=` (empty for a root), so we match it byte for byte.
function conceptUrl(base, conceptId, path) {
  return `${base}/concept/${conceptId}?path=${(path || []).join(',')}`;
}
function Q(base, conceptId, path, text) {
  return { text: text == null ? '' : text, url: conceptUrl(base, conceptId, path) };
}
// An answer object A = { text, paper: { title, url, publisher, published_on }, disagrees? }.
// `text` is the answer's comment (the answer text in a curated graph); `disagrees` only
// when true.
function answerObj(a) {
  const out = {
    text: a.comment == null ? null : a.comment,
    paper: {
      title: a.title == null ? null : a.title,
      url: a.url == null ? null : a.url,
      publisher: a.publisher == null ? null : a.publisher,
      published_on: a.publishedOn == null ? null : a.publishedOn,
    },
  };
  if (a.dispute) out.disagrees = true;
  return out;
}

// digest cause (`new_work` / `by_hand` / `tidy_up` / `unknown`) → file cause. Unknown is
// left out (null).
function mapCause(c) {
  if (c === 'new_work') return 'new_papers';
  if (c === 'by_hand') return 'by_hand';
  if (c === 'tidy_up') return 'tidying';
  return null;
}

const ckey = (conceptId, path) => `${conceptId}|${(path || []).join(',')}`;

function pushGrouped(changes, base, groupedList) {
  for (const g of groupedList || []) {
    const previously_under = g.parent ? g.parent.text : null; // the old parent (still the grandparent), or top level
    for (const im of g.intermediates || []) {
      const under = Q(base, im.conceptId, im.path, im.text);
      for (const q of im.questions || []) {
        const c = { change: 'grouped', question: Q(base, q.conceptId, q.path, q.text), under, previously_under };
        const cause = mapCause(im.cause);
        if (cause) c.cause = cause;
        changes.push(c);
      }
    }
  }
}

function pushMoved(changes, base, movedList) {
  for (const m of movedList || []) {
    const under = m.toGoalConceptId != null ? Q(base, m.toGoalConceptId, m.toGoalPath, m.toGoal) : null;
    const previously_under = m.fromGoalRemoved ? null : (m.fromGoal || null);
    const c = { change: 'moved', question: Q(base, m.conceptId, m.path, m.questionText), under, previously_under };
    const cause = mapCause(m.cause);
    if (cause) c.cause = cause;
    changes.push(c);
  }
}

// The `changes` array for ONE week's digest (a full buildDigest result).
function digestToChanges(digest, base) {
  const changes = [];
  const lists = digest.lists || {};
  const tidied = digest.tidied || { lists: { grouped: [], moved: [] } };

  // Answerless grouping questions (intermediates): a new question that existing ones
  // were only grouped under. Keyed by (conceptId, path), from both the shown and the
  // tidied grouped lists.
  const intermediateKeys = new Set();
  const collectIntermediates = (groupedList) => {
    for (const g of groupedList || []) for (const im of g.intermediates || []) intermediateKeys.add(ckey(im.conceptId, im.path));
  };
  collectIntermediates(lists.grouped);
  collectIntermediates(tidied.lists && tidied.lists.grouped);

  // 1. new_question / new_answer — from `groups`, which holds every answer.
  for (const group of digest.groups || []) {
    const under = group.goalConceptId != null ? Q(base, group.goalConceptId, group.goalPath, group.goalText) : null;
    for (const item of group.items || []) {
      const q = Q(base, item.conceptId, item.path, item.questionText);
      const answers = (item.answers || []).map(answerObj);
      if (item.newPaperOnExisting) {
        const c = { change: 'new_answer', question: q, under, answers };
        if (item.gotFirstAnswer) c.first_answer = true;
        changes.push(c);
      } else {
        const c = { change: 'new_question', question: q, under, answers };
        if (answers.length === 0 && intermediateKeys.has(ckey(item.conceptId, item.path))) c.grouping = true;
        changes.push(c);
      }
    }
  }

  // 2. grouped (shown), then the folded-away tidied groupings (cause: tidying).
  pushGrouped(changes, base, lists.grouped);
  pushGrouped(changes, base, tidied.lists && tidied.lists.grouped);

  // 3. moved (shown), then tidied moves.
  pushMoved(changes, base, lists.moved);
  pushMoved(changes, base, tidied.lists && tidied.lists.moved);

  // 4. reworded — today's wording only (never from/to).
  for (const r of (digest.edits && digest.edits.reworded) || []) {
    changes.push({ change: 'reworded', question: Q(base, r.conceptId, r.path, r.questionText) });
  }
  // 5. answer_edited.
  for (const ea of (digest.edits && digest.edits.editedAnswers) || []) {
    changes.push({ change: 'answer_edited', question: Q(base, ea.conceptId, ea.path, ea.questionText) });
  }
  // 6. brought_back — the full list, so the rows agree with the count.
  for (const b of (digest.edits && digest.edits.broughtBack) || []) {
    changes.push({ change: 'brought_back', question: Q(base, b.conceptId, b.path, b.questionText) });
  }

  return changes;
}

// The counts block for a week (the same numbers the page shows).
function weekCounts(digest) {
  const c = digest.counts;
  const t = digest.totals || {};
  const td = digest.tidied || { grouped: 0, moved: 0 };
  return {
    new_questions: c.newQuestions,
    new_answers_on_existing: c.newAnswersOnExisting,
    papers: c.papers.total,
    first_answers: t.firstAnswers || 0,
    disagreements: t.disagreements || 0,
    grouped: t.grouped || 0,
    moved: t.moved || 0,
    reworded: t.reworded || 0,
    removed: t.removed || 0,
    brought_back: t.broughtBack || 0,
    // Papers whose date was corrected and nothing else: a count only, no rows.
    dates_corrected: (digest.edits && digest.edits.datesCorrected) || 0,
    tidied: { grouped: td.grouped || 0, moved: td.moved || 0 },
  };
}

// One week entry. `complete` is false for the current, still-running week.
function weekEntry({ digest, week, weekEnd, complete, base }) {
  return { week, week_end: weekEnd, complete: !!complete, counts: weekCounts(digest), changes: digestToChanges(digest, base) };
}

// The whole JSON object. `weeks` is an array of weekEntry outputs, oldest first.
function buildExportObject({ communityName, slug, weeks, historyStartedOn, generatedOn, base }) {
  return {
    format: 'orca-changes/1',
    community: { name: communityName, url: `${base}/c/${slug}` },
    license: {
      name: 'CC BY 4.0',
      url: LICENSE_URL,
      credit: `${communityName}, Orca (orcaconcepts.org)`,
      note: 'The license does not cover the papers and web pages that are linked to.',
    },
    generated_on: generatedOn,
    history_started_on: historyStartedOn,
    weeks,
  };
}

// ── CSV ────────────────────────────────────────────────────────────────────────
const CSV_COLS = ['week', 'change', 'question', 'question_url', 'under', 'previously_under', 'answer', 'paper_title', 'paper_url', 'publisher', 'published_on', 'disagrees', 'first_answer', 'cause'];

// Every field is quoted and quotes are doubled; line breaks inside a text become a
// space. A field that BEGINS with = + - @, a tab or a carriage return gets a leading
// apostrophe, so a spreadsheet does not run it as a formula (the check is on the
// original first character, before newlines are flattened).
function csvField(v) {
  let s = v == null ? '' : String(v);
  const needsGuard = /^[=+\-@\t\r]/.test(s);
  s = s.replace(/[\r\n]+/g, ' ');
  if (needsGuard) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

// One CSV row per change, and one per answer when a change has several answers.
function csvRowsForChange(weekStr, ch) {
  const common = {
    week: weekStr,
    change: ch.change,
    question: ch.question ? ch.question.text : '',
    question_url: ch.question ? ch.question.url : '',
    under: ch.under ? ch.under.text : '',
    previously_under: ch.previously_under == null ? '' : ch.previously_under,
    first_answer: ch.first_answer ? 'true' : '',
    cause: ch.cause || '',
  };
  const answers = ch.answers || [];
  if (answers.length) {
    return answers.map((a) => ({
      ...common,
      answer: a.text == null ? '' : a.text,
      paper_title: a.paper && a.paper.title != null ? a.paper.title : '',
      paper_url: a.paper && a.paper.url != null ? a.paper.url : '',
      publisher: a.paper && a.paper.publisher != null ? a.paper.publisher : '',
      published_on: a.paper && a.paper.published_on != null ? a.paper.published_on : '',
      disagrees: a.disagrees ? 'true' : '',
    }));
  }
  return [{ ...common, answer: '', paper_title: '', paper_url: '', publisher: '', published_on: '', disagrees: '' }];
}

// UTF-8 with a byte-order mark (so Excel reads it), CRLF line endings.
const BOM = '﻿';
function toCsv(exportObj) {
  const lines = [CSV_COLS.map(csvField).join(',')];
  for (const wk of exportObj.weeks || []) {
    for (const ch of wk.changes || []) {
      for (const row of csvRowsForChange(wk.week, ch)) {
        lines.push(CSV_COLS.map((col) => csvField(row[col])).join(','));
      }
    }
  }
  return BOM + lines.join('\r\n') + '\r\n';
}

module.exports = { digestToChanges, weekCounts, weekEntry, buildExportObject, toCsv, CSV_COLS, conceptUrl };
