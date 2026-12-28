import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { communitiesAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import FollowButton from '../components/FollowButton';
import ChangeIcon, { CHANGE_ICONS } from '../components/ChangeIcon';

// Phase 79a: the weekly "What changed" page for a curated community. Read-only,
// guest-friendly, full width (mounted in AppShell like the static pages). It reads the
// slug and optional week (a Monday) from the URL and renders the digest the API returns.
// Phase 80c replaced the counts sentence and "At a glance" with icon counts and the
// shared `topChanges` highlights, and put the matching change icon on every row.
// House style: Georgia stack, inline styles, black on warm off-white, underlined links,
// plain grey chips. The only colour is the six small change icons (Phase 80c).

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
const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim());
const plur = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// A plain link to a question/goal in Orca, same tab. Used in "All changes" and "Edits to
// the graph" — these always open the question.
function QLink({ conceptId, path, children }) {
  return <a href={conceptHref(conceptId, path)} style={styles.link}>{children}</a>;
}

// A link used only in "Highlights": a left-click (no modifier) scrolls to the item
// further down the page (expanding any "Show all" first), otherwise it opens in Orca.
// Modifier/middle clicks are left alone so they open a new tab as usual.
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
  // "Show all N goals" first when the target is hidden behind them. Returns true when
  // the target is on the page (so the caller suppresses navigation), false when it is
  // not (the link then opens the question in Orca). A move highlight points at its
  // destination goal, whose edge id matches a group heading.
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

  // Phase 80c: "Edits to the graph" always starts open now — moves are combined by
  // destination and each list is capped at 10 with a "Show all" button, so it is short.
  useEffect(() => {
    if (state.data?.digest) setEditsOpen(true);
  }, [state.data]);

  // Scroll to the #hash target once the digest has arrived, expanding any "Show all"
  // that hides it. The hash is #q-<edgeId> or #goal-<edgeId>.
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

  // When nothing has been recorded yet, say so plainly (keeping the Email updates
  // button), using the history-start date if known.
  const nothingYet = (
    <div style={styles.muted}>
      {historyStartedOn
        ? `Nothing has changed since ${fmtDate(historyStartedOn)}, when Orca started keeping a history of this community.`
        : 'No changes have been recorded in this community yet.'}
    </div>
  );

  return (
    <div style={styles.page}>
      <div style={styles.backRow}>
        <a href={`/c/${community.slug}`} style={styles.backLink}>{'←'} {community.name}</a>
      </div>
      <h1 style={styles.h1}>What changed</h1>

      {wk === null ? (
        <>
          <div style={styles.weekNav}>
            <span />
            <FollowButton communityId={community.id} communityName={community.name} isGuest={isGuest} onRequestLogin={onRequestLogin} />
          </div>
          {nothingYet}
        </>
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

          <Counts digest={digest} />

          <Highlights digest={digest} reveal={revealTarget} />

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

// Phase 80c: the counts, one icon line each, zero lines left out. The first (new
// questions) line carries the recent/older/undated split beneath it in muted text.
function Counts({ digest }) {
  const c = digest.counts, t = digest.totals || {}, p = c.papers;
  const lines = [];
  const B = (n) => <strong>{n}</strong>;
  if (c.newQuestions) {
    const split = [];
    if (p.recent) split.push(`${p.recent} recent`);
    if (p.older) split.push(`${p.older} older`);
    if (p.undated) split.push(`${p.undated} undated`);
    const papers = p.total ? `, from ${plur(p.total, 'paper')}` : '';
    lines.push({ kind: 'added', node: <>{B(c.newQuestions)} new {c.newQuestions === 1 ? 'question' : 'questions'}{papers}</>, split: split.join(', ') });
  }
  if (c.newAnswersOnExisting) {
    const n = c.newAnswersOnExisting;
    const papers = p.total ? `, from ${plur(p.total, 'paper')}` : '';
    lines.push({ kind: 'added', node: c.newQuestions ? <>{B(n)} new {n === 1 ? 'answer' : 'answers'} on existing questions</> : <>{B(n)} new {n === 1 ? 'answer' : 'answers'}{papers}</> });
  }
  if (t.firstAnswers) lines.push({ kind: 'answered', node: <>{B(t.firstAnswers)} open {t.firstAnswers === 1 ? 'question' : 'questions'} got a first answer</> });
  if (t.disagreements) lines.push({ kind: 'disagrees', node: <>{B(t.disagreements)} new {t.disagreements === 1 ? 'disagreement' : 'disagreements'} with earlier work</> });
  if (t.moved) lines.push({ kind: 'moved', node: <>{B(t.moved)} {t.moved === 1 ? 'question' : 'questions'} moved</> });
  if (t.reworded) lines.push({ kind: 'reworded', node: <>{B(t.reworded)} {t.reworded === 1 ? 'question or answer' : 'questions or answers'} reworded</> });
  if (t.removed) lines.push({ kind: 'removed', node: <>{B(t.removed)} {t.removed === 1 ? 'question or answer' : 'questions or answers'} removed</> });
  if (t.broughtBack) lines.push({ kind: 'added', node: <>{B(t.broughtBack)} {t.broughtBack === 1 ? 'question' : 'questions'} brought back</> });

  if (!lines.length) return null;
  return (
    <div style={styles.counts}>
      {lines.map((ln, i) => (
        <div key={i} style={styles.countBlock}>
          <div style={styles.countLine}>
            <ChangeIcon kind={ln.kind} size={22} />
            <span style={styles.countText}>{ln.node}</span>
          </div>
          {ln.split && <div style={styles.countSplit}>{ln.split}</div>}
        </div>
      ))}
    </div>
  );
}

function Highlights({ digest, reveal }) {
  const tc = digest.topChanges || [];
  if (!tc.length) return null;
  const heading = digest.topChangesAreAll ? 'Changes' : 'Highlights';
  return (
    <section style={styles.section}>
      <h2 style={styles.h2}>{heading}</h2>
      {tc.map((en, i) => {
        const u = en.paper && isHttp(en.paper.url) ? en.paper.url.trim() : null;
        const paperTitle = en.paper ? (en.paper.title || en.paper.url || '') : '';
        // The first entry drops its top border (the heading already has a bottom one).
        return (
          <div key={i} style={i === 0 ? styles.hiRowFirst : styles.hiRow}>
            <ChangeIcon kind={en.type} size={22} style={{ marginTop: '2px' }} />
            <div style={styles.hiBody}>
              <div style={{ ...styles.hiLabel, color: (CHANGE_ICONS[en.type] || CHANGE_ICONS.added).color }}>{en.label}</div>
              <div style={styles.hiText}>
                {en.conceptId != null
                  ? <GlanceLink conceptId={en.conceptId} path={en.path} edgeId={en.edgeId} reveal={reveal}>{en.text}</GlanceLink>
                  : en.text}
              </div>
              {en.finding && <div style={styles.hiFinding}>{en.finding}</div>}
              {en.paper && (
                <div style={styles.hiPaper}>
                  {paperTitle && (u
                    ? <a href={u} target="_blank" rel="noopener noreferrer" style={styles.paperLink}>{paperTitle}</a>
                    : <span>{paperTitle}</span>)}
                  {en.paper.publisher && <span style={styles.muted}> · {en.paper.publisher}</span>}
                  {en.paper.publishedOn && <span style={styles.muted}> · {en.paper.publishedOn}</span>}
                </div>
              )}
            </div>
          </div>
        );
      })}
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
  // Phase 80c: the matching icon before the question — ≠ if any of its new answers
  // disagrees, else ✓ if it got its first answer, else +.
  const kind = item.answers.some((a) => a.dispute) ? 'disagrees' : (item.gotFirstAnswer ? 'answered' : 'added');
  return (
    <div id={`q-${item.edgeId}`} style={styles.item}>
      <div style={styles.itemQ}>
        <ChangeIcon kind={kind} size={18} style={{ marginTop: '2px' }} />
        <span style={styles.itemQText}>
          <QLink conceptId={item.conceptId} path={item.path}>{item.questionText}</QLink>
          {item.isOpen && <span style={styles.chip}>Open question</span>}
          {item.newPaperOnExisting && <span style={styles.chip}>New paper on an existing question</span>}
        </span>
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

// A move row in "Edits to the graph": one line per destination goal, with a "Show"
// button listing each moved question and where it came from.
function MoveGroup({ group }) {
  const [open, setOpen] = useState(false);
  const n = group.items.length;
  return (
    <div style={styles.editRow}>
      <div style={styles.editRowLine}>
        <ChangeIcon kind="moved" size={18} style={{ marginTop: '2px' }} />
        <span style={styles.editText}>
          {n} {n === 1 ? 'question' : 'questions'} moved to{' '}
          {group.toGoalConceptId != null
            ? <QLink conceptId={group.toGoalConceptId} path={group.toGoalPath}>{group.toGoal}</QLink>
            : 'the top level'}
          <button style={styles.showBtn} onClick={() => setOpen((v) => !v)}>{open ? 'Hide' : 'Show'}</button>
        </span>
      </div>
      {open && (
        <div style={styles.moveList}>
          {group.items.map((m) => (
            <div key={m.edgeId} style={styles.moveListItem}>
              <QLink conceptId={m.conceptId} path={m.path}>{m.questionText}</QLink>
              <span style={styles.muted}> — from {m.fromGoalRemoved ? 'a goal since removed' : (m.fromGoal || 'the top level')}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const EDIT_LIMIT = 10;

function Edits({ digest, open, setOpen }) {
  const e = digest.edits;
  const [showAllMoves, setShowAllMoves] = useState(false);
  const [showAllReworded, setShowAllReworded] = useState(false);
  const [showAllEdited, setShowAllEdited] = useState(false);
  const hasAny = e.moved.length || e.reworded.length || e.editedAnswers.length || e.questionsRemoved || e.answersRemoved || e.questionsBroughtBack || e.tagsOrRaisedByChanged;
  if (!hasAny) return null;

  // Combine moves by destination goal, largest first (ties by destination name).
  const byDest = new Map();
  for (const m of e.moved) {
    const k = m.toGoalEdgeId == null ? 'top' : m.toGoalEdgeId;
    if (!byDest.has(k)) { const g = { key: k, toGoal: m.toGoal, toGoalConceptId: m.toGoalConceptId, toGoalPath: m.toGoalPath, items: [] }; byDest.set(k, g); }
    byDest.get(k).items.push(m);
  }
  const moveGroups = [...byDest.values()].sort((a, b) => (b.items.length - a.items.length) || String(a.toGoal || '').localeCompare(String(b.toGoal || '')));
  const shownMoves = showAllMoves ? moveGroups : moveGroups.slice(0, EDIT_LIMIT);
  const shownReworded = showAllReworded ? e.reworded : e.reworded.slice(0, EDIT_LIMIT);
  const shownEdited = showAllEdited ? e.editedAnswers : e.editedAnswers.slice(0, EDIT_LIMIT);

  return (
    <section style={styles.section}>
      <h2 style={styles.h2}>
        Edits to the graph
        <button style={styles.toggleBtn} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </h2>
      {open && (
        <>
          {shownMoves.map((g) => <MoveGroup key={g.key} group={g} />)}
          {moveGroups.length > EDIT_LIMIT && !showAllMoves && (
            <button style={styles.moreBtn} onClick={() => setShowAllMoves(true)}>Show all {moveGroups.length} destinations</button>
          )}
          {shownReworded.map((r) => (
            <div key={`r-${r.edgeId}`} style={styles.editRow}>
              <div style={styles.editRowLine}>
                <ChangeIcon kind="reworded" size={18} style={{ marginTop: '2px' }} />
                <span style={styles.editText}>
                  {/* Phase 81a: erased wording shows "earlier wording removed"; when the
                      newer wording (to) was erased, link the question's current name. */}
                  <QLink conceptId={r.conceptId} path={r.path}>{r.to == null ? r.questionText : r.to}</QLink>
                  <span style={styles.muted}> — was: {r.from == null ? 'earlier wording removed' : r.from}</span>
                </span>
              </div>
            </div>
          ))}
          {e.reworded.length > EDIT_LIMIT && !showAllReworded && (
            <button style={styles.moreBtn} onClick={() => setShowAllReworded(true)}>Show all {e.reworded.length} reworded</button>
          )}
          {shownEdited.map((a) => (
            <div key={`e-${a.linkId}`} style={styles.editRow}>
              <div style={styles.editRowLine}>
                <ChangeIcon kind="reworded" size={18} style={{ marginTop: '2px' }} />
                <span style={styles.editText}>
                  <QLink conceptId={a.conceptId} path={a.path}>{a.questionText}</QLink>
                  <span style={styles.muted}> — edited answer ({a.fields.join(', ')})</span>
                </span>
              </div>
            </div>
          ))}
          {e.editedAnswers.length > EDIT_LIMIT && !showAllEdited && (
            <button style={styles.moreBtn} onClick={() => setShowAllEdited(true)}>Show all {e.editedAnswers.length} edited answers</button>
          )}
          {e.questionsRemoved > 0 && (
            <div style={styles.editRow}><div style={styles.editRowLine}><ChangeIcon kind="removed" size={18} style={{ marginTop: '2px' }} /><span style={styles.editText}>{plur(e.questionsRemoved, 'question')} removed</span></div></div>
          )}
          {e.answersRemoved > 0 && (
            <div style={styles.editRow}><div style={styles.editRowLine}><ChangeIcon kind="removed" size={18} style={{ marginTop: '2px' }} /><span style={styles.editText}>{plur(e.answersRemoved, 'answer')} removed</span></div></div>
          )}
          {e.questionsBroughtBack > 0 && (
            <div style={styles.editRow}><div style={styles.editRowLine}><ChangeIcon kind="added" size={18} style={{ marginTop: '2px' }} /><span style={styles.editText}>{plur(e.questionsBroughtBack, 'question')} brought back</span></div></div>
          )}
          {e.tagsOrRaisedByChanged > 0 && (
            <div style={styles.editRow}><span style={styles.muted}>{e.tagsOrRaisedByChanged} {e.tagsOrRaisedByChanged === 1 ? 'item' : 'items'} with tag or raised-by changes</span></div>
          )}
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
  counts: { margin: '0 0 24px' },
  countBlock: { marginBottom: '6px' },
  countLine: { display: 'flex', alignItems: 'flex-start', gap: '10px' },
  countText: { fontSize: '17px', lineHeight: 1.4 },
  countSplit: { fontSize: '13px', color: '#666', margin: '0 0 0 32px' },
  section: { marginBottom: '28px' },
  h2: { fontSize: '21px', fontWeight: 'normal', borderBottom: '1px solid #ddd', paddingBottom: '4px', marginBottom: '12px' },
  hiRow: { display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '10px 0', borderTop: '1px solid #eceae4' },
  hiRowFirst: { display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '10px 0' },
  hiBody: { flex: 1, minWidth: 0 },
  hiLabel: { fontSize: '13px', fontWeight: 'bold' },
  hiText: { fontSize: '16px', lineHeight: 1.45 },
  hiFinding: { fontSize: '15px', color: '#333', marginTop: '2px' },
  hiPaper: { fontSize: '13px', color: '#666', marginTop: '2px' },
  group: { marginBottom: '18px', scrollMarginTop: '80px' },
  groupHead: { fontSize: '17px', marginBottom: '6px' },
  groupGoal: { fontWeight: 'bold' },
  groupUnder: { color: '#666', fontWeight: 'normal' },
  item: { marginBottom: '10px', paddingLeft: '12px', borderLeft: '2px solid #e5e2da', scrollMarginTop: '80px' },
  itemQ: { fontSize: '16px', display: 'flex', alignItems: 'flex-start', gap: '8px' },
  itemQText: { flex: 1, minWidth: 0 },
  answer: { marginTop: '3px', marginLeft: '26px' },
  answerComment: { fontSize: '15px', color: '#333' },
  answerMeta: { fontSize: '14px' },
  editRow: { fontSize: '15px', marginBottom: '8px' },
  editRowLine: { display: 'flex', alignItems: 'flex-start', gap: '8px' },
  editText: { flex: 1, minWidth: 0 },
  showBtn: { marginLeft: '10px', padding: '1px 9px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', fontFamily: FONT },
  moveList: { marginLeft: '26px', marginTop: '4px' },
  moveListItem: { fontSize: '14px', marginBottom: '3px' },
  link: { color: '#1a1a1a', textDecoration: 'underline' },
  paperLink: { color: '#333', textDecoration: 'underline' },
  muted: { color: '#666' },
  note: { fontSize: '14px', color: '#666', marginTop: '14px' },
  chip: { display: 'inline-block', marginLeft: '8px', padding: '1px 8px', fontSize: '12px', color: '#555', backgroundColor: '#eceae4', border: '1px solid #d8d4cc', borderRadius: '10px' },
  moreBtn: { marginTop: '4px', padding: '4px 12px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT },
  toggleBtn: { marginLeft: '12px', padding: '2px 10px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT },
};

export default CommunityChanges;
