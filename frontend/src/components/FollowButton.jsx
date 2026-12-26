import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { followsAPI, usersAPI } from '../services/api';

// Phase 80a: one shared "Email updates" control for a curated community or a question.
// Pass a community (communityId) OR a question (edgeId); communityName/communitySlug
// give the panel its wording. Guests get the button but clicking asks them to log in.
// The button only stores the follow — nothing is sent (that is 80b).
//
// buttonStyle lets each page match the height of the buttons beside it (the question
// page's Share is taller than the community header's), without the panel caring.

const FONT = '"EB Garamond", Georgia, serif';
const FREQ = [
  { key: 'every', label: 'Every change', hint: 'Edits made close together arrive in one email.' },
  { key: 'daily', label: 'Daily', hint: 'One email on days with changes.' },
  { key: 'weekly', label: 'Weekly', hint: 'One email on Mondays, if anything changed.' },
];
const freqText = (f) => (f === 'every' ? 'every change' : f);
const EDGE_GAP = 8; // keep the panel at least this far from either window edge

export default function FollowButton({ communityId, communityName, edgeId = null, isGuest = false, onRequestLogin, onChanged, buttonStyle }) {
  const isEdge = edgeId != null;
  const suggested = isEdge ? 'every' : 'weekly';

  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(null); // { follow, community } | null
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState('');       // "Saved" / "Stopped"
  const [error, setError] = useState('');        // generic error message
  const [needsVerify, setNeedsVerify] = useState(false); // email_unverified
  const [verifyMsg, setVerifyMsg] = useState(''); // after sending a verification email
  const [panelLeft, setPanelLeft] = useState(0); // px offset from the wrapper's left edge
  const wrapRef = useRef(null);
  const reqGen = useRef(0);

  // Load the current follow status (logged-in only; guests make no /status request).
  useEffect(() => {
    setStatus(null); setOpen(false); setFlash(''); setError(''); setNeedsVerify(false); setVerifyMsg('');
    if (isGuest) return undefined;
    const gen = ++reqGen.current;
    followsAPI.status(isEdge ? { edgeId } : { communityId })
      .then((res) => { if (gen === reqGen.current) setStatus(res.data); })
      .catch(() => { if (gen === reqGen.current) setStatus({ follow: null, community: null }); });
    return () => { reqGen.current++; };
  }, [isEdge, edgeId, communityId, isGuest]);

  // Keep the open panel fully inside the window (≥ EDGE_GAP from both edges),
  // recalculated whenever it opens and on resize.
  const place = useCallback(() => {
    if (!wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    // clientWidth excludes any scrollbar and is not inflated when the page is wider
    // than the screen (as it can be on a phone), unlike window.innerWidth.
    const vw = document.documentElement.clientWidth;
    const width = Math.min(300, vw * 0.86);
    let vpLeft = rect.right - width;           // right-aligned to the button by default
    const maxLeft = vw - EDGE_GAP - width;
    if (vpLeft > maxLeft) vpLeft = maxLeft;
    if (vpLeft < EDGE_GAP) vpLeft = EDGE_GAP;   // never run off the left edge
    setPanelLeft(vpLeft - rect.left);
  }, []);

  useLayoutEffect(() => { if (open) place(); }, [open, place]);

  useEffect(() => {
    if (!open) return undefined;
    const onResize = () => place();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, place]);

  // Close on Escape or a click outside the panel.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, [open]);

  const follow = status && status.follow;
  const communityFollow = status && status.community;

  const label = follow ? `Email updates: ${freqText(follow.frequency)}` : 'Email updates';

  const openPanel = () => {
    if (isGuest) { if (onRequestLogin) onRequestLogin(); return; }
    setError(''); setFlash('');
    setOpen((v) => !v);
  };

  const save = async (frequency) => {
    if (busy) return;
    setBusy(true); setError(''); setFlash(''); setNeedsVerify(false); setVerifyMsg('');
    try {
      const res = await followsAPI.save(isEdge ? { edgeId, frequency } : { communityId, frequency });
      setStatus((s) => ({ follow: res.data.follow, community: isEdge ? (s ? s.community : null) : res.data.follow }));
      setFlash('Saved');
      if (onChanged) onChanged();
    } catch (err) {
      const code = err.response && err.response.data && err.response.data.code;
      if (code === 'email_unverified') setNeedsVerify(true);
      else setError((err.response && err.response.data && err.response.data.error) || 'Could not save.');
    } finally { setBusy(false); }
  };

  const stop = async () => {
    if (busy || !follow) return;
    setBusy(true); setError(''); setFlash('');
    try {
      await followsAPI.remove(follow.id);
      setStatus((s) => ({ follow: null, community: isEdge ? (s ? s.community : null) : null }));
      setFlash('Stopped');
      if (onChanged) onChanged();
    } catch (err) {
      setError((err.response && err.response.data && err.response.data.error) || 'Could not stop.');
    } finally { setBusy(false); }
  };

  const sendVerification = async () => {
    if (busy) return;
    setBusy(true); setError(''); setVerifyMsg('');
    try {
      await usersAPI.sendVerification();
      setVerifyMsg('We sent you a verification link. It works for 24 hours.');
    } catch (err) {
      const code = err.response && err.response.data && err.response.data.error;
      if (code === 'already_verified') { setNeedsVerify(false); setVerifyMsg('Your email is already verified.'); }
      else setError('Could not send the email. Please try again.');
    } finally { setBusy(false); }
  };

  return (
    <span ref={wrapRef} style={styles.wrap}>
      <button style={{ ...styles.button, ...(buttonStyle || {}) }} onClick={openPanel} title="Get email updates about changes">{label}</button>
      {open && (
        <div style={{ ...styles.panel, left: panelLeft }}>
          <div style={styles.panelHead}>
            {isEdge
              ? 'Email me about changes to this question and everything beneath it'
              : `Email me about changes to ${communityName || 'this community'}`}
          </div>
          {isEdge && communityFollow && (
            <div style={styles.note}>You already get {freqText(communityFollow.frequency)} emails about all of {communityName || 'this community'}.</div>
          )}
          {FREQ.map((f) => {
            const current = follow && follow.frequency === f.key;
            return (
              <button
                key={f.key}
                style={{ ...styles.choice, ...(current ? styles.choiceCurrent : {}) }}
                onClick={() => save(f.key)}
                disabled={busy}
              >
                <span style={styles.choiceLabel}>
                  {f.label}
                  {current && <span style={styles.tag}>current</span>}
                  {!follow && f.key === suggested && <span style={styles.tag}>suggested</span>}
                </span>
                <span style={styles.choiceHint}>{f.hint}</span>
              </button>
            );
          })}
          {follow && (
            <button style={styles.stopBtn} onClick={stop} disabled={busy}>Stop these emails</button>
          )}
          {flash && <div style={styles.flash}>{flash}</div>}
          {needsVerify && (
            <div style={styles.verifyBox}>
              <div style={styles.note}>Verify your email address first, then you can get updates.</div>
              {!verifyMsg && <button style={styles.stopBtn} onClick={sendVerification} disabled={busy}>Send verification email</button>}
            </div>
          )}
          {/* Rendered outside the verify box so messages (e.g. "already verified",
              which clears needsVerify) still show. */}
          {verifyMsg && <div style={styles.flash}>{verifyMsg}</div>}
          {error && <div style={styles.error}>{error}</div>}
        </div>
      )}
    </span>
  );
}

const styles = {
  wrap: { position: 'relative', display: 'inline-block' },
  button: {
    padding: '6px 14px', backgroundColor: 'transparent', color: '#333', border: '1px solid #333',
    borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, fontWeight: '500', whiteSpace: 'nowrap',
  },
  panel: {
    position: 'absolute', top: '100%', marginTop: '6px', zIndex: 10000,
    width: 'min(300px, 86vw)', backgroundColor: '#fffdf9', border: '1px solid #d4d0c8', borderRadius: '6px',
    padding: '14px', fontFamily: FONT, boxShadow: '0 2px 10px rgba(0,0,0,0.12)', textAlign: 'left',
  },
  panelHead: { fontSize: '14px', color: '#222', marginBottom: '10px', lineHeight: 1.35 },
  note: { fontSize: '13px', color: '#666', marginBottom: '10px' },
  choice: {
    display: 'block', width: '100%', textAlign: 'left', marginBottom: '6px', padding: '8px 10px',
    backgroundColor: 'transparent', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', fontFamily: FONT,
  },
  choiceCurrent: { border: '1px solid #333', backgroundColor: '#f3f1ea' },
  choiceLabel: { display: 'block', fontSize: '14px', color: '#222' },
  choiceHint: { display: 'block', fontSize: '12px', color: '#777', marginTop: '2px' },
  tag: { marginLeft: '8px', fontSize: '11px', color: '#777' },
  stopBtn: {
    display: 'block', width: '100%', marginTop: '4px', padding: '7px 10px', backgroundColor: 'transparent',
    color: '#333', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT,
  },
  verifyBox: { marginTop: '8px', paddingTop: '8px', borderTop: '1px solid #e7e3da' },
  flash: { fontSize: '13px', color: '#333', marginTop: '8px' },
  error: { fontSize: '13px', color: '#333', marginTop: '8px' },
};
