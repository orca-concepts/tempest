import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { communitiesAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import useIsPhone from '../utils/useIsPhone';
import FollowButton from '../components/FollowButton';
import ChangeIcon, { CHANGE_ICONS } from '../components/ChangeIcon';
import WeekNote from '../components/WeekNote';

// Phase 82c: the "What changed" dashboard for a curated community. A row of count
// cards (each opens its complete list in place of the tiles), example tiles, and an
// "All changes by parent question" column. Read-only, guest-friendly, full width
// (mounted in AppShell like the static pages). House style: Georgia stack, inline
// styles, warm panels, underlined links; the only colour is the change icons.

const FONT = '"EB Garamond", Georgia, serif';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ROW_LIMIT = 40;        // lists: show 40 rows, then "Show all N"
const BYPARENT_LIMIT = 12;   // All changes: show 12 rows, then "Show all N"
const NARROW = 1000;         // below this page width, tiles stack and All changes drops below

function parsePath(pathname) {
  const m = pathname.match(/^\/c\/([^/]+)\/changes(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  return m ? { slug: m[1], week: m[2] || null } : { slug: null, week: null };
}
function fmtDate(ymd) {
  if (!ymd) return '';
  const [y, mo, d] = ymd.split('-').map(Number);
  return `${MONTHS[mo - 1]} ${d}, ${y}`;
}
// Short label for the week <select> ("Dec 28 to Jan 3").
function fmtShortRange(weekYmd, weekEndYmd) {
  const start = new Date(weekYmd + 'T00:00:00Z');
  const end = new Date(new Date(weekEndYmd + 'T00:00:00Z').getTime() - 86400000);
  const s = `${MONTHS[start.getUTCMonth()].slice(0, 3)} ${start.getUTCDate()}`;
  const e = `${MONTHS[end.getUTCMonth()].slice(0, 3)} ${end.getUTCDate()}`;
  return `${s} to ${e}`;
}
const conceptHref = (conceptId, path) => `/concept/${conceptId}?path=${(path || []).join(',')}`;
const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim());
const plur = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Phase 89b: the label for the shown week's download line.
function downloadWeekLabel(wk, weekEnd, isCurrentWeek) {
  if (isCurrentWeek) return 'This week so far';
  const start = new Date(wk + 'T00:00:00Z');
  const end = new Date(new Date(weekEnd + 'T00:00:00Z').getTime() - 86400000); // last real day
  const sm = start.getUTCMonth(), sd = start.getUTCDate();
  const em = end.getUTCMonth(), ed = end.getUTCDate();
  const y = end.getUTCFullYear();
  return sm === em ? `${MONTHS[sm]} ${sd} to ${ed}, ${y}` : `${MONTHS[sm]} ${sd} to ${MONTHS[em]} ${ed}, ${y}`;
}

// The "Download these changes" block at the very end of the page (shown even when a list
// is open; never when the community has no changes at all).
function DownloadBlock({ community, wk, weekEnd, isCurrentWeek, weeks, historyStartedOn }) {
  const weekLabel = downloadWeekLabel(wk, weekEnd, isCurrentWeek);
  const hasMany = weeks && weeks.length > 1;
  const csvWeek = communitiesAPI.changesDownloadUrl(community.slug, 'csv', wk);
  const jsonWeek = communitiesAPI.changesDownloadUrl(community.slug, 'json', wk);
  const csvAll = communitiesAPI.changesDownloadUrl(community.slug, 'csv');
  const jsonAll = communitiesAPI.changesDownloadUrl(community.slug, 'json');
  return (
    <section style={styles.download}>
      <h2 style={styles.downloadHead}>Download these changes</h2>
      <div style={styles.downloadLine}>
        {weekLabel}: <a href={csvWeek} download style={styles.link}>Spreadsheet (CSV)</a> · <a href={jsonWeek} download style={styles.link}>Data (JSON)</a>
      </div>
      {hasMany && historyStartedOn && (
        <div style={styles.downloadLine}>
          Everything since {fmtDate(historyStartedOn)}: <a href={csvAll} download style={styles.link}>Spreadsheet (CSV)</a> · <a href={jsonAll} download style={styles.link}>Data (JSON)</a>
        </div>
      )}
      <div style={styles.downloadNote}>
        Free to reuse with credit to {community.name} and Orca (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer" style={styles.link}>CC BY 4.0</a>). Removed questions, earlier wording and names of people are not in it.
      </div>
    </section>
  );
}

// Phase 85c: the words for each cause, in one place. `short` goes on a card's second
// line and in the count breakdown; `because` goes on an opened "Because of:" line.
// `tidy_up` never reaches a shown card (it is folded into the quiet line), but is kept
// here for completeness.
const CAUSES = {
  new_work: { short: 'from new papers', because: 'new papers' },
  by_hand: { short: 'by hand', because: 'an edit by hand' },
  tidy_up: { short: 'tidying up', because: 'tidying up' },
};
// A card's second line from a { new_work, by_hand, unknown } breakdown: a single known
// cause that covers everything shows its words alone ("from new papers"); otherwise
// counts are shown ("3 from new papers, 1 by hand"), largest first, so a few known causes
// never seem to speak for the rest; unknown is never mentioned; "" when none is known.
function causeSummary(by) {
  if (!by) return '';
  const parts = ['new_work', 'by_hand'].filter((k) => by[k] > 0).sort((a, b) => by[b] - by[a]);
  if (!parts.length) return '';
  if (parts.length === 1 && !by.unknown) return CAUSES[parts[0]].short;
  return parts.map((k) => `${by[k]} ${CAUSES[k].short}`).join(', ');
}

// Below NARROW the layout collapses to one column (tiles stacked, All changes last).
function useNarrow() {
  const [n, setN] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= NARROW : false));
  useEffect(() => {
    const on = () => setN(window.innerWidth <= NARROW);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return n;
}

// A plain link to a question/goal in Orca, same tab.
function QLink({ conceptId, path, children }) {
  if (conceptId == null) return <span>{children}</span>;
  return <a href={conceptHref(conceptId, path)} style={styles.link}>{children}</a>;
}
// A paper link (new tab) or plain text, clamped to one line.
function Paper({ paper, clamp }) {
  if (!paper) return null;
  const u = isHttp(paper.url) ? paper.url.trim() : null;
  const title = paper.title || paper.url || '';
  return (
    <div style={clamp ? { ...styles.paperMeta, ...clamp1 } : styles.paperMeta}>
      {title && (u
        ? <a href={u} target="_blank" rel="noopener noreferrer" style={styles.paperLink}>{title}</a>
        : <span>{title}</span>)}
      {paper.publisher && <span style={styles.muted}> · {paper.publisher}</span>}
      {paper.publishedOn && <span style={styles.muted}> · {paper.publishedOn}</span>}
    </div>
  );
}

// One question-with-finding-and-paper line (used by several lists).
function EntryRow({ entry }) {
  return (
    <div style={styles.entry}>
      <div style={styles.entryQ}><QLink conceptId={entry.conceptId} path={entry.path}>{entry.text}</QLink></div>
      {entry.finding && <div style={styles.finding}>{entry.finding}</div>}
      <Paper paper={entry.paper} />
    </div>
  );
}

// The seven count cards. type → change-icon key; left out when count is 0.
function cardConfigs(digest) {
  const c = digest.counts, t = digest.totals || {}, p = c.papers;
  const cards = [];
  if (c.newQuestions || c.newAnswersOnExisting) {
    if (c.newQuestions) {
      let line = p.total ? `from ${plur(p.total, 'paper')}` : '';
      if (c.newAnswersOnExisting) line += `${line ? ', and ' : ''}${c.newAnswersOnExisting} new ${c.newAnswersOnExisting === 1 ? 'answer' : 'answers'}`;
      cards.push({ key: 'newQuestions', icon: 'added', number: c.newQuestions, name: c.newQuestions === 1 ? 'New question' : 'New questions', line });
    } else {
      cards.push({ key: 'newQuestions', icon: 'added', number: c.newAnswersOnExisting, name: c.newAnswersOnExisting === 1 ? 'New answer' : 'New answers', line: p.total ? `from ${plur(p.total, 'paper')}` : '' });
    }
  }
  if (t.firstAnswers) cards.push({ key: 'firstAnswers', icon: 'answered', number: t.firstAnswers, name: t.firstAnswers === 1 ? 'First answer' : 'First answers', line: `open ${t.firstAnswers === 1 ? 'question' : 'questions'} answered` });
  if (t.disagreements) cards.push({ key: 'disagreements', icon: 'disagrees', number: t.disagreements, name: t.disagreements === 1 ? 'Disagreement' : 'Disagreements', line: 'with earlier work' });
  if (t.newAngles) cards.push({ key: 'newAngles', icon: 'angle', number: t.newAngles, name: t.newAngles === 1 ? 'New angle' : 'New angles', line: 'not covered before' });
  if (t.grouped) cards.push({ key: 'grouped', icon: 'grouped', number: t.grouped, name: 'Grouped', line: `under ${t.intermediates} new ${t.intermediates === 1 ? 'question' : 'questions'}`, causeLine: causeSummary(t.groupedBy) });
  if (t.moved) cards.push({ key: 'moved', icon: 'moved', number: t.moved, name: 'Moved', line: 'to a different parent', causeLine: causeSummary(t.movedBy) });
  const newTagGroupN = (digest.edits.newTagGroups || []).length;
  const editOnlyN = (t.reworded || 0) + (t.removed || 0) + (t.broughtBack || 0);
  // Corrected dates are one edit, however many papers they touch.
  const datesN = digest.edits.datesCorrected > 0 ? 1 : 0;
  const otherN = editOnlyN + newTagGroupN + datesN;
  if (otherN) {
    // When nothing but new tag groups, say so (a new tag group is one edit, not thousands).
    const quiet = [newTagGroupN > 0 && (newTagGroupN === 1 ? 'new tag group' : 'new tag groups'), datesN > 0 && 'corrected dates'].filter(Boolean).join(' and ');
    const line = editOnlyN === 0 ? quiet : 'reworded, edited or removed';
    cards.push({ key: 'other', icon: 'reworded', number: otherN, name: 'Other edits', line });
  }
  return cards;
}

// A list wrapper that shows ROW_LIMIT rows then "Show all N".
function LimitedList({ count, children, limit = ROW_LIMIT }) {
  const [all, setAll] = useState(false);
  const kids = React.Children.toArray(children);
  const shown = all ? kids : kids.slice(0, limit);
  return (
    <>
      {shown}
      {kids.length > limit && !all && (
        <button style={styles.moreBtn} onClick={() => setAll(true)}>Show all {count}</button>
      )}
    </>
  );
}

// A row that starts closed and builds its contents only when opened. `summary` and
// `secondLine` are PLAIN (no links) so the whole header is a valid <button>; the
// question's link goes first inside the opened body (D1).
function Expandable({ summary, secondLine, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={styles.exRow}>
      <button style={styles.exHead} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span style={styles.exCaret}>{open ? '▾' : '▸'}</span>
        <span style={styles.exSummaryWrap}>
          <span style={styles.exSummary}>{summary}</span>
          {secondLine && <span style={styles.exSecond}>{secondLine}</span>}
        </span>
      </button>
      {open && <div style={styles.exBody}>{children}</div>}
    </div>
  );
}

// ── The individual lists ──────────────────────────────────────────────────────
function ListDisagreementsOrFirst({ entries }) {
  return <LimitedList count={entries.length}>{entries.map((en) => <EntryRow key={en.edgeId} entry={en} />)}</LimitedList>;
}

function ListNewAngles({ angles }) {
  return (
    <LimitedList count={angles.length}>
      {angles.map((a, i) => (
        <div key={i} style={styles.angleGroup}>
          <div style={styles.angleParent}><QLink conceptId={a.parent.conceptId} path={a.parent.path}>{a.parent.text}</QLink></div>
          <div style={styles.angleText}>New angle: {a.text}</div>
          {a.questions.map((q) => <EntryRow key={q.edgeId} entry={q} />)}
        </div>
      ))}
    </LimitedList>
  );
}

// "20 recent papers, 15 older" from counts.papers (zeros omitted; undated if any).
function papersNote(papers) {
  if (!papers) return '';
  const bits = [];
  if (papers.recent) bits.push(`${papers.recent} recent ${papers.recent === 1 ? 'paper' : 'papers'}`);
  if (papers.older) bits.push(`${papers.older} older`);
  if (papers.undated) bits.push(`${papers.undated} undated`);
  return bits.join(', ');
}

function ListNewQuestions({ list, papers }) {
  const rows = [...list.papers];
  const hasOther = list.other && list.other.length > 0;
  const note = papersNote(papers);
  return (
    <>
      {note && <div style={styles.listNote}>{note}</div>}
      <LimitedList count={rows.length + (hasOther ? 1 : 0)}>
        {rows.map((p, i) => (
          <Expandable
            key={i}
            summary={<span><strong>{p.title || p.url}</strong>{p.publishedOn && <span style={styles.muted}> · {p.publishedOn}</span>} <span style={styles.plusN}>+{p.entries.length}</span></span>}
          >
            {isHttp(p.url) && <div style={styles.paperMeta}><a href={p.url.trim()} target="_blank" rel="noopener noreferrer" style={styles.paperLink}>Open the paper</a></div>}
            {p.entries.map((en) => (
              <div key={en.edgeId} style={styles.entry}>
                <div style={styles.entryQ}><QLink conceptId={en.conceptId} path={en.path}>{en.text}</QLink>{en.onExisting && <span style={styles.chip}>New answer on an existing question</span>}</div>
                {en.finding && <div style={styles.finding}>{en.finding}</div>}
              </div>
            ))}
          </Expandable>
        ))}
        {hasOther && (
          <Expandable summary={<span>Not from a paper <span style={styles.plusN}>+{list.other.length}</span></span>}>
            {list.other.map((en) => <EntryRow key={en.edgeId} entry={en} />)}
          </Expandable>
        )}
      </LimitedList>
    </>
  );
}

function ListGrouped({ groups }) {
  return (
    <>
      <div style={styles.listNote}>These kept their parent. A long list was split up by adding new intermediate questions between the parent and its questions.</div>
      <LimitedList count={groups.length}>
        {groups.map((g, i) => (
          <Expandable
            key={i}
            summary={g.parent ? g.parent.text : 'The top level'}
            secondLine={`${g.count} ${g.count === 1 ? 'question' : 'questions'} grouped under ${g.intermediates.length} new intermediate ${g.intermediates.length === 1 ? 'question' : 'questions'}`}
          >
            {g.parent && <div style={styles.bodyLink}><QLink conceptId={g.parent.conceptId} path={g.parent.path}>Open this question</QLink></div>}
            <IntermediateList intermediates={g.intermediates} />
          </Expandable>
        ))}
      </LimitedList>
    </>
  );
}

function IntermediateList({ intermediates }) {
  const [all, setAll] = useState(false);
  const shown = all ? intermediates : intermediates.slice(0, 3);
  return (
    <>
      {shown.map((im, i) => <IntermediateRow key={i} im={im} />)}
      {intermediates.length > 3 && !all && (
        <button style={styles.moreBtn} onClick={() => setAll(true)}>Show all {intermediates.length}</button>
      )}
    </>
  );
}

function IntermediateRow({ im }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={styles.intermediate}>
      <div style={styles.intermediateQ}><QLink conceptId={im.conceptId} path={im.path}>{im.text}</QLink></div>
      {im.reason && <div style={styles.finding}>Why: {im.reason}</div>}
      {im.cause && CAUSES[im.cause] && im.cause !== 'unknown' && <div style={styles.because}>Because of: {CAUSES[im.cause].because}</div>}
      {im.questions.length > 0 && (
        <button style={styles.showBtn} onClick={() => setOpen((v) => !v)}>{open ? 'Hide' : `${im.questions.length} ${im.questions.length === 1 ? 'question' : 'questions'} under it`}</button>
      )}
      {open && (
        <div style={styles.moveList}>
          {im.questions.map((q, j) => <div key={j} style={styles.moveListItem}><QLink conceptId={q.conceptId} path={q.path}>{q.text}</QLink></div>)}
        </div>
      )}
    </div>
  );
}

function ListMoved({ moved }) {
  return (
    <>
      <div style={styles.listNote}>These left their old parent for one that fits better.</div>
      <LimitedList count={moved.length}>
        {moved.map((m) => (
          <Expandable key={m.edgeId} summary={m.questionText}>
            <div style={styles.bodyLink}><QLink conceptId={m.conceptId} path={m.path}>Open this question</QLink></div>
            <div style={styles.kv}><strong>From:</strong> {m.fromGoalRemoved ? 'a question since removed' : (m.fromGoal || 'the top level')}</div>
            <div style={styles.kv}><strong>To:</strong> {m.toGoalConceptId != null ? <QLink conceptId={m.toGoalConceptId} path={m.toGoalPath}>{m.toGoal}</QLink> : 'the top level'}</div>
            {m.reason && <div style={styles.kv}><strong>Why:</strong> {m.reason}</div>}
            {m.cause && CAUSES[m.cause] && m.cause !== 'unknown' && <div style={styles.kv}><strong>Because of:</strong> {CAUSES[m.cause].because}</div>}
          </Expandable>
        ))}
      </LimitedList>
    </>
  );
}

// "Other edits" — what the old "Edits to the graph" showed for reworded / edited /
// removed / brought back / tag-or-raised-by changes.
function ListOther({ digest }) {
  const e = digest.edits;
  const [allReworded, setAllReworded] = useState(false);
  const [allEdited, setAllEdited] = useState(false);
  const shownReworded = allReworded ? e.reworded : e.reworded.slice(0, ROW_LIMIT);
  const shownEdited = allEdited ? e.editedAnswers : e.editedAnswers.slice(0, ROW_LIMIT);
  return (
    <>
      {shownReworded.map((r) => (
        <div key={`r-${r.edgeId}`} style={styles.editRow}>
          <ChangeIcon kind="reworded" size={18} style={{ marginTop: '2px' }} />
          <span style={styles.editText}>
            <QLink conceptId={r.conceptId} path={r.path}>{r.to == null ? r.questionText : r.to}</QLink>
            <span style={styles.muted}> — was: {r.from == null ? 'earlier wording removed' : r.from}</span>
          </span>
        </div>
      ))}
      {e.reworded.length > ROW_LIMIT && !allReworded && <button style={styles.moreBtn} onClick={() => setAllReworded(true)}>Show all {e.reworded.length} reworded</button>}
      {shownEdited.map((a) => (
        <div key={`e-${a.linkId}`} style={styles.editRow}>
          <ChangeIcon kind="reworded" size={18} style={{ marginTop: '2px' }} />
          <span style={styles.editText}><QLink conceptId={a.conceptId} path={a.path}>{a.questionText}</QLink><span style={styles.muted}> — edited answer ({a.fields.join(', ')})</span></span>
        </div>
      ))}
      {e.editedAnswers.length > ROW_LIMIT && !allEdited && <button style={styles.moreBtn} onClick={() => setAllEdited(true)}>Show all {e.editedAnswers.length} edited answers</button>}
      {e.questionsRemoved > 0 && <div style={styles.editRow}><ChangeIcon kind="removed" size={18} style={{ marginTop: '2px' }} /><span style={styles.editText}>{plur(e.questionsRemoved, 'question')} removed</span></div>}
      {e.answersRemoved > 0 && <div style={styles.editRow}><ChangeIcon kind="removed" size={18} style={{ marginTop: '2px' }} /><span style={styles.editText}>{plur(e.answersRemoved, 'answer')} removed</span></div>}
      {e.questionsBroughtBack > 0 && <div style={styles.editRow}><ChangeIcon kind="added" size={18} style={{ marginTop: '2px' }} /><span style={styles.editText}>{plur(e.questionsBroughtBack, 'question')} brought back</span></div>}
      {e.datesCorrected > 0 && <div style={styles.editRow}><span style={styles.editText}>{e.datesCorrected === 1 ? 'The date of 1 paper was corrected' : `The dates of ${plur(e.datesCorrected, 'paper')} were corrected`}</span></div>}
      {e.tagsOrRaisedByChanged > 0 && <div style={styles.editRow}><span style={styles.muted}>{e.tagsOrRaisedByChanged} {e.tagsOrRaisedByChanged === 1 ? 'item' : 'items'} with tag or raised-by changes</span></div>}
      {(e.newTagGroups || []).map((g, i) => (
        <div key={`tg-${i}`} style={styles.editRow}>
          <span style={styles.editText}>New tag group: {g.name}, on {g.count.toLocaleString('en-US')} {g.appliesTo === 'both' ? 'questions and answers' : g.appliesTo === 'answer' ? (g.count === 1 ? 'answer' : 'answers') : (g.count === 1 ? 'question' : 'questions')}</span>
        </div>
      ))}
    </>
  );
}

// Phase 85c: the quiet "also tidied up" line below the columns, and its panel.
function TidyLine({ tidied, onShow }) {
  const bits = [];
  if (tidied.grouped) bits.push(`${tidied.grouped} ${tidied.grouped === 1 ? 'question' : 'questions'} grouped under ${tidied.intermediates} new ${tidied.intermediates === 1 ? 'one' : 'ones'}`);
  if (tidied.moved) bits.push(`${tidied.moved} moved`);
  if (!bits.length) return null;
  return (
    <p style={styles.tidyLine}>
      The graph was also tidied up: {bits.join(', ')}. <button style={styles.tidyBtn} onClick={onShow}>Show them</button>
    </p>
  );
}

function TidiedPanel({ tidied, onBack }) {
  // "Show them" sits at the bottom of the page and this panel opens at the top, so bring
  // its heading into view when it opened above what the reader is looking at.
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current && ref.current.getBoundingClientRect().top < 70) ref.current.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <section ref={ref} style={{ ...styles.panel, scrollMarginTop: '70px' }}>
      <div style={styles.panelHead}>
        <h2 style={styles.h2}>The graph was tidied up</h2>
        <button style={styles.backToOverview} onClick={onBack}>{'←'} Back to overview</button>
      </div>
      {tidied.lists.grouped.length > 0 && (
        <>
          <h3 style={styles.h3}>Grouped</h3>
          <ListGrouped groups={tidied.lists.grouped} />
        </>
      )}
      {tidied.lists.moved.length > 0 && (
        <>
          <h3 style={styles.h3}>Moved</h3>
          <ListMoved moved={tidied.lists.moved} />
        </>
      )}
    </section>
  );
}

