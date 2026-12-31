// Phase 85b: a named work ("disputes" / "replicates") is shown on its own line
// below a curated answer's comment, so the same sentence must not appear twice. The
// extractor already ends most such comments with "Conflicts with: <text>" (a
// dispute) or "Repeats: <text>" (a replication), where <text> is the named work's
// stored text. When the comment ENDS with exactly that sentence (a trailing full
// stop optional), it is dropped from the comment AS SHOWN only — the stored comment
// is unchanged, and edit mode shows all of it. Only the END of the comment is
// compared, so the same words earlier in the comment stay. If the comment is nothing
// but that sentence, the result is empty and the caller shows only the new line.

const PREFIXES = { disputes: ['Conflicts with:', 'Disputes:'], replicates: ['Repeats:'] };

// Strip a trailing run of whitespace and full stops (so "…seeds." and "…seeds"
// compare equal). Used on both the comment end and the candidate sentence.
const stripEnd = (s) => s.replace(/[.\s]+$/, '');

// comment: the stored comment; namedWorks: [{ relation, text }] from the API.
// Returns the comment to display (may be '').
export function displayComment(comment, namedWorks) {
  let text = comment || '';
  if (!namedWorks || namedWorks.length === 0) return text;
  let changed = true;
  while (changed) {
    changed = false;
    const end = stripEnd(text);
    for (const nw of namedWorks) {
      const prefixes = PREFIXES[nw.relation] || [];
      const body = (nw.text || '').trim();
      if (!body) continue;
      for (const p of prefixes) {
        const cand = stripEnd(`${p} ${body}`);
        if (cand && end.endsWith(cand)) {
          // Cut the candidate off the end; keep the previous sentence's own full
          // stop (only trailing whitespace is removed).
          const head = end.slice(0, end.length - cand.length).replace(/\s+$/, '');
          text = head;
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  return text;
}

export default displayComment;
