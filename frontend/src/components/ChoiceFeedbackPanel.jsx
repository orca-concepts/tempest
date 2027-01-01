import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { feedbackAPI } from '../services/api';
import { FeedbackItem, styles as panel } from './FeedbackPanel';

// Phase 87a: the discussion of one choice on "How this graph is made". It is reader
// feedback (kind general with a choice_key), so each comment is the same FeedbackItem as
// in a card's panel: votes, replies, editing, hiding and the owner's buttons. Comments
// on the current version come first; those on an earlier version stand below it, under
// what was done then. House style: inline styles, no colour, no italics, no emoji.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const longDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : '';
};

const ChoiceFeedbackPanel = ({ communityId, choiceKey, question, currentResult, atVersion = null, isGuest, currentUserId, onRequestLogin, onClose, onChanged }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [writing, setWriting] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [postError, setPostError] = useState(null);
  const reqGen = useRef(0);
  const earlierRef = useRef(null);
  const scrolled = useRef(false);

  const load = useCallback(async () => {
    const gen = ++reqGen.current;
    try {
      const res = await feedbackAPI.getChoice(communityId, choiceKey);
      if (gen !== reqGen.current) return;
      setData(res.data);
      setError(null);
    } catch (err) {
      if (gen === reqGen.current) setError('Could not load the comments');
    }
  }, [communityId, choiceKey]);
  useEffect(() => { load(); }, [load]);

  // A text that has been started is not lost by Escape or a click outside.
  const typed = writing && comment.trim() !== '';
  const closeIfEmpty = useCallback(() => { if (!typed) onClose(); }, [typed, onClose]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') closeIfEmpty(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeIfEmpty]);

  // Opened from "2 comments" at an earlier version: show that part.
  useEffect(() => {
    if (!data || atVersion == null || scrolled.current || !earlierRef.current) return;
    scrolled.current = true;
    earlierRef.current.scrollIntoView({ block: 'start' });
  }, [data, atVersion]);

  const refresh = useCallback(async () => {
    await load();
    if (onChanged) onChanged();
  }, [load, onChanged]);

  const requestLogin = () => { onClose(); if (onRequestLogin) onRequestLogin(); };

  const post = async () => {
    if (busy || !comment.trim()) return;
    setBusy(true);
    setPostError(null);
    try {
      await feedbackAPI.createChoiceComment({ communityId, choiceKey, comment: comment.trim() });
      setComment('');
      setWriting(false);
      await refresh();
    } catch (err) {
      setPostError(err?.response?.data?.error || 'Could not post the comment. Your text has been kept.');
    } finally {
      setBusy(false);
    }
  };

  const items = (data && data.items) || [];
  const current = data ? items.filter((i) => i.choiceVersion === data.currentVersion) : [];
  const earlier = data ? data.versions.filter((v) => v.version !== data.currentVersion).sort((a, b) => b.version - a.version)
    .map((v) => ({ ...v, items: items.filter((i) => i.choiceVersion === v.version) })).filter((v) => v.items.length > 0) : [];

  const renderItem = (item) => {
    const then = item.snapshot && item.snapshot.result;
    return (
      <FeedbackItem
        key={item.id}
        item={item}
        note={then && currentResult && then !== currentResult ? `When this was written: ${then}` : null}
        isOwner={!!data.isOwner && !data.archived}
        canModerate={!!data.canModerate}
        currentUserId={currentUserId}
        onChanged={refresh}
        onPageRefresh={refresh}
        onStale={load}
        isGuest={isGuest}
        onRequestLogin={requestLogin}
      />
    );
  };

  return createPortal((
    <div style={panel.overlay} onClick={closeIfEmpty}>
      <div style={panel.panel} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={question}>
        <div style={panel.header}>
          <div style={panel.headerTitle}>{question}</div>
          <button type="button" onClick={onClose} style={panel.closeBtn} title="Close">✕</button>
        </div>
        <div style={panel.subHeader}>Discussion of this choice, for this graph</div>

        {data && !data.archived && (
          <div style={panel.suggestSection}>
            {writing && !isGuest ? (
              <div style={panel.form}>
                <textarea value={comment} onChange={(e) => setComment(e.target.value)} style={panel.textarea} rows={4} maxLength={2000} placeholder="What works, what doesn’t, or what you would do instead" aria-label="Comment" autoFocus />
                {postError && <div style={panel.error}>{postError}</div>}
                <div style={panel.formButtons}>
                  <button type="button" onClick={post} disabled={busy || !comment.trim()} style={{ ...panel.primaryBtn, ...(busy || !comment.trim() ? { opacity: 0.5 } : {}) }}>{busy ? 'Posting…' : 'Post comment'}</button>
                  <button type="button" onClick={() => { setWriting(false); setComment(''); setPostError(null); }} disabled={busy} style={panel.cancelBtn}>Cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={isGuest ? requestLogin : () => setWriting(true)} style={panel.primaryBtn}>Add a comment</button>
            )}
          </div>
        )}

        <div style={panel.list}>
          {!data && !error && <div style={panel.muted}>Loading…</div>}
          {error && <div style={panel.error}>{error}</div>}
          {data && data.archived && <div style={panel.muted}>This choice is no longer listed. Its comments can only be read.</div>}
          {data && current.length === 0 && earlier.length === 0 && <div style={panel.muted}>No comments yet.</div>}
          {current.map(renderItem)}
          {earlier.map((v) => (
            <React.Fragment key={v.version}>
              <div ref={v.version === atVersion ? earlierRef : null} style={localStyles.heading}>
                About an earlier version, until {longDate(v.until)}:
                <div>“{v.here}”</div>
              </div>
              {v.items.map(renderItem)}
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  ), document.body);
};

const localStyles = {
  heading: { fontSize: '14px', color: '#777', fontFamily: '"EB Garamond", Georgia, serif', lineHeight: 1.45, marginTop: '6px', scrollMarginTop: '20px', overflowWrap: 'anywhere' },
};

export default ChoiceFeedbackPanel;
