import React from 'react';
import { newWords } from '../utils/wordDiff';

// Phase 86a: what a suggestion would change, the same in the inbox and in a card's
// panel, for owners and readers. With an owner's `decision` that has changes, the left
// side is today's text ("Now"); otherwise (readers, decided items, a suggestion that
// cannot be accepted) it is the text the suggestion was written against ("Before").
// New words are underlined, never coloured. `showAnswer` names the answer, where the
// surroundings do not already do so.
const FONT = '"EB Garamond", Georgia, serif';
const FIELDS = [
  ['title', 'Title'], ['url', 'URL'], ['publisher', 'Published in'], ['publishedOn', 'Date'], ['comment', 'Comment'],
];
const norm = (v) => (v == null ? '' : String(v).trim());

const New = ({ from, to }) => (
  <>
    {newWords(from, to).map((p, i) => (p.changed ? <span key={i} style={styles.newWord}>{p.text}</span> : p.text))}
  </>
);

function changesOf(item) {
  const d = item.decision;
  if (d && d.changes && d.changes.length > 0) return { now: true, list: d.changes };
  const snap = item.snapshot || {};
  const prop = item.proposal || {};
  if (item.kind === 'edit_question') {
    return { now: false, list: norm(prop.name) !== norm(snap.questionText) ? [{ field: 'name', from: norm(snap.questionText), to: norm(prop.name) }] : [] };
  }
  const ans = snap.answer || {};
  return {
    now: false,
    list: FIELDS.map(([f]) => f).filter((f) => f in prop && norm(prop[f]) !== norm(ans[f])).map((f) => ({ field: f, from: norm(ans[f]), to: norm(prop[f]) })),
  };
}

const FeedbackChange = ({ item, showAnswer = false }) => {
  if (item.kind !== 'edit_question' && item.kind !== 'edit_answer') return null;
  const d = item.decision;
  const { now, list } = changesOf(item);
  const side = now ? 'now' : 'before';
  const ans = (item.snapshot && item.snapshot.answer) || {};
  const byField = new Map(list.map((c) => [c.field, c]));

  const notes = [];
  if (d) {
    if (d.changedSince) notes.push('Changed since this was suggested.');
    if (d.places > 1) notes.push(`This question is in ${d.places} places. ${d.places === 2 ? 'Both' : 'All'} change.`);
    if (d.alreadyThere) notes.push('This is already in the graph.');
    else if (list.length === 0 && !d.blocked) notes.push(item.kind === 'edit_question' ? 'This suggests no change to the wording.' : 'The reader changed nothing in the answer and only wrote a comment.');
    if (d.blocked) notes.push(d.blocked.message);
  }

  return (
    <div style={styles.wrap}>
      {showAnswer && item.kind === 'edit_answer' && (
        <div><div style={styles.label}>Answer</div><div style={styles.text}>{ans.title || ans.url || '(untitled)'}</div></div>
      )}
      {item.kind === 'edit_question' && list.length === 0 && (
        <div><div style={styles.label}>Question</div><div style={styles.text}>{(item.snapshot && item.snapshot.questionText) || '(unknown)'}</div></div>
      )}
      {item.kind === 'edit_question' && list.map((c) => (
        <React.Fragment key="name">
          <div><div style={styles.label}>{now ? 'Now' : 'Before'}</div><div style={styles.text}>{c.from}</div></div>
          <div><div style={styles.label}>Suggested</div><div style={styles.text}><New from={c.from} to={c.to} /></div></div>
        </React.Fragment>
      ))}
      {item.kind === 'edit_answer' && FIELDS.map(([field, label]) => {
        const c = byField.get(field);
        if (!c) return null;
        if (field === 'comment') {
          return (
            <React.Fragment key={field}>
              <div><div style={styles.label}>Comment, {side}</div><div style={styles.text}>{c.from || '(none)'}</div></div>
              <div><div style={styles.label}>Comment, suggested</div><div style={styles.text}>{c.to ? <New from={c.from} to={c.to} /> : '(removed)'}</div></div>
            </React.Fragment>
          );
        }
        return (
          <div key={field}>
            <div style={styles.label}>{label}</div>
            <div style={styles.text}>{c.from || '(none)'} {'→'} {c.to ? <span style={styles.newWord}>{c.to}</span> : '(removed)'}</div>
          </div>
        );
      })}
      {notes.map((n) => <div key={n} style={styles.note}>{n}</div>)}
    </div>
  );
};

const styles = {
  wrap: { display: 'flex', flexDirection: 'column', gap: '7px' },
  label: { fontSize: '13px', color: '#777', fontFamily: FONT },
  text: { fontSize: '15px', color: '#333', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere', whiteSpace: 'pre-line' },
  newWord: { textDecoration: 'underline', textDecorationThickness: '2px', textUnderlineOffset: '3px' },
  note: { fontSize: '14px', color: '#555', fontFamily: FONT },
};

export default FeedbackChange;
