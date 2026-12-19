import React, { useState, useRef, useCallback } from 'react';
import { raisedByAPI } from '../services/api';

// Phase 75b: owner editor for a question's raised-by papers (curated Edit mode),
// sitting beside the Tags picker on a card and on the question page. A "Raised by"
// button opens a small panel: the current list with a remove button per paper; a
// search box over the community's papers; and "Add a paper by link" (URL + optional
// title). Save replaces the whole list in one call. No window.confirm.
function hostOf(url) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
}

const RaisedByPanel = ({ edgeId, communityId, items = [], onSaved }) => {
  const [open, setOpen] = useState(false);
  // Working copy of the list ([{ url, title }]). Seeded from items when opened.
  const [list, setList] = useState([]);
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [newUrl, setNewUrl] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const debounceRef = useRef(null);

  const openPanel = (e) => {
    e.stopPropagation();
    if (open) { setOpen(false); return; }
    setList((items || []).map((it) => ({ url: it.url, title: it.title || '' })));
    setQuery(''); setSearchResults([]); setNewUrl(''); setNewTitle(''); setError(null);
    setOpen(true);
  };

  const runSearch = useCallback((q) => {
    setSearching(true);
    raisedByAPI.getPapers(communityId, q)
      .then((res) => setSearchResults(res.data.papers || []))
      .catch(() => setSearchResults([]))
      .finally(() => setSearching(false));
  }, [communityId]);

  const onQueryChange = (v) => {
    setQuery(v);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => runSearch(v.trim()), 300);
  };

  const already = (url) => list.some((it) => it.url === url);
  const addPaper = (url, title) => {
    const u = (url || '').trim();
    if (!u) return;
    if (already(u)) return;
    setList((l) => [...l, { url: u, title: (title || '').trim() }]);
  };
  const removeAt = (i) => setList((l) => l.filter((_, idx) => idx !== i));

  const addByLink = () => {
    const u = newUrl.trim();
    if (!u) { setError('A URL is required.'); return; }
    if (!/^https?:\/\/.+/i.test(u)) { setError('URL must start with http:// or https://'); return; }
    if (already(u)) { setError('That paper is already in the list.'); return; }
    addPaper(u, newTitle);
    setNewUrl(''); setNewTitle(''); setError(null);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await raisedByAPI.setEdge(edgeId, list.map((it) => ({ url: it.url, title: it.title || undefined })));
      setOpen(false);
      if (onSaved) onSaved();
    } catch (err) {
      const code = err.response?.data?.code;
      if (code === 'unsafe_url') setError('One or more links were flagged by Google Safe Browsing and cannot be added.');
      else if (code === 'raised_by_limit') setError('A question may have at most 20 raised-by papers.');
      else setError(err.response?.data?.error || 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
      <button type="button" style={styles.editBtn} title="Edit which papers raised this question" onClick={openPanel}>
        Raised by
      </button>
      {open && (
        <div style={styles.panel}>
          <div style={styles.heading}>Raised by</div>

          {list.length > 0 ? (
            <div style={styles.list}>
              {list.map((it, i) => (
                <div key={`${it.url}-${i}`} style={styles.row}>
                  <span style={styles.rowLabel}>{it.title || hostOf(it.url)}</span>
                  <button type="button" style={styles.removeBtn} title="Remove" onClick={() => removeAt(i)}>✕</button>
                </div>
              ))}
            </div>
          ) : (
            <div style={styles.empty}>No papers yet.</div>
          )}

          <div style={styles.section}>
            <input
              type="text"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search papers in this community…"
              style={styles.input}
            />
            {searching && <div style={styles.muted}>Searching…</div>}
            {searchResults.length > 0 && (
              <div style={styles.results}>
                {searchResults.map((p) => (
                  <button
                    key={p.url}
                    type="button"
                    style={{ ...styles.resultBtn, ...(already(p.url) ? styles.resultDisabled : {}) }}
                    disabled={already(p.url)}
                    onClick={() => addPaper(p.url, p.title)}
                  >
                    {p.title || hostOf(p.url)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div style={styles.section}>
            <div style={styles.muted}>Add a paper by link</div>
            <input type="text" value={newUrl} onChange={(e) => { setNewUrl(e.target.value); setError(null); }} placeholder="https://…" style={styles.input} />
            <input type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Title (optional)" style={styles.input} />
            <button type="button" style={styles.addLinkBtn} onClick={addByLink}>Add</button>
          </div>

          {error && <div style={styles.error}>{error}</div>}

          <div style={styles.buttons}>
            <button type="button" style={styles.saveBtn} disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" style={styles.cancelBtn} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  wrap: { position: 'relative', display: 'inline-block' },
  editBtn: { fontSize: '11px', color: '#777', fontFamily: FONT, border: '1px solid #cfc9bd', borderRadius: '10px', padding: '1px 8px', backgroundColor: 'white', cursor: 'pointer' },
  panel: { position: 'absolute', zIndex: 60, top: '100%', left: 0, marginTop: '4px', width: '320px', maxWidth: '86vw', backgroundColor: 'white', border: '1px solid #ddd', borderRadius: '6px', boxShadow: '0 4px 14px rgba(0,0,0,0.12)', padding: '10px 12px', fontFamily: FONT },
  heading: { fontSize: '13px', color: '#555', marginBottom: '6px', fontFamily: FONT },
  list: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '8px' },
  row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
  rowLabel: { fontSize: '13px', color: '#333', fontFamily: FONT, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  removeBtn: { fontSize: '12px', color: '#999', border: 'none', background: 'none', cursor: 'pointer', flexShrink: 0, fontFamily: FONT },
  empty: { fontSize: '12px', color: '#999', fontFamily: FONT, marginBottom: '8px' },
  section: { borderTop: '1px solid #f0f0f0', paddingTop: '8px', marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '5px' },
  muted: { fontSize: '11px', color: '#999', fontFamily: FONT },
  input: { width: '100%', fontFamily: FONT, fontSize: '13px', color: '#333', backgroundColor: '#faf9f6', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '5px 8px', outline: 'none', boxSizing: 'border-box' },
  results: { display: 'flex', flexDirection: 'column', gap: '2px', maxHeight: '160px', overflowY: 'auto' },
  resultBtn: { fontSize: '13px', color: '#333', fontFamily: FONT, textAlign: 'left', border: 'none', background: 'none', padding: '3px 4px', cursor: 'pointer', textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  resultDisabled: { color: '#bbb', cursor: 'default', textDecoration: 'none' },
  addLinkBtn: { alignSelf: 'flex-start', fontSize: '12px', color: '#333', fontFamily: FONT, border: '1px solid #e0d9cf', borderRadius: '3px', padding: '2px 10px', backgroundColor: '#faf9f6', cursor: 'pointer' },
  error: { fontSize: '12px', color: '#c44', fontFamily: FONT, marginTop: '6px' },
  buttons: { display: 'flex', gap: '10px', marginTop: '10px' },
  saveBtn: { fontSize: '12px', color: '#333', cursor: 'pointer', fontFamily: FONT, border: '1px solid #e0d9cf', padding: '2px 12px', borderRadius: '3px', backgroundColor: '#faf9f6' },
  cancelBtn: { fontSize: '12px', color: '#999', cursor: 'pointer', fontFamily: FONT, border: 'none', background: 'none', padding: 0 },
};

export default RaisedByPanel;
