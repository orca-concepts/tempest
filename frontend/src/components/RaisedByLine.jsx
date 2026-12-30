import React from 'react';
import { useNavigate } from 'react-router-dom';

// Phase 75b: the muted "Raised by" line shown below a question's text and tag
// chips (on cards and on the question's own page), in curated communities. Each
// paper shows its title (or the URL's host when there is no title). A paper with
// a linkId opens its answer in this graph (/link/:id, highlighted); without one
// it opens the external URL in a new tab, like other external links. Everyone
// sees this line; it never appears in graph view or search.
function hostOf(url) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
}

// Phase 83: a paper with a linkId opens its answer's question CARD in place
// (same tab) via onOpenPaper(item); without onOpenPaper it falls back to the old
// /link navigation. A paper with no linkId opens its external URL in a new tab.
const RaisedByLine = ({ items = [], onOpenPaper }) => {
  const navigate = useNavigate();
  if (!items || items.length === 0) return null;

  return (
    <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
      <span style={styles.label}>Raised by </span>
      {items.map((it, i) => {
        const label = it.title || hostOf(it.url);
        return (
          <React.Fragment key={`${it.url}-${i}`}>
            {i > 0 && <span style={styles.sep}>; </span>}
            {it.linkId != null ? (
              <button
                type="button"
                style={styles.inLink}
                onClick={(e) => {
                  e.stopPropagation();
                  if (onOpenPaper) onOpenPaper(it);
                  else navigate(`/link/${it.linkId}`);
                }}
              >
                {label}
              </button>
            ) : (
              <a
                href={it.url}
                target="_blank"
                rel="noopener noreferrer"
                style={styles.extLink}
                onClick={(e) => e.stopPropagation()}
              >
                {label}
              </a>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  wrap: { fontSize: '12px', color: '#888', fontFamily: FONT, marginTop: '4px', lineHeight: 1.4, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  label: { color: '#999' },
  sep: { color: '#aaa' },
  inLink: { fontSize: '12px', color: '#555', fontFamily: FONT, textDecoration: 'underline', border: 'none', background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' },
  extLink: { fontSize: '12px', color: '#555', fontFamily: FONT, textDecoration: 'underline' },
};

export default RaisedByLine;
