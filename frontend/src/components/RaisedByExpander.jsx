import React, { useState } from 'react';

// Phase 75b: shown on a curated answer when it raised one or more open questions.
// A muted "Raised N open question(s)" button (collapsed by default) that expands a
// list of those questions; clicking one opens the question at its placement
// (graphPath). Everyone sees it. onOpenQuestion(conceptId, graphPath).
const RaisedByExpander = ({ count = 0, questions = [], onOpenQuestion }) => {
  const [open, setOpen] = useState(false);
  if (!count || count <= 0) return null;

  return (
    <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        style={styles.toggle}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
      >
        {open ? '▾ ' : '▸ '}
        Raised {count} open {count === 1 ? 'question' : 'questions'}
      </button>
      {open && (
        <div style={styles.list}>
          {questions.map((q) => (
            <button
              key={q.edgeId}
              type="button"
              style={styles.item}
              onClick={(e) => { e.stopPropagation(); if (onOpenQuestion) onOpenQuestion(q.conceptId, q.graphPath || []); }}
            >
              {q.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  wrap: { marginTop: '4px', fontFamily: FONT },
  toggle: { fontSize: '12px', color: '#777', fontFamily: FONT, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' },
  list: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px', paddingLeft: '12px' },
  item: { fontSize: '13px', color: '#555', fontFamily: FONT, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-word' },
};

export default RaisedByExpander;
