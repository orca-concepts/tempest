// Phase 75c: copying a community. The one place the copy is defined, used by both
// the dry run (counts only) and the real copy, so the preview and the result can
// never disagree. All work is set-based (temp mapping tables + insert-select) —
// never one query per question or answer.
//
// A copy is always a CURATED community whose only owner is the copier. It carries
// the source's visible questions + structure, answers/links (as curated answers),
// tags, and raised-by. It never carries votes, feedback, owners beyond the copier,
// import bookkeeping, flags, moderation, or graph tabs.
//
// "Visible" = an edge that is itself not hidden, not soft-deleted and not
// legal-held, with no hidden / soft-deleted / legal-held edge anywhere above it.
// We find these by descending from the roots only through visible edges (the same
// rule as Phase 75a search placements).

const pool = require('../config/database');
const { writeBaseline } = require('./changeHistory');
const communityChoices = require('./communityChoices');

// Mutable so tests can lower the cap without a real 20,000-edge community.
const config = {
  maxEdges: 20000,
  maxCopiesPerDay: 10,
  windowMs: 24 * 60 * 60 * 1000,
};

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

// Materialise the source community's visible edges into a TEMP table `vedges`
// (ON COMMIT DROP). Columns mirror what the copy needs.
async function materialiseVisibleEdges(client, srcId) {
  await client.query(
    `CREATE TEMP TABLE vedges ON COMMIT DROP AS
     WITH RECURSIVE visible_tree AS (
       SELECT e.id, e.child_id, e.parent_id, e.graph_path, e.attribute_id, e.created_by
         FROM edges e
         JOIN concepts c ON c.id = e.child_id
        WHERE e.parent_id IS NULL AND e.graph_path = '{}' AND c.community_id = $1
          AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
       UNION ALL
       SELECT e.id, e.child_id, e.parent_id, e.graph_path, e.attribute_id, e.created_by
         FROM edges e
         JOIN visible_tree vt ON e.parent_id = vt.child_id
          AND e.graph_path = vt.graph_path || vt.child_id
        WHERE e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
     )
     SELECT id, child_id, parent_id, graph_path, attribute_id, created_by FROM visible_tree`,
    [srcId]
  );
}

// Counts over the materialised vedges + the source. Identical in dry run and real
// copy because both read the same vedges table and unchanged source rows.
async function gatherCounts(client, srcId, mode) {
  const questions = (await client.query('SELECT COUNT(*)::int AS c FROM vedges')).rows[0].c;
  const answers = (await client.query(
    `SELECT COUNT(*)::int AS c FROM concept_links cl JOIN vedges v ON v.id = cl.edge_id WHERE cl.legal_hold = false`
  )).rows[0].c;
  const tagGroups = mode === 'curated'
    ? (await client.query('SELECT COUNT(*)::int AS c FROM tag_groups WHERE community_id = $1', [srcId])).rows[0].c
    : 0;
  const raisedBy = (await client.query(
    `SELECT COUNT(*)::int AS c FROM edge_raised_by rb JOIN vedges v ON v.id = rb.edge_id`
  )).rows[0].c;
  // Phase 84a-3: how many import sources the copy will carry (so it can be updated
  // from newer files with the same source.key). Open sources never have any.
  const importSources = (await client.query(
    'SELECT COUNT(*)::int AS c FROM import_sources WHERE community_id = $1', [srcId]
  )).rows[0].c;
  // Phase 85a: links, approaches and code links the copy carries (both ends copied).
  const codeLinks = (await client.query(
    `SELECT COUNT(*)::int AS c FROM concept_links cl JOIN vedges v ON v.id = cl.edge_id WHERE cl.legal_hold = false AND cl.code_url IS NOT NULL`
  )).rows[0].c;
  const graphLinks = (await client.query(
    `SELECT COUNT(*)::int AS c FROM graph_links gl
       WHERE gl.community_id = $1 AND (
         (gl.kind = 'drawn_from' AND gl.from_edge_id IN (SELECT id FROM vedges) AND gl.to_edge_id IN (SELECT id FROM vedges))
      OR (gl.kind = 'names' AND gl.from_link_id IN (SELECT cl.id FROM concept_links cl JOIN vedges v ON v.id = cl.edge_id WHERE cl.legal_hold = false))
      OR (gl.kind = 'bears_on' AND gl.from_link_id IN (SELECT cl.id FROM concept_links cl JOIN vedges v ON v.id = cl.edge_id WHERE cl.legal_hold = false)
                              AND gl.to_link_id   IN (SELECT cl.id FROM concept_links cl JOIN vedges v ON v.id = cl.edge_id WHERE cl.legal_hold = false)) )`,
    [srcId]
  )).rows[0].c;
  const approachSets = (await client.query(
    `SELECT COUNT(*)::int AS c FROM approach_sets s WHERE s.edge_id IN (SELECT id FROM vedges)`
  )).rows[0].c;
  const skip = (await client.query(
    `SELECT
        COUNT(*) FILTER (WHERE e.legal_hold)::int AS skipped_legal,
        COUNT(*) FILTER (WHERE NOT e.legal_hold AND (e.is_hidden OR e.deleted_at IS NOT NULL))::int AS skipped_hidden
       FROM edges e JOIN concepts c ON c.id = e.child_id
      WHERE c.community_id = $1`,
    [srcId]
  )).rows[0];
  return {
    questions,
    answers,
    tagGroups,
    raisedBy,
    importSources,
    codeLinks,
    graphLinks,
    approachSets,
    skippedHidden: skip.skipped_hidden,
    skippedLegalHold: skip.skipped_legal,
    sourceMode: mode,
  };
}

