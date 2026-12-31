// Phase 86a: which words of a suggested text are new, so they can be underlined. A
// longest-common-subsequence over words; the spaces between two new words count as new
// as well, so a run of new words gets one unbroken line. Used by FeedbackChange.

const tokens = (s) => (s == null ? '' : String(s)).split(/(\s+)/).filter((t) => t.length > 0);
const isSpace = (t) => /^\s+$/.test(t);

// → [{ text, changed }] for `toText`; the parts joined give `toText` again.
export function newWords(fromText, toText) {
  const a = tokens(fromText).filter((t) => !isSpace(t));
  const all = tokens(toText);
  const b = all.filter((t) => !isSpace(t));
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const isNew = new Array(m).fill(true);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { isNew[j] = false; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  const parts = [];
  const push = (text, changed) => {
    const last = parts[parts.length - 1];
    if (last && last.changed === changed) last.text += text;
    else parts.push({ text, changed });
  };
  let j = 0;
  for (const t of all) {
    if (isSpace(t)) push(t, j > 0 && j < m && isNew[j - 1] && isNew[j]);
    else { push(t, isNew[j]); j++; }
  }
  return parts;
}

export default newWords;
