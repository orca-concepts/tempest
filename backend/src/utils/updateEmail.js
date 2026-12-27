// Phase 80b: the email body. A PURE function — no database, no sending — so it can be
// tested on its own. Given the already-built sections (each a buildDigest result plus
// the names/links it needs) it returns { subject, html, text }.
//
// Rules baked in (PHASE_80_EMAIL_UPDATES.md):
//   - Every piece of graph text is escaped with escapeHtml (it was written by other
//     people). Links are emitted only for http:/https: URLs; anything else is text.
//   - The counts sentence uses ONE shared function worded exactly as the "What changed"
//     page (frontend/src/pages/CommunityChanges.jsx). Keep the two identical.
//   - Highlights link to the "What changed" page for a single week; for a longer period
//     they link to each question's own page (jumping within an email is unreliable and
//     a multi-week page has no single week to anchor in).
//   - The WHOLE HTML stays under a byte limit: "Edits to the graph" shows at most 10 of
//     each kind, "All changes" stops after a complete question, and with many sections
//     the later ones shrink to a title+summary+link, then "and N more followed
//     questions".
//   - Layout, sizes, spacing and colours follow docs/mockups/update-email.html.
//   - No images, no tracking, no italics, no coloured buttons.
//
// IMPORTANT (the $-bug): never build the email with `String.replace(x, userString)` —
// JavaScript treats $&, $$, $', $` and $1 in the replacement as patterns, so a title
// like "Does $L_0$ matter?" would be mangled. Everything here is assembled by array
// join and string concatenation, which are literal.

const { escapeHtml } = require('./email');

// Gmail clips a message around ~102 KB; stop well before that so the plain-text part
// and the trailing "more" lines still fit.
const SIZE_LIMIT = 85 * 1024;

// The postal address shown in the footer comes from the sender
// (UPDATE_EMAILS_POSTAL_ADDRESS), passed in as `postalAddress`. When empty, no address
// line is shown; when set, it appears above "Orca, orcaconcepts.org".

const EDIT_CAP = 10;         // at most this many of each edit kind
const AC_MIN_RESERVE = 640;  // bytes kept for a section's "All changes" heading + more-line

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ── Small helpers ──────────────────────────────────────────────────────────
const e = (s) => escapeHtml(s == null ? '' : s);
const B = (s) => Buffer.byteLength(s, 'utf8');
// A URL is linkable only when it is http: or https:; everything else is shown as text.
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
const plur = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function shortenName(name, max = 60) {
  const s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > 0 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, '') + '…';
}

