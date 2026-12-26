// Phase 74c: importing extractor output (the orca-import/1 format, see
// docs/IMPORT_FORMAT.md) into a CURATED community. Owners only. One endpoint,
// POST /api/communities/:id/import, with a dry-run mode that performs the whole
// import inside a transaction and rolls it back so the preview can never disagree
// with the real run.
//
// Reconciliation is keyed on the source's stable ids via the import_map table:
//   - new items are created (questions reuse a same-text concept; answers become
//     concept_links; URLs are Safe-Browsing-checked in one batch, unsafe skipped);
//   - items changed in the source but untouched in Orca are applied (rename / move
//     / edit / set tags) — reusing the existing rename path and the Phase 73
//     path-rewrite move helper;
//   - items an owner changed or deleted in Orca are skipped and listed as conflicts
//     (owner edits always win; a deleted question is never re-added);
//   - items no longer in the source are listed and, only if their id is in
//     removeIds, removed (question → soft delete subtree; answer → hard delete).
//
// Conventions: req.user.userId (not user.id); communityAccess helpers for gating;
// parameterized queries only; path-scoped descendant matching (graph_path prefix).
const crypto = require('crypto');
const pool = require('../config/database');
const communityAccess = require('../utils/communityAccess');
const safeBrowsing = require('../utils/safeBrowsing');
const conceptsController = require('./conceptsController');

const { applyPathRewrite } = conceptsController._restructure;

const TEXT_MAX = 255;
const URL_MAX = 2048;
const TITLE_MAX = 255;
const PUBLISHER_MAX = 200;
const MAX_GROUPS = 20;
const MAX_VALUES_PER_GROUP = 30;

const str = (v) => (v == null ? '' : String(v));
const trimmed = (v) => str(v).trim();

// Phase 76: url → title map for a question's raised_by items that carry a title.
function raisedByTitleMap(items) {
  const m = new Map();
  for (const it of (items || [])) if (it && it.title) m.set(it.url, it.title);
  return m;
}

// Strict YYYY-MM-DD, a real calendar date, ≤ 1 year ahead (mirrors votesController).
function validDate(raw) {
  const s = trimmed(raw);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = +m[1]; const mo = +m[2]; const d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  const oneYearAhead = new Date();
  oneYearAhead.setUTCFullYear(oneYearAhead.getUTCFullYear() + 1);
  if (dt.getTime() > oneYearAhead.getTime()) return null;
  return s;
}

function normComment(c) {
  const t = trimmed(c);
  return t ? t : null;
}

// Shallow equality of two string arrays (already in the same order).
function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// The hash that decides whether an answer changed. Over the normalized stored
// fields (url, title, date, comment) — publisher is intentionally not part of it,
// matching the spec ("hash of the answer's url, title, date and comment").
function answerHash({ url, title, date, comment }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([str(url), str(title), str(date), comment == null ? '' : String(comment)]))
    .digest('hex');
}

