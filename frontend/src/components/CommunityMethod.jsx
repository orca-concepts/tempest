import React, { useState, useEffect, useRef } from 'react';
import { communitiesAPI } from '../services/api';

// Phase 84b: "How this graph is made" — shown on a curated community's page under the
// "Last updated" and "Copied from" lines. Every part is optional.
//   - "What is different: …" (the copy's `differs`) is always visible when filled in.
//   - "▸ How this graph is made" opens the other parts; hidden when none is filled.
//   - Owners get an Edit overlay (one box per part); `differs` only for a copy.
// Text is shown plain with its line breaks; addresses inside it are NOT linkified —
// only `tool_url` is a link (on `tool`'s text, or on the address when `tool` is empty).

const FONT = '"EB Garamond", Georgia, serif';

// Each part: key, label, hint, max length, whether multiline, and whether copy-only.
const PARTS = [
  { key: 'differs', label: 'What is different from the original', hint: 'Shown on this page and in lists of related communities.', max: 300, multiline: true, copyOnly: true },
  { key: 'papers', label: 'Where the papers come from', hint: 'Sources, search terms and dates.', max: 1000, multiline: true },
  { key: 'placement', label: 'How questions are placed', hint: 'Who or what decides where a question goes.', max: 1000, multiline: true },
  { key: 'answers', label: 'What counts as an answer', hint: '', max: 1000, multiline: true },
  { key: 'checks', label: 'What a person checks', hint: '', max: 1000, multiline: true },
  { key: 'tool', label: 'Tool and version', hint: '', max: 200, multiline: false },
  { key: 'tool_url', label: 'Link to the tool', hint: '', max: 2048, multiline: false },
];
// The parts shown under the expander (everything but `differs`).
const OTHER_KEYS = ['papers', 'placement', 'answers', 'checks'];

function fmtDate(d) {
  if (!d) return '';
  try {
    return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  } catch (e) { return ''; }
}

const CommunityMethod = ({ communityId, communityMode, isOwner = false, isCopy = false, method = null, methodUpdatedAt = null, methodLoaded = false, onMethodSaved }) => {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);

  if (communityMode !== 'curated') return null;

  // Phase 84d-1: the owner's Describe/Edit button appears only after this community's
  // method has loaded successfully. While it is loading, or if the request failed,
  // `method` is null and showing "Describe" would let a Save wipe unseen text.
  const showOwner = isOwner && methodLoaded;

  const m = method || {};
  const hasDiffers = !!(m.differs && String(m.differs).trim());
  const hasTool = !!((m.tool && String(m.tool).trim()) || (m.tool_url && String(m.tool_url).trim()));
  const hasOther = OTHER_KEYS.some((k) => m[k] && String(m[k]).trim()) || hasTool;
  const hasAny = hasDiffers || hasOther;

  // Readers and guests (and an owner whose method has not loaded) see nothing when
  // nothing is filled in.
  if (!hasAny && !showOwner) return null;

  const openEditor = () => { setEditing(true); };

  const toolRow = () => {
    const tool = m.tool && String(m.tool).trim();
    const url = m.tool_url && String(m.tool_url).trim();
    if (!tool && !url) return null;
    let body;
    if (tool && url) body = <a href={url} target="_blank" rel="noopener noreferrer" style={styles.link}>{tool}</a>;
    else if (tool) body = <span style={styles.value}>{tool}</span>;
    else body = <a href={url} target="_blank" rel="noopener noreferrer" style={styles.link}>{url}</a>;
    return (
      <div style={styles.part} key="tool">
        <div style={styles.partLabel}>Tool and version</div>
        <div>{body}</div>
      </div>
    );
  };

  return (
    <div style={styles.wrap}>
      {hasDiffers && (
        <div style={styles.differs}>
          <span style={styles.differsLabel}>What is different: </span>
          <span style={styles.value}>{String(m.differs).trim()}</span>
        </div>
      )}

      {hasOther && (
        <>
          <button type="button" style={styles.toggle} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? '▾' : '▸'} How this graph is made
          </button>
          {open && (
            <div style={styles.body}>
              {OTHER_KEYS.map((k) => {
                const v = m[k] && String(m[k]).trim();
                if (!v) return null;
                const part = PARTS.find((p) => p.key === k);
                return (
                  <div style={styles.part} key={k}>
                    <div style={styles.partLabel}>{part.label}</div>
                    <div style={styles.value}>{v}</div>
                  </div>
                );
              })}
              {toolRow()}
              {methodUpdatedAt && (
                <div style={styles.edited}>Last edited {fmtDate(methodUpdatedAt)}</div>
              )}
              {showOwner && (
                <button type="button" style={styles.editBtn} onClick={openEditor}>Edit</button>
              )}
            </div>
          )}
        </>
      )}

      {/* Owner entry point when there is no expander (nothing or only `differs`). */}
      {showOwner && !hasOther && (
        <button type="button" style={styles.describeBtn} onClick={openEditor}>
          {hasAny ? 'Edit how this graph is made' : 'Describe how this graph is made'}
        </button>
      )}

      {editing && (
        <MethodEditor
          communityId={communityId}
          isCopy={isCopy}
          method={m}
          onClose={() => setEditing(false)}
          onSaved={(newMethod, newUpdatedAt) => {
            setEditing(false);
            setOpen(true);
            if (onMethodSaved) onMethodSaved(newMethod, newUpdatedAt);
          }}
        />
      )}
    </div>
  );
};

