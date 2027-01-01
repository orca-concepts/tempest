import React, { useState, useRef, useImperativeHandle, forwardRef } from 'react';
import { communitiesAPI } from '../services/api';
import { longDate } from './ChoiceFeedbackPanel';

// Phase 87b: the owner's form for changing one choice, opened inside the choice on
// "How this graph is made". It changes nothing in the graph: it records a waiting
// change the extractor reads from the public page and uses from the next run on.
// The field fits the kind: a text field (words), a number, a date, a list (one entry
// per line), or a choice from options. House style: inline styles, explicit
// fontFamily, 16px in fields, no colour, no italics, no emoji, <button> controls.
const FONT = '"EB Garamond", Georgia, serif';

// The current value shown as "(now …)".
function nowLabel(change) {
  if (change.kind === 'number') return String(change.value);
  if (change.kind === 'date') return longDate(change.value);
  if (change.kind === 'pick') {
    const o = (change.options || []).find((x) => x.value === change.value);
    return o ? o.label : String(change.value);
  }
  return '';
}

// The initial field value: the waiting change if there is one, else the current value.
function initialValue(choice) {
  const { change, pending } = choice;
  if (change.kind === 'words') return (pending && pending.words) || '';
  const v = pending && pending.value != null ? pending.value : change.value;
  if (change.kind === 'list') return (Array.isArray(v) ? v : []).join('\n');
  return v == null ? '' : String(v);
}

const ChoiceChangeForm = forwardRef(({ communityId, choice, onSaved, onCancel }, ref) => {
  const { change } = choice;
  const init = initialValue(choice);
  const [val, setVal] = useState(init);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const fieldRef = useRef(null);

  const dirty = val !== init;
  useImperativeHandle(ref, () => ({
    hasTyped: () => dirty,
    focus: () => { if (fieldRef.current) fieldRef.current.focus(); },
  }), [dirty]);

  const onChange = (e) => { setVal(e.target.value); if (err) setErr(null); };

  const body = () => {
    if (change.kind === 'words') return { key: choice.key, words: val };
    if (change.kind === 'list') return { key: choice.key, value: val.split(/\r?\n/) };
    return { key: choice.key, value: val };
  };

  const send = async (payload) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      await communitiesAPI.changeChoice(communityId, payload);
      onSaved();
    } catch (e) {
      setErr((e && e.response && e.response.data && e.response.data.error) || 'That change could not be saved. Your text has been kept.');
    } finally {
      setBusy(false);
    }
  };

  // The sentence with the field in the place of {value}/{count}; for words, just the
  // field with its label above.
  const token = change.kind === 'list' ? '{count}' : '{value}';
  const [before, after] = change.kind === 'words' ? ['', ''] : String(change.text || '').split(token);

  const field = () => {
    if (change.kind === 'words') {
      return (
        <div>
          <label style={styles.label} htmlFor={`cf-${choice.key}`}>What should be done instead?</label>
          <textarea id={`cf-${choice.key}`} ref={fieldRef} value={val} onChange={onChange} rows={3} maxLength={500}
            style={styles.textarea} aria-label="What should be done instead?" autoFocus />
        </div>
      );
    }
    if (change.kind === 'number') {
      return (
        <div style={styles.sentence}>
          <span>{before}</span>
          <input ref={fieldRef} type="number" value={val} onChange={onChange} min={change.min} max={change.max}
            style={styles.numberInput} aria-label={choice.question} autoFocus />
          <span>{after}</span>
          <span style={styles.now}>(now {nowLabel(change)})</span>
        </div>
      );
    }
    if (change.kind === 'date') {
      return (
        <div style={styles.sentence}>
          <span>{before}</span>
          <input ref={fieldRef} type="date" value={val} onChange={onChange}
            style={styles.dateInput} aria-label={choice.question} autoFocus />
          <span>{after}</span>
          <span style={styles.now}>(now {nowLabel(change)})</span>
        </div>
      );
    }
    if (change.kind === 'pick') {
      return (
        <div style={styles.sentence}>
          <span>{before}</span>
          <select ref={fieldRef} value={val} onChange={onChange} style={styles.select} aria-label={choice.question} autoFocus>
            {(change.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <span>{after}</span>
          <span style={styles.now}>(now {nowLabel(change)})</span>
        </div>
      );
    }
    // list
    return (
      <div>
        <textarea id={`cf-${choice.key}`} ref={fieldRef} value={val} onChange={onChange} rows={6}
          style={styles.textarea} aria-label={choice.question} autoFocus />
        <div style={styles.now}>{(Array.isArray(change.value) ? change.value.length : 0)} now</div>
      </div>
    );
  };

  return (
    <div style={styles.wrap}>
      {field()}
      <div style={styles.note}>
        Used from the next run on.
        {change.applies ? ` ${change.applies}` : ''}
        {change.note ? ` ${change.note}` : ''}
      </div>
      {err && <div style={styles.error}>{err}</div>}
      <div style={styles.buttons}>
        <button type="button" onClick={() => send(body())} disabled={busy} style={styles.primary}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={onCancel} disabled={busy} style={styles.button}>Cancel</button>
        {change.own !== undefined && change.own !== null && (
          <button type="button" onClick={() => send({ key: choice.key, reset: true })} disabled={busy} style={styles.button}>Back to the tool’s own way</button>
        )}
      </div>
    </div>
  );
});

const styles = {
  wrap: { border: '1px solid #ddd6c8', backgroundColor: '#faf9f5', borderRadius: '6px', padding: '14px 16px', margin: '4px 0', display: 'flex', flexDirection: 'column', gap: '10px' },
  label: { display: 'block', fontSize: '15px', color: '#333', fontFamily: FONT, marginBottom: '6px' },
  textarea: { width: '100%', boxSizing: 'border-box', fontSize: '16px', fontFamily: FONT, padding: '8px 10px', border: '1px solid #ccc', borderRadius: '4px', resize: 'vertical', lineHeight: 1.4 },
  sentence: { fontSize: '16px', fontFamily: FONT, lineHeight: 1.8, color: '#333', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
  numberInput: { width: '90px', fontSize: '16px', fontFamily: FONT, padding: '5px 8px', border: '1px solid #ccc', borderRadius: '4px' },
  dateInput: { fontSize: '16px', fontFamily: FONT, padding: '5px 8px', border: '1px solid #ccc', borderRadius: '4px' },
  select: { fontSize: '16px', fontFamily: FONT, padding: '5px 8px', border: '1px solid #ccc', borderRadius: '4px' },
  now: { fontSize: '15px', color: '#888', fontFamily: FONT },
  note: { fontSize: '14px', color: '#777', fontFamily: FONT, lineHeight: 1.45 },
  error: { fontSize: '14px', color: '#333', fontFamily: FONT },
  buttons: { display: 'flex', flexWrap: 'wrap', gap: '8px' },
  primary: { padding: '6px 18px', backgroundColor: '#333', color: 'white', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
  button: { padding: '6px 16px', backgroundColor: 'white', color: '#333', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
};

export default ChoiceChangeForm;
