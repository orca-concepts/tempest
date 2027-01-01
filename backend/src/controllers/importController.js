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
const changeHistory = require('../utils/changeHistory');
const importLinks = require('../utils/importLinks');
const { storeSentences } = require('../utils/importSentences');
const communityChoices = require('../utils/communityChoices');
const { answerHash } = require('../utils/answerHash');
const { loadPlacements } = require('../utils/ownerEdits');

const { applyPathRewrite } = conceptsController._restructure;

// Phase 85a: the link/approach/code_url kinds a file may carry "in full" via the
// top-level `provides` array. `cause` is NOT one of these — it is stored on change
// events like `reason`, never gated by `provides`.
// Phase 85e: `where` (source_location) joins the list — like code_url, a listed kind
// makes the file the whole truth for it.
// Phase 91: `sentences` — the AI-written sentences above the sections of "What changed".
const KNOWN_PROVIDES = ['drawn_from', 'names', 'bears_on', 'code_url', 'approaches', 'where', 'sentences'];
const SENTENCE_SECTIONS = ['disagreements', 'new_angles', 'first_answers', 'new_questions'];
const MAX_SENTENCES = 400;
const SENTENCE_MAX = 400;

// Phase 78a: the file's tags object → ordered [{ group, value }] labels for the
// given side, from the already-validated groupByKey. Used to fold a new item's tags
// into its `added` event (Rule 7), with no DB read.
function fileTagsToLabels(tags, side, groupByKey) {
  const out = [];
  if (!tags) return out;
  for (const gkey of Object.keys(tags)) {
    const g = groupByKey.get(gkey);
    if (!g) continue;
    if (g.appliesTo !== 'both' && g.appliesTo !== side) continue;
    let vks = tags[gkey] || [];
    if (!g.multi && vks.length > 1) vks = vks.slice(0, 1);
    for (const vk of vks) {
      const label = g.values.get(trimmed(vk));
      if (label) out.push({ group: g.name, value: label });
    }
  }
  return out;
}

