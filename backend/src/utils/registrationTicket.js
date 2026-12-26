const crypto = require('crypto');

// Phase 80 sign-up fix: a signed ticket that carries the ORCID iD and the verified
// emails that `beginOrcidRegistration` received from ORCID, so step 2 cannot claim a
// different iD or a verified email the browser was never given. The ticket is signed
// with a key DERIVED from JWT_SECRET (not JWT_SECRET itself) so it can never be
// mistaken for — or accepted as — a login JWT. It is not a JWT: its shape is
// `v1.<base64url payload>.<base64url HMAC>`.

const LABEL = 'orca-registration-v1';
const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour

function signingKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  // Derive a distinct key from the login secret via its label.
  return crypto.createHmac('sha256', secret).update(LABEL).digest();
}

function signature(bodyB64) {
  return crypto.createHmac('sha256', signingKey()).update(bodyB64).digest('base64url');
}

// create({ orcidId, verifiedEmails, ttlMs? }) → ticket string.
// ttlMs is overridable only so tests can mint an already-expired ticket.
function create({ orcidId, verifiedEmails, ttlMs = DEFAULT_TTL_MS }) {
  const payload = {
    orcidId,
    verifiedEmails: Array.isArray(verifiedEmails) ? verifiedEmails : [],
    exp: Date.now() + ttlMs,
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `v1.${bodyB64}.${signature(bodyB64)}`;
}

// verify(ticket) → { orcidId, verifiedEmails } when valid, else null.
// Rejects anything missing, malformed, altered, or expired.
function verify(ticket) {
  if (!ticket || typeof ticket !== 'string') return null;
  const parts = ticket.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const bodyB64 = parts[1];
  const given = parts[2];
  const expected = signature(bodyB64);
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;
  if (!payload.orcidId || typeof payload.orcidId !== 'string') return null;
  return {
    orcidId: payload.orcidId,
    verifiedEmails: Array.isArray(payload.verifiedEmails) ? payload.verifiedEmails : [],
  };
}

module.exports = { create, verify };
