import React, { useState, useEffect, useCallback } from 'react';
import { tagsAPI } from '../services/api';

// Phase 74b: owner overlay to manage a curated community's tag groups and values.
// Create / rename / reorder / set "applies to" / single-or-multiple / show-on-cards;
// add / rename / reorder / delete values. Deletes and narrowing changes (multi
// true→false or dropping a target) run a dry run first and show how many questions
// and answers lose the tag, with an inline Confirm / Cancel. No window.confirm.
const FONT = '"EB Garamond", Georgia, serif';
const APPLIES = [
  { key: 'question', label: 'Questions' },
  { key: 'answer', label: 'Answers' },
  { key: 'both', label: 'Both' },
];

const TagSettingsOverlay = ({ communityId, onClose, onChanged }) => {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null); // inline confirm: { type, ...payload, counts }

  // Create form
  const [newName, setNewName] = useState('');
  const [newApplies, setNewApplies] = useState('both');
  const [newMulti, setNewMulti] = useState(false);
  const [newShow, setNewShow] = useState(true);
  const [newValues, setNewValues] = useState('');
  const [createError, setCreateError] = useState(null);

  const reload = useCallback(() => {
    setLoading(true);
    return tagsAPI.getCommunity(communityId)
      .then((res) => { setGroups(res.data.groups || []); setError(null); })
      .catch(() => setError('Could not load tags'))
      .finally(() => setLoading(false));
  }, [communityId]);

  useEffect(() => { reload(); }, [reload]);

  const notify = () => { if (onChanged) onChanged(); };

  const createGroup = async () => {
    const name = newName.trim();
    if (!name || busy) { if (!name) setCreateError('A name is required.'); return; }
    setBusy(true); setCreateError(null);
    try {
      const values = newValues.split('\n').map((s) => s.trim()).filter(Boolean);
      await tagsAPI.createGroup({ communityId, name, appliesTo: newApplies, multi: newMulti, showOnCards: newShow, values });
      setNewName(''); setNewValues(''); setNewApplies('both'); setNewMulti(false); setNewShow(true);
      await reload(); notify();
    } catch (e) {
      setCreateError(e?.response?.data?.error || 'Could not create tag group');
    } finally { setBusy(false); }
  };

  // Apply a scalar group edit; conflicts (multi→false / narrowing) surface an
  // inline confirm with counts, then re-send with confirm: true.
  const editGroup = async (groupId, updates, confirmed = false) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await tagsAPI.editGroup(groupId, confirmed ? { ...updates, confirm: true } : updates);
      setPending(null);
      await reload(); notify();
    } catch (e) {
      if (e?.response?.status === 409 && e.response.data?.code === 'would_conflict') {
        setPending({ type: 'editConflict', groupId, updates, counts: e.response.data });
      } else {
        setError(e?.response?.data?.error || 'Could not update tag group');
      }
    } finally { setBusy(false); }
  };

  const askDeleteGroup = async (groupId) => {
    setBusy(true);
    try {
      const res = await tagsAPI.deleteGroup(groupId, true);
      setPending({ type: 'deleteGroup', groupId, counts: res.data });
    } catch { setError('Could not preview delete'); } finally { setBusy(false); }
  };
  const askDeleteValue = async (valueId) => {
    setBusy(true);
    try {
      const res = await tagsAPI.deleteValue(valueId, true);
      setPending({ type: 'deleteValue', valueId, counts: res.data });
    } catch { setError('Could not preview delete'); } finally { setBusy(false); }
  };
  const confirmPending = async () => {
    if (!pending || busy) return;
    // editConflict delegates to editGroup (which owns the busy guard + confirm).
    if (pending.type === 'editConflict') { await editGroup(pending.groupId, pending.updates, true); return; }
    setBusy(true); setError(null);
    try {
      if (pending.type === 'deleteGroup') await tagsAPI.deleteGroup(pending.groupId, false);
      if (pending.type === 'deleteValue') await tagsAPI.deleteValue(pending.valueId, false);
      setPending(null);
      await reload(); notify();
    } catch (e) {
      setError(e?.response?.data?.error || 'Could not complete the change');
    } finally { setBusy(false); }
  };

  // Reorder groups by swapping position with the neighbour.
  const moveGroup = async (idx, dir) => {
    const j = idx + dir;
    if (j < 0 || j >= groups.length || busy) return;
    const a = groups[idx], b = groups[j];
    setBusy(true);
    try {
      await tagsAPI.editGroup(a.id, { position: b.position });
      await tagsAPI.editGroup(b.id, { position: a.position });
      await reload(); notify();
    } catch { setError('Could not reorder'); } finally { setBusy(false); }
  };

  const addValue = async (groupId, label) => {
    const l = (label || '').trim();
    if (!l || busy) return;
    setBusy(true);
    try { await tagsAPI.editGroup(groupId, { values: { addValues: [l] } }); await reload(); notify(); }
    catch (e) { setError(e?.response?.data?.error || 'Could not add value'); } finally { setBusy(false); }
  };
  const renameValue = async (groupId, id, label) => {
    const l = (label || '').trim();
    if (!l || busy) return;
    setBusy(true);
    try { await tagsAPI.editGroup(groupId, { values: { renameValues: [{ id, label: l }] } }); await reload(); notify(); }
    catch (e) { setError(e?.response?.data?.error || 'Could not rename value'); } finally { setBusy(false); }
  };
  const moveValue = async (group, idx, dir) => {
    const vals = group.values || [];
    const j = idx + dir;
    if (j < 0 || j >= vals.length || busy) return;
    const order = vals.map((v) => v.id);
    [order[idx], order[j]] = [order[j], order[idx]];
    setBusy(true);
    try { await tagsAPI.editGroup(group.id, { values: { reorderValues: order } }); await reload(); notify(); }
    catch { setError('Could not reorder values'); } finally { setBusy(false); }
  };

  return (
    <div style={styles.overlay} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.titleRow}>
          <div style={styles.title}>Tags</div>
          <button type="button" style={styles.closeBtn} onClick={onClose}>Close</button>
        </div>

        {error && <div style={styles.error}>{error}</div>}

        {pending && (
          <div style={styles.confirmBanner}>
            <span style={styles.confirmText}>
              {pending.type === 'editConflict'
                ? `This change removes the tag from ${pending.counts.questionsAffected} question${pending.counts.questionsAffected === 1 ? '' : 's'} and ${pending.counts.answersAffected} answer${pending.counts.answersAffected === 1 ? '' : 's'}.`
                : `Removes this tag from ${pending.counts.questionsAffected} question${pending.counts.questionsAffected === 1 ? '' : 's'} and ${pending.counts.answersAffected} answer${pending.counts.answersAffected === 1 ? '' : 's'}.`}
            </span>
            <button type="button" style={styles.confirmYes} onClick={confirmPending} disabled={busy}>Confirm</button>
            <button type="button" style={styles.confirmNo} onClick={() => setPending(null)} disabled={busy}>Cancel</button>
          </div>
        )}

        {loading ? (
          <div style={styles.muted}>Loading…</div>
        ) : (
          <div style={styles.groupList}>
            {groups.length === 0 && <div style={styles.muted}>No tag groups yet.</div>}
            {groups.map((g, idx) => (
              <GroupEditor
                key={g.id}
                group={g}
                idx={idx}
                count={groups.length}
                busy={busy}
                onRenameGroup={(name) => editGroup(g.id, { name })}
                onSetApplies={(appliesTo) => editGroup(g.id, { appliesTo })}
                onSetMulti={(multi) => editGroup(g.id, { multi })}
                onSetShow={(showOnCards) => editGroup(g.id, { showOnCards })}
                onMove={(dir) => moveGroup(idx, dir)}
                onDeleteGroup={() => askDeleteGroup(g.id)}
                onAddValue={(label) => addValue(g.id, label)}
                onRenameValue={(id, label) => renameValue(g.id, id, label)}
                onMoveValue={(vIdx, dir) => moveValue(g, vIdx, dir)}
                onDeleteValue={(vid) => askDeleteValue(vid)}
              />
            ))}
          </div>
        )}

        <div style={styles.createBox}>
          <div style={styles.createTitle}>New tag group</div>
          <input type="text" value={newName} onChange={(e) => { setNewName(e.target.value); setCreateError(null); }}
            placeholder="Group name (e.g. Kind)" style={styles.input} maxLength={60} />
          <div style={styles.createRow}>
            <span style={styles.fieldLabel}>Applies to</span>
            {APPLIES.map((a) => (
              <button key={a.key} type="button" style={newApplies === a.key ? styles.pillActive : styles.pill}
                onClick={() => setNewApplies(a.key)}>{a.label}</button>
            ))}
          </div>
          <div style={styles.createRow}>
            <button type="button" style={newMulti ? styles.pillActive : styles.pill} onClick={() => setNewMulti((m) => !m)}>
              {newMulti ? 'Multiple values' : 'One value'}
            </button>
            <button type="button" style={newShow ? styles.pillActive : styles.pill} onClick={() => setNewShow((s) => !s)}>
              {newShow ? 'Shown on cards' : 'Hidden from cards'}
            </button>
          </div>
          <textarea value={newValues} onChange={(e) => setNewValues(e.target.value)}
            placeholder="Values, one per line (optional)" rows={3} style={styles.textarea} />
          {createError && <div style={styles.error}>{createError}</div>}
          <button type="button" style={styles.createBtn} onClick={createGroup} disabled={busy}>Create group</button>
        </div>
      </div>
    </div>
  );
};

