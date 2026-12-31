import React, { useState, useEffect, useRef, useMemo } from 'react';
import { feedbackAPI } from '../services/api';
import ClampedText from './ClampedText';
import LinkifiedText from './LinkifiedText';
import FeedbackChange from './FeedbackChange';
import FeedbackDecision from './FeedbackDecision';
import OrcidBadge from './OrcidBadge';

// Phase 72e-2 / Phase 86a: owner feedback inbox for a whole community. Full-pane
// overlay styled like the Graph / Votes overlays (← Back, title, filters). Lists
// every feedback item (all kinds) newest-first, with per-status filters and counts.
// Phase 86a: the inbox is where owners decide — each open item shows the change
// itself (FeedbackDecision) and Accept / Decline / Mark incorporated / Open the
// question, without opening the page first. After a decision the item stays where it
// is (filtered by its original status) and says what happened; the counts follow; it
// moves once the owner opens another filter tab or leaves. House style: inline styles,
// explicit fontFamily, no colored buttons, no emoji, no italics, all controls
// <button>s.

const FONT = '"EB Garamond", Georgia, serif';
const KIND_LABEL = {
  edit_question: 'Rewording',
  edit_answer: 'Answer change',
  new_child: 'New question',
  general: 'Comment',
};
const FILTERS = [
  { key: 'open', label: 'Open' },
  { key: 'incorporated', label: 'Incorporated' },
  { key: 'declined', label: 'Declined' },
  { key: 'archived', label: 'Archived' },
];

const timeStr = (d) => { try { return new Date(d).toLocaleDateString(); } catch { return ''; } };

// Read-only view of a suggested-question tree (new_child), so the owner sees what
// was suggested in the inbox.
const NodeView = ({ node, depth }) => (
  <div style={{ marginLeft: depth > 0 ? 16 : 0, marginTop: '4px' }}>
    <div style={styles.nodeName}>{node.name}</div>
    {node.answer && (
      <div style={styles.nodeAnswer}>
        <a href={node.answer.url} target="_blank" rel="noopener noreferrer" style={styles.nodeAnswerTitle}>{node.answer.title || node.answer.url}</a>
        {node.answer.publishedOn && <span style={styles.nodeAnswerDate}>{node.answer.publishedOn}</span>}
      </div>
    )}
    {node.answer && node.answer.comment && <LinkifiedText text={node.answer.comment} lines={3} style={styles.nodeAnswerComment} />}
    {(node.children || []).map((c) => <NodeView key={c.id} node={c} depth={depth + 1} />)}
  </div>
);

