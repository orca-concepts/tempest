// Phase 87a: "How this graph is made" — choices and the links between a graph and
// the shared community. A choices block (an orca-choices/1 file, or the choices_sheet
// part of an orca-import/1 file) is a tool + a list of choices + the plain rules
// ("basics"). It changes nothing in the graph.
//
// A choice has versions so a change leaves a trace: a new version begins when `here`
// says something else; a new number in `result`, a new wording of `question`, or a
// newer address only updates the current version (numbers change every run — that is
// no change of mind). A choice missing from a new file ends; if it comes back, that
// is the next version.
//
// The address of a choice's `way` is the key that links a graph to the shared
// community. For a GitHub blob URL the version (the ref after /blob/) does not count,
// so a graph and the shared community match across runs; every other address must be
// equal (trimmed). wayKey() and WAY_KEY_SQL() compute the same normalized key in JS
// and SQL, so the two sides always agree.
//
// Conventions: parameterized queries only; a fixed number of queries per page
// regardless of how many choices or answers; nothing legally removed, deleted or
// hidden surfaces through an example, "Used in" or "Other ways of doing this".
const pool = require('../config/database');
const { namesForIds } = require('./legalVisibility');
const { answerVisibleSql, edgeVisibleSql } = require('./samePaperReads');

const KEY_RE = /^[A-Za-z0-9_-]{1,60}$/;
const GH_BLOB_RE = /^(https?:\/\/github\.com\/[^/]+\/[^/]+\/blob\/)[^/]+\/(.*)$/i;

// The normalized link key. For a GitHub blob URL the ref (version) segment after
// /blob/ is dropped; everything else (owner, repo, file path, #fragment) is kept, so
// two runs of the same tool match but a different file/repo/owner/fragment does not.
// Any other address is its trimmed self.
function wayKey(url) {
  const u = String(url == null ? '' : url).trim();
  if (!u) return null;
  const m = GH_BLOB_RE.exec(u);
  if (m) return `${m[1]}${m[2]}`;
  return u;
}

// The SQL form of wayKey(), for matching against concept_links.url. MUST stay in step
// with wayKey(). `col` is a raw column or expression (e.g. 'cl.url').
function WAY_KEY_SQL(col) {
  return `CASE WHEN btrim(${col}) ~* '^https?://github\\.com/[^/]+/[^/]+/blob/[^/]+/'
     THEN regexp_replace(btrim(${col}), '^(https?://github\\.com/[^/]+/[^/]+/blob/)[^/]+/', '\\1', 'i')
     ELSE btrim(${col}) END`;
}

// Display form of the tool address: no scheme; for GitHub, only owner/repository
// (even when the link points at an exact version).
function toolDisplay(url) {
  const u = String(url == null ? '' : url).trim();
  if (!u) return null;
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)/i.exec(u);
  if (gh) return `github.com/${gh[1]}/${gh[2]}`;
  return u.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