// One group's editor row.
const GroupEditor = ({
  group, idx, count, busy,
  onRenameGroup, onSetApplies, onSetMulti, onSetShow, onMove, onDeleteGroup,
  onAddValue, onRenameValue, onMoveValue, onDeleteValue,
}) => {
  const [name, setName] = useState(group.name);
  const [newVal, setNewVal] = useState('');
  useEffect(() => { setName(group.name); }, [group.name]);

  return (
    <div style={styles.groupCard}>
      <div style={styles.groupHeader}>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (name.trim() && name.trim() !== group.name) onRenameGroup(name.trim()); else setName(group.name); }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
          style={styles.groupNameInput}
          maxLength={60}
        />
        <div style={styles.groupHeaderBtns}>
          <button type="button" style={styles.iconBtn} disabled={busy || idx === 0} onClick={() => onMove(-1)} title="Move up">↑</button>
          <button type="button" style={styles.iconBtn} disabled={busy || idx === count - 1} onClick={() => onMove(1)} title="Move down">↓</button>
          <button type="button" style={styles.deleteTextBtn} disabled={busy} onClick={onDeleteGroup}>Delete group</button>
        </div>
      </div>
      <div style={styles.groupControls}>
        <span style={styles.fieldLabel}>Applies to</span>
        {APPLIES.map((a) => (
          <button key={a.key} type="button" style={group.appliesTo === a.key ? styles.pillActive : styles.pill}
            disabled={busy} onClick={() => { if (group.appliesTo !== a.key) onSetApplies(a.key); }}>{a.label}</button>
        ))}
        <button type="button" style={group.multi ? styles.pillActive : styles.pill} disabled={busy}
          onClick={() => onSetMulti(!group.multi)}>{group.multi ? 'Multiple values' : 'One value'}</button>
        <button type="button" style={group.showOnCards ? styles.pillActive : styles.pill} disabled={busy}
          onClick={() => onSetShow(!group.showOnCards)}>{group.showOnCards ? 'Shown on cards' : 'Hidden from cards'}</button>
      </div>
      <div style={styles.valuesList}>
        {(group.values || []).map((v, vIdx) => (
          <ValueRow key={v.id} value={v} vIdx={vIdx} count={(group.values || []).length} busy={busy}
            onRename={(label) => onRenameValue(v.id, label)}
            onMove={(dir) => onMoveValue(vIdx, dir)}
            onDelete={() => onDeleteValue(v.id)} />
        ))}
      </div>
      <div style={styles.addValueRow}>
        <input type="text" value={newVal} onChange={(e) => setNewVal(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && newVal.trim()) { onAddValue(newVal.trim()); setNewVal(''); } }}
          placeholder="Add value" style={styles.valueInput} maxLength={60} />
        <button type="button" style={styles.addValueBtn} disabled={busy || !newVal.trim()}
          onClick={() => { onAddValue(newVal.trim()); setNewVal(''); }}>Add</button>
      </div>
    </div>
  );
};

