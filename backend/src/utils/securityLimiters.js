// Security sweep (item 10): lightweight in-memory, fixed-window rate limiters for the
// expensive or abusable endpoints the global safety net doesn't cover (it skips GET,
// and some POSTs have no dedicated limit). Keyed by client IP, except the copy
// dry-run which is keyed by user id. In-memory is intentional: these are per-process
// DoS/abuse brakes, not security-critical counters, and Cloudflare fronts production.
// Each limiter keeps its own bucket map and sweeps expired entries lazily.

function createLimiter({ windowMs, max, message, keyBy = 'ip', skip }) {
  const buckets = new Map(); // key -> { count, resetAt }
  let lastSweep = 0;

  function maybeSweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [k, v] of buckets) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }

  return function limiter(req, res, next) {
    try {
      if (skip && skip(req)) return next();
      const now = Date.now();
      maybeSweep(now);

      const key = keyBy === 'user'
        ? (req.user && req.user.userId != null ? `u:${req.user.userId}` : `ip:${req.ip}`)
        : `ip:${req.ip}`;

      let entry = buckets.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        buckets.set(key, entry);
      }
      entry.count += 1;

      const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('RateLimit-Limit', max);
      res.setHeader('RateLimit-Remaining', Math.max(0, max - entry.count));
      res.setHeader('RateLimit-Reset', resetSeconds);

      if (entry.count > max) {
        res.setHeader('Retry-After', resetSeconds);
        return res.status(429).json({ error: message });
      }
      return next();
    } catch (err) {
      // A limiter must never take the endpoint down.
      console.error('[securityLimiters] error:', err.message);
      return next();
    }
  };
}

const MIN = 60 * 1000;
const HOUR = 60 * 60 * 1000;

module.exports = {
  createLimiter,
  // Expensive, unauthenticated GETs (the global net skips GET).
  searchLimiter: createLimiter({
    windowMs: MIN, max: 120,
    message: 'You are searching too quickly. Please wait a moment and try again.',
  }),
  graphLimiter: createLimiter({
    windowMs: MIN, max: 60,
    message: 'The graph is being loaded too often from your connection. Please wait a moment and try again.',
  }),
  subtreeLimiter: createLimiter({
    windowMs: MIN, max: 60,
    message: 'This is being requested too quickly. Please wait a moment and try again.',
  }),
  // Phase 84c: the related-communities query (one query, no cache). Per IP.
  relatedLimiter: createLimiter({
    windowMs: MIN, max: 60,
    message: 'Related communities are being requested too quickly. Please wait a moment and try again.',
  }),
  // Phase 87a: the "How this graph is made" page read (a few queries, no cache). Per IP.
  choicesLimiter: createLimiter({
    windowMs: MIN, max: 60,
    message: 'This page is being requested too quickly. Please wait a moment and try again.',
  }),
  // Phase 89b: the public change download (builds a digest per week). Per IP,
  // 20 in 10 minutes.
  changesDownloadLimiter: createLimiter({
    windowMs: 10 * MIN, max: 20,
    message: 'The change download is being requested too quickly. Please wait a few minutes and try again.',
  }),
  // Public, unauthenticated POSTs.
  legalFormLimiter: createLimiter({
    windowMs: HOUR, max: 10,
    message: 'Too many submissions from your connection. Please try again later.',
  }),
  registrationLimiter: createLimiter({
    windowMs: HOUR, max: 30,
    message: 'Too many registration attempts from your connection. Please try again in an hour.',
  }),
  // Expensive community-copy dry runs — per user, only dry runs count (real copies
  // keep their own 10/day limit in the controller).
  copyDryRunLimiter: createLimiter({
    windowMs: HOUR, max: 30, keyBy: 'user',
    skip: (req) => !(req.body && req.body.dryRun === true),
    message: 'Too many copy previews. Please wait a while before trying more.',
  }),
};
