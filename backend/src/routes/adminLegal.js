const express = require('express');
const router = express.Router();
const adminLegalController = require('../controllers/adminLegalController');
const authenticateToken = require('../middleware/auth');

router.post('/legal-removal', authenticateToken, adminLegalController.legalRemove);
router.get('/legal/notices', authenticateToken, adminLegalController.getNotices);
router.get('/legal/counter-notices', authenticateToken, adminLegalController.getCounterNotices);
router.get('/legal/removals', authenticateToken, adminLegalController.getRemovals);
router.post('/legal/removals/:id/mark-notified', authenticateToken, adminLegalController.markNotified);
router.post('/legal/removals/:id/restore', authenticateToken, adminLegalController.restoreRemoval);
router.get('/legal/repeat-infringers', authenticateToken, adminLegalController.getRepeatInfringers);
router.post('/legal/strikes/:id/clear', authenticateToken, adminLegalController.clearStrike);
// Phase 81a: erase text a user wrote from the change history (admin only). Search is a
// POST so the query text is never written to an access log.
router.post('/legal/history/search', authenticateToken, adminLegalController.searchHistory);
router.post('/legal/history/erase', authenticateToken, adminLegalController.eraseHistory);

module.exports = router;
