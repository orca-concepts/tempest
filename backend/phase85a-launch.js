// Test-only launcher for Phase 85a. Stubs safeBrowsing.checkUrls to flag any URL
// containing "unsafe-sentinel" (no SB key exists locally, so the real check fails
// open). Started by phase85a-test.js on its chosen PORT.
const sb = require('./src/utils/safeBrowsing');
sb.checkUrls = async (urls) => {
  const m = new Map();
  for (const u of urls || []) if (typeof u === 'string' && u.includes('unsafe-sentinel')) m.set(u, ['MALWARE']);
  return m;
};
// The test fires many imports back to back; neutralise the per-user hourly limiter so
// it does not reject them (routes destructure these at require time, so patch first).
const rl = require('./src/utils/userRateLimiter');
rl.importLimiter = (req, res, next) => next();
rl.tagWriteLimiter = (req, res, next) => next();
require('./src/server');