// ── Validation ───────────────────────────────────────────────────────────────
// Validate a choices block (the whole orca-choices/1 file, or an orca-import/1
// choices_sheet). Returns { errors: [{ key, reason }], data: { tool, choices, basics } }.
// Every mistake is reported (with the choice's key when it has one); the caller
// refuses the whole file when errors is non-empty.
function validateChoicesBlock(block) {
  const errors = [];
  const add = (key, reason) => errors.push({ key: key == null ? null : String(key), reason });
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    return { errors: [{ key: null, reason: 'The choices block is not an object.' }], data: null };
  }

  let tool = null;
  if (block.tool !== undefined && block.tool !== null) {
    const t = block.tool;
    if (typeof t !== 'object' || Array.isArray(t)) add(null, 'tool must be an object { name, url }.');
    else {
      const name = t.name == null ? '' : String(t.name).trim();
      const url = t.url == null ? '' : String(t.url).trim();
      if (name.length > 200) add(null, 'tool.name is too long (max 200).');
      let u = null;
      if (url) {
        if (!/^https?:\/\/.+/i.test(url)) add(null, 'tool.url must start with http:// or https://.');
        else if (url.length > 2048) add(null, 'tool.url is too long (max 2048).');
        else u = url;
      }
      tool = { name: name || null, url: u };
    }
  }

  const choicesArr = Array.isArray(block.choices) ? block.choices : null;
  if (!choicesArr) add(null, 'choices must be an array.');
  else if (choicesArr.length > 60) add(null, 'At most 60 choices are allowed.');

  const seen = new Set();
  const choices = [];
  for (const c of (choicesArr || [])) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) { add(null, 'A choice is not an object.'); continue; }
    const key = c.key == null ? '' : String(c.key).trim();
    if (!key) { add(null, 'A choice is missing its key.'); continue; }
    if (!KEY_RE.test(key)) { add(key, `Choice key "${key}" may use only letters, digits, "-" and "_" (max 60).`); continue; }
    if (seen.has(key)) { add(key, `Duplicate choice key "${key}".`); continue; }
    seen.add(key);

    const group = c.group == null ? '' : String(c.group).trim();
    if (!group) add(key, `Choice "${key}" is missing its group.`);
    else if (group.length > 80) add(key, `Choice "${key}" group is too long (max 80).`);
    const question = c.question == null ? '' : String(c.question).trim();
    if (!question) add(key, `Choice "${key}" is missing its question.`);
    else if (question.length > 200) add(key, `Choice "${key}" question is too long (max 200).`);
    const here = c.here == null ? '' : String(c.here).trim();
    if (!here) add(key, `Choice "${key}" is missing what is done here.`);
    else if (here.length > 500) add(key, `Choice "${key}" "here" is too long (max 500).`);

    let result = null;
    if (c.result != null && String(c.result).trim() !== '') {
      const r = String(c.result).trim();
      if (r.length > 500) add(key, `Choice "${key}" result is too long (max 500).`);
      else result = r;
    }
    let way = null;
    if (c.way != null && String(c.way).trim() !== '') {
      const w = String(c.way).trim();
      if (!/^https?:\/\/.+/i.test(w)) add(key, `Choice "${key}" way must start with http:// or https://.`);
      else if (w.length > 2048) add(key, `Choice "${key}" way is too long (max 2048).`);
      else way = w;
    }
    let example = null;
    if (c.example !== undefined && c.example !== null) {
      const ex = c.example;
      if (typeof ex !== 'object' || Array.isArray(ex)) add(key, `Choice "${key}" example must be an object.`);
      else {
        const note = ex.note == null ? '' : String(ex.note).trim();
        if (note.length > 300) add(key, `Choice "${key}" example note is too long (max 300).`);
        let qs = [];
        if (ex.questions !== undefined && ex.questions !== null) {
          if (!Array.isArray(ex.questions)) add(key, `Choice "${key}" example.questions must be an array.`);
          else if (ex.questions.length > 2) add(key, `Choice "${key}" example may name at most two questions.`);
          else qs = ex.questions.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
        }
        example = { note: note || null, questions: qs };
      }
    }
    choices.push({ key, group, question, here, result, way, example });
  }

  const basics = [];
  if (block.basics !== undefined && block.basics !== null) {
    if (!Array.isArray(block.basics)) add(null, 'basics must be an array.');
    else {
      if (block.basics.length > 60) add(null, 'At most 60 basics are allowed.');
      for (const b of block.basics) {
        const t = b == null ? '' : String(b).trim();
        if (!t) { add(null, 'A basic rule is empty.'); continue; }
        if (t.length > 300) { add(null, 'A basic rule is too long (max 300).'); continue; }
        basics.push(t);
      }
    }
  }

  return { errors, data: { tool, choices, basics } };
}

// The addresses in a block that go through Safe Browsing (ways + the tool link).
function addressesIn(data) {
  const urls = new Set();
  if (data.tool && data.tool.url) urls.add(data.tool.url);
  for (const c of data.choices) if (c.way) urls.add(c.way);
  return [...urls];
}