const ValueRow = ({ value, vIdx, count, busy, onRename, onMove, onDelete }) => {
  const [label, setLabel] = useState(value.label);
  useEffect(() => { setLabel(value.label); }, [value.label]);
  return (
    <div style={styles.valueRow}>
      <input type="text" value={label} onChange={(e) => setLabel(e.target.value)}
        onBlur={() => { if (label.trim() && label.trim() !== value.label) onRename(label.trim()); else setLabel(value.label); }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
        style={styles.valueRowInput} maxLength={60} />
      <span style={styles.usage}>{value.questions}q · {value.answers}a</span>
      <button type="button" style={styles.iconBtn} disabled={busy || vIdx === 0} onClick={() => onMove(-1)} title="Move up">↑</button>
      <button type="button" style={styles.iconBtn} disabled={busy || vIdx === count - 1} onClick={() => onMove(1)} title="Move down">↓</button>
      <button type="button" style={styles.valueDeleteBtn} disabled={busy} onClick={onDelete} title="Delete value">✕</button>
    </div>
  );
};

const pillBase = { padding: '3px 10px', fontSize: '12px', fontFamily: FONT, borderRadius: '4px', cursor: 'pointer', border: '1px solid #ccc' };
const styles = {
  overlay: { position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 10000, overflowY: 'auto', padding: '40px 0' },
  modal: { backgroundColor: '#faf9f6', border: '1px solid #d4d0c8', borderRadius: '6px', padding: '24px', maxWidth: '640px', width: '92%', fontFamily: FONT },
  titleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' },
  title: { fontSize: '20px', color: '#222' },
  closeBtn: { ...pillBase, backgroundColor: 'transparent', color: '#333', border: '1px solid #333' },
  muted: { fontSize: '14px', color: '#888', padding: '10px 0' },
  error: { fontSize: '13px', color: '#c33', marginBottom: '10px' },
  confirmBanner: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 12px', border: '1px solid #d4d0c8', borderRadius: '6px', backgroundColor: '#f5f0ea', marginBottom: '12px' },
  confirmText: { fontSize: '13px', color: '#333', flex: 1 },
  confirmYes: { ...pillBase, backgroundColor: '#333', color: '#faf9f6', border: '1px solid #333' },
  confirmNo: { ...pillBase, backgroundColor: 'white', color: '#555' },
  groupList: { display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '18px' },
  groupCard: { border: '1px solid #e0dcd2', borderRadius: '6px', padding: '12px', backgroundColor: '#fffdf9' },
  groupHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' },
  groupNameInput: { flex: 1, fontSize: '15px', fontFamily: FONT, color: '#333', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '5px 8px', backgroundColor: 'white', outline: 'none' },
  groupHeaderBtns: { display: 'flex', alignItems: 'center', gap: '6px' },
  groupControls: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' },
  fieldLabel: { fontSize: '12px', color: '#666' },
  pill: { ...pillBase, backgroundColor: 'white', color: '#555' },
  pillActive: { ...pillBase, backgroundColor: '#333', color: '#faf9f6', border: '1px solid #333' },
  valuesList: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '8px' },
  valueRow: { display: 'flex', alignItems: 'center', gap: '6px' },
  valueRowInput: { flex: 1, fontSize: '13px', fontFamily: FONT, color: '#333', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '4px 7px', backgroundColor: 'white', outline: 'none' },
  usage: { fontSize: '11px', color: '#999', whiteSpace: 'nowrap' },
  iconBtn: { ...pillBase, padding: '2px 8px', backgroundColor: 'white', color: '#555' },
  deleteTextBtn: { border: 'none', background: 'none', color: '#999', textDecoration: 'underline', cursor: 'pointer', fontSize: '12px', fontFamily: FONT, padding: 0 },
  valueDeleteBtn: { ...pillBase, padding: '2px 8px', backgroundColor: 'white', color: '#999' },
  addValueRow: { display: 'flex', gap: '6px' },
  valueInput: { flex: 1, fontSize: '13px', fontFamily: FONT, color: '#333', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '4px 7px', backgroundColor: '#faf9f6', outline: 'none' },
  addValueBtn: { ...pillBase, backgroundColor: 'white', color: '#555' },
  createBox: { borderTop: '1px solid #e0dcd2', paddingTop: '14px', display: 'flex', flexDirection: 'column', gap: '8px' },
  createTitle: { fontSize: '15px', color: '#333' },
  createRow: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  input: { fontSize: '14px', fontFamily: FONT, color: '#333', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '7px 9px', backgroundColor: 'white', outline: 'none', boxSizing: 'border-box' },
  textarea: { fontSize: '13px', fontFamily: FONT, color: '#333', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '7px 9px', backgroundColor: 'white', outline: 'none', resize: 'vertical', boxSizing: 'border-box' },
  createBtn: { ...pillBase, backgroundColor: '#333', color: '#faf9f6', border: '1px solid #333', alignSelf: 'flex-start', padding: '6px 14px', fontSize: '14px' },
};

export default TagSettingsOverlay;
