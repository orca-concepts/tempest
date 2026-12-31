import React from 'react';
import { newWords } from '../utils/wordDiff';
import LinkifiedText from './LinkifiedText';

// Phase 86a/86b: what a suggestion would change or add, the same in the inbox and in a
// card's or page's panel, for owners and readers.
//  - edit_question / edit_answer (86a): "Now" vs "Suggested" (owners) or "Before" vs
//    "Suggested" (readers / decided items); new words underlined.
//  - new_answer (86b): the suggested paper — title (linked), venue · date, the comment,
//    and an "author" note.
//  - new_child (86b): the suggested questions as a tree, each with its state note
//    ("Already here", "This was removed here before…") when the owner's decision is present. One component for the
//    inbox and the page panel, so the two never drift.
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

// The suggested paper (new_answer).
const PaperView = ({ proposal }) => {
  const p = proposal || {};
  const date = p.publishedOn || null;
  const venue = p.publisher || null;
  const line = [venue, date].filter(Boolean).join(' · ');
  return (
    <div style={styles.wrap}>
      <div style={styles.label}>Paper</div>
      <div style={styles.answerTitleRow}>
        <a href={p.url} target="_blank" rel="noopener noreferrer" style={styles.answerTitle} title={p.url}>{p.title || p.url}</a>
        {line && <span style={styles.answerDate}>{line}</span>}
      </div>
      {p.comment && <LinkifiedText text={p.comment} lines={4} style={styles.answerComment} />}
      {p.isAuthor && <div style={styles.note}>Suggested by someone who says they are an author of this paper.</div>}
    </div>
  );
};

// One suggested question in a branch, with its state note (from the owner's decision).
const STATE_NOTE = {
  here: 'Already here.',
  restored: 'This was removed here before. Accepting brings it back.',
};
const SuggestedNode = ({ node, depth, states }) => {
  const state = states ? states[node.id] : null;
  return (
    <div style={{ ...styles.nodeView, marginLeft: depth > 0 ? 16 : 0 }}>
      <div style={styles.nodeName}>{node.name}</div>
      {state && STATE_NOTE[state] && (
        <div style={styles.stateNote}>
          {STATE_NOTE[state]}{state === 'here' && (node.answer || (node.children || []).length > 0) ? ' What is suggested below it is added to the one that is there.' : ''}
        </div>
      )}
      {node.answer && (
        <div style={styles.answerRow}>
          <a href={node.answer.url} target="_blank" rel="noopener noreferrer" style={styles.answerTitle} title={node.answer.url}>
            {node.answer.title || node.answer.url}
          </a>
          {[node.answer.publisher, node.answer.publishedOn].filter(Boolean).length > 0 && (
            <span style={styles.answerDate}>{[node.answer.publisher, node.answer.publishedOn].filter(Boolean).join(' · ')}</span>
          )}
        </div>
      )}
      {node.answer && node.answer.comment && <LinkifiedText text={node.answer.comment} lines={3} style={styles.answerComment} />}
      {(node.children || []).map((c) => <SuggestedNode key={c.id} node={c} depth={depth + 1} states={states} />)}
    </div>
  );
};

const FeedbackChange = ({ item, showAnswer = false }) => {
  const d = item.decision;

  if (item.kind === 'new_answer') {
    const notes = [];
    if (d) {
      if (d.alreadyThere) notes.push('This is already in the graph.');
      if (d.blocked) notes.push(d.blocked.message);
    }
    return (
      <>
        <PaperView proposal={item.proposal} />
        {notes.map((n) => <div key={n} style={styles.note}>{n}</div>)}
      </>
    );
  }

  if (item.kind === 'new_child') {
    const states = d && !d.alreadyThere ? d.states : null;
    const notes = [];
    if (d) {
      if (d.alreadyThere) notes.push('This is already in the graph.');
      if (d.blocked) notes.push(d.blocked.message);
    }
    return (
      <div style={styles.wrap}>
        {(item.nodes || []).map((n) => <SuggestedNode key={n.id} node={n} depth={0} states={states} />)}
        {notes.map((n) => <div key={n} style={styles.note}>{n}</div>)}
      </div>
    );
  }

  if (item.kind !== 'edit_question' && item.kind !== 'edit_answer') return null;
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
  stateNote: { fontSize: '13px', color: '#777', fontFamily: FONT, marginTop: '1px' },
  nodeView: { marginTop: '5px' },
  nodeName: { fontSize: '15px', color: '#333', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere' },
  answerRow: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', marginTop: '2px', marginLeft: '8px' },
  answerTitleRow: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
  answerTitle: { fontSize: '14px', fontFamily: FONT, color: '#444', textDecoration: 'underline', wordBreak: 'break-word' },
  answerDate: { fontSize: '12px', color: '#999', fontFamily: FONT, flexShrink: 0 },
  answerComment: { fontSize: '13px', fontFamily: FONT, color: '#666', lineHeight: 1.4, marginTop: '2px', marginLeft: '8px', overflowWrap: 'anywhere' },
};

export default FeedbackChange;