const FeedbackInboxOverlay = ({ communityId, onBack, onNavigate, onAccepted }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('open');
  // Phase 86a: statuses changed this session (id → newStatus), so counts follow a
  // decision while the item stays in its current filter view.
  const [overlay, setOverlay] = useState({});
  // Phase 77: a second view listing contributor-added questions and answers.
  const [view, setView] = useState('feedback');
  const [contrib, setContrib] = useState(null);
  const [contribLoading, setContribLoading] = useState(false);
  const [contribError, setContribError] = useState(null);
  const genRef = useRef(0);
  const contribGenRef = useRef(0);

  // Re-read when the community or the filter tab changes (opening another tab moves a
  // decided item to its real bucket), clearing the session overlay.
  useEffect(() => {
    const gen = ++genRef.current;
    setLoading(true);
    setError(null);
    setOverlay({});
    (async () => {
      try {
        const res = await feedbackAPI.getInbox(communityId);
        if (gen !== genRef.current) return;
        setData(res.data);
      } catch (err) {
        if (gen !== genRef.current) return;
        setError('Failed to load the inbox');
      } finally {
        if (gen === genRef.current) setLoading(false);
      }
    })();
  }, [communityId, filter]);

  // A decision that came too late (Phase 86a): read again without a loading flash, so
  // the item stays in place and shows what is true now.
  const reloadInPlace = async () => {
    const gen = ++genRef.current;
    try {
      const res = await feedbackAPI.getInbox(communityId);
      if (gen !== genRef.current) return;
      // Items decided in this visit keep their place in the list.
      setData((prev) => {
        const before = new Map((prev?.items || []).map((i) => [i.id, i]));
        return { ...res.data, items: res.data.items.map((i) => (overlay[i.id] && before.has(i.id) ? before.get(i.id) : i)) };
      });
    } catch { /* the item keeps its message; opening a tab reads again */ }
  };

  // Load contributions on first switch to that view (stale-state guard).
  useEffect(() => {
    if (view !== 'contributions' || contrib != null) return;
    const gen = ++contribGenRef.current;
    setContribLoading(true);
    setContribError(null);
    (async () => {
      try {
        const res = await feedbackAPI.getContributions(communityId);
        if (gen !== contribGenRef.current) return;
        setContrib(res.data);
      } catch {
        if (gen !== contribGenRef.current) return;
        setContribError('Failed to load contributions');
      } finally {
        if (gen === contribGenRef.current) setContribLoading(false);
      }
    })();
  }, [view, communityId, contrib]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onBack(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);

  // Counts follow the session overlay (a decided item moves bucket in the counts even
  // while it stays in the displayed list).
  const counts = useMemo(() => {
    const c = { open: 0, incorporated: 0, declined: 0, archived: 0, total: 0 };
    for (const i of (data?.items || [])) {
      const status = overlay[i.id] || i.status;
      const bucket = i.archived ? 'archived' : status;
      if (c[bucket] !== undefined) c[bucket] += 1;
      c.total += 1;
    }
    return c;
  }, [data, overlay]);

  // Displayed list: filtered by the item's ORIGINAL status, so a decision leaves it
  // in place until the owner switches tabs.
  const items = useMemo(() => {
    const all = data?.items || [];
    if (filter === 'archived') return all.filter((i) => i.archived);
    return all.filter((i) => !i.archived && i.status === filter);
  }, [data, filter]);

  // After any decision: record the new status (for counts), and tell AppShell about an
  // accepted change so the page behind (and tab labels) follow.
  const handleDecided = (item) => async (info) => {
    const next = info.action === 'accept' || info.action === 'incorporated' ? 'incorporated'
      : info.action === 'declined' ? 'declined'
      : 'open';
    setOverlay((prev) => ({ ...prev, [item.id]: next }));
    if (info.action === 'accept' && onAccepted) onAccepted(info);
  };

  return (
    <div style={styles.container}>
      <div style={styles.headerBar}>
        <button onClick={onBack} style={styles.backButton}>{'←'} Back</button>
        <h2 style={styles.heading}>Inbox</h2>
      </div>

      {(error || contribError) && <div style={styles.errorBar}>{error || contribError}</div>}

      <div style={styles.main}>
        <div style={styles.viewRow}>
          <button
            onClick={() => setView('feedback')}
            style={{ ...styles.viewBtn, ...(view === 'feedback' ? styles.viewBtnActive : {}) }}
          >Feedback</button>
          <button
            onClick={() => setView('contributions')}
            style={{ ...styles.viewBtn, ...(view === 'contributions' ? styles.viewBtnActive : {}) }}
          >Contributions</button>
        </div>

        {view === 'contributions' ? (
          contribLoading ? (
            <div style={styles.loading}>Loading…</div>
          ) : !contrib || contrib.items.length === 0 ? (
            <div style={styles.empty}>No contributions yet.</div>
          ) : (
            <div style={styles.list}>
              {contrib.truncated && (
                <div style={styles.muted}>Showing the most recent contributions.</div>
              )}
              {contrib.items.map((item) => (
                <div key={item.id} style={{ ...styles.item, ...styles.itemClickable }}>
                  <div style={styles.itemHead}>
                    <span style={styles.kindLabel}>{item.type === 'question' ? 'Question' : 'Answer'}</span>
                    <span style={styles.time}>{timeStr(item.createdAt)}</span>
                  </div>
                  <div style={styles.about}>
                    {item.type === 'question'
                      ? item.questionName
                      : `${item.title || item.url} — on “${item.questionName}”`}
                  </div>
                  <div style={styles.actionRow}>
                    {item.nav ? (
                      <button type="button" onClick={() => item.nav && onNavigate && onNavigate(item.nav)} style={styles.openBtn}>Open</button>
                    ) : (
                      <span style={styles.muted}>No page to open</span>
                    )}
                    <span style={styles.author}>
                      {item.contributor ? (item.contributor.username || '[deleted]') : '[deleted]'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : (
        <>
        <div style={styles.filterRow}>
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              style={{ ...styles.filterBtn, ...(filter === f.key ? styles.filterBtnActive : {}) }}
            >
              {f.label} ({counts[f.key] || 0})
            </button>
          ))}
        </div>

        {loading ? (
          <div style={styles.loading}>Loading…</div>
        ) : items.length === 0 ? (
          <div style={styles.empty}>No {filter} feedback.</div>
        ) : (
          <div style={styles.list}>
            {items.map((item) => (
              <div key={item.id} style={styles.item}>
                <div style={styles.itemHead}>
                  <span style={styles.kindLabel}>{KIND_LABEL[item.kind] || 'Suggestion'}</span>
                  <span style={styles.author}>from {item.author ? item.author.username : '[deleted]'}</span>
                  {item.author && item.author.orcidId && <OrcidBadge orcidId={item.author.orcidId} />}
                  {item.isHidden && <span style={styles.hiddenLabel}>Hidden</span>}
                  <span style={styles.voteCount}>{'▲'} {item.voteCount}</span>
                  <span style={styles.time}>{timeStr(item.createdAt)}</span>
                </div>

                {/* What it is about. A rewording says that itself. */}
                {item.kind !== 'edit_question' && (
                  <div style={styles.aboutWrap}>
                    <div style={styles.aboutLabel}>
                      {item.kind === 'edit_answer' ? `On “${item.snapshot?.answer?.title || item.snapshot?.answer?.url || 'an answer'}”, an answer to`
                        : item.kind === 'new_child' ? 'Under' : 'About'}
                    </div>
                    <div style={styles.about}>{item.snapshot?.questionText || '(unknown)'}</div>
                  </div>
                )}
                <FeedbackChange item={item} />

                {item.kind === 'new_child' && (item.nodes || []).length > 0 && (
                  <div>
                    <div style={styles.aboutLabel}>Suggested</div>
                    {item.nodes.map((n) => <NodeView key={n.id} node={n} depth={0} />)}
                  </div>
                )}

                {item.comment && <div style={styles.said}><LinkifiedText text={item.comment} lines={4} style={styles.comment} /></div>}

                {item.archived ? (
                  <div style={styles.muted}>Read-only, because the question has been removed.</div>
                ) : (
                  <FeedbackDecision
                    item={item}
                    onDecided={handleDecided(item)}
                    onStale={reloadInPlace}
                    onOpenQuestion={item.nav ? () => onNavigate && onNavigate(item.nav) : undefined}
                    openLabel={item.kind === 'new_child' ? 'Open the page' : 'Open the question'}
                  />
                )}
              </div>
            ))}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
};

const styles = {
  container: { minHeight: '100%', backgroundColor: '#faf9f7', position: 'relative', zIndex: 10050 },
  headerBar: { display: 'flex', alignItems: 'center', gap: '16px', padding: '16px 20px 0 20px', maxWidth: '1000px', margin: '0 auto' },
  backButton: { padding: '6px 12px', border: '1px solid #ddd', borderRadius: '4px', backgroundColor: 'white', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, color: '#555' },
  heading: { margin: 0, fontSize: '22px', fontFamily: FONT, fontWeight: '600', color: '#333' },
  errorBar: { padding: '12px 20px', backgroundColor: '#fee', color: '#c33', maxWidth: '1000px', margin: '12px auto 0', borderRadius: '4px', fontSize: '14px', fontFamily: FONT },
  main: { maxWidth: '1000px', margin: '0 auto', padding: '20px' },
  viewRow: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px', borderBottom: '1px solid #e8e4dc', paddingBottom: '12px' },
  viewBtn: { padding: '6px 16px', backgroundColor: 'transparent', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', color: '#333', fontFamily: FONT },
  viewBtnActive: { backgroundColor: '#333', color: 'white', borderColor: '#333' },
  filterRow: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' },
  filterBtn: { padding: '6px 14px', backgroundColor: '#f0f0f0', border: '1px solid #ddd', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', color: '#555', fontFamily: FONT },
  filterBtnActive: { backgroundColor: '#333', color: 'white', borderColor: '#333' },
  loading: { textAlign: 'center', padding: '60px', fontSize: '15px', color: '#888', fontFamily: FONT },
  empty: { textAlign: 'center', padding: '60px', fontSize: '15px', color: '#888', fontFamily: FONT },
  list: { display: 'flex', flexDirection: 'column', gap: '12px' },
  item: { backgroundColor: 'white', border: '1px solid #e8e4dc', borderRadius: '6px', padding: '14px 16px' },
  itemClickable: {},
  itemHead: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '6px' },
  kindLabel: { fontSize: '12px', color: '#555', fontFamily: FONT, backgroundColor: '#f0ede8', borderRadius: '10px', padding: '1px 9px' },
  statusLabel: { fontSize: '12px', color: '#555', fontFamily: FONT, border: '1px solid #cfc9bd', borderRadius: '10px', padding: '1px 9px' },
  hiddenLabel: { fontSize: '12px', color: '#999', fontFamily: FONT },
  voteCount: { fontSize: '12px', color: '#777', fontFamily: FONT },
  time: { fontSize: '12px', color: '#aaa', fontFamily: FONT, marginLeft: 'auto' },
  aboutWrap: { marginBottom: '7px' },
  aboutLabel: { fontSize: '13px', color: '#777', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere' },
  about: { fontSize: '15px', color: '#333', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere' },
  said: { marginTop: '9px', borderLeft: '2px solid #ddd6c8', paddingLeft: '10px' },
  comment: { fontSize: '14px', color: '#555', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere' },
  nodeName: { fontSize: '15px', color: '#333', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere' },
  nodeAnswerComment: { fontSize: '14px', color: '#555', fontFamily: FONT, lineHeight: 1.4, marginLeft: '8px', overflowWrap: 'anywhere' },
  nodeAnswer: { display: 'flex', gap: '8px', alignItems: 'baseline', marginLeft: '8px', marginTop: '2px', flexWrap: 'wrap' },
  nodeAnswerTitle: { fontSize: '13px', color: '#444', fontFamily: FONT, textDecoration: 'underline', wordBreak: 'break-word' },
  nodeAnswerDate: { fontSize: '12px', color: '#999', fontFamily: FONT },
  actionRow: { display: 'flex', alignItems: 'center', gap: '12px', marginTop: '10px' },
  openBtn: { fontSize: '13px', color: '#333', cursor: 'pointer', fontFamily: FONT, border: '1px solid #333', background: 'transparent', padding: '4px 14px', borderRadius: '4px' },
  author: { fontSize: '13px', color: '#555', fontFamily: FONT },
  muted: { fontSize: '13px', color: '#999', fontFamily: FONT, marginTop: '8px' },
};

export default FeedbackInboxOverlay;
