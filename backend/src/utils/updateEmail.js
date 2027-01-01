// Phase 80b/80c: the email body. A PURE function — no database, no sending — so it can
// be tested on its own. Given the already-built sections (each a buildDigest result plus
// the names/links it needs) it returns { subject, html, text }.
//
// Phase 80c ("Simpler emails with icons") replaced the old wall-of-text body. A section
// now shows: title + dates, then a few counts (each with a small coloured icon), then at
// most 8 highlights (the digest's `topChanges`, each with its icon), then one button to
// the full "What changed" page. "At a glance", "All changes" and "Edits to the graph" and
// the long "under …" text have left the email — the page keeps them.
//
// Rules still in force (PHASE_80_EMAIL_UPDATES.md):
//   - Every piece of graph text is escaped with escapeHtml (it was written by other
//     people). Links are emitted only for http:/https: URLs; anything else is text.
//   - Highlights link to the "What changed" page for a single week; for a longer period
//     they link to each question's own page (jumping within an email is unreliable and a
//     multi-week page has no single week to anchor in).
//   - The WHOLE HTML stays under a byte limit: with many sections the later ones shrink to
//     a title + summary + link, then "and N more followed questions".
//   - Layout, sizes, spacing and colours follow docs/mockups/update-email.html.
//   - No images, no tracking, no italics, no coloured buttons.
//
// The icons are white text on a small coloured square (plain characters, no image or
// SVG). Text beside every icon always says the same thing in words, so the square is only
// a decoration.
//
// IMPORTANT (the $-bug): never build the email with `String.replace(x, userString)` —
// JavaScript treats $&, $$, $', $` and $1 in the replacement as patterns, so a title like
// "Does $L_0$ matter?" would be mangled. Everything here is assembled by array join and
// string concatenation, which are literal.

const { escapeHtml } = require('./email');

// Gmail clips a message around ~102 KB; stop well before that so the plain-text part and
// the trailing "more" lines still fit.
const SIZE_LIMIT = 85 * 1024;

// The postal address shown in the footer comes from the sender
// (UPDATE_EMAILS_POSTAL_ADDRESS), passed in as `postalAddress`. When empty, no address
// line is shown; when set, it appears above "Orca, orcaconcepts.org".

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ── The six change icons (Phase 80c) ─────────────────────────────────────────
// Keep this table in step with frontend/src/components/ChangeIcon.jsx.
const ICONS = {
  added:     { ch: '+',  color: '#2f6b3f' },
  answered:  { ch: '✓', color: '#1f5f8b' }, // ✓
  disagrees: { ch: '≠', color: '#a34a12' }, // ≠
  grouped:   { ch: '⊞', color: '#5f594e' }, // ⊞ (Phase 82)
  moved:     { ch: '→', color: '#5f594e' }, // →
  reworded:  { ch: 'Aa', color: '#5f594e' },
  removed:   { ch: '−', color: '#5f594e' }, // −
};

// ── Small helpers ──────────────────────────────────────────────────────────
const e = (s) => escapeHtml(s == null ? '' : s);
const B = (s) => Buffer.byteLength(s, 'utf8');
// A URL is linkable only when it is http: or https:; everything else is shown as text.
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
const plur = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Phase 85c: the words for a cause on a grouped/moved count line. tidy_up is folded
// away, so only new_work and by_hand ever appear here.
const CAUSE_SHORT = { new_work: 'from new papers', by_hand: 'by hand' };
// A " (…)" suffix from a { new_work, by_hand, unknown } breakdown: a single known cause
// that accounts for every shown change shows its words alone; otherwise counts, largest
// first; unknown is never mentioned; "" when none is known.
function causeBracket(by, total) {
  if (!by) return '';
  const parts = ['new_work', 'by_hand'].filter((k) => by[k] > 0).sort((a, b) => by[b] - by[a]);
  if (!parts.length) return '';
  if (parts.length === 1 && by[parts[0]] === total) return ` (${CAUSE_SHORT[parts[0]]})`;
  return ` (${parts.map((k) => `${by[k]} ${CAUSE_SHORT[k]}`).join(', ')})`;
}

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

