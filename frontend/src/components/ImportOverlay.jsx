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
  ['connected', 'Added here, now known to the tool'],
  ['drawnFrom', 'Drawn-from links'],
  ['named', 'Disputes and replications named'],
  ['bearsOn', 'Later-work links'],
  ['codeLinks', 'Code links'],
  ['sourceLocations', 'Answers that say where in the paper'],
  ['questionsWithApproaches', 'Questions with approaches'],
  ['sentences', 'AI-written sentences'],
  ['linksLeftOut', 'Links left out'],
];

// Phase 87a: the choices block's preview (orca-choices/1, or an orca-import/1's
// choices_sheet). `graphOnly` true → the file changes nothing in the graph.
const ChoicesSummary = ({ counts, graphOnly }) => {
  if (counts.choices == null) return null;
  const parts = [];
  if (counts.choicesNew) parts.push(`${counts.choicesNew} new`);
  if (counts.choicesChanged) parts.push(`${counts.choicesChanged} changed`);
  if (counts.choicesGone) parts.push(`${counts.choicesGone} gone`);
  // Phase 87b: a change an owner made in Orca that this file takes up.
  if (counts.choicesTakenUp) parts.push(`${counts.choicesTakenUp} change${counts.choicesTakenUp === 1 ? '' : 's'} made in Orca taken up`);
  return (
    <div style={styles.choicesSummary}>
      <div style={styles.choicesLine}>Choices: {counts.choices}{parts.length ? ` · ${parts.join(', ')}` : ''}</div>
      {graphOnly && <div style={styles.choicesNote}>Nothing in the graph changes.</div>}
    </div>
  );
};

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
  const [toolUrl, setToolUrl] = useState(''); // Phase 87a: asked for when no link is known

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
    // Phase 87a: save the tool's link first, so that a mistake in it stops here, before
    // anything is imported.
    const ask = preview && preview.askToolLink;
    if (ask && toolUrl.trim()) {
      try {
        await communitiesAPI.setMethod(communityId, { ...(ask.method || {}), tool_url: toolUrl.trim() });
      } catch (err) {
        setError(`${err.response?.data?.error || 'The link to the tool could not be saved.'} Nothing was imported.`);
        setConfirmBusy(false);
        return;
      }
    }
    try {
      const res = await communitiesAPI.importGraph(communityId, {
        file: parsedFile,
        dryRun: false,
        removeIds: [...removeChecked],
      });
      setResult(res.data);
      if (res.data.createdAt) setLastImport({ createdAt: res.data.createdAt, counts: res.data.counts });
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
          An orca-import/1 or orca-choices/1 file. The preview runs automatically; nothing is changed until you confirm.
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
            {/* Phase 87a: a standalone orca-choices/1 file changes only the choices page. */}
            {data.format === 'orca-choices/1' ? (
              <ChoicesSummary counts={data.counts} graphOnly={true} />
            ) : (
              <>
                <CountsGrid counts={data.counts} />
                <ExtraCountsGrid counts={data.counts} />
                {/* An orca-import/1 file may carry a choices_sheet too. */}
                <ChoicesSummary counts={data.counts} graphOnly={false} />
                {data.counts.reasonsFilled > 0 && (
                  <div style={styles.reasonsFilled}>
                    Adds why it happened (a reason, or new papers or tidying) to {data.counts.reasonsFilled.toLocaleString('en-US')} {data.counts.reasonsFilled === 1 ? 'change' : 'changes'} already recorded.
                  </div>
                )}
              </>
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

        {/* Phase 87a: no link to the tool from the owner or the file: ask for one. */}
        {preview && !result && preview.askToolLink && (
          <label style={styles.toolAsk}>
            <span style={styles.toolTitle}>Extraction Tool</span>
            <span>Orca cannot verify how your file was made. A public tool lets readers see for themselves, so they are more likely to trust your graph.</span>
            <input type="text" value={toolUrl} onChange={(e) => setToolUrl(e.target.value)} maxLength={2048} placeholder="Link to the tool, for example on GitHub" style={styles.toolInput} />
            <span style={styles.toolNote}>Without a link, readers see “Extraction Tool: not given”.</span>
          </label>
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
  toolAsk: { display: 'flex', flexDirection: 'column', gap: '6px', border: '1px solid #d4d0c8', borderRadius: '5px', backgroundColor: 'white', padding: '12px 14px', margin: '12px 0', fontSize: '14px', lineHeight: 1.45, color: '#444', fontFamily: FONT },
  toolTitle: { fontSize: '15px', color: '#222', fontFamily: FONT },
  toolInput: { width: '100%', padding: '8px 10px', fontSize: '14px', fontFamily: FONT, border: '1px solid #ccc', borderRadius: '4px', outline: 'none', color: '#333', backgroundColor: 'white', boxSizing: 'border-box' },
  toolNote: { fontSize: '13px', color: '#777', fontFamily: FONT },
  choicesSummary: { margin: '10px 0', fontFamily: FONT },
  choicesLine: { fontSize: '14px', color: '#333', fontFamily: FONT },
  choicesNote: { fontSize: '13px', color: '#777', marginTop: '2px', fontFamily: FONT },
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
