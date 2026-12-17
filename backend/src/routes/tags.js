// Phase 74b: tags in curated communities. GET is guest-readable (empty list
// outside curated communities); every write requires auth, is gated to curated
// owners in the controller via communityAccess, and is rate-limited.
const express = require('express');
const router = express.Router();
const tagsController = require('../controllers/tagsController');
const authenticateToken = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { tagWriteLimiter } = require('../utils/userRateLimiter');

// Read a community's tag groups + values (+ usage counts).
router.get('/community/:communityId', optionalAuth, tagsController.getCommunityTags);

// Group management (owners only, enforced in the controller).
router.post('/groups', authenticateToken, tagWriteLimiter, tagsController.createGroup);
router.post('/groups/:id/edit', authenticateToken, tagWriteLimiter, tagsController.editGroup);
router.post('/groups/:id/delete', authenticateToken, tagWriteLimiter, tagsController.deleteGroup);
router.post('/values/:id/delete', authenticateToken, tagWriteLimiter, tagsController.deleteValue);

// Apply tags to a question (edge) or an answer (link).
router.post('/edges/:edgeId/set', authenticateToken, tagWriteLimiter, tagsController.setEdgeTags);
router.post('/links/:linkId/set', authenticateToken, tagWriteLimiter, tagsController.setLinkTags);

module.exports = router;
