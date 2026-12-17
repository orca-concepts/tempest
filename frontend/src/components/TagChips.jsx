import React from 'react';

// Phase 74b: read-only tag chips for a question card or an answer. Resolves a
// list of tag value ids against the community's group list and renders one small
// grey-bordered chip per matched value, ordered by group position then value
// position. Plain text, no colour coding, no italics, no emoji. By default only
// groups with show_on_cards are shown.
const FONT = '"EB Garamond", Georgia, serif';

const TagChips = ({ groups = [], valueIds = [], onlyShowOnCards = true, style }) => {
  if (!groups.length || !valueIds || !valueIds.length) return null;
  const set = new Set(valueIds);
  const labels = [];
  for (const g of groups) {
    if (onlyShowOnCards && !g.showOnCards) continue;
    for (const v of (g.values || [])) {
      if (set.has(v.id)) labels.push({ id: v.id, label: v.label });
    }
  }
  if (!labels.length) return null;
  return (
    <div style={{ ...styles.wrap, ...(style || {}) }}>
      {labels.map((l) => (
        <span key={l.id} style={styles.chip}>{l.label}</span>
      ))}
    </div>
  );
};

const styles = {
  wrap: { display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' },
  chip: {
    fontSize: '11px',
    color: '#555',
    border: '1px solid #cfc9bd',
    borderRadius: '10px',
    padding: '1px 8px',
    backgroundColor: '#f5f0ea',
    fontFamily: FONT,
    whiteSpace: 'nowrap',
  },
};

export default TagChips;
