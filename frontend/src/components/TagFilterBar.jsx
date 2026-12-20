import React, { useState } from 'react';

// Phase 74b: client-side tag filter + sort bar for curated communities with at
// least one tag group. It is controlled by the parent (Root / Concept), which
// owns the filter/sort state per open tab and applies `applyTagFilterSort` to the
// already-loaded cards. A card's tag values = its own question tags plus the tags
// of any of its answers.
const FONT = '"EB Garamond", Georgia, serif';

// Union of a card's question tag value ids and all its answers' tag value ids.
export function cardValueIds(card) {
  const ids = new Set(card.tagValueIds || []);
  for (const a of (card.answers || [])) for (const v of (a.tagValueIds || [])) ids.add(v);
  return ids;
}

// Filter: OR within a group, AND across groups with a selection.
// Sort: by the card's lowest value position in sortGroupId (untagged last), then
// the existing (default) order. Pure; returns a new array.
export function applyTagFilterSort(cards, groups, filterState, sortGroupId) {
  const valuePos = new Map(); // valueId -> { groupId, position }
  for (const g of groups) for (const v of (g.values || [])) valuePos.set(v.id, { groupId: g.id, position: v.position });

  let out = cards;
  const activeGroups = [...(filterState ? filterState.entries() : [])].filter(([, s]) => s && s.size > 0);
  if (activeGroups.length > 0) {
    out = out.filter((card) => {
      const ids = cardValueIds(card);
      return activeGroups.every(([, selected]) => {
        for (const vid of selected) if (ids.has(vid)) return true;
        return false;
      });
    });
  }

  if (sortGroupId) {
    out = out
      .map((card, idx) => {
        const ids = cardValueIds(card);
        let best = Infinity;
        for (const vid of ids) {
          const info = valuePos.get(vid);
          if (info && info.groupId === sortGroupId && info.position < best) best = info.position;
        }
        return { card, idx, best };
      })
      .sort((a, b) => (a.best !== b.best ? a.best - b.best : a.idx - b.idx))
      .map((x) => x.card);
  }
  return out;
}

const TagFilterBar = ({
  groups = [], filterState, sortGroupId, onToggleValue, onSetSort, onClear,
  shownCount, totalCount,
}) => {
  // Phase 76: the tag-group filter rows are collapsed by default behind a "Filter
  // by tag" button; the Sort row stays visible at all times. In-memory per mounted
  // bar (no persistence).
  const [filtersOpen, setFiltersOpen] = useState(false);
  if (!groups.length) return null;
  const hasFilter = filterState && [...filterState.values()].some((s) => s && s.size > 0);
  const hasState = hasFilter || !!sortGroupId;
  const activeCount = filterState
    ? [...filterState.values()].reduce((n, s) => n + (s ? s.size : 0), 0) : 0;
  const isSel = (gid, vid) => !!(filterState && filterState.get(gid) && filterState.get(gid).has(vid));

  return (
    <div style={styles.bar}>
      <div>
        <button
          type="button"
          style={styles.filterToggle}
          onClick={() => setFiltersOpen((o) => !o)}
        >
          Filter by tag{activeCount > 0 ? ` (${activeCount} active)` : ''} {filtersOpen ? '▾' : '▸'}
        </button>
        {filtersOpen && (
          <div style={{ ...styles.filters, marginTop: '8px' }}>
            {groups.map((g) => (
              (g.values || []).length > 0 && (
                <div key={g.id} style={styles.group}>
                  <span style={styles.groupLabel}>{g.name}:</span>
                  {(g.values || []).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      style={isSel(g.id, v.id) ? styles.valueBtnActive : styles.valueBtn}
                      onClick={() => onToggleValue(g.id, v.id)}
                    >{v.label}</button>
                  ))}
                </div>
              )
            ))}
          </div>
        )}
      </div>
      <div style={styles.right}>
        <span style={styles.sortLabel}>Sort:</span>
        <button
          type="button"
          style={!sortGroupId ? styles.sortBtnActive : styles.sortBtn}
          onClick={() => onSetSort(null)}
        >Most recent paper</button>
        {groups.map((g) => (
          <button
            key={g.id}
            type="button"
            style={sortGroupId === g.id ? styles.sortBtnActive : styles.sortBtn}
            onClick={() => onSetSort(g.id)}
          >By {g.name}</button>
        ))}
        {hasState && (
          <>
            <span style={styles.count}>Showing {shownCount} of {totalCount}</span>
            <button type="button" style={styles.clearBtn} onClick={onClear}>Clear</button>
          </>
        )}
      </div>
    </div>
  );
};

const base = {
  padding: '3px 10px', fontSize: '12px', fontFamily: FONT, borderRadius: '4px',
  cursor: 'pointer', border: '1px solid #ccc',
};
const styles = {
  bar: {
    display: 'flex', flexDirection: 'column', gap: '8px',
    padding: '10px 12px', marginBottom: '16px',
    border: '1px solid #e0dcd2', borderRadius: '6px', backgroundColor: '#fffdf9',
    fontFamily: FONT,
  },
  filterToggle: { ...base, backgroundColor: '#f5f0ea', color: '#555' },
  filters: { display: 'flex', flexWrap: 'wrap', gap: '12px' },
  group: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  groupLabel: { fontSize: '12px', color: '#666' },
  valueBtn: { ...base, backgroundColor: 'white', color: '#555' },
  valueBtnActive: { ...base, backgroundColor: '#333', color: '#faf9f6', border: '1px solid #333' },
  right: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  sortLabel: { fontSize: '12px', color: '#666' },
  sortBtn: { ...base, backgroundColor: 'white', color: '#555' },
  sortBtnActive: { ...base, backgroundColor: '#333', color: '#faf9f6', border: '1px solid #333' },
  count: { fontSize: '12px', color: '#888', marginLeft: '6px' },
  clearBtn: { ...base, backgroundColor: '#f5f0ea', color: '#555' },
};

export default TagFilterBar;
