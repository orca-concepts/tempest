// Test-only launcher for Phase 86a. Stubs safeBrowsing to flag any URL containing
// "unsafe-sentinel" (no SB key exists locally, so the real check fails open), and
// neutralises the per-user limiters so the test's back-to-back writes are not
// rejected (routes destructure these at require time, so patch before require).
// Started by phase86a-test.js on its chosen PORT.
const sb = require('./src/utils/safeBrowsing');
sb.checkUrl = async (url) =>
  (typeof url === 'string' && url.includes('unsafe-sentinel'))
    ? { safe: false, threats: ['MALWARE'] }
    : { safe: true, threats: [] };
sb.checkUrls = async (urls) => {
  const m = new Map();
  for (const u of urls || []) if (typeof u === 'string' && u.includes('unsafe-sentinel')) m.set(u, ['MALWARE']);
  return m;
};
const rl = require('./src/utils/userRateLimiter');
rl.importLimiter = (req, res, next) => next();
rl.tagWriteLimiter = (req, res, next) => next();
rl.feedbackCreateLimiter = (req, res, next) => next();
require('./src/server');
