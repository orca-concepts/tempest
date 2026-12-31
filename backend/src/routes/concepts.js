const express = require('express');
const router = express.Router();
const conceptsController = require('../controllers/conceptsController');
const authenticateToken = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { rootConceptCreateLimiter, childConceptCreateLimiter } = require('../utils/userRateLimiter');
const { searchLimiter, graphLimiter, subtreeLimiter } = require('../utils/securityLimiters');

// GET routes use optionalAuth — guests can browse read-only
// POST routes use authenticateToken — must be logged in to create

router.get('/root', optionalAuth, conceptsController.getRootConcepts);
// Phase 72d: graph view (guest-accessible). Registered before `/:id` so the
// literal `/graph` path isn't captured by the id param.
router.get('/graph', optionalAuth, graphLimiter, conceptsController.getGraph);
router.get('/attributes', optionalAuth, conceptsController.getAttributes);
router.get('/search', optionalAuth, searchLimiter, conceptsController.searchConcepts);
router.get('/names/batch', optionalAuth, conceptsController.getConceptNames);
router.get('/:id/community', optionalAuth, conceptsController.getConceptCommunity);
// Placement lookup for /concept/:id?path= links (read-only). Registered before
// `/:id` so the literal `/placement` suffix isn't captured by the id param.
router.get('/:id/placement', optionalAuth, conceptsController.getConceptPlacement);
router.get('/:id/parents', optionalAuth, conceptsController.getConceptParents);
router.get('/:id/votesets', optionalAuth, conceptsController.getVoteSets);
router.get('/:id/subtree', optionalAuth, subtreeLimiter, conceptsController.getSubtree);
router.get('/:id/bridges', optionalAuth, conceptsController.getConceptBridges);
// Phase 85b: the source questions an AI question was "Drawn from" (read-only list).
// Literal `/edges/...` segment, registered before `/:id`.
router.get('/edges/:edgeId/drawn-from', optionalAuth, conceptsController.getDrawnFrom);
router.get('/:id', optionalAuth, conceptsController.getConceptWithChildren);

// Phase 14a: Batch children for diff modal (guest-accessible)
router.post('/batch-children-for-diff', optionalAuth, conceptsController.getBatchChildrenForDiff);

// Create root concept (requires login)
router.post('/root', authenticateToken, rootConceptCreateLimiter, conceptsController.createRootConcept);

// Create child concept (requires login)
router.post('/child', authenticateToken, childConceptCreateLimiter, conceptsController.createChildConcept);

// Copy selected sibling questions' subtrees under another sibling (requires login).
// Phase 73: open-communities only (403 open_only in curated, gated in controller).
router.post('/nest-under-sibling', authenticateToken, conceptsController.nestUnderSibling);

// Phase 73: restructuring curated graphs (group / move into / ungroup). Literal
// paths registered before the `/:id` catch-all. Curated-owner-only (gated in the
// controller via communityAccess); each accepts dryRun.
router.post('/group-under-new-parent', authenticateToken, conceptsController.groupUnderNewParent);
router.post('/move-into-sibling', authenticateToken, conceptsController.moveIntoSibling);
router.post('/edges/:edgeId/ungroup', authenticateToken, conceptsController.ungroupEdge);

// Phase 72c-1: curated edit mode — rename a question, soft-delete an edge+subtree.
// Both are curated-owner-only (gated in the controller via communityAccess).
router.post('/edges/:edgeId/delete', authenticateToken, conceptsController.softDeleteEdge);

router.post('/:id/rename', authenticateToken, conceptsController.renameConcept);

module.exports = router;
