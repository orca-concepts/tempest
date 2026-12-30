import React, { useState } from 'react';
import { votesAPI } from '../services/api';

// Phase 83b: on a curated answer, above "Raised N open questions", a collapsed
// control "This paper answers N other questions here". Opened, it loads and lists
// the other visible questions this paper answers in the community; each opens that
// question's card in place (scrolled to its answer). Hidden when count is 0.
// onOpenQuestion(question) → { conceptId, graphPath, linkId, name, parentName,
// sameParent }. Everyone sees it; not in graph view or search.
const SamePaperExpander = ({ linkId, count = 0, onOpenQuestion }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [questions, setQuestions] = useState(null);

  if (!count || count <= 0) return null;

  const toggle = (e) => {
    e.stopPropagation();
    const next = !open;
    setOpen(next);
    if (next && questions == null && !loading) load();
  };

  const load = () => {
    setLoading(true);
    setError(false);
    votesAPI.getSamePaper(linkId)
      .then(({ data }) => { setQuestions(data.questions || []); setLoading(false); })
      .catch(() => { setError(true); setLoading(false); });
  };

  return (
    <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
      <button type="button" style={styles.toggle} onClick={toggle}>
        {open ? '▾ ' : '▸ '}
        This paper answers {count} other {count === 1 ? 'question' : 'questions'} here
      </button>
      {open && (
        <div style={styles.list}>
          {loading && <div style={styles.status}>Loading…</div>}
          {error && (
            <div style={styles.status}>
              Could not load these.{' '}
              <button type="button" style={styles.retry} onClick={(e) => { e.stopPropagation(); load(); }}>Try again</button>
            </div>
          )}
          {!loading && !error && questions && questions.map((q) => (
            <div key={q.edgeId} style={styles.item}>
              <button
                type="button"
                style={styles.itemBtn}
                onClick={(e) => { e.stopPropagation(); if (onOpenQuestion) onOpenQuestion(q); }}
              >
                {q.name}
              </button>
              <div style={styles.sub}>
                {q.sameParent ? 'on this page' : `under: ${q.parentName || 'the top level'}`}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  wrap: { marginTop: '4px', fontFamily: FONT },
  toggle: { fontSize: '12px', color: '#777', fontFamily: FONT, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', textAlign: 'left' },
  list: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px', paddingLeft: '12px' },
  status: { fontSize: '12px', color: '#999', fontFamily: FONT },
  retry: { fontSize: '12px', color: '#555', fontFamily: FONT, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' },
  item: { display: 'flex', flexDirection: 'column', gap: '1px' },
  itemBtn: { fontSize: '13px', color: '#555', fontFamily: FONT, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  sub: { fontSize: '11px', color: '#999', fontFamily: FONT },
};

export default SamePaperExpander;