// The edit overlay (styled like Rename): one box per part, a counter when fewer than
// 100 characters are left, and Save/Cancel. On a failed request the typed text is kept.
const MethodEditor = ({ communityId, isCopy, method, onClose, onSaved }) => {
  const parts = PARTS.filter((p) => !p.copyOnly || isCopy);
  const initial = useRef(null);
  if (initial.current === null) {
    const v = {};
    for (const p of parts) v[p.key] = (method && method[p.key]) ? String(method[p.key]) : '';
    initial.current = v;
  }
  const [values, setValues] = useState(() => ({ ...initial.current }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reqRef = useRef(0);
  // Phase 84d-3: a save that resolves after this editor has unmounted (the community
  // changed, remounting via key={communityId}) must never write to the new community.
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  // Phase 84d-2: a press that starts inside the box must not close it when it ends on
  // the backdrop (text selection); a backdrop click closes only when nothing changed.
  const downOnBackdrop = useRef(false);

  const dirty = parts.some((p) => (values[p.key] || '') !== (initial.current[p.key] || ''));
  const setVal = (key, val) => setValues((prev) => ({ ...prev, [key]: val }));

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    const payload = {};
    for (const p of parts) {
      const t = (values[p.key] || '').trim();
      if (t) payload[p.key] = t;
    }
    const myReq = ++reqRef.current;
    try {
      const res = await communitiesAPI.setMethod(communityId, payload);
      if (!mountedRef.current || reqRef.current !== myReq) return;
      onSaved(res.data.method || null, res.data.methodUpdatedAt || null);
    } catch (err) {
      if (!mountedRef.current || reqRef.current !== myReq) return;
      setError(err.response?.data?.error || 'Could not save. Your text has been kept.');
      setBusy(false);
    }
  };

  const onBackdropClick = (e) => {
    if (e.target !== e.currentTarget) return;
    if (!downOnBackdrop.current) return; // the press started inside the box
    if (dirty) return;                   // keep the box open when text has changed
    onClose();
  };

  return (
    <div
      style={styles.overlay}
      onMouseDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={onBackdropClick}
    >
      <div style={styles.modal} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <div style={styles.title}>How this graph is made</div>
        {parts.map((p) => {
          const val = values[p.key] || '';
          const left = p.max - val.length;
          return (
            <div style={styles.field} key={p.key}>
              <span style={styles.label}>{p.label}</span>
              {p.hint ? <span style={styles.hint}>{p.hint}</span> : null}
              {p.multiline ? (
                <textarea
                  value={val}
                  onChange={(e) => setVal(p.key, e.target.value.slice(0, p.max))}
                  rows={p.key === 'differs' ? 2 : 3}
                  maxLength={p.max}
                  style={styles.textarea}
                />
              ) : (
                <input
                  type="text"
                  value={val}
                  onChange={(e) => setVal(p.key, e.target.value.slice(0, p.max))}
                  maxLength={p.max}
                  style={styles.input}
                />
              )}
              {left < 100 && <span style={styles.counter}>{left} characters left</span>}
            </div>
          );
        })}
        {error && <div style={styles.error}>{error}</div>}
        <div style={styles.buttons}>
          <button type="button" style={{ ...styles.button, ...(busy ? styles.disabled : {}) }} onClick={save} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button type="button" style={styles.button} onClick={onClose} disabled={busy}>Cancel</button>
        </div>
      </div>
    </div>
  );
};

const styles = {
  wrap: { margin: '4px 0 10px 0', fontFamily: FONT },
  differs: { fontSize: '14px', color: '#333', lineHeight: 1.45, marginBottom: '6px', fontFamily: FONT },
  differsLabel: { color: '#555', fontFamily: FONT },
  value: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: FONT },
  toggle: { background: 'transparent', border: 'none', padding: 0, color: '#555', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, textAlign: 'left' },
  body: { marginTop: '8px', paddingLeft: '4px' },
  part: { marginBottom: '10px' },
  partLabel: { fontSize: '13px', color: '#777', marginBottom: '2px', fontFamily: FONT },
  edited: { fontSize: '12px', color: '#999', marginTop: '6px', fontFamily: FONT },
  editBtn: { marginTop: '8px', background: 'transparent', border: '1px solid #333', color: '#333', borderRadius: '4px', padding: '4px 12px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT },
  describeBtn: { marginTop: '2px', background: 'transparent', border: '1px solid #333', color: '#333', borderRadius: '4px', padding: '4px 12px', cursor: 'pointer', fontSize: '13px', fontFamily: FONT },
  link: { color: '#333', textDecoration: 'underline', wordBreak: 'break-word', fontFamily: FONT },
  overlay: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '16px' },
  modal: { backgroundColor: '#faf9f6', border: '1px solid #d4d0c8', borderRadius: '6px', padding: '24px', maxWidth: '520px', width: '100%', maxHeight: '86vh', overflowY: 'auto', fontFamily: FONT },
  title: { fontSize: '18px', color: '#222', marginBottom: '14px', fontFamily: FONT },
  field: { display: 'flex', flexDirection: 'column', gap: '3px', marginBottom: '14px' },
  label: { fontSize: '13px', color: '#333', fontFamily: FONT },
  hint: { fontSize: '12px', color: '#888', fontFamily: FONT },
  counter: { fontSize: '11px', color: '#999', fontFamily: FONT },
  input: { padding: '8px 10px', fontSize: '14px', fontFamily: FONT, border: '1px solid #ccc', borderRadius: '4px', outline: 'none', color: '#333', backgroundColor: 'white', boxSizing: 'border-box' },
  textarea: { padding: '8px 10px', fontSize: '14px', fontFamily: FONT, border: '1px solid #ccc', borderRadius: '4px', outline: 'none', color: '#333', backgroundColor: 'white', resize: 'vertical', boxSizing: 'border-box' },
  error: { fontSize: '13px', color: '#c33', fontFamily: FONT, marginBottom: '8px' },
  buttons: { display: 'flex', gap: '8px' },
  button: { padding: '6px 14px', backgroundColor: 'transparent', color: '#333', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, fontWeight: '500', whiteSpace: 'nowrap' },
  disabled: { opacity: 0.5, cursor: 'default' },
};

export default CommunityMethod;
