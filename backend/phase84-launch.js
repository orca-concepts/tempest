// Test-only launcher for Phase 84. Monkeypatches safeBrowsing.checkUrls to flag any
// URL containing "unsafe-sentinel" (no SB key exists locally, so the real check fails
// open). Controllers call safeBrowsing.checkUrls on this same cached module object.
// Started by phase84-test.js on its chosen PORT.
const sb = require('./src/utils/safeBrowsing');
sb.checkUrls = async (urls) => {
  const m = new Map();
  for (const u of urls || []) {
    if (typeof u === 'string' && u.includes('unsafe-sentinel')) m.set(u, ['MALWARE']);
  }
  return m;
};
require('./src/server');
