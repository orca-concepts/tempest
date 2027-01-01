import React, { useState, useRef, useEffect } from 'react';
import { communitiesAPI } from '../services/api';

// Phase 87a: the owner's form for the link to the extraction tool, on "How this graph is
// made"; in a copy also "What is different from the original". It resubmits the
// community's whole method set (setMethod replaces it), so the other stored parts
// (papers / placement / answers / checks) are kept. An empty field clears its value.
const FONT = '"EB Garamond", Georgia, serif';

const DIFFERS_MAX = 300;

function ExtractionToolForm({ communityId, currentUrl = '', ownerMethod = {}, isCopy = false, onClose, onSaved }) {
  const [url, setUrl] = useState(currentUrl || '');
  const firstDiffers = (ownerMethod && ownerMethod.differs) || '';
  const [differs, setDiffers] = useState(firstDiffers);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const downOnBackdrop = useRef(false);
  const dirty = (url || '') !== (currentUrl || '') || differs !== firstDiffers;
  // Escape closes, unless something has been typed.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !dirty && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, busy, onClose]);

  const save = async () => {
    if (busy) return;
    setBusy(true); setError('');
    const payload = { ...(ownerMethod || {}) };
    const t = (url || '').trim();
    // A link that only comes from the file is not written down as the owner's own.
    if (t && (t !== currentUrl || payload.tool_url)) payload.tool_url = t; else if (!t) delete payload.tool_url;
    if (isCopy) { if (differs.trim()) payload.differs = differs.trim(); else delete payload.differs; }
    try {
      const res = await communitiesAPI.setMethod(communityId, payload);
      onSaved(res && res.data ? res.data : null);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save. Your text has been kept.');
      setBusy(false);
    }
  };

  const body = (
    <div style={styles.modal} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div style={styles.formTitle}>Extraction Tool</div>
      <div style={styles.hint}>
        If you changed the tool, link to your own copy. Check that it holds no keys or private papers.
      </div>
      <input
        type="text"
        aria-label="Link to the extraction tool"
        value={url}
        onChange={(e) => setUrl(e.target.value.slice(0, 2048))}
        placeholder="https://github.com/…"
        style={styles.input}
      />
      {isCopy && (
        <label style={styles.field}>
          <span style={styles.formTitle}>What is different from the original</span>
          <span style={styles.hint}>Shown on the community page and in lists of related communities.</span>
          <textarea value={differs} onChange={(e) => setDiffers(e.target.value)} maxLength={DIFFERS_MAX} rows={2} style={{ ...styles.input, resize: 'vertical' }} />
          {DIFFERS_MAX - differs.length < 100 && <span style={styles.hint}>{DIFFERS_MAX - differs.length} characters left</span>}
        </label>
      )}
      {error && <div style={styles.error}>{error}</div>}
      <div style={styles.buttons}>
        <button type="button" style={{ ...styles.button, ...(busy ? styles.disabled : {}) }} onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        {onClose && <button type="button" style={styles.button} onClick={onClose} disabled={busy}>Cancel</button>}
      </div>
    </div>
  );
  return (
    <div
      style={styles.overlay}
      onMouseDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target === e.currentTarget && downOnBackdrop.current && !dirty && onClose) onClose(); }}
    >
      {body}
    </div>
  );
}

const styles = {
  overlay: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10070, padding: '16px' },
  modal: { backgroundColor: '#faf9f6', border: '1px solid #d4d0c8', borderRadius: '6px', padding: '22px', maxWidth: '520px', width: '100%', fontFamily: FONT },
  field: { display: 'flex', flexDirection: 'column', marginTop: '16px' },
  formTitle: { fontSize: '16px', marginBottom: '6px', fontFamily: FONT },
  hint: { fontSize: '12px', color: '#888', marginBottom: '8px', fontFamily: FONT, lineHeight: 1.45 },
  input: { width: '100%', padding: '8px 10px', fontSize: '14px', fontFamily: FONT, border: '1px solid #ccc', borderRadius: '4px', outline: 'none', color: '#333', backgroundColor: 'white', boxSizing: 'border-box' },
  error: { fontSize: '13px', color: '#c33', fontFamily: FONT, margin: '6px 0' },
  buttons: { display: 'flex', gap: '8px', marginTop: '10px' },
  button: { padding: '6px 14px', backgroundColor: 'transparent', color: '#333', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, whiteSpace: 'nowrap' },
  disabled: { opacity: 0.5, cursor: 'default' },
};

export default ExtractionToolForm;
