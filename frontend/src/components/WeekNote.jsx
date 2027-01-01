import React, { useState, useRef, useEffect } from 'react';
import { communitiesAPI } from '../services/api';

// Phase 89a: the owner's note for one week of the "What changed" page. Shown under the
// title, above the count cards. A small grey "From the owners", then the text (line
// breaks kept, addresses as plain text). Owners get "Edit note" / "Add a note about
// this week", which opens the form in place. Saving an empty text removes the note.
//
// Mounted with key={community+week} by the page, so a form never carries over to another
// week. House style: inline styles, Georgia stack, no colored buttons, no emoji.

const FONT = '"EB Garamond", Georgia, serif';
const MAX = 1000;

function WeekNote({ communityId, week, initialNote, canEdit, onSaved }) {
  const [note, setNote] = useState(initialNote || null);          // { body } | null
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [baseline, setBaseline] = useState('');                    // text when the form opened
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const textareaRef = useRef(null);
  const triggerRef = useRef(null);

  useEffect(() => { if (editing && textareaRef.current) textareaRef.current.focus(); }, [editing]);

  const open = () => {
    const body = note ? note.body : '';
    setText(body);
    setBaseline(body);
    setError('');
    setEditing(true);
  };
  const close = () => {
    setEditing(false);
    // Focus returns to the button that opens the form.
    setTimeout(() => { if (triggerRef.current) triggerRef.current.focus(); }, 0);
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await communitiesAPI.saveWeekNote(communityId, week, text);
      const saved = res.data && res.data.note ? res.data.note : null;
      setNote(saved);
      if (onSaved) onSaved(saved);
      setEditing(false);
      setTimeout(() => { if (triggerRef.current) triggerRef.current.focus(); }, 0);
    } catch (err) {
      // An error keeps the text so the owner does not lose it.
      setError(err.response?.data?.error || 'Could not save the note. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e) => {
    // Escape closes only when nothing was changed.
    if (e.key === 'Escape' && text === baseline) { e.preventDefault(); close(); }
  };

  if (editing) {
    const len = text.length;
    return (
      <div style={styles.form}>
        <div style={styles.formTitle}>A note about this week</div>
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={4}
          style={styles.textarea}
          aria-label="A note about this week"
        />
        <div style={styles.formFoot}>
          <span style={styles.helper}>Everyone can read it, and its beginning is part of this week's update emails.</span>
          <span style={len > MAX ? styles.countOver : styles.count}>{len.toLocaleString('en-US')} of {MAX.toLocaleString('en-US')}</span>
        </div>
        {error && <div style={styles.error}>{error}</div>}
        <div style={styles.buttons}>
          <button style={styles.save} onClick={save} disabled={saving || len > MAX}>{saving ? 'Saving…' : 'Save'}</button>
          <button style={styles.cancel} onClick={close} disabled={saving}>Cancel</button>
        </div>
      </div>
    );
  }

  if (note && note.body) {
    return (
      <div style={styles.noteWrap}>
        <div style={styles.fromOwners}>From the owners</div>
        <div style={styles.noteBody}>{note.body}</div>
        {canEdit && <button ref={triggerRef} style={styles.editLink} onClick={open}>Edit note</button>}
      </div>
    );
  }

  if (canEdit) {
    return (
      <div style={styles.noteWrap}>
        <button ref={triggerRef} style={styles.addLink} onClick={open}>Add a note about this week</button>
      </div>
    );
  }
  return null;
}

const styles = {
  noteWrap: { margin: '0 0 18px', paddingLeft: '12px', borderLeft: '3px solid #d8d4cc' },
  fromOwners: { fontSize: '14px', color: '#888', marginBottom: '4px', fontFamily: FONT },
  noteBody: { fontSize: '17px', color: '#1a1a1a', whiteSpace: 'pre-wrap', fontFamily: FONT, lineHeight: 1.5 },
  editLink: { display: 'inline-block', marginTop: '6px', background: 'transparent', border: 'none', color: '#1a1a1a', textDecoration: 'underline', cursor: 'pointer', fontSize: '15px', fontFamily: FONT, padding: '4px 0' },
  addLink: { background: 'transparent', border: 'none', color: '#1a1a1a', textDecoration: 'underline', cursor: 'pointer', fontSize: '15px', fontFamily: FONT, padding: '4px 0' },
  form: { margin: '0 0 18px', padding: '14px 16px', backgroundColor: '#fff', border: '1px solid #dcd8cf', borderRadius: '6px', maxWidth: '760px' },
  formTitle: { fontSize: '18px', color: '#1a1a1a', marginBottom: '8px', fontFamily: FONT },
  textarea: { width: '100%', boxSizing: 'border-box', minHeight: '96px', padding: '10px 12px', fontSize: '16px', fontFamily: FONT, color: '#1a1a1a', border: '1px solid #cfcabf', borderRadius: '4px', resize: 'vertical', lineHeight: 1.5 },
  formFoot: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', marginTop: '6px', flexWrap: 'wrap' },
  helper: { fontSize: '14px', color: '#666', fontFamily: FONT },
  count: { fontSize: '14px', color: '#888', fontFamily: FONT, whiteSpace: 'nowrap' },
  countOver: { fontSize: '14px', color: '#1a1a1a', fontWeight: 'bold', fontFamily: FONT, whiteSpace: 'nowrap' },
  error: { fontSize: '14px', color: '#1a1a1a', marginTop: '6px', fontFamily: FONT },
  buttons: { display: 'flex', gap: '10px', marginTop: '12px' },
  save: { padding: '9px 18px', minHeight: '40px', backgroundColor: '#1a1a1a', color: '#fff', border: '1px solid #1a1a1a', borderRadius: '4px', cursor: 'pointer', fontSize: '15px', fontFamily: FONT },
  cancel: { padding: '9px 18px', minHeight: '40px', backgroundColor: 'transparent', color: '#1a1a1a', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '15px', fontFamily: FONT },
};

export default WeekNote;