// ── Validation ───────────────────────────────────────────────────────────────
// Validate the whole file. Returns { errors: [{ id, text, reason }], data }.
// When errors is non-empty the caller returns 400 invalid_import and makes no
// change. data holds the normalized questions/answers/tagGroups for the apply pass.
function validateFile(file, removeIds) {
  const errors = [];
  const add = (id, text, reason) => errors.push({ id: id == null ? null : String(id), text: text == null ? null : String(text), reason });

  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    return { errors: [{ id: null, text: null, reason: 'The file is not a JSON object.' }], data: null };
  }
  if (file.format !== 'orca-import/1') {
    add(null, null, `format must be "orca-import/1" (got ${JSON.stringify(file.format)}).`);
    return { errors, data: null };
  }
  const source = file.source;
  const sourceKey = source && trimmed(source.key);
  if (!sourceKey) add(null, null, 'source.key is required.');
  else if (sourceKey.length > 255) add(null, null, 'source.key must be 255 characters or fewer.');

  const questions = Array.isArray(file.questions) ? file.questions : null;
  const answers = Array.isArray(file.answers) ? file.answers : [];
  const tagGroups = Array.isArray(file.tag_groups) ? file.tag_groups : [];
  if (!questions) add(null, null, 'questions must be an array.');

  // ── tag groups + values (validated first so question/answer tags can reference them)
  const groupByKey = new Map(); // key → { key, name, appliesTo, multi, showOnCards, values: Map(vkey→label), order:[vkey] }
  if (tagGroups.length > MAX_GROUPS) add(null, null, `At most ${MAX_GROUPS} tag groups are allowed (got ${tagGroups.length}).`);
  for (const g of tagGroups) {
    const key = g && trimmed(g.key);
    if (!key) { add(null, null, 'A tag group is missing its key.'); continue; }
    if (groupByKey.has(key)) { add(key, g.name, `Duplicate tag group key "${key}".`); continue; }
    const name = trimmed(g.name);
    if (!name) add(key, null, `Tag group "${key}" is missing a name.`);
    else if (name.length > 60) add(key, name, `Tag group "${key}" name is too long (max 60).`);
    const appliesTo = trimmed(g.applies_to);
    if (!['question', 'answer', 'both'].includes(appliesTo)) add(key, name, `Tag group "${key}" applies_to must be question, answer, or both.`);
    const values = new Map();
    const order = [];
    const vals = Array.isArray(g.values) ? g.values : [];
    if (vals.length > MAX_VALUES_PER_GROUP) add(key, name, `Tag group "${key}" has more than ${MAX_VALUES_PER_GROUP} values.`);
    for (const v of vals) {
      const vkey = v && trimmed(v.key);
      if (!vkey) { add(key, null, `Tag group "${key}" has a value missing its key.`); continue; }
      if (values.has(vkey)) { add(key, v.label, `Tag group "${key}" has a duplicate value key "${vkey}".`); continue; }
      const label = trimmed(v.label);
      if (!label) add(key, null, `Value "${vkey}" in group "${key}" is missing a label.`);
      else if (label.length > 60) add(key, label, `Value "${vkey}" in group "${key}" label is too long (max 60).`);
      values.set(vkey, label);
      order.push(vkey);
    }
    groupByKey.set(key, {
      key, name, appliesTo,
      multi: g.multi === true,
      showOnCards: g.show_on_cards !== false,
      values, order,
    });
  }

  // Shared tag-reference check for a question/answer `tags` object.
  const checkTags = (owner, tags, side) => {
    if (tags == null) return;
    if (typeof tags !== 'object' || Array.isArray(tags)) { add(owner.id, owner.text, 'tags must be an object of group key → value keys.'); return; }
    for (const gkey of Object.keys(tags)) {
      const g = groupByKey.get(gkey);
      if (!g) { add(owner.id, owner.text, `references unknown tag group "${gkey}".`); continue; }
      if (g.appliesTo !== 'both' && g.appliesTo !== side) { add(owner.id, owner.text, `tag group "${gkey}" does not apply to ${side}s.`); continue; }
      const vkeys = tags[gkey];
      if (!Array.isArray(vkeys)) { add(owner.id, owner.text, `tags for group "${gkey}" must be an array of value keys.`); continue; }
      if (!g.multi && vkeys.length > 1) add(owner.id, owner.text, `tag group "${gkey}" allows only one value.`);
      for (const vk of vkeys) {
        if (!g.values.has(trimmed(vk))) add(owner.id, owner.text, `references unknown value "${vk}" in group "${gkey}".`);
      }
    }
  };

  // ── questions
  const qById = new Map();
  if (questions) {
    for (const q of questions) {
      const id = q && trimmed(q.id);
      if (!id) { add(null, q && q.text, 'A question is missing its id.'); continue; }
      if (qById.has(id)) { add(id, q.text, `Duplicate question id "${id}".`); continue; }
      const text = trimmed(q.text);
      if (!text) add(id, null, `Question "${id}" is missing text.`);
      else if (text.length > TEXT_MAX) add(id, text, `Question "${id}" text is too long (${text.length} > ${TEXT_MAX}).`);
      const parent = q.parent == null ? null : trimmed(q.parent);
      // Phase 75b / 76: optional raised_by — 1–20 items, the papers that raised
      // this question. Each item is a URL string OR an object { url, title? }
      // (title optional, 1–255 chars after trimming; mixed arrays allowed). The
      // URL rules (http/https, ≤2048 chars, unique within the array) apply either
      // way. Absent field → null (not managed); present → an array of { url, title }
      // (always ≥1 after validation). Validation rule 4 extends to these items.
      let raisedBy = null;
      if (q.raised_by !== undefined) {
        if (!Array.isArray(q.raised_by)) {
          add(id, text, `Question "${id}" raised_by must be an array.`);
        } else {
          if (q.raised_by.length < 1 || q.raised_by.length > 20) {
            add(id, text, `Question "${id}" raised_by must have 1–20 items.`);
          }
          const seenU = new Set();
          const items = [];
          for (const raw of q.raised_by) {
            let u;
            let title = null;
            if (typeof raw === 'string') {
              u = trimmed(raw);
            } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              u = trimmed(raw.url);
              if (raw.title !== undefined && raw.title !== null) {
                const t = trimmed(raw.title);
                if (t.length < 1 || t.length > TITLE_MAX) { add(id, text, `Question "${id}" has a raised_by title that must be 1–${TITLE_MAX} characters.`); continue; }
                title = t;
              }
            } else {
              add(id, text, `Question "${id}" has an invalid raised_by item.`); continue;
            }
            if (!/^https?:\/\/.+/i.test(u)) { add(id, text, `Question "${id}" has an invalid raised_by URL.`); continue; }
            if (u.length > URL_MAX) { add(id, text, `Question "${id}" raised_by URL is too long (max ${URL_MAX}).`); continue; }
            if (seenU.has(u)) { add(id, text, `Question "${id}" has a duplicate raised_by URL.`); continue; }
            seenU.add(u); items.push({ url: u, title });
          }
          raisedBy = items;
        }
      }
      qById.set(id, { id, text, parent, tags: q.tags || null, raisedBy });
    }
    // parent existence + cycles
    for (const q of qById.values()) {
      if (q.parent !== null && !qById.has(q.parent)) add(q.id, q.text, `Question "${q.id}" has a missing parent "${q.parent}".`);
    }
    for (const q of qById.values()) {
      const seen = new Set();
      let cur = q;
      let steps = 0;
      while (cur && cur.parent !== null) {
        if (seen.has(cur.id)) { break; }
        seen.add(cur.id);
        const next = qById.get(cur.parent);
        if (!next) break; // missing-parent already reported
        if (next.id === q.id || seen.has(next.id)) { add(q.id, q.text, `Question "${q.id}" is part of a parent cycle.`); break; }
        cur = next;
        if (++steps > qById.size + 1) { add(q.id, q.text, `Question "${q.id}" is part of a parent cycle.`); break; }
      }
    }
    for (const q of qById.values()) checkTags(q, q.tags, 'question');
  }

  // ── answers
  const aById = new Map();
  for (const a of answers) {
    const id = a && trimmed(a.id);
    if (!id) { add(null, a && a.title, 'An answer is missing its id.'); continue; }
    if (aById.has(id)) { add(id, a.title, `Duplicate answer id "${id}".`); continue; }
    const q = trimmed(a.question);
    if (!q) add(id, a.title, `Answer "${id}" is missing its question.`);
    else if (questions && !qById.has(q)) add(id, a.title, `Answer "${id}" references a missing question "${q}".`);
    const url = trimmed(a.url);
    if (!/^https?:\/\/.+/i.test(url)) add(id, a.title, `Answer "${id}" has an invalid URL.`);
    else if (url.length > URL_MAX) add(id, a.title, `Answer "${id}" URL is too long (max ${URL_MAX}).`);
    const title = trimmed(a.title);
    if (!title) add(id, null, `Answer "${id}" is missing a title.`);
    else if (title.length > TITLE_MAX) add(id, title, `Answer "${id}" title is too long (max ${TITLE_MAX}).`);
    const date = validDate(a.published_on);
    if (!date) add(id, title, `Answer "${id}" has an invalid published_on (need YYYY-MM-DD).`);
    const publisher = trimmed(a.publisher);
    if (publisher.length > PUBLISHER_MAX) add(id, title, `Answer "${id}" publisher is too long (max ${PUBLISHER_MAX}).`);
    aById.set(id, {
      id, question: q, url, title, date,
      comment: normComment(a.comment),
      publisher: publisher || null,
      tags: a.tags || null,
    });
    checkTags({ id, text: title }, a.tags, 'answer');
  }

  if (removeIds != null && !Array.isArray(removeIds)) {
    add(null, null, 'removeIds must be an array of ids.');
  }

  return {
    errors,
    data: { sourceKey, source, qById, aById, groupByKey },
  };
}