// The totals a section shows; derived from the digest if the digest predates Phase 80c
// (the real path always carries digest.totals).
function totalsOf(d) {
  if (d.totals) return d.totals;
  const ed = d.edits || {};
  return {
    firstAnswers: 0,
    disagreements: 0,
    moved: (ed.moved || []).length,
    grouped: 0,
    intermediates: 0,
    newAngles: 0,
    reworded: (ed.reworded || []).length + (ed.editedAnswers || []).length,
    removed: (ed.questionsRemoved || 0) + (ed.answersRemoved || 0),
    broughtBack: ed.questionsBroughtBack || 0,
  };
}

// Is a digest worth an email at all? (Removals and tag-only changes alone do not send.)
function digestWorthSending(d) {
  if (!d) return false;
  return (
    d.counts.newQuestions > 0 ||
    d.counts.newAnswersOnExisting > 0 ||
    // Phase 82: a period that only grouped existing questions is still worth sending
    // (the grouped questions are counted here, since they are no longer "new questions").
    (d.totals && d.totals.grouped > 0) ||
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
function sectionSeeUrl(section, baseUrl) {
  return section.spansWeeks ? changesAllUrl(baseUrl, section.slug) : changesWeekUrl(baseUrl, section.slug, section.changesWeekMonday);
}
// A highlight always links to the question's own page (a reworded/edited/brought-back
// question and most move destinations have no in-page anchor, so a week-page anchor
// would drop the reader at the top of a long page). A top-level move has no page → text.
function highlightHref(section, baseUrl, entry) {
  if (entry.conceptId == null) return null;
  return conceptUrl(baseUrl, entry.conceptId, entry.path);
}

// ── Inline styles (copied from docs/mockups/update-email.html) ────────────────
const FF = "font-family:Georgia,'Times New Roman',serif;";
const WRAP = 'word-break:break-word;overflow-wrap:break-word;';
const ST = {
  wordmark: `${FF}font-size:24px;line-height:30px;font-weight:bold;color:#1a1a1a;padding:0 0 10px 4px;`,
  panel: 'background:#ffffff;border:1px solid #e3e1dc;border-radius:4px;padding:24px 20px 28px;',
  title: `${FF}font-size:24px;line-height:30px;color:#1a1a1a;${WRAP}`,
  dates: `${FF}font-size:15px;line-height:22px;color:#6b6b6b;padding:2px 0 14px;`,
  ownerNote: `${FF}font-size:15px;line-height:22px;color:#333;padding:0 0 14px;${WRAP}`,
  countText: `${FF}font-size:16px;line-height:23px;color:#1a1a1a;${WRAP}`,
  head: `${FF}font-size:20px;line-height:26px;color:#1a1a1a;padding:24px 0 2px;border-bottom:1px solid #e3e1dc;`,
  hLabel: 'font-size:13px;line-height:18px;font-weight:bold;',
  hText: `${FF}font-size:16px;line-height:23px;color:#1a1a1a;${WRAP}`,
  finding: `${FF}font-size:15px;line-height:22px;color:#333;padding-top:2px;${WRAP}`,
  ansMeta: `${FF}font-size:13px;line-height:19px;color:#6b6b6b;padding-top:2px;${WRAP}`,
  summary: `${FF}font-size:16px;line-height:24px;color:#444;padding:2px 0 4px;${WRAP}`,
  tidyLine: `${FF}font-size:14px;line-height:21px;color:#6b6b6b;padding:8px 0 0;${WRAP}`,
  buttonTd: 'padding:26px 0 0;',
  buttonBorder: 'border:1px solid #1a1a1a;border-radius:4px;',
  buttonA: `display:inline-block;padding:10px 18px;${FF}font-size:16px;color:#1a1a1a;text-decoration:none;`,
  link: 'color:#1a1a1a;text-decoration:underline;',
  paperLink: 'color:#333;text-decoration:underline;',
  footer: `${FF}font-size:14px;line-height:22px;color:#6b6b6b;padding:16px 4px 0;${WRAP}`,
  footerLink: 'color:#333;text-decoration:underline;',
};
const row = (style, inner) => `<tr><td style="${style}">${inner}</td></tr>`;

// A 26×26 coloured square with a white glyph. Rendered as a table cell with both the
// `bgcolor` attribute and an inline background so it shows when images/CSS are stripped.
function iconCell(kind) {
  const ic = ICONS[kind] || ICONS.added;
  const fs = ic.ch === 'Aa' ? 13 : 18;
  return `<td width="26" valign="top" style="width:26px;padding:1px 0 0;">`
    + `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="26" style="width:26px;"><tr>`
    + `<td align="center" bgcolor="${ic.color}" width="26" height="26" style="width:26px;height:26px;background:${ic.color};border-radius:4px;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:${fs}px;line-height:26px;font-weight:bold;text-align:center;" aria-hidden="true">${ic.ch}</td>`
    + `</tr></table></td>`;
}
// A row of [icon][gap][body]; `body` is already HTML.
function iconRow(kind, bodyHtml, tdStyle) {
  return `<tr><td style="${tdStyle}"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>`
    + iconCell(kind)
    + `<td width="10" style="width:10px;">&nbsp;</td>`
    + `<td valign="top">${bodyHtml}</td>`
    + `</tr></table></td></tr>`;
}

// ── Counts (icon lines) ───────────────────────────────────────────────────────
function renderCounts(section) {
  const c = section.digest.counts;
  const t = totalsOf(section.digest);
  const p = c.papers;
  const fromPapers = p.total ? `, from ${plur(p.total, 'paper')}` : '';
  const lines = []; // { kind, html, text, split? }
  const bold = (n) => `<strong>${n}</strong>`;

  // The email shows "from N papers" on the new-questions line; the recent/older split is
  // page-only (CommunityChanges), to keep the email to a few plain lines.
  if (c.newQuestions) {
    lines.push({ kind: 'added', html: `${bold(c.newQuestions)} new ${c.newQuestions === 1 ? 'question' : 'questions'}${fromPapers}`, text: `+ ${plur(c.newQuestions, 'new question')}${p.total ? `, from ${plur(p.total, 'paper')}` : ''}` });
  }
  if (c.newAnswersOnExisting) {
    const n = c.newAnswersOnExisting;
    if (c.newQuestions) lines.push({ kind: 'added', html: `${bold(n)} new ${n === 1 ? 'answer' : 'answers'} on existing questions`, text: `+ ${plur(n, 'new answer')} on existing questions` });
    else lines.push({ kind: 'added', html: `${bold(n)} new ${n === 1 ? 'answer' : 'answers'}${fromPapers}`, text: `+ ${plur(n, 'new answer')}${p.total ? `, from ${plur(p.total, 'paper')}` : ''}` });
  }
  if (t.firstAnswers) lines.push({ kind: 'answered', html: `${bold(t.firstAnswers)} open ${t.firstAnswers === 1 ? 'question' : 'questions'} got a first answer`, text: `✓ ${t.firstAnswers} open ${t.firstAnswers === 1 ? 'question got' : 'questions got'} a first answer` });
  if (t.disagreements) lines.push({ kind: 'disagrees', html: `${bold(t.disagreements)} new ${t.disagreements === 1 ? 'disagreement' : 'disagreements'} with earlier work`, text: `≠ ${t.disagreements} new ${t.disagreements === 1 ? 'disagreement' : 'disagreements'} with earlier work` });
  // Phase 82d: grouped (⊞) just before moved (→); moved reads "to a different parent".
  // Phase 85c: the cause (from new papers / by hand) in brackets when it is known.
  if (t.grouped) { const br = causeBracket(t.groupedBy, t.grouped); lines.push({ kind: 'grouped', html: `${bold(t.grouped)} ${t.grouped === 1 ? 'question' : 'questions'} grouped under ${t.intermediates} new intermediate ${t.intermediates === 1 ? 'question' : 'questions'}${br}`, text: `⊞ ${plur(t.grouped, 'question')} grouped under ${t.intermediates} new intermediate ${t.intermediates === 1 ? 'question' : 'questions'}${br}` }); }
  if (t.moved) { const br = causeBracket(t.movedBy, t.moved); lines.push({ kind: 'moved', html: `${bold(t.moved)} ${t.moved === 1 ? 'question' : 'questions'} moved to a different parent${br}`, text: `→ ${plur(t.moved, 'question')} moved to a different parent${br}` }); }
  if (t.reworded) lines.push({ kind: 'reworded', html: `${bold(t.reworded)} ${t.reworded === 1 ? 'question or answer' : 'questions or answers'} reworded`, text: `Aa ${t.reworded} ${t.reworded === 1 ? 'question or answer' : 'questions or answers'} reworded` });
  if (t.removed) lines.push({ kind: 'removed', html: `${bold(t.removed)} ${t.removed === 1 ? 'question or answer' : 'questions or answers'} removed`, text: `− ${t.removed} ${t.removed === 1 ? 'question or answer' : 'questions or answers'} removed` });
  if (t.broughtBack) lines.push({ kind: 'added', html: `${bold(t.broughtBack)} ${t.broughtBack === 1 ? 'question' : 'questions'} brought back`, text: `+ ${plur(t.broughtBack, 'question')} brought back` });

  let html = '', text = '';
  for (const ln of lines) {
    html += iconRow(ln.kind, `<div style="${ST.countText}">${ln.html}</div>`, 'padding:4px 0;');
    text += `${ln.text}\n`;
  }
  // Phase 85c: one muted line (no icon) for the folded tidying, after the counts.
  const td = section.digest.tidied;
  if (td && (td.grouped || td.moved)) {
    const bits = [];
    if (td.grouped) bits.push(`${plur(td.grouped, 'question')} grouped`);
    if (td.moved) bits.push(`${plur(td.moved, 'question')} moved`);
    const line = `The graph was also tidied up: ${bits.join(', ')}.`;
    html += row(ST.tidyLine, e(line));
    text += `${line}\n`;
  }
  return { html, text };
}

// A one-line plain summary (minimal form, and the plain-text part): the first few count
// phrases without icons.
function summaryPhrases(d) {
  const c = d.counts, t = totalsOf(d);
  const out = [];
  if (c.newQuestions) out.push(plur(c.newQuestions, 'new question'));
  if (c.newAnswersOnExisting) out.push(plur(c.newAnswersOnExisting, 'new answer'));
  if (t.firstAnswers) out.push(`${t.firstAnswers} first ${t.firstAnswers === 1 ? 'answer' : 'answers'}`);
  if (t.disagreements) out.push(plur(t.disagreements, 'disagreement'));
  if (t.grouped) out.push(`${t.grouped} grouped`);
  if (t.moved) out.push(`${t.moved} moved`);
  if (t.reworded) out.push(`${t.reworded} reworded`);
  if (t.removed) out.push(`${t.removed} removed`);
  if (t.broughtBack) out.push(`${t.broughtBack} brought back`);
  return out;
}
function summaryLine(d) {
  const ph = summaryPhrases(d).slice(0, 3);
  return ph.length ? ph.join(', ') + '.' : '';
}

// ── Highlights (topChanges) ───────────────────────────────────────────────────
function paperMeta(paper) {
  const u = safeUrl(paper.url);
  const titleText = paper.title || (u || '');
  const bits = [];
  const tBits = [];
  if (titleText) { bits.push(u ? `<a href="${e(u)}" style="${ST.paperLink}">${e(titleText)}</a>` : e(titleText)); tBits.push(titleText + (u ? ` <${u}>` : '')); }
  if (paper.publisher) { bits.push(e(paper.publisher)); tBits.push(paper.publisher); }
  if (paper.publishedOn) { bits.push(e(paper.publishedOn)); tBits.push(paper.publishedOn); }
  return { html: bits.length ? `<div style="${ST.ansMeta}">${bits.join(' &middot; ')}</div>` : '', text: tBits.length ? `    ${tBits.join(' · ')}\n` : '' };
}

function renderHighlights(section, baseUrl, maxEntries) {
  const all = section.digest.topChanges || [];
  if (!all.length) return { html: '', text: '' };
  // When we can show fewer than all, keep the maxEntries LOWEST-rank entries (the fixed
  // picking order), then show them in kind order (the order topChanges is returned in).
  let tc = all;
  if (all.length > maxEntries) {
    const keep = new Set(all.slice().sort((x, y) => (x.rank || 999) - (y.rank || 999)).slice(0, maxEntries));
    tc = all.filter((en) => keep.has(en));
  }
  // "Changes" only when the digest holds nothing more AND we are showing every entry here.
  const heading = (section.digest.topChangesAreAll && tc.length === all.length) ? 'Changes' : 'Highlights';
  let html = row(ST.head, e(heading));
  let text = `${heading.toUpperCase()}\n`;
  tc.forEach((en, idx) => {
    const ic = ICONS[en.type] || ICONS.added;
    const href = highlightHref(section, baseUrl, en);
    const linkHtml = href ? `<a href="${e(href)}" style="${ST.link}">${e(en.text)}</a>` : e(en.text);
    let body = `<div style="${FF}${ST.hLabel}color:${ic.color};">${e(en.label)}</div>`
      + `<div style="${ST.hText}">${linkHtml}</div>`;
    if (en.finding) body += `<div style="${ST.finding}">${e(en.finding)}</div>`;
    if (en.paper) body += paperMeta(en.paper).html;
    // The heading already has a bottom border; the first entry drops its top border so
    // there are not two lines close together under the heading.
    html += iconRow(en.type, body, idx === 0 ? 'padding:12px 0;' : 'padding:12px 0;border-top:1px solid #e2ded6;');
    text += `  [${en.label}] ${en.text}\n`;
    if (en.finding) text += `    ${en.finding}\n`;
    if (en.paper) text += paperMeta(en.paper).text;
    if (href) text += `    ${href}\n`;
  });
  return { html, text };
}

// ── Section chrome ─────────────────────────────────────────────────────────
function sectionTopRows(section) {
  const html = row(ST.title, e(section.title)) + row(ST.dates, e(formatPeriod(section.periodFrom, section.periodTo)));
  const text = `${section.title}\n${formatPeriod(section.periodFrom, section.periodTo)}\n`;
  return { html, text };
}
// Phase 89a: the owner's note for the week, shown between the dates and the counts in
// the full form of a community section only. Its beginning (200 chars, cut at a word
// with "…"), escaped like all other text, prefixed "From the owners: ".
function noteRows(section) {
  const raw = section.ownerNote;
  if (!raw || !String(raw).trim()) return { html: '', text: '' };
  const short = shortenName(raw, 200);
  const html = row(ST.ownerNote, `From the owners: ${e(short)}`);
  const text = `From the owners: ${short}\n`;
  return { html, text };
}
function buttonRow(section, baseUrl) {
  const url = sectionSeeUrl(section, baseUrl);
  const label = 'See all changes on Orca';
  return row(ST.buttonTd, `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="${ST.buttonBorder}"><a href="${e(url)}" style="${ST.buttonA}">${e(label)}</a></td></tr></table>`);
}
const panel = (inner) => `<tr><td style="${ST.panel}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${inner}</table></td></tr>`;

function renderSectionFull(section, maxHighlights, baseUrl) {
  const top = sectionTopRows(section);
  const note = noteRows(section); // Phase 89a
  const counts = renderCounts(section);
  const hi = renderHighlights(section, baseUrl, maxHighlights);
  const btn = buttonRow(section, baseUrl);
  const html = panel(top.html + note.html + counts.html + hi.html + btn);
  const text = `${top.text}${note.text}${counts.text}${counts.text ? '\n' : ''}${hi.text}${hi.text ? '\n' : ''}See all changes on Orca: ${sectionSeeUrl(section, baseUrl)}\n\n`;
  return { html, text };
}
function renderSectionMinimal(section, baseUrl) {
  const top = sectionTopRows(section);
  const sum = summaryLine(section.digest);
  const html = panel(top.html + (sum ? row(ST.summary, e(sum)) : '') + buttonRow(section, baseUrl));
  const text = `${top.text}${sum ? sum + '\n' : ''}See all changes on Orca: ${sectionSeeUrl(section, baseUrl)}\n\n`;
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
      // Phase 82: count grouped questions in the "N edits" fallback too, so a period
      // that only grouped questions never shows "0 edits".
      const grouped = (d.totals && d.totals.grouped) || 0;
      const edits = d.counts.newAnswersOnExisting + grouped + d.edits.moved.length + d.edits.reworded.length + d.edits.editedAnswers.length + d.edits.questionsBroughtBack;
      parts.push(plur(edits, 'edit'));
    }
    return cleanSubject(`${shortenName(s.title)}: ${parts.join(', ')}`);
  }
  const communityIds = new Set(sections.map((s) => s.communityId));
  if (communityIds.size > 1) return `Updates in ${communityIds.size} communities`;
  if (sections.every((s) => s.kind === 'question')) return `Updates to ${sections.length} questions`;
  return cleanSubject(`Updates in ${shortenName(sections[0].title)}`);
}

