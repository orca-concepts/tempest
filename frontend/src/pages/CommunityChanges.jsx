import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { communitiesAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import FollowButton from '../components/FollowButton';

// Phase 79a: the weekly "What changed" page for a curated community. Read-only,
// guest-friendly, full width (mounted in AppShell like the static pages). It reads
// the slug and optional week (a Monday) from the URL and renders the digest the API
// returns. House style: Georgia stack, inline styles, black on warm off-white,
// underlined links, plain grey chips; no charts, no colored badges, no italics.

const FONT = '"EB Garamond", Georgia, serif';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const GROUP_LIMIT = 40;
const ITEM_LIMIT = 8;

function parsePath(pathname) {
  const m = pathname.match(/^\/c\/([^/]+)\/changes(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  return m ? { slug: m[1], week: m[2] || null } : { slug: null, week: null };
}
function fmtDate(ymd) {
  if (!ymd) return '';
  const [y, mo, d] = ymd.split('-').map(Number);
  return `${MONTHS[mo - 1]} ${d}, ${y}`;
}
// "December 21–27, 2026" from the week Monday and the following Monday (exclusive);
// the displayed range ends on the Sunday (weekEnd − 1 day), all in UTC.
function fmtRange(weekYmd, weekEndYmd) {
  const start = new Date(weekYmd + 'T00:00:00Z');
  const end = new Date(new Date(weekEndYmd + 'T00:00:00Z').getTime() - 86400000);
  const y1 = start.getUTCFullYear(), m1 = start.getUTCMonth() + 1, d1 = start.getUTCDate();
  const y2 = end.getUTCFullYear(), m2 = end.getUTCMonth() + 1, d2 = end.getUTCDate();
  if (y1 === y2 && m1 === m2) return `${MONTHS[m1 - 1]} ${d1}–${d2}, ${y1}`;
  if (y1 === y2) return `${MONTHS[m1 - 1]} ${d1} – ${MONTHS[m2 - 1]} ${d2}, ${y1}`;
  return `${MONTHS[m1 - 1]} ${d1}, ${y1} – ${MONTHS[m2 - 1]} ${d2}, ${y2}`;
}
const conceptHref = (conceptId, path) => `/concept/${conceptId}?path=${(path || []).join(',')}`;

// A plain link to a question/goal in Orca, same tab. Used in "All changes" and
// "Edits to the graph" — these always open the question (fix 6).
function QLink({ conceptId, path, children }) {
  return <a href={conceptHref(conceptId, path)} style={styles.link}>{children}</a>;
}

// A link used only in "At a glance": a left-click (no modifier) scrolls to the item
// further down the page (expanding any "Show all" first), otherwise it opens in Orca.
// Modifier/middle clicks are left alone so they open a new tab as usual (fix 7).
function GlanceLink({ conceptId, path, edgeId, reveal, children }) {
  const onClick = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (reveal(edgeId)) e.preventDefault();
  };
  return <a href={conceptHref(conceptId, path)} style={styles.link} onClick={onClick}>{children}</a>;
}

function CommunityChanges({ onRequestLogin }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isGuest } = useAuth();
  const { slug, week } = parsePath(location.pathname);

  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [expandedGroups, setExpandedGroups] = useState({});
  const [showAllGroups, setShowAllGroups] = useState(false);
  const [editsOpen, setEditsOpen] = useState(true);
  const reqGen = useRef(0);

  // Reveal an item/goal on this page and scroll to it, expanding "Show all N" or
  // "Show all N goals" first when the target is hidden behind them (fix 8). Returns
  // true when the target is on the page (so the caller suppresses navigation), false
  // when it is not (the link then opens the question in Orca).
  const revealTarget = (edgeId) => {
    const digest = state.data?.digest;
    if (!digest) return false;
    const groups = digest.groups;
    let domId = null, groupKey = null, needGroups = false, needItems = false;
    const gi = groups.findIndex((g) => g.goalEdgeId === edgeId);
    if (gi !== -1) { domId = `goal-${edgeId}`; needGroups = gi >= GROUP_LIMIT; }
    else {
      for (let i = 0; i < groups.length; i++) {
        const idx = groups[i].items.findIndex((it) => it.edgeId === edgeId);
        if (idx !== -1) { domId = `q-${edgeId}`; groupKey = groups[i].key; needGroups = i >= GROUP_LIMIT; needItems = idx >= ITEM_LIMIT; break; }
      }
    }
    if (!domId) return false;
    if (needGroups) setShowAllGroups(true);
    if (needItems && groupKey) setExpandedGroups((s) => ({ ...s, [groupKey]: true }));
    setTimeout(() => { const el = document.getElementById(domId); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80);
    return true;
  };

  useEffect(() => {
    const gen = ++reqGen.current;
    setState({ loading: true, error: null, data: null });
    setExpandedGroups({});
    setShowAllGroups(false);
    if (!slug) { setState({ loading: false, error: 'not_found', data: null }); return; }
    communitiesAPI.getCommunityChanges(slug, week)
      .then((res) => { if (gen === reqGen.current) setState({ loading: false, error: null, data: res.data }); })
      .catch((err) => {
        if (gen !== reqGen.current) return; // stale response (week changed quickly)
        const code = err.response?.data?.code;
        setState({ loading: false, error: err.response?.status === 404 ? (code || 'not_found') : (code || 'error'), data: null });
      });
  }, [slug, week]);

  // Default edits-section open state: closed when there are more than 10 rows.
  useEffect(() => {
    const d = state.data?.digest;
    if (!d) return;
    const rows = d.edits.moved.length + d.edits.reworded.length + d.edits.editedAnswers.length
      + (d.edits.questionsRemoved ? 1 : 0) + (d.edits.answersRemoved ? 1 : 0)
      + (d.edits.questionsBroughtBack ? 1 : 0) + (d.edits.tagsOrRaisedByChanged ? 1 : 0);
    setEditsOpen(rows <= 10);
  }, [state.data]);

  // Scroll to the #hash target once the digest has arrived, expanding any "Show all"
  // that hides it (fix 8). The hash is #q-<edgeId> or #goal-<edgeId>.
  useEffect(() => {
    if (!state.data?.digest) return;
    const id = window.location.hash ? window.location.hash.slice(1) : null;
    const m = id && id.match(/^(?:q|goal)-(\d+)$/);
    if (m) revealTarget(parseInt(m[1], 10));
  }, [state.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state.loading) return <div style={styles.page}><div style={styles.muted}>Loading…</div></div>;
  if (state.error === 'not_found' || state.error === 'curated_only') {
    return <div style={styles.page}><div style={styles.muted}>This change page is not available.</div></div>;
  }
  if (state.error) return <div style={styles.page}><div style={styles.muted}>Could not load changes.</div></div>;

  const { community, week: wk, weekEnd, isCurrentWeek, previousWeek, nextWeek, historyStartedOn, digest } = state.data;
  const goWeek = (w) => navigate(`/c/${community.slug}/changes${w ? `/${w}` : ''}`);

  return (
    <div style={styles.page}>
      <div style={styles.backRow}>
        <a href={`/c/${community.slug}`} style={styles.backLink}>{'←'} {community.name}</a>
      </div>
      <h1 style={styles.h1}>What changed</h1>

      {wk === null ? (
        <div style={styles.muted}>No changes have been recorded in this community yet.</div>
      ) : (
        <>
          <div style={styles.dates}>{fmtRange(wk, weekEnd)}{isCurrentWeek ? ' (so far)' : ''}</div>

          <div style={styles.weekNav}>
            <span style={styles.weekNavBtns}>
              {previousWeek && <button style={styles.navBtn} onClick={() => goWeek(previousWeek)}>{'←'} Earlier week</button>}
              {nextWeek && <button style={styles.navBtn} onClick={() => goWeek(nextWeek)}>Later week {'→'}</button>}
            </span>
            {/* Phase 80a: email updates for this community, on the week-buttons line. */}
            <FollowButton
              communityId={community.id}
              communityName={community.name}
              isGuest={isGuest}
              onRequestLogin={onRequestLogin}
            />
          </div>

          <p style={styles.summary}>{countsSentence(digest.counts)}</p>

          <AtAGlance digest={digest} reveal={revealTarget} />

          <AllChanges
            digest={digest}
            expandedGroups={expandedGroups}
            setExpandedGroups={setExpandedGroups}
            showAllGroups={showAllGroups}
            setShowAllGroups={setShowAllGroups}
          />

          <Edits digest={digest} open={editsOpen} setOpen={setEditsOpen} />

          {digest.sinceRemoved > 0 && (
            <p style={styles.note}>{digest.sinceRemoved} {digest.sinceRemoved === 1 ? 'item' : 'items'} from this week {digest.sinceRemoved === 1 ? 'has' : 'have'} since been removed.</p>
          )}
          {historyStartedOn && wk < historyStartedOn && (
            <p style={styles.note}>Changes have been recorded since {fmtDate(historyStartedOn)}.</p>
          )}
        </>
      )}
    </div>
  );
}

function countsSentence(c) {
  const p = c.papers;
  const kinds = [];
  if (p.recent) kinds.push(['recent', p.recent]);
  if (p.older) kinds.push(['older', p.older]);
  if (p.undated) kinds.push(['undated', p.undated]);
  const plur = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  let papers;
  if (p.total === 0) papers = 'No new papers';               // "No new papers, 5 new questions."
  else if (kinds.length === 1) papers = `${plur(kinds[0][1], `${kinds[0][0]} paper`)} added`; // "2 recent papers added"
  else papers = `${plur(p.total, 'paper')} added (${kinds.map(([k, n]) => `${n} ${k}`).join(', ')})`; // "8 papers added (6 recent, 2 older)"
  let s = papers;
  if (c.newQuestions) s += `${p.total > 0 ? ', bringing ' : ', '}${plur(c.newQuestions, 'new question')}`;
  if (c.newAnswersOnExisting) s += `, ${plur(c.newAnswersOnExisting, 'new answer')} on existing questions`;
  return s + '.';
}

function AtAGlance({ digest, reveal }) {
  const h = digest.highlights;
  const empty = h.mostNewWork.length === 0 && h.disputes.length === 0 && h.firstAnswers.length === 0 && h.newGoals.length === 0;
  if (empty) return null;
  return (
    <section style={styles.section}>
      <h2 style={styles.h2}>At a glance</h2>
      {h.mostNewWork.length > 0 && (
        <div style={styles.hBlock}>
          <div style={styles.hHead}>Most new work</div>
          <ul style={styles.ul}>
            {h.mostNewWork.map((g) => (
              <li key={g.edgeId} style={styles.li}>
                <GlanceLink conceptId={g.conceptId} path={g.path} edgeId={g.edgeId} reveal={reveal}>{g.text}</GlanceLink>
                <span style={styles.muted}> — {g.count} new {g.count === 1 ? 'item' : 'items'}</span>
              </li>
            ))}
          </ul>
          {h.mostNewWorkMore > 0 && <div style={styles.muted}>and {h.mostNewWorkMore} more</div>}
        </div>
      )}
      {h.disputes.length > 0 && (
        <div style={styles.hBlock}>
          <div style={styles.hHead}>Disagreements</div>
          <ul style={styles.ul}>
            {h.disputes.map((d, i) => (
              <li key={`${d.edgeId}-${i}`} style={styles.li}>
                <GlanceLink conceptId={d.conceptId} path={d.path} edgeId={d.edgeId} reveal={reveal}>{d.questionText}</GlanceLink>
                {d.paperTitle && <span style={styles.muted}> — {d.paperTitle}</span>}
              </li>
            ))}
          </ul>
          {h.disputesMore > 0 && <div style={styles.muted}>and {h.disputesMore} more</div>}
        </div>
      )}
      {h.firstAnswers.length > 0 && (
        <div style={styles.hBlock}>
          <div style={styles.hHead}>Open questions with a first answer</div>
          <ul style={styles.ul}>
            {h.firstAnswers.map((q) => (
              <li key={q.edgeId} style={styles.li}>
                <GlanceLink conceptId={q.conceptId} path={q.path} edgeId={q.edgeId} reveal={reveal}>{q.questionText}</GlanceLink>
              </li>
            ))}
          </ul>
          {h.firstAnswersMore > 0 && <div style={styles.muted}>and {h.firstAnswersMore} more</div>}
        </div>
      )}
      {h.newGoals.length > 0 && (
        <div style={styles.hBlock}>
          <div style={styles.hHead}>New goals</div>
          <ul style={styles.ul}>
            {h.newGoals.map((q) => (
              <li key={q.edgeId} style={styles.li}>
                <GlanceLink conceptId={q.conceptId} path={q.path} edgeId={q.edgeId} reveal={reveal}>{q.questionText}</GlanceLink>
              </li>
            ))}
          </ul>
          {h.newGoalsMore > 0 && <div style={styles.muted}>and {h.newGoalsMore} more</div>}
        </div>
      )}
    </section>
  );
}

function AllChanges({ digest, expandedGroups, setExpandedGroups, showAllGroups, setShowAllGroups }) {
  const groups = digest.groups;
  if (groups.length === 0) return null;
  const shown = showAllGroups ? groups : groups.slice(0, GROUP_LIMIT);
  return (
    <section style={styles.section}>
      <h2 style={styles.h2}>All changes</h2>
      {shown.map((g) => {
        const gid = g.goalEdgeId != null ? `goal-${g.goalEdgeId}` : 'goal-root';
        const items = expandedGroups[g.key] ? g.items : g.items.slice(0, ITEM_LIMIT);
        return (
          <div key={g.key} id={gid} style={styles.group}>
            <div style={styles.groupHead}>
              <span style={styles.groupGoal}>
                {g.goalConceptId != null
                  ? <QLink conceptId={g.goalConceptId} path={g.goalPath}>{g.goalText}</QLink>
                  : 'Top level'}
              </span>
              {g.parentGoalText && <span style={styles.groupUnder}> — under {g.parentGoalText}</span>}
            </div>
            {items.map((it) => <Item key={it.edgeId} item={it} />)}
            {g.items.length > ITEM_LIMIT && !expandedGroups[g.key] && (
              <button style={styles.moreBtn} onClick={() => setExpandedGroups((s) => ({ ...s, [g.key]: true }))}>Show all {g.items.length}</button>
            )}
          </div>
        );
      })}
      {groups.length > GROUP_LIMIT && !showAllGroups && (
        <button style={styles.moreBtn} onClick={() => setShowAllGroups(true)}>Show all {groups.length} goals</button>
      )}
    </section>
  );
}

function Item({ item }) {
  return (
    <div id={`q-${item.edgeId}`} style={styles.item}>
      <div style={styles.itemQ}>
        <QLink conceptId={item.conceptId} path={item.path}>{item.questionText}</QLink>
        {item.isOpen && <span style={styles.chip}>Open question</span>}
        {item.newPaperOnExisting && <span style={styles.chip}>New paper on an existing question</span>}
      </div>
      {item.answers.map((a) => (
        <div key={a.linkId} style={styles.answer}>
          {a.comment && <div style={styles.answerComment}>{a.comment}</div>}
          <div style={styles.answerMeta}>
            <a href={a.url} target="_blank" rel="noopener noreferrer" style={styles.link}>{a.title || a.url}</a>
            {a.publisher && <span style={styles.muted}> · {a.publisher}</span>}
            {a.publishedOn && <span style={styles.muted}> · {a.publishedOn}</span>}
            {a.dispute && <span style={styles.chip}>Dispute</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Edits({ digest, open, setOpen }) {
  const e = digest.edits;
  const hasAny = e.moved.length || e.reworded.length || e.editedAnswers.length || e.questionsRemoved || e.answersRemoved || e.questionsBroughtBack || e.tagsOrRaisedByChanged;
  if (!hasAny) return null;
  return (
    <section style={styles.section}>
      <h2 style={styles.h2}>
        Edits to the graph
        <button style={styles.toggleBtn} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </h2>
      {open && (
        <>
          {e.moved.map((m) => (
            <div key={`m-${m.edgeId}`} style={styles.editRow}>
              <QLink conceptId={m.conceptId} path={m.path}>{m.questionText}</QLink>
              <span style={styles.muted}> — moved from {m.fromGoalRemoved ? 'a goal since removed' : (m.fromGoal || 'the top level')} to {m.toGoal || 'the top level'}</span>
            </div>
          ))}
          {e.reworded.map((r) => (
            <div key={`r-${r.edgeId}`} style={styles.editRow}>
              {/* Phase 81a: erased wording shows "earlier wording removed"; when the
                  newer wording (to) was erased, link the question's current name. */}
              <QLink conceptId={r.conceptId} path={r.path}>{r.to == null ? r.questionText : r.to}</QLink>
              <div style={styles.muted}>was: {r.from == null ? 'earlier wording removed' : r.from}</div>
            </div>
          ))}
          {e.editedAnswers.map((a) => (
            <div key={`e-${a.linkId}`} style={styles.editRow}>
              <QLink conceptId={a.conceptId} path={a.path}>{a.questionText}</QLink>
              <span style={styles.muted}> — edited answer ({a.fields.join(', ')})</span>
            </div>
          ))}
          {e.questionsRemoved > 0 && <div style={styles.editRow}>{e.questionsRemoved} {e.questionsRemoved === 1 ? 'question' : 'questions'} removed</div>}
          {e.answersRemoved > 0 && <div style={styles.editRow}>{e.answersRemoved} {e.answersRemoved === 1 ? 'answer' : 'answers'} removed</div>}
          {e.questionsBroughtBack > 0 && <div style={styles.editRow}>{e.questionsBroughtBack} {e.questionsBroughtBack === 1 ? 'question' : 'questions'} brought back</div>}
          {e.tagsOrRaisedByChanged > 0 && <div style={styles.editRow}>{e.tagsOrRaisedByChanged} {e.tagsOrRaisedByChanged === 1 ? 'item' : 'items'} with tag or raised-by changes</div>}
        </>
      )}
    </section>
  );
}

const styles = {
  page: { maxWidth: '760px', margin: '0 auto', padding: '24px 20px 80px', fontFamily: FONT, color: '#1a1a1a', backgroundColor: '#faf9f6', lineHeight: 1.5 },
  backRow: { marginBottom: '8px' },
  backLink: { color: '#1a1a1a', textDecoration: 'underline', fontFamily: FONT, fontSize: '15px' },
  h1: { fontSize: '30px', fontWeight: 'normal', margin: '6px 0 4px' },
  dates: { fontSize: '17px', color: '#444', marginBottom: '14px' },
  weekNav: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '18px' },
  weekNavBtns: { display: 'flex', gap: '8px' },
  navBtn: { padding: '6px 12px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
  summary: { fontSize: '17px', margin: '0 0 22px' },
  section: { marginBottom: '28px' },
  h2: { fontSize: '21px', fontWeight: 'normal', borderBottom: '1px solid #ddd', paddingBottom: '4px', marginBottom: '12px' },
  hBlock: { marginBottom: '12px' },
  hHead: { fontSize: '16px', fontWeight: 'bold' },
  ul: { margin: '4px 0', paddingLeft: '22px' },
  li: { marginBottom: '2px' },
  group: { marginBottom: '18px', scrollMarginTop: '80px' },
  groupHead: { fontSize: '17px', marginBottom: '6px' },
  groupGoal: { fontWeight: 'bold' },
  groupUnder: { color: '#666', fontWeight: 'normal' },
  item: { marginBottom: '10px', paddingLeft: '12px', borderLeft: '2px solid #e5e2da', scrollMarginTop: '80px' },
  itemQ: { fontSize: '16px' },
  answer: { marginTop: '3px', marginLeft: '12px' },
  answerComment: { fontSize: '15px', color: '#333' },
  answerMeta: { fontSize: '14px' },
  editRow: { fontSize: '15px', marginBottom: '8px' },
  link: { color: '#1a1a1a', textDecoration: 'underline' },
  muted: { color: '#666' },
  note: { fontSize: '14px', color: '#666', marginTop: '14px' },
  chip: { display: 'inline-block', marginLeft: '8px', padding: '1px 8px', fontSize: '12px', color: '#555', backgroundColor: '#eceae4', border: '1px solid #d8d4cc', borderRadius: '10px' },
  moreBtn: { marginTop: '4px', padding: '4px 12px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT },
  toggleBtn: { marginLeft: '12px', padding: '2px 10px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT },
};

export default CommunityChanges;
