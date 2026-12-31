import React, { useState, useEffect } from 'react';
import { communitiesAPI } from '../services/api';

// Phase 74c: import an orca-import/1 file into a curated community (owners only).
// The owner picks a .json file; it is read in the browser and a dry run runs
// automatically, showing the counts and lists. "No longer in the source" items get
// checkboxes (none ticked); Confirm runs the real import with the ticked ids. The
// overlay also shows the last import's date and counts (no usernames).
const COLLAPSE_AFTER = 20;

const COUNT_LABELS = [
  ['newQuestions', 'New sub-questions'],
  ['newAnswers', 'New answers'],
  ['renamed', 'Renamed'],
  ['moved', 'Moved'],
  ['answersChanged', 'Answers changed'],
  ['tagsChanged', 'Tags changed'],
  ['raisedByChanged', 'Raised-by changed'],
  ['conflicts', 'Conflicts (skipped)'],
  ['notInSource', 'No longer in the source'],
  ['unsafeUrls', 'Unsafe URLs (skipped)'],
];

const ListBlock = ({ title, items, renderItem }) => {
  const [showAll, setShowAll] = useState(false);
  if (!items || items.length === 0) return null;
  const shown = showAll ? items : items.slice(0, COLLAPSE_AFTER);
  return (
    <div style={styles.listBlock}>
      <div style={styles.listTitle}>{title} ({items.length})</div>
      <div style={styles.listItems}>
        {shown.map((it, i) => renderItem(it, i))}
      </div>
      {items.length > COLLAPSE_AFTER && (
        <button style={styles.linkBtn} onClick={() => setShowAll((s) => !s)}>
          {showAll ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
};

// Phase 85a: extra counts, each shown only when it is not 0.
const EXTRA_COUNT_LABELS = [
  ['versionsKept', 'Your versions kept'],
  ['drawnFrom', 'Drawn-from links'],
  ['named', 'Disputes and replications named'],
  ['bearsOn', 'Later-work links'],
  ['codeLinks', 'Code links'],
  ['sourceLocations', 'Answers that say where in the paper'],
  ['questionsWithApproaches', 'Questions with approaches'],
  ['linksLeftOut', 'Links left out'],
];

const CountsGrid = ({ counts }) => (
  <div style={styles.countsGrid}>
    {COUNT_LABELS.map(([key, label]) => (
      <div key={key} style={styles.countCell}>
        <span style={styles.countNum}>{counts[key] ?? 0}</span>
        <span style={styles.countLabel}>{label}</span>
      </div>
    ))}
  </div>
);

const ExtraCountsGrid = ({ counts }) => {
  const shown = EXTRA_COUNT_LABELS.filter(([key]) => (counts[key] ?? 0) > 0);
  if (shown.length === 0) return null;
  return (
    <div style={styles.countsGrid}>
      {shown.map(([key, label]) => (
        <div key={key} style={styles.countCell}>
          <span style={styles.countNum}>{counts[key]}</span>
          <span style={styles.countLabel}>{label}</span>
        </div>
      ))}
    </div>
  );
};

const ImportOverlay = ({ communityId, onClose, onImported }) => {
  const [fileName, setFileName] = useState('');
  const [parsedFile, setParsedFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const [invalid, setInvalid] = useState(null); // validation error list
  const [preview, setPreview] = useState(null); // dry-run result
  const [result, setResult] = useState(null); // real-run result
  const [lastImport, setLastImport] = useState(null);
  const [removeChecked, setRemoveChecked] = useState(() => new Set());
  const [running, setRunning] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [error, setError] = useState('');

  // Escape closes.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const resetForNewFile = () => {
    setInvalid(null); setPreview(null); setResult(null); setError('');
    setRemoveChecked(new Set());
  };

  const runDryRun = async (file) => {
    setRunning(true);
    resetForNewFile();
    try {
      const res = await communitiesAPI.importGraph(communityId, { file, dryRun: true, removeIds: [] });
      setPreview(res.data);
      setLastImport(res.data.lastImport || null);
    } catch (err) {
      const data = err.response?.data;
      if (data?.code === 'invalid_import') {
        setInvalid(data.invalid || []);
      } else {
        setError(data?.error || 'Could not read the import.');
      }
    } finally {
      setRunning(false);
    }
  };

  const handleFile = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    setFileName(f.name);
    setFileError('');
    setParsedFile(null);
    const reader = new FileReader();
    reader.onload = () => {
      let parsed;
      try {
        parsed = JSON.parse(String(reader.result));
      } catch {
        setFileError('That file is not valid JSON.');
        resetForNewFile();
        return;
      }
      setParsedFile(parsed);
      runDryRun(parsed);
    };
    reader.onerror = () => setFileError('Could not read that file.');
    reader.readAsText(f);
  };

  const toggleRemove = (id) => {
    setRemoveChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (!parsedFile || confirmBusy) return;
    setConfirmBusy(true);
    setError('');
    try {
      const res = await communitiesAPI.importGraph(communityId, {
        file: parsedFile,
        dryRun: false,
        removeIds: [...removeChecked],
      });
      setResult(res.data);
      setLastImport({ createdAt: res.data.createdAt, counts: res.data.counts });
      if (onImported) onImported();
    } catch (err) {
      setError(err.response?.data?.error || 'The import failed.');
    } finally {
      setConfirmBusy(false);
    }
  };

  const fmtDate = (d) => {
    if (!d) return '';
    try { return new Date(d).toLocaleString(); } catch { return String(d); }
  };

  const data = result || preview;

  return (
    <div style={styles.overlay} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.header}>
          <div style={styles.title}>Import questions</div>
          <button style={styles.closeBtn} onClick={onClose} title="Close">✕</button>
        </div>

        {lastImport && (
          <div style={styles.lastImport}>
            Last import: {fmtDate(lastImport.createdAt)}
            {lastImport.counts && (
              <span style={styles.lastCounts}>
                {' · '}{lastImport.counts.newQuestions || 0} new, {lastImport.counts.renamed || 0} renamed, {lastImport.counts.moved || 0} moved
              </span>
            )}
          </div>
        )}

        <div style={styles.fileRow}>
          <label style={styles.fileBtn}>
            Choose a .json file
            <input type="file" accept=".json,application/json" onChange={handleFile} style={{ display: 'none' }} />
          </label>
          {fileName && <span style={styles.fileName}>{fileName}</span>}
        </div>
        <div style={styles.hint}>
          An orca-import/1 file. The preview runs automatically; nothing is changed until you confirm.
        </div>

        {fileError && <div style={styles.error}>{fileError}</div>}
        {error && <div style={styles.error}>{error}</div>}
        {running && <div style={styles.muted}>Reading the import…</div>}

        {invalid && (
          <div style={styles.listBlock}>
            <div style={styles.listTitle}>This file is not valid — nothing was changed ({invalid.length})</div>
            <div style={styles.listItems}>
              {invalid.slice(0, COLLAPSE_AFTER).map((it, i) => (
                <div key={i} style={styles.item}>
                  {it.id && <span style={styles.itemId}>{it.id}</span>}
                  <span>{it.reason}</span>
                  {it.text && <span style={styles.itemText}>— {it.text}</span>}
                </div>
              ))}
            </div>
            {invalid.length > COLLAPSE_AFTER && <div style={styles.muted}>…and {invalid.length - COLLAPSE_AFTER} more</div>}
          </div>
        )}

        {data && (
          <>
            {result && <div style={styles.doneBanner}>Import complete.</div>}
            {/* Phase 85a (fix 2): a warning about an old file, above the counts. */}
            {data.lists.fileWarning && <div style={styles.fileWarning}>{data.lists.fileWarning}</div>}
            <CountsGrid counts={data.counts} />
            <ExtraCountsGrid counts={data.counts} />
            {data.counts.reasonsFilled > 0 && (
              <div style={styles.reasonsFilled}>
                Adds reasons to {data.counts.reasonsFilled} {data.counts.reasonsFilled === 1 ? 'change' : 'changes'} already recorded.
              </div>
            )}

            <ListBlock
              title="Conflicts — kept your Orca version, skipped"
              items={data.lists.conflicts}
              renderItem={(it, i) => (
                <div key={i} style={styles.item}>
                  <span style={styles.itemId}>{it.id}</span>
                  <span>{it.reason}</span>
                  {it.text && <span style={styles.itemText}>— {it.text}</span>}
                </div>
              )}
            />

            {/* Phase 85a: your versions kept (owner edits the file did not disturb). */}
            <ListBlock
              title="Your versions kept"
              items={data.lists.versionsKept}
              renderItem={(it, i) => (
                <div key={i} style={styles.item}>
                  <span style={styles.itemId}>{it.id}</span>
                  <span>{it.reason}</span>
                  {it.text && <span style={styles.itemText}>— {it.text}</span>}
                </div>
              )}
            />

            {/* Phase 85a: links left out (an end unavailable in Orca). */}
            <ListBlock
              title="Links left out"
              items={data.lists.linksLeftOut}
              renderItem={(it, i) => (
                <div key={i} style={styles.item}>
                  <span style={styles.itemId}>{it.kind}</span>
                  <span>{it.reason}</span>
                </div>
              )}
            />

            <ListBlock
              title="Unsafe URLs — skipped"
              items={data.lists.unsafeUrls}
              renderItem={(it, i) => (
                <div key={i} style={styles.item}>
                  <span style={styles.itemId}>{it.id}</span>
                  <span style={styles.itemText}>{it.url}</span>
                </div>
              )}
            />

            {/* No longer in the source — checkboxes, none ticked by default. */}
            {data.lists.notInSource && data.lists.notInSource.length > 0 && (
              <NotInSourceBlock
                items={data.lists.notInSource}
                removeChecked={removeChecked}
                toggleRemove={toggleRemove}
                locked={!!result}
              />
            )}

            <ListBlock
              title="Notes"
              items={data.lists.warnings}
              renderItem={(w, i) => (<div key={i} style={styles.item}>{w}</div>)}
            />
          </>
        )}

        <div style={styles.footer}>
          {preview && !result && (
            <button
              style={{ ...styles.primaryBtn, ...(confirmBusy ? styles.disabled : {}) }}
              onClick={handleConfirm}
              disabled={confirmBusy}
            >
              {confirmBusy ? 'Importing…' : (removeChecked.size > 0 ? `Confirm import (remove ${removeChecked.size})` : 'Confirm import')}
            </button>
          )}
          <button style={styles.button} onClick={onClose}>{result ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  );
};

const NotInSourceBlock = ({ items, removeChecked, toggleRemove, locked }) => {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? items : items.slice(0, COLLAPSE_AFTER);
  return (
    <div style={styles.listBlock}>
      <div style={styles.listTitle}>No longer in the source — kept unless you tick them ({items.length})</div>
      <div style={styles.listItems}>
        {shown.map((it, i) => (
          <label key={i} style={styles.removeRow}>
            <input
              type="checkbox"
              checked={removeChecked.has(it.id)}
              onChange={() => toggleRemove(it.id)}
              disabled={locked || it.removed}
            />
            <span style={styles.itemId}>{it.kind === 'answer' ? 'answer' : 'question'}</span>
            <span style={styles.itemText}>{it.text || it.id}</span>
            {it.removed && <span style={styles.removedTag}>removed</span>}
          </label>
        ))}
      </div>
      {items.length > COLLAPSE_AFTER && (
        <button style={styles.linkBtn} onClick={() => setShowAll((s) => !s)}>
          {showAll ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  overlay: {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.3)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 10001,
  },
  modal: {
    backgroundColor: '#faf9f6', border: '1px solid #d4d0c8', borderRadius: '6px',
    padding: '22px', maxWidth: '620px', width: '92%', maxHeight: '85vh', overflowY: 'auto',
    fontFamily: FONT,
  },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' },
  title: { fontSize: '19px', color: '#222' },
  closeBtn: {
    background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '16px',
    color: '#666', fontFamily: FONT, padding: '2px 6px',
  },
  lastImport: { fontSize: '13px', color: '#777', marginBottom: '12px', fontFamily: FONT },
  lastCounts: { color: '#999' },
  fileRow: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' },
  fileBtn: {
    padding: '6px 14px', backgroundColor: 'transparent', color: '#333', border: '1px solid #333',
    borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, fontWeight: '500',
  },
  fileName: { fontSize: '14px', color: '#555', fontFamily: FONT },
  hint: { fontSize: '12px', color: '#999', marginBottom: '12px', fontFamily: FONT },
  muted: { fontSize: '14px', color: '#888', margin: '8px 0', fontFamily: FONT },
  error: { fontSize: '13px', color: '#c33', margin: '8px 0', fontFamily: FONT },
  doneBanner: { fontSize: '15px', color: '#2a2a2a', margin: '6px 0 12px', fontFamily: FONT },
  reasonsFilled: { fontSize: '14px', color: '#444', margin: '0 0 12px', fontFamily: FONT },
  fileWarning: { fontSize: '13px', color: '#5a4a2a', backgroundColor: '#fdf6e3', border: '1px solid #e6dcc0', borderRadius: '4px', padding: '8px 12px', margin: '0 0 12px', fontFamily: FONT },
  countsGrid: {
    display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px',
    margin: '6px 0 14px',
  },
  countCell: {
    display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
    padding: '8px 10px', border: '1px solid #e0dcd2', borderRadius: '4px', backgroundColor: '#fffdf9',
  },
  countNum: { fontSize: '18px', color: '#222', fontFamily: FONT },
  countLabel: { fontSize: '12px', color: '#777', fontFamily: FONT },
  listBlock: { margin: '10px 0', border: '1px solid #e8e4da', borderRadius: '4px', padding: '10px 12px', backgroundColor: '#fffdf9' },
  listTitle: { fontSize: '14px', color: '#444', marginBottom: '6px', fontFamily: FONT },
  listItems: { display: 'flex', flexDirection: 'column', gap: '4px' },
  item: { fontSize: '13px', color: '#555', fontFamily: FONT, display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'baseline' },
  itemId: { fontSize: '12px', color: '#999', fontFamily: FONT, border: '1px solid #ddd', borderRadius: '3px', padding: '0 4px' },
  itemText: { color: '#666' },
  removeRow: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#555', fontFamily: FONT, cursor: 'pointer' },
  removedTag: { fontSize: '11px', color: '#888', border: '1px solid #ddd', borderRadius: '3px', padding: '0 4px' },
  linkBtn: {
    background: 'transparent', border: 'none', color: '#555', textDecoration: 'underline',
    cursor: 'pointer', fontSize: '13px', fontFamily: FONT, padding: '4px 0', marginTop: '4px',
  },
  footer: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '16px' },
  button: {
    padding: '6px 14px', backgroundColor: 'transparent', color: '#333', border: '1px solid #333',
    borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, fontWeight: '500',
  },
  primaryBtn: {
    padding: '6px 14px', backgroundColor: 'transparent', color: '#222', border: '2px solid #333',
    borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, fontWeight: '600',
  },
  disabled: { opacity: 0.5, cursor: 'default' },
};

export default ImportOverlay;
