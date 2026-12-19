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
async function performCopy(client, { srcId, srcMode, name, description, userId, dryRun }) {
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
  await client.query(
    `INSERT INTO community_owners (community_id, user_id, added_by) VALUES ($1, $2, $2)`,
    [newCid, userId]
  );

  // ── Concepts: one new concept per distinct source concept used by a visible
  // edge (same name, created_by kept). Map old→new by name (unique per community). ──
  await client.query(
    `INSERT INTO concepts (name, community_id, created_by)
     SELECT c.name, $1, c.created_by
       FROM concepts c
      WHERE c.id IN (SELECT DISTINCT child_id FROM vedges)`,
    [newCid]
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
              v.attribute_id,
              v.created_by
         FROM vedges v
         JOIN cmap cm ON cm.old_id = v.child_id
         LEFT JOIN cmap pm ON pm.old_id = v.parent_id`
  );
  await client.query(
    `INSERT INTO edges (parent_id, child_id, graph_path, attribute_id, created_by)
     SELECT new_parent, new_child, new_path, attribute_id, created_by FROM estage`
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
  // or addenda; created_at defaults to now. ──
  await client.query(
    `INSERT INTO concept_links (edge_id, url, title, comment, published_on, publisher, added_by)
     SELECT em.new_edge, cl.url, cl.title, cl.comment, cl.published_on, cl.publisher, cl.added_by
       FROM concept_links cl
       JOIN emap em ON em.old_edge = cl.edge_id
      WHERE cl.legal_hold = false`
  );

  // ── Tags + raised-by (curated sources only; open sources have none). ──
  if (srcMode === 'curated') {
    // Groups (map old→new by name, unique per community).
    await client.query(
      `INSERT INTO tag_groups (community_id, name, applies_to, multi, show_on_cards, position, created_by)
       SELECT $1, name, applies_to, multi, show_on_cards, position, created_by
         FROM tag_groups WHERE community_id = $2`,
      [newCid, srcId]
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
    // Edge tags.
    await client.query(
      `INSERT INTO edge_tags (edge_id, value_id, added_by)
       SELECT em.new_edge, vm.new_value, et.added_by
         FROM edge_tags et
         JOIN emap em ON em.old_edge = et.edge_id
         JOIN vmap vm ON vm.old_value = et.value_id
       ON CONFLICT DO NOTHING`
    );
    // Link tags — map the old link to the new link by all copied fields (there is
    // no unique (edge,url) key; duplicate-identical answers are semantically one, so
    // ON CONFLICT DO NOTHING is safe). NULL-safe equality via IS NOT DISTINCT FROM.
    await client.query(
      `INSERT INTO link_tags (link_id, value_id, added_by)
       SELECT nl.id, vm.new_value, lt.added_by
         FROM link_tags lt
         JOIN concept_links ol ON ol.id = lt.link_id
         JOIN emap em ON em.old_edge = ol.edge_id
         JOIN concept_links nl ON nl.edge_id = em.new_edge
          AND nl.url = ol.url
          AND nl.title IS NOT DISTINCT FROM ol.title
          AND nl.comment IS NOT DISTINCT FROM ol.comment
          AND nl.published_on IS NOT DISTINCT FROM ol.published_on
          AND nl.publisher IS NOT DISTINCT FROM ol.publisher
          AND nl.added_by IS NOT DISTINCT FROM ol.added_by
         JOIN vmap vm ON vm.old_value = lt.value_id
       ON CONFLICT DO NOTHING`
    );
    // Raised-by.
    await client.query(
      `INSERT INTO edge_raised_by (edge_id, url, title, added_by)
       SELECT em.new_edge, rb.url, rb.title, rb.added_by
         FROM edge_raised_by rb
         JOIN emap em ON em.old_edge = rb.edge_id
       ON CONFLICT (edge_id, url) DO NOTHING`
    );
  }

  return { counts, community: { id: newCid, name: commIns.rows[0].name, slug: commIns.rows[0].slug } };
}

module.exports = { config, performCopy, gatherCounts, slugify };