// ── Apply ────────────────────────────────────────────────────────────────────
// Write the block: store the whole sheet on communities.choices_sheet, then bring
// community_choice_versions up to date (a new version when `here` changed, an in-place
// update otherwise, a close for a choice the file dropped). `unsafe` is the set of
// addresses Safe Browsing flagged — they are left out (way/tool url cleared) and the
// caller lists a warning. `importedAt` is the 'YYYY-MM-DD' day the file came in
// (defaults to CURRENT_DATE). `generatedOn` is the file's source.generated_on, if any.
// Returns { versionsNew, versionsUpdated, versionsEnded, droppedAddresses }.
// `sourceKey` is the file's source.key: the ids in the examples belong to that source.
async function applyChoices(client, { communityId, data, unsafe, importedAt, generatedOn, sourceKey }) {
  // safeBrowsing.checkUrls returns a Map(url → threats); accept that, a Set, or an array.
  const bad = unsafe instanceof Set ? unsafe
    : (unsafe instanceof Map ? new Set(unsafe.keys()) : new Set(unsafe || []));
  const dropped = [];

  const tool = data.tool ? { name: data.tool.name, url: data.tool.url } : null;
  if (tool && tool.url && bad.has(tool.url)) { dropped.push(tool.url); tool.url = null; }

  const sheetChoices = data.choices.map((c) => {
    let way = c.way;
    if (way && bad.has(way)) { dropped.push(way); way = null; }
    return { key: c.key, group: c.group, question: c.question, here: c.here, result: c.result, way, example: c.example };
  });

  const sheet = {
    tool,
    sourceKey: sourceKey || null,
    generatedOn: generatedOn || null,
    importedAt: importedAt || null,
    choices: sheetChoices,
    basics: data.basics,
  };
  await client.query('UPDATE communities SET choices_sheet = $1::jsonb WHERE id = $2', [JSON.stringify(sheet), communityId]);

  // Load the community's existing versions.
  const rows = (await client.query(
    'SELECT id, choice_key, version, here, ended_at FROM community_choice_versions WHERE community_id = $1',
    [communityId]
  )).rows;
  const maxByKey = new Map();
  const currentByKey = new Map();
  for (const r of rows) {
    maxByKey.set(r.choice_key, Math.max(maxByKey.get(r.choice_key) || 0, r.version));
    if (r.ended_at === null) currentByKey.set(r.choice_key, r);
  }

  // importedAt drives started_at/ended_at; null → CURRENT_DATE.
  const dateVal = importedAt || null;
  const counts = { versionsNew: 0, versionsUpdated: 0, versionsEnded: 0 };
  const incoming = new Set();

  for (const c of sheetChoices) {
    incoming.add(c.key);
    const wk = c.way ? wayKey(c.way) : null;
    const cur = currentByKey.get(c.key);
    if (!cur) {
      const next = (maxByKey.get(c.key) || 0) + 1;
      await client.query(
        `INSERT INTO community_choice_versions
           (community_id, choice_key, version, question, here, result, way, way_key, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::date, CURRENT_DATE))`,
        [communityId, c.key, next, c.question, c.here, c.result, c.way, wk, dateVal]
      );
      counts.versionsNew += 1;
    } else if ((cur.here || '').trim() !== (c.here || '').trim()) {
      // `here` changed → close the current version and open the next.
      await client.query('UPDATE community_choice_versions SET ended_at = COALESCE($2::date, CURRENT_DATE) WHERE id = $1', [cur.id, dateVal]);
      const next = (maxByKey.get(c.key) || 0) + 1;
      await client.query(
        `INSERT INTO community_choice_versions
           (community_id, choice_key, version, question, here, result, way, way_key, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::date, CURRENT_DATE))`,
        [communityId, c.key, next, c.question, c.here, c.result, c.way, wk, dateVal]
      );
      counts.versionsNew += 1;
    } else {
      // Same `here` → update the current version in place (no date change).
      await client.query(
        'UPDATE community_choice_versions SET question = $2, result = $3, way = $4, way_key = $5 WHERE id = $1',
        [cur.id, c.question, c.result, c.way, wk]
      );
      counts.versionsUpdated += 1;
    }
  }
  // A choice the file dropped ends its current version.
  for (const [key, cur] of currentByKey.entries()) {
    if (!incoming.has(key)) {
      await client.query('UPDATE community_choice_versions SET ended_at = COALESCE($2::date, CURRENT_DATE) WHERE id = $1', [cur.id, dateVal]);
      counts.versionsEnded += 1;
    }
  }

  return { ...counts, droppedAddresses: dropped };
}

