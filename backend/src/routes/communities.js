const express = require('express');
const router = express.Router();
const communitiesController = require('../controllers/communitiesController');
const importController = require('../controllers/importController');
const authenticateToken = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { importLimiter } = require('../utils/userRateLimiter');
const { copyDryRunLimiter } = require('../utils/securityLimiters');

// GET routes use optionalAuth — guests can browse read-only.
// POST requires login.
router.get('/', optionalAuth, communitiesController.listCommunities);
// Owner management (Phase 72a) — registered before the `/:slug` catch-all GET is
// irrelevant (these are POST), but kept grouped for clarity.
router.post('/:id/rename', authenticateToken, communitiesController.renameCommunity);
router.post('/:id/owners/add', authenticateToken, communitiesController.addOwner);
router.post('/:id/owners/remove', authenticateToken, communitiesController.removeOwner);
// Phase 78b: hand the lead role to another owner (lead only).
router.post('/:id/owners/transfer-lead', authenticateToken, communitiesController.transferLead);
// Phase 77: contributor management (owners add/remove; a contributor may leave).
router.post('/:id/contributors/add', authenticateToken, communitiesController.addContributor);
router.post('/:id/contributors/remove', authenticateToken, communitiesController.removeContributor);
// Phase 74c: import an orca-import/1 file into a curated community (owners only).
// The 15 MB body limit for this route is applied in server.js, before the default
// 100 KB JSON parser.
router.post('/:id/import', authenticateToken, importLimiter, importController.importGraph);
// Phase 75c: copy a community (any logged-in user; curated result; in-controller
// daily rate limit).
router.post('/:id/copy', authenticateToken, copyDryRunLimiter, communitiesController.copyCommunity);
// Phase 79a: weekly "What changed" digest (guest). Registered before the `/:slug`
// catch-all so the two-segment path resolves here.
router.get('/:slug/changes', optionalAuth, communitiesController.getCommunityChanges);
router.get('/:slug', optionalAuth, communitiesController.getCommunityBySlug);
router.post('/', authenticateToken, communitiesController.createCommunity);

module.exports = router;
