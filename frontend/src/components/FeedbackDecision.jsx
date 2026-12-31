import React, { useState } from 'react';
import { feedbackAPI } from '../services/api';
import { LINK_AFFIRMATION } from '../config/constants';

// Phase 86a: the owner's buttons on a suggestion, the same in the inbox, a card's
// panel and a page's panel. What would change is shown by FeedbackChange, above it.
// "Accept" makes the change at once. A comment, a new-question suggestion (until 86b)
// and a suggestion that cannot be applied have "Mark incorporated" instead. After a
// decision the block stays and says what happened. House style: inline styles, explicit
// fontFamily, no coloured buttons, no emoji, no italics, only <button>s, no
// window.confirm/alert.
const FONT = '"EB Garamond", Georgia, serif';

const FeedbackDecision = ({ item, onDecided, onStale, onOpenQuestion, openLabel = 'Open the question' }) => {
  const [showReply, setShowReply] = useState(false);
  const [reply, setReply] = useState('');
  const [affirmed, setAffirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [result, setResult] = useState(null);

  const d = item.decision;
  const canAccept = !!d && d.action === 'accept' && !d.blocked && !item.isHidden;
  const needsAffirm = canAccept && d.needsAffirm;
  const note = reply.trim() || undefined;

  const run = async (fn, resultMsg) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setResult(resultMsg);
    } catch (e) {
      const code = e?.response?.data?.code;
      // Someone was faster: nothing was written, so show what is true now.
      if (code === 'changed_meanwhile') setErr('The text was changed a moment ago, so nothing was accepted. This is the latest version.');
      else if (code === 'not_open') setErr('This was decided a moment ago.');
      else setErr(e?.response?.data?.error || 'Action failed');
      if ((code === 'changed_meanwhile' || code === 'not_open') && onStale) onStale();
    } finally {
      setBusy(false);
    }
  };

  const accept = () => run(async () => {
    // The "Now" values on screen; the server refuses when one of them is out of date.
    const seen = {};
    for (const c of d.changes) seen[c.field] = c.from == null ? '' : c.from;
    const res = await feedbackAPI.accept(item.id, { seen, affirmed: needsAffirm ? affirmed : undefined, reply: note });
    const data = (res && res.data) || {};
    if (onDecided) await onDecided({ action: 'accept', renamed: data.renamed || null, conceptId: data.conceptId });
  }, item.kind === 'edit_question'
    ? 'Accepted. The question now has this wording, and the next import keeps it.'
    : 'Accepted. The answer was changed, and the next import keeps it.');

  const setStatus = (status, action, msg) => run(async () => {
    await feedbackAPI.setStatus(item.id, status, note);
    if (onDecided) await onDecided({ action });
  }, msg);

  const openBtn = onOpenQuestion && <button type="button" onClick={onOpenQuestion} style={styles.linkBtn}>{openLabel}</button>;

  if (result) {
    return (
      <div style={styles.wrap}>
        <div style={styles.result}>{result}</div>
        {openBtn && <div style={styles.buttons}>{openBtn}</div>}
      </div>
    );
  }

  const replyBtn = !showReply && <button type="button" onClick={() => setShowReply(true)} style={styles.linkBtn}>Add a reply</button>;
  const replyBox = showReply && (
    <textarea
      value={reply}
      onChange={(e) => setReply(e.target.value)}
      placeholder="Your reply goes out with the decision…"
      style={styles.textarea}
      rows={2}
      maxLength={2000}
      autoFocus
    />
  );

  if (item.status !== 'open') {
    return (
      <div style={styles.wrap}>
        {item.applied && <div style={styles.note}>The change was made when this was accepted. Reopening does not undo it.</div>}
        {replyBox}
        <div style={styles.buttons}>
          <button type="button" onClick={() => setStatus('open', 'reopened', 'Reopened.')} disabled={busy} style={styles.btn}>Reopen</button>
          {replyBtn}
          {openBtn}
        </div>
        {err && <div style={styles.error}>{err}</div>}
      </div>
    );
  }

  const blockedByTick = needsAffirm && !affirmed;
  const mark = () => setStatus('incorporated', 'incorporated', 'Marked incorporated.');
  return (
    <div style={styles.wrap}>
      {item.kind === 'general' && <div style={styles.note}>A comment has no change that Orca could make. Make it on the page, then mark this incorporated.</div>}
      {item.isHidden && d && d.action === 'accept' && <div style={styles.note}>This suggestion is hidden. Show it again to accept it.</div>}
      {needsAffirm && (
        <label style={styles.affirmLabel}>
          <input type="checkbox" checked={affirmed} onChange={(e) => setAffirmed(e.target.checked)} style={styles.affirmCheckbox} />
          <span style={styles.affirmText}>{LINK_AFFIRMATION}</span>
        </label>
      )}
      {replyBox}
      <div style={styles.buttons}>
        {canAccept
          ? <button type="button" onClick={accept} disabled={busy || blockedByTick} style={{ ...styles.primaryBtn, ...(blockedByTick ? styles.off : {}) }}>Accept</button>
          : <button type="button" onClick={mark} disabled={busy} style={styles.btn}>Mark incorporated</button>}
        <button type="button" onClick={() => setStatus('declined', 'declined', 'Declined.')} disabled={busy} style={styles.btn}>Decline</button>
        {replyBtn}
        {openBtn}
        {canAccept && <button type="button" onClick={mark} disabled={busy} style={styles.quietBtn} title="You made the change yourself, in other words">Mark incorporated</button>}
      </div>
      {err && <div style={styles.error}>{err}</div>}
    </div>
  );
};

const styles = {
  wrap: { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '9px' },
  result: { fontSize: '15px', color: '#333', fontFamily: FONT, lineHeight: 1.45 },
  note: { fontSize: '14px', color: '#666', fontFamily: FONT, lineHeight: 1.4 },
  affirmLabel: { display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: 'pointer' },
  affirmCheckbox: { marginTop: '3px', flexShrink: 0 },
  affirmText: { fontSize: '12px', color: '#666', fontFamily: FONT, lineHeight: 1.4 },
  textarea: { width: '100%', fontFamily: FONT, fontSize: '14px', color: '#333', backgroundColor: 'white', border: '1px solid #d4d0c8', borderRadius: '4px', padding: '6px 8px', outline: 'none', boxSizing: 'border-box', resize: 'vertical' },
  buttons: { display: 'flex', gap: '8px 12px', flexWrap: 'wrap', alignItems: 'center' },
  primaryBtn: { fontSize: '14px', color: '#faf9f6', backgroundColor: '#333', cursor: 'pointer', fontFamily: FONT, border: '1px solid #333', padding: '5px 16px', borderRadius: '4px' },
  off: { opacity: 0.4, cursor: 'default' },
  btn: { fontSize: '14px', color: '#333', cursor: 'pointer', fontFamily: FONT, border: '1px solid #333', background: 'white', padding: '5px 14px', borderRadius: '4px' },
  linkBtn: { fontSize: '14px', color: '#555', cursor: 'pointer', fontFamily: FONT, textDecoration: 'underline', border: 'none', background: 'none', padding: 0 },
  quietBtn: { fontSize: '13px', color: '#777', cursor: 'pointer', fontFamily: FONT, textDecoration: 'underline', border: 'none', background: 'none', padding: 0 },
  error: { fontSize: '14px', color: '#c44', fontFamily: FONT },
};

export default FeedbackDecision;