function reasonLine(section) {
  // Phase 80c: a followed question's name can end with "?"/"!"/"." — do not add a second
  // full stop, and shorten a long name (~100 chars) with shortenName (which ends in "…").
  const name = shortenName(section.title, 100);
  const dot = /[.?!…]$/.test(name) ? '' : '.';
  if (section.frequency === 'weekly') return `You asked for weekly emails about ${name}${dot}`;
  if (section.frequency === 'daily') return `You asked for daily emails about ${name}${dot}`;
  return `You asked to hear about every change to ${name}${dot}`;
}

// ── Top-level builder ────────────────────────────────────────────────────────
function buildUpdateEmail({ sections, baseUrl, stopUrl, profileUrl, postalAddress = '', sizeLimit = SIZE_LIMIT }) {
  baseUrl = (baseUrl || '').replace(/\/+$/, '');
  postalAddress = String(postalAddress == null ? '' : postalAddress).replace(/\s+/g, ' ').trim();
  const subject = buildSubject(sections);

  const docOpen = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:#faf9f7;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf9f7;"><tr><td align="center" style="padding:16px 8px 32px;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">`;
  const docClose = `</table></td></tr></table></body></html>`;
  const wordmark = row(ST.wordmark, 'orca');

  // Footer. With more than 5 sections, collapse the per-section "You asked for ..." lines.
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

  // ~16px of page background between the panels and before the tail line.
  const gapRow = '<tr><td height="16" style="height:16px;line-height:16px;font-size:1px;">&nbsp;</td></tr>';
  const gapBytes = B(gapRow);

  const maxHighlights = sections.length === 1 ? 8 : 4;
  const prepared = sections.map((s) => {
    const full = renderSectionFull(s, maxHighlights, baseUrl);
    const minimal = renderSectionMinimal(s, baseUrl);
    return { s, full, minimal, fullBytes: B(full.html), minimalBytes: B(minimal.html) };
  });

  const tailLineHtml = (n) => row(ST.footer, `and ${n} more followed ${n === 1 ? 'question' : 'questions'}. <a href="${e(profileUrl)}" style="${ST.link}">See them on Orca</a>`);
  const tailBytes = B(tailLineHtml(prepared.length));

  // showCount = the most LEADING sections whose minimal forms fit with the chrome, the
  // inter-panel gaps and the tail line (when sections are left over).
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
  if (showCount === 0 && prepared.length > 0) showCount = 1;

  const hasTail = showCount < prepared.length;
  const partCount = showCount + (hasTail ? 1 : 0);
  const fixedGaps = Math.max(0, partCount - 1) * gapBytes;
  let minimalsSum = 0;
  for (let j = 0; j < showCount; j++) minimalsSum += prepared[j].minimalBytes;
  const extra = Math.max(0, sizeLimit - chromeBytes - fixedGaps - (hasTail ? tailBytes : 0) - minimalsSum);

  const bodyParts = [];
  let bodyText = '';
  let spent = 0;
  for (let i = 0; i < showCount; i++) {
    const p = prepared[i];
    const upgradeCost = p.fullBytes - p.minimalBytes;
    if (upgradeCost <= extra - spent) {
      bodyParts.push(p.full.html);
      bodyText += p.full.text;
      spent += upgradeCost;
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

module.exports = { buildUpdateEmail, digestWorthSending, summaryPhrases, shortenName, formatPeriod, ICONS, SIZE_LIMIT };