const TEXT_MAX = 255;
const URL_MAX = 2048;
const TITLE_MAX = 255;
const PUBLISHER_MAX = 200;
const MAX_GROUPS = 20;
const MAX_VALUES_PER_GROUP = 30;
const MAX_EDGE_ID = 2147483647; // edges.id is an INTEGER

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

  // Phase 85a: `provides` — which of the new link/approach/code kinds the file carries
  // in full. A listed kind is replaced wholesale on import; a kind not listed is left
  // untouched. An unknown name is a warning, not an error (surfaced in importGraph).
  const provides = new Set();
  const providesWarnings = [];
  if (file.provides !== undefined && file.provides !== null) {
    if (!Array.isArray(file.provides)) add(null, null, 'provides must be an array.');
    else for (const p of file.provides) {
      const name = trimmed(p);
      if (KNOWN_PROVIDES.includes(name)) provides.add(name);
      else providesWarnings.push(`Ignored an unknown "provides" entry "${name}".`);
    }
  }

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
  const orcaNumbers = new Map(); // Phase 90b: edge id → the question that carries it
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
      // Phase 82a: optional `reason` (why this question is where it is — why it was
      // added if it groups others, else why it was moved there) 1–300 chars after
      // trimming; and optional `new_angle` { parent, text } — a side of an existing
      // question this one opens (parent must be another question in the file; text
      // 1–200 chars). Both are validated here; parent existence is checked in the
      // post-loop pass alongside `parent`.
      let reason = null;
      if (q.reason !== undefined && q.reason !== null) {
        if (typeof q.reason !== 'string') add(id, text, `Question "${id}" reason must be a string.`);
        else {
          const rt = q.reason.trim();
          if (rt.length < 1 || rt.length > 300) add(id, text, `Question "${id}" reason must be 1–300 characters.`);
          else reason = rt;
        }
      }
      let newAngle = null;
      if (q.new_angle !== undefined && q.new_angle !== null) {
        const na = q.new_angle;
        if (typeof na !== 'object' || Array.isArray(na)) {
          add(id, text, `Question "${id}" new_angle must be an object { parent, text }.`);
        } else {
          const parentRef = na.parent == null ? null : trimmed(na.parent);
          const naText = typeof na.text === 'string' ? na.text.trim() : '';
          if (!parentRef) add(id, text, `Question "${id}" new_angle is missing its parent.`);
          if (naText.length < 1 || naText.length > 200) add(id, text, `Question "${id}" new_angle text must be 1–200 characters.`);
          if (parentRef && naText.length >= 1 && naText.length <= 200) newAngle = { parent: parentRef, text: naText };
        }
      }
      // Phase 85a: cause (new_work / tidy_up), always applied (not gated by provides).
      let cause = null;
      if (q.cause !== undefined && q.cause !== null) {
        const c = trimmed(q.cause);
        if (!['new_work', 'tidy_up'].includes(c)) add(id, text, `Question "${id}" cause must be "new_work" or "tidy_up".`);
        else cause = c;
      }
      // Phase 85a: drawn_from — 1–20 ids of OTHER questions in the file (refs checked
      // in the post-loop once qById is complete). Absent → null (not managed).
      let drawnFrom = null;
      if (q.drawn_from !== undefined && q.drawn_from !== null) {
        if (!Array.isArray(q.drawn_from) || q.drawn_from.length < 1 || q.drawn_from.length > 20) {
          add(id, text, `Question "${id}" drawn_from must be an array of 1–20 question ids.`);
        } else {
          drawnFrom = q.drawn_from.map((x) => trimmed(x));
        }
      }
      // Phase 90b: orca — the edge id of a question that a person added here and the tool
      // took up. Connected by this number below, so that it does not come in twice.
      let orca = null;
      if (q.orca !== undefined && q.orca !== null) {
        if (!Number.isInteger(q.orca) || q.orca < 1 || q.orca > MAX_EDGE_ID) {
          add(id, text, `Question "${id}" orca must be a whole number from 1 to ${MAX_EDGE_ID}.`);
        } else if (orcaNumbers.has(q.orca)) {
          add(id, text, `Question "${id}" has the same orca number (${q.orca}) as question "${orcaNumbers.get(q.orca)}".`);
        } else {
          orca = q.orca;
          orcaNumbers.set(orca, id);
        }
      }
      qById.set(id, { id, orca, text, parent, tags: q.tags || null, raisedBy, reason, newAngle, cause, drawnFrom, approachesRaw: q.approaches, approaches: null });
    }
    // parent existence + cycles
    for (const q of qById.values()) {
      if (q.parent !== null && !qById.has(q.parent)) add(q.id, q.text, `Question "${q.id}" has a missing parent "${q.parent}".`);
      // Phase 82a: a new_angle's parent must be ANOTHER question in the file.
      if (q.newAngle) {
        if (!qById.has(q.newAngle.parent)) add(q.id, q.text, `Question "${q.id}" new_angle references a missing question "${q.newAngle.parent}".`);
        else if (q.newAngle.parent === q.id) add(q.id, q.text, `Question "${q.id}" new_angle parent cannot be itself.`);
      }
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

    // Phase 85a: drawn_from refs (ids must be other questions in the file) and the
    // approaches object (kind, choice, 2–8 items, each item's questions must be
    // sub-questions of this question in the file). Normalized into q.approaches.
    for (const q of qById.values()) {
      if (q.drawnFrom) {
        const seen = new Set();
        for (const t of q.drawnFrom) {
          if (!t) add(q.id, q.text, `Question "${q.id}" has an empty drawn_from id.`);
          else if (!qById.has(t)) add(q.id, q.text, `Question "${q.id}" drawn_from references a missing question "${t}".`);
          else if (t === q.id) add(q.id, q.text, `Question "${q.id}" drawn_from cannot reference itself.`);
          else if (seen.has(t)) add(q.id, q.text, `Question "${q.id}" has a duplicate drawn_from id "${t}".`);
          seen.add(t);
        }
      }
      if (q.approachesRaw !== undefined && q.approachesRaw !== null) {
        const ap = q.approachesRaw;
        if (typeof ap !== 'object' || Array.isArray(ap)) { add(q.id, q.text, `Question "${q.id}" approaches must be an object.`); continue; }
        const kind = trimmed(ap.kind);
        if (!['approaches', 'positions'].includes(kind)) add(q.id, q.text, `Question "${q.id}" approaches.kind must be "approaches" or "positions".`);
        const choice = typeof ap.choice === 'string' ? ap.choice.trim() : '';
        if (choice.length < 1 || choice.length > 160) add(q.id, q.text, `Question "${q.id}" approaches.choice must be 1–160 characters.`);
        const items = Array.isArray(ap.items) ? ap.items : null;
        if (!items || items.length < 2 || items.length > 8) { add(q.id, q.text, `Question "${q.id}" approaches must have 2–8 items.`); continue; }
        const itemIds = new Set();
        const normItems = [];
        for (const it of items) {
          const iid = trimmed(it && it.id);
          if (!iid || iid.length > 20) { add(q.id, q.text, `Question "${q.id}" has an approach with an invalid id (1–20 characters).`); continue; }
          if (itemIds.has(iid)) { add(q.id, q.text, `Question "${q.id}" has a duplicate approach id "${iid}".`); continue; }
          itemIds.add(iid);
          const nm = trimmed(it.name);
          if (nm.length < 1 || nm.length > 50) add(q.id, q.text, `Question "${q.id}" approach "${iid}" name must be 1–50 characters.`);
          const desc = it.description == null ? '' : trimmed(it.description);
          if (desc.length < 1 || desc.length > 160) add(q.id, q.text, `Question "${q.id}" approach "${iid}" description must be 1–160 characters.`);
          const qs = Array.isArray(it.questions) ? it.questions.map((x) => trimmed(x)) : null;
          if (!qs || qs.length < 1) add(q.id, q.text, `Question "${q.id}" approach "${iid}" needs at least one question.`);
          else for (const cq of qs) {
            if (!qById.has(cq)) add(q.id, q.text, `Question "${q.id}" approach "${iid}" lists a missing question "${cq}".`);
            else if (qById.get(cq).parent !== q.id) add(q.id, q.text, `Question "${q.id}" approach "${iid}" lists "${cq}", which is not its sub-question.`);
          }
          normItems.push({ id: iid, name: nm, description: desc, questions: qs || [] });
        }
        q.approaches = { kind, choice, items: normItems };
      }
    }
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
    // Phase 85a: code_url (the authors' own repository) — http(s), ≤ 2048.
    let codeUrl = null;
    if (a.code_url !== undefined && a.code_url !== null) {
      const u = trimmed(a.code_url);
      if (!/^https?:\/\/.+/i.test(u)) add(id, title, `Answer "${id}" code_url must be an http(s) URL.`);
      else if (u.length > URL_MAX) add(id, title, `Answer "${id}" code_url is too long (max ${URL_MAX}).`);
      else codeUrl = u;
    }
    // Phase 85e: where (source_location) — plain text, 1–200 chars after trimming,
    // line breaks collapsed to spaces. Not an address, so no Safe Browsing check.
    let sourceLocation = null;
    if (a.where !== undefined && a.where !== null) {
      if (typeof a.where !== 'string') add(id, title, `Answer "${id}" where must be a string.`);
      else {
        const w = a.where.replace(/[\r\n]+/g, ' ').trim();
        if (w.length < 1 || w.length > 200) add(id, title, `Answer "${id}" where must be 1–200 characters.`);
        else sourceLocation = w;
      }
    }
    // Phase 85a: names — 1–5 of { kind disputes/replicates, text 1–400, url?, title? }.
    let names = null;
    if (a.names !== undefined && a.names !== null) {
      if (!Array.isArray(a.names) || a.names.length < 1 || a.names.length > 5) {
        add(id, title, `Answer "${id}" names must be an array of 1–5 items.`);
      } else {
        names = [];
        for (const it of a.names) {
          if (!it || typeof it !== 'object' || Array.isArray(it)) { add(id, title, `Answer "${id}" has an invalid names item.`); continue; }
          const k = trimmed(it.kind);
          if (!['disputes', 'replicates'].includes(k)) { add(id, title, `Answer "${id}" names.kind must be "disputes" or "replicates".`); continue; }
          const t = typeof it.text === 'string' ? it.text.trim() : '';
          if (t.length < 1 || t.length > 400) { add(id, title, `Answer "${id}" names.text must be 1–400 characters.`); continue; }
          let u = null;
          if (it.url !== undefined && it.url !== null) {
            const uu = trimmed(it.url);
            if (!/^https?:\/\/.+/i.test(uu) || uu.length > URL_MAX) { add(id, title, `Answer "${id}" names.url must be an http(s) URL (max ${URL_MAX}).`); continue; }
            u = uu;
          }
          let ttl = null;
          if (it.title !== undefined && it.title !== null) {
            const tt = trimmed(it.title);
            if (tt.length < 1 || tt.length > TITLE_MAX) { add(id, title, `Answer "${id}" names.title must be 1–${TITLE_MAX} characters.`); continue; }
            ttl = tt;
          }
          names.push({ kind: k, text: t, url: u, title: ttl });
        }
      }
    }
    aById.set(id, {
      id, question: q, url, title, date,
      comment: normComment(a.comment),
      publisher: publisher || null,
      tags: a.tags || null,
      codeUrl, sourceLocation, names, bearsOnRaw: a.bears_on, bearsOn: null,
    });
    checkTags({ id, text: title }, a.tags, 'answer');
  }

  // Phase 85a: bears_on refs (the referenced `answer` must be another answer in the
  // file). Normalized into a.bearsOn.
  for (const a of aById.values()) {
    if (a.bearsOnRaw === undefined || a.bearsOnRaw === null) continue;
    if (!Array.isArray(a.bearsOnRaw) || a.bearsOnRaw.length < 1 || a.bearsOnRaw.length > 20) {
      add(a.id, a.title, `Answer "${a.id}" bears_on must be an array of 1–20 items.`);
      continue;
    }
    const out = [];
    const seen = new Set();
    for (const it of a.bearsOnRaw) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) { add(a.id, a.title, `Answer "${a.id}" has an invalid bears_on item.`); continue; }
      const ref = trimmed(it.answer);
      if (!ref || !aById.has(ref)) { add(a.id, a.title, `Answer "${a.id}" bears_on references a missing answer "${ref}".`); continue; }
      if (ref === a.id) { add(a.id, a.title, `Answer "${a.id}" bears_on cannot reference itself.`); continue; }
      const k = trimmed(it.kind);
      if (!['qualifies', 'scope_gap'].includes(k)) { add(a.id, a.title, `Answer "${a.id}" bears_on.kind must be "qualifies" or "scope_gap".`); continue; }
      const t = typeof it.text === 'string' ? it.text.trim() : '';
      if (t.length < 1 || t.length > 400) { add(a.id, a.title, `Answer "${a.id}" bears_on.text must be 1–400 characters.`); continue; }
      if (seen.has(ref)) { add(a.id, a.title, `Answer "${a.id}" has a duplicate bears_on answer "${ref}".`); continue; }
      seen.add(ref);
      out.push({ answer: ref, kind: k, text: t });
    }
    a.bearsOn = out;
  }

  // Phase 91: sentences — at most 400 of { section, text 1–400, questions: 1–3 different
  // question ids in the file }.
  const sentences = [];
  if (file.sentences !== undefined && file.sentences !== null) {
    if (!Array.isArray(file.sentences)) add(null, null, 'sentences must be an array.');
    else {
      if (file.sentences.length > MAX_SENTENCES) add(null, null, `At most ${MAX_SENTENCES} sentences are allowed (got ${file.sentences.length}).`);
      file.sentences.forEach((s, i) => {
        const label = `Sentence ${i + 1}`;
        if (!s || typeof s !== 'object' || Array.isArray(s)) { add(null, null, `${label} must be an object { section, text, questions }.`); return; }
        const text = typeof s.text === 'string' ? s.text.trim() : '';
        if (!SENTENCE_SECTIONS.includes(s.section)) add(null, text, `${label} section must be one of ${SENTENCE_SECTIONS.join(', ')}.`);
        if (text.length < 1 || text.length > SENTENCE_MAX) add(null, text, `${label} text must be 1–${SENTENCE_MAX} characters.`);
        if (!Array.isArray(s.questions) || s.questions.length < 1 || s.questions.length > 3) {
          add(null, text, `${label} questions must be an array of 1–3 question ids.`);
          return;
        }
        const ids = s.questions.map((x) => trimmed(x));
        if (new Set(ids).size !== ids.length) add(null, text, `${label} cites the same question twice.`);
        for (const id of new Set(ids)) if (!qById.has(id)) add(null, text, `${label} cites a missing question "${id}".`);
        sentences.push({ section: s.section, text, questions: ids });
      });
    }
  }

  if (removeIds != null && !Array.isArray(removeIds)) {
    add(null, null, 'removeIds must be an array of ids.');
  }

  return {
    errors,
    data: { sourceKey, source, qById, aById, groupByKey, provides, providesWarnings, sentences },
  };
}

// ── Apply helpers ──────────────────────────────────────────────────────────

