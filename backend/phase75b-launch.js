// Test-only launcher for Phase 75b. Monkeypatches safeBrowsing.checkUrls to flag
// any URL containing "unsafe-sentinel" (no SB key exists locally, so the real
// check fails open). Controllers call safeBrowsing.checkUrls on this same cached
// module object, so mutating the property here takes effect. Start on PORT 5051.
const sb = require('./src/utils/safeBrowsing');
sb.checkUrls = async (urls) => {
  const m = new Map();
  for (const u of urls || []) {
    if (typeof u === 'string' && u.includes('unsafe-sentinel')) m.set(u, ['MALWARE']);
  }
  return m;
};
require('./src/server');
