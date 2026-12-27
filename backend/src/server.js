const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimitStore = require('./utils/pgRateLimitStore');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const conceptsRoutes = require('./routes/concepts');
const votesRoutes = require('./routes/votes');
const moderationRoutes = require('./routes/moderation');
const pageRoutes = require('./routes/pages');
const comboRoutes = require('./routes/combos');
const tunnelRoutes = require('./routes/tunnels');
const userRoutes = require('./routes/users');
const legalRoutes = require('./routes/legal');
const adminLegalRoutes = require('./routes/adminLegal');
const communityRoutes = require('./routes/communities');
const feedbackRoutes = require('./routes/feedback');
const tagRoutes = require('./routes/tags');
const raisedByRoutes = require('./routes/raisedBy');
const followRoutes = require('./routes/follows');
const updateSender = require('./utils/updateSender');

const pool = require('./config/database');

const app = express();
const PORT = process.env.PORT || 5000;

// Trust proxy (Phase 49a) — Cloudflare → Railway = 2 hops.
// Required so req.ip resolves to the real client IP (not the proxy),
// which makes IP-keyed rate limiters work correctly in production.
// Must be set before any rate limiter or route mounts.
app.set('trust proxy', 2);

// Security sweep (item 12): baseline security headers via helmet. Deliberately
// minimal — nosniff, no framing (X-Frame-Options: DENY + CSP frame-ancestors),
// strict-origin-when-cross-origin referrers, HSTS in production only, and no
// X-Powered-By. The CSP carries ONLY frame-ancestors/object-src/base-uri — no
// script-src/style-src yet (useDefaults:false, so there is no default-src fallback
// either); those rules need testing against the live site before being added.
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    // No default-src on purpose: a default-src would act as a fallback for script-src
    // and style-src, which we are deliberately not setting yet (they need testing on
    // the live site). Only the three directives below are emitted.
    directives: {
      'default-src': helmet.contentSecurityPolicy.dangerouslyDisableDefaultSrc,
      'frame-ancestors': ["'none'"],
      'object-src': ["'none'"],
      'base-uri': ["'self'"],
    },
  },
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  // HSTS only in production (never instruct browsers to force HTTPS on localhost).
  hsts: process.env.NODE_ENV === 'production' ? undefined : false,
}));

// CORS configuration
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (curl, server-to-server, mobile apps)
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));
// Phase 74c: the community-import route carries a whole orca-import/1 file, so it
// needs a larger body limit (15 MB) than the rest of the API. express.json sets
// req._body once it parses, so running this matching parser BEFORE the default one
// means the import path gets 15 MB and every other route keeps the default limit.
const importJsonParser = express.json({ limit: '15mb' });
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/api\/communities\/\d+\/import\/?$/.test(req.path)) {
    return importJsonParser(req, res, next);
  }
  return next();
});
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Phase 49d — Global app-wide safety-net limiter.
const GLOBAL_SAFETY_NET_WINDOW_MS = 15 * 60 * 1000;
const GLOBAL_SAFETY_NET_MAX = 2000;

async function globalSafetyNetLimiter(req, res, next) {
  if (req.method === 'GET') {
    return next();
  }
  try {
    const key = `global:ip:${req.ip}`;
    const count = await rateLimitStore.increment(key, GLOBAL_SAFETY_NET_WINDOW_MS);
    const remaining = Math.max(0, GLOBAL_SAFETY_NET_MAX - count);
    const windowStart = rateLimitStore.currentWindowStart(GLOBAL_SAFETY_NET_WINDOW_MS);
    const resetTime = new Date(windowStart.getTime() + GLOBAL_SAFETY_NET_WINDOW_MS);
    const resetSeconds = Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000));

    res.setHeader('RateLimit-Limit', GLOBAL_SAFETY_NET_MAX);
    res.setHeader('RateLimit-Remaining', remaining);
    res.setHeader('RateLimit-Reset', resetSeconds);

    if (count > GLOBAL_SAFETY_NET_MAX) {
      res.setHeader('Retry-After', resetSeconds);
      return res.status(429).json({
        error: 'Too many requests. Please slow down and try again in a few minutes.',
      });
    }
    return next();
  } catch (err) {
    console.error('[global safety net] store error:', err.message);
    return next();
  }
}

app.use('/api', globalSafetyNetLimiter);

// Request logging middleware
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
  next();
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/concepts', conceptsRoutes);
app.use('/api/votes', votesRoutes);
app.use('/api/moderation', moderationRoutes);
app.use('/api/pages', pageRoutes);
app.use('/api/combos', comboRoutes);
app.use('/api/tunnels', tunnelRoutes);
app.use('/api/users', userRoutes);
app.use('/api/legal', legalRoutes);
app.use('/api/admin', adminLegalRoutes);
app.use('/api/communities', communityRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/raised-by', raisedByRoutes);
app.use('/api/follows', followRoutes);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', message: 'Server is running' });
});

