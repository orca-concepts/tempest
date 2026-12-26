const express = require('express');
const router = express.Router();
const legalController = require('../controllers/legalController');
const { legalFormLimiter } = require('../utils/securityLimiters');

// Public — no auth required. Security sweep (item 10): per-IP 10/hour limiter so the
// public notice forms can't be spammed.
router.post('/infringement', legalFormLimiter, legalController.submitInfringement);
router.post('/counter-notice', legalFormLimiter, legalController.submitCounterNotice);

module.exports = router;