// A dry-run preview of what applying the block would do (no writes). Returns
// { choices, newChoices, changedChoices, goneChoices }.
async function previewChoices(client, communityId, data) {
  const rows = (await client.query(
    'SELECT choice_key, here, ended_at FROM community_choice_versions WHERE community_id = $1',
    [communityId]
  )).rows;
  const currentByKey = new Map();
  for (const r of rows) if (r.ended_at === null) currentByKey.set(r.choice_key, r);
  let newChoices = 0; let changedChoices = 0;
  const incoming = new Set();
  for (const c of data.choices) {
    incoming.add(c.key);
    const cur = currentByKey.get(c.key);
    if (!cur) newChoices += 1;
    else if ((cur.here || '').trim() !== (c.here || '').trim()) changedChoices += 1;
  }
  let goneChoices = 0;
  for (const key of currentByKey.keys()) if (!incoming.has(key)) goneChoices += 1;
  return { choices: data.choices.length, newChoices, changedChoices, goneChoices };
}

// ── The page ─────────────────────────────────────────────────────────────────
// Everything GET /:slug/how needs. `community` carries id, name, slug, mode,
// copied_from_name, method, choices_sheet. Never includes a user name or id.
async function readPageData(client, community, { isOwner }) {
  const sheet = community.choices_sheet || null;
  const method = community.method || {};

  // Has this community ever had an import, a tool link, or a choices file?
  // (A copy has the original's import_sources but no import_runs of its own.)
  const hasImport = (await client.query(
    'SELECT 1 FROM import_sources WHERE community_id = $1 LIMIT 1',
    [community.id]
  )).rows.length > 0;
  const toolUrl = (method.tool_url && String(method.tool_url).trim())
    || (sheet && sheet.tool && sheet.tool.url) || null;
  const toolName = (method.tool && String(method.tool).trim())
    || (sheet && sheet.tool && sheet.tool.name) || null;
  const hasToolLink = !!toolUrl;

  // The community's last graph import (any source), for "Last import <date>".
  const liRow = (await client.query(
    `SELECT MAX(r.created_at) AS t FROM import_sources s JOIN import_runs r ON r.source_id = s.id
      WHERE s.community_id = $1`,
    [community.id]
  )).rows[0];
  const lastImport = liRow && liRow.t ? liRow.t : null;

  // How many visible answers say where in the paper to look (for point 3).
  const covRow = (await client.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE cl.source_location IS NOT NULL AND btrim(cl.source_location) <> '')::int AS with_loc
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1 AND ${answerVisibleSql('cl', 'e', 'c')}`,
    [community.id]
  )).rows[0];
  const sourceLocationCoverage = covRow && covRow.total > 0 ? covRow.with_loc / covRow.total : 0;

  const base = {
    community: { id: community.id, name: community.name, slug: community.slug },
    tool: toolUrl ? { url: toolUrl, display: toolDisplay(toolUrl) } : null,
    toolName: toolName || null,
    differs: (method && method.differs) ? method.differs : null,
    // Phase 87a: the owner's tool-link form resubmits the whole method set (setMethod
    // replaces it), so it must know the other stored parts to keep them. Owner only —
    // never sent to readers or guests.
    ownerMethod: isOwner ? (method || {}) : undefined,
    isOwner: !!isOwner,
    isCopy: !!community.copied_from_name,
    lastImport,
    sourceLocationCoverage,
    hasImport,
    hasToolLink,
  };

  if (!sheet) {
    // No choices file: blank state if nothing at all was imported; else "not described".
    base.state = (!hasImport && !hasToolLink) ? 'blank' : 'no_choices';
    base.choices = [];
    base.basics = [];
    return base;
  }
  base.state = 'full';
  base.choicesAsOf = sheet.generatedOn || sheet.importedAt || null;
  base.basics = Array.isArray(sheet.basics) ? sheet.basics : [];

  // Current + earlier versions for every choice, in one query.
  const vrows = (await client.query(
    `SELECT id, choice_key, version, question, here, result, way, way_key,
            to_char(started_at, 'YYYY-MM-DD') AS started_at,
            to_char(ended_at, 'YYYY-MM-DD') AS ended_at
       FROM community_choice_versions WHERE community_id = $1
      ORDER BY choice_key, version`,
    [community.id]
  )).rows;
  const versionsByKey = new Map();
  for (const r of vrows) {
    if (!versionsByKey.has(r.choice_key)) versionsByKey.set(r.choice_key, []);
    versionsByKey.get(r.choice_key).push(r);
  }

  // Visible comments per (choice_key, version), one query. Decided ones count too: they
  // are still part of the discussion.
  const commentsByKey = new Map();
  const oc = await client.query(
    `SELECT choice_key, choice_version, COUNT(*)::int AS n
       FROM feedback_items
      WHERE community_id = $1 AND choice_key IS NOT NULL AND is_hidden = false
      GROUP BY choice_key, choice_version`,
    [community.id]
  );
  for (const r of oc.rows) {
    commentsByKey.set(`${r.choice_key}:${r.choice_version}`, r.n);
  }

  // Resolve the example questions (external ids → a visible card in THIS community).
  const exIds = new Set();
  for (const c of sheet.choices) if (c.example && Array.isArray(c.example.questions)) for (const q of c.example.questions) exIds.add(q);
  const exampleByExt = await resolveExampleQuestions(client, community.id, [...exIds], sheet.sourceKey || null);

  // "Other ways of doing this": the card in another curated community for each way_key,
  // for all choices and versions in one query.
  const cardByWay = await cardsForWayKeys(client, [...new Set(vrows.map((v) => v.way_key).filter(Boolean))], community.id);
  const choices = [];
  for (const sc of sheet.choices) {
    const vers = versionsByKey.get(sc.key) || [];
    const current = vers.find((v) => v.ended_at === null) || (vers.length ? vers[vers.length - 1] : null);
    const earlier = vers.filter((v) => current && v.version < current.version).sort((a, b) => b.version - a.version);

    const exampleQuestions = (sc.example && Array.isArray(sc.example.questions))
      ? sc.example.questions.map((q) => exampleByExt.get(q)).filter(Boolean)
      : [];

    // Other ways: try the current way_key, then fall back to earlier versions'.
    let otherWay = null;
    const tryKeys = [];
    if (current && current.way_key) tryKeys.push(current.way_key);
    for (const e of earlier) if (e.way_key && !tryKeys.includes(e.way_key)) tryKeys.push(e.way_key);
    for (const wk of tryKeys) {
      otherWay = cardByWay.get(wk) || null;
      if (otherWay) break;
    }

    choices.push({
      key: sc.key,
      group: sc.group,
      question: current ? current.question : sc.question,
      here: current ? current.here : sc.here,
      result: current ? current.result : sc.result,
      way: current ? current.way : sc.way,
      wayDisplay: toolDisplay(current ? current.way : sc.way),
      version: current ? current.version : 1,
      since: (current && current.version > 1) ? current.started_at : null,
      comments: current ? (commentsByKey.get(`${sc.key}:${current.version}`) || 0) : 0,
      example: sc.example ? { note: sc.example.note, questions: exampleQuestions } : null,
      otherWay,
      earlier: earlier.map((e) => ({
        version: e.version,
        here: e.here,
        result: e.result,
        way: e.way,
        wayDisplay: toolDisplay(e.way),
        until: e.ended_at,
        comments: commentsByKey.get(`${sc.key}:${e.version}`) || 0,
      })),
    });
  }
  base.choices = choices;
  return base;
}

// Resolve example external question ids → { name, conceptId, path } via this
// community's import_map, keeping only visible edges. One query + one name lookup.
async function resolveExampleQuestions(client, communityId, extIds, sourceKey) {
  const out = new Map();
  if (!extIds.length) return out;
  const res = await client.query(
    `SELECT im.external_id, e.id AS edge_id, e.child_id AS concept_id, e.graph_path, c.name
       FROM import_map im
       JOIN import_sources s ON s.id = im.source_id AND s.community_id = $1
       JOIN edges e ON e.id = im.edge_id
       JOIN concepts c ON c.id = e.child_id
      WHERE im.kind = 'question' AND im.external_id = ANY($2::text[])
        AND ($3::text IS NULL OR s.source_key = $3)
        AND ${edgeVisibleSql('e', 'c')}`,
    [communityId, extIds, sourceKey]
  );
  // One external id could map via more than one source row; keep the first visible.
  const pickByExt = new Map();
  for (const r of res.rows) if (!pickByExt.has(r.external_id)) pickByExt.set(r.external_id, r);
  // Names come straight from the row (concepts.name), legal-held edges already
  // excluded by edgeVisibleSql.
  for (const [ext, r] of pickByExt.entries()) {
    out.set(ext, { name: r.name, conceptId: r.concept_id, path: (r.graph_path || []).map(Number) });
  }
  return out;
}

// For each way_key, the card in another curated community whose answer has it (the
// oldest answer wins). Returns Map(way_key → { slug, conceptId, path, edgeId, linkId }). Visible
// answers only. One query.
async function cardsForWayKeys(client, wayKeys, selfCommunityId) {
  const out = new Map();
  if (!wayKeys.length) return out;
  const res = await client.query(
    `SELECT DISTINCT ON (1) ${WAY_KEY_SQL('cl.url')} AS way_key,
            comm.slug, e.child_id AS concept_id, e.graph_path, e.id AS edge_id, cl.id AS link_id
       FROM concept_links cl
       JOIN edges e ON e.id = cl.edge_id
       JOIN concepts c ON c.id = e.child_id
       JOIN communities comm ON comm.id = c.community_id
      WHERE comm.mode = 'curated' AND c.community_id <> $2
        AND ${WAY_KEY_SQL('cl.url')} = ANY($1::text[])
        AND ${answerVisibleSql('cl', 'e', 'c')}
      ORDER BY 1, cl.created_at ASC, cl.id ASC`,
    [wayKeys, selfCommunityId]
  );
  for (const r of res.rows) out.set(r.way_key, { slug: r.slug, conceptId: r.concept_id, path: (r.graph_path || []).map(Number), edgeId: r.edge_id, linkId: r.link_id });
  return out;
}

// For the import window: when neither the owner nor the file gives a link to the tool,
// the window asks for one. Returns null, or { method } — what is stored, so that saving
// the link keeps it.
async function missingToolLink(client, communityId, data) {
  if (data && data.tool && data.tool.url) return null;
  const c = (await client.query("SELECT method, choices_sheet->'tool'->>'url' AS sheet_url FROM communities WHERE id = $1", [communityId])).rows[0];
  const method = (c && c.method) || {};
  if (method.tool_url && String(method.tool_url).trim()) return null;
  // A file with its own choices replaces the sheet, so the old sheet's link would go.
  if (!data && c && c.sheet_url) return null;
  return { method };
}

// ── "Used in" on answers ───────────────────────────────────────────────────
// Given answer rows [{ id, url }] in a curated community, attach
// `usedIn: [{ name, slug, key, until }]` (until null = currently used; set = used
// before, the day it moved on). The community itself is excluded. One query for all
// answers on the page. Mutates and returns the rows.
async function attachUsedIn(answers, selfCommunityId) {
  if (!answers || !answers.length) return answers;
  const keyByUrl = new Map();
  const keys = new Set();
  for (const a of answers) {
    if (!a || !a.url) continue;
    const wk = wayKey(a.url);
    if (wk) { keyByUrl.set(a.url, wk); keys.add(wk); }
  }
  if (!keys.size) { for (const a of answers) if (a) a.usedIn = []; return answers; }

  const res = await pool.query(
    `SELECT v.way_key, v.choice_key, c.name, c.slug,
            bool_or(v.ended_at IS NULL) AS has_current,
            to_char(max(v.ended_at), 'YYYY-MM-DD') AS last_ended
       FROM community_choice_versions v
       JOIN communities c ON c.id = v.community_id AND c.mode = 'curated'
      WHERE v.way_key = ANY($1::text[]) AND v.community_id <> $2
      GROUP BY v.way_key, v.choice_key, c.name, c.slug`,
    [[...keys], selfCommunityId]
  );
  const byKey = new Map();
  for (const r of res.rows) {
    if (!byKey.has(r.way_key)) byKey.set(r.way_key, []);
    byKey.get(r.way_key).push({
      name: r.name,
      slug: r.slug,
      key: r.choice_key,
      until: r.has_current ? null : r.last_ended,
    });
  }
  for (const a of answers) {
    if (!a) continue;
    const wk = a.url ? keyByUrl.get(a.url) : null;
    const list = (wk && byKey.get(wk)) ? byKey.get(wk) : [];
    // Active first, then moved-on; within each, by name.
    a.usedIn = [...list].sort((x, y) => {
      const ax = x.until == null ? 0 : 1;
      const ay = y.until == null ? 0 : 1;
      if (ax !== ay) return ax - ay;
      return String(x.name).localeCompare(String(y.name));
    });
  }
  return answers;
}

module.exports = {
  wayKey,
  WAY_KEY_SQL,
  toolDisplay,
  validateChoicesBlock,
  addressesIn,
  applyChoices,
  previewChoices,
  readPageData,
  missingToolLink,
  attachUsedIn,
};