// Phase 78a: a tag group's definition { group, appliesTo, multi, values } read on
// the client (matches tagsController.groupDef) for tag_definitions_changed events.
async function groupDefIn(client, gid) {
  const g = (await client.query('SELECT name, applies_to, multi FROM tag_groups WHERE id = $1', [gid])).rows[0];
  if (!g) return null;
  const vs = (await client.query('SELECT label FROM tag_values WHERE group_id = $1 ORDER BY position, id', [gid])).rows.map((r) => r.label);
  return { group: g.name, appliesTo: g.applies_to, multi: g.multi, values: vs };
}

// Resolve (and record) the tag groups/values declared in the file. Creates by key
// when missing, reusing an existing same-name group/value (keeping owner names).
// Fix #3 (rule 9): records one tag_definitions_changed per group it creates or
// extends (adds a value to), on the import batch `rec`.
// Returns { groupMeta: Map(key→{gid, appliesTo, multi}), valueId: Map(`gkey:vkey`→vid), warnings }.
async function resolveTags(client, sourceId, communityId, groupByKey, userId, map, rec) {
  const groupMeta = new Map();
  const valueId = new Map();
  const warnings = [];

  let groupCount = (await client.query('SELECT COUNT(*)::int AS c FROM tag_groups WHERE community_id = $1', [communityId])).rows[0].c;

  for (const g of groupByKey.values()) {
    const mapped = map.get(`tag_group:${g.key}`);
    let gid = null;
    let createdGroup = false;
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
        createdGroup = true;
        groupCount++;
        groupMeta.set(g.key, { gid, appliesTo: g.appliesTo, multi: g.multi });
      }
      await upsertMap(client, sourceId, 'tag_group', g.key, { tag_group_id: gid });
    }

    // The group's definition before this import added any values (null if created now).
    const beforeDef = createdGroup ? null : await groupDefIn(client, gid);
    let extended = false;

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
          extended = true;
        }
        await upsertMap(client, sourceId, 'tag_value', vmapKey, { tag_value_id: vid });
      }
      valueId.set(vmapKey, vid);
    }

    // Rule 9: one tag_definitions_changed per group created or extended this import.
    if (rec && (createdGroup || extended)) {
      rec.add({ kind: 'tag_definitions_changed', before: beforeDef, after: await groupDefIn(client, gid) });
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
  // Phase 78a: report the move for change history. affectedEdgeIds = the moved
  // subtree's descendant edges (not the question's own edge), excluding any that were
  // already soft-deleted before this move (fix #7 — the path rewrite above still moves
  // them via movedRows). Paths are the full root-to-this paths (graph_path || child_id).
  return {
    ok: true,
    affectedEdgeIds: movedRows.filter((r) => r.id !== edge.id && !r.deleted_at).map((r) => r.id),
    oldPath: fullOld,
    newPath: [...Gnew, C],
  };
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

      // Phase 87a: a standalone orca-choices/1 file updates only the "How this graph
      // is made" page — it changes nothing in the graph. Recognized before
      // validateFile (which is for orca-import/1) and handled on its own.
      if (file && typeof file === 'object' && !Array.isArray(file) && file.format === 'orca-choices/1') {
        return importController._importChoicesFile(req, res, { communityId, file, dryRun });
      }

      // Validate the whole file first; no changes on any error.
      const { errors, data } = validateFile(file, removeIds);
      // Phase 87a: an orca-import/1 file may carry an optional top-level `choices_sheet`
      // (the same block as orca-choices/1, without format/source). Validate it with the
      // file so a mistake there refuses the whole import, and apply it in the same
      // transaction as the graph.
      let choicesData = null;
      if (file && file.choices_sheet !== undefined && file.choices_sheet !== null) {
        const cv = communityChoices.validateChoicesBlock(file.choices_sheet);
        if (cv.errors.length) for (const e of cv.errors) errors.push({ id: e.key, text: null, reason: e.reason });
        else choicesData = cv.data;
      }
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
      let lastRunRow = null;
      const existingSource = await pool.query('SELECT id FROM import_sources WHERE community_id = $1 AND source_key = $2', [communityId, data.sourceKey]);
      if (existingSource.rows.length > 0) {
        const lr = await pool.query('SELECT created_at, counts, export_id, update_number, file_sha256 FROM import_runs WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1', [existingSource.rows[0].id]);
        if (lr.rows.length > 0) { lastRunRow = lr.rows[0]; lastImport = { createdAt: lr.rows[0].created_at, counts: lr.rows[0].counts }; }
      }

      const counts = {
        newQuestions: 0, newAnswers: 0, renamed: 0, moved: 0, answersChanged: 0,
        tagsChanged: 0, raisedByChanged: 0, reasonsFilled: 0, conflicts: 0, notInSource: 0, unsafeUrls: 0,
        // Phase 85a
        versionsKept: 0, drawnFrom: 0, named: 0, bearsOn: 0, codeLinks: 0, questionsWithApproaches: 0, linksLeftOut: 0,
        // Phase 85e
        sourceLocations: 0,
      };
      const lists = { conflicts: [], notInSource: [], unsafeUrls: [], warnings: [], versionsKept: [], linksLeftOut: [], fileWarning: null };
      if (Array.isArray(file.warnings)) for (const w of file.warnings) if (typeof w === 'string') lists.warnings.push(w);

      // Phase 85a: which link/approach/code kinds the file manages in full.
      const provides = data.provides || new Set();
      for (const w of (data.providesWarnings || [])) lists.warnings.push(w);
      // One warning per kind that appears on items but is not listed in `provides`
      // (it is then ignored).
      {
        const present = { drawn_from: false, approaches: false, code_url: false, names: false, bears_on: false, where: false, sentences: data.sentences.length > 0 };
        for (const q of data.qById.values()) { if (q.drawnFrom) present.drawn_from = true; if (q.approaches) present.approaches = true; }
        for (const a of data.aById.values()) { if (a.codeUrl) present.code_url = true; if (a.sourceLocation) present.where = true; if (a.names && a.names.length) present.names = true; if (a.bearsOn && a.bearsOn.length) present.bears_on = true; }
        for (const k of KNOWN_PROVIDES) if (present[k] && !provides.has(k)) lists.warnings.push(`The file carries ${k} data but does not list it in "provides", so it was ignored.`);
      }

      // Phase 85a (fix 2): warn when this file is older than, or was not built from,
      // the last import of the same source. A warning never stops the import. Every
      // file is complete, so a jump of more than one update, or anything missing on
      // either side, gets no message.
      const src = data.source || {};
      const fileExportId = src.export_id ? String(src.export_id) : null;
      const filePrev = src.previous_export_id ? String(src.previous_export_id) : null;
      const fileNum = Number.isInteger(src.update_number) ? src.update_number : null;
      if (lastRunRow) {
        const lastExportId = lastRunRow.export_id || null;
        const lastNum = Number.isInteger(lastRunRow.update_number) ? lastRunRow.update_number : null;
        let dateStr = '';
        try { dateStr = new Date(lastRunRow.created_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }); } catch (_) { dateStr = ''; }
        if (fileExportId && lastExportId && fileExportId === lastExportId) {
          // The export id changes only when papers or questions do, so the same id can
          // come with other details (dates, tags, code links). Only the same content is
          // the same file.
          lists.fileWarning = lastRunRow.file_sha256 === fileSha
            ? 'This is the file you imported last.'
            : `This file has the same questions as your last import${dateStr ? `, on ${dateStr}` : ''}, but other details. That is fine if it was made after that import.`;
        } else if (fileNum != null && lastNum != null && (fileNum < lastNum || (fileNum === lastNum && fileExportId && lastExportId && fileExportId !== lastExportId))) {
          lists.fileWarning = `This file is older than your last import, or was made separately from it (update ${fileNum}; your last import was update ${lastNum}${dateStr ? `, on ${dateStr}` : ''}). It may undo newer changes.`;
        } else if (fileNum != null && lastNum != null && fileNum === lastNum + 1 && lastExportId && filePrev && filePrev !== lastExportId) {
          lists.fileWarning = 'This file was not built from your last import.';
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Phase 78a: one change-history batch for the whole import (source 'import').
        // importRunId is set at the end once the import_runs row exists; flushed just
        // before COMMIT on a real run. A dry run rolls back and never flushes.
        const rec = changeHistory.startBatch(client, { communityId, userId, source: 'import', action: 'import', importRunId: null });
        // Added events for new questions, kept by external id so the deferred
        // raised-by pass can fold a new question's raised-by into its added event
        // (Rule 7 — no separate raised_by event for a new item).
        const addedQEventByExt = new Map();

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

        // Resolve tag groups/values (create missing). Records one
        // tag_definitions_changed per group it creates or extends (rule 9).
        const { groupMeta, valueId, warnings: tagWarnings } = await resolveTags(client, sourceId, communityId, data.groupByKey, userId, map, rec);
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

        // Phase 90b: connect each question that a person added here, and that the tool
        // took up, by its number (`orca`), before anything is compared. From then on it
        // is treated like every question imported before: not new, and a person's wording,
        // place or removal since then is seen as such. A number from another community, or
        // one that another question of this source has, is ignored: that question is
        // matched by its text, as before.
        const toConnect = [...data.qById.values()].filter((q) => q.orca !== null && !map.has(`question:${q.id}`));
        if (toConnect.length) {
          const inCommunity = new Set((await client.query(
            `SELECT e.id FROM edges e JOIN concepts c ON c.id = e.child_id
              WHERE c.community_id = $1 AND e.id = ANY($2::int[])`,
            [communityId, toConnect.map((q) => q.orca)]
          )).rows.map((r) => r.id));
          let connected = 0;
          for (const q of toConnect) {
            if (!inCommunity.has(q.orca) || edgeToExternal.has(q.orca)) continue;
            const fields = { edge_id: q.orca, imported_text: q.text, imported_parent: q.parent };
            await upsertMap(client, sourceId, 'question', q.id, fields);
            map.set(`question:${q.id}`, { kind: 'question', external_id: q.id, imported_raised_by: null, ...fields });
            mappedQEdgeIds.push(q.orca);
            edgeToExternal.set(q.orca, q.id);
            connected++;
          }
          // Only when there are any, so that a file without the field gives the same answer as before.
          if (connected) counts.connected = connected;
        }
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
        // Phase 82a: external ids of questions this import wrote a
        // question_added/restored/moved event for (so the fill-in pass skips them), and
        // the new-angles to resolve to parent edge ids after every question is placed.
        const wroteQuestionEvent = new Set();
        const pendingAngles = [];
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
              // Deleted in Orca since the last import → never re-add. Fix 1: a conflict
              // only if the FILE also changed this question (wording or place); if the
              // file is unchanged (or there is no recorded version, e.g. a not-copied
              // row), it is "kept", not a conflict. A new question or answer beneath a
              // deleted question is handled by the new-question branch (parent
              // unavailable → conflict).
              const hasRecord = mapped.imported_text != null;
              const fileWordingChanged = hasRecord && q.text !== mapped.imported_text;
              const filePlaceChanged = hasRecord && ((q.parent === null ? null : q.parent) !== (mapped.imported_parent === null ? null : mapped.imported_parent));
              if (!hasRecord || (!fileWordingChanged && !filePlaceChanged)) {
                counts.versionsKept++;
                lists.versionsKept.push({ id: q.id, text: hasRecord ? mapped.imported_text : q.text, reason: 'deleted in Orca — kept' });
              } else {
                lists.conflicts.push({ id: q.id, text: q.text, reason: 'deleted in Orca since the last import' });
                // Record the file version so the next import sees "same / deleted" (kept).
                await upsertMap(client, sourceId, 'question', q.id, { imported_text: q.text, imported_parent: q.parent });
              }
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
            // 'created' = a brand-new edge; 'restored' = a soft-deleted edge brought
            // back; 'matched' = an edge already VISIBLE here (rule 8: nothing added).
            let edgeState;
            if (existingEdge.rows.length) {
              edgeId = existingEdge.rows[0].id;
              if (existingEdge.rows[0].deleted_at) {
                await client.query('UPDATE edges SET deleted_at = NULL, deleted_by = NULL, delete_batch_id = NULL, is_hidden = false WHERE id = $1', [edgeId]);
                edgeState = 'restored';
              } else {
                edgeState = 'matched';
              }
            } else {
              edgeId = (await client.query(
                'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1, $2, $3::integer[], $4, $5) RETURNING id',
                [parentConcept, conceptId, pathLiteral, attributeId, userId]
              )).rows[0].id;
              edgeState = 'created';
            }
            // counts are unchanged by Phase 78a (fix #4): a matched existing edge still
            // counts as newQuestions, as before.
            counts.newQuestions++;
            await upsertMap(client, sourceId, 'question', q.id, { edge_id: edgeId, imported_text: q.text, imported_parent: q.parent });
            const qPath = [...targetPath, conceptId]; // graph_path || child_id

            if (edgeState === 'created') {
              // Rule 7: a truly new question folds its tags (and, via the deferred
              // pass, raised-by) into its question_added event — no separate events.
              // Phase 82a: the created event stores `reason` and (resolved in a deferred
              // pass, since the angle's parent may come later in the file) `new_angle`.
              await applyTags(client, 'question', edgeId, q.tags, data.groupByKey, groupMeta, valueId, userId);
              const addedEvt = rec.add({
                kind: 'question_added', conceptId, edgeId, path: qPath, questionText: q.text,
                reason: q.reason || null, cause: q.cause || null,
                after: { text: q.text, tags: fileTagsToLabels(q.tags, 'question', data.groupByKey), raisedBy: [] },
              });
              addedQEventByExt.set(q.id, addedEvt);
              wroteQuestionEvent.add(q.id);
              if (q.newAngle) pendingAngles.push({ qId: q.id, parentExt: q.newAngle.parent, text: q.newAngle.text });
              if (q.raisedBy) pendingRaisedBy.push({ edgeId, qId: q.id, qText: q.text, conceptId, path: qPath, sourceUrls: q.raisedBy.map((r) => r.url), sourceTitles: raisedByTitleMap(q.raisedBy), mode: 'folded' });
            } else {
              // restored: record what it comes back with (tags, raised-by, answers).
              // matched (rule 8): no question event at all.
              if (edgeState === 'restored') {
                const payload = await changeHistory.restoredPayload(client, edgeId, conceptId);
                rec.add({ kind: 'question_restored', conceptId, edgeId, path: qPath, questionText: q.text, reason: q.reason || null, cause: q.cause || null, after: payload });
                wroteQuestionEvent.add(q.id);
              }
              // Any tag change the import makes is its own event (not folded).
              if (q.tags != null) {
                const beforeTags = await changeHistory.tagLabelsForEdge(client, edgeId);
                if (await applyTags(client, 'question', edgeId, q.tags, data.groupByKey, groupMeta, valueId, userId)) {
                  const afterTags = await changeHistory.tagLabelsForEdge(client, edgeId);
                  rec.add({ kind: 'question_tags_changed', conceptId, edgeId, path: qPath, questionText: q.text, before: { tags: beforeTags }, after: { tags: afterTags } });
                }
              }
              // Raised-by applies against the current list (no owner-edit reconcile —
              // there is no prior import mapping here) and is its own event.
              if (q.raisedBy) pendingRaisedBy.push({ edgeId, qId: q.id, qText: q.text, conceptId, path: qPath, sourceUrls: q.raisedBy.map((r) => r.url), sourceTitles: raisedByTitleMap(q.raisedBy), mode: 'apply' });
            }
            resolvedEdge.set(q.id, { edgeId, childId: conceptId, graphPath: targetPath, deleted: false });
            continue;
          }

          // ── Existing, live mapping: fix 1 — judge wording and place separately,
          // comparing three versions (what the last import set / the file now / Orca
          // now). A change is applied only when Orca is unchanged; an owner change is
          // kept (not a conflict) when the file is unchanged; a conflict (both changed
          // differently) keeps the owner's version. In every case the edge stays, so
          // tags, raised-by, links and approaches below still apply (Phase 85a). ──
          let curEdge = liveEdge;
          const currentName = liveEdge.name;
          const currentParentExternal = liveEdge.parent_id === null
            ? null
            : (placementToExternal.get(`${liveEdge.parent_id}|${(liveEdge.graph_path || []).slice(0, -1).join(',')}`) ?? '__orca__');

          const hasTextRecord = mapped.imported_text != null;
          const lastText = mapped.imported_text;
          const fileWordingChanged = hasTextRecord && q.text !== lastText;
          const orcaWordingChanged = hasTextRecord && currentName !== lastText;

          const fileParent = q.parent === null ? null : q.parent;
          const lastParent = mapped.imported_parent === null ? null : mapped.imported_parent;
          const orcaParent = currentParentExternal; // null | ext id | '__orca__'
          const filePlaceChanged = hasTextRecord && fileParent !== lastParent;
          const orcaPlaceChanged = hasTextRecord && ((orcaParent === '__orca__') || orcaParent !== lastParent);

          // ── Wording ──
          if (fileWordingChanged && !orcaWordingChanged) {
            // changed / same → apply the rename (same path as POST /concepts/:id/rename).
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
              // Phase 78a (fix #5): one question_reworded per VISIBLE placement (rule 6).
              const placements = await client.query(
                `SELECT id AS edge_id, graph_path, child_id FROM edges
                  WHERE child_id = $1 AND is_hidden = false AND deleted_at IS NULL`,
                [curEdge.child_id]
              );
              for (const pl of placements.rows) {
                rec.add({
                  kind: 'question_reworded', conceptId: curEdge.child_id, edgeId: pl.edge_id,
                  path: [...(pl.graph_path || []), pl.child_id], questionText: q.text,
                  before: { text: currentName }, after: { text: q.text },
                });
              }
            }
          } else if (fileWordingChanged && orcaWordingChanged) {
            // changed / changed. Record the file version so the NEXT import sees
            // "same / changed" (kept), not a repeat conflict.
            await upsertMap(client, sourceId, 'question', q.id, { imported_text: q.text });
            if (q.text !== currentName) lists.conflicts.push({ id: q.id, text: q.text, reason: 'renamed in Orca since the last import' });
            // else: changed to the same thing — agreed, nothing else.
          } else if (!fileWordingChanged && orcaWordingChanged) {
            // same / changed → kept, not a conflict. Leave the record unchanged.
            counts.versionsKept++;
            lists.versionsKept.push({ id: q.id, text: currentName, reason: 'renamed in Orca — kept' });
          }

          // ── Place ──
          if (filePlaceChanged && !orcaPlaceChanged) {
            // changed / same → apply the move (Phase 73 path rewrite).
            let newFullPath; let ok = true; let reason = '';
            if (fileParent === null) newFullPath = [];
            else {
              const pe = resolvedEdge.get(fileParent);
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
                rec.add({
                  kind: 'question_moved', conceptId: curEdge.child_id, edgeId: curEdge.id,
                  path: mv.newPath, questionText: q.text, reason: q.reason || null, cause: q.cause || null,
                  before: { path: mv.oldPath, affectedEdgeIds: mv.affectedEdgeIds }, after: { path: mv.newPath },
                });
                wroteQuestionEvent.add(q.id);
                // The move rewrote this edge and its mapped descendants; refresh.
                await refreshMappedEdges();
                const fresh = liveEdgeById.get(curEdge.id);
                if (fresh) curEdge = { ...curEdge, graph_path: fresh.graph_path, child_id: fresh.child_id };
              }
            }
          } else if (filePlaceChanged && orcaPlaceChanged) {
            // changed / changed. Record the file's parent so the next import sees kept.
            await upsertMap(client, sourceId, 'question', q.id, { imported_parent: q.parent });
            const agreed = orcaParent !== '__orca__' && fileParent === orcaParent;
            if (!agreed) lists.conflicts.push({ id: q.id, text: q.text, reason: 'moved in Orca since the last import' });
          } else if (!filePlaceChanged && orcaPlaceChanged) {
            // same / changed → kept.
            counts.versionsKept++;
            lists.versionsKept.push({ id: q.id, text: q.text, reason: 'moved in Orca — kept' });
          }

          // Tags / raised-by apply to the live edge in EVERY case above (applied, kept
          // or conflicted) — Phase 85a: a kept question still gets its tags, raised-by,
          // links and approaches.
          if (q.tags != null) {
            const beforeTags = await changeHistory.tagLabelsForEdge(client, curEdge.id);
            if (await applyTags(client, 'question', curEdge.id, q.tags, data.groupByKey, groupMeta, valueId, userId)) {
              counts.tagsChanged++;
              const afterTags = await changeHistory.tagLabelsForEdge(client, curEdge.id);
              rec.add({
                kind: 'question_tags_changed', conceptId: curEdge.child_id, edgeId: curEdge.id,
                path: [...(curEdge.graph_path || []), curEdge.child_id], questionText: q.text,
                before: { tags: beforeTags }, after: { tags: afterTags },
              });
            }
          }

          // Phase 75b: raised-by (deferred apply). Owner edits are detected in the
          // deferred pass against imported_raised_by.
          if (q.raisedBy) {
            pendingRaisedBy.push({ edgeId: curEdge.id, qId: q.id, qText: q.text, conceptId: curEdge.child_id, path: [...(curEdge.graph_path || []), curEdge.child_id], sourceUrls: q.raisedBy.map((r) => r.url), sourceTitles: raisedByTitleMap(q.raisedBy), importedUrls: mapped.imported_raised_by || null, mode: 'reconcile' });
          }

          resolvedEdge.set(q.id, { edgeId: curEdge.id, childId: curEdge.child_id, graphPath: curEdge.graph_path || [], deleted: false });
        }

        // Phase 82a: resolve each created question's new_angle now that every question
        // has an edge. The angle's parent may come later in the file, so this runs
        // after the loop. Store { parentEdgeId, text } on the question_added event; if
        // the parent is unavailable in Orca, store no angle.
        for (const pa of pendingAngles) {
          const evt = addedQEventByExt.get(pa.qId);
          if (!evt) continue;
          const pe = resolvedEdge.get(pa.parentExt);
          if (pe && !pe.deleted && pe.edgeId != null) evt.newAngle = { parentEdgeId: pe.edgeId, text: pa.text };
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

        // Phase 86b: visible, non-legal-held answers already on each resolved edge,
        // keyed edgeId -> Map(trimmed url -> linkId). Used to CONNECT a file answer to
        // one a person already added (e.g. an accepted "paper that answers this"),
        // instead of adding a second copy of the same paper to the same question. One
        // query over the resolved edges.
        const existingUrlByEdge = new Map();
        const resolvedEdgeIds = [...new Set([...resolvedEdge.values()].filter((re) => re && !re.deleted && re.edgeId != null).map((re) => re.edgeId))];
        if (resolvedEdgeIds.length) {
          const el = await client.query(
            `SELECT id, edge_id, btrim(url) AS url FROM concept_links
              WHERE edge_id = ANY($1::int[]) AND legal_hold = false`,
            [resolvedEdgeIds]
          );
          for (const r of el.rows) {
            if (!existingUrlByEdge.has(r.edge_id)) existingUrlByEdge.set(r.edge_id, new Map());
            const m = existingUrlByEdge.get(r.edge_id);
            if (!m.has(r.url)) m.set(r.url, r.id); // oldest wins (ordered by id implicitly? not guaranteed — first seen)
          }
        }
        // Link ids this source already maps (so a connect never steals another file
        // answer's link), plus ids claimed by a connect during this run.
        const claimedLinkIds = new Set(mappedLinkIds);

        // Pass 1: classify + collect URLs to Safe-Browsing-check.
        const toCreate = []; const toEdit = []; const toTagOnly = [];
        const urlsToCheck = [];
        for (const a of data.aById.values()) {
          const qEdge = resolvedEdge.get(a.question);
          const mapped = map.get(`answer:${a.id}`);
          const srcHash = answerHash({ url: a.url, title: a.title, date: a.date, comment: a.comment });
          const hasRecord = !!(mapped && mapped.imported_hash != null);
          const fileChanged = hasRecord && srcHash !== mapped.imported_hash;

          // The answer's question is unavailable in Orca (deleted, or an ancestor gone).
          if (!qEdge || qEdge.deleted) {
            if (!mapped) {
              // New answer beneath a removed question → stays a conflict (fix 1).
              lists.conflicts.push({ id: a.id, text: a.title, reason: 'its question is unavailable in Orca' });
            } else if (!hasRecord || !fileChanged) {
              // same / deleted → kept.
              counts.versionsKept++;
              lists.versionsKept.push({ id: a.id, text: a.title, reason: 'its question was removed in Orca — kept' });
            } else {
              lists.conflicts.push({ id: a.id, text: a.title, reason: 'its question is unavailable in Orca' });
              await upsertMap(client, sourceId, 'answer', a.id, { imported_hash: srcHash, imported_parent: a.question });
            }
            continue;
          }
          if (!mapped) {
            // Phase 86b: before adding a brand-new answer, see whether a person already
            // added this exact paper (same trimmed URL) to the same question — e.g. by
            // accepting a "paper that answers this" suggestion. If so, CONNECT the two:
            // map this source answer to the existing link, keep Orca's text, apply the
            // file's tags/links/"where" below (via toTagOnly + the mapped link id), and
            // count it as kept — never a second copy. (In today's files no paper answers
            // the same question twice, so the address decides without doubt.)
            const existing = existingUrlByEdge.get(qEdge.edgeId);
            const connectId = existing ? existing.get(trimmed(a.url)) : null;
            if (connectId && !claimedLinkIds.has(connectId)) {
              claimedLinkIds.add(connectId);
              await upsertMap(client, sourceId, 'answer', a.id, { link_id: connectId, imported_hash: srcHash, imported_parent: a.question });
              counts.versionsKept++;
              lists.versionsKept.push({ id: a.id, text: a.title, reason: 'already added in Orca — kept' });
              toTagOnly.push({ a, linkId: connectId });
              continue;
            }
            // Never imported before and not already present → a new answer.
            toCreate.push({ a, edgeId: qEdge.edgeId, srcHash });
            urlsToCheck.push(a.url);
            continue;
          }
          if (!mapped.link_id) {
            // Phase 84a-2: a mapping row with no link_id means the owner deleted this
            // answer in Orca (the SET NULL FK cleared link_id). Never re-create it.
            // Fix 1: a conflict only if the file also changed it; else kept.
            if (!hasRecord || !fileChanged) {
              counts.versionsKept++;
              lists.versionsKept.push({ id: a.id, text: a.title, reason: 'deleted in Orca — kept' });
            } else {
              lists.conflicts.push({ id: a.id, text: a.title, reason: 'deleted in Orca since the last import' });
              await upsertMap(client, sourceId, 'answer', a.id, { imported_hash: srcHash, imported_parent: a.question });
            }
            continue;
          }
          const live = liveLinkById.get(mapped.link_id);
          if (!live) {
            if (!hasRecord || !fileChanged) {
              counts.versionsKept++;
              lists.versionsKept.push({ id: a.id, text: a.title, reason: 'deleted in Orca — kept' });
            } else {
              lists.conflicts.push({ id: a.id, text: a.title, reason: 'deleted in Orca since the last import' });
              await upsertMap(client, sourceId, 'answer', a.id, { imported_hash: srcHash, imported_parent: a.question });
            }
            continue;
          }
          const liveHash = answerHash({ url: live.url, title: live.title, date: live.published_on, comment: live.comment });
          const orcaChanged = hasRecord && liveHash !== mapped.imported_hash;

          if (live.legal_hold) {
            // Can't edit a held answer; its tags may still be set (below) when the file
            // is unchanged. A changed file is a conflict.
            if (fileChanged) { lists.conflicts.push({ id: a.id, text: a.title, reason: 'the answer is held for legal reasons' }); continue; }
            toTagOnly.push({ a, linkId: mapped.link_id });
            continue;
          }

          if (!orcaChanged) {
            // Orca unchanged.
            if (fileChanged) {
              toEdit.push({ a, live, linkId: mapped.link_id, srcHash });
              if (trimmed(a.url) !== live.url) urlsToCheck.push(a.url);
            } else {
              toTagOnly.push({ a, linkId: mapped.link_id });
            }
          } else if (!fileChanged) {
            // Orca changed, file same → kept (not a conflict); still apply tags.
            counts.versionsKept++;
            lists.versionsKept.push({ id: a.id, text: a.title, reason: 'edited in Orca — kept' });
            toTagOnly.push({ a, linkId: mapped.link_id });
          } else {
            // Both changed. Record the file version so the next import sees kept.
            await upsertMap(client, sourceId, 'answer', a.id, { imported_hash: srcHash, imported_parent: a.question });
            if (liveHash !== srcHash) lists.conflicts.push({ id: a.id, text: a.title, reason: 'edited in Orca since the last import' });
            // else: changed to the same thing — agreed.
            toTagOnly.push({ a, linkId: mapped.link_id });
          }
        }

        // One batched Safe Browsing check for all new / changed-URL answers, every
        // raised-by URL (Phase 75b), and the new Phase 85a addresses (code_url, and
        // the url on `names` items) — all ride the same batch.
        for (const p of pendingRaisedBy) for (const u of p.sourceUrls) urlsToCheck.push(u);
        for (const a of data.aById.values()) {
          if (provides.has('code_url') && a.codeUrl) urlsToCheck.push(a.codeUrl);
          if (provides.has('names') && a.names) for (const n of a.names) if (n.url) urlsToCheck.push(n.url);
        }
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
          // Phase 78a: answer_added. Rule 7 — a new answer carries its tags here.
          const qe = resolvedEdge.get(a.question);
          if (qe && !qe.deleted) {
            rec.add({
              kind: 'answer_added', conceptId: qe.childId, edgeId, linkId,
              path: [...qe.graphPath, qe.childId], questionText: (data.qById.get(a.question) || {}).text || null,
              after: { url: a.url, title: a.title, comment: a.comment, publishedOn: a.date, publisher: a.publisher, tags: fileTagsToLabels(a.tags, 'answer', data.groupByKey) },
            });
          }
        }
        for (const { a, live, linkId, srcHash } of toEdit) {
          if (trimmed(a.url) !== live.url && unsafe.has(a.url)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: a.id, url: a.url, reason: 'flagged by Google Safe Browsing' }); continue; }
          const newPublisher = a.publisher != null ? a.publisher : live.publisher;
          await client.query(
            `UPDATE concept_links SET url = $2, title = $3, comment = $4, published_on = $5, publisher = $6, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [linkId, a.url, a.title, a.comment, a.date, newPublisher]
          );
          counts.answersChanged++;
          await upsertMap(client, sourceId, 'answer', a.id, { imported_hash: srcHash, imported_parent: a.question });
          // Phase 78a (fix #2): record answer_tags_changed when an edited answer's
          // tags change.
          const qeForTags = resolvedEdge.get(a.question);
          if (a.tags != null) {
            const beforeTags = await changeHistory.tagLabelsForLink(client, linkId);
            if (await applyTags(client, 'answer', linkId, a.tags, data.groupByKey, groupMeta, valueId, userId)) {
              counts.tagsChanged++;
              const afterTags = await changeHistory.tagLabelsForLink(client, linkId);
              if (qeForTags && !qeForTags.deleted) {
                rec.add({
                  kind: 'answer_tags_changed', conceptId: qeForTags.childId, edgeId: qeForTags.edgeId, linkId,
                  path: [...qeForTags.graphPath, qeForTags.childId], questionText: (data.qById.get(a.question) || {}).text || null,
                  before: { tags: beforeTags }, after: { tags: afterTags },
                });
              }
            }
          }
          // Phase 78a: answer_edited — changed fields only.
          const qe = resolvedEdge.get(a.question);
          const beforeFields = {}; const afterFields = {};
          if (a.url !== live.url) { beforeFields.url = live.url; afterFields.url = a.url; }
          if (a.title !== live.title) { beforeFields.title = live.title; afterFields.title = a.title; }
          if ((a.comment || null) !== (live.comment || null)) { beforeFields.comment = live.comment; afterFields.comment = a.comment; }
          if (a.date !== live.published_on) { beforeFields.publishedOn = live.published_on; afterFields.publishedOn = a.date; }
          if ((newPublisher || null) !== (live.publisher || null)) { beforeFields.publisher = live.publisher; afterFields.publisher = newPublisher; }
          if (qe && !qe.deleted && Object.keys(afterFields).length > 0) {
            rec.add({
              kind: 'answer_edited', conceptId: qe.childId, edgeId: qe.edgeId, linkId,
              path: [...qe.graphPath, qe.childId], questionText: (data.qById.get(a.question) || {}).text || null,
              before: beforeFields, after: afterFields,
            });
          }
        }
        for (const { a, linkId } of toTagOnly) {
          // Phase 78a (fix #2): the answer itself is unchanged, but its tags may be.
          if (a.tags == null) continue;
          const beforeTags = await changeHistory.tagLabelsForLink(client, linkId);
          if (await applyTags(client, 'answer', linkId, a.tags, data.groupByKey, groupMeta, valueId, userId)) {
            counts.tagsChanged++;
            const afterTags = await changeHistory.tagLabelsForLink(client, linkId);
            const qe = resolvedEdge.get(a.question);
            if (qe && !qe.deleted) {
              rec.add({
                kind: 'answer_tags_changed', conceptId: qe.childId, edgeId: qe.edgeId, linkId,
                path: [...qe.graphPath, qe.childId], questionText: (data.qById.get(a.question) || {}).text || null,
                before: { tags: beforeTags }, after: { tags: afterTags },
              });
            }
          }
        }

        // ── Raised-by (Phase 75b, deferred so its URLs join the one SB batch) ──
        // Modes (Phase 78a): 'folded' = a brand-new question, fold raised-by into its
        // question_added event (Rule 7, no own event); 'reconcile' = an existing
        // mapped question, apply the source set only if Orca's current set matches the
        // last import (else conflict), its own raised_by_changed event; 'apply' = a
        // restored or matched-existing question (no prior mapping), apply the source
        // set, its own raised_by_changed event, no owner-edit reconcile.
        for (const p of pendingRaisedBy) {
          const safeUrls = [];
          for (const u of p.sourceUrls) {
            if (unsafe.has(u)) { counts.unsafeUrls++; lists.unsafeUrls.push({ id: p.qId, url: u, reason: 'flagged by Google Safe Browsing' }); }
            else if (!safeUrls.includes(u)) safeUrls.push(u);
          }
          const sourceSorted = [...safeUrls].sort();

          const curRows = (await client.query('SELECT btrim(url) AS url FROM edge_raised_by WHERE edge_id = $1', [p.edgeId])).rows.map((r) => r.url);
          const curSorted = [...new Set(curRows)].sort();

          if (p.mode === 'reconcile') {
            // Fix 1: judge the raised-by list like a question's wording. Compare the
            // last import (importedSorted), the file now (sourceSorted) and Orca now
            // (curSorted).
            const importedSorted = Array.isArray(p.importedUrls) ? [...p.importedUrls].map(String).sort() : [];
            const fileChanged = !arraysEqual(sourceSorted, importedSorted);
            const orcaChanged = !arraysEqual(curSorted, importedSorted);
            if (orcaChanged && !fileChanged) {
              // same / changed → kept, not a conflict. Leave the record and the list.
              counts.versionsKept++;
              lists.versionsKept.push({ id: p.qId, text: p.qText, reason: 'raised-by edited in Orca — kept' });
              continue;
            }
            if (orcaChanged && fileChanged) {
              // Both changed. Record the file version so the next import sees kept; the
              // owner's list stays (a conflict unless they changed it to the same thing).
              await upsertMap(client, sourceId, 'question', p.qId, { imported_raised_by: JSON.stringify(sourceSorted) });
              if (!arraysEqual(curSorted, sourceSorted)) lists.conflicts.push({ id: p.qId, text: p.qText, reason: 'raised-by edited in Orca since the last import' });
              continue;
            }
            // orca unchanged → apply the source list below.
          }

          // Phase 78a: title per URL (item's own, else a same-URL answer title in
          // the file, else null) and the resulting [{ url, title }] list.
          const titleFor = (u) => (p.sourceTitles && p.sourceTitles.get(u)) || fileAnswerTitleByUrl.get(u) || null;
          const afterList = safeUrls.map((u) => ({ url: u, title: titleFor(u) }));

          if (!arraysEqual(curSorted, sourceSorted)) {
            const beforeList = await changeHistory.raisedByForEdge(client, p.edgeId);
            await client.query('DELETE FROM edge_raised_by WHERE edge_id = $1', [p.edgeId]);
            for (const it of afterList) {
              await client.query(
                `INSERT INTO edge_raised_by (edge_id, url, title, added_by) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (edge_id, url) DO NOTHING`,
                [p.edgeId, it.url, it.title, userId]
              );
            }
            counts.raisedByChanged++;
            // A brand-new question folds raised-by into its added event; every other
            // mode records its own raised_by_changed event.
            if (p.mode === 'folded') {
              const evt = addedQEventByExt.get(p.qId);
              if (evt && evt.after) evt.after.raisedBy = afterList;
            } else {
              rec.add({
                kind: 'raised_by_changed', conceptId: p.conceptId, edgeId: p.edgeId,
                path: p.path, questionText: p.qText,
                before: { raisedBy: beforeList }, after: { raisedBy: afterList },
              });
            }
          } else if (p.mode === 'folded') {
            // No change to apply, but still record what the new question ended up with.
            const evt = addedQEventByExt.get(p.qId);
            if (evt && evt.after) evt.after.raisedBy = afterList;
          }
          // Record what the import set (the safe source set), so the next import can
          // tell a later source change from an owner edit.
          await upsertMap(client, sourceId, 'question', p.qId, { imported_raised_by: JSON.stringify(sourceSorted) });
        }

        // ── Phase 85a: links inside the graph, approaches and code_url ──
        // Keyed by source; only the kinds listed in `provides` are touched. Set-based
        // writes (one statement per kind). No change events. A link whose other end is
        // unavailable in Orca is left out and counted.
        {
          const qEdgeId = new Map();
          for (const [qid, re] of resolvedEdge) qEdgeId.set(qid, (re && !re.deleted && re.edgeId != null) ? re.edgeId : null);
          const aLinkId = new Map();
          for (const r of (await client.query(`SELECT external_id, link_id FROM import_map WHERE source_id = $1 AND kind = 'answer'`, [sourceId])).rows) {
            aLinkId.set(r.external_id, r.link_id || null);
          }
          await importLinks.applyGraphExtras(client, { sourceId, communityId, userId, provides, data, qEdgeId, aLinkId, unsafe, counts, lists });
          // Phase 91: no event and no batch, like the kinds above.
          if (provides.has('sentences')) await storeSentences(client, { sourceId, communityId, data, qEdgeId, aLinkId, counts, lists });
        }

        // ── No longer in the source ──
        // One shared delete batch id for every removal this run.
        const removalBatch = (await client.query('SELECT gen_random_uuid() AS id')).rows[0].id;
        // Phase 90b: what is gone here already (removed, hidden or legally held, or beneath
        // such a question) is not listed: there is nothing left to remove. Read before the
        // removals below, so that what they take away is still listed.
        const leftOut = mapRows.some((r) => (r.kind === 'question' && !data.qById.has(r.external_id))
          || (r.kind === 'answer' && !data.aById.has(r.external_id)));
        const hereIds = new Set(leftOut ? (await loadPlacements(client, communityId)).filter((e) => e.here).map((e) => e.id) : []);
        for (const r of mapRows) {
          if (r.kind === 'question') {
            if (data.qById.has(r.external_id)) continue;
            if (!hereIds.has(r.edge_id)) continue;
            const liveEdge = r.edge_id ? liveEdgeById.get(r.edge_id) : null;
            const text = liveEdge ? liveEdge.name : r.imported_text;
            // Phase 84a-3: an item that no longer exists in the community (e.g. a
            // copied bookkeeping row kept with no text, or a row whose edge is gone)
            // has nothing to remove and no name to show — leave it out entirely.
            if (!text) continue;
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
                const delRes = await client.query(
                  `UPDATE edges e SET deleted_at = CURRENT_TIMESTAMP, deleted_by = $4, delete_batch_id = $5, is_hidden = true
                    WHERE ${pred} AND e.deleted_at IS NULL
                   RETURNING e.id`,
                  [liveEdge.id, n, literal, userId, removalBatch]
                );
                await client.query('DELETE FROM import_map WHERE source_id = $1 AND kind = $2 AND external_id = $3', [sourceId, 'question', r.external_id]);
                removed = true;
                // Phase 78a: question_removed (reason 'import_removed'), one event
                // with its subtree's descendant edge ids (Rule 5).
                const allDeleted = delRes.rows.map((x) => x.id);
                const affectedEdgeIds = allDeleted.filter((id) => id !== liveEdge.id);
                const affectedLinkCount = allDeleted.length
                  ? parseInt((await client.query('SELECT COUNT(*)::int AS c FROM concept_links WHERE edge_id = ANY($1::int[])', [allDeleted])).rows[0].c, 10)
                  : 0;
                rec.add({
                  kind: 'question_removed', conceptId: liveEdge.child_id, edgeId: liveEdge.id, path: fullPath, questionText: text,
                  before: { text, path: fullPath, reason: 'import_removed', affectedEdgeIds, affectedLinkCount },
                  after: null,
                });
              }
            }
            lists.notInSource.push({ id: r.external_id, kind: 'question', text, reason: 'No longer in the source', removed });
          } else if (r.kind === 'answer') {
            if (data.aById.has(r.external_id)) continue;
            const live = r.link_id ? liveLinkById.get(r.link_id) : null;
            if (live && (live.legal_hold || !hereIds.has(live.edge_id))) continue; // Phase 90b: gone here already
            const text = live ? live.title : r.imported_text;
            // Phase 84a-3: a deleted/copied-empty answer row has nothing to remove and
            // no name — leave it out of "No longer in the source" (answers never store
            // imported_text, so a row with no live link has no name anyway).
            if (!text) continue;
            let removed = false;
            if (removeSet.has(r.external_id) && live) {
              if (live.legal_hold) {
                lists.warnings.push(`Could not remove answer "${text}": it is held for legal reasons.`);
              } else {
                await client.query('DELETE FROM concept_links WHERE id = $1 AND legal_hold = false', [r.link_id]);
                await client.query('DELETE FROM import_map WHERE source_id = $1 AND kind = $2 AND external_id = $3', [sourceId, 'answer', r.external_id]);
                removed = true;
                // Phase 78a: answer_removed, before = the removed answer's fields.
                const eRow = (await client.query(
                  'SELECT e.graph_path, e.child_id, c.name FROM edges e JOIN concepts c ON c.id = e.child_id WHERE e.id = $1',
                  [live.edge_id]
                )).rows[0];
                if (eRow) {
                  rec.add({
                    kind: 'answer_removed', conceptId: eRow.child_id, edgeId: live.edge_id, linkId: r.link_id,
                    path: [...(eRow.graph_path || []), eRow.child_id], questionText: eRow.name,
                    before: { url: live.url, title: live.title, comment: live.comment, publishedOn: live.published_on, publisher: live.publisher },
                    after: null,
                  });
                }
              }
            }
            lists.notInSource.push({ id: r.external_id, kind: 'answer', text, reason: 'No longer in the source', removed });
          }
        }

        // ── Phase 82a: fill reasons/angles into what is ALREADY recorded ──
        // The live update was imported before reasons existed; re-importing the same
        // file with reasons must fill them in. For a question this import did NOT create,
        // restore or move, set the reason on its most recent
        // question_added/restored/moved event, and the angle on its most recent
        // question_added event — but only when that event was written by an import from
        // THIS source, carries no legal mark, and the column is still NULL (never replace
        // a reason that is there, or an erased ''). This writes NO event and NO batch, so
        // the week and "last updated" do not change. Done in two set-based UPDATEs.
        {
          // Phase 85a: `cause` is filled in the same way as `reason` (NULL guard per
          // column). A question with either reason or cause joins the fill set.
          const fillEdges = [], fillReasonText = [], fillCauseText = [];
          const fillAngleEdges = [], fillAngleJson = [];
          for (const q of data.qById.values()) {
            if (wroteQuestionEvent.has(q.id)) continue;
            const re = resolvedEdge.get(q.id);
            if (!re || re.deleted || re.edgeId == null) continue;
            if (q.reason || q.cause) { fillEdges.push(re.edgeId); fillReasonText.push(q.reason || null); fillCauseText.push(q.cause || null); }
            if (q.newAngle) {
              const pe = resolvedEdge.get(q.newAngle.parent);
              if (pe && !pe.deleted && pe.edgeId != null) {
                fillAngleEdges.push(re.edgeId);
                fillAngleJson.push(JSON.stringify({ parentEdgeId: pe.edgeId, text: q.newAngle.text }));
              }
            }
          }
          let filled = 0;
          if (fillEdges.length) {
            const r = await client.query(
              `WITH v AS (SELECT * FROM unnest($1::int[], $2::text[], $3::text[]) AS t(edge_id, reason, cause)),
                    latest AS (
                      SELECT DISTINCT ON (ce.edge_id) ce.id, ce.edge_id, cb.source,
                             cb.import_run_id, ce.legal_removal_id, ce.reason AS cur_reason, ce.cause AS cur_cause
                        FROM change_events ce JOIN change_batches cb ON cb.id = ce.batch_id
                       WHERE ce.edge_id IN (SELECT edge_id FROM v)
                         AND ce.kind IN ('question_added','question_restored','question_moved')
                       ORDER BY ce.edge_id, ce.id DESC
                    )
               UPDATE change_events ce
                  SET reason = CASE WHEN l.cur_reason IS NULL AND v.reason IS NOT NULL THEN v.reason ELSE ce.reason END,
                      cause  = CASE WHEN l.cur_cause  IS NULL AND v.cause  IS NOT NULL THEN v.cause  ELSE ce.cause  END
                 FROM v JOIN latest l ON l.edge_id = v.edge_id
                        JOIN import_runs ir ON ir.id = l.import_run_id
                WHERE ce.id = l.id AND l.source = 'import' AND ir.source_id = $4
                  AND l.legal_removal_id IS NULL
                  AND ((l.cur_reason IS NULL AND v.reason IS NOT NULL) OR (l.cur_cause IS NULL AND v.cause IS NOT NULL))`,
              [fillEdges, fillReasonText, fillCauseText, sourceId]
            );
            filled += r.rowCount;
          }
          if (fillAngleEdges.length) {
            const r = await client.query(
              `WITH v AS (SELECT * FROM unnest($1::int[], $2::text[]) AS t(edge_id, new_angle)),
                    latest AS (
                      SELECT DISTINCT ON (ce.edge_id) ce.id, ce.edge_id, cb.source,
                             cb.import_run_id, ce.legal_removal_id, ce.new_angle AS cur_angle
                        FROM change_events ce JOIN change_batches cb ON cb.id = ce.batch_id
                       WHERE ce.edge_id IN (SELECT edge_id FROM v)
                         AND ce.kind = 'question_added'
                       ORDER BY ce.edge_id, ce.id DESC
                    )
               UPDATE change_events ce SET new_angle = v.new_angle::jsonb
                 FROM v JOIN latest l ON l.edge_id = v.edge_id
                        JOIN import_runs ir ON ir.id = l.import_run_id
                WHERE ce.id = l.id AND l.source = 'import' AND ir.source_id = $3
                  AND l.legal_removal_id IS NULL AND l.cur_angle IS NULL`,
              [fillAngleEdges, fillAngleJson, sourceId]
            );
            filled += r.rowCount;
          }
          counts.reasonsFilled = filled;
        }

        // Phase 87a: the optional choices_sheet — applied in the same transaction as
        // the graph. A dry run previews the counts and writes nothing.
        if (choicesData) {
          const addresses = communityChoices.addressesIn(choicesData);
          const unsafeC = addresses.length ? await safeBrowsing.checkUrls(addresses) : new Set();
          const cprev = await communityChoices.previewChoices(client, communityId, choicesData);
          counts.choices = cprev.choices;
          counts.choicesNew = cprev.newChoices;
          counts.choicesChanged = cprev.changedChoices;
          counts.choicesGone = cprev.goneChoices;
          counts.choicesTakenUp = cprev.choicesTakenUp;
          const droppedC = addresses.filter((u) => unsafeC.has(u));
          for (const u of droppedC) { counts.unsafeUrls++; lists.unsafeUrls.push({ url: u, reason: 'flagged by Google Safe Browsing' }); }
          if (!dryRun) {
            await communityChoices.applyChoices(client, {
              communityId, data: choicesData, unsafe: unsafeC, importedAt: null,
              generatedOn: (file.source && file.source.generated_on) ? String(file.source.generated_on) : null,
              sourceKey: data.sourceKey,
            });
          }
        }

        counts.conflicts = lists.conflicts.length;
        counts.notInSource = lists.notInSource.length;
        counts.versionsKept = lists.versionsKept.length;
        counts.linksLeftOut = lists.linksLeftOut.length;

        let runId = null;
        if (!dryRun) {
          const runIns = await client.query(
            'INSERT INTO import_runs (source_id, user_id, file_sha256, counts, export_id, update_number) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at',
            [sourceId, userId, fileSha, JSON.stringify(counts), fileExportId, fileNum]
          );
          runId = runIns.rows[0].id;
          // Phase 78a: one batch for the whole import, linked to this run. flush()
          // writes nothing (and leaves no batch) when the import had no events — an
          // unchanged re-import. Inside the transaction, so it's atomic with the run.
          rec.importRunId = runId;
          await rec.flush();
          await client.query('COMMIT');
          return res.json({ dryRun: false, runId, createdAt: runIns.rows[0].created_at, counts, lists, lastImport });
        }

        await client.query('ROLLBACK');
        return res.json({ dryRun: true, counts, lists, lastImport, askToolLink: await communityChoices.missingToolLink(pool, communityId, choicesData) });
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

  // Phase 87a: apply (or preview) a standalone orca-choices/1 file. The caller has
  // already run the curated-owner gate. Changes nothing in the graph; a dry run rolls
  // back. The response mirrors the graph import's { counts, lists } so ImportOverlay
  // can show the same error list and preview.
  _importChoicesFile: async (req, res, { communityId, file, dryRun }) => {
    try {
      const cv = communityChoices.validateChoicesBlock(file);
      if (cv.errors.length) {
        return res.status(400).json({
          error: 'The import file is not valid.', code: 'invalid_import',
          invalid: cv.errors.map((e) => ({ id: e.key, text: null, reason: e.reason })),
        });
      }
      const data = cv.data;
      const addresses = communityChoices.addressesIn(data);
      const unsafe = addresses.length ? await safeBrowsing.checkUrls(addresses) : new Set();
      const generatedOn = (file.source && file.source.generated_on) ? String(file.source.generated_on) : null;
      const sourceKey = (file.source && file.source.key) ? String(file.source.key).trim() : null;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const preview = await communityChoices.previewChoices(client, communityId, data);
        const dropped = addresses.filter((u) => unsafe.has(u));
        if (!dryRun) {
          await communityChoices.applyChoices(client, { communityId, data, unsafe, importedAt: null, generatedOn, sourceKey });
          await client.query('COMMIT');
        } else {
          await client.query('ROLLBACK');
        }
        const lists = {
          unsafeUrls: dropped.map((u) => ({ url: u, reason: 'flagged by Google Safe Browsing' })),
          warnings: [],
        };
        return res.json({
          format: 'orca-choices/1',
          dryRun: !!dryRun,
          ...(dryRun ? { askToolLink: await communityChoices.missingToolLink(pool, communityId, data) } : {}),
          counts: {
            choices: preview.choices,
            choicesNew: preview.newChoices,
            choicesChanged: preview.changedChoices,
            choicesGone: preview.goneChoices,
            choicesTakenUp: preview.choicesTakenUp,
            unsafeUrls: dropped.length,
          },
          lists,
        });
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error importing choices file:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
};

module.exports = importController;
