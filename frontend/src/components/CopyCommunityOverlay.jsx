import React, { useState, useEffect, useRef } from 'react';
import { communitiesAPI } from '../services/api';

// Phase 75c: the copy flow. Prefills the name ("Copy of <source>") and description,
// runs a dry run on open to show the counts in plain sentences, and copies on
// Confirm. A copy is always a curated community owned only by the copier.
const CopyCommunityOverlay = ({ communityId, sourceName, sourceMode, sourceDescription = '', onClose, onCopied }) => {
  const prefillName = (`Copy of ${sourceName || 'community'}`).slice(0, 255);
  const [name, setName] = useState(prefillName);
  const [description, setDescription] = useState(sourceDescription || '');
  // Phase 84b: the optional "What will you do differently?" becomes the copy's
  // method.differs.
  const [differs, setDiffers] = useState('');
  // Phase 75c: sourceDescription may arrive after mount (the parent loads it async).
  // Adopt it only if the user has not edited the field yet, so we never overwrite
  // anything typed.
  const descTouchedRef = useRef(false);
  useEffect(() => {
    if (!descTouchedRef.current) setDescription(sourceDescription || '');
  }, [sourceDescription]);
  const [counts, setCounts] = useState(null);
  const [dryError, setDryError] = useState('');
  const [loadingDry, setLoadingDry] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Phase 84d-2: the user changed something (any field edit). A click outside closes
  // the box only when nothing has been changed; Cancel always closes; a press that
  // starts inside the box must not close it when it ends on the backdrop.
  const [dirty, setDirty] = useState(false);
  const downOnBackdrop = useRef(false);
  // Stale-State Guard: ignore a dry run that resolves after the overlay closed.
  const reqRef = useRef(0);

  const onBackdropClick = (e) => {
    if (e.target !== e.currentTarget) return;
    if (!downOnBackdrop.current) return; // the press started inside the box
    if (busy || dirty) return;           // keep the box open while busy or changed
    onClose();
  };

  useEffect(() => {
    const myReq = ++reqRef.current;
    setLoadingDry(true);
    setDryError('');
    communitiesAPI.copyCommunity(communityId, { name: prefillName, description: '', dryRun: true })
      .then((res) => {
        if (reqRef.current !== myReq) return;
        setCounts(res.data.counts || null);
      })
      .catch((err) => {
        if (reqRef.current !== myReq) return;
        setDryError(err.response?.data?.error || 'Could not prepare the copy.');
      })
      .finally(() => {
        if (reqRef.current === myReq) setLoadingDry(false);
      });
    return () => { reqRef.current++; };
  }, [communityId]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = (x) => (x == null ? 0 : x).toLocaleString();
  const plural = (x, s, p) => `${n(x)} ${x === 1 ? s : (p || s + 's')}`;

  const copySentence = () => {
    if (!counts) return '';
    const parts = [plural(counts.questions, 'question'), plural(counts.answers, 'answer')];
    if (counts.tagGroups > 0) parts.push(plural(counts.tagGroups, 'tag group'));
    if (counts.raisedBy > 0) parts.push(plural(counts.raisedBy, 'raised-by link'));
    // Join with commas and a trailing "and".
    let list;
    if (parts.length === 1) list = parts[0];
    else list = parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
    return `${list} will be copied.`;
  };

  const skippedSentence = () => {
    if (!counts) return '';
    const bits = [];
    if (counts.skippedHidden > 0) bits.push(`${plural(counts.skippedHidden, 'hidden question')}`);
    if (counts.skippedLegalHold > 0) bits.push(`${plural(counts.skippedLegalHold, 'legal-held question')}`);
    if (bits.length === 0) return '';
    return `${bits.join(' and ')} will be left out.`;
  };

  const handleCopy = async () => {
    const trimmed = name.trim();
    if (busy) return;
    if (!trimmed) { setError('A name is required.'); return; }
    setBusy(true);
    setError('');
    try {
      const res = await communitiesAPI.copyCommunity(communityId, { name: trimmed, description: description.trim(), dryRun: false, differs: differs.trim() || undefined });
      if (onCopied) onCopied(res.data.community);
    } catch (err) {
      const code = err.response?.data?.code;
      if (code === 'name_taken') setError('A community with this name already exists.');
      else if (code === 'too_large') setError(err.response?.data?.error || 'This community is too large to copy.');
      else if (code === 'rate_limited') setError(err.response?.data?.error || 'You have reached the daily copy limit.');
      else setError(err.response?.data?.error || 'Could not copy this community.');
      setBusy(false);
    }
  };

  return (
    <div
      style={styles.overlay}
      onMouseDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={onBackdropClick}
    >
      <div style={styles.modal} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <div style={styles.title}>Copy “{sourceName}”</div>

        <div style={styles.field}>
          <span style={styles.label}>Name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => { setName(e.target.value); setError(''); setDirty(true); }}
            maxLength={255}
            style={styles.input}
          />
        </div>
        <div style={styles.field}>
          <span style={styles.label}>Description</span>
          <textarea
            value={description}
            onChange={(e) => { descTouchedRef.current = true; setDescription(e.target.value); setDirty(true); }}
            rows={3}
            style={styles.textarea}
          />
        </div>
        <div style={styles.field}>
          <span style={styles.label}>What will you do differently? (optional)</span>
          <span style={styles.hint}>Shown on the copy’s page. You can change it later.</span>
          <textarea
            value={differs}
            onChange={(e) => { setDiffers(e.target.value.slice(0, 300)); setDirty(true); }}
            rows={2}
            maxLength={300}
            style={styles.textarea}
          />
        </div>

        {loadingDry ? (
          <div style={styles.muted}>Preparing the copy…</div>
        ) : dryError ? (
          <div style={styles.error}>{dryError}</div>
        ) : counts ? (
          <div style={styles.counts}>
            <p style={styles.sentence}>{copySentence()}</p>
            {skippedSentence() && <p style={styles.sentence}>{skippedSentence()}</p>}
            <p style={styles.notCopied}>Not copied: votes, reader feedback and owners.</p>
            {counts.importSources > 0 && (
              <p style={styles.notCopied}>You can import newer files from the same source into the copy.</p>
            )}
            {sourceMode !== 'curated' && (
              <p style={styles.notCopied}>The copy will be a curated community: you will be its only owner, and links become answers.</p>
            )}
          </div>
        ) : null}

        {error && <div style={styles.error}>{error}</div>}

        <div style={styles.buttons}>
          <button
            type="button"
            style={{ ...styles.button, ...((busy || loadingDry || dryError) ? styles.disabled : {}) }}
            onClick={handleCopy}
            disabled={busy || loadingDry || !!dryError}
          >
            {busy ? 'Copying…' : 'Copy'}
          </button>
          <button type="button" style={styles.button} onClick={onClose} disabled={busy}>Cancel</button>
        </div>
      </div>
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  overlay: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 },
  modal: { backgroundColor: '#faf9f6', border: '1px solid #d4d0c8', borderRadius: '6px', padding: '24px', maxWidth: '460px', width: '90%', fontFamily: FONT },
  title: { fontSize: '18px', color: '#222', marginBottom: '14px' },
  field: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '12px' },
  label: { fontSize: '13px', color: '#666', fontFamily: FONT },
  hint: { fontSize: '12px', color: '#999', fontFamily: FONT },
  input: { padding: '8px 10px', fontSize: '14px', fontFamily: FONT, border: '1px solid #ccc', borderRadius: '4px', outline: 'none', color: '#333', backgroundColor: 'white', boxSizing: 'border-box' },
  textarea: { padding: '8px 10px', fontSize: '14px', fontFamily: FONT, border: '1px solid #ccc', borderRadius: '4px', outline: 'none', color: '#333', backgroundColor: 'white', resize: 'vertical', boxSizing: 'border-box' },
  counts: { marginBottom: '12px' },
  sentence: { fontSize: '14px', color: '#333', fontFamily: FONT, margin: '0 0 6px 0', lineHeight: 1.45 },
  notCopied: { fontSize: '13px', color: '#777', fontFamily: FONT, margin: '0 0 4px 0', lineHeight: 1.45 },
  muted: { fontSize: '14px', color: '#888', fontFamily: FONT, marginBottom: '12px' },
  error: { fontSize: '13px', color: '#c33', fontFamily: FONT, marginBottom: '8px' },
  buttons: { display: 'flex', gap: '8px' },
  button: { padding: '6px 14px', backgroundColor: 'transparent', color: '#333', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, fontWeight: '500', whiteSpace: 'nowrap' },
  disabled: { opacity: 0.5, cursor: 'default' },
};

export default CopyCommunityOverlay;
