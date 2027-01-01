// Test-only launcher for Phase 90 (started by phase90-test.js on its own port). Stubs
// Safe Browsing (no key exists locally) and neutralises the per-user limiters, so that
// back-to-back writes are not refused. Routes destructure these at require time, so
// patch before require. choicesLimiter is replaced by a marker: the test can then see
// that the new address goes through it, without running into its limit.
const sb = require('./src/utils/safeBrowsing');
sb.checkUrl = async () => ({ safe: true, threats: [] });
sb.checkUrls = async () => new Map();
const pass = (req, res, next) => next();
const rl = require('./src/utils/userRateLimiter');
for (const k of ['importLimiter', 'webLinkAddLimiter', 'rootConceptCreateLimiter', 'childConceptCreateLimiter', 'tagWriteLimiter']) rl[k] = pass;
const sl = require('./src/utils/securityLimiters');
sl.choicesLimiter = (req, res, next) => { res.setHeader('X-Test-Limiter', 'choices'); next(); };
sl.copyDryRunLimiter = pass;
require('./src/server');