function cleanSubject(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

// A UTC date range label: "December 20, 2026" / "December 14–20, 2026" /
// "November 28 – December 4, 2026" / "December 28, 2025 – January 3, 2026".
function formatPeriod(from, to) {
  const a = new Date(from);
  const b = new Date(to.getTime() - 1); // `to` is exclusive; show the last real day
  const ay = a.getUTCFullYear(), am = a.getUTCMonth(), ad = a.getUTCDate();
  const by = b.getUTCFullYear(), bm = b.getUTCMonth(), bd = b.getUTCDate();
  if (ay === by && am === bm && ad === bd) return `${MONTHS[am]} ${ad}, ${ay}`;
  if (ay === by && am === bm) return `${MONTHS[am]} ${ad}–${bd}, ${ay}`;
  if (ay === by) return `${MONTHS[am]} ${ad} – ${MONTHS[bm]} ${bd}, ${ay}`;
  return `${MONTHS[am]} ${ad}, ${ay} – ${MONTHS[bm]} ${bd}, ${by}`;
}

// The counts sentence — kept identical to countsSentence() in
// frontend/src/pages/CommunityChanges.jsx. Tested against the Phase 79 examples.
function countsSentence(c) {
  const p = c.papers;
  const kinds = [];
  if (p.recent) kinds.push(['recent', p.recent]);
  if (p.older) kinds.push(['older', p.older]);
  if (p.undated) kinds.push(['undated', p.undated]);
  const plr = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  let papers;
  if (p.total === 0) papers = 'No new papers';
  else if (kinds.length === 1) papers = `${plr(kinds[0][1], `${kinds[0][0]} paper`)} added`;
  else papers = `${plr(p.total, 'paper')} added (${kinds.map(([k, n]) => `${n} ${k}`).join(', ')})`;
  let s = papers;
  if (c.newQuestions) s += `${p.total > 0 ? ', bringing ' : ', '}${plr(c.newQuestions, 'new question')}`;
  if (c.newAnswersOnExisting) s += `, ${plr(c.newAnswersOnExisting, 'new answer')} on existing questions`;
  return s + '.';
}

// Is a digest worth an email at all? (Removals and tag-only changes alone do not send.)
function digestWorthSending(d) {
  if (!d) return false;
  return (
    d.counts.newQuestions > 0 ||
    d.counts.newAnswersOnExisting > 0 ||
    d.edits.moved.length > 0 ||
    d.edits.reworded.length > 0 ||
    d.edits.editedAnswers.length > 0 ||
    d.edits.questionsBroughtBack > 0
  );
}

// ── Link builders ────────────────────────────────────────────────────────────
function conceptUrl(baseUrl, conceptId, path) {
  const p = Array.isArray(path) && path.length ? `?path=${path.join(',')}` : '';
  return `${baseUrl}/concept/${conceptId}${p}`;
}
function changesWeekUrl(baseUrl, slug, weekMonday) {
  return `${baseUrl}/c/${slug}/changes/${weekMonday}`;
}
function changesAllUrl(baseUrl, slug) {
  return `${baseUrl}/c/${slug}/changes`;
}
// Where a section's button and "see them all" links point, and its wording.
function sectionSeeUrl(section, baseUrl) {
  return section.spansWeeks ? changesAllUrl(baseUrl, section.slug) : changesWeekUrl(baseUrl, section.slug, section.changesWeekMonday);
}
function sectionSeeLabel(section) {
  return section.spansWeeks ? 'See what changed on Orca' : 'See this week on Orca';
}
// A highlight's target: the week page anchor for a single week, else the question's own
// page (fix 6 — a multi-week email cannot anchor into one week's page).
function highlightHref(section, baseUrl, entry, kind) {
  if (section.spansWeeks) return conceptUrl(baseUrl, entry.conceptId, entry.path);
  return `${changesWeekUrl(baseUrl, section.slug, section.changesWeekMonday)}#${kind}-${entry.edgeId}`;
}

// ── Inline styles (copied from docs/mockups/update-email.html) ────────────────
const FF = "font-family:Georgia,'Times New Roman',serif;";
const WRAP = 'word-break:break-word;overflow-wrap:break-word;';
const ST = {
  wordmark: `${FF}font-size:24px;line-height:30px;font-weight:bold;color:#1a1a1a;padding:0 0 10px 4px;`,
  panel: 'background:#ffffff;border:1px solid #e3e1dc;border-radius:4px;padding:24px 20px 28px;',
  title: `${FF}font-size:24px;line-height:30px;color:#1a1a1a;${WRAP}`,
  dates: `${FF}font-size:15px;line-height:22px;color:#6b6b6b;padding:2px 0 12px;`,
  counts: `${FF}font-size:17px;line-height:25px;color:#1a1a1a;${WRAP}`,
  head: `${FF}font-size:20px;line-height:26px;color:#1a1a1a;padding:28px 0 6px;border-bottom:1px solid #e3e1dc;`,
  hLabel: `${FF}font-size:16px;line-height:22px;font-weight:bold;color:#1a1a1a;padding:14px 0 2px;`,
  hEntry: `${FF}font-size:16px;line-height:23px;color:#1a1a1a;padding:3px 0;${WRAP}`,
  goalHead: `${FF}font-size:17px;line-height:23px;color:#1a1a1a;padding:18px 0 6px;${WRAP}`,
  itemWrapTd: 'padding:6px 0 8px;',
  itemBar: `border-left:2px solid #e3e1dc;padding:0 0 0 12px;${FF}color:#1a1a1a;${WRAP}`,
  q: 'font-size:16px;line-height:23px;',
  comment: 'font-size:15px;line-height:22px;color:#333;padding-top:3px;',
  ansMeta: 'font-size:14px;line-height:20px;color:#6b6b6b;padding-top:2px;',
  chip: `${FF}font-size:13px;color:#555;border:1px solid #d5d2cb;background:#f4f2ee;border-radius:9px;padding:1px 8px;white-space:nowrap;`,
  moreLine: `${FF}font-size:16px;line-height:23px;color:#1a1a1a;padding:14px 0 0;${WRAP}`,
  editRow: `${FF}font-size:15px;line-height:23px;color:#1a1a1a;padding:10px 0 0;${WRAP}`,
  editCount: `${FF}font-size:15px;line-height:23px;color:#6b6b6b;padding:6px 0 0;`,
  buttonTd: 'padding:28px 0 0;',
  buttonBorder: 'border:1px solid #1a1a1a;border-radius:4px;',
  buttonA: `display:inline-block;padding:10px 18px;${FF}font-size:16px;color:#1a1a1a;text-decoration:none;`,
  link: 'color:#1a1a1a;text-decoration:underline;',
  paperLink: 'color:#333;text-decoration:underline;',
  footer: `${FF}font-size:14px;line-height:22px;color:#6b6b6b;padding:16px 4px 0;${WRAP}`,
  footerLink: 'color:#333;text-decoration:underline;',
};
const row = (style, inner) => `<tr><td style="${style}">${inner}</td></tr>`;
const muted = (s) => `<span style="color:#6b6b6b;">${s}</span>`;

// ── Rendering: highlights ("At a glance") ─────────────────────────────────────
function renderAtAGlance(section, baseUrl) {
  const h = section.digest.highlights;
  if (!h.mostNewWork.length && !h.disputes.length && !h.firstAnswers.length && !h.newGoals.length) return { html: '', text: '' };
  let html = row(ST.head, 'At a glance');
  let text = 'AT A GLANCE\n';

  const block = (label, entries, kind, noteFor) => {
    if (!entries.length) return;
    html += row(ST.hLabel, e(label));
    text += `${label}\n`;
    for (const en of entries) {
      const href = highlightHref(section, baseUrl, en, kind);
      const title = en.text || en.questionText;
      const note = noteFor ? noteFor(en) : '';
      html += row(ST.hEntry, `<a href="${e(href)}" style="${ST.link}">${e(title)}</a>${note ? ' ' + muted('&mdash; ' + e(note)) : ''}`);
      text += `  - ${title}${note ? ' — ' + note : ''}\n    ${href}\n`;
    }
  };

  block('Most new work', h.mostNewWork, 'goal', (g) => `${g.count} new ${g.count === 1 ? 'item' : 'items'}`);
  if (h.mostNewWorkMore) { html += row(ST.hEntry, muted('and ' + h.mostNewWorkMore + ' more')); text += `  and ${h.mostNewWorkMore} more\n`; }
  block('Disagreements', h.disputes, 'q');
  if (h.disputesMore) { html += row(ST.hEntry, muted('and ' + h.disputesMore + ' more')); text += `  and ${h.disputesMore} more\n`; }
  block('Open questions with a first answer', h.firstAnswers, 'q');
  if (h.firstAnswersMore) { html += row(ST.hEntry, muted('and ' + h.firstAnswersMore + ' more')); text += `  and ${h.firstAnswersMore} more\n`; }
  block('New goals', h.newGoals, 'goal');
  if (h.newGoalsMore) { html += row(ST.hEntry, muted('and ' + h.newGoalsMore + ' more')); text += `  and ${h.newGoalsMore} more\n`; }

  return { html, text: text + '\n' };
}

// ── Rendering: an answer and an item (a question with its answers) ─────────────
function renderAnswerInner(ans) {
  // comment on its own line; the paper title, publisher and date on the line below.
  let html = '';
  let text = '';
  if (ans.comment) { html += `<div style="${ST.comment}">${e(ans.comment)}</div>`; text += `      ${ans.comment}\n`; }
  const u = safeUrl(ans.url);
  const titleText = ans.title || (u || '');
  const metaBits = [];
  const titleHtml = titleText ? (u ? `<a href="${e(u)}" style="${ST.paperLink}">${e(titleText)}</a>` : `${e(titleText)}`) : '';
  if (titleHtml) metaBits.push(titleHtml);
  if (ans.publisher) metaBits.push(e(ans.publisher));
  if (ans.publishedOn) metaBits.push(e(ans.publishedOn));
  if (metaBits.length) {
    html += `<div style="${ST.ansMeta}">${metaBits.join(' &middot; ')}</div>`;
    const tBits = [];
    if (titleText) tBits.push(titleText + (u ? ` <${u}>` : ''));
    if (ans.publisher) tBits.push(ans.publisher);
    if (ans.publishedOn) tBits.push(ans.publishedOn);
    text += `      ${tBits.join(' · ')}\n`;
  }
  return { html, text };
}

function renderItem(item, baseUrl) {
  const href = conceptUrl(baseUrl, item.conceptId, item.path);
  const chips = [];
  if (item.isOpen) chips.push('Open question');
  if (item.newPaperOnExisting) chips.push('New paper on an existing question');
  if (item.answers.some((a) => a.dispute)) chips.push('Dispute');
  const chipHtml = chips.map((c) => ` <span style="${ST.chip}">${e(c)}</span>`).join('');
  let inner = `<div style="${ST.q}"><a href="${e(href)}" style="${ST.link}">${e(item.questionText)}</a>${chipHtml}</div>`;
  let text = `  ${item.questionText}${chips.length ? ' [' + chips.join(', ') + ']' : ''}\n    ${href}\n`;
  for (const ans of item.answers) {
    const r = renderAnswerInner(ans);
    inner += r.html;
    text += r.text;
  }
  const html = `<tr><td style="${ST.itemWrapTd}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="${ST.itemBar}">${inner}</td></tr></table></td></tr>`;
  return { html, text };
}

function groupHeading(group, baseUrl) {
  if (group.goalText == null) {
    return { html: row(ST.goalHead, '<strong>At the top level</strong>'), text: 'At the top level\n' };
  }
  const href = conceptUrl(baseUrl, group.goalConceptId, group.goalPath);
  const under = group.parentGoalText ? ` <span style="font-size:15px;color:#6b6b6b;">under ${e(group.parentGoalText)}</span>` : '';
  const html = row(ST.goalHead, `<a href="${e(href)}" style="${ST.link}font-weight:bold;">${e(group.goalText)}</a>${under}`);
  return { html, text: `${group.goalText}${group.parentGoalText ? ' (under ' + group.parentGoalText + ')' : ''}\n  ${href}\n` };
}

// Render "All changes" within a byte budget (HTML bytes of this block). Cuts after a
// complete question; shows a "N more changes under M goals" line when it stops.
function renderAllChanges(section, budgetBytes, baseUrl) {
  const groups = section.digest.groups;
  const totalItems = groups.reduce((n, g) => n + g.items.length, 0);
  if (!groups.length) return { html: '', text: '', moreChanges: 0, moreGoals: 0 };

  const headHtml = row(ST.head, 'All changes');
  let html = headHtml;
  let text = 'ALL CHANGES\n';
  let used = B(headHtml);
  let fullyShownGoals = 0;
  let shownItems = 0;
  let stopped = false;

  for (const g of groups) {
    const head = groupHeading(g, baseUrl);
    const itemParts = g.items.map((it) => renderItem(it, baseUrl));
    const fullHtml = head.html + itemParts.map((p) => p.html).join('');
    const fullBytes = B(fullHtml);
    if (used + fullBytes <= budgetBytes) {
      html += fullHtml;
      text += head.text + itemParts.map((p) => p.text).join('');
      used += fullBytes;
      fullyShownGoals++;
      shownItems += g.items.length;
      continue;
    }
    // Whole group does not fit — show its heading and as many whole questions as fit.
    const headBytes = B(head.html);
    if (used + headBytes <= budgetBytes) {
      let partHtml = head.html, partText = head.text, partBytes = headBytes, here = 0;
      for (const p of itemParts) {
        const pb = B(p.html);
        if (used + partBytes + pb > budgetBytes) break;
        partHtml += p.html; partText += p.text; partBytes += pb; here++;
      }
      if (here > 0) { html += partHtml; text += partText; used += partBytes; shownItems += here; }
    }
    stopped = true;
    break;
  }

  let moreChanges = 0, moreGoals = 0;
  if (stopped || shownItems < totalItems) {
    moreChanges = totalItems - shownItems;
    moreGoals = groups.length - fullyShownGoals;
    const url = sectionSeeUrl(section, baseUrl);
    html += row(ST.moreLine, `${moreChanges} more ${moreChanges === 1 ? 'change' : 'changes'} under ${moreGoals} ${moreGoals === 1 ? 'goal' : 'goals'}. <a href="${e(url)}" style="${ST.link}">See them all on Orca</a>`);
    text += `  ${moreChanges} more ${moreChanges === 1 ? 'change' : 'changes'} under ${moreGoals} ${moreGoals === 1 ? 'goal' : 'goals'}: ${url}\n`;
  }
  return { html, text, moreChanges, moreGoals };
}

// ── Rendering: "Edits to the graph" (each kind capped at EDIT_CAP) ─────────────
function renderEdits(section, baseUrl) {
  const ed = section.digest.edits;
  const seeUrl = sectionSeeUrl(section, baseUrl);
  const qlink = (x) => `<a href="${e(conceptUrl(baseUrl, x.conceptId, x.path))}" style="${ST.link}">${e(x.questionText)}</a>`;
  let html = '';
  let text = '';
  let any = false;

  const capped = (list, render, moreWord) => {
    for (const x of list.slice(0, EDIT_CAP)) { const r = render(x); html += r.html; text += r.text; any = true; }
    if (list.length > EDIT_CAP) {
      const n = list.length - EDIT_CAP;
      html += row(ST.editCount, `and ${n} more ${moreWord}. <a href="${e(seeUrl)}" style="${ST.link}">See them all on Orca</a>`);
      text += `  and ${n} more ${moreWord}: ${seeUrl}\n`;
      any = true;
    }
  };

  capped(ed.moved, (m) => {
    const toG = m.toGoal ? e(m.toGoal) : 'the top level';
    const fromG = m.fromGoalRemoved ? 'a goal since removed' : (m.fromGoal ? e(m.fromGoal) : 'the top level');
    return {
      html: row(ST.editRow, `${qlink(m)} ${muted('moved from')} ${fromG} ${muted('to')} ${toG}`),
      text: `  Moved: ${m.questionText} (from ${m.fromGoalRemoved ? 'a goal since removed' : (m.fromGoal || 'the top level')} to ${m.toGoal || 'the top level'})\n    ${conceptUrl(baseUrl, m.conceptId, m.path)}\n`,
    };
  }, 'moved questions');

  capped(ed.reworded, (r) => {
    // Phase 81a: an erased wording reads "earlier wording removed" (identical to the
    // "What changed" page); when the newer wording was erased, link the current name.
    const fromTxt = r.from == null ? 'earlier wording removed' : r.from;
    const toTxt = r.to == null ? (r.questionText || '') : r.to;
    const fromHtml = r.from == null ? muted(e(fromTxt)) : e(fromTxt);
    return {
      html: row(ST.editRow, `${muted('Reworded:')} ${fromHtml} &rarr; <a href="${e(conceptUrl(baseUrl, r.conceptId, r.path))}" style="${ST.link}">${e(toTxt)}</a>`),
      text: `  Reworded: "${fromTxt}" → "${toTxt}"\n    ${conceptUrl(baseUrl, r.conceptId, r.path)}\n`,
    };
  }, 'reworded questions');

  capped(ed.editedAnswers, (a) => ({
    html: row(ST.editRow, `Edited an answer on ${qlink(a)} ${muted('(' + e(a.fields.join(', ')) + ')')}`),
    text: `  Edited an answer on: ${a.questionText} (${a.fields.join(', ')})\n    ${conceptUrl(baseUrl, a.conceptId, a.path)}\n`,
  }), 'edited answers');

  const countLines = [];
  if (ed.questionsRemoved) countLines.push(`${plur(ed.questionsRemoved, 'question')} removed`);
  if (ed.answersRemoved) countLines.push(`${plur(ed.answersRemoved, 'answer')} removed`);
  if (ed.questionsBroughtBack) countLines.push(`${plur(ed.questionsBroughtBack, 'question')} brought back`);
  if (ed.tagsOrRaisedByChanged) countLines.push(`${ed.tagsOrRaisedByChanged} with tag or raised-by changes`);
  if (countLines.length) { html += row(ST.editCount, e(countLines.join('; ')) + '.'); text += `  ${countLines.join('; ')}.\n`; any = true; }

  if (!any) return { html: '', text: '' };
  return { html: row(ST.head, 'Edits to the graph') + html, text: 'EDITS TO THE GRAPH\n' + text };
}

function reasonLine(section) {
  const name = section.title;
  if (section.frequency === 'weekly') return `You asked for weekly emails about ${name}.`;
  if (section.frequency === 'daily') return `You asked for daily emails about ${name}.`;
  return `You asked to hear about every change to ${name}.`;
}

function buttonRow(section, baseUrl) {
  const url = sectionSeeUrl(section, baseUrl);
  const label = sectionSeeLabel(section);
  return row(ST.buttonTd, `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="${ST.buttonBorder}"><a href="${e(url)}" style="${ST.buttonA}">${e(label)}</a></td></tr></table>`);
}

// A section's fixed header rows (everything but the "All changes" block and button).
function sectionTopRows(section) {
  const html = row(ST.title, e(section.title)) + row(ST.dates, e(formatPeriod(section.periodFrom, section.periodTo))) + row(ST.counts, e(countsSentence(section.digest.counts)));
  const text = `${section.title}\n${formatPeriod(section.periodFrom, section.periodTo)}\n${countsSentence(section.digest.counts)}\n\n`;
  return { html, text };
}

const panel = (inner) => `<tr><td style="${ST.panel}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${inner}</table></td></tr>`;

// The minimal form of a section: title, dates, summary and the "See ..." button only.
function renderSectionMinimal(section, baseUrl) {
  const top = sectionTopRows(section);
  const html = panel(top.html + buttonRow(section, baseUrl));
  const text = `${top.text}${sectionSeeLabel(section)}: ${sectionSeeUrl(section, baseUrl)}\n\n`;
  return { html, text };
}

// ── Subject ────────────────────────────────────────────────────────────────
function buildSubject(sections) {
  if (sections.length === 1) {
    const s = sections[0];
    const d = s.digest;
    const parts = [];
    if (d.counts.papers.total) parts.push(plur(d.counts.papers.total, 'new paper'));
    if (d.counts.newQuestions) parts.push(plur(d.counts.newQuestions, 'new question'));
    if (!parts.length) {
      const edits = d.counts.newAnswersOnExisting + d.edits.moved.length + d.edits.reworded.length + d.edits.editedAnswers.length + d.edits.questionsBroughtBack;
      parts.push(plur(edits, 'edit'));
    }
    return cleanSubject(`${shortenName(s.title)}: ${parts.join(', ')}`);
  }
  const communityIds = new Set(sections.map((s) => s.communityId));
  if (communityIds.size > 1) return `Updates in ${communityIds.size} communities`;
  if (sections.every((s) => s.kind === 'question')) return `Updates to ${sections.length} questions`;
  return cleanSubject(`Updates in ${shortenName(sections[0].title)}`);
}

// ── Top-level builder ────────────────────────────────────────────────────────
function buildUpdateEmail({ sections, baseUrl, stopUrl, profileUrl, postalAddress = '', sizeLimit = SIZE_LIMIT }) {
  baseUrl = (baseUrl || '').replace(/\/+$/, '');
  // Phase 81b: the postal address comes from the sender (UPDATE_EMAILS_POSTAL_ADDRESS);
  // it is one line. Trim it; empty means no address row.
  postalAddress = String(postalAddress == null ? '' : postalAddress).replace(/\s+/g, ' ').trim();
  const subject = buildSubject(sections);

  // Document chrome (fluid table: width 100%, max-width 600px; viewport meta so phones
  // do not scroll sideways).
  const docOpen = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:#faf9f7;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf9f7;"><tr><td align="center" style="padding:16px 8px 32px;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">`;
  const docClose = `</table></td></tr></table></body></html>`;
  const wordmark = row(ST.wordmark, 'orca');

  // Footer (below the white panels). With more than 5 sections, collapse the per-section
  // "You asked for ..." lines into one (fix 2).
  let reasonHtml, reasonText;
  if (sections.length > 5) {
    const hasQ = sections.some((s) => s.kind === 'question');
    const hasC = sections.some((s) => s.kind === 'community');
    const noun = hasQ && hasC ? 'questions and communities' : (hasQ ? 'questions' : 'communities');
    const line = `You asked for email updates about ${sections.length} ${noun} on Orca.`;
    reasonHtml = e(line); reasonText = line;
  } else {
    reasonHtml = sections.map((s) => e(reasonLine(s))).join('<br>');
    reasonText = sections.map((s) => reasonLine(s)).join('\n');
  }
  let footerInner = reasonHtml
    + `<br><a href="${e(stopUrl)}" style="${ST.footerLink}">Stop these emails</a> &middot; <a href="${e(profileUrl)}" style="${ST.footerLink}">Change how often</a>`;
  if (postalAddress) footerInner += `<br>${e(postalAddress)}`;
  footerInner += `<br>Orca, orcaconcepts.org`;
  const footer = row(ST.footer, footerInner);

  let footerText = reasonText + '\n'
    + `Stop these emails: ${stopUrl}\nChange how often: ${profileUrl}\n`
    + (postalAddress ? `${postalAddress}\n` : '') + `Orca, orcaconcepts.org\n`;

  const chromeBytes = B(docOpen) + B(wordmark) + B(footer) + B(docClose);

  // About 16px of page background between the white panels and before the tail line
  // (fix 3). A spacer row in the max-width table (no background → page colour shows).
  const gapRow = '<tr><td height="16" style="height:16px;line-height:16px;font-size:1px;">&nbsp;</td></tr>';
  const gapBytes = B(gapRow);

  // Pre-measure each section's fixed (non-All-changes) and minimal forms.
  const prepared = sections.map((s) => {
    const top = sectionTopRows(s);
    const glance = renderAtAGlance(s, baseUrl);
    const edits = renderEdits(s, baseUrl);
    const btn = buttonRow(s, baseUrl);
    const fixedHtml = panel(top.html + glance.html + edits.html + btn); // without All-changes
    const minimal = renderSectionMinimal(s, baseUrl);
    const hasGroups = s.digest.groups.length > 0;
    return { s, top, glance, edits, btn, fixedBytes: B(fixedHtml), minimalBytes: B(minimal.html), minimal, hasGroups };
  });

  // The tail line shown when some sections are left over. Measured at the widest count
  // as an upper bound for reservations.
  const tailLineHtml = (n) => row(ST.footer, `and ${n} more followed ${n === 1 ? 'question' : 'questions'}. <a href="${e(profileUrl)}" style="${ST.link}">See them on Orca</a>`);
  const tailBytes = B(tailLineHtml(prepared.length));

  // Fix 1: work out showCount — the largest number of LEADING sections whose minimal
  // forms fit together with the chrome, the inter-panel gaps, and the tail line (when
  // sections are left over). Scanning all counts handles the tail dropping out when the
  // whole set fits.
  const baseUsedFor = (c) => {
    const tail = c < prepared.length;
    const partCount = c + (tail ? 1 : 0);
    const gaps = Math.max(0, partCount - 1) * gapBytes;
    let minimals = 0;
    for (let j = 0; j < c; j++) minimals += prepared[j].minimalBytes;
    return chromeBytes + gaps + minimals + (tail ? tailBytes : 0);
  };
  let showCount = 0;
  for (let c = 1; c <= prepared.length; c++) if (baseUsedFor(c) <= sizeLimit) showCount = c;
  if (showCount === 0 && prepared.length > 0) showCount = 1; // always show at least one

  const hasTail = showCount < prepared.length;
  const partCount = showCount + (hasTail ? 1 : 0);
  const fixedGaps = Math.max(0, partCount - 1) * gapBytes;
  let minimalsSum = 0;
  for (let j = 0; j < showCount; j++) minimalsSum += prepared[j].minimalBytes;
  // Room left to upgrade leading sections from minimal to full.
  const extra = Math.max(0, sizeLimit - chromeBytes - fixedGaps - (hasTail ? tailBytes : 0) - minimalsSum);

  const bodyParts = [];
  let bodyText = '';
  let spent = 0;
  for (let i = 0; i < showCount; i++) {
    const p = prepared[i];
    const availableForThisSection = p.minimalBytes + (extra - spent);
    const needFull = p.fixedBytes + (p.hasGroups ? AC_MIN_RESERVE : 0);
    if (availableForThisSection >= needFull) {
      // Full form; the All-changes budget leaves AC_MIN_RESERVE so its "more" line fits.
      const acBudget = Math.max(0, availableForThisSection - p.fixedBytes - AC_MIN_RESERVE);
      const ac = renderAllChanges(p.s, acBudget, baseUrl);
      const html = panel(p.top.html + p.glance.html + ac.html + p.edits.html + p.btn);
      bodyParts.push(html);
      bodyText += p.top.text + p.glance.text + ac.text + (ac.text ? '\n' : '') + p.edits.text + (p.edits.text ? '\n' : '') + `${sectionSeeLabel(p.s)}: ${sectionSeeUrl(p.s, baseUrl)}\n\n`;
      spent += B(html) - p.minimalBytes;
    } else {
      bodyParts.push(p.minimal.html);
      bodyText += p.minimal.text;
    }
  }
  if (hasTail) {
    const remaining = prepared.length - showCount;
    bodyParts.push(tailLineHtml(remaining));
    bodyText += `and ${remaining} more followed ${remaining === 1 ? 'question' : 'questions'}: ${profileUrl}\n`;
  }

  const sep = bodyParts.length > 1 ? gapRow : '';
  const html = docOpen + wordmark + bodyParts.join(sep) + footer + docClose;
  const text = 'orca\n\n' + bodyText + footerText;
  return { subject, html, text };
}

module.exports = { buildUpdateEmail, countsSentence, digestWorthSending, shortenName, formatPeriod, SIZE_LIMIT };
