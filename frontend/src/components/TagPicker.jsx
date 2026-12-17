import React, { useState } from 'react';

// Phase 74b: the Edit-mode tag picker for a question (edge) or an answer (link).
// Lists the groups that apply to this item type, with radio buttons (single-value
// groups) or checkboxes (multi), pre-checked from the item's current tag values.
// Each change calls onSetGroup(groupId, valueIds) which hits the set endpoint for
// just that group; local state updates on success. Opened as a small popover.
const FONT = '"EB Garamond", Georgia, serif';

const TagPicker = ({ groups = [], valueIds = [], onSetGroup, onClose, title = 'Tags' }) => {
  const [sel, setSel] = useState(() => new Set(valueIds));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const groupSelected = (g) => (g.values || []).filter((v) => sel.has(v.id)).map((v) => v.id);

  const applyGroup = async (g, nextIds) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSetGroup(g.id, nextIds);
      setSel((prev) => {
        const next = new Set(prev);
        for (const v of (g.values || [])) next.delete(v.id);
        for (const id of nextIds) next.add(id);
        return next;
      });
    } catch (e) {
      setError(e?.response?.data?.error || 'Could not update tags');
    } finally {
      setBusy(false);
    }
  };

  const toggleMulti = (g, vid) => {
    const cur = new Set(groupSelected(g));
    if (cur.has(vid)) cur.delete(vid); else cur.add(vid);
    applyGroup(g, [...cur]);
  };
  const pickSingle = (g, vid) => {
    const cur = groupSelected(g);
    if (vid === null) { applyGroup(g, []); return; }
    if (cur.length === 1 && cur[0] === vid) applyGroup(g, []); // click selected → clear
    else applyGroup(g, [vid]);
  };

  return (
    <div style={styles.popover} onClick={(e) => e.stopPropagation()}>
      <div style={styles.header}>
        <span style={styles.title}>{title}</span>
        <button type="button" onClick={onClose} style={styles.closeBtn} title="Close">✕</button>
      </div>
      {groups.length === 0 ? (
        <div style={styles.empty}>No tag groups apply here.</div>
      ) : (
        groups.map((g) => {
          const selectedIds = groupSelected(g);
          return (
            <div key={g.id} style={styles.group}>
              <div style={styles.groupName}>{g.name}</div>
              <div style={styles.values}>
                {!g.multi && (
                  <label style={styles.optionRow}>
                    <input
                      type="radio"
                      name={`tagpick-${g.id}`}
                      checked={selectedIds.length === 0}
                      onChange={() => pickSingle(g, null)}
                      disabled={busy}
                      style={styles.input}
                    />
                    <span style={styles.optionLabelMuted}>none</span>
                  </label>
                )}
                {(g.values || []).map((v) => (
                  <label key={v.id} style={styles.optionRow}>
                    <input
                      type={g.multi ? 'checkbox' : 'radio'}
                      name={g.multi ? undefined : `tagpick-${g.id}`}
                      checked={selectedIds.includes(v.id)}
                      onChange={() => (g.multi ? toggleMulti(g, v.id) : pickSingle(g, v.id))}
                      disabled={busy}
                      style={styles.input}
                    />
                    <span style={styles.optionLabel}>{v.label}</span>
                  </label>
                ))}
                {(g.values || []).length === 0 && <span style={styles.optionLabelMuted}>No values yet.</span>}
              </div>
            </div>
          );
        })
      )}
      {error && <div style={styles.error}>{error}</div>}
    </div>
  );
};

const styles = {
  popover: {
    position: 'absolute',
    zIndex: 10005,
    top: '100%',
    left: 0,
    marginTop: '4px',
    backgroundColor: '#faf9f6',
    border: '1px solid #d4d0c8',
    borderRadius: '6px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
    padding: '12px 14px',
    minWidth: '220px',
    maxWidth: '300px',
    maxHeight: '340px',
    overflowY: 'auto',
    fontFamily: FONT,
  },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' },
  title: { fontSize: '13px', color: '#333', fontWeight: '500' },
  closeBtn: { border: 'none', background: 'none', cursor: 'pointer', fontSize: '13px', color: '#888', fontFamily: FONT, padding: 0 },
  empty: { fontSize: '12px', color: '#888' },
  group: { marginBottom: '10px' },
  groupName: { fontSize: '12px', color: '#666', marginBottom: '3px' },
  values: { display: 'flex', flexDirection: 'column', gap: '2px' },
  optionRow: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' },
  input: { flexShrink: 0 },
  optionLabel: { fontSize: '13px', color: '#333', fontFamily: FONT },
  optionLabelMuted: { fontSize: '13px', color: '#999', fontFamily: FONT },
  error: { fontSize: '12px', color: '#c33', marginTop: '6px', fontFamily: FONT },
};

export default TagPicker;
