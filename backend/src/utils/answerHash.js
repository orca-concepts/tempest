const crypto = require('crypto');

const str = (v) => (v == null ? '' : String(v));

// The hash that decides whether an answer changed. Over the normalized stored
// fields (url, title, date, comment) — publisher is intentionally not part of it,
// matching the spec ("hash of the answer's url, title, date and comment").
// Phase 90: shared by the importer and by the reading of what people changed
// (ownerEdits.js), so that "edited" means the same in both.
function answerHash({ url, title, date, comment }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([str(url), str(title), str(date), comment == null ? '' : String(comment)]))
    .digest('hex');
}

module.exports = { answerHash };
