const { Resend } = require('resend');
const fs = require('fs');
const path = require('path');

// ── Configuration ──────────────────────────────────────────────────────────
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM_ADDRESS = process.env.EMAIL_FROM_ADDRESS || 'noreply@orcaconcepts.org';
const EMAIL_FROM_NAME = process.env.EMAIL_FROM_NAME || 'Orca';
const FRONTEND_BASE_URL = process.env.FRONTEND_BASE_URL || 'http://localhost:5173';

if (!RESEND_API_KEY) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('RESEND_API_KEY is required in production');
  }
  console.warn('[email] RESEND_API_KEY not set — email sending will be disabled in dev');
}

const resend = RESEND_API_KEY ? new Resend(RESEND_API_KEY) : null;
const fromAddress = `${EMAIL_FROM_NAME} <${EMAIL_FROM_ADDRESS}>`;

// ── Template loading ───────────────────────────────────────────────────────
const templatesDir = path.join(__dirname, '..', 'email-templates');

function loadTemplate(filename) {
  return fs.readFileSync(path.join(templatesDir, filename), 'utf-8');
}

// Security sweep (item 9): HTML-escape every interpolated value so a value that ever
// contains markup (e.g. a community name in the planned digest emails) cannot inject
// HTML into an email body. URLs stay valid: &, " etc. become entities that the mail
// client decodes in an href, and the only special char the current templates insert
// in a URL is a token (hex) with none. A replacement function is used so a value
// containing '$' is not treated as a regex replacement pattern.
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderTemplate(template, vars) {
  let result = template;
  // Simple {{var}} replacement, HTML-escaped.
  for (const [key, value] of Object.entries(vars)) {
    const replacement = (value === undefined || value === null || value === false) ? '' : escapeHtml(value);
    result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), () => replacement);
  }
  // Simple {{#if var}}...{{/if}} blocks (static template content, not escaped)
  result = result.replace(/\{\{#if (\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (_, varName, content) => {
    return vars[varName] ? content : '';
  });
  return result;
}

// ── Email functions ────────────────────────────────────────────────────────

/**
 * Send email verification link.
 * @param {string} email - Recipient address
 * @param {string} username - User's display name
 * @param {string} token - Verification token (hex)
 * @returns {{ success: boolean, error?: any }}
 */
async function sendVerificationEmail(email, username, token) {
  const verifyUrl = `${FRONTEND_BASE_URL}/api/auth/verify-email?token=${token}`;

  if (!resend) {
    // No API key: in dev, print the link so a developer can verify by hand.
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[email] No API key — verification link for ${email}: ${verifyUrl}`);
    } else {
      console.warn('[email] Skipping verification email (no API key)');
    }
    return { success: false, error: 'RESEND_API_KEY not configured' };
  }

  try {
    const template = loadTemplate('verify-email.html');
    const html = renderTemplate(template, { username, verifyUrl });

    // resend.emails.send does not throw on failure — it returns { data, error }.
    const { data, error } = await resend.emails.send({
      from: fromAddress,
      to: email,
      subject: 'Verify your email for Orca',
      html,
    });
    if (error) {
      console.error('[email] Failed to send verification email:', error.message || error);
      return { success: false, error: error.message || String(error) };
    }
    return { success: true, id: data && data.id };
  } catch (error) {
    console.error('[email] Failed to send verification email:', error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Send welcome email after successful verification.
 * @param {string} email - Recipient address
 * @param {string} username - User's display name
 * @param {{ orcidLinked?: boolean }} options
 * @returns {{ success: boolean, error?: any }}
 */
async function sendWelcomeEmail(email, username, options = {}) {
  if (!resend) {
    console.warn('[email] Skipping welcome email (no API key)');
    return { success: false, error: 'RESEND_API_KEY not configured' };
  }

  try {
    const template = loadTemplate('welcome.html');
    const html = renderTemplate(template, {
      username,
      siteUrl: FRONTEND_BASE_URL,
      orcidLinked: options.orcidLinked || false,
    });

    const { data, error } = await resend.emails.send({
      from: fromAddress,
      to: email,
      subject: 'Welcome to Orca',
      html,
    });
    if (error) {
      console.error('[email] Failed to send welcome email:', error.message || error);
      return { success: false, error: error.message || String(error) };
    }
    return { success: true, id: data && data.id };
  } catch (error) {
    console.error('[email] Failed to send welcome email:', error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Send password reset link.
 * @param {string} email - Recipient address
 * @param {string} username - User's display name
 * @param {string} token - Reset token (hex)
 * @returns {{ success: boolean, error?: any }}
 */
async function sendPasswordResetEmail(email, username, token) {
  if (!resend) {
    console.warn('[email] Skipping password reset email (no API key)');
    return { success: false, error: 'RESEND_API_KEY not configured' };
  }

  try {
    const template = loadTemplate('reset-password.html');
    const resetUrl = `${FRONTEND_BASE_URL}/reset-password?token=${token}`;
    const html = renderTemplate(template, { username, resetUrl });

    const { data, error } = await resend.emails.send({
      from: fromAddress,
      to: email,
      subject: 'Reset your Orca password',
      html,
    });
    if (error) {
      console.error('[email] Failed to send password reset email:', error.message || error);
      return { success: false, error: error.message || String(error) };
    }
    return { success: true, id: data && data.id };
  } catch (error) {
    console.error('[email] Failed to send password reset email:', error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Phase 80b: send an already-built email (subject/html/text) via Resend, reusing the
 * shared client, from-address and the same { data, error } contract as the functions
 * above. `headers` carries List-Unsubscribe; `idempotencyKey` lets Resend drop a
 * duplicate if we crash between sending and recording (it remembers keys for 24h).
 * Never throws: returns { success, id?, error? }. With no API key it is a no-op
 * failure so a dev/test server never emails anyone.
 * @returns {{ success: boolean, id?: string, error?: string }}
 */
async function sendRawEmail({ to, subject, html, text, headers, idempotencyKey }) {
  if (!resend) {
    return { success: false, error: 'RESEND_API_KEY not configured' };
  }
  try {
    const payload = { from: fromAddress, to, subject, html };
    if (text) payload.text = text;
    if (headers) payload.headers = headers;
    const options = idempotencyKey ? { idempotencyKey } : undefined;
    const { data, error } = await resend.emails.send(payload, options);
    if (error) {
      return { success: false, error: error.message || String(error) };
    }
    return { success: true, id: data && data.id };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

module.exports = { sendVerificationEmail, sendWelcomeEmail, sendPasswordResetEmail, sendRawEmail, renderTemplate, escapeHtml };
