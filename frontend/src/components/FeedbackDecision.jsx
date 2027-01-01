import React, { useState, useRef } from 'react';
import { feedbackAPI } from '../services/api';
import { LINK_AFFIRMATION } from '../config/constants';

const FIELD_LABEL = { publishedOn: 'Publication date, needed to accept', publisher: 'Published in, needed to accept' };

// Phase 86a: the owner's buttons on a suggestion, the same in the inbox, a card's
// panel and a page's panel. What would change is shown by FeedbackChange, above it.
// "Accept" makes the change at once. A comment and a suggestion that cannot be applied
// have "Mark incorporated" instead. After a
// decision the block stays and says what happened. House style: inline styles, explicit
// fontFamily, no coloured buttons, no emoji, no italics, only <button>s, no
// window.confirm/alert.
const FONT = '"EB Garamond", Georgia, serif';

const FeedbackDecision = ({ item, onDecided, onStale, onOpenQuestion, openLabel = 'Open the question' }) => {
  const [showReply, setShowReply] = useState(false);
  const [reply, setReply] = useState('');
  const [affirmed, setAffirmed] = useState(false);
  const [filled, setFilled] = useState({}); // Phase 86b: owner-supplied date/venue/title
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [result, setResult] = useState(null);
  const addedRef = useRef(null);

  const d = item.decision;
  const isAdd = item.kind === 'new_answer' || item.kind === 'new_child';
  const canAccept = !!d && d.action === 'accept' && !d.blocked && !item.isHidden;
  const needsAffirm = canAccept && d.needsAffirm;
  const needs = (canAccept && d.needs) || [];
  const note = reply.trim() || undefined;
  const setFilledField = (key, field, value) => setFilled((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), [field]: value } }));
  // Every field the owner must still supply (a date and a venue for an added answer).
  const missingFilled = needs.some((n) => {
    const key = n.nodeId == null ? 'answer' : String(n.nodeId);
    return n.fields.some((f) => !((filled[key] || {})[f] || '').trim());
  });

  const run = async (fn, resultMsg) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setResult(typeof resultMsg === 'function' ? resultMsg() : resultMsg);
    } catch (e) {
      const code = e?.response?.data?.code;
      // Someone was faster: nothing was written, so show what is true now.
      if (isAdd && (code === 'changed_meanwhile' || code === 'nothing_to_apply')) setErr('The graph was changed a moment ago, so nothing was added. This is the latest version.');
      else if (code === 'changed_meanwhile') setErr('The text was changed a moment ago, so nothing was accepted. This is the latest version.');
      else if (code === 'not_open') setErr('This was decided a moment ago.');
      else if (code === 'fields_missing') setErr('Fill in the publication date and venue first.');
      else setErr(e?.response?.data?.error || 'Action failed');
      if (['changed_meanwhile', 'not_open', 'nothing_to_apply', 'exists_elsewhere', 'legal_hold'].includes(code) && onStale) onStale();
    } finally {
      setBusy(false);
    }
  };

  const accept = () => run(async () => {
    let body;
    if (isAdd) {
      body = { filled, affirmed: needsAffirm ? affirmed : undefined, reply: note };
    } else {
      // The "Now" values on screen; the server refuses when one of them is out of date.
      const seen = {};
      for (const c of d.changes) seen[c.field] = c.from == null ? '' : c.from;
      body = { seen, affirmed: needsAffirm ? affirmed : undefined, reply: note };
    }
    const res = await feedbackAPI.accept(item.id, body);
    const data = (res && res.data) || {};
    addedRef.current = data.added || null;
    if (onDecided) await onDecided({ action: 'accept', renamed: data.renamed || null, conceptId: data.conceptId, rootList: data.rootList, added: data.added });
  }, () => {
    if (item.kind === 'edit_question') return 'Accepted. The question now has this wording, and the next import keeps it.';
    if (item.kind === 'edit_answer') return 'Accepted. The answer was changed, and the next import keeps it.';
    if (item.kind === 'new_answer') return 'Accepted. The paper was added, and the next import keeps it.';
    const a = addedRef.current || {};
    const q = a.questions || 0, an = a.answers || 0;
    const qp = `${q} question${q === 1 ? '' : 's'}`;
    const ap = `${an} answer${an === 1 ? '' : 's'}`;
    const what = [q && qp, an && ap].filter(Boolean).join(' and ');
    return q + an === 1 ? `Accepted. ${what} was added, and the next import keeps it.` : `Accepted. ${what} were added, and the next import keeps them.`;
  });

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

  const blockedByTick = (needsAffirm && !affirmed) || missingFilled;
  const mark = () => setStatus('incorporated', 'incorporated', 'Marked incorporated.');
  const multiNeeds = needs.length > 1;
  return (
    <div style={styles.wrap}>
      {item.kind === 'general' && (
        <div style={styles.note}>
          {item.choiceKey
            ? (item.choiceChangeable
              ? 'To follow it, open the choice and press Change, then mark this incorporated.'
              : 'To follow it, change the choice in your file and import the file, then mark this incorporated.')
            : 'A comment has no change that Orca could make. Make it on the page, then mark this incorporated.'}
        </div>
      )}
      {item.isHidden && d && d.action === 'accept' && <div style={styles.note}>This suggestion is hidden. Show it again to accept it.</div>}
      {/* Phase 86b: what is missing for an added answer, asked right here. */}
      {canAccept && needs.map((n) => {
        const key = n.nodeId == null ? 'answer' : String(n.nodeId);
        return (
          <div key={key} style={styles.needsBlock}>
            {multiNeeds && <div style={styles.needsLabel}>{n.label}</div>}
            {n.fields.map((f) => (
              <label key={f} style={styles.needField}>
                <span style={styles.needFieldText}>{FIELD_LABEL[f] || f}</span>
                <input
                  type={f === 'publishedOn' ? 'date' : 'text'}
                  value={(filled[key] || {})[f] || ''}
                  onChange={(e) => setFilledField(key, f, e.target.value)}
                  placeholder={f === 'publisher' ? 'Journal, book, or outlet' : ''}
                  style={f === 'publishedOn' ? styles.dateInput : styles.input}
                  maxLength={f === 'publisher' ? 200 : undefined}
                />
              </label>
            ))}
          </div>
        );
      })}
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
  needsBlock: { display: 'flex', flexDirection: 'column', gap: '5px' },
  needsLabel: { fontSize: '13px', color: '#555', fontFamily: FONT, overflowWrap: 'anywhere' },
  needField: { display: 'flex', flexDirection: 'column', gap: '2px' },
  needFieldText: { fontSize: '12px', color: '#666', fontFamily: FONT },
  input: { fontFamily: FONT, fontSize: '14px', color: '#333', backgroundColor: 'white', border: '1px solid #d4d0c8', borderRadius: '3px', padding: '6px 8px', outline: 'none', boxSizing: 'border-box', maxWidth: '320px' },
  dateInput: { fontFamily: FONT, fontSize: '14px', color: '#333', backgroundColor: 'white', border: '1px solid #d4d0c8', borderRadius: '3px', padding: '5px 8px', outline: 'none', width: 'fit-content' },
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
