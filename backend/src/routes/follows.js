// Phase 80a: /api/follows — following curated communities and questions for email
// updates. All routes require login. Write routes are per-user rate limited.
const express = require('express');
const router = express.Router();
const followsController = require('../controllers/followsController');
const authenticateToken = require('../middleware/auth');
const { followWriteLimiter } = require('../utils/userRateLimiter');

// Phase 80b: one-click unsubscribe. NO login (mail apps and an old email must work),
// and registered before /:id/remove so "stop" is not read as an id.
router.get('/stop', followsController.stopRedirect);
router.get('/stop-info', followsController.stopInfo);
router.post('/stop', followsController.stopPost);

router.get('/', authenticateToken, followsController.getFollows);
router.get('/status', authenticateToken, followsController.getStatus);
router.post('/', authenticateToken, followWriteLimiter, followsController.saveFollow);
// /remove-all is registered before /:id/remove so "remove-all" is not read as an id.
router.post('/remove-all', authenticateToken, followWriteLimiter, followsController.removeAll);
router.post('/:id/remove', authenticateToken, followWriteLimiter, followsController.removeFollow);

module.exports = router;
