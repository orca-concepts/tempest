const express = require('express');
const router = express.Router();
const usersController = require('../controllers/usersController');
const authenticateToken = require('../middleware/auth');
const optionalAuth = authenticateToken.optionalAuth;
const { sendVerificationLimiter } = require('../utils/userRateLimiter');
const pool = require('../config/database');

// Security sweep (item 17): changing the email on PATCH /me sends a verification
// message, so it must share the send-verification budget (5/hour/user) to prevent
// email-bombing. Only a REAL change counts — saving the same address (any case) does
// not. We delegate to the SAME sendVerificationLimiter instance, so the two paths
// draw on one shared per-user counter.
async function emailChangeLimiter(req, res, next) {
  try {
    const newEmail = req.body && typeof req.body.email === 'string' ? req.body.email.trim() : '';
    if (!newEmail) return next();
    const cur = (await pool.query('SELECT email FROM users WHERE id = $1', [req.user.userId])).rows[0];
    if (cur && cur.email && cur.email.toLowerCase() === newEmail.toLowerCase()) return next();
    return sendVerificationLimiter(req, res, next);
  } catch (e) {
    return next(); // a limiter must never take the endpoint down
  }
}

// Search users by username or ORCID (auth required)
router.get('/search', authenticateToken, usersController.searchUsers);

// Self-service data export (Phase 52a — Colorado Privacy Act)
router.get('/me/export', authenticateToken, usersController.exportMyData);

// Export usage counter (Phase 52b)
router.get('/me/export-status', authenticateToken, usersController.getExportStatus);

// Update correctable profile fields (Phase 52b — Colorado right to correct)
router.patch('/me', authenticateToken, emailChangeLimiter, usersController.updateMyProfile);

// Resend the email-verification link for the current address (Phase 80 sign-up fix)
router.post('/me/send-verification', authenticateToken, sendVerificationLimiter, usersController.sendVerification);

// Public profile (guest-accessible)
router.get('/:id/profile', optionalAuth, usersController.getUserProfile);

module.exports = router;
