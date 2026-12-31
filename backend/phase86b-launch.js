// Test-only launcher for Phase 86b. Stubs safeBrowsing (flag any URL containing
// "unsafe-sentinel") and the OG title fetch (return a canned title for a URL containing
// "needs-title", else null so the url is the fallback), and neutralises the per-user
// limiters. Patch BEFORE requiring the server, because routes/controllers destructure
// these at require time. Started by phase86b-test.js on its chosen PORT.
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
const og = require('./src/utils/ogTitleFetcher');
og.fetchOgTitle = async (url) => (typeof url === 'string' && url.includes('needs-title')) ? 'Fetched Title' : null;
const rl = require('./src/utils/userRateLimiter');
const pass = (req, res, next) => next();
for (const k of ['importLimiter', 'tagWriteLimiter', 'feedbackCreateLimiter', 'webLinkAddLimiter', 'rootConceptCreateLimiter', 'childConceptCreateLimiter', 'followWriteLimiter']) rl[k] = pass;
const slim = require('./src/utils/securityLimiters');
for (const k of ['searchLimiter', 'graphLimiter', 'subtreeLimiter', 'relatedLimiter', 'copyDryRunLimiter', 'registrationLimiter', 'legalFormLimiter']) slim[k] = pass;
require('./src/server');
