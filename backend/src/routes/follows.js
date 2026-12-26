// Phase 80a: /api/follows — following curated communities and questions for email
// updates. All routes require login. Write routes are per-user rate limited.
const express = require('express');
const router = express.Router();
const followsController = require('../controllers/followsController');
const authenticateToken = require('../middleware/auth');
const { followWriteLimiter } = require('../utils/userRateLimiter');

router.get('/', authenticateToken, followsController.getFollows);
router.get('/status', authenticateToken, followsController.getStatus);
router.post('/', authenticateToken, followWriteLimiter, followsController.saveFollow);
// /remove-all is registered before /:id/remove so "remove-all" is not read as an id.
router.post('/remove-all', authenticateToken, followWriteLimiter, followsController.removeAll);
router.post('/:id/remove', authenticateToken, followWriteLimiter, followsController.removeFollow);

module.exports = router;
