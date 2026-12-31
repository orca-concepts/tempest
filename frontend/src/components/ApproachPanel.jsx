import React, { useState } from 'react';
import useIsPhone from '../utils/useIsPhone';
import { approachColor } from '../utils/approachColors';

// Phase 85d: the approaches panel above the tag filter on a question's list of
// sub-questions (curated communities). Reading only — nothing here can be edited.
// The server returns at most one set per page, with two or more approaches still
// having a question here; the parent (Concept) owns the filter + grouping state and
// hides the panel when there is no set.
const FONT = '"EB Garamond", Georgia, serif';

function statsLine(it) {
  const q = `${it.edgeIds.length} ${it.edgeIds.length === 1 ? 'question' : 'questions'}`;
  if (!it.papers) return `${q} · no papers yet`;
  const p = `${it.papers} ${it.papers === 1 ? 'paper' : 'papers'}`;
  return it.newest ? `${q} · ${p} · newest ${it.newest}` : `${q} · ${p}`;
}

const ApproachPanel = ({
  approaches,
  activeIds,
  onToggle,
  grouped,
  onToggleGrouped,
  shownCount,
  totalCount,
  untiedHidden,
  onShowAll,
}) => {
  const isPhone = useIsPhone();
  // On a phone the descriptions hide behind one button.
  const [showDesc, setShowDesc] = useState(false);
  if (!approaches || !approaches.items || approaches.items.length < 2) return null;
  const isPositions = approaches.kind === 'positions';
  const heading = isPositions ? 'Positions' : 'Approaches';
  const groupLabel = isPositions ? 'Group by position' : 'Group by approach';
  const descVisible = !isPhone || showDesc;
  const hasFilter = activeIds && activeIds.size > 0;

  return (
    <div style={styles.panel}>
      <div style={styles.topRow}>
        <div style={styles.headingWrap}>
          <span style={styles.heading}>{heading}</span>
          <span style={styles.aiNote}>AI-written</span>
        </div>
        <div style={styles.topButtons}>
          {isPhone && (
            <button
              type="button"
              style={styles.plainBtn}
              onClick={() => setShowDesc((s) => !s)}
            >{showDesc ? 'Hide descriptions' : 'Show descriptions'}</button>
          )}
          <button
            type="button"
            style={grouped ? styles.groupBtnActive : styles.groupBtn}
            aria-pressed={grouped}
            onClick={onToggleGrouped}
          >{groupLabel}</button>
        </div>
      </div>
      {approaches.choice && <div style={styles.choice}>{approaches.choice}</div>}
      <div style={{ ...styles.rows, gridTemplateColumns: isPhone ? '1fr' : '1fr 1fr' }}>
        {approaches.items.map((it) => {
          const on = !!(activeIds && activeIds.has(it.id));
          return (
            <button
              key={it.id}
              type="button"
              aria-pressed={on}
              style={on ? styles.rowActive : styles.row}
              onClick={() => onToggle(it.id)}
            >
              <div style={styles.rowHead}>
                <span aria-hidden="true" style={{ ...styles.dot, backgroundColor: approachColor(it.color) }} />
                <span style={styles.rowName}>{it.name}</span>
              </div>
              {descVisible && it.description && <div style={styles.rowDesc}>{it.description}</div>}
              <div style={styles.rowStats}>{statsLine(it)}</div>
            </button>
          );
        })}
      </div>
      {hasFilter && (
        <div style={styles.filterLine}>
          <span>
            Showing {shownCount} of {totalCount} questions.
            {untiedHidden > 0 && ` ${untiedHidden} that ${untiedHidden === 1 ? 'is' : 'are'} not tied to one approach ${untiedHidden === 1 ? 'is' : 'are'} hidden.`}
          </span>
          <button type="button" style={styles.plainBtn} onClick={onShowAll}>Show all</button>
        </div>
      )}
    </div>
  );
};

const btn = {
  padding: '3px 10px', fontSize: '12px', fontFamily: FONT, borderRadius: '4px',
  cursor: 'pointer', border: '1px solid #ccc',
};
const styles = {
  panel: {
    padding: '12px 14px', marginBottom: '16px',
    border: '1px solid #e0dcd2', borderRadius: '6px', backgroundColor: '#fffdf9',
    fontFamily: FONT,
  },
  topRow: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' },
  headingWrap: { display: 'flex', alignItems: 'baseline', gap: '8px' },
  heading: { fontSize: '18px', color: '#333' },
  aiNote: { fontSize: '13px', color: '#777' },
  topButtons: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  groupBtn: { ...btn, backgroundColor: 'white', color: '#555' },
  groupBtnActive: { ...btn, backgroundColor: '#333', color: '#faf9f6', border: '1px solid #333' },
  plainBtn: { ...btn, backgroundColor: '#f5f0ea', color: '#555' },
  choice: { fontSize: '14px', color: '#555', marginTop: '6px' },
  rows: { display: 'grid', gap: '8px', marginTop: '10px' },
  row: {
    display: 'block', textAlign: 'left', width: '100%',
    padding: '8px 10px', borderRadius: '6px',
    border: '1px solid #e6e1d6', backgroundColor: 'white', cursor: 'pointer',
    fontFamily: FONT,
  },
  rowActive: {
    display: 'block', textAlign: 'left', width: '100%',
    padding: '8px 10px', borderRadius: '6px',
    border: '1px solid #333', backgroundColor: '#f3efe7', cursor: 'pointer',
    fontFamily: FONT,
  },
  rowHead: { display: 'flex', alignItems: 'baseline', gap: '8px' },
  dot: { width: '11px', height: '11px', borderRadius: '50%', flexShrink: 0, display: 'inline-block' },
  rowName: { fontSize: '15px', color: '#333' },
  rowDesc: { fontSize: '13px', color: '#666', marginTop: '3px' },
  rowStats: { fontSize: '13px', color: '#777', marginTop: '3px' },
  filterLine: {
    display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
    marginTop: '10px', fontSize: '13px', color: '#777',
  },
};

export default ApproachPanel;
