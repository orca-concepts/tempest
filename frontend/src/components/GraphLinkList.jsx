import React, { useState } from 'react';

// Phase 83b/85b: the reusable base for every "links inside the graph" control on
// answers and questions. A collapsed underline toggle that loads its list on first
// open, with loading / error / "Try again" states and an optional muted header note.
// `load` returns a Promise of the array to render; `renderItem(item, i)` renders each
// row; `keyOf(item, i)` gives a stable key. All controls are <button>s; styling is
// inline (Georgia, no colour, no emoji beyond the ▸/▾ geometric markers, no italics).
const FONT = '"EB Garamond", Georgia, serif';

export const GraphLinkList = ({ label, note, load, renderItem, keyOf }) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [items, setItems] = useState(null);

  const doLoad = () => {
    setLoading(true);
    setError(false);
    Promise.resolve(load())
      .then((arr) => { setItems(arr || []); setLoading(false); })
      .catch(() => { setError(true); setLoading(false); });
  };

  const toggle = (e) => {
    e.stopPropagation();
    const next = !open;
    setOpen(next);
    if (next && items == null && !loading) doLoad();
  };

  return (
    <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
      <button type="button" style={styles.toggle} onClick={toggle}>
        {open ? '▾ ' : '▸ '}{label}
      </button>
      {open && (
        <div style={styles.list}>
          {note && <div style={styles.note}>{note}</div>}
          {loading && <div style={styles.status}>Loading…</div>}
          {error && (
            <div style={styles.status}>
              Could not load these.{' '}
              <button type="button" style={styles.retry} onClick={(e) => { e.stopPropagation(); doLoad(); }}>Try again</button>
            </div>
          )}
          {!loading && !error && items && items.map((it, i) => (
            <React.Fragment key={keyOf ? keyOf(it, i) : i}>{renderItem(it, i)}</React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
};

// A plain question row (same-paper, named work, drawn-from): the question's name
// (opens its card in place) and a muted "on this page" / "under: <parent>" line.
export const QuestionRow = ({ q, onOpen }) => (
  <div style={styles.item}>
    <button
      type="button"
      style={styles.itemBtn}
      onClick={(e) => { e.stopPropagation(); if (onOpen) onOpen(q); }}
    >
      {q.name}
    </button>
    <div style={styles.sub}>
      {q.sameParent ? 'on this page' : `under: ${q.parentName || 'the top level'}`}
    </div>
  </div>
);

export const styles = {
  wrap: { marginTop: '4px', fontFamily: FONT },
  toggle: { fontSize: '12px', color: '#777', fontFamily: FONT, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', textAlign: 'left' },
  list: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px', paddingLeft: '12px' },
  note: { fontSize: '11px', color: '#777', fontFamily: FONT },
  status: { fontSize: '12px', color: '#999', fontFamily: FONT },
  retry: { fontSize: '12px', color: '#555', fontFamily: FONT, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' },
  item: { display: 'flex', flexDirection: 'column', gap: '1px' },
  itemBtn: { fontSize: '13px', color: '#555', fontFamily: FONT, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  sub: { fontSize: '11px', color: '#999', fontFamily: FONT },
};

export default GraphLinkList;
