// Phase 87a: "How this graph is made" — the public page of a curated community's
// choices. GET /api/communities/:slug/how (guest-readable). It reads everything the
// page needs (choices with versions, examples resolved to cards, open-comment counts,
// the cross-community "Other ways of doing this" card, the tool link and dates) from
// communityChoices.readPageData. No user name or id is ever sent.
//
// Conventions: optionalAuth for the public read; req.user.userId for identity;
// parameterized queries only; the curated-owner boundary through communityAccess.
const pool = require('../config/database');
const communityAccess = require('../utils/communityAccess');
const communityChoices = require('../utils/communityChoices');

const choicesController = {
  // GET /api/communities/:slug/how — registered before the /:slug catch-all.
  getHow: async (req, res) => {
    const { slug } = req.params;
    try {
      const row = await pool.query(
        `SELECT id, name, slug, mode, copied_from_name, method, choices_sheet
           FROM communities WHERE LOWER(slug) = LOWER($1)`,
        [slug]
      );
      if (row.rows.length === 0) {
        return res.status(404).json({ error: 'Community not found' });
      }
      const community = row.rows[0];
      // The page exists only for curated communities (like the changes page).
      if (community.mode !== 'curated') {
        return res.status(404).json({ error: 'This page is only for curated communities.', code: 'curated_only' });
      }

      const userId = req.user ? req.user.userId : null;
      const isOwner = userId ? await communityAccess.isOwner(community.id, userId) : false;

      const data = await communityChoices.readPageData(pool, community, { isOwner });
      return res.json(data);
    } catch (error) {
      console.error('Error loading how-this-graph-is-made:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 87b: POST /api/communities/:id/choices/change — an owner changes a changeable
  // choice. Body { key, words } | { key, value } | { key, reset: true }. It changes
  // nothing in the graph: it records a waiting change the extractor reads from the
  // public page and uses from the next run on. Owners only, curated only.
  changeChoice: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const userId = req.user.userId;
    const key = req.body && req.body.key != null ? String(req.body.key).trim() : '';
    const hasWords = req.body ? Object.prototype.hasOwnProperty.call(req.body, 'words') : false;
    const hasValue = req.body ? Object.prototype.hasOwnProperty.call(req.body, 'value') : false;
    const reset = req.body && req.body.reset === true;
    try {
      if (!communityId || isNaN(communityId)) return res.status(400).json({ error: 'Invalid community id' });
      const commRow = await pool.query('SELECT id, mode, choices_sheet FROM communities WHERE id = $1', [communityId]);
      const gate = await communityAccess.assertCuratedOwner(commRow.rows[0] || null, userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const n = (hasWords ? 1 : 0) + (hasValue ? 1 : 0) + (reset ? 1 : 0);
      if (!key || n !== 1) return res.status(400).json({ error: 'Choose exactly one of words, value, or going back to the tool’s own way.', code: 'invalid_change' });

      const sheet = commRow.rows[0].choices_sheet || null;
      const choice = sheet && Array.isArray(sheet.choices) ? sheet.choices.find((c) => c.key === key) : null;
      const curVer = await pool.query(
        'SELECT here FROM community_choice_versions WHERE community_id = $1 AND choice_key = $2 AND ended_at IS NULL',
        [communityId, key]
      );
      if (!choice || curVer.rows.length === 0) return res.status(404).json({ error: 'That choice is not part of this graph.', code: 'unknown_choice' });
      const change = choice.change || null;
      if (!change || !communityChoices.CHANGEABLE_KINDS.has(change.kind)) {
        return res.status(409).json({ error: 'This choice cannot be changed here.', code: 'not_changeable' });
      }

      // Normalize the input against the kind and build the sentence for the page.
      let storeWords = null; let storeValue = null; let isReset = false; let here = null;
      const badChange = () => res.status(400).json({ error: whatIsAllowed(change), code: 'invalid_change' });

      if (reset) {
        if (change.own === undefined || change.own === null) return res.status(400).json({ error: 'This is the tool’s own way already.', code: 'invalid_change' });
        isReset = true;
        here = communityChoices.changeSentence(change, { reset: true });
      } else if (change.kind === 'words') {
        if (!hasWords) return badChange();
        const w = String(req.body.words == null ? '' : req.body.words).replace(/\s+/g, ' ').trim();
        if (w.length < 3 || w.length > 500) return badChange();
        storeWords = w; here = w;
      } else {
        if (!hasValue) return badChange();
        const v = normalizeValue(change, req.body.value);
        if (!v.ok) return badChange();
        storeValue = v.value;
        here = communityChoices.changeSentence(change, { value: v.value });
        // The tool's `here` is prose ("ten questions") while its `text` is a template
        // ("{value} questions"), so the generated sentence can differ from the current
        // wording even for the current value; refuse picking the value that is in use.
        if (valuesEqual(storeValue, change.value)) {
          return res.status(400).json({ error: 'That is what is done now already.', code: 'same_as_now' });
        }
      }

      if (!here || String(here).trim() === '') return badChange();
      if (String(here).trim() === String(curVer.rows[0].here || '').trim()) {
        return res.status(400).json({ error: 'That is what is done now already.', code: 'same_as_now' });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Lock the community row so two saves at once serialize (one pending remains).
        await client.query('SELECT id FROM communities WHERE id = $1 FOR UPDATE', [communityId]);
        // Saving what is waiting already keeps its number: a run may have read it by now,
        // and its import names that number.
        const same = (await client.query(
          `SELECT id, to_char(created_at, 'YYYY-MM-DD') AS since FROM community_choice_changes
            WHERE community_id = $1 AND choice_key = $2 AND status = 'pending'
              AND words IS NOT DISTINCT FROM $3 AND value IS NOT DISTINCT FROM $4::jsonb AND is_reset = $5`,
          [communityId, key, storeWords, storeValue == null ? null : JSON.stringify(storeValue), isReset]
        )).rows[0];
        if (same) {
          await client.query('COMMIT');
          return res.json({ ok: true, pending: { id: same.id, words: storeWords, value: storeValue, reset: isReset, here, since: same.since } });
        }
        await client.query(
          `UPDATE community_choice_changes SET status = 'replaced', decided_at = CURRENT_TIMESTAMP
            WHERE community_id = $1 AND choice_key = $2 AND status = 'pending'`,
          [communityId, key]
        );
        const ins = await client.query(
          `INSERT INTO community_choice_changes (community_id, choice_key, words, value, is_reset, here, created_by)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7) RETURNING id, to_char(created_at, 'YYYY-MM-DD') AS since`,
          [communityId, key, storeWords, storeValue == null ? null : JSON.stringify(storeValue), isReset, here, userId]
        );
        await client.query('COMMIT');
        return res.json({ ok: true, pending: { id: ins.rows[0].id, words: storeWords, value: storeValue, reset: isReset, here, since: ins.rows[0].since } });
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error changing a choice:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },

  // Phase 87b: POST /api/communities/:id/choices/undo — remove the waiting change.
  // Nothing is lost: the owner can write it again. Owners only, curated only.
  undoChoice: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const userId = req.user.userId;
    const key = req.body && req.body.key != null ? String(req.body.key).trim() : '';
    try {
      if (!communityId || isNaN(communityId)) return res.status(400).json({ error: 'Invalid community id' });
      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      const gate = await communityAccess.assertCuratedOwner(commRow.rows[0] || null, userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      if (!key) return res.status(400).json({ error: 'key is required' });

      const r = await pool.query(
        `UPDATE community_choice_changes SET status = 'withdrawn', decided_at = CURRENT_TIMESTAMP
          WHERE community_id = $1 AND choice_key = $2 AND status = 'pending'`,
        [communityId, key]
      );
      if (r.rowCount === 0) return res.status(404).json({ error: 'There is no waiting change for this choice.', code: 'nothing_waiting' });
      return res.json({ ok: true });
    } catch (error) {
      console.error('Error undoing a choice change:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
};

// What a change may be, as a sentence for the owner.
function whatIsAllowed(change) {
  if (change.kind === 'words') return 'Please write between 3 and 500 characters.';
  if (change.kind === 'number') return `Please choose a whole number from ${change.min} to ${change.max}.`;
  if (change.kind === 'date') return 'Please choose a full date.';
  if (change.kind === 'list') return 'Please write 1 to 60 entries, one on each line, each at most 100 characters.';
  return 'Please choose one of the options.';
}

// Normalize the owner's `value` against the change's kind and limits. Returns
// { ok, value } — the value stored (a whole number / YYYY-MM-DD / trimmed list /
// option value) — or { ok: false }.
function normalizeValue(change, raw) {
  const kind = change.kind;
  if (kind === 'number') {
    const num = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() !== '' && /^-?\d+$/.test(raw.trim()) ? parseInt(raw.trim(), 10) : null);
    if (num === null || !Number.isInteger(num)) return { ok: false };
    if (Number.isInteger(change.min) && num < change.min) return { ok: false };
    if (Number.isInteger(change.max) && num > change.max) return { ok: false };
    return { ok: true, value: num };
  }
  if (kind === 'date') {
    const d = communityChoices.validDateStr(raw);
    return d ? { ok: true, value: d } : { ok: false };
  }
  if (kind === 'list') {
    const arr = Array.isArray(raw)
      ? raw
      : (typeof raw === 'string' ? raw.split(/\r?\n/) : null);
    if (!arr) return { ok: false };
    const vals = arr.map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
    if (vals.length < 1 || vals.length > 60) return { ok: false };
    if (vals.some((v) => v.length > 100)) return { ok: false };
    return { ok: true, value: vals };
  }
  if (kind === 'pick') {
    const v = String(raw == null ? '' : raw).trim();
    if (!(change.options || []).find((o) => o.value === v)) return { ok: false };
    return { ok: true, value: v };
  }
  return { ok: false };
}

// Whether a normalized new value equals the choice's current value (for same_as_now).
function valuesEqual(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    const x = Array.isArray(a) ? a : []; const y = Array.isArray(b) ? b : [];
    return x.length === y.length && x.every((v, i) => String(v) === String(y[i]));
  }
  return String(a) === String(b);
}

module.exports = choicesController;