// ── Apply helpers ──────────────────────────────────────────────────────────

// Resolve (and record) the tag groups/values declared in the file. Creates by key
// when missing, reusing an existing same-name group/value (keeping owner names).
// Returns { groupMeta: Map(key→{gid, appliesTo, multi}), valueId: Map(`gkey:vkey`→vid), warnings }.
async function resolveTags(client, sourceId, communityId, groupByKey, userId, map) {
  const groupMeta = new Map();
  const valueId = new Map();
  const warnings = [];

  let groupCount = (await client.query('SELECT COUNT(*)::int AS c FROM tag_groups WHERE community_id = $1', [communityId])).rows[0].c;

  for (const g of groupByKey.values()) {
    const mapped = map.get(`tag_group:${g.key}`);
    let gid = null;
    if (mapped && mapped.tag_group_id) {
      const exists = await client.query('SELECT id, applies_to, multi FROM tag_groups WHERE id = $1', [mapped.tag_group_id]);
      if (exists.rows.length) {
        gid = exists.rows[0].id;
        groupMeta.set(g.key, { gid, appliesTo: exists.rows[0].applies_to, multi: exists.rows[0].multi });
      }
    }
    if (gid === null) {
      // Reuse an owner's existing group of the same name, else create one.
      const byName = await client.query('SELECT id, applies_to, multi FROM tag_groups WHERE community_id = $1 AND LOWER(name) = LOWER($2)', [communityId, g.name]);
      if (byName.rows.length) {
        gid = byName.rows[0].id;
        groupMeta.set(g.key, { gid, appliesTo: byName.rows[0].applies_to, multi: byName.rows[0].multi });
      } else {
        if (groupCount >= MAX_GROUPS) { warnings.push(`Tag group "${g.name}" skipped: the community already has ${MAX_GROUPS} groups.`); continue; }
        const pos = (await client.query('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM tag_groups WHERE community_id = $1', [communityId])).rows[0].p;
        const ins = await client.query(
          `INSERT INTO tag_groups (community_id, name, applies_to, multi, show_on_cards, position, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [communityId, g.name, g.appliesTo, g.multi, g.showOnCards, pos, userId]
        );
        gid = ins.rows[0].id;
        groupCount++;
        groupMeta.set(g.key, { gid, appliesTo: g.appliesTo, multi: g.multi });
      }
      await upsertMap(client, sourceId, 'tag_group', g.key, { tag_group_id: gid });
    }

    // Values
    let valueCount = (await client.query('SELECT COUNT(*)::int AS c FROM tag_values WHERE group_id = $1', [gid])).rows[0].c;
    for (const vkey of g.order) {
      const label = g.values.get(vkey);
      const vmapKey = `${g.key}:${vkey}`;
      const mappedV = map.get(`tag_value:${vmapKey}`);
      let vid = null;
      if (mappedV && mappedV.tag_value_id) {
        const ex = await client.query('SELECT id FROM tag_values WHERE id = $1 AND group_id = $2', [mappedV.tag_value_id, gid]);
        if (ex.rows.length) vid = ex.rows[0].id;
      }
      if (vid === null) {
        const byLabel = await client.query('SELECT id FROM tag_values WHERE group_id = $1 AND LOWER(label) = LOWER($2)', [gid, label]);
        if (byLabel.rows.length) vid = byLabel.rows[0].id;
        else {
          if (valueCount >= MAX_VALUES_PER_GROUP) { warnings.push(`Value "${label}" skipped: group already has ${MAX_VALUES_PER_GROUP} values.`); continue; }
          const pos = (await client.query('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM tag_values WHERE group_id = $1', [gid])).rows[0].p;
          const ins = await client.query('INSERT INTO tag_values (group_id, label, position) VALUES ($1, $2, $3) RETURNING id', [gid, label, pos]);
          vid = ins.rows[0].id;
          valueCount++;
        }
        await upsertMap(client, sourceId, 'tag_value', vmapKey, { tag_value_id: vid });
      }
      valueId.set(vmapKey, vid);
    }
  }
  return { groupMeta, valueId, warnings };
}

// Set tags on an edge (side='question') or link (side='answer') to match the file's
// `tags` object, one group at a time (replacing that group's values). Returns true
// if anything changed. Groups that don't apply to this side are skipped.
async function applyTags(client, side, targetId, tags, groupByKey, groupMeta, valueId, userId) {
  if (tags == null) return false;
  const table = side === 'question' ? 'edge_tags' : 'link_tags';
  const col = side === 'question' ? 'edge_id' : 'link_id';
  let changed = false;
  for (const gkey of Object.keys(tags)) {
    const g = groupByKey.get(gkey);
    const meta = groupMeta.get(gkey);
    if (!g || !meta) continue;
    if (meta.appliesTo !== 'both' && meta.appliesTo !== side) continue;
    let wanted = (tags[gkey] || []).map((vk) => valueId.get(`${gkey}:${trimmed(vk)}`)).filter((v) => v != null);
    if (!meta.multi && wanted.length > 1) wanted = wanted.slice(0, 1);
    const wantedSet = new Set(wanted);

    // Current value ids for this group on the target.
    const cur = (await client.query(
      `SELECT t.value_id FROM ${table} t JOIN tag_values v ON v.id = t.value_id
        WHERE t.${col} = $1 AND v.group_id = $2`,
      [targetId, meta.gid]
    )).rows.map((r) => r.value_id);
    const curSet = new Set(cur);
    const same = curSet.size === wantedSet.size && [...wantedSet].every((v) => curSet.has(v));
    if (same) continue;

    changed = true;
    await client.query(
      `DELETE FROM ${table} WHERE ${col} = $1 AND value_id IN (SELECT id FROM tag_values WHERE group_id = $2)`,
      [targetId, meta.gid]
    );
    for (const vid of wantedSet) {
      await client.query(
        `INSERT INTO ${table} (${col}, value_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [targetId, vid, userId]
      );
    }
  }
  return changed;
}

async function upsertMap(client, sourceId, kind, externalId, fields) {
  const cols = ['source_id', 'kind', 'external_id'];
  const vals = [sourceId, kind, externalId];
  for (const [k, v] of Object.entries(fields)) { cols.push(k); vals.push(v); }
  const placeholders = vals.map((_, i) => `$${i + 1}`);
  const updates = Object.keys(fields).map((k) => `${k} = EXCLUDED.${k}`);
  updates.push('updated_at = CURRENT_TIMESTAMP');
  await client.query(
    `INSERT INTO import_map (${cols.join(', ')}) VALUES (${placeholders.join(', ')})
     ON CONFLICT (source_id, kind, external_id) DO UPDATE SET ${updates.join(', ')}`,
    vals
  );
}

// Move one edge (and its path-scoped subtree) under a new parent placement, reusing
// the Phase 73 applyPathRewrite helper. newParentFullPath = the parent's root-to-self
// path ([] for a move to root). Returns { ok } or { ok:false, reason }.
async function moveEdge(client, edge, newParentFullPath) {
  const Gold = edge.graph_path || [];
  const C = edge.child_id;
  const fullOld = [...Gold, C];
  const N = fullOld.length;
  const fullOldLiteral = '{' + fullOld.join(',') + '}';

  const movedRows = (await client.query(
    `SELECT id, child_id, graph_path, legal_hold, deleted_at
       FROM edges e
      WHERE e.id = $1 OR e.graph_path[1:$2] = $3::integer[]
      ORDER BY COALESCE(array_length(e.graph_path, 1), 0)
      FOR UPDATE`,
    [edge.id, N, fullOldLiteral]
  )).rows;

  // Cycle: the new parent concept must not be inside the moved subtree.
  const newParentConcept = newParentFullPath.length ? newParentFullPath[newParentFullPath.length - 1] : null;
  if (newParentConcept !== null) {
    const forbidden = new Set(Gold);
    forbidden.add(C);
    for (const r of movedRows) { forbidden.add(r.child_id); for (const g of (r.graph_path || [])) forbidden.add(g); }
    if (forbidden.has(newParentConcept)) return { ok: false, reason: 'moving it there would create a cycle' };
  }

  const Gnew = newParentFullPath;
  const compute = (oldPath) => [...Gnew, ...oldPath.slice(Gold.length)];
  try {
    await applyPathRewrite(client, movedRows, compute);
  } catch (e) {
    if (e.restructureCode === 'conflict') return { ok: false, reason: 'a question with the same name already exists at the destination' };
    throw e;
  }
  return { ok: true };
}

const importController = {
  // POST /api/communities/:id/import  (curated owners only).
  // Body: { file, dryRun, removeIds?: [external ids] }. The 15 MB body limit is
  // applied to this route only (see server.js).
  importGraph: async (req, res) => {
    const communityId = parseInt(req.params.id, 10);
    const userId = req.user.userId;
    const dryRun = req.body && req.body.dryRun === true;
    const file = req.body && req.body.file;
    const removeIds = req.body && req.body.removeIds;

    try {
      if (!communityId || isNaN(communityId)) {
        return res.status(400).json({ error: 'Invalid community id' });
      }

      // Curated-owner gating (open → curated_only, non-owner → curated_owner_only).
      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [communityId]);
      const gate = await communityAccess.assertCuratedOwner(commRow.rows[0] || null, userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      // Validate the whole file first; no changes on any error.
      const { errors, data } = validateFile(file, removeIds);
      if (errors.length > 0) {
        return res.status(400).json({ error: 'The import file is not valid.', code: 'invalid_import', invalid: errors });
      }

      const removeSet = new Set((Array.isArray(removeIds) ? removeIds : []).map((x) => String(x)));
      const fileJson = JSON.stringify(file);
      const fileSha = crypto.createHash('sha256').update(fileJson).digest('hex');

      // The `question` attribute id (single-attribute graphs).
      const attrRow = await pool.query("SELECT id FROM attributes WHERE name = 'question'");
      if (attrRow.rows.length === 0) return res.status(500).json({ error: 'Question attribute missing' });
      const attributeId = attrRow.rows[0].id;

      // Last import (date + counts) for the overlay — read before we write a new run.
      let lastImport = null;
      const existingSource = await pool.query('SELECT id FROM import_sources WHERE community_id = $1 AND source_key = $2', [communityId, data.sourceKey]);
      if (existingSource.rows.length > 0) {
        const lr = await pool.query('SELECT created_at, counts FROM import_runs WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1', [existingSource.rows[0].id]);
        if (lr.rows.length > 0) lastImport = { createdAt: lr.rows[0].created_at, counts: lr.rows[0].counts };
      }

      const counts = { newQuestions: 0, newAnswers: 0, renamed: 0, moved: 0, answersChanged: 0, tagsChanged: 0, raisedByChanged: 0, conflicts: 0, notInSource: 0, unsafeUrls: 0 };
      const lists = { conflicts: [], notInSource: [], unsafeUrls: [], warnings: [] };
      if (Array.isArray(file.warnings)) for (const w of file.warnings) if (typeof w === 'string') lists.warnings.push(w);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Ensure the import source row (rolled back on dry run).
        let sourceId;
        const srcIns = await client.query(
          `INSERT INTO import_sources (community_id, source_key, created_by) VALUES ($1, $2, $3)
           ON CONFLICT (community_id, source_key) DO UPDATE SET source_key = EXCLUDED.source_key
           RETURNING id`,
          [communityId, data.sourceKey, userId]
        );
        sourceId = srcIns.rows[0].id;

        // Load the existing map.
        const mapRows = (await client.query('SELECT * FROM import_map WHERE source_id = $1', [sourceId])).rows;
        const map = new Map();
        for (const r of mapRows) map.set(`${r.kind}:${r.external_id}`, r);

        // Resolve tag groups/values (create missing).
        const { groupMeta, valueId, warnings: tagWarnings } = await resolveTags(client, sourceId, communityId, data.groupByKey, userId, map);
        for (const w of tagWarnings) lists.warnings.push(w);

        // ── Questions ──
        // Mapped question edge ids (ids are stable across moves) and their external ids.
        const mappedQEdgeIds = mapRows.filter((r) => r.kind === 'question' && r.edge_id).map((r) => r.edge_id);
        const edgeToExternal = new Map();
        for (const r of mapRows) if (r.kind === 'question' && r.edge_id) edgeToExternal.set(r.edge_id, r.external_id);

        // Live edge rows for every currently-mapped question (keyed by edge id), a
        // placement→external lookup, and resolvedEdge[extId] = { edgeId, childId,
        // graphPath, deleted } (what children may attach to after processing).
        const liveEdgeById = new Map();
        const placementToExternal = new Map(); // `${childId}|${path}` → question external id
        const resolvedEdge = new Map();

        // Re-read all mapped question edges and rebuild the live / placement maps.
        // Called once up front and again after every move: a Phase 73 move rewrites
        // the graph_path of the moved edge AND its mapped descendants, so without
        // refreshing, a descendant's live row and resolved placement would be stale
        // and a new child (or a later move targeting that descendant) would compute
        // the wrong graph_path. Rebuilding placementToExternal from the current rows
        // also keeps Orca-edit detection consistent: a descendant moved only because
        // its ancestor moved this import still resolves its parent to the same
        // external id, so it is not mis-flagged as "moved in Orca".
        const refreshMappedEdges = async () => {
          if (!mappedQEdgeIds.length) return;
          const le = await client.query(
            `SELECT e.id, e.child_id, e.graph_path, e.parent_id, e.deleted_at, c.name
               FROM edges e JOIN concepts c ON c.id = e.child_id
              WHERE e.id = ANY($1::int[])`,
            [mappedQEdgeIds]
          );
          liveEdgeById.clear();
          placementToExternal.clear();
          for (const row of le.rows) {
            liveEdgeById.set(row.id, row);
            const ext = edgeToExternal.get(row.id);
            if (!ext) continue;
            placementToExternal.set(`${row.child_id}|${(row.graph_path || []).join(',')}`, ext);
            // Refresh an already-processed question whose edge path changed (e.g. a
            // descendant of a node moved earlier this run).
            const existing = resolvedEdge.get(ext);
            if (existing && !existing.deleted) {
              existing.graphPath = row.graph_path || [];
              existing.childId = row.child_id;
            }
          }
        };
        await refreshMappedEdges();

        // Topological order (parents before children).
        const topo = [];
        {
          const visited = new Set();
          const temp = new Set();
          const visit = (q) => {
            if (visited.has(q.id)) return;
            if (temp.has(q.id)) return; // cycle guard (already validated out)
            temp.add(q.id);
            if (q.parent !== null && data.qById.has(q.parent)) visit(data.qById.get(q.parent));
            temp.delete(q.id);
            visited.add(q.id);
            topo.push(q);
          };
          for (const q of data.qById.values()) visit(q);
        }

        // Phase 75b: raised-by is applied in a deferred pass (after the one Safe
        // Browsing batch, which its URLs join). The question loop only records what
        // needs applying. Titles for raised-by URLs come from a file answer with the
        // same URL (first one wins).
        const pendingRaisedBy = [];
        const fileAnswerTitleByUrl = new Map();
        for (const a of data.aById.values()) {
          if (a.url && !fileAnswerTitleByUrl.has(a.url) && a.title) fileAnswerTitleByUrl.set(a.url, a.title);
        }

        for (const q of topo) {
          const mapped = map.get(`question:${q.id}`);
          const liveEdge = mapped && mapped.edge_id ? liveEdgeById.get(mapped.edge_id) : null;
          const mappingLive = !!(mapped && liveEdge && !liveEdge.deleted_at);

          if (!mappingLive) {
            if (mapped && (!liveEdge || liveEdge.deleted_at)) {
              // Was imported before, now deleted (or edge gone) in Orca → never re-add.
              lists.conflicts.push({ id: q.id, text: q.text, reason: 'deleted in Orca since the last import' });
              resolvedEdge.set(q.id, { deleted: true });
              continue;
            }
            // ── New question ──
            // Determine the parent placement.
            let targetPath; let parentConcept;
            if (q.parent === null) { targetPath = []; parentConcept = null; }
            else {
              const pe = resolvedEdge.get(q.parent);
              if (!pe || pe.deleted) {
                lists.conflicts.push({ id: q.id, text: q.text, reason: 'its parent is unavailable in Orca' });
                resolvedEdge.set(q.id, { deleted: true });
                continue;
              }
              targetPath = [...pe.graphPath, pe.childId];
              parentConcept = pe.childId;
            }

            // Resolve concept (reuse same-text in community).
            let conceptId;
            const existingConcept = await client.query('SELECT id, legal_hold FROM concepts WHERE community_id = $1 AND LOWER(name) = LOWER($2)', [communityId, q.text]);
            if (existingConcept.rows.length) {
              // Security sweep (item 6): a held question must not gain a new placement
              // through an import that reuses its concept row.
              if (existingConcept.rows[0].legal_hold) {
                lists.conflicts.push({ id: q.id, text: q.text, reason: 'a question with that name is held for legal reasons' });
                resolvedEdge.set(q.id, { deleted: true });
                continue;
              }
              conceptId = existingConcept.rows[0].id;
            } else conceptId = (await client.query('INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING id', [q.text, userId, communityId])).rows[0].id;

            // Cycle via concept reuse (concept already an ancestor at this placement).
            if (targetPath.includes(conceptId)) {
              lists.conflicts.push({ id: q.id, text: q.text, reason: 'placing it here would create a cycle' });
              resolvedEdge.set(q.id, { deleted: true });
              continue;
            }

            // Reuse / restore / create the edge at this placement.
            const pathLiteral = '{' + targetPath.join(',') + '}';
            const existingEdge = await client.query(
              'SELECT id, deleted_at FROM edges WHERE child_id = $1 AND graph_path = $2::integer[] AND (parent_id IS NOT DISTINCT FROM $3) AND attribute_id = $4',
              [conceptId, pathLiteral, parentConcept, attributeId]
            );
            let edgeId;
            if (existingEdge.rows.length) {
              edgeId = existingEdge.rows[0].id;
              if (existingEdge.rows[0].deleted_at) {
                await client.query('UPDATE edges SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false WHERE id = $1', [edgeId]);
              }
            } else {
              edgeId = (await client.query(
                'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1, $2, $3::integer[], $4, $5) RETURNING id',
                [parentConcept, conceptId, pathLiteral, attributeId, userId]
              )).rows[0].id;
            }
            counts.newQuestions++;
            await upsertMap(client, sourceId, 'question', q.id, { edge_id: edgeId, imported_text: q.text, imported_parent: q.parent });
            if (await applyTags(client, 'question', edgeId, q.tags, data.groupByKey, groupMeta, valueId, userId)) { /* part of creation; not counted */ }
            // Phase 75b: a new question gets the source's raised-by set.
            if (q.raisedBy) { pendingRaisedBy.push({ edgeId, qId: q.id, qText: q.text, sourceUrls: q.raisedBy.map((r) => r.url), sourceTitles: raisedByTitleMap(q.raisedBy), importedUrls: null, isNew: true }); }
            resolvedEdge.set(q.id, { edgeId, childId: conceptId, graphPath: targetPath, deleted: false });
            continue;
          }

          // ── Existing, live mapping: detect Orca edits ──
          const currentName = liveEdge.name;
          const currentParentExternal = liveEdge.parent_id === null
            ? null
            : (placementToExternal.get(`${liveEdge.parent_id}|${(liveEdge.graph_path || []).slice(0, -1).join(',')}`) ?? '__orca__');

          const renamedInOrca = currentName !== mapped.imported_text;
          const movedInOrca = (currentParentExternal === '__orca__')
            || ((currentParentExternal) !== (mapped.imported_parent === null ? null : mapped.imported_parent));

          if (renamedInOrca || movedInOrca) {
            lists.conflicts.push({ id: q.id, text: q.text, reason: renamedInOrca ? 'renamed in Orca since the last import' : 'moved in Orca since the last import' });
            // The edge still exists, so children may still attach to it.
            resolvedEdge.set(q.id, { edgeId: liveEdge.id, childId: liveEdge.child_id, graphPath: liveEdge.graph_path || [], deleted: false });
            continue;
          }

          // Untouched in Orca → apply source changes.
          let curEdge = liveEdge;

          // Text change → rename the concept (same path as POST /concepts/:id/rename).
          if (q.text !== mapped.imported_text) {
            const legal = await client.query('SELECT legal_hold FROM concepts WHERE id = $1', [curEdge.child_id]);
            if (legal.rows[0] && legal.rows[0].legal_hold) {
              lists.conflicts.push({ id: q.id, text: q.text, reason: 'the question is held for legal reasons' });
            } else if (q.text.toLowerCase() !== currentName.toLowerCase() &&
              (await client.query('SELECT 1 FROM concepts WHERE community_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3', [communityId, q.text, curEdge.child_id])).rows.length) {
              lists.conflicts.push({ id: q.id, text: q.text, reason: 'another question in the community already has this name' });
            } else {
              await client.query('UPDATE concepts SET name = $1 WHERE id = $2', [q.text, curEdge.child_id]);
              counts.renamed++;
              await upsertMap(client, sourceId, 'question', q.id, { imported_text: q.text });
            }
          }

          // Parent change → move (Phase 73 path rewrite).
          if ((q.parent === null ? null : q.parent) !== (mapped.imported_parent === null ? null : mapped.imported_parent)) {
            let newFullPath; let ok = true; let reason = '';
            if (q.parent === null) newFullPath = [];
            else {
              const pe = resolvedEdge.get(q.parent);
              if (!pe || pe.deleted) { ok = false; reason = 'its new parent is unavailable in Orca'; }
              else newFullPath = [...pe.graphPath, pe.childId];
            }
            if (ok) {
              const held = await client.query('SELECT 1 FROM edges WHERE id = $1 AND legal_hold = true', [curEdge.id]);
              if (held.rows.length) { ok = false; reason = 'the question is held for legal reasons'; }
            }
            if (!ok) {
              lists.conflicts.push({ id: q.id, text: q.text, reason });
            } else {
              const mv = await moveEdge(client, { id: curEdge.id, child_id: curEdge.child_id, graph_path: curEdge.graph_path || [] }, newFullPath);
              if (!mv.ok) {
                lists.conflicts.push({ id: q.id, text: q.text, reason: mv.reason });
              } else {
                counts.moved++;
                await upsertMap(client, sourceId, 'question', q.id, { imported_parent: q.parent });
                // The move rewrote this edge and its mapped descendants; refresh all
                // live / placement / resolvedEdge state so later questions and
                // answers attach to the new locations.
                await refreshMappedEdges();
                const fresh = liveEdgeById.get(curEdge.id);
                if (fresh) curEdge = { ...curEdge, graph_path: fresh.graph_path };
              }
            }
          }

          // Tags.
          if (await applyTags(client, 'question', curEdge.id, q.tags, data.groupByKey, groupMeta, valueId, userId)) counts.tagsChanged++;

          // Phase 75b: raised-by (deferred apply). Owner edits are detected in the
          // deferred pass against imported_raised_by.
          if (q.raisedBy) {
            pendingRaisedBy.push({ edgeId: curEdge.id, qId: q.id, qText: q.text, sourceUrls: q.raisedBy.map((r) => r.url), sourceTitles: raisedByTitleMap(q.raisedBy), importedUrls: mapped.imported_raised_by || null, isNew: false });
          }

          resolvedEdge.set(q.id, { edgeId: curEdge.id, childId: curEdge.child_id, graphPath: curEdge.graph_path || [], deleted: false });
        }

        // ── Answers ──
        // Live link rows for mapped answers.
        const mappedLinkIds = mapRows.filter((r) => r.kind === 'answer' && r.link_id).map((r) => r.link_id);
        const liveLinkById = new Map();
        if (mappedLinkIds.length) {
          const ll = await client.query(
            `SELECT id, edge_id, url, title, comment, to_char(published_on, 'YYYY-MM-DD') AS published_on, publisher, legal_hold
               FROM concept_links WHERE id = ANY($1::int[])`,
            [mappedLinkIds]
          );
          for (const r of ll.rows) liveLinkById.set(r.id, r);
        }

        // Pass 1: classify + collect URLs to Safe-Browsing-check.
        const toCreate = []; const toEdit = []; const toTagOnly = [];
        const urlsToCheck = [];
        for (const a of data.aById.values()) {
          const qEdge = resolvedEdge.get(a.question);
          if (!qEdge || qEdge.deleted) {
            lists.conflicts.push({ id: a.id, text: a.title, reason: 'its question is unavailable in Orca' });
            continue;
          }
          const mapped = map.get(`answer:${a.id}`);
          const srcHash = answerHash({ url: a.url, title: a.title, date: a.date, comment: a.comment });
          if (!mapped || !mapped.link_id) {
            toCreate.push({ a, edgeId: qEdge.edgeId, srcHash });
            urlsToCheck.push(a.url);
            continue;
          }
          const live = liveLinkById.get(mapped.link_id);
          if (!live) {
            lists.conflicts.push({ id: a.id, text: a.title, reason: 'deleted in Orca since the last import' });
            continue;
          }
          const liveHash = answerHash({ url: live.url, title: live.title, date: live.published_on, comment: live.comment });
          if (liveHash !== mapped.imported_hash) {
            lists.conflicts.push({ id: a.id, text: a.title, reason: 'edited in Orca since the last import' });
            continue;
          }
          if (live.legal_hold) {
            // Can't edit, but tags may still be set below only if unchanged; treat as conflict if a change is needed.
            if (srcHash !== mapped.imported_hash) { lists.conflicts.push({ id: a.id, text: a.title, reason: 'the answer is held for legal reasons' }); continue; }
          }
          if (srcHash !== mapped.imported_hash) {
            toEdit.push({ a, live, linkId: mapped.link_id, srcHash });
            if (trimmed(a.url) !== live.url) urlsToCheck.push(a.url);
          } else {
            toTagOnly.push({ a, linkId: mapped.link_id });
          }
        }

        // One batched Safe Browsing check for all new / changed-URL answers AND
        // every raised-by URL (Phase 75b — they ride the same batch).
        for (const p of pendingRaisedBy) for (const u of p.sourceUrls) urlsToCheck.push(u);
        const unsafe = await safeBrowsing.checkUrls(urlsToCheck);

        // Pass 2: apply.
        for (const { a, edgeId, srcHash } of toCreate) {
          if (unsafe.has(a.url)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: a.id, url: a.url, reason: 'flagged by Google Safe Browsing' }); continue; }
          const ins = await client.query(
            `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [edgeId, a.url, a.title, a.comment, a.date, a.publisher, userId]
          );
          const linkId = ins.rows[0].id;
          counts.newAnswers++;
          await upsertMap(client, sourceId, 'answer', a.id, { link_id: linkId, imported_hash: srcHash, imported_parent: a.question });
          await applyTags(client, 'answer', linkId, a.tags, data.groupByKey, groupMeta, valueId, userId);
        }
        for (const { a, live, linkId, srcHash } of toEdit) {
          if (trimmed(a.url) !== live.url && unsafe.has(a.url)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: a.id, url: a.url, reason: 'flagged by Google Safe Browsing' }); continue; }
          await client.query(
            `UPDATE concept_links SET url = $2, title = $3, comment = $4, published_on = $5, publisher = $6, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [linkId, a.url, a.title, a.comment, a.date, a.publisher != null ? a.publisher : live.publisher]
          );
          counts.answersChanged++;
          await upsertMap(client, sourceId, 'answer', a.id, { imported_hash: srcHash, imported_parent: a.question });
          if (await applyTags(client, 'answer', linkId, a.tags, data.groupByKey, groupMeta, valueId, userId)) counts.tagsChanged++;
        }
        for (const { a, linkId } of toTagOnly) {
          if (await applyTags(client, 'answer', linkId, a.tags, data.groupByKey, groupMeta, valueId, userId)) counts.tagsChanged++;
        }

        // ── Raised-by (Phase 75b, deferred so its URLs join the one SB batch) ──
        // Re-import rule: apply the source's set when Orca's current set equals
        // imported_raised_by (not owner-edited); otherwise skip and list a conflict.
        // Unsafe URLs are dropped and listed. New questions always apply.
        for (const p of pendingRaisedBy) {
          const safeUrls = [];
          for (const u of p.sourceUrls) {
            if (unsafe.has(u)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: p.qId, url: u, reason: 'flagged by Google Safe Browsing' }); }
            else if (!safeUrls.includes(u)) safeUrls.push(u);
          }
          const sourceSorted = [...safeUrls].sort();

          const curRows = (await client.query('SELECT btrim(url) AS url FROM edge_raised_by WHERE edge_id = $1', [p.edgeId])).rows.map((r) => r.url);
          const curSorted = [...new Set(curRows)].sort();

          if (!p.isNew) {
            const importedSorted = Array.isArray(p.importedUrls) ? [...p.importedUrls].map(String).sort() : [];
            if (!arraysEqual(curSorted, importedSorted)) {
              lists.conflicts.push({ id: p.qId, text: p.qText, reason: 'raised-by edited in Orca since the last import' });
              continue;
            }
          }

          if (!arraysEqual(curSorted, sourceSorted)) {
            await client.query('DELETE FROM edge_raised_by WHERE edge_id = $1', [p.edgeId]);
            for (const u of safeUrls) {
              // Phase 76: title = the item's own title if given, else a same-URL
              // answer title from the file, else null.
              const title = (p.sourceTitles && p.sourceTitles.get(u)) || fileAnswerTitleByUrl.get(u) || null;
              await client.query(
                `INSERT INTO edge_raised_by (edge_id, url, title, added_by) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (edge_id, url) DO NOTHING`,
                [p.edgeId, u, title, userId]
              );
            }
            counts.raisedByChanged++;
          }
          // Record what the import set (the safe source set), so the next import can
          // tell a later source change from an owner edit.
          await upsertMap(client, sourceId, 'question', p.qId, { imported_raised_by: JSON.stringify(sourceSorted) });
        }

        // ── No longer in the source ──
        // One shared delete batch id for every removal this run.
        const removalBatch = (await client.query('SELECT gen_random_uuid() AS id')).rows[0].id;
        for (const r of mapRows) {
          if (r.kind === 'question') {
            if (data.qById.has(r.external_id)) continue;
            const liveEdge = r.edge_id ? liveEdgeById.get(r.edge_id) : null;
            const text = liveEdge ? liveEdge.name : r.imported_text;
            let removed = false;
            if (removeSet.has(r.external_id) && liveEdge && !liveEdge.deleted_at) {
              const fullPath = [...(liveEdge.graph_path || []), liveEdge.child_id];
              const n = fullPath.length;
              const literal = '{' + fullPath.join(',') + '}';
              const pred = '(e.id = $1 OR e.graph_path[1:$2] = $3::integer[])';
              const held = await client.query(`SELECT 1 FROM edges e WHERE ${pred} AND e.legal_hold = true LIMIT 1`, [liveEdge.id, n, literal]);
              const heldLink = await client.query(`SELECT 1 FROM concept_links cl JOIN edges e ON e.id = cl.edge_id WHERE ${pred} AND cl.legal_hold = true LIMIT 1`, [liveEdge.id, n, literal]);
              if (held.rows.length || heldLink.rows.length) {
                lists.warnings.push(`Could not remove "${text}": it (or part of its subtree) is held for legal reasons.`);
              } else {
                await client.query(
                  `UPDATE edges e SET deleted_at = CURRENT_TIMESTAMP, deleted_by = $4, delete_batch_id = $5, is_hidden = true
                    WHERE ${pred} AND e.deleted_at IS NULL`,
                  [liveEdge.id, n, literal, userId, removalBatch]
                );
                await client.query('DELETE FROM import_map WHERE source_id = $1 AND kind = $2 AND external_id = $3', [sourceId, 'question', r.external_id]);
                removed = true;
              }
            }
            lists.notInSource.push({ id: r.external_id, kind: 'question', text, reason: 'No longer in the source', removed });
          } else if (r.kind === 'answer') {
            if (data.aById.has(r.external_id)) continue;
            const live = r.link_id ? liveLinkById.get(r.link_id) : null;
            const text = live ? live.title : r.imported_text;
            let removed = false;
            if (removeSet.has(r.external_id) && live) {
              if (live.legal_hold) {
                lists.warnings.push(`Could not remove answer "${text}": it is held for legal reasons.`);
              } else {
                await client.query('DELETE FROM concept_links WHERE id = $1 AND legal_hold = false', [r.link_id]);
                await client.query('DELETE FROM import_map WHERE source_id = $1 AND kind = $2 AND external_id = $3', [sourceId, 'answer', r.external_id]);
                removed = true;
              }
            }
            lists.notInSource.push({ id: r.external_id, kind: 'answer', text, reason: 'No longer in the source', removed });
          }
        }

        counts.conflicts = lists.conflicts.length;
        counts.notInSource = lists.notInSource.length;

        let runId = null;
        if (!dryRun) {
          const runIns = await client.query(
            'INSERT INTO import_runs (source_id, user_id, file_sha256, counts) VALUES ($1, $2, $3, $4) RETURNING id, created_at',
            [sourceId, userId, fileSha, JSON.stringify(counts)]
          );
          runId = runIns.rows[0].id;
          await client.query('COMMIT');
          return res.json({ dryRun: false, runId, createdAt: runIns.rows[0].created_at, counts, lists, lastImport });
        }

        await client.query('ROLLBACK');
        return res.json({ dryRun: true, counts, lists, lastImport });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error importing graph:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = importController;
