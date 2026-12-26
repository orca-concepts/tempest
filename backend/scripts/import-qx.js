#!/usr/bin/env node
/*
 * import-qx.js — local preview importer for question-extraction graphs.
 *
 * Loads a graph.json produced by the separate question-extraction tool
 * (github.com/orca-concepts/question-extraction) into the LOCAL Orca database
 * as a curated community, so the graph can be viewed in the app. This is a
 * developer/preview tool and a first draft of a future in-app import feature.
 * It makes no app changes and runs only against a local database.
 *
 * Usage:
 *   node scripts/import-qx.js <path to graph.json> --community "<name>" --owner <username> [--dry-run] [--replace]
 *
 * See CLAUDE.md / ORCA_STATUS.md for the schema and conventions this follows
 * (graph_path AD #137, single-attribute `question` graphs, curated communities).
 */

const fs = require('fs');
const path = require('path');

// Requiring the pool runs dotenv.config() (from database.js), populating
// process.env exactly as the backend sees it. The pool is lazy: no network
// connection is made until the first query, so the safety check below can bail
// out before ever touching the database.
const pool = require('../src/config/database');

// ---------------------------------------------------------------------------
// Column limits (sourced from backend/src/config/migrate.js and the add-link
// route in votesController.js). comment is TEXT with no app-level cap.
// ---------------------------------------------------------------------------
const NAME_MAX = 255; // concepts.name VARCHAR(255)
const TITLE_MAX = 255; // concept_links.title VARCHAR(255); API substring(0,255)
const URL_MAX = 2048; // votesController add-link: URL max 2048 chars

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = { _: [], community: null, owner: null, dryRun: false, replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--replace') out.replace = true;
    else if (a === '--community') out.community = argv[++i];
    else if (a === '--owner') out.owner = argv[++i];
    else if (a.startsWith('--')) {
      console.error(`Unknown flag: ${a}`);
      process.exit(1);
    } else out._.push(a);
  }
  return out;
}

function usageAndExit() {
  console.error(
    'Usage: node scripts/import-qx.js <path to graph.json> --community "<name>" --owner <username> [--dry-run] [--replace]'
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Safety: refuse to run unless the database host is local and NODE_ENV is not
// production. The host is read from the SAME config the backend uses
// (DATABASE_URL if set, else DB_HOST, else 'localhost').
// ---------------------------------------------------------------------------
function getDbHost() {
  if (process.env.DATABASE_URL) {
    try {
      return new URL(process.env.DATABASE_URL).hostname;
    } catch (e) {
      return null;
    }
  }
  return process.env.DB_HOST || 'localhost';
}

function assertLocalOnly() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  if (nodeEnv === 'production') {
    console.error('Refusing to run: NODE_ENV is "production". This tool is local-only.');
    process.exit(1);
  }
  const host = getDbHost();
  const localHosts = ['localhost', '127.0.0.1'];
  if (!host || !localHosts.includes(host)) {
    console.error(
      `Refusing to run: database host "${host}" is not local. ` +
        'This tool only operates against localhost / 127.0.0.1.'
    );
    process.exit(1);
  }
  return host;
}

// ---------------------------------------------------------------------------
// Slug generation — mirrors slugify() in communitiesController.js.
// ---------------------------------------------------------------------------
function slugify(name) {
  return (
    String(name)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 255) || 'community'
  );
}

