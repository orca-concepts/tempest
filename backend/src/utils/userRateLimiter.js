// Phase 49b — Per-user rate limiters for authenticated write endpoints.
const rateLimit = require('express-rate-limit');

const ONE_HOUR_MS = 60 * 60 * 1000;

function perUserHourly(max, label) {
  return rateLimit({
    windowMs: ONE_HOUR_MS,
    max,
    keyGenerator: (req) => `u:${req.user.userId}`,
    message: { error: `You are doing that too often. Please wait before trying again.${label ? ` (${label})` : ''}` },
    standardHeaders: true,
    legacyHeaders: false,
  });
}

module.exports = {
  perUserHourly,

  // Moderation — weaponizable for coordinated hiding (10 flags hides an edge)
  flagLimiter: perUserHourly(20, 'flag'),

  // Info page comments — public-facing spam target
  pageCommentLimiter: perUserHourly(10, 'page comment'),

  // Web link additions — attractive to link spammers
  webLinkAddLimiter: perUserHourly(30, 'web link add'),

  // Root concept creation — graph-level vandalism
  rootConceptCreateLimiter: perUserHourly(10, 'root concept create'),

  // Child concept creation — more generous budget (normal usage)
  childConceptCreateLimiter: perUserHourly(100, 'child concept create'),

  // Phase 72e: reader feedback — public-facing spam target (items + replies).
  feedbackCreateLimiter: perUserHourly(30, 'feedback'),

  // Phase 74b: tag writes (curated owners only). Owners apply many tags in a
  // session, so the budget is generous; it only guards against runaway loops.
  tagWriteLimiter: perUserHourly(300, 'tag'),

  // Phase 74c: community imports (curated owners only). Each call can be a large
  // file; a tight budget (dry runs plus the occasional real run) is plenty.
  importLimiter: perUserHourly(30, 'import'),

  // Phase 80a: following a community/question (toggling frequency). Clicked a few
  // times per session; a generous budget that only guards against runaway loops.
  followWriteLimiter: perUserHourly(120, 'follow'),

  // Phase 80 sign-up fix: resend the email-verification link. At most 5 an hour
  // per user, so a stuck sender cannot be used to spam an address.
  sendVerificationLimiter: perUserHourly(5, 'send verification'),
};
