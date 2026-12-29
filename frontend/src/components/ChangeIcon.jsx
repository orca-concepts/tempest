import React from 'react';

// Phase 80c: the six change icons — white text on a small coloured square (plain
// characters, no image or SVG, so they show when images are blocked). Used on the
// "What changed" page's highlights, all-changes and edits rows. The update email
// (backend/src/utils/updateEmail.js) draws the same squares with table cells; keep the
// two icon tables in step. Text beside every icon always says the same thing in words,
// so the square is decoration (aria-hidden).
export const CHANGE_ICONS = {
  added:     { ch: '+',  color: '#2f6b3f' }, // new question / answer / brought back
  answered:  { ch: '✓', color: '#1f5f8b' }, // first answer
  disagrees: { ch: '≠', color: '#a34a12' }, // a new answer tagged Dispute
  angle:     { ch: '✦', color: '#6b3f7a' }, // a new angle on an existing question (Phase 82)
  grouped:   { ch: '⊞', color: '#5f594e' }, // questions grouped under a new intermediate (Phase 82)
  moved:     { ch: '→', color: '#5f594e' }, // questions under a different parent
  reworded:  { ch: 'Aa', color: '#5f594e' }, // question reworded / answer edited
  removed:   { ch: '−', color: '#5f594e' }, // questions or answers removed
};

function ChangeIcon({ kind, size = 22, style = {} }) {
  const ic = CHANGE_ICONS[kind] || CHANGE_ICONS.added;
  const fontSize = ic.ch === 'Aa' ? Math.round(size * 0.52) : Math.round(size * 0.72);
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: `${size}px`, height: `${size}px`, minWidth: `${size}px`,
        borderRadius: '4px', background: ic.color, color: '#ffffff',
        fontFamily: 'Arial, Helvetica, sans-serif', fontWeight: 'bold',
        fontSize: `${fontSize}px`, lineHeight: 1, ...style,
      }}
    >
      {ic.ch}
    </span>
  );
}

export default ChangeIcon;
