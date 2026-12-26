const express = require('express');
const router = express.Router();
const usersController = require('../controllers/usersController');
const authenticateToken = require('../middleware/auth');
const optionalAuth = authenticateToken.optionalAuth;
const { sendVerificationLimiter } = require('../utils/userRateLimiter');

// Search users by username or ORCID (auth required)
router.get('/search', authenticateToken, usersController.searchUsers);

// Self-service data export (Phase 52a — Colorado Privacy Act)
router.get('/me/export', authenticateToken, usersController.exportMyData);

// Export usage counter (Phase 52b)
router.get('/me/export-status', authenticateToken, usersController.getExportStatus);

// Update correctable profile fields (Phase 52b — Colorado right to correct)
router.patch('/me', authenticateToken, usersController.updateMyProfile);

// Resend the email-verification link for the current address (Phase 80 sign-up fix)
router.post('/me/send-verification', authenticateToken, sendVerificationLimiter, usersController.sendVerification);

// Public profile (guest-accessible)
router.get('/:id/profile', optionalAuth, usersController.getUserProfile);

module.exports = router;