// ---------------------------------------------------------------------------
// Shorten a string to fit a column limit at a word boundary, ending with "…".
// Returns { value, shortened }. The "…" counts toward the limit.
// ---------------------------------------------------------------------------
function shortenAtWord(str, max) {
  const s = String(str);
  if (s.length <= max) return { value: s, shortened: false };
  // Reserve one char for the ellipsis.
  let cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  cut = cut.replace(/\s+$/, '');
  return { value: cut + '…', shortened: true };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const graphPathArg = args._[0];
  if (!graphPathArg || !args.community || !args.owner) usageAndExit();

  const host = assertLocalOnly();

  // Load and validate the graph file.
  const absGraphPath = path.resolve(graphPathArg);
  if (!fs.existsSync(absGraphPath)) {
    console.error(`graph.json not found: ${absGraphPath}`);
    process.exit(1);
  }
  let graph;
  try {
    graph = JSON.parse(fs.readFileSync(absGraphPath, 'utf8'));
  } catch (e) {
    console.error(`Could not parse graph.json: ${e.message}`);
    process.exit(1);
  }
  const allNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const papers = Array.isArray(graph.papers) ? graph.papers : [];
  const paperById = new Map(papers.map((p) => [p.id, p]));

  // Import only active nodes.
  const nodes = allNodes.filter((n) => n && n.status === 'active');
  const byId = new Map(nodes.map((n) => [n.id, n]));

  console.log('='.repeat(70));
  console.log('import-qx — question-extraction graph importer (LOCAL PREVIEW)');
  console.log('='.repeat(70));
  console.log(`Database host:   ${host}  (NODE_ENV=${process.env.NODE_ENV || 'development'})`);
  console.log(`Graph file:      ${absGraphPath}`);
  console.log(`Community name:  ${args.community}`);
  console.log(`Owner:           ${args.owner}`);
  console.log(`Mode:            ${args.dryRun ? 'DRY RUN (rolls back)' : 'COMMIT'}${args.replace ? ' · --replace' : ''}`);
  console.log(
    `Nodes:           ${nodes.length} active of ${allNodes.length} total ` +
      `(${nodes.filter((n) => n.kind === 'open').length} open, ${nodes.filter((n) => n.kind === 'closed').length} closed), ` +
      `${papers.length} papers`
  );
  console.log('');

  const shortened = []; // { kind, nodeId, from, to }
  const warnings = [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // --- Resolve owner ---
    const ownerRow = await client.query(
      'SELECT id, username FROM users WHERE LOWER(username) = LOWER($1)',
      [args.owner]
    );
    if (ownerRow.rows.length === 0) {
      throw new Error(`No local user with username "${args.owner}".`);
    }
    const ownerId = ownerRow.rows[0].id;

    // --- Resolve the `question` attribute ---
    const attrRow = await client.query("SELECT id FROM attributes WHERE name = 'question'");
    if (attrRow.rows.length === 0) {
      throw new Error("The 'question' attribute is not seeded. Run `npm run migrate` first.");
    }
    const attributeId = attrRow.rows[0].id;

    // --- Handle an existing community of the same name ---
    const trimmedName = String(args.community).trim();
    const existing = await client.query(
      'SELECT id, slug FROM communities WHERE LOWER(name) = LOWER($1)',
      [trimmedName]
    );
    if (existing.rows.length > 0) {
      if (!args.replace) {
        throw new Error(
          `A community named "${trimmedName}" already exists (slug "${existing.rows[0].slug}"). ` +
            'Choose another name, or pass --replace to hard-delete it and re-import (local only).'
        );
      }
      // --replace: hard-delete that community and everything in it. Guarded by
      // assertLocalOnly() above. concept_links cascade from edges; edges and
      // community_owners cascade, but concepts.community_id has no ON DELETE
      // CASCADE, so delete edges + concepts explicitly before the community.
      const victimId = existing.rows[0].id;
      const delEdges = await client.query(
        'DELETE FROM edges WHERE child_id IN (SELECT id FROM concepts WHERE community_id = $1)',
        [victimId]
      );
      const delConcepts = await client.query('DELETE FROM concepts WHERE community_id = $1', [victimId]);
      await client.query('DELETE FROM community_owners WHERE community_id = $1', [victimId]);
      await client.query('DELETE FROM communities WHERE id = $1', [victimId]);
      console.log(
        `--replace: removed existing community "${trimmedName}" ` +
          `(${delConcepts.rowCount} concepts, ${delEdges.rowCount} edges, and their links).`
      );
      console.log('');
    }

    // --- Create the curated community with an app-style unique slug ---
    const baseSlug = slugify(trimmedName);
    let slug = baseSlug;
    let suffix = 2;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const clash = await client.query('SELECT id FROM communities WHERE LOWER(slug) = LOWER($1)', [slug]);
      if (clash.rows.length === 0) break;
      slug = `${baseSlug}-${suffix++}`;
    }

    const commInsert = await client.query(
      `INSERT INTO communities (name, slug, description, mode, created_by)
       VALUES ($1, $2, $3, 'curated', $4)
       RETURNING id`,
      [
        trimmedName,
        slug,
        `Imported from the question-extraction tool (${path.basename(absGraphPath)}).`,
        ownerId,
      ]
    );
    const communityId = commInsert.rows[0].id;

    await client.query(
      `INSERT INTO community_owners (community_id, user_id, added_by, is_lead)
       VALUES ($1, $2, $2, true) ON CONFLICT DO NOTHING`,
      [communityId, ownerId]
    );

    // --- Create a concept per distinct (shortened) question text ---
    // nodeId -> conceptId ; normalizedName -> conceptId (reuse on repeat)
    const nodeConceptId = new Map();
    const conceptByNorm = new Map();
    let conceptsCreated = 0;

    for (const node of nodes) {
      const { value: name, shortened: wasShortened } = shortenAtWord(node.question, NAME_MAX);
      if (wasShortened) shortened.push({ kind: 'question', nodeId: node.id, from: node.question, to: name });
      const norm = name.trim().toLowerCase();
      let conceptId = conceptByNorm.get(norm);
      if (!conceptId) {
        const ins = await client.query(
          'INSERT INTO concepts (name, created_by, community_id) VALUES ($1, $2, $3) RETURNING id',
          [name, ownerId, communityId]
        );
        conceptId = ins.rows[0].id;
        conceptByNorm.set(norm, conceptId);
        conceptsCreated++;
      }
      nodeConceptId.set(node.id, conceptId);
    }

    // --- Create edges (one per placement) in topological order ---
    // nodeId -> [{ edgeId, graphPath: int[] }]
    const placements = new Map();
    const edgeKeys = new Set(); // dedupe `${parent}|${child}|${path}`
    const processed = new Set();
    let edgesCreated = 0;

    async function insertEdge(parentConceptId, childConceptId, graphPath) {
      const key = `${parentConceptId == null ? 'root' : parentConceptId}|${childConceptId}|${graphPath.join(',')}`;
      if (edgeKeys.has(key)) return null; // identical placement already made
      edgeKeys.add(key);
      const ins = await client.query(
        'INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by) VALUES ($1, $2, $3::integer[], $4, $5) RETURNING id',
        [parentConceptId, childConceptId, graphPath, attributeId, ownerId]
      );
      edgesCreated++;
      return ins.rows[0].id;
    }

    // Iterate to a fixpoint: a node is ready once every parent that exists in
    // the active set has its placements computed. Roots (no parent_ids) are
    // ready immediately.
    let progress = true;
    while (progress) {
      progress = false;
      for (const node of nodes) {
        if (processed.has(node.id)) continue;
        const parentIds = Array.isArray(node.parent_ids) ? node.parent_ids : [];
        const resolvableParents = parentIds.filter((pid) => byId.has(pid));

        if (parentIds.length === 0) {
          // Root placement.
          const childConceptId = nodeConceptId.get(node.id);
          const edgeId = await insertEdge(null, childConceptId, []);
          const list = placements.get(node.id) || [];
          if (edgeId) list.push({ edgeId, graphPath: [] });
          placements.set(node.id, list);
          processed.add(node.id);
          progress = true;
          continue;
        }

        // Child: all resolvable parents must be processed first.
        const ready = resolvableParents.every((pid) => processed.has(pid));
        if (!ready) continue;

        const childConceptId = nodeConceptId.get(node.id);
        const list = placements.get(node.id) || [];
        for (const pid of resolvableParents) {
          const parentConceptId = nodeConceptId.get(pid);
          for (const pp of placements.get(pid) || []) {
            // graph_path is root-to-parent inclusive: parent edge's path + the
            // parent concept id (AD #137). Never append the parent separately.
            const graphPath = pp.graphPath.concat(parentConceptId);
            if (graphPath.includes(childConceptId)) {
              warnings.push(`Skipped cyclic placement of node ${node.id} under ${pid} (would repeat a concept in its own path).`);
              continue;
            }
            const edgeId = await insertEdge(parentConceptId, childConceptId, graphPath);
            if (edgeId) list.push({ edgeId, graphPath });
          }
        }
        placements.set(node.id, list);
        processed.add(node.id);
        progress = true;
      }
    }

    // Any node left unprocessed could not be reached (cycle or stranded under
    // non-active parents).
    for (const node of nodes) {
      if (!processed.has(node.id)) {
        warnings.push(`Node ${node.id} was not placed (no resolvable parent path; likely a cycle or an inactive parent).`);
      }
    }

    // --- Answers: each answer of a closed node becomes a concept_links row on
    // every edge (placement) of that node ---
    let answersCreated = 0;
    for (const node of nodes) {
      if (node.kind !== 'closed' || !Array.isArray(node.answers) || node.answers.length === 0) continue;
      const nodePlacements = placements.get(node.id) || [];
      if (nodePlacements.length === 0) continue;

      for (const ans of node.answers) {
        const paper = paperById.get(ans.paper_id);
        if (!paper) {
          warnings.push(`Node ${node.id}: answer references unknown paper_id "${ans.paper_id}" — skipped.`);
          continue;
        }
        if (!paper.link) {
          warnings.push(`Node ${node.id}: paper "${ans.paper_id}" has no link — answer skipped (url is required).`);
          continue;
        }

        const urlRes = shortenAtWord(paper.link, URL_MAX);
        if (urlRes.shortened) shortened.push({ kind: 'url', nodeId: node.id, from: paper.link, to: urlRes.value });
        const titleRes = shortenAtWord(paper.title || paper.link, TITLE_MAX);
        if (titleRes.shortened) shortened.push({ kind: 'title', nodeId: node.id, from: paper.title, to: titleRes.value });

        const publishedOn = paper.published ? String(paper.published).trim() || null : null;
        const comment = ans.answer != null ? String(ans.answer) : null; // comment is TEXT — no cap

        for (const pp of nodePlacements) {
          await client.query(
            `INSERT INTO concept_links (edge_id, url, title, comment, published_on, added_by)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [pp.edgeId, urlRes.value, titleRes.value, comment, publishedOn, ownerId]
          );
          answersCreated++;
        }
      }
    }

    // --- Finish ---
    if (args.dryRun) {
      await client.query('ROLLBACK');
    } else {
      await client.query('COMMIT');
    }

    // --- Report ---
    console.log('-'.repeat(70));
    console.log(`Concepts created: ${conceptsCreated}`);
    console.log(`Edges created:    ${edgesCreated}`);
    console.log(`Answers created:  ${answersCreated}`);
    console.log('');

    if (shortened.length > 0) {
      console.log(`Shortened items (${shortened.length}):`);
      for (const s of shortened) {
        console.log(`  [${s.kind}] node ${s.nodeId}`);
        console.log(`    from: ${s.from}`);
        console.log(`    to:   ${s.to}`);
      }
      console.log('');
    } else {
      console.log('Shortened items: none');
      console.log('');
    }

    if (warnings.length > 0) {
      console.log(`Warnings (${warnings.length}):`);
      for (const w of warnings) console.log(`  - ${w}`);
      console.log('');
    }

    console.log(`Share link path:  /c/${slug}`);
    console.log('');
    if (args.dryRun) {
      console.log('DRY RUN complete — transaction rolled back, no rows written.');
    } else {
      console.log('Import complete — committed.');
    }
    console.log('='.repeat(70));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('');
    console.error(`Import failed (transaction rolled back): ${err.message}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {
    /* ignore */
  }
  process.exit(1);
});
