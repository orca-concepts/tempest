// Phase 80 sign-up hardening tests — the ORCID registration ticket.
// Runs against a backend on PORT 5084 and the shared dev database. Mints tickets with
// utils/registrationTicket and drives POST /auth/register-with-orcid over HTTP, then
// verifies in SQL. Cleans up. Writes test-results-section-80-signup.md.
//
// Re-run: PORT=5084 node src/server.js   then   node phase80-signup-test.js
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const ticket = require('./src/utils/registrationTicket');

const BASE = 'http://localhost:5084/api';
const pool = new Pool({ host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}
async function api(method, p, token, body) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const PASSWORD = 'correct-horse-battery-7';
const createdUsernames = [];
let ctr = 0;
const uniq = () => `${Date.now()}${ctr++}`;
function freshOrcid() {
  const g = () => String(1000 + Math.floor(Math.random() * 8999));
  return `0000-${g()}-${g()}-${g()}`;
}
const dbUser = async (username) => (await pool.query('SELECT id, orcid_id, email_verified_at FROM users WHERE username=$1', [username])).rows[0];

async function register(body) { return api('POST', '/auth/register-with-orcid', null, body); }

(async () => {
  try {
    // 1) A valid ticket creates the account with the TICKET's ORCID iD; a different
    //    orcidId (and verified-email claim) in the body is ignored; an email in the
    //    ticket's verified list marks the account verified.
    const o1 = freshOrcid();
    const u1 = 'p80su_a' + uniq();
    const e1 = `${u1}@t.local`.toLowerCase();
    createdUsernames.push(u1);
    const t1 = ticket.create({ orcidId: o1, verifiedEmails: [e1] });
    let r = await register({
      registrationTicket: t1,
      email: e1, password: PASSWORD, username: u1,
      tosAccepted: true, tosVersion: '1.0', ageVerified: true,
      // Hostile body fields that must be ignored:
      orcidId: '0000-9999-9999-9999',
      verifiedEmailsFromOrcid: ['attacker@evil.test'],
    });
    check('a valid ticket creates the account (201)', r.status === 201, `${r.status} ${JSON.stringify(r.data)}`);
    let row = await dbUser(u1);
    check('the account takes the ticket\'s ORCID iD, not the body\'s', row && row.orcid_id === o1, JSON.stringify(row));
    check('an email in the ticket\'s verified list is marked verified', row && row.email_verified_at != null, JSON.stringify(row));

    // 2) An email listed only in the body (not in the ticket) is NOT verified.
    const o2 = freshOrcid();
    const u2 = 'p80su_b' + uniq();
    const e2 = `${u2}@t.local`.toLowerCase();
    createdUsernames.push(u2);
    const t2 = ticket.create({ orcidId: o2, verifiedEmails: [] });
    r = await register({
      registrationTicket: t2,
      email: e2, password: PASSWORD, username: u2,
      tosAccepted: true, tosVersion: '1.0', ageVerified: true,
      verifiedEmailsFromOrcid: [e2], // body claims it is verified — must be ignored
    });
    check('a ticket with no verified emails still creates the account (201)', r.status === 201, `${r.status} ${JSON.stringify(r.data)}`);
    row = await dbUser(u2);
    check('an email only in the body is NOT marked verified', row && row.email_verified_at == null, JSON.stringify(row));

    // 3) Missing ticket → 400 registration_expired.
    const u3 = 'p80su_c' + uniq();
    r = await register({ email: `${u3}@t.local`, password: PASSWORD, username: u3, tosAccepted: true, tosVersion: '1.0', ageVerified: true });
    check('a missing ticket → 400 registration_expired', r.status === 400 && r.data.error === 'registration_expired', `${r.status} ${JSON.stringify(r.data)}`);

    // 4) Altered ticket → 400 registration_expired.
    const o4 = freshOrcid();
    const u4 = 'p80su_d' + uniq();
    const good = ticket.create({ orcidId: o4, verifiedEmails: [] });
    const altered = good.slice(0, -2) + (good.endsWith('aa') ? 'bb' : 'aa');
    r = await register({ registrationTicket: altered, email: `${u4}@t.local`, password: PASSWORD, username: u4, tosAccepted: true, tosVersion: '1.0', ageVerified: true });
    check('an altered ticket → 400 registration_expired', r.status === 400 && r.data.error === 'registration_expired', `${r.status} ${JSON.stringify(r.data)}`);

    // 5) Expired ticket → 400 registration_expired.
    const u5 = 'p80su_e' + uniq();
    const expired = ticket.create({ orcidId: freshOrcid(), verifiedEmails: [], ttlMs: -1000 });
    r = await register({ registrationTicket: expired, email: `${u5}@t.local`, password: PASSWORD, username: u5, tosAccepted: true, tosVersion: '1.0', ageVerified: true });
    check('an expired ticket → 400 registration_expired', r.status === 400 && r.data.error === 'registration_expired', `${r.status} ${JSON.stringify(r.data)}`);

    // 6) The ticket must never be accepted as a login token.
    let jwtAccepted = true;
    try { jwt.verify(t1, process.env.JWT_SECRET); } catch (_) { jwtAccepted = false; }
    check('the ticket does not verify under JWT_SECRET (not a login token)', jwtAccepted === false);
    r = await api('GET', '/auth/me', t1);
    check('the ticket is rejected as a bearer token on /auth/me', r.status === 401 || r.status === 403, `${r.status}`);

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    for (const un of createdUsernames) await pool.query('DELETE FROM users WHERE username=$1', [un]).catch(() => {});
    fs.writeFileSync(path.join(__dirname, 'test-results-section-80-signup.md'), `# Phase 80 sign-up test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