// Phase 54b: In production, serve frontend static files and SPA fallback.
// Placed AFTER all /api routes so API requests are handled first.
if (process.env.NODE_ENV === 'production') {
  const path = require('path');
  const fs = require('fs');
  const frontendDist = path.join(__dirname, '../../frontend/dist');
  app.use(express.static(frontendDist, { index: false }));

  // Phase 63a: page-specific Open Graph / Twitter Card overrides
  const OG_OVERRIDES = {
    '/': {
      title: 'Orca',
      description: 'A collaborative concept ontology platform for academic research.',
      image: 'https://orcaconcepts.org/og-orca-main.png',
      twitterCard: 'summary_large_image',
    },
    '/using-orca': {
      title: 'What is orca?',
      description: 'Map the categorical relationships between research questions.',
      image: 'https://orcaconcepts.org/og-using-orca.png',
      twitterCard: 'summary_large_image',
    },
    '/thoroughly-conscious-ignorance': {
      title: 'Thoroughly Conscious Ignorance',
      description: 'An essay on questions, the mapping of ignorance, and how orca helps the research community taxonomize the questions that drive science.',
      image: 'https://orcaconcepts.org/og-conscious-ignorance.png',
      twitterCard: 'summary_large_image',
    },
    // Future page-specific overrides go here.
  };

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');
  }

  // Cache index.html in memory at startup
  const indexHtml = fs.readFileSync(path.join(frontendDist, 'index.html'), 'utf8');

  // Phase 66: Redirect old /superconcept/:id URLs to /situation/:id
  app.get(/^\/superconcept\/(\d+)$/, (req, res) => {
    res.redirect(301, `/situation/${req.params[0]}`);
  });

  // SPA fallback — any non-/api route serves index.html so React Router works
  app.get(/^(?!\/api).*/, (req, res) => {
    const override = OG_OVERRIDES[req.path];
    if (override) {
      const title = escapeHtml(override.title);
      const description = escapeHtml(override.description);
      const image = escapeHtml(override.image);
      const twitterCard = escapeHtml(override.twitterCard);
      const url = escapeHtml(`https://orcaconcepts.org${req.path === '/' ? '/' : req.path}`);

      const html = indexHtml
        .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${title}" />`)
        .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/, `<meta property="og:description" content="${description}" />`)
        .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/, `<meta property="og:url" content="${url}" />`)
        .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/, `<meta property="og:image" content="${image}" />`)
        .replace(/<meta name="twitter:card" content="[^"]*"\s*\/?>/, `<meta name="twitter:card" content="${twitterCard}" />`)
        .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/, `<meta name="twitter:title" content="${title}" />`)
        .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/, `<meta name="twitter:description" content="${description}" />`)
        .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/, `<meta name="twitter:image" content="${image}" />`);

      res.set('Content-Type', 'text/html');
      return res.send(html);
    }
    res.set('Content-Type', 'text/html');
    res.send(indexHtml);
  });
}

// 404 handler (only catches unmatched /api routes in production; catches all in dev)
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Database health check, then start server
let server;
(async () => {
  try {
    await pool.query('SELECT 1');
    console.log('Database health check passed');
  } catch (err) {
    console.error('ERROR: Cannot connect to PostgreSQL. Is the database running?');
    console.error(err.message);
    process.exit(1);
  }

  server = app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  });

  // Phase 80b: the email-update sender. Started ONLY when explicitly enabled, so a
  // developer's or a test server never emails anyone. Errors inside it are logged and
  // never crash the server. Stopped on shutdown.
  if (process.env.UPDATE_EMAILS_ENABLED === 'true') {
    // Phase 81b: the Privacy Policy promises a postal address in every update email.
    // If sending is on but the address is unset (and we are not just writing previews),
    // do NOT start the sender — the rest of the server still starts normally.
    const postalAddress = (process.env.UPDATE_EMAILS_POSTAL_ADDRESS || '').trim();
    const previewOnly = !!(process.env.UPDATE_EMAIL_PREVIEW_DIR || '').trim();
    if (!postalAddress && !previewOnly) {
      console.error('[updateSender] NOT started: UPDATE_EMAILS_ENABLED=true but UPDATE_EMAILS_POSTAL_ADDRESS is missing (required in every email). Set it to start sending.');
    } else {
      try {
        updateSender.start();
        console.log('[updateSender] email-update sender started (UPDATE_EMAILS_ENABLED=true).');
      } catch (err) {
        console.error('[updateSender] failed to start:', err.message);
      }
    }
  }

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`Port ${PORT} in use, attempting to free it...`);
      const { exec } = require('child_process');
      exec(`netstat -ano | findstr :${PORT} | findstr LISTENING`, (e, stdout) => {
        if (e || !stdout.trim()) {
          console.error(`Could not find process on port ${PORT}. Please free it manually.`);
          process.exit(1);
        }
        const line = stdout.trim().split('\n')[0];
        const pid = line.trim().split(/\s+/).pop();
        if (!pid || pid === '0') {
          console.error('Could not determine PID. Please free the port manually.');
          process.exit(1);
        }
        console.log(`Killing PID ${pid} on port ${PORT}...`);
        exec(`taskkill /F /PID ${pid}`, (killErr) => {
          if (killErr) {
            console.error(`Failed to kill PID ${pid}:`, killErr.message);
            process.exit(1);
          }
          console.log(`Killed PID ${pid}. Retrying listen on port ${PORT}...`);
          setTimeout(() => {
            server.listen(PORT, () => {
              console.log(`Server is running on port ${PORT}`);
              console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
            });
          }, 1000);
        });
      });
    } else {
      console.error('Server error:', err);
      process.exit(1);
    }
  });
})();

// Graceful shutdown — release the port so nodemon restarts cleanly
function shutdown(signal) {
  console.log(`\n${signal} received, shutting down gracefully...`);
  try { updateSender.stop(); } catch (_) {}
  if (server) {
    server.close(() => {
      console.log('Server closed.');
      pool.end().then(() => {
        console.log('Database pool closed.');
        process.exit(0);
      });
    });
  }
  setTimeout(() => process.exit(1), 3000);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.once('message', (msg) => {
  if (msg === 'shutdown') shutdown('shutdown message');
});

module.exports = app;
