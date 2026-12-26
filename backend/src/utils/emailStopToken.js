const crypto = require('crypto');

// Phase 80b: the one-click unsubscribe token carried in update emails (body link and
// the List-Unsubscribe header). It names the follow ids it can stop.
//
// Shape: `v1.<follow ids joined by "-">.<base64url HMAC>`. It is NOT a JWT: it is
// signed with a key DERIVED from JWT_SECRET via the label below (not JWT_SECRET
// itself), so a token signed with the login secret can never be accepted here and
// this token can never be accepted as a login JWT. The signature is compared in
// constant time. It does NOT expire — an old email must still be able to stop the
// emails.

const LABEL = 'orca-email-stop-v1';

function signingKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  return crypto.createHmac('sha256', secret).update(LABEL).digest();
}

function signature(body) {
  return crypto.createHmac('sha256', signingKey()).update(body).digest('base64url');
}

// create(followIds) → token string. followIds is a list of integers.
function create(followIds) {
  const ids = [...new Set((followIds || []).map((n) => parseInt(n, 10)).filter(Number.isInteger))].sort((a, b) => a - b);
  const body = ids.join('-');
  return `v1.${body}.${signature(body)}`;
}

// verify(token) → sorted int[] of follow ids when valid, else null.
function verify(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const body = parts[1];
  const given = parts[2];
  const expected = signature(body);
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (body === '') return [];
  const ids = body.split('-').map((s) => parseInt(s, 10));
  if (ids.some((n) => !Number.isInteger(n))) return null;
  return ids;
}

module.exports = { create, verify };