function OpenList({ cardKey, digest }) {
  const L = digest.lists;
  if (cardKey === 'disagreements') return <ListDisagreementsOrFirst entries={L.disagreements} />;
  if (cardKey === 'firstAnswers') return <ListDisagreementsOrFirst entries={L.firstAnswers} />;
  if (cardKey === 'newAngles') return <ListNewAngles angles={L.newAngles} />;
  if (cardKey === 'newQuestions') return <ListNewQuestions list={L.newQuestions} papers={digest.counts.papers} />;
  if (cardKey === 'grouped') return <ListGrouped groups={L.grouped} />;
  if (cardKey === 'moved') return <ListMoved moved={L.moved} />;
  if (cardKey === 'other') return <ListOther digest={digest} />;
  return null;
}

// Phase 91: the lists of a section cut down to the questions its sentence cites, one
// entry each, in the sentence's order.
function onlyCited(lists, key, sentence) {
  const pick = (entries, idOf) => sentence.questions.map((q) => entries.find((e) => idOf(e) === q.edgeId)).filter(Boolean);
  if (key === 'newAngles') {
    const single = lists.newAngles.flatMap((a) => a.questions.map((q) => ({ ...a, questions: [q] })));
    return { ...lists, newAngles: pick(single, (a) => a.questions[0].edgeId) };
  }
  if (key === 'newQuestions') {
    const single = lists.newQuestions.papers.flatMap((p) => p.entries.filter((e) => !e.onExisting).map((e) => ({ ...p, entries: [e] })));
    return { ...lists, newQuestions: { papers: pick(single, (p) => p.entries[0].edgeId), other: [] } };
  }
  return { ...lists, [key]: pick(lists[key], (e) => e.edgeId) };
}

