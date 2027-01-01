const express = require('express');
const router = express.Router();
const communitiesController = require('../controllers/communitiesController');
const changesController = require('../controllers/changesController');
const importController = require('../controllers/importController');
const choicesController = require('../controllers/choicesController');
const threadsController = require('../controllers/threadsController');
const editsController = require('../controllers/editsController');
const authenticateToken = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { importLimiter, tagWriteLimiter } = require('../utils/userRateLimiter');
const { copyDryRunLimiter, relatedLimiter, choicesLimiter, changesDownloadLimiter } = require('../utils/securityLimiters');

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
// Phase 84b: describe how a curated graph is made (curated owners only).
router.post('/:id/method', authenticateToken, tagWriteLimiter, communitiesController.setMethod);
// Phase 84c: related communities (guests) and hiding one off this page (curated
// owners). Registered before the `/:slug` catch-all so the two-segment paths resolve
// here rather than being read as a slug.
router.get('/:id/related', optionalAuth, relatedLimiter, communitiesController.getRelated);
router.post('/:id/related/hide', authenticateToken, communitiesController.hideRelated);
// Phase 79a: weekly "What changed" digest (guest). Registered before the `/:slug`
// catch-all so the two-segment path resolves here.
// Phase 89b: the public change download — registered before `/:slug/changes` so the
// three-segment `/:slug/changes/download` path resolves here, not as a week param.
router.get('/:slug/changes/download', optionalAuth, changesDownloadLimiter, changesController.downloadChanges);
router.get('/:slug/changes', optionalAuth, communitiesController.getCommunityChanges);
// Phase 89a: an owner's note for one week (owners set/remove; the admin may only
// remove). Per-user hourly write limit, like the other curated writes.
router.put('/:id/changes/note', authenticateToken, tagWriteLimiter, changesController.saveWeekNote);
// Phase 91: take an AI-written sentence off the page for good (owners and the admin).
router.post('/:id/changes/sentences/:sentenceId/hide', authenticateToken, tagWriteLimiter, changesController.hideSentence);
// Phase 87a: "How this graph is made" (guest). Registered before the `/:slug`
// catch-all so the two-segment path resolves here, not as a slug.
router.get('/:slug/how', optionalAuth, choicesLimiter, choicesController.getHow);
// Phase 88: "Threads" — how questions travel through the graph (guest). Registered
// before the `/:slug` catch-all so the two-segment path resolves here, not as a slug.
router.get('/:slug/threads', optionalAuth, choicesLimiter, threadsController.getThreads);
// Phase 90a: what people changed since the last import of one source, for the tool's next
// run (guest). Registered before the `/:slug` catch-all, like the two above.
router.get('/:slug/edits', optionalAuth, choicesLimiter, editsController.getEdits);
// Phase 87b: an owner changes a changeable choice (it changes nothing in the graph).
// Uses the same limiter as /:id/method.
router.post('/:id/choices/change', authenticateToken, tagWriteLimiter, choicesController.changeChoice);
router.post('/:id/choices/undo', authenticateToken, tagWriteLimiter, choicesController.undoChoice);
router.get('/:slug', optionalAuth, communitiesController.getCommunityBySlug);
router.post('/', authenticateToken, communitiesController.createCommunity);

module.exports = router;
