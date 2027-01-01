import React from 'react';

// Phase 84b / 87a: shown on a curated community's page under the "Last updated" and
// "Copied from" lines. Since Phase 87a the method's longer parts and the tool link live
// on the "How this graph is made" page (/c/:slug/how); this component keeps ONLY the
// copy's "What is different: …" line (always visible when filled). The other stored
// parts (papers / placement / answers / checks / tool / tool_url) stay in the database
// and are read/edited on the /how page — they are not shown or edited here any more.
// Text is shown plain with its line breaks; nothing in it is linkified.

const FONT = '"EB Garamond", Georgia, serif';

const CommunityMethod = ({ communityMode, method = null }) => {
  if (communityMode !== 'curated') return null;
  const m = method || {};
  const differs = m.differs && String(m.differs).trim();
  if (!differs) return null;
  return (
    <div style={styles.wrap}>
      <div style={styles.differs}>
        <span style={styles.differsLabel}>What is different: </span>
        <span style={styles.value}>{differs}</span>
      </div>
    </div>
  );
};

const styles = {
  wrap: { margin: '4px 0 10px 0', fontFamily: FONT },
  differs: { fontSize: '14px', color: '#333', lineHeight: 1.45, marginBottom: '6px', fontFamily: FONT },
  differsLabel: { color: '#555', fontFamily: FONT },
  value: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: FONT },
};

export default CommunityMethod;