// ── Tiles (two entries each, or all that the sentence above them cites) ───────────────────────────────────────────────────
const TILE_ORDER = ['disagreements', 'newAngles', 'firstAnswers', 'newQuestions', 'grouped', 'moved'];

function TileEntry({ q, line, paper, first }) {
  return (
    <div style={first ? styles.tileEntry : styles.tileEntrySep}>
      <div style={styles.tileQ}>{q}</div>
      {line && <div style={styles.tileLine}>{line}</div>}
      {paper && <div style={styles.tilePaper}>{paper}</div>}
    </div>
  );
}

// Phase 91: a sentence or two written by AI above a section. The questions it rests on
// stand right below it: on a tile as the examples, in an opened list as links. `onHide`
// (owners and the admin) takes it away for good, after a question in place.
function SectionSentence({ sentence, withLinks, onHide }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const removeRef = useRef(null);
  const cancelRef = useRef(null);
  const askedRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  useEffect(() => {
    if (asking) { askedRef.current = true; if (cancelRef.current) cancelRef.current.focus(); }
    else if (askedRef.current && removeRef.current) removeRef.current.focus();
  }, [asking]);

  const hide = async () => {
    setBusy(true);
    setError('');
    try {
      await onHide(sentence.id);
    } catch (err) {
      if (aliveRef.current) setError(err.response?.data?.error || 'Could not remove the sentence. Please try again.');
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  return (
    <div style={withLinks ? styles.sentenceWide : styles.sentence}>
      <div style={styles.sentenceHead}>
        <span style={styles.aiNote}>AI-written</span>
        {onHide && !asking && <button ref={removeRef} style={styles.sentenceBtn} onClick={() => { setError(''); setAsking(true); }}>Remove</button>}
        {asking && <span style={styles.sentenceAsk}>Remove this sentence for good?</span>}
      </div>
      {/* On a line of their own: a double click on "Remove" must not reach "Yes, remove". */}
      {asking && (
        <div style={styles.sentenceAnswers}>
          <button style={styles.sentenceBtn} onClick={hide} disabled={busy}>Yes, remove</button>
          <button ref={cancelRef} style={styles.sentenceBtn} onClick={() => setAsking(false)} disabled={busy}>Cancel</button>
        </div>
      )}
      {asking && error && <div style={styles.sentenceError} role="alert">{error}</div>}
      <div style={styles.sentenceText}>{sentence.text}</div>
      {withLinks && (
        <div style={styles.sentenceFrom}>
          <span>Drawn from:</span>
          {sentence.questions.map((q) => <div key={q.edgeId} style={styles.sentenceLink}><QLink conceptId={q.conceptId} path={q.path}>{q.text}</QLink></div>)}
        </div>
      )}
    </div>
  );
}

function Tile({ card, digest, onOpen, onHide }) {
  const sentence = digest.sentences && digest.sentences[card.key];
  const L = sentence ? onlyCited(digest.lists, card.key, sentence) : digest.lists;
  const limit = sentence ? sentence.questions.length : 2;
  let entries = [];
  if (card.key === 'disagreements' || card.key === 'firstAnswers') {
    entries = (L[card.key] || []).slice(0, limit).map((en) => ({ q: <QLink conceptId={en.conceptId} path={en.path}>{en.text}</QLink>, line: en.finding, paper: en.paper && (en.paper.title || en.paper.url) }));
  } else if (card.key === 'newAngles') {
    const shown = (L.newAngles || []).slice(0, limit);
    // Two cited questions can open the same angle; then each is named itself, so that the
    // same lines do not stand there twice.
    const shared = (a) => shown.some((b) => b !== a && b.text === a.text && b.parent.conceptId === a.parent.conceptId);
    entries = shown.map((a) => ({ q: sentence && shared(a) ? <QLink conceptId={a.questions[0].conceptId} path={a.questions[0].path}>{a.questions[0].text}</QLink> : <QLink conceptId={a.parent.conceptId} path={a.parent.path}>{a.parent.text}</QLink>, line: `New angle: ${a.text}`, paper: a.questions[0] && a.questions[0].paper && (a.questions[0].paper.title || a.questions[0].paper.url) }));
  } else if (card.key === 'newQuestions') {
    const picks = [];
    for (const p of (L.newQuestions.papers || [])) { if (picks.length >= limit) break; if (p.entries[0]) picks.push({ e: p.entries[0], paper: p }); }
    if (picks.length < limit && L.newQuestions.other && L.newQuestions.other[0]) picks.push({ e: L.newQuestions.other[0], paper: null });
    entries = picks.map(({ e, paper }) => ({ q: <QLink conceptId={e.conceptId} path={e.path}>{e.text}</QLink>, line: e.finding, paper: paper && (paper.title || paper.url) }));
  } else if (card.key === 'grouped') {
    entries = (L.grouped || []).slice(0, 2).map((g) => ({ q: g.parent ? <QLink conceptId={g.parent.conceptId} path={g.parent.path}>{g.parent.text}</QLink> : 'The top level', line: `${g.count} of its questions ${g.count === 1 ? 'is' : 'are'} now grouped under ${g.intermediates.length} new intermediate ${g.intermediates.length === 1 ? 'question' : 'questions'}.` }));
  } else if (card.key === 'moved') {
    entries = (L.moved || []).slice(0, 2).map((m) => ({ q: <QLink conceptId={m.conceptId} path={m.path}>{m.questionText}</QLink>, line: m.reason ? `Why: ${m.reason}` : `Now under: ${m.toGoalConceptId != null ? m.toGoal : 'the top level'}` }));
  }
  return (
    <div style={styles.tile}>
      <div style={styles.tileHead}>
        <ChangeIcon kind={card.icon} size={20} />
        <span style={styles.tileName}>{card.name}</span>
        <button style={styles.seeAll} onClick={() => onOpen(card.key)}>See all {card.number}</button>
      </div>
      {sentence && <SectionSentence key={sentence.id} sentence={sentence} onHide={onHide} />}
      <div>{entries.map((en, i) => <TileEntry key={i} q={en.q} line={en.line} paper={en.paper} first={i === 0} />)}</div>
    </div>
  );
}

// ── All changes (by parent question) ───────────────────────────────────────────
function ByParentRow({ row, forceOpen }) {
  const [open, setOpen] = useState(!!forceOpen);
  useEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  const chips = [];
  if (row.added) chips.push({ kind: 'added', label: `+ ${row.added}`, sr: `${row.added} new` });
  if (row.disagrees) chips.push({ kind: 'disagrees', label: `≠ ${row.disagrees}`, sr: `${row.disagrees} disagreeing` });
  if (row.grouped) chips.push({ kind: 'grouped', label: `⊞ ${row.grouped}`, sr: `${row.grouped} grouped` });
  if (row.moved) chips.push({ kind: 'moved', label: `→ ${row.moved}`, sr: `${row.moved} moved` });
  if (row.reworded) chips.push({ kind: 'reworded', label: `Aa ${row.reworded}`, sr: `${row.reworded} reworded or edited` });
  const parentId = row.parent && row.parent.edgeId ? `goal-${row.parent.edgeId}` : undefined;
  return (
    <div style={styles.bpRow} id={parentId}>
      <button style={styles.bpHead} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span style={styles.exCaret}>{open ? '▾' : '▸'}</span>
        <span style={open ? styles.bpParent : { ...styles.bpParent, ...clamp2 }}>{row.parent ? row.parent.text : 'The top level'}</span>
        <span style={styles.bpChips}>
          {chips.map((ch, i) => <span key={i} style={{ ...styles.bpChip, color: (CHANGE_ICONS[ch.kind] || CHANGE_ICONS.added).color }}><span aria-hidden="true">{ch.label}</span><span style={styles.sr}>{ch.sr}</span></span>)}
        </span>
      </button>
      {open && (
        <div style={styles.bpItems}>
          {row.parent && <div style={styles.bpItem}><QLink conceptId={row.parent.conceptId} path={row.parent.path}>Open this question</QLink></div>}
          {row.items.map((it, i) => (
            <div key={i} style={styles.bpItem} id={it.kind === 'grouped' ? undefined : `q-${it.edgeId || ''}`}>
              <ChangeIcon kind={it.kind} size={16} style={{ marginTop: '2px' }} />
              <span style={styles.bpItemText}><QLink conceptId={it.conceptId} path={it.path}>{it.text}</QLink></span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AllChanges({ digest, anchor }) {
  const rows = digest.lists.byParent || [];
  const [all, setAll] = useState(false);

  // Resolve a #goal-/#q- anchor to a row index so old links open it even past row 12.
  let targetIdx = -1;
  if (anchor) {
    if (anchor.kind === 'goal') targetIdx = rows.findIndex((r) => r.parent && r.parent.edgeId === anchor.edgeId);
    else targetIdx = rows.findIndex((r) => r.items.some((it) => it.edgeId === anchor.edgeId));
  }

  // A stable string key (the `anchor` object is rebuilt each render) plus a ref so a
  // given link scrolls only once — even after the auto-expand flips `all`.
  const anchorId = anchor ? (anchor.kind === 'goal' ? `goal-${anchor.edgeId}` : `q-${anchor.edgeId}`) : null;
  const scrolledRef = useRef(null);
  useEffect(() => { if (targetIdx >= BYPARENT_LIMIT) setAll(true); }, [targetIdx]);
  useEffect(() => {
    if (!anchorId || targetIdx < 0 || scrolledRef.current === anchorId) return;
    const h = setTimeout(() => {
      const el = document.getElementById(anchorId);
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); scrolledRef.current = anchorId; }
    }, 180);
    return () => clearTimeout(h);
  }, [anchorId, targetIdx, all]);

  if (!rows.length) return <div style={styles.muted}>No changes to group.</div>;
  const shown = all ? rows : rows.slice(0, BYPARENT_LIMIT);
  return (
    <div>
      {shown.map((row, i) => <ByParentRow key={i} row={row} forceOpen={i === targetIdx} />)}
      {rows.length > BYPARENT_LIMIT && !all && (
        <button style={styles.moreBtn} onClick={() => setAll(true)}>Show all {rows.length} parent questions</button>
      )}
    </div>
  );
}

function CommunityChanges({ onRequestLogin }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isGuest } = useAuth();
  const isPhone = useIsPhone();
  const narrow = useNarrow();
  const { slug, week } = parsePath(location.pathname);
  const show = new URLSearchParams(location.search).get('show');

  const [state, setState] = useState({ loading: true, error: null, data: null });
  const reqGen = useRef(0);

  useEffect(() => {
    const gen = ++reqGen.current;
    setState({ loading: true, error: null, data: null });
    if (!slug) { setState({ loading: false, error: 'not_found', data: null }); return; }
    communitiesAPI.getCommunityChanges(slug, week)
      .then((res) => { if (gen === reqGen.current) setState({ loading: false, error: null, data: res.data }); })
      .catch((err) => {
        if (gen !== reqGen.current) return;
        const code = err.response?.data?.code;
        setState({ loading: false, error: err.response?.status === 404 ? (code || 'not_found') : (code || 'error'), data: null });
      });
  }, [slug, week]);

  if (state.loading) return <div style={styles.page}><div style={styles.muted}>Loading…</div></div>;
  if (state.error === 'not_found' || state.error === 'curated_only') {
    return <div style={styles.page}><div style={styles.muted}>This change page is not available.</div></div>;
  }
  if (state.error) return <div style={styles.page}><div style={styles.muted}>Could not load changes.</div></div>;

  const { community, week: wk, weekEnd, isCurrentWeek, weeks, historyStartedOn, digest, note, canEditNote, canHideSentences } = state.data;

  // Phase 91: remove a sentence, then read the week again without leaving the page (another
  // sentence of the same section may now stand there). If that fails, just drop this one.
  const hideSentence = async (id) => {
    const gen = reqGen.current;
    await communitiesAPI.hideSentence(community.id, id);
    let fresh = null;
    try { fresh = (await communitiesAPI.getCommunityChanges(slug, wk)).data; } catch { /* drop it below */ }
    if (gen !== reqGen.current) return;
    setState((s) => {
      if (fresh) return { ...s, data: fresh };
      const sentences = Object.fromEntries(Object.entries(s.data.digest.sentences || {}).filter(([, v]) => v.id !== id));
      return { ...s, data: { ...s.data, digest: { ...s.data.digest, sentences } } };
    });
  };
  const onHide = canHideSentences ? hideSentence : null;

  const goShow = (key) => navigate(`/c/${community.slug}/changes${wk ? `/${wk}` : ''}${key ? `?show=${key}` : ''}`);
  const goWeek = (w) => navigate(`/c/${community.slug}/changes${w ? `/${w}` : ''}`);

  // #goal-/#q- anchor (for old links into All changes).
  let anchor = null;
  const hm = (location.hash || '').match(/^#(q|goal)-(\d+)$/);
  if (hm) anchor = { kind: hm[1], edgeId: parseInt(hm[2], 10) };

  const nothingYet = (
    <div style={styles.muted}>
      {historyStartedOn
        ? `Nothing has changed since ${fmtDate(historyStartedOn)}, when Orca started keeping a history of this community.`
        : 'No changes have been recorded in this community yet.'}
    </div>
  );

  const cards = wk === null ? [] : cardConfigs(digest);
  const openCard = show && cards.find((c) => c.key === show) ? show : null;
  // Phase 85c: the folded tidying (grouped/moved whose cause is tidy_up).
  const tidied = (wk !== null && digest.tidied) || null;
  const hasTidied = !!(tidied && (tidied.grouped > 0 || tidied.moved > 0));
  const openSentence = openCard && digest.sentences ? digest.sentences[openCard] : null;
  const showTidied = show === 'tidied' && hasTidied && !openCard;
  const cols = narrow ? '1fr' : 'minmax(0,1fr) 380px';
  const tileCols = narrow ? '1fr' : 'repeat(2, 1fr)';
  const cardStyle = isPhone ? { ...styles.card, flex: '1 1 46%', maxWidth: 'none' } : styles.card;

  return (
    <div style={styles.page}>
      <div style={styles.topRow}>
        <a href={`/c/${community.slug}`} style={styles.backLink}>{'←'} {community.name}</a>
        <div style={styles.topRight}>
          {wk !== null && weeks && weeks.length > 0 && (
            <label style={styles.weekLabel}>
              Week
              <select value={wk} onChange={(e) => goWeek(e.target.value)} style={styles.weekSelect}>
                {weeks.map((w) => (
                  <option key={w.week} value={w.week}>
                    {fmtShortRange(w.week, w.weekEnd)}{w.week === weeks[0].week && isCurrentWeek ? ' (so far)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <FollowButton communityId={community.id} communityName={community.name} isGuest={isGuest} onRequestLogin={onRequestLogin} />
        </div>
      </div>
      <h1 style={styles.h1}>What changed</h1>

      {wk === null ? nothingYet : (
        <>
          {/* Phase 89a: the owner's note for this week (re-keyed per week). */}
          <WeekNote
            key={`${community.id}-${wk}`}
            communityId={community.id}
            week={wk}
            initialNote={note}
            canEdit={!!canEditNote}
          />

          {/* Count cards */}
          <div style={styles.cards}>
            {cards.map((card) => {
              const color = (CHANGE_ICONS[card.icon] || CHANGE_ICONS.added).color;
              const isOpen = openCard === card.key;
              return (
                <button
                  key={card.key}
                  style={{ ...cardStyle, border: `2px solid ${isOpen ? color : '#dcd8cf'}` }}
                  aria-pressed={isOpen}
                  onClick={() => goShow(isOpen ? null : card.key)}
                >
                  <ChangeIcon kind={card.icon} size={24} style={{ marginTop: '2px' }} />
                  <span style={styles.cardTextCol}>
                    <span style={styles.cardNumber}>{card.number}</span>
                    <span style={styles.cardName}>{card.name}</span>
                    {card.line && <span style={styles.cardLine}>{card.line}</span>}
                    {card.causeLine && <span style={styles.cardCause}>{card.causeLine}</span>}
                  </span>
                </button>
              );
            })}
          </div>

          <div style={{ ...styles.columns, gridTemplateColumns: cols }}>
            {/* Left: an open list, or the tiles */}
            <div>
              {openCard ? (
                <section style={styles.panel}>
                  <div style={styles.panelHead}>
                    <h2 style={styles.h2}>
                      <ChangeIcon kind={cards.find((c) => c.key === openCard).icon} size={20} style={{ marginRight: '8px', verticalAlign: 'middle' }} />
                      {cards.find((c) => c.key === openCard).name} ({cards.find((c) => c.key === openCard).number})
                    </h2>
                    <button style={styles.backToOverview} onClick={() => goShow(null)}>{'←'} Back to overview</button>
                  </div>
                  {openSentence && <SectionSentence key={openSentence.id} sentence={openSentence} withLinks onHide={onHide} />}
                  <OpenList cardKey={openCard} digest={digest} />
                </section>
              ) : showTidied ? (
                <TidiedPanel tidied={tidied} onBack={() => goShow(null)} />
              ) : (
                <div style={{ ...styles.tiles, gridTemplateColumns: tileCols }}>
                  {cards.filter((c) => TILE_ORDER.includes(c.key)).sort((a, b) => TILE_ORDER.indexOf(a.key) - TILE_ORDER.indexOf(b.key)).map((card) => (
                    <Tile key={card.key} card={card} digest={digest} onOpen={goShow} onHide={onHide} />
                  ))}
                  {cards.length === 0 && <div style={styles.muted}>{hasTidied ? 'Nothing new this week.' : 'Nothing changed this week.'}</div>}
                </div>
              )}
            </div>

            {/* Right (or below, when narrow): All changes by parent question */}
            <div>
              <section style={styles.panel}>
                <h2 style={styles.h2}>All changes</h2>
                <div style={styles.byParentIntro}>by parent question</div>
                <AllChanges digest={digest} anchor={anchor} />
              </section>
            </div>
          </div>

          {hasTidied && <TidyLine tidied={tidied} onShow={() => goShow('tidied')} />}

          {digest.sinceRemoved > 0 && (
            <p style={styles.note}>{digest.sinceRemoved} {digest.sinceRemoved === 1 ? 'item' : 'items'} from this week {digest.sinceRemoved === 1 ? 'has' : 'have'} since been removed.</p>
          )}
          {historyStartedOn && wk < historyStartedOn && (
            <p style={styles.note}>Changes have been recorded since {fmtDate(historyStartedOn)}.</p>
          )}

          {/* Phase 89b: the download block, at the very end (also when a list is open). */}
          <DownloadBlock
            community={community}
            wk={wk}
            weekEnd={weekEnd}
            isCurrentWeek={isCurrentWeek}
            weeks={weeks}
            historyStartedOn={historyStartedOn}
          />
        </>
      )}
    </div>
  );
}

const clamp2 = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' };
const clamp1 = { display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden' };

const styles = {
  page: { maxWidth: '1240px', margin: '0 auto', padding: '24px 20px 80px', fontFamily: FONT, color: '#1a1a1a', backgroundColor: '#f4f2ed', lineHeight: 1.5, minHeight: '100vh' },
  topRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '6px' },
  topRight: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
  backLink: { color: '#1a1a1a', textDecoration: 'underline', fontFamily: FONT, fontSize: '15px' },
  weekLabel: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '14px', color: '#555', fontFamily: FONT },
  weekSelect: { padding: '9px 10px', minHeight: '40px', fontFamily: FONT, fontSize: '15px', color: '#1a1a1a', backgroundColor: '#fff', border: '1px solid #dcd8cf', borderRadius: '6px' },
  h1: { fontSize: '30px', fontWeight: 'normal', margin: '6px 0 16px' },
  cards: { display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '22px' },
  card: { display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: '10px', flex: '1 1 150px', minWidth: '150px', maxWidth: '230px', padding: '12px 14px', minHeight: '40px', backgroundColor: '#fff', borderRadius: '6px', cursor: 'pointer', fontFamily: FONT, textAlign: 'left' },
  cardTextCol: { display: 'flex', flexDirection: 'column', minWidth: 0 },
  cardNumber: { fontSize: '26px', lineHeight: 1.1 },
  cardName: { fontSize: '16px', color: '#1a1a1a' },
  cardLine: { fontSize: '14px', color: '#666' },
  cardCause: { fontSize: '13px', color: '#888' },
  columns: { display: 'grid', gap: '20px', alignItems: 'start' },
  tiles: { display: 'grid', gap: '14px' },
  tile: { backgroundColor: '#fff', border: '1px solid #dcd8cf', borderRadius: '6px', padding: '14px 16px' },
  tileHead: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' },
  tileName: { fontSize: '17px', fontWeight: 'bold', color: '#1a1a1a', flex: 1, minWidth: 0 },
  seeAll: { background: 'transparent', border: 'none', color: '#1a1a1a', textDecoration: 'underline', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, padding: '4px 2px', whiteSpace: 'nowrap' },
  aiNote: { fontSize: '13px', color: '#777' },
  sentence: { margin: '2px 0 4px', paddingBottom: '12px', borderBottom: '1px solid #ece8e0' },
  sentenceWide: { margin: '4px 0 14px', paddingBottom: '14px', borderBottom: '1px solid #ece8e0', maxWidth: '760px' },
  sentenceHead: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: '12px' },
  sentenceText: { fontSize: '17px', color: '#1a1a1a', lineHeight: 1.4, marginTop: '2px', overflowWrap: 'anywhere' },
  sentenceFrom: { fontSize: '14px', color: '#777', marginTop: '8px' },
  sentenceLink: { fontSize: '15px', marginTop: '3px' },
  sentenceBtn: { background: 'transparent', border: 'none', color: '#1a1a1a', textDecoration: 'underline', cursor: 'pointer', fontSize: '13px', fontFamily: FONT, padding: '2px' },
  sentenceAsk: { fontSize: '14px', color: '#1a1a1a' },
  sentenceAnswers: { display: 'flex', gap: '18px', margin: '6px 0 8px' },
  sentenceError: { fontSize: '14px', color: '#1a1a1a', marginBottom: '6px' },
  tileEntry: { padding: '12px 0', fontSize: '17px' },
  tileEntrySep: { padding: '12px 0', fontSize: '17px', borderTop: '1px solid #ece8e0' },
  tileQ: { fontSize: '17px', ...clamp2 },
  tileLine: { fontSize: '15px', color: '#444', marginTop: '2px', ...clamp2 },
  tilePaper: { fontSize: '14px', color: '#777', marginTop: '2px', ...clamp1 },
  panel: { backgroundColor: '#fff', border: '1px solid #dcd8cf', borderRadius: '6px', padding: '16px 18px', marginBottom: '16px' },
  panelHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
  h2: { fontSize: '20px', fontWeight: 'normal', margin: '0 0 8px' },
  h3: { fontSize: '17px', fontWeight: 'bold', margin: '14px 0 6px' },
  byParentIntro: { fontSize: '14px', color: '#777', marginTop: '-6px', marginBottom: '8px' },
  backToOverview: { padding: '8px 12px', minHeight: '40px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
  listNote: { fontSize: '14px', color: '#555', marginBottom: '10px' },
  entry: { marginBottom: '12px' },
  entryQ: { fontSize: '17px' },
  finding: { fontSize: '15px', color: '#333', marginTop: '2px' },
  because: { fontSize: '14px', color: '#777', marginTop: '2px' },
  paperMeta: { fontSize: '14px', color: '#666', marginTop: '2px' },
  angleGroup: { marginBottom: '14px', paddingLeft: '10px', borderLeft: '2px solid #e5e2da' },
  angleParent: { fontSize: '17px', fontWeight: 'bold' },
  angleText: { fontSize: '15px', color: '#444', marginBottom: '6px' },
  exRow: { borderTop: '1px solid #eceae4' },
  exHead: { display: 'flex', alignItems: 'flex-start', gap: '8px', width: '100%', minHeight: '40px', textAlign: 'left', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: FONT, fontSize: '17px', color: '#1a1a1a', padding: '8px 0' },
  exCaret: { color: '#888', marginTop: '2px' },
  exSummaryWrap: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' },
  exSummary: { fontSize: '17px' },
  exSecond: { fontSize: '15px', color: '#666', marginTop: '2px' },
  exBody: { paddingLeft: '18px', paddingBottom: '8px' },
  bodyLink: { fontSize: '17px', marginBottom: '6px' },
  plusN: { color: '#777', fontSize: '14px' },
  intermediate: { marginBottom: '10px', paddingLeft: '10px', borderLeft: '2px solid #e5e2da' },
  intermediateQ: { fontSize: '16px' },
  showBtn: { marginTop: '3px', padding: '4px 10px', minHeight: '32px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
  moveList: { marginLeft: '12px', marginTop: '4px' },
  moveListItem: { fontSize: '15px', marginBottom: '3px' },
  kv: { fontSize: '15px', marginBottom: '3px' },
  editRow: { display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '16px', marginBottom: '8px' },
  editText: { flex: 1, minWidth: 0 },
  bpRow: { borderTop: '1px solid #eceae4', scrollMarginTop: '80px' },
  bpHead: { display: 'flex', alignItems: 'flex-start', gap: '8px', width: '100%', minHeight: '40px', textAlign: 'left', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: FONT, fontSize: '16px', color: '#1a1a1a', padding: '8px 0' },
  bpParent: { flex: 1, minWidth: 0, fontSize: '16px' },
  bpChips: { display: 'flex', gap: '6px', flexShrink: 0 },
  bpChip: { fontSize: '14px', fontWeight: 'bold' },
  sr: { position: 'absolute', width: '1px', height: '1px', padding: 0, margin: '-1px', overflow: 'hidden', clip: 'rect(0,0,0,0)', border: 0 },
  bpItems: { paddingLeft: '18px', paddingBottom: '8px' },
  bpItem: { display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '16px', marginBottom: '4px', scrollMarginTop: '80px' },
  bpItemText: { flex: 1, minWidth: 0 },
  link: { color: '#1a1a1a', textDecoration: 'underline' },
  paperLink: { color: '#333', textDecoration: 'underline' },
  muted: { color: '#666' },
  note: { fontSize: '14px', color: '#666', marginTop: '14px' },
  tidyLine: { fontSize: '15px', color: '#777', marginTop: '18px' },
  tidyBtn: { background: 'transparent', border: 'none', color: '#1a1a1a', textDecoration: 'underline', cursor: 'pointer', fontSize: '15px', fontFamily: FONT, padding: '0 2px' },
  chip: { display: 'inline-block', marginLeft: '8px', padding: '1px 8px', fontSize: '14px', color: '#555', backgroundColor: '#eceae4', border: '1px solid #d8d4cc', borderRadius: '10px' },
  moreBtn: { marginTop: '6px', padding: '8px 12px', minHeight: '40px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
  download: { marginTop: '28px', paddingTop: '18px', borderTop: '1px solid #dcd8cf' },
  downloadHead: { fontSize: '19px', fontWeight: 'bold', margin: '0 0 8px', color: '#1a1a1a' },
  downloadLine: { fontSize: '16px', color: '#1a1a1a', marginBottom: '4px' },
  downloadNote: { fontSize: '13px', color: '#777', marginTop: '8px' },
};

export default CommunityChanges;
