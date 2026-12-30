import React, { useState, useEffect, useRef } from 'react';
import { communitiesAPI } from '../services/api';

// Phase 84c: "Related communities" on a curated community's page, below the method
// section. Collapsed at first; not shown when there are none. Loading it never blocks
// the rest of the page (its own effect, Stale-State Guarded). Owners can Hide a row
// (an untouched copy, say) and Show it again; the header count is only what readers see.

const FONT = '"EB Garamond", Georgia, serif';
const n = (x) => (x == null ? 0 : x).toLocaleString();

function commonSentence(papers, questions) {
  const parts = [];
  if (papers > 0) parts.push(`${n(papers)} ${papers === 1 ? 'paper' : 'papers'}`);
  if (questions > 0) parts.push(`${n(questions)} ${questions === 1 ? 'question' : 'questions'}`);
  if (parts.length === 0) return '';
  return `${parts.join(' and ')} in common.`;
}

function relationSentence(relation) {
  if (relation === 'original') return 'The original of this community.';
  if (relation === 'copy') return 'A copy of this community.';
  return '';
}

const Row = ({ item, isOwner, onHide }) => (
  <div style={styles.row}>
    <a href={`/c/${item.slug}`} style={styles.name}>{item.name}</a>
    {relationSentence(item.relation) && <div style={styles.meta}>{relationSentence(item.relation)}</div>}
    {commonSentence(item.papersInCommon, item.questionsInCommon) && (
      <div style={styles.meta}>{commonSentence(item.papersInCommon, item.questionsInCommon)}</div>
    )}
    {item.differs && (
      <div style={styles.meta}><span style={styles.diffLabel}>What is different: </span>{item.differs}</div>
    )}
    {isOwner && (
      <button type="button" style={styles.rowBtn} onClick={() => onHide(item.id, !item.hidden)}>
        {item.hidden ? 'Show again' : 'Hide'}
      </button>
    )}
  </div>
);

const RelatedCommunities = ({ communityId, communityMode, isOwner = false }) => {
  const [open, setOpen] = useState(false);
  const [related, setRelated] = useState(null); // null = not loaded yet
  const reqRef = useRef(0);

  const load = () => {
    if (!communityId || communityMode !== 'curated') { setRelated([]); return; }
    const myReq = ++reqRef.current;
    communitiesAPI.getRelated(communityId)
      .then((res) => { if (reqRef.current === myReq) setRelated(res.data.related || []); })
      .catch(() => { if (reqRef.current === myReq) setRelated([]); });
  };

  useEffect(() => {
    setRelated(null);
    setOpen(false);
    load();
    return () => { reqRef.current++; };
  }, [communityId, communityMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const hide = (hiddenCommunityId, hidden) => {
    communitiesAPI.hideRelated(communityId, hiddenCommunityId, hidden)
      .then(() => load())
      .catch(() => { /* leave the list as it is on failure */ });
  };

  if (communityMode !== 'curated' || !Array.isArray(related)) return null;

  const visible = related.filter((r) => !r.hidden);
  const hidden = related.filter((r) => r.hidden);
  // Not shown when there are none (owners still see it if they have hidden ones).
  if (visible.length === 0 && !(isOwner && hidden.length > 0)) return null;

  return (
    <div style={styles.wrap}>
      <button type="button" style={styles.toggle} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? '▾' : '▸'} Related communities ({visible.length})
      </button>
      {open && (
        <div style={styles.body}>
          {visible.map((item) => (
            <Row key={item.id} item={item} isOwner={isOwner} onHide={hide} />
          ))}
          {isOwner && hidden.length > 0 && (
            <div style={styles.hiddenSection}>
              <div style={styles.hiddenHeading}>Hidden ({hidden.length})</div>
              {hidden.map((item) => (
                <Row key={item.id} item={item} isOwner={isOwner} onHide={hide} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const styles = {
  wrap: { margin: '4px 0 12px 0', fontFamily: FONT },
  toggle: { background: 'transparent', border: 'none', padding: 0, color: '#555', cursor: 'pointer', fontSize: '14px', fontFamily: FONT, textAlign: 'left' },
  body: { marginTop: '8px', paddingLeft: '4px' },
  row: { marginBottom: '12px', fontFamily: FONT },
  name: { color: '#333', textDecoration: 'underline', fontSize: '15px', fontFamily: FONT },
  meta: { fontSize: '13px', color: '#666', marginTop: '2px', lineHeight: 1.4, fontFamily: FONT, wordBreak: 'break-word' },
  diffLabel: { color: '#555', fontFamily: FONT },
  rowBtn: { marginTop: '4px', background: 'transparent', border: '1px solid #999', color: '#555', borderRadius: '4px', padding: '2px 10px', cursor: 'pointer', fontSize: '12px', fontFamily: FONT },
  hiddenSection: { marginTop: '8px', paddingTop: '8px', borderTop: '1px solid #e5e2db' },
  hiddenHeading: { fontSize: '13px', color: '#888', marginBottom: '8px', fontFamily: FONT },
};

export default RelatedCommunities;
