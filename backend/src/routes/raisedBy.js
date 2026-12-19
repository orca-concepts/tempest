// Phase 75b: raised-by links (curated communities only). GET /papers is guest-
// readable (empty list outside curated communities); the set endpoint requires
// auth, is gated to curated owners in the controller via communityAccess, and is
// rate-limited like other owner writes.
const express = require('express');
const router = express.Router();
const raisedByController = require('../controllers/raisedByController');
const authenticateToken = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { tagWriteLimiter } = require('../utils/userRateLimiter');

// Papers in the community for the owner picker.
router.get('/papers', optionalAuth, raisedByController.getPapers);

// Replace a question's raised-by list (owners only, enforced in the controller).
router.post('/edges/:edgeId/set', authenticateToken, tagWriteLimiter, raisedByController.setEdgeRaisedBy);

module.exports = router;