// Ensure a unique slug (append -2, -3, ... on collision), within the transaction.
async function uniqueSlug(client, name) {
  const base = slugify(name);
  let slug = base;
  let suffix = 2;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const clash = await client.query('SELECT 1 FROM communities WHERE LOWER(slug) = LOWER($1)', [slug]);
    if (clash.rows.length === 0) break;
    slug = `${base}-${suffix++}`;
  }
  return slug;
}

// Perform the copy inside an already-open transaction. For a dry run, nothing is
// created — only counts are returned (the caller rolls back). The too_large check
// runs in both paths (the preview must refuse what the real copy would refuse).
// Returns { counts, community? }.
async function performCopy(client, { srcId, srcMode, name, description, userId, dryRun, differs }) {
  await materialiseVisibleEdges(client, srcId);

  const edgeCount = (await client.query('SELECT COUNT(*)::int AS c FROM vedges')).rows[0].c;
  if (edgeCount > config.maxEdges) {
    const err = new Error('too_large');
    err.copyCode = 'too_large';
    err.maxEdges = config.maxEdges;
    throw err;
  }

  const counts = await gatherCounts(client, srcId, srcMode);
  if (dryRun) return { counts };

  // ── New community (always curated) + the copier as its only owner ──
  const slug = await uniqueSlug(client, name);
  const commIns = await client.query(
    `INSERT INTO communities (name, slug, description, mode, created_by, copied_from_id, copied_from_name, copied_at)
     VALUES ($1, $2, $3, 'curated', $4, $5, $6, CURRENT_TIMESTAMP)
     RETURNING id, name, slug`,
    [name, slug, description || null, userId, srcId, (await client.query('SELECT name FROM communities WHERE id = $1', [srcId])).rows[0].name]
  );
  const newCid = commIns.rows[0].id;
  // Phase 78b: the copier is the copy's only owner and its lead.
  await client.query(
    `INSERT INTO community_owners (community_id, user_id, added_by, is_lead) VALUES ($1, $2, $2, true)`,
    [newCid, userId]
  );

  // Phase 84b: an optional "What will you do differently?" becomes the copy's only
  // method part (method.differs). The original's other method parts are NOT copied —
  // they describe someone else's work. Validation (string, ≤300) is the controller's.
  const differsText = differs != null ? String(differs).trim() : '';
  if (differsText) {
    await client.query(
      `UPDATE communities SET method = $1::jsonb, method_updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [JSON.stringify({ differs: differsText }), newCid]
    );
  }

  // ── Concepts: one new concept per distinct source concept used by a visible
  // edge (same name). The copier is the creator of everything in the copy (Phase 75c
  // revised). Map old→new by name (unique per community). ──
  await client.query(
    `INSERT INTO concepts (name, community_id, created_by)
     SELECT c.name, $1, $2
       FROM concepts c
      WHERE c.id IN (SELECT DISTINCT child_id FROM vedges)`,
    [newCid, userId]
  );
  await client.query(
    `CREATE TEMP TABLE cmap ON COMMIT DROP AS
       SELECT oldc.id AS old_id, newc.id AS new_id
         FROM concepts oldc
         JOIN concepts newc ON newc.community_id = $1 AND LOWER(newc.name) = LOWER(oldc.name)
        WHERE oldc.id IN (SELECT DISTINCT child_id FROM vedges)`,
    [newCid]
  );

  // ── Edges: stage the remapped rows (parent, child, graph_path through cmap),
  // insert them, then map old edge → new edge by (new child, new path, attribute). ──
  await client.query(
    `CREATE TEMP TABLE estage ON COMMIT DROP AS
       SELECT v.id AS old_edge,
              pm.new_id AS new_parent,
              cm.new_id AS new_child,
              COALESCE((
                SELECT array_agg(gm.new_id ORDER BY g.ord)
                  FROM unnest(v.graph_path) WITH ORDINALITY AS g(elem, ord)
                  JOIN cmap gm ON gm.old_id = g.elem
              ), '{}')::int[] AS new_path,
              v.attribute_id
         FROM vedges v
         JOIN cmap cm ON cm.old_id = v.child_id
         LEFT JOIN cmap pm ON pm.old_id = v.parent_id`
  );
  // created_by = the copier (Phase 75c revised).
  await client.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by)
     SELECT new_parent, new_child, new_path, attribute_id, $1 FROM estage`,
    [userId]
  );
  await client.query(
    `CREATE TEMP TABLE emap ON COMMIT DROP AS
       SELECT es.old_edge, e.id AS new_edge
         FROM estage es
         JOIN edges e ON e.child_id = es.new_child
          AND e.graph_path = es.new_path
          AND e.attribute_id = es.attribute_id
         JOIN concepts nc ON nc.id = e.child_id AND nc.community_id = $1`,
    [newCid]
  );

  // ── Answers (concept_links, not legal-held). Fields kept per the spec; no votes
  // or addenda; created_at defaults to now. The copier becomes the poster
  // (added_by); the first poster is kept in original_added_by — COALESCE so a copy
  // of a copy still credits the first poster (Phase 75c revised).
  //
  // An explicit old→new link map (lmap) is built by pre-assigning new ids from the
  // concept_links id sequence, then inserting with those ids. This replaces matching
  // old to new links by content: concept_links has no uniqueness on (edge_id, url),
  // so two identical answers on one edge would each match both new rows and could
  // duplicate a link_tags primary key, failing the whole copy. ──
  await client.query(
    `CREATE TEMP TABLE lmap ON COMMIT DROP AS
       SELECT cl.id AS old_link,
              nextval(pg_get_serial_sequence('concept_links', 'id'))::int AS new_link,
              em.new_edge, cl.url, cl.title, cl.comment, cl.published_on, cl.publisher, cl.code_url, cl.source_location,
              COALESCE(cl.original_added_by, cl.added_by) AS original_added_by
         FROM concept_links cl
         JOIN emap em ON em.old_edge = cl.edge_id
        WHERE cl.legal_hold = false`
  );
  await client.query(
    `INSERT INTO concept_links (id, edge_id, url, title, comment, published_on, publisher, code_url, source_location, added_by, original_added_by)
     SELECT new_link, new_edge, url, title, comment, published_on, publisher, code_url, source_location, $1, original_added_by FROM lmap`,
    [userId]
  );

  // ── Tags + raised-by (curated sources only; open sources have none). ──
  if (srcMode === 'curated') {
    // Groups (map old→new by name, unique per community).
    await client.query(
      `INSERT INTO tag_groups (community_id, name, applies_to, multi, show_on_cards, position, created_by)
       SELECT $1, name, applies_to, multi, show_on_cards, position, $3
         FROM tag_groups WHERE community_id = $2`,
      [newCid, srcId, userId]
    );
    await client.query(
      `CREATE TEMP TABLE gmap ON COMMIT DROP AS
         SELECT og.id AS old_group, ng.id AS new_group
           FROM tag_groups og
           JOIN tag_groups ng ON ng.community_id = $1 AND LOWER(ng.name) = LOWER(og.name)
          WHERE og.community_id = $2`,
      [newCid, srcId]
    );
    // Values (map old→new by group + label, unique per group).
    await client.query(
      `INSERT INTO tag_values (group_id, label, position)
       SELECT gm.new_group, v.label, v.position
         FROM tag_values v JOIN gmap gm ON gm.old_group = v.group_id`
    );
    await client.query(
      `CREATE TEMP TABLE vmap ON COMMIT DROP AS
         SELECT ov.id AS old_value, nv.id AS new_value
           FROM tag_values ov
           JOIN gmap gm ON gm.old_group = ov.group_id
           JOIN tag_values nv ON nv.group_id = gm.new_group AND LOWER(nv.label) = LOWER(ov.label)`
    );
    // Edge tags — added_by = the copier (Phase 75c revised).
    await client.query(
      `INSERT INTO edge_tags (edge_id, value_id, added_by)
       SELECT em.new_edge, vm.new_value, $1
         FROM edge_tags et
         JOIN emap em ON em.old_edge = et.edge_id
         JOIN vmap vm ON vm.old_value = et.value_id
       ON CONFLICT DO NOTHING`,
      [userId]
    );
    // Link tags — use the explicit old→new link map (lmap), so each old link's tags
    // land only on its own new link even when two identical answers share an edge.
    // added_by on the new tag = the copier.
    await client.query(
      `INSERT INTO link_tags (link_id, value_id, added_by)
       SELECT lm.new_link, vm.new_value, $1
         FROM link_tags lt
         JOIN lmap lm ON lm.old_link = lt.link_id
         JOIN vmap vm ON vm.old_value = lt.value_id
       ON CONFLICT DO NOTHING`,
      [userId]
    );
    // Raised-by — added_by = the copier (Phase 75c revised).
    await client.query(
      `INSERT INTO edge_raised_by (edge_id, url, title, added_by)
       SELECT em.new_edge, rb.url, rb.title, $1
         FROM edge_raised_by rb
         JOIN emap em ON em.old_edge = rb.edge_id
       ON CONFLICT (edge_id, url) DO NOTHING`,
      [userId]
    );

    // ── Phase 84a-3: carry the import record, so a newer file with the same
    // source.key UPDATES the copy instead of adding everything again. Done inside the
    // curated block because only curated sources are ever imported into (open
    // communities have no import_sources), and because the import_map copy references
    // gmap/vmap, which exist only here. import_runs is NOT copied; last_run_id is NULL.
    await client.query(
      `INSERT INTO import_sources (community_id, source_key, created_by)
       SELECT $1, source_key, $2 FROM import_sources WHERE community_id = $3`,
      [newCid, userId, srcId]
    );
    await client.query(
      `CREATE TEMP TABLE smap ON COMMIT DROP AS
         SELECT os.id AS old_source, ns.id AS new_source
           FROM import_sources os
           JOIN import_sources ns ON ns.community_id = $1 AND ns.source_key = os.source_key
          WHERE os.community_id = $2`,
      [newCid, srcId]
    );
    // Translate each map row through the copy's id maps. A question/answer row is
    // always kept, but a row for an item that was NOT copied (hidden, deleted,
    // legally held, or beneath one of those) carries only source_id/kind/external_id
    // with every text/parent/hash/raised-by field NULL — so the copier never receives
    // the wording of a removed item, and the importer treats it as deleted (the file
    // cannot bring it back). A tag group/value that was not copied gets no row.
    await client.query(
      `INSERT INTO import_map
         (source_id, kind, external_id, edge_id, link_id, tag_group_id, tag_value_id,
          imported_text, imported_parent, imported_hash, imported_raised_by, last_run_id)
       SELECT sm.new_source, im.kind, im.external_id,
              em.new_edge, lm.new_link, gm.new_group, vm.new_value,
              CASE WHEN (im.kind = 'question' AND em.new_edge IS NOT NULL)
                        OR (im.kind = 'answer' AND lm.new_link IS NOT NULL)
                   THEN im.imported_text ELSE NULL END,
              CASE WHEN (im.kind = 'question' AND em.new_edge IS NOT NULL)
                        OR (im.kind = 'answer' AND lm.new_link IS NOT NULL)
                   THEN im.imported_parent ELSE NULL END,
              CASE WHEN (im.kind = 'question' AND em.new_edge IS NOT NULL)
                        OR (im.kind = 'answer' AND lm.new_link IS NOT NULL)
                   THEN im.imported_hash ELSE NULL END,
              CASE WHEN (im.kind = 'question' AND em.new_edge IS NOT NULL)
                   THEN im.imported_raised_by ELSE NULL END,
              NULL
         FROM import_map im
         JOIN smap sm ON sm.old_source = im.source_id
         LEFT JOIN emap em ON im.kind = 'question' AND em.old_edge = im.edge_id
         LEFT JOIN lmap lm ON im.kind = 'answer'   AND lm.old_link = im.link_id
         LEFT JOIN gmap gm ON im.kind = 'tag_group' AND gm.old_group = im.tag_group_id
         LEFT JOIN vmap vm ON im.kind = 'tag_value' AND vm.old_value = im.tag_value_id
        WHERE im.kind IN ('question', 'answer')
           OR (im.kind = 'tag_group' AND gm.new_group IS NOT NULL)
           OR (im.kind = 'tag_value' AND vm.new_value IS NOT NULL)`
    );

    // ── Phase 85a: graph_links (both ends copied), approaches (with their questions
    // and colours), pointing at the copy's own import_sources row (smap). code_url
    // rode along in lmap above. A later import of the same source updates these.
    // drawn_from needs both edges; bears_on both links; names only its from_link.
    await client.query(
      `INSERT INTO graph_links
         (community_id, source_id, kind, from_edge_id, from_link_id, to_edge_id, to_link_id, relation, text, url, title, position)
       SELECT $1, sm.new_source, gl.kind, fe.new_edge, fl.new_link, te.new_edge, tl.new_link,
              gl.relation, gl.text, gl.url, gl.title, gl.position
         FROM graph_links gl
         JOIN smap sm ON sm.old_source = gl.source_id
         LEFT JOIN emap fe ON fe.old_edge = gl.from_edge_id
         LEFT JOIN emap te ON te.old_edge = gl.to_edge_id
         LEFT JOIN lmap fl ON fl.old_link = gl.from_link_id
         LEFT JOIN lmap tl ON tl.old_link = gl.to_link_id
        WHERE gl.community_id = $2
          AND ( (gl.kind = 'drawn_from' AND fe.new_edge IS NOT NULL AND te.new_edge IS NOT NULL)
             OR (gl.kind = 'names'      AND fl.new_link IS NOT NULL)
             OR (gl.kind = 'bears_on'   AND fl.new_link IS NOT NULL AND tl.new_link IS NOT NULL) )`,
      [newCid, srcId]
    );

    // Approaches: an approach is carried only if it has ≥1 copied question; a set only
    // if it keeps ≥2 such approaches (matching the spec).
    await client.query(
      `CREATE TEMP TABLE acarry ON COMMIT DROP AS
         SELECT a.id AS old_approach, a.set_id AS old_set, a.external_id, a.name, a.description, a.position, a.color
           FROM approaches a
           JOIN approach_sets s ON s.id = a.set_id
           JOIN emap se ON se.old_edge = s.edge_id
          WHERE EXISTS (SELECT 1 FROM approach_questions aq JOIN emap qe ON qe.old_edge = aq.edge_id WHERE aq.approach_id = a.id)`
    );
    await client.query(
      `CREATE TEMP TABLE scarry ON COMMIT DROP AS
         SELECT s.id AS old_set, se.new_edge, sm.new_source, s.kind, s.choice
           FROM approach_sets s
           JOIN emap se ON se.old_edge = s.edge_id
           JOIN smap sm ON sm.old_source = s.source_id
          WHERE (SELECT COUNT(*) FROM acarry ac WHERE ac.old_set = s.id) >= 2`
    );
    await client.query(
      `INSERT INTO approach_sets (edge_id, source_id, kind, choice)
       SELECT new_edge, new_source, kind, choice FROM scarry`
    );
    await client.query(
      `CREATE TEMP TABLE sidmap ON COMMIT DROP AS
         SELECT sc.old_set, ns.id AS new_set FROM scarry sc JOIN approach_sets ns ON ns.edge_id = sc.new_edge`
    );
    await client.query(
      `INSERT INTO approaches (set_id, external_id, name, description, position, color)
       SELECT sm.new_set, ac.external_id, ac.name, ac.description, ac.position, ac.color
         FROM acarry ac JOIN sidmap sm ON sm.old_set = ac.old_set`
    );
    await client.query(
      `CREATE TEMP TABLE aidmap ON COMMIT DROP AS
         SELECT ac.old_approach, na.id AS new_approach
           FROM acarry ac
           JOIN sidmap sm ON sm.old_set = ac.old_set
           JOIN approaches na ON na.set_id = sm.new_set AND na.external_id = ac.external_id`
    );
    await client.query(
      `INSERT INTO approach_questions (approach_id, edge_id)
       SELECT am.new_approach, qe.new_edge
         FROM approach_questions aq
         JOIN aidmap am ON am.old_approach = aq.approach_id
         JOIN emap qe ON qe.old_edge = aq.edge_id`
    );
  }

  // Phase 87a: carry the choices sheet along, with the tool link the original's page
  // shows (method.tool_url, else the sheet's own tool.url — method itself is not
  // copied). Each choice starts at version 1 in the copy; comments are never copied.
  {
    const srcComm = (await client.query('SELECT choices_sheet, method FROM communities WHERE id = $1', [srcId])).rows[0];
    const sheet = srcComm && srcComm.choices_sheet ? srcComm.choices_sheet : null;
    if (sheet && Array.isArray(sheet.choices)) {
      const method = srcComm.method || {};
      const toolUrl = (method.tool_url && String(method.tool_url).trim()) || (sheet.tool && sheet.tool.url) || null;
      const toolName = (method.tool && String(method.tool).trim()) || (sheet.tool && sheet.tool.name) || null;
      // Phase 87b: the copy gets the choices with what can be changed, but no waiting
      // changes (community_choice_changes rows are never copied) and no `followed` —
      // each choice starts fresh at version 1, so the state follows no Orca change.
      const copiedChoices = sheet.choices.map((c) => {
        if (!c.change) return c;
        const { followed, ...rest } = c.change;
        return { ...c, change: rest };
      });
      const newSheet = {
        tool: (toolUrl || toolName) ? { name: toolName || null, url: toolUrl || null } : null,
        sourceKey: sheet.sourceKey || null,
        generatedOn: sheet.generatedOn || null,
        importedAt: sheet.importedAt || null,
        choices: copiedChoices,
        basics: Array.isArray(sheet.basics) ? sheet.basics : [],
      };
      await client.query('UPDATE communities SET choices_sheet = $1::jsonb WHERE id = $2', [JSON.stringify(newSheet), newCid]);
      for (const c of sheet.choices) {
        const wk = c.way ? communityChoices.wayKey(c.way) : null;
        await client.query(
          `INSERT INTO community_choice_versions (community_id, choice_key, version, question, here, result, way, way_key)
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
          [newCid, c.key, c.question, c.here, c.result, c.way, wk]
        );
      }
    }
  }

  // Phase 78a: seed the copy's change history with one `copy` baseline batch — a
  // question_added for each visible edge and an answer_added for each answer, so a
  // later digest/replay has the copy's starting state. Everything in the new
  // community is visible and non-legal-held by construction. (Empty copy → no batch.)
  await writeBaseline(client, { communityId: newCid, userId, source: 'copy', action: 'copy' });

  return { counts, community: { id: newCid, name: commIns.rows[0].name, slug: commIns.rows[0].slug } };
}

module.exports = { config, performCopy, gatherCounts, slugify };
