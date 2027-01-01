const pool = require('./database');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { writeBaseline } = require('../utils/changeHistory');

const createTables = async () => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // ============================================================
    // Phase 58a: Drop retired tables (Phase 58 link-based pivot)
    // Documents, corpuses, annotations, messages, citations, and
    // related infrastructure are all retired. concept_links and
    // concept_link_votes are the new home for references.
    // ============================================================

    // Clean up sidebar_items rows that polymorphically reference
    // corpus subscriptions (no FK, so won't cascade)
    await client.query(`
      DELETE FROM sidebar_items WHERE item_type = 'corpus';
    `);

    // Drop retired tables — order handles FK dependencies, CASCADE covers the rest
    await client.query(`DROP TABLE IF EXISTS message_read_status CASCADE`);
    await client.query(`DROP TABLE IF EXISTS messages CASCADE`);
    await client.query(`DROP TABLE IF EXISTS message_threads CASCADE`);
    await client.query(`DROP TABLE IF EXISTS combo_annotation_votes CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_citation_links CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_external_links CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_concept_links_cache CASCADE`);
    await client.query(`DROP TABLE IF EXISTS annotation_color_set_votes CASCADE`);
    await client.query(`DROP TABLE IF EXISTS annotation_votes CASCADE`);
    await client.query(`DROP TABLE IF EXISTS annotation_removal_log CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_annotations CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_favorites CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_invite_tokens CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_authors CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_tag_links CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_tags CASCADE`);
    await client.query(`DROP TABLE IF EXISTS user_corpus_tab_placements CASCADE`);
    await client.query(`DROP TABLE IF EXISTS saved_page_tab_activity CASCADE`);
    await client.query(`DROP TABLE IF EXISTS saved_tree_order_v2 CASCADE`);
    await client.query(`DROP TABLE IF EXISTS corpus_invite_tokens CASCADE`);
    await client.query(`DROP TABLE IF EXISTS corpus_allowed_users CASCADE`);
    await client.query(`DROP TABLE IF EXISTS corpus_subscriptions CASCADE`);
    await client.query(`DROP TABLE IF EXISTS corpus_documents CASCADE`);
    await client.query(`DROP TABLE IF EXISTS documents CASCADE`);
    await client.query(`DROP TABLE IF EXISTS corpuses CASCADE`);
    await client.query(`DROP TABLE IF EXISTS document_subscriptions CASCADE`);
    // copyright tables are still active — do NOT drop
    // Legacy retired tables (already non-functional)
    await client.query(`DROP TABLE IF EXISTS saved_tree_order CASCADE`);
    await client.query(`DROP TABLE IF EXISTS vote_tab_links CASCADE`);
    await client.query(`DROP TABLE IF EXISTS saved_tabs CASCADE`);

    // Drop hide_annotation_warning column (annotation feature retired)
    await client.query(`ALTER TABLE users DROP COLUMN IF EXISTS hide_annotation_warning`);

    console.log('Phase 58a: Dropped retired tables and columns');

    // ============================================================
    // Core schema — tables that survive the Phase 58 pivot
    // ============================================================

    // Enable pg_trgm extension for fuzzy text search (concept name search
    // in conceptsController.searchConcepts). Must run before any index that
    // uses gin_trgm_ops — idx_concepts_name_trgm below.
    await client.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm;`);

    // Users table
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) UNIQUE NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Concepts table
    await client.query(`
      CREATE TABLE IF NOT EXISTS concepts (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        created_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Trigram and lowercase indexes on concepts.name — used by
    // conceptsController.searchConcepts for fuzzy and exact-prefix matching.
    // Requires the pg_trgm extension enabled above.
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concepts_name_trgm
        ON concepts USING GIN (name gin_trgm_ops);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concepts_name_lower
        ON concepts (LOWER(name));
    `);

    // ============================================================
    // Phase 71: Community pages — partition the graph into per-community
    // spaces. Concept identity becomes community-scoped; a normalized_name
    // key powers the cross-community exact-match bridge. All existing
    // concepts bootstrap into a single "General" community.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS communities (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        slug VARCHAR(255) NOT NULL,
        description TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_communities_slug ON communities (LOWER(slug));
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_communities_name ON communities (LOWER(name));
    `);

    // ============================================================
    // Phase 72a: Curated communities — a second, owner-governed mode.
    // `mode` is chosen at creation and fixed ('open' = today's behavior,
    // 'curated' = owner-only writes, no votes). `community_owners` tracks
    // ownership; the creator is backfilled as the first owner.
    // ============================================================
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS mode VARCHAR(16) NOT NULL DEFAULT 'open';
    `);
    // Add the CHECK constraint only if it is absent (idempotent).
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'communities_mode_check'
        ) THEN
          ALTER TABLE communities
            ADD CONSTRAINT communities_mode_check CHECK (mode IN ('open', 'curated'));
        END IF;
      END $$;
    `);

    // Phase 75c: provenance of a copied community. copied_from_id is SET NULL so a
    // copy survives its source's deletion; copied_from_name keeps the source's name
    // at copy time for the attribution line even after that.
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS copied_from_id INTEGER REFERENCES communities(id) ON DELETE SET NULL;
    `);
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS copied_from_name VARCHAR(255);
    `);
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS copied_at TIMESTAMPTZ;
    `);
    // Phase 84b: "How this graph is made". `method` is a JSONB object of optional
    // text parts (differs / papers / placement / answers / checks / tool / tool_url);
    // NULL when nothing is described. `method_updated_at` records the last change.
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS method JSONB;
    `);
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS method_updated_at TIMESTAMPTZ;
    `);
    // Phase 87a: the last imported "choices" block (orca-choices/1, or the
    // choices_sheet part of an orca-import/1 file), stored whole with the time it
    // came in. Gives the page its order, groups, examples and plain rules. Lists of
    // communities must never send it. NULL until a choices file is imported.
    await client.query(`
      ALTER TABLE communities ADD COLUMN IF NOT EXISTS choices_sheet JSONB;
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS community_owners (
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (community_id, user_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_community_owners_user ON community_owners (user_id);
    `);
    // Backfill the creator as owner ONLY for communities that have NO owner rows at
    // all (seeds ownership for pre-Phase-72a data). This runs on every deploy, so it
    // must not re-add a creator who later left or was removed from a community that
    // still has other owners — hence the NOT EXISTS guard, not a blanket insert.
    await client.query(`
      INSERT INTO community_owners (community_id, user_id)
        SELECT c.id, c.created_by
          FROM communities c
         WHERE c.created_by IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM community_owners co WHERE co.community_id = c.id)
        ON CONFLICT DO NOTHING;
    `);

    // Phase 78b: lead owner. Exactly one lead per community; only the lead may
    // remove another owner or must hand off before leaving. The partial unique index
    // is the hard guarantee that a community never has two leads.
    await client.query(`
      ALTER TABLE community_owners ADD COLUMN IF NOT EXISTS is_lead BOOLEAN NOT NULL DEFAULT false;
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_community_owners_lead
        ON community_owners (community_id) WHERE is_lead;
    `);
    // Backfill a lead for each community that has owners and none yet: the creator if
    // still an owner, otherwise the earliest owner by created_at, then user_id.
    // Idempotent — a community that already has a lead is excluded by `needs`, so a
    // second migration changes nothing.
    await client.query(`
      WITH needs AS (
        SELECT community_id FROM community_owners
         GROUP BY community_id HAVING bool_or(is_lead) = false
      ),
      pick AS (
        SELECT DISTINCT ON (co.community_id) co.community_id, co.user_id
          FROM community_owners co
          JOIN needs n ON n.community_id = co.community_id
          JOIN communities comm ON comm.id = co.community_id
         ORDER BY co.community_id,
                  COALESCE(co.user_id = comm.created_by, false) DESC,
                  co.created_at ASC, co.user_id ASC
      )
      UPDATE community_owners o SET is_lead = true
        FROM pick
       WHERE o.community_id = pick.community_id AND o.user_id = pick.user_id;
    `);

    // ============================================================
    // Phase 77: Contributor role for curated communities. A contributor may add
    // root questions, sub-questions and answers, and edit / delete / tag / set
    // raised-by on what THEY added. Owners keep every other power and can edit or
    // delete anything. Mirrors community_owners; an owner outranks a contributor.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS community_contributors (
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (community_id, user_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_community_contributors_user ON community_contributors (user_id);
    `);

    // ============================================================
    // Phase 84c: Related communities an owner has taken off their page. Keyed by
    // (community_id = the page's community, hidden_community_id = the one hidden on
    // it). hidden_by is the owner who hid it (SET NULL if their account is deleted).
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS community_related_hidden (
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        hidden_community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        hidden_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (community_id, hidden_community_id)
      );
    `);

    // Scope concepts to a community + add the normalized match key (immutable
    // expression => valid STORED generated column). Trailing ?/./! stripped so
    // "How does X work?" bridges to "How does X work".
    await client.query(`
      ALTER TABLE concepts ADD COLUMN IF NOT EXISTS community_id INTEGER REFERENCES communities(id);
    `);
    await client.query(`
      ALTER TABLE concepts ADD COLUMN IF NOT EXISTS normalized_name TEXT
        GENERATED ALWAYS AS (
          regexp_replace(regexp_replace(lower(btrim(name)), '\\s+', ' ', 'g'), '[?.!]+$', '')
        ) STORED;
    `);

    // Bootstrap ONLY when migrating pre-existing data: if any concept lacks a
    // community, create a fallback "General" and backfill it so the NOT NULL
    // below can be applied. On a fresh/cleared database there are no orphaned
    // concepts, so no "General" is created — the site starts with zero
    // communities and users create the first one via the Communities UI.
    // Idempotent: the guard is a no-op once every concept has a community.
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM concepts WHERE community_id IS NULL) THEN
          INSERT INTO communities (name, slug, description)
          SELECT 'General', 'general', 'Default community for pre-existing questions.'
          WHERE NOT EXISTS (SELECT 1 FROM communities WHERE LOWER(slug) = 'general');

          UPDATE concepts
          SET community_id = (SELECT id FROM communities WHERE LOWER(slug) = 'general')
          WHERE community_id IS NULL;
        END IF;
      END $$;
    `);
    // Safe on an empty table and a no-op once already applied.
    await client.query(`
      ALTER TABLE concepts ALTER COLUMN community_id SET NOT NULL;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concepts_community ON concepts (community_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concepts_norm ON concepts (normalized_name);
    `);
    // Name is unique WITHIN a community (replaces the old app-level global
    // reuse-by-name; different communities keep independent nodes).
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_concepts_community_name
        ON concepts (community_id, LOWER(name));
    `);

    // Attributes table - stores reusable attribute tags (action, tool, value)
    await client.query(`
      CREATE TABLE IF NOT EXISTS attributes (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) UNIQUE NOT NULL,
        created_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Seed default attributes (action, tool, value, question) if they don't exist
    await client.query(`
      INSERT INTO attributes (name) VALUES ('action'), ('tool'), ('value'), ('question')
      ON CONFLICT (name) DO NOTHING;
    `);

    // Edges table - represents parent-child relationships in specific graph contexts
    await client.query(`
      CREATE TABLE IF NOT EXISTS edges (
        id SERIAL PRIMARY KEY,
        parent_id INTEGER REFERENCES concepts(id) ON DELETE CASCADE,
        child_id INTEGER REFERENCES concepts(id) ON DELETE CASCADE,
        graph_path INTEGER[] NOT NULL,
        attribute_id INTEGER REFERENCES attributes(id),
        created_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // If edges table already existed without attribute_id, add the column
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'edges' AND column_name = 'attribute_id'
        ) THEN
          ALTER TABLE edges ADD COLUMN attribute_id INTEGER REFERENCES attributes(id);
        END IF;
      END $$;
    `);

    // Backfill: assign all existing edges without an attribute to 'action'
    await client.query(`
      UPDATE edges
      SET attribute_id = (SELECT id FROM attributes WHERE name = 'action')
      WHERE attribute_id IS NULL;
    `);

    // Now enforce NOT NULL on attribute_id
    await client.query(`
      ALTER TABLE edges ALTER COLUMN attribute_id SET NOT NULL;
    `);

    // Drop old unique constraint if it exists (without attribute_id)
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.table_constraints
          WHERE constraint_name = 'edges_parent_id_child_id_graph_path_key'
          AND table_name = 'edges'
        ) THEN
          ALTER TABLE edges DROP CONSTRAINT edges_parent_id_child_id_graph_path_key;
        END IF;
      END $$;
    `);

    // Add new unique constraint that includes attribute_id
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.table_constraints
          WHERE constraint_name = 'edges_parent_child_path_attribute_key'
          AND table_name = 'edges'
        ) THEN
          ALTER TABLE edges ADD CONSTRAINT edges_parent_child_path_attribute_key
            UNIQUE(parent_id, child_id, graph_path, attribute_id);
        END IF;
      END $$;
    `);

    // Indexes for faster lookups
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_edges_parent ON edges(parent_id);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_edges_child ON edges(child_id);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_edges_attribute ON edges(attribute_id);
    `);

    // Phase 72c-1: soft delete for curated communities. Owners delete a question's
    // edge and its path-scoped subtree; the rows are kept (deleted_at set, is_hidden
    // also set true) so feedback threads on removed questions can later be archived.
    // One delete action stamps every affected edge with a shared delete_batch_id.
    await client.query(`
      ALTER TABLE edges ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
    `);
    await client.query(`
      ALTER TABLE edges ADD COLUMN IF NOT EXISTS deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);
    await client.query(`
      ALTER TABLE edges ADD COLUMN IF NOT EXISTS delete_batch_id UUID;
    `);
    // Partial index over just the deleted rows — groups/looks up a delete batch
    // (future archival + restore) without bloating the common active-edge path.
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_edges_delete_batch ON edges(delete_batch_id) WHERE deleted_at IS NOT NULL;
    `);

    // Precedent / subsequent sibling links (Phase 72c-2, retired) have been removed
    // along with Flip View. Phases 72–73 were never deployed, so production never
    // had this table; drop it idempotently in case a dev database still carries it.
    await client.query(`DROP TABLE IF EXISTS question_sequence_links;`);

    // Phase 72e-1: reader feedback (curated communities only). A feedback item is a
    // public suggestion attached to a question card (edge): reword the question,
    // change an answer, suggest a new question/branch (new_child), or just
    // a free-text note. Each item snapshots the text it was written against so the
    // thread stays legible after the owner edits the question. Replies thread under
    // an item; votes are one-per-user and only sort feedback inside its menu.
    //   - kind CHECK already allows 'new_child' (72e-2 new-question/branch
    //     suggestions) even though 72e-1 does not create it.
    //   - edge_id / target_edge_id ON DELETE CASCADE: hard-deleting an edge row drops
    //     the feedback; soft delete (deleted_at) only archives it via the read filter.
    //   - target_link_id ON DELETE SET NULL: a removed answer leaves the suggestion.
    await client.query(`
      CREATE TABLE IF NOT EXISTS feedback_items (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        kind VARCHAR(24) NOT NULL,
        target_link_id INTEGER REFERENCES concept_links(id) ON DELETE SET NULL,
        target_edge_id INTEGER REFERENCES edges(id) ON DELETE SET NULL,
        proposal JSONB,
        snapshot JSONB NOT NULL,
        comment TEXT,
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'open',
        status_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        status_at TIMESTAMP,
        is_hidden BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT feedback_items_kind_check CHECK (kind IN (
          'edit_question', 'edit_answer', 'new_child', 'general'
        )),
        CONSTRAINT feedback_items_status_check CHECK (status IN ('open', 'incorporated', 'declined'))
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_feedback_items_community_status ON feedback_items(community_id, status);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_feedback_items_edge ON feedback_items(edge_id);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS feedback_replies (
        id SERIAL PRIMARY KEY,
        feedback_id INTEGER NOT NULL REFERENCES feedback_items(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        is_owner_reply BOOLEAN NOT NULL DEFAULT false,
        body TEXT NOT NULL,
        is_hidden BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_feedback_replies_feedback ON feedback_replies(feedback_id);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS feedback_votes (
        feedback_id INTEGER NOT NULL REFERENCES feedback_items(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (feedback_id, user_id)
      );
    `);

    // Phase 72e-2: nodes of a 'new_child' branch suggestion. One feedback_items
    // row of kind 'new_child' owns a nested tree of suggested questions (each with
    // an optional answer). parent_node_id is NULL for the top of the branch and
    // self-references for nesting; position orders siblings. CASCADE from the item.
    await client.query(`
      CREATE TABLE IF NOT EXISTS feedback_suggested_nodes (
        id SERIAL PRIMARY KEY,
        feedback_id INTEGER NOT NULL REFERENCES feedback_items(id) ON DELETE CASCADE,
        parent_node_id INTEGER REFERENCES feedback_suggested_nodes(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        answer_url TEXT,
        answer_title VARCHAR(255),
        answer_published_on DATE,
        answer_comment TEXT,
        position INTEGER NOT NULL DEFAULT 0
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_feedback_suggested_nodes_feedback ON feedback_suggested_nodes(feedback_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_feedback_suggested_nodes_parent ON feedback_suggested_nodes(parent_node_id);
    `);

    // Phase 74b: tags (curated communities only). Owners define tag groups with
    // ordered values; readers see them and filter/sort. Tags sit on EDGES (a
    // question in its context) and LINKS (an answer), matching path-dependent
    // identity — restructuring keeps edge ids, so tags move with their questions.
    await client.query(`
      CREATE TABLE IF NOT EXISTS tag_groups (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        name VARCHAR(60) NOT NULL,
        applies_to VARCHAR(10) NOT NULL DEFAULT 'both',
        multi BOOLEAN NOT NULL DEFAULT false,
        show_on_cards BOOLEAN NOT NULL DEFAULT true,
        position INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT tag_groups_applies_to_check CHECK (applies_to IN ('question', 'answer', 'both'))
      );
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tag_groups_community_name
        ON tag_groups(community_id, LOWER(name));
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tag_values (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES tag_groups(id) ON DELETE CASCADE,
        label VARCHAR(60) NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tag_values_group_label
        ON tag_values(group_id, LOWER(label));
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS edge_tags (
        edge_id INTEGER NOT NULL REFERENCES edges(id) ON DELETE CASCADE,
        value_id INTEGER NOT NULL REFERENCES tag_values(id) ON DELETE CASCADE,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (edge_id, value_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_edge_tags_value ON edge_tags(value_id);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS link_tags (
        link_id INTEGER NOT NULL REFERENCES concept_links(id) ON DELETE CASCADE,
        value_id INTEGER NOT NULL REFERENCES tag_values(id) ON DELETE CASCADE,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (link_id, value_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_link_tags_value ON link_tags(value_id);
    `);

    // ── Phase 75b: raised-by links (curated communities only) ──
    // The papers that raised a question, stored on the EDGE (a question in its
    // place) like tags, so Phase 73 restructure moves keep them. At most 20 rows
    // per edge (enforced in the controller). Unique on (edge_id, url); an index
    // on url backs the reverse lookup (which questions a paper raised).
    await client.query(`
      CREATE TABLE IF NOT EXISTS edge_raised_by (
        id SERIAL PRIMARY KEY,
        edge_id INTEGER NOT NULL REFERENCES edges(id) ON DELETE CASCADE,
        url VARCHAR(2048) NOT NULL,
        title VARCHAR(255),
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (edge_id, url)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_edge_raised_by_url ON edge_raised_by(url);
    `);

    // ── Phase 74c: importing extractor output into a curated community ──
    // One import_source per (community, external source key). Re-imports of the
    // same source reconcile against import_map (keyed on the source's stable ids)
    // so questions/answers update in place instead of duplicating.
    await client.query(`
      CREATE TABLE IF NOT EXISTS import_sources (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        source_key VARCHAR(255) NOT NULL,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (community_id, source_key)
      );
    `);

    // One row per real (non-dry-run) import. counts is the JSON summary.
    await client.query(`
      CREATE TABLE IF NOT EXISTS import_runs (
        id SERIAL PRIMARY KEY,
        source_id INTEGER NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        file_sha256 CHAR(64),
        counts JSONB,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Phase 85a (fix 2): the file's export_id and update_number, stored per run so a
    // later import can warn when a file is older than, or was not built from, the last.
    await client.query(`ALTER TABLE import_runs ADD COLUMN IF NOT EXISTS export_id TEXT`);
    await client.query(`ALTER TABLE import_runs ADD COLUMN IF NOT EXISTS update_number INTEGER`);

    // The mapping from an external id (within a source) to the Orca row it created,
    // plus the "as last imported" snapshot used to tell source changes from
    // owner edits in Orca. kind is one of question/answer/tag_group/tag_value.
    await client.query(`
      CREATE TABLE IF NOT EXISTS import_map (
        source_id INTEGER NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE,
        kind VARCHAR(16) NOT NULL,
        external_id VARCHAR(512) NOT NULL,
        edge_id INTEGER REFERENCES edges(id) ON DELETE SET NULL,
        link_id INTEGER REFERENCES concept_links(id) ON DELETE SET NULL,
        tag_group_id INTEGER REFERENCES tag_groups(id) ON DELETE SET NULL,
        tag_value_id INTEGER REFERENCES tag_values(id) ON DELETE SET NULL,
        imported_text TEXT,
        imported_parent VARCHAR(512),
        imported_hash CHAR(64),
        last_run_id INTEGER REFERENCES import_runs(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (source_id, kind, external_id),
        CONSTRAINT import_map_kind_check CHECK (kind IN ('question', 'answer', 'tag_group', 'tag_value'))
      );
    `);

    // Phase 75b: the sorted raised-by URL list the last import set on a question,
    // used to tell source changes from owner edits (owner edits win on re-import).
    await client.query(`
      ALTER TABLE import_map ADD COLUMN IF NOT EXISTS imported_raised_by JSONB;
    `);

    // Votes table (saves)
    await client.query(`
      CREATE TABLE IF NOT EXISTS votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, edge_id)
      );
    `);

    // Similarity votes table (link votes — Flip View only)
    // origin_edge_id = the edge the user came from (their current context)
    // similar_edge_id = the alt parent edge they're voting as helpful/linked
    await client.query(`
      CREATE TABLE IF NOT EXISTS similarity_votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        origin_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        similar_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, origin_edge_id, similar_edge_id)
      );
    `);

    // Indexes for similarity_votes
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_similarity_votes_origin ON similarity_votes(origin_edge_id);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_similarity_votes_similar ON similarity_votes(similar_edge_id);
    `);

    // Replace votes table (swap votes)
    // edge_id = the edge being flagged as replaceable
    // replacement_edge_id = the sibling edge that should replace it
    await client.query(`
      CREATE TABLE IF NOT EXISTS replace_votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        replacement_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, edge_id, replacement_edge_id)
      );
    `);

    // Indexes for replace_votes
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_replace_votes_edge ON replace_votes(edge_id);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_replace_votes_replacement ON replace_votes(replacement_edge_id);
    `);

    // ============================================================
    // Graph Tabs table (Phase 5c)
    // Persistent in-app navigation tabs. Each graph tab tracks
    // where the user is in the concept graph (concept_id + path).
    // tab_type: 'root' (at root page) or 'concept' (at a concept)
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS graph_tabs (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        tab_type VARCHAR(20) NOT NULL DEFAULT 'root',
        concept_id INTEGER REFERENCES concepts(id) ON DELETE SET NULL,
        path INTEGER[] NOT NULL DEFAULT '{}',
        view_mode VARCHAR(20) NOT NULL DEFAULT 'children',
        display_order INTEGER NOT NULL DEFAULT 0,
        label VARCHAR(255) NOT NULL DEFAULT 'Root',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_graph_tabs_user ON graph_tabs(user_id);
    `);

    // ============================================================
    // Tab Groups table (Phase 5d)
    // Named groups that can contain graph tabs.
    // Flat grouping only — no groups within groups.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS tab_groups (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL DEFAULT 'Group',
        display_order INTEGER NOT NULL DEFAULT 0,
        is_expanded BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tab_groups_user ON tab_groups(user_id);
    `);

    // Add group_id column to graph_tabs (nullable — null means ungrouped)
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'graph_tabs' AND column_name = 'group_id'
        ) THEN
          ALTER TABLE graph_tabs ADD COLUMN group_id INTEGER REFERENCES tab_groups(id) ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    // ============================================================
    // Child Rankings table (Phase 5f) — dormant but retained
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS child_rankings (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        parent_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        child_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        vote_set_key TEXT NOT NULL,
        rank_position INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, parent_edge_id, child_edge_id, vote_set_key)
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_child_rankings_parent_set
        ON child_rankings(parent_edge_id, vote_set_key);
    `);

    // ============================================================
    // Concept Links table (Phase 6)
    // External URLs attached to concepts in specific contexts.
    // Links are tied to edges (context-specific), not concepts
    // globally. Same concept can have different links in different
    // parent contexts. THIS IS THE FOUNDATION OF THE NEW SYSTEM.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS concept_links (
        id SERIAL PRIMARY KEY,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        title VARCHAR(255),
        added_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concept_links_edge ON concept_links(edge_id);
    `);

    // Phase 29a: Add comment and updated_at columns to concept_links (idempotent)
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'concept_links' AND column_name = 'comment'
        ) THEN
          ALTER TABLE concept_links ADD COLUMN comment TEXT;
        END IF;
      END $$;
    `);
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'concept_links' AND column_name = 'updated_at'
        ) THEN
          ALTER TABLE concept_links ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
        END IF;
      END $$;
    `);

    // Phase 72b: publication date for answers (curated communities). A concept_link
    // doubles as an "answer" in curated graphs; its publication date drives recency
    // sorting. Nullable (optional in open communities, required in curated at the API).
    await client.query(`ALTER TABLE concept_links ADD COLUMN IF NOT EXISTS published_on DATE`);

    // Publisher ("Published in" venue) for answers (curated communities). Required
    // at the API in curated communities alongside published_on; nullable at the
    // database level (existing answers and all open-community links have none).
    await client.query(`ALTER TABLE concept_links ADD COLUMN IF NOT EXISTS publisher VARCHAR(200)`);

    // Phase 75c (revised December 19, 2026): when a community is copied, the copier
    // becomes the poster of every copied answer (added_by = copier). The original
    // poster is preserved here for credit. NULL for everything not made by a copy.
    await client.query(`ALTER TABLE concept_links ADD COLUMN IF NOT EXISTS original_added_by INTEGER REFERENCES users(id) ON DELETE SET NULL`);

    // Phase 85a: the authors' own code repository for an answer (import field
    // `code_url`). Not part of the answer hash — a changed code_url does not make an
    // answer "changed" on re-import.
    await client.query(`ALTER TABLE concept_links ADD COLUMN IF NOT EXISTS code_url VARCHAR(2048)`);

    // Phase 85e: where in the paper an answer comes from (import field `where`), e.g.
    // "Section 5.1, Table 4". Like code_url: not part of the answer hash, so a changed
    // value does not make an answer "changed" on re-import.
    await client.query(`ALTER TABLE concept_links ADD COLUMN IF NOT EXISTS source_location VARCHAR(200)`);

    // ============================================================
    // Concept Link Votes table (Phase 6)
    // Simple upvote system for web links. One vote per user per
    // link — not the four-type vote system used for edges.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS concept_link_votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        concept_link_id INTEGER REFERENCES concept_links(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, concept_link_id)
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concept_link_votes_link ON concept_link_votes(concept_link_id);
    `);

    // ============================================================
    // Link inheritance removal.
    // A link (answer) now applies ONLY to the edge it is placed on — it
    // never surfaces on ancestor edges, in any view. This reverts the
    // earlier "context-scoped link votes" model (context_edge_id + the
    // triple key + the flip-view partial index) back to one vote per user
    // per link. Idempotent: a safe no-op on a fresh database and on reruns.
    // ============================================================
    // 1. Collapse any per-context duplicate votes down to one row per
    //    (user_id, concept_link_id), keeping the oldest (smallest id).
    await client.query(`
      DELETE FROM concept_link_votes a
      USING concept_link_votes b
      WHERE a.user_id = b.user_id
        AND a.concept_link_id = b.concept_link_id
        AND a.id > b.id;
    `);
    // 2. Drop the flip-view partial unique index, the triple-key constraint,
    //    the context index, and the context_edge_id column (all IF EXISTS).
    await client.query(`DROP INDEX IF EXISTS uq_clv_user_link_flip;`);
    await client.query(`
      ALTER TABLE concept_link_votes
        DROP CONSTRAINT IF EXISTS concept_link_votes_user_link_context_key;
    `);
    await client.query(`DROP INDEX IF EXISTS idx_concept_link_votes_link_context;`);
    await client.query(`
      ALTER TABLE concept_link_votes DROP COLUMN IF EXISTS context_edge_id;
    `);
    // 3. Ensure the simple one-vote-per-user-per-link uniqueness exists.
    //    (On a fresh DB the inline UNIQUE from CREATE TABLE already provides
    //    this constraint name; on a previously-migrated DB it was dropped.)
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'concept_link_votes_user_id_concept_link_id_key'
        ) THEN
          ALTER TABLE concept_link_votes
            ADD CONSTRAINT concept_link_votes_user_id_concept_link_id_key
            UNIQUE (user_id, concept_link_id);
        END IF;
      END $$;
    `);

    // ============================================================
    // Phase 16a: Moderation / Spam Flagging
    // ============================================================

    // Add is_hidden column to edges table
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'edges' AND column_name = 'is_hidden'
        ) THEN
          ALTER TABLE edges ADD COLUMN is_hidden BOOLEAN NOT NULL DEFAULT false;
        END IF;
      END $$;
    `);

    // concept_flags — one flag per user per edge
    await client.query(`
      CREATE TABLE IF NOT EXISTS concept_flags (
        id SERIAL PRIMARY KEY,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        reason VARCHAR(50) NOT NULL DEFAULT 'spam',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, edge_id)
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concept_flags_edge ON concept_flags(edge_id);
    `);

    // concept_flag_votes — community votes to keep hidden or restore
    await client.query(`
      CREATE TABLE IF NOT EXISTS concept_flag_votes (
        id SERIAL PRIMARY KEY,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        vote_type VARCHAR(10) NOT NULL CHECK (vote_type IN ('hide', 'show')),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, edge_id)
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concept_flag_votes_edge ON concept_flag_votes(edge_id);
    `);

    // moderation_comments — discussion on hidden concepts (no unique constraint)
    await client.query(`
      CREATE TABLE IF NOT EXISTS moderation_comments (
        id SERIAL PRIMARY KEY,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_moderation_comments_edge ON moderation_comments(edge_id);
    `);

    // ============================================================
    // Phase 19b: Unified sidebar ordering — sidebar_items table
    // item_type: 'group' | 'graph_tab' | 'combo'
    // item_id: tab_groups.id, graph_tabs.id, or combo_subscriptions.id
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS sidebar_items (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        item_type VARCHAR(20) NOT NULL,
        item_id INTEGER NOT NULL,
        display_order INTEGER NOT NULL DEFAULT 0,
        UNIQUE(user_id, item_type, item_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sidebar_items_user
        ON sidebar_items(user_id, display_order);
    `);

    // Backfill: tab groups
    await client.query(`
      INSERT INTO sidebar_items (user_id, item_type, item_id, display_order)
      SELECT user_id, 'group', id,
             10000 + (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY display_order, id)) * 10
      FROM tab_groups
      ON CONFLICT DO NOTHING;
    `);

    // Backfill: graph tabs
    await client.query(`
      INSERT INTO sidebar_items (user_id, item_type, item_id, display_order)
      SELECT user_id, 'graph_tab', id,
             20000 + (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY display_order, id)) * 10
      FROM graph_tabs
      ON CONFLICT DO NOTHING;
    `);

    // Phase 49a: Postgres-backed rate limit counters
    await client.query(`
      CREATE TABLE IF NOT EXISTS rate_limit_counters (
        key TEXT NOT NULL,
        window_start TIMESTAMPTZ NOT NULL,
        count INT NOT NULL DEFAULT 0,
        PRIMARY KEY (key, window_start)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_rlc_window ON rate_limit_counters(window_start);
    `);

    // ============================================================
    // Phase 52a: Data Export Request Audit Log
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS data_export_requests (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_data_export_requests_user_time
        ON data_export_requests(user_id, requested_at);
    `);

    // ============================================================
    // Legal Removals audit table (Phase 53b)
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS legal_removals (
        id SERIAL PRIMARY KEY,
        target_type VARCHAR(32) NOT NULL,
        target_id INTEGER NOT NULL,
        affected_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        removal_reason VARCHAR(32) NOT NULL,
        notice_reference VARCHAR(255),
        internal_notes TEXT,
        removed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        removed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        user_notified_at TIMESTAMP,
        restored_at TIMESTAMP,
        restored_reason VARCHAR(255)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_legal_removals_user ON legal_removals(affected_user_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_legal_removals_reason ON legal_removals(removal_reason, removed_at);
    `);
    // Admin restore (Nov 2026): record who reversed a legal removal and when.
    // Idempotent for databases whose legal_removals predates these columns.
    await client.query(`
      ALTER TABLE legal_removals ADD COLUMN IF NOT EXISTS restored_at TIMESTAMP;
    `);
    await client.query(`
      ALTER TABLE legal_removals ADD COLUMN IF NOT EXISTS restored_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);

    // ============================================================
    // legal_hold flag on hideable tables (Phase 53b)
    // ============================================================
    await client.query(`
      ALTER TABLE concepts ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false;
    `);
    await client.query(`
      ALTER TABLE edges ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false;
    `);
    await client.query(`
      ALTER TABLE concept_links ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false;
    `);

    // ============================================================
    // Security sweep (Dec 2026): make existing concept-level legal holds take effect.
    // A concept hold used to set only concepts.legal_hold, which no public read
    // filtered, so the question stayed visible everywhere. Admin removals now also
    // hide/hold the concept's edges; this backfill does the same for holds placed
    // before that fix. Idempotent — once the edges are hidden+held it changes nothing
    // on re-run, which matters because migrate runs on every deploy.
    // ============================================================
    const legalBackfill = await client.query(`
      UPDATE edges
         SET is_hidden = true, legal_hold = true
       WHERE child_id IN (SELECT id FROM concepts WHERE legal_hold = true)
         AND (is_hidden = false OR legal_hold = false)
    `);
    if (legalBackfill.rowCount > 0) {
      console.log(`Security sweep: hid/held ${legalBackfill.rowCount} edge(s) of legally-held concepts`);
    }

    // ============================================================
    // DMCA strikes table (Phase 53c)
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS dmca_strikes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        legal_removal_id INTEGER REFERENCES legal_removals(id) ON DELETE CASCADE,
        struck_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        cleared_at TIMESTAMP,
        cleared_reason VARCHAR(255)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_dmca_strikes_user_active ON dmca_strikes(user_id) WHERE cleared_at IS NULL;
    `);

    // ============================================================
    // Copyright Notice Submission Tables (public forms, no auth)
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS copyright_infringement_notices (
        id SERIAL PRIMARY KEY,
        submitter_name VARCHAR(255) NOT NULL,
        submitter_email VARCHAR(255) NOT NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS copyright_counter_notices (
        id SERIAL PRIMARY KEY,
        submitter_name VARCHAR(255) NOT NULL,
        submitter_email VARCHAR(255) NOT NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // ============================================================
    // Phase 60a: Link Removal Audit Log
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS link_removal_log (
        id SERIAL PRIMARY KEY,
        removed_link_id INTEGER NOT NULL,
        removed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        original_edge_id INTEGER,
        original_url_hash CHAR(64) NOT NULL,
        removed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_link_removal_log_user ON link_removal_log(removed_by_user_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_link_removal_log_url_hash ON link_removal_log(original_url_hash);
    `);

    // ============================================================
    // Phase 78a: change history (curated communities only).
    // change_batches = one row per user action (one import = one batch);
    // change_events = one row per change. Written in the same transaction as the
    // change by utils/changeHistory.js. See PHASE_78_CHANGE_HISTORY.md.
    // import_runs and legal_removals (FK targets) are created earlier in this
    // transaction, so these must stay after them.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS change_batches (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        source VARCHAR(20) NOT NULL CHECK (source IN ('user', 'import', 'baseline', 'copy')),
        action VARCHAR(40) NOT NULL,
        import_run_id INTEGER REFERENCES import_runs(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_change_batches_community ON change_batches(community_id, created_at);
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS change_events (
        id BIGSERIAL PRIMARY KEY,
        batch_id INTEGER NOT NULL REFERENCES change_batches(id) ON DELETE CASCADE,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        kind VARCHAR(40) NOT NULL CHECK (kind IN (
          'question_added', 'question_restored', 'question_reworded', 'question_moved',
          'question_removed', 'answer_added', 'answer_edited', 'answer_removed',
          'question_tags_changed', 'answer_tags_changed', 'raised_by_changed',
          'tag_definitions_changed'
        )),
        -- concept_id/edge_id/link_id carry no FK: answers are hard-deleted, and the
        -- history must survive the rows it describes.
        concept_id INTEGER,
        edge_id INTEGER,
        link_id INTEGER,
        -- NOTE: change_events.path differs from the house graph_path convention
        -- (which ends at the parent). Here path is root-to-this-question INCLUSIVE
        -- (graph_path || child_id), after the change.
        path INTEGER[],
        question_text TEXT,
        before JSONB,
        after JSONB,
        legal_removal_id INTEGER REFERENCES legal_removals(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_change_events_community ON change_events(community_id, created_at);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_change_events_edge ON change_events(edge_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_change_events_link ON change_events(link_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_change_events_batch ON change_events(batch_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_change_events_path ON change_events USING GIN (path);`);

    // Phase 82a: why a question is where it is (grouped/moved/added), and the "new
    // angle" a newly-added question opens on an existing one. Both nullable: NULL =
    // none given, '' (empty string, reason only) = a reason that was erased. Both are
    // treated as "no reason" when shown. The extractor supplies them in the import
    // file; owners may type a reason when grouping or moving.
    await client.query(`ALTER TABLE change_events ADD COLUMN IF NOT EXISTS reason TEXT;`);
    await client.query(`ALTER TABLE change_events ADD COLUMN IF NOT EXISTS new_angle JSONB;`);

    // Phase 85a: why a question was added/moved to where it is — 'new_work' or
    // 'tidy_up' (NULL = none given). Stored on question_added/restored/moved exactly as
    // `reason` is. From the import file's `cause` field; not written by owner actions.
    await client.query(`ALTER TABLE change_events ADD COLUMN IF NOT EXISTS cause VARCHAR(12);`);

    // Phase 86a: an owner "accepts" a feedback suggestion and the graph changes at
    // once. applied_at records when, applied_batch_id links to the change_batch the
    // accept wrote (ON DELETE SET NULL — the history outlives the link). Both stay
    // NULL for "Mark incorporated" and for everything decided before this phase.
    // Placed after change_batches is created (above), which applied_batch_id references.
    await client.query(`ALTER TABLE feedback_items ADD COLUMN IF NOT EXISTS applied_at TIMESTAMP;`);
    await client.query(`ALTER TABLE feedback_items ADD COLUMN IF NOT EXISTS applied_batch_id INTEGER REFERENCES change_batches(id) ON DELETE SET NULL;`);

    // Phase 86b: a reader can suggest "a paper that answers this question" — a new
    // feedback kind, `new_answer`. Rebuild feedback_items' kind CHECK so it allows
    // new_answer AND every kind already present in rows (the live table still carries
    // the older, wider check from before November 8, 2026 — do not narrow it and lose
    // a retired kind that still sits in a row). Built from a literal list because a
    // CHECK definition cannot take bound parameters; kinds are escaped defensively.
    {
      const base = ['edit_question', 'edit_answer', 'new_child', 'general', 'new_answer'];
      const existing = (await client.query('SELECT DISTINCT kind FROM feedback_items')).rows.map((r) => r.kind).filter((k) => k != null);
      const all = [...new Set([...base, ...existing])];
      const literal = all.map((k) => `'${String(k).replace(/'/g, "''")}'`).join(', ');
      await client.query('ALTER TABLE feedback_items DROP CONSTRAINT IF EXISTS feedback_items_kind_check');
      await client.query(`ALTER TABLE feedback_items ADD CONSTRAINT feedback_items_kind_check CHECK (kind IN (${literal}))`);
    }
    // Phase 86b: an optional "Published in" venue on a suggested answer inside a
    // branch suggestion (new_child), mirroring concept_links.publisher.
    await client.query(`ALTER TABLE feedback_suggested_nodes ADD COLUMN IF NOT EXISTS answer_publisher VARCHAR(200);`);

    // Phase 87a: "How this graph is made" — choices and their versions. A choice has
    // versions so changes leave a trace: a new version begins when `here` says
    // something else; a new number/wording/address updates the current version in
    // place. `way_key` is the address without the GitHub blob ref (version), so a
    // graph and the shared community link to each other across versions. `ended_at`
    // NULL marks the current version; a partial unique index keeps exactly one.
    await client.query(`
      CREATE TABLE IF NOT EXISTS community_choice_versions (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        choice_key VARCHAR(60) NOT NULL,
        version INTEGER NOT NULL,
        question VARCHAR(200),
        here VARCHAR(500),
        result VARCHAR(500),
        way VARCHAR(2048),
        way_key VARCHAR(2200),
        started_at DATE NOT NULL DEFAULT CURRENT_DATE,
        ended_at DATE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (community_id, choice_key, version)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_choice_versions_community ON community_choice_versions(community_id, choice_key);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_choice_versions_way_key ON community_choice_versions(way_key);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_choice_versions_current ON community_choice_versions(community_id, choice_key) WHERE ended_at IS NULL;`);

    // Phase 87a: a discussion comment on a choice is a feedback_item of kind 'general'
    // with choice_key set and no edge_id; choice_version records the version it was
    // written about. Everything that reads "no edge_id" as "the root-question list"
    // must exclude choice_key IS NOT NULL.
    await client.query(`ALTER TABLE feedback_items ADD COLUMN IF NOT EXISTS choice_key VARCHAR(60);`);
    await client.query(`ALTER TABLE feedback_items ADD COLUMN IF NOT EXISTS choice_version INTEGER;`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_feedback_items_choice ON feedback_items(community_id, choice_key);`);

    // Phase 87b: a change an owner makes to a changeable choice. It changes nothing in
    // the graph; the extractor reads it from the public page and uses it from the next
    // run on. `words` holds a free-text change, `value` a JSON value (number/date/list/
    // pick), `is_reset` means "back to the tool's own way". `here` is the sentence Orca
    // built for the page. One `pending` per (community_id, choice_key) (partial unique
    // index); an import turns a matching one into `used`, a new save replaces the old
    // (`replaced`), an undo or a dropped choice makes it `withdrawn`.
    await client.query(`
      CREATE TABLE IF NOT EXISTS community_choice_changes (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        choice_key VARCHAR(60) NOT NULL,
        words TEXT,
        value JSONB,
        is_reset BOOLEAN NOT NULL DEFAULT false,
        here TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        status VARCHAR(12) NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'used', 'withdrawn', 'replaced')),
        decided_at TIMESTAMP
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_choice_changes_community ON community_choice_changes(community_id);`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_choice_changes_pending ON community_choice_changes(community_id, choice_key) WHERE status = 'pending';`);

    // ============================================================
    // Phase 89a: an owner's note for one week of the "What changed" page. One note
    // per (community, week); `week` is that week's Monday (a CHECK enforces it).
    // Plain text, up to 1,000 characters (enforced in the controller). Only the
    // current text is kept — changing or removing a note leaves no earlier version
    // anywhere (not in change history, not in copies, not in the download), because a
    // person can ask for what they typed to be erased.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS community_week_notes (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        week DATE NOT NULL CHECK (EXTRACT(ISODOW FROM week) = 1),
        body TEXT NOT NULL,
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (community_id, week)
      );
    `);

    // ============================================================
    // Phase 85a: links inside the graph, and approaches (colour groups).
    // These reference import_sources, edges and concept_links, so they must come
    // AFTER those tables (concept_links is created above; import_sources earlier).
    // Every reference is ON DELETE CASCADE; a kind's rows are keyed by source so a
    // re-import of a `provides` set can replace them wholesale.
    // ============================================================
    // graph_links: one row per link of kind drawn_from / names / bears_on.
    //   drawn_from  → from_edge_id (the AI question) → to_edge_id (a question it was drawn from)
    //   names       → from_link_id (the answer), relation disputes/replicates, text/url/title of the named work
    //   bears_on    → from_link_id (the later answer) → to_link_id (the earlier answer), relation qualifies/scope_gap, text
    await client.query(`
      CREATE TABLE IF NOT EXISTS graph_links (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        source_id INTEGER NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE,
        kind VARCHAR(16) NOT NULL CHECK (kind IN ('drawn_from', 'names', 'bears_on')),
        from_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        from_link_id INTEGER REFERENCES concept_links(id) ON DELETE CASCADE,
        to_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        to_link_id INTEGER REFERENCES concept_links(id) ON DELETE CASCADE,
        relation VARCHAR(16) CHECK (relation IN ('disputes', 'replicates', 'qualifies', 'scope_gap') OR relation IS NULL),
        text TEXT,
        url VARCHAR(2048),
        title VARCHAR(255),
        position INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graph_links_from_edge ON graph_links(from_edge_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graph_links_to_edge ON graph_links(to_edge_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graph_links_from_link ON graph_links(from_link_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graph_links_to_link ON graph_links(to_link_id);`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graph_links_source ON graph_links(source_id, kind);`);

    // ============================================================
    // Phase 91: a sentence or two, written by AI, above a section of "What changed".
    // No week is stored: a sentence belongs to the week whose list of that section
    // holds all the questions it cites (utils/changeSentences.js).
    //   edge_ids   the cited questions, in the sentence's order
    //   basis      [{ link_id, hash }] — the answers it rests on, and the SHA-256 of each
    //              answer's comment in the file that brought the sentence. Written once.
    //   position   its place in the file; NULL while the file gives a cited question no
    //              answer: it is not shown then, but hidden_at and basis are remembered
    //   hidden_at  an owner (or the admin) removed it for good
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS import_sentences (
        id SERIAL PRIMARY KEY,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        source_id INTEGER NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE,
        section VARCHAR(20) NOT NULL CHECK (section IN ('disagreements', 'new_angles', 'first_answers', 'new_questions')),
        text TEXT NOT NULL,
        edge_ids INTEGER[] NOT NULL,
        basis JSONB NOT NULL,
        position INTEGER,
        hidden_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_import_sentences_community ON import_sentences(community_id);`);

    // approach_sets: one per question (edge) that carries approaches/positions.
    await client.query(`
      CREATE TABLE IF NOT EXISTS approach_sets (
        id SERIAL PRIMARY KEY,
        edge_id INTEGER NOT NULL UNIQUE REFERENCES edges(id) ON DELETE CASCADE,
        source_id INTEGER NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE,
        kind VARCHAR(16) NOT NULL CHECK (kind IN ('approaches', 'positions')),
        choice TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS approaches (
        id SERIAL PRIMARY KEY,
        set_id INTEGER NOT NULL REFERENCES approach_sets(id) ON DELETE CASCADE,
        external_id VARCHAR(20) NOT NULL,
        name VARCHAR(50) NOT NULL,
        description VARCHAR(160),
        position INTEGER NOT NULL DEFAULT 0,
        color INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (set_id, external_id)
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS approach_questions (
        approach_id INTEGER NOT NULL REFERENCES approaches(id) ON DELETE CASCADE,
        edge_id INTEGER NOT NULL REFERENCES edges(id) ON DELETE CASCADE,
        PRIMARY KEY (approach_id, edge_id)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_approach_questions_edge ON approach_questions(edge_id);`);

    // ============================================================
    // Phase 81a: audit log of change-history erasures. An admin can erase the TEXT a
    // user wrote from change_events (a removed answer, or earlier wording) at the
    // user's request or on legal grounds, while keeping the event rows. This table
    // records that an erasure happened; it NEVER stores the erased text. See
    // PHASE_81_LEGAL_LAUNCH.md. link_id/concept_id carry no FK (like change_events).
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS history_erasures (
        id SERIAL PRIMARY KEY,
        community_id INTEGER REFERENCES communities(id) ON DELETE CASCADE,
        target_type VARCHAR(20) NOT NULL CHECK (target_type IN ('answer', 'question_wording', 'change_reason')),
        link_id INTEGER,
        concept_id INTEGER,
        events_changed INTEGER NOT NULL,
        stored_answer_deleted BOOLEAN NOT NULL DEFAULT false,
        reason VARCHAR(20) NOT NULL CHECK (reason IN ('user_request', 'legal')),
        notes TEXT,
        erased_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        erased_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_history_erasures_community ON history_erasures(community_id, erased_at);`);
    // Phase 82a: a third erase target, 'change_reason'. For a table that already
    // exists with the Phase 81 CHECK, drop and re-add (idempotent: the DROP always
    // removes whichever constraint is there, the ADD re-creates the current one).
    await client.query(`ALTER TABLE history_erasures DROP CONSTRAINT IF EXISTS history_erasures_target_type_check;`);
    await client.query(`ALTER TABLE history_erasures ADD CONSTRAINT history_erasures_target_type_check CHECK (target_type IN ('answer', 'question_wording', 'change_reason'));`);

    // ============================================================
    // Phase 80a: following a curated community or a question for email updates.
    // Keyed by edge id (not concept or path) so a follow survives a move and a
    // question in two places can be followed in either. "subscription" is deliberately
    // avoided in the name (combo_subscriptions is retired code).
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS update_follows (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        frequency VARCHAR(10) NOT NULL CHECK (frequency IN ('every', 'daily', 'weekly')),
        sent_through TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // One follow per user per community (whole-community follow) and per user per edge.
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_update_follows_community
        ON update_follows (user_id, community_id) WHERE edge_id IS NULL;
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_update_follows_edge
        ON update_follows (user_id, edge_id) WHERE edge_id IS NOT NULL;
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_update_follows_community_id ON update_follows (community_id);
    `);

    // Phase 80b: the send log for email updates. One row per email attempt; used for
    // the daily cap (today's 'sent' rows), for retry backoff ('failed' rows keyed by
    // period), and exported to the user. Rows older than 90 days are deleted by the
    // sender job (utils/updateSender.js), not here — the Privacy Policy states 90 days.
    await client.query(`
      CREATE TABLE IF NOT EXISTS update_emails (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        follow_ids INTEGER[] NOT NULL DEFAULT '{}',
        period_from TIMESTAMPTZ,
        period_to TIMESTAMPTZ,
        status VARCHAR(10) NOT NULL CHECK (status IN ('sent', 'failed')),
        error TEXT,
        provider_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_update_emails_user ON update_emails (user_id, created_at);
    `);
    // The daily-cap count ("sent today") and the retry lookup ("failed for this period").
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_update_emails_status_created ON update_emails (status, created_at);
    `);

    await client.query('COMMIT');

    // ============================================================
    // Post-transaction migrations (outside the main transaction)
    // ============================================================

    // Phase 20b: Drop side_votes (move votes) table
    await client.query(`
      DROP TABLE IF EXISTS side_votes CASCADE;
    `);

    // ============================================================
    // Phase 23a: Vote Set Drift Event Log
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS vote_set_changes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        parent_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        child_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        action VARCHAR(20) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_vote_set_changes_parent_user_time
        ON vote_set_changes(parent_edge_id, user_id, created_at);
    `);

    // ── Phase 27a: Retire links/fliplinks view modes from graph_tabs ──
    // Flip View retired: normalize any 'flip' tab back to the default children view
    // too (the column stays; 'flip' is no longer written or read).
    await client.query(`
      UPDATE graph_tabs SET view_mode = 'children'
      WHERE view_mode IN ('links', 'fliplinks', 'flip')
    `);

    // Phase 28g: Widen concept name column from VARCHAR(40) to VARCHAR(255)
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'concepts' AND column_name = 'name'
            AND character_maximum_length < 255
        ) THEN
          ALTER TABLE concepts ALTER COLUMN name TYPE VARCHAR(255);
        END IF;
      END $$;
    `);

    // Phase 30g: Informational page comments and comment votes
    await client.query(`
      CREATE TABLE IF NOT EXISTS page_comments (
        id SERIAL PRIMARY KEY,
        page_slug VARCHAR(50) NOT NULL,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_page_comments_page ON page_comments(page_slug);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS page_comment_votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        comment_id INTEGER REFERENCES page_comments(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, comment_id)
      );
      CREATE INDEX IF NOT EXISTS idx_page_comment_votes_comment ON page_comment_votes(comment_id);
    `);

    // Phase 30g-2: Add parent_comment_id for 1-level nested replies
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'page_comments' AND column_name = 'parent_comment_id'
        ) THEN
          ALTER TABLE page_comments ADD COLUMN parent_comment_id INTEGER REFERENCES page_comments(id) ON DELETE CASCADE;
          CREATE INDEX idx_page_comments_parent ON page_comments(parent_comment_id);
        END IF;
      END $$;
    `);

    // ── Phase 32b: Make email/password_hash nullable, add token_issued_after ──
    await client.query(`
      ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
    `);
    await client.query(`
      ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
    `);
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS token_issued_after TIMESTAMP;
    `);

    // ============================================================
    // Phase 35c: Fix Foreign Key Constraints for Account Deletion
    // Only fix FKs on tables that still exist after Phase 58a.
    // ============================================================
    try {
      const fksToFix = [
        { table: 'concepts',             column: 'created_by', constraint: 'concepts_created_by_fkey' },
        { table: 'attributes',           column: 'created_by', constraint: 'attributes_created_by_fkey' },
        { table: 'edges',                column: 'created_by', constraint: 'edges_created_by_fkey' },
        { table: 'concept_links',        column: 'added_by',   constraint: 'concept_links_added_by_fkey' },
      ];

      for (const { table, column, constraint } of fksToFix) {
        await client.query(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${constraint}`);
        await client.query(`ALTER TABLE ${table} ADD CONSTRAINT ${constraint} FOREIGN KEY (${column}) REFERENCES users(id) ON DELETE SET NULL`);
      }
      console.log('Phase 35c: Fixed foreign key constraints to ON DELETE SET NULL');
    } catch (phase35cErr) {
      console.error('Phase 35c: FK migration error:', phase35cErr.message);
    }

    // ============================================================
    // Phase 36a: Legal Compliance — Age Verification
    // ============================================================
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'age_verified_at'
        ) THEN
          ALTER TABLE users ADD COLUMN age_verified_at TIMESTAMP;
        END IF;
      END $$;
    `);

    // Backfill test users with fake emails (only where email IS NULL)
    const testEmails = [
      { username: 'alice', email: 'alice@test.com' },
      { username: 'bob', email: 'bob@test.com' },
      { username: 'carol', email: 'carol@test.com' },
      { username: 'dave', email: 'dave@test.com' },
      { username: 'eve', email: 'eve@test.com' },
      { username: 'frank', email: 'frank@test.com' },
    ];
    for (const { username, email } of testEmails) {
      await client.query(
        'UPDATE users SET email = $1 WHERE username = $2 AND email IS NULL',
        [email, username]
      );
    }

    // Set age_verified_at for all test users where it's NULL
    await client.query(`
      UPDATE users SET age_verified_at = NOW()
      WHERE username IN ('alice', 'bob', 'carol', 'dave', 'eve', 'frank')
        AND age_verified_at IS NULL
    `);

    // ── Phase 39a: Combo Infrastructure ──
    // Combos are user-created collections of edges (concepts-in-context).

    await client.query(`
      CREATE TABLE IF NOT EXISTS combos (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_combos_name_lower ON combos (LOWER(name));
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_combos_created_by ON combos(created_by);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS combo_edges (
        id SERIAL PRIMARY KEY,
        combo_id INTEGER REFERENCES combos(id) ON DELETE CASCADE,
        edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(combo_id, edge_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_combo_edges_combo ON combo_edges(combo_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_combo_edges_edge ON combo_edges(edge_id);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS combo_subscriptions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        combo_id INTEGER REFERENCES combos(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, combo_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_combo_subscriptions_user ON combo_subscriptions(user_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_combo_subscriptions_combo ON combo_subscriptions(combo_id);
    `);

    // Phase 39e: Add group_id to combo_subscriptions for tab group support
    await client.query(`
      ALTER TABLE combo_subscriptions ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES tab_groups(id) ON DELETE SET NULL;
    `);

    // Phase 67: Situation (combo) votes — an endorsement signal independent of
    // which situations a user has open as tabs (combo_subscriptions now backs
    // "open tabs"). Mirrors tunnel_votes: a simple per-row toggle vote.
    await client.query(`
      CREATE TABLE IF NOT EXISTS combo_votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        combo_id INTEGER REFERENCES combos(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, combo_id)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_combo_votes_combo ON combo_votes(combo_id);
    `);

    // Phase 39e: Change combos.created_by to ON DELETE SET NULL for existing databases
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.table_constraints
          WHERE table_name = 'combos' AND constraint_type = 'FOREIGN KEY'
          AND constraint_name = (
            SELECT constraint_name FROM information_schema.key_column_usage
            WHERE table_name = 'combos' AND column_name = 'created_by'
          )
        ) THEN
          ALTER TABLE combos DROP CONSTRAINT IF EXISTS combos_created_by_fkey;
          ALTER TABLE combos ADD CONSTRAINT combos_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    // Phase 40b: Set password_hash for test users (alice-frank) to known test password
    const testPasswordHash = await bcrypt.hash('testpass123!', 10);
    await client.query(`
      UPDATE users
      SET password_hash = $1
      WHERE username IN ('alice', 'bob', 'carol', 'dave', 'eve', 'frank')
    `, [testPasswordHash]);

    // ============================================================
    // Phase 41a: ORCID Integration — add orcid_id column to users
    // ============================================================
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'orcid_id'
        ) THEN
          ALTER TABLE users ADD COLUMN orcid_id VARCHAR(19);
        END IF;
      END $$;
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_orcid
        ON users(orcid_id) WHERE orcid_id IS NOT NULL
    `);

    // ============================================================
    // Phase 43a: Tunnel Links table
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS tunnel_links (
        id SERIAL PRIMARY KEY,
        origin_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        linked_edge_id INTEGER REFERENCES edges(id) ON DELETE CASCADE,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(origin_edge_id, linked_edge_id)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tunnel_links_origin ON tunnel_links(origin_edge_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tunnel_links_linked ON tunnel_links(linked_edge_id)
    `);

    // Phase 43a: Tunnel Votes table
    await client.query(`
      CREATE TABLE IF NOT EXISTS tunnel_votes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        tunnel_link_id INTEGER REFERENCES tunnel_links(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, tunnel_link_id)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tunnel_votes_link ON tunnel_votes(tunnel_link_id)
    `);

    // ============================================================
    // Phase 59a: Tunnel link comments + allow duplicate tunnels
    // AD: Tunnel links allow duplicates between the same edge pair.
    //     Different comments are distinct contributions, exactly like
    //     concept_links. UNIQUE(origin_edge_id, linked_edge_id) dropped.
    // AD: tunnel_votes.UNIQUE(user_id, tunnel_link_id) unchanged —
    //     votes are per-row, each commented tunnel is its own row.
    // ============================================================
    await client.query(`
      ALTER TABLE tunnel_links ADD COLUMN IF NOT EXISTS comment TEXT
    `);

    // Drop UNIQUE(origin_edge_id, linked_edge_id) if it still exists
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'tunnel_links'::regclass
            AND contype = 'u'
            AND conname = 'tunnel_links_origin_edge_id_linked_edge_id_key'
        ) THEN
          ALTER TABLE tunnel_links
            DROP CONSTRAINT tunnel_links_origin_edge_id_linked_edge_id_key;
        END IF;
      END $$
    `);

    // Non-unique index to keep lookups fast after dropping the UNIQUE
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tunnel_links_origin_linked
        ON tunnel_links(origin_edge_id, linked_edge_id)
    `);

    // ============================================================
    // Phase 44: Cleanup cross-context swap votes
    // ============================================================
    const crossContextSwaps = await client.query(`
      DELETE FROM replace_votes rv
      USING edges src, edges rep
      WHERE rv.edge_id = src.id
        AND rv.replacement_edge_id = rep.id
        AND (
          src.parent_id IS DISTINCT FROM rep.parent_id
          OR src.graph_path IS DISTINCT FROM rep.graph_path
          OR (src.parent_id IS NULL AND rep.parent_id IS NULL AND src.attribute_id != rep.attribute_id)
        )
    `);
    if (crossContextSwaps.rowCount > 0) {
      console.log(`Phase 44: Deleted ${crossContextSwaps.rowCount} cross-context swap votes`);
    }

    // ── Phase 51a: Click-wrap consent columns ──
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'tos_accepted_at'
        ) THEN
          ALTER TABLE users ADD COLUMN tos_accepted_at TIMESTAMP;
        END IF;
      END $$;
    `);
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'tos_version_accepted'
        ) THEN
          ALTER TABLE users ADD COLUMN tos_version_accepted VARCHAR(32);
        END IF;
      END $$;
    `);

    // Phase 56a — Hard-delete of page_comments rows for retired pages
    await client.query(
      `DELETE FROM page_comments WHERE page_slug IN ('constitution', 'donate')`
    );

    // ============================================================
    // Phase 61a: Email verification and password reset token columns
    // ============================================================
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP;
    `);
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_token VARCHAR(64);
    `);
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_expires_at TIMESTAMP;
    `);
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_token VARCHAR(64);
    `);
    await client.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_expires_at TIMESTAMP;
    `);
    // Partial indexes — only index non-NULL tokens (cheap on common NULL case)
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_users_email_verification_token
        ON users(email_verification_token) WHERE email_verification_token IS NOT NULL;
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_users_password_reset_token
        ON users(password_reset_token) WHERE password_reset_token IS NOT NULL;
    `);

    // ============================================================
    // Phase 61d/e: Enforce ORCID required, drop Twilio-era columns
    // ============================================================
    await client.query(`
      ALTER TABLE users DROP COLUMN IF EXISTS phone_hash;
    `);
    await client.query(`
      ALTER TABLE users DROP COLUMN IF EXISTS phone_lookup;
    `);
    // Backfill any users missing orcid_id with fake ORCID iDs so NOT NULL can be applied
    const nullOrcidUsers = await client.query(
      'SELECT id FROM users WHERE orcid_id IS NULL ORDER BY id'
    );
    for (let i = 0; i < nullOrcidUsers.rows.length; i++) {
      const fakeOrcid = `0000-0000-0000-${String(nullOrcidUsers.rows[i].id).padStart(4, '0')}`;
      await client.query(
        'UPDATE users SET orcid_id = $1 WHERE id = $2',
        [fakeOrcid, nullOrcidUsers.rows[i].id]
      );
    }

    // Make orcid_id NOT NULL (all existing accounts must already have one)
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'orcid_id' AND is_nullable = 'YES'
        ) THEN
          ALTER TABLE users ALTER COLUMN orcid_id SET NOT NULL;
        END IF;
      END $$;
    `);

    // ============================================================
    // Phase 62b: Addenda tables for concept_links and tunnel_links
    // Append-only addenda that authors can post below their original
    // comment. The original comment is now immutable.
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS concept_link_addenda (
        id SERIAL PRIMARY KEY,
        concept_link_id INTEGER NOT NULL REFERENCES concept_links(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_concept_link_addenda_link
        ON concept_link_addenda(concept_link_id);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tunnel_link_addenda (
        id SERIAL PRIMARY KEY,
        tunnel_link_id INTEGER NOT NULL REFERENCES tunnel_links(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tunnel_link_addenda_link
        ON tunnel_link_addenda(tunnel_link_id);
    `);

    // ============================================================
    // Phase 64a: Safe Browsing rejection audit log
    // ============================================================
    await client.query(`
      CREATE TABLE IF NOT EXISTS safe_browsing_rejections (
        id SERIAL PRIMARY KEY,
        attempted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        url_hash CHAR(64) NOT NULL,
        threat_types TEXT[] NOT NULL,
        source VARCHAR(16) NOT NULL,
        rejected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_safe_browsing_rejections_user
        ON safe_browsing_rejections(attempted_by_user_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_safe_browsing_rejections_hash
        ON safe_browsing_rejections(url_hash);
    `);

    // Mentions was intentionally removed. No code reads or writes
    // comment_mentions; drop the orphaned table (idempotent).
    await client.query(`DROP TABLE IF EXISTS comment_mentions CASCADE`);

    // ============================================================
    // Phase 78a: change-history baseline. For every CURATED community that has at
    // least one visible edge and NO change_batches yet, write one `baseline` batch
    // (user NULL) whose events reproduce the current state: a question_added for
    // each visible edge and an answer_added for each non-legal-held answer on one,
    // each after.addedAt = the row's original created_at. With the baseline,
    // replaying a community's events in order yields its current state. Set-based
    // and idempotent: a community that already has any batch is skipped, so running
    // the migration again adds nothing. Runs after every table it reads exists
    // (all table creation is complete above).
    // ============================================================
    await client.query('BEGIN');
    try {
      const pending = await client.query(
        `SELECT comm.id
           FROM communities comm
          WHERE comm.mode = 'curated'
            AND NOT EXISTS (SELECT 1 FROM change_batches cb WHERE cb.community_id = comm.id)
            AND EXISTS (
              SELECT 1 FROM edges e JOIN concepts c ON c.id = e.child_id
               WHERE c.community_id = comm.id
                 AND e.is_hidden = false AND e.deleted_at IS NULL AND e.legal_hold = false
            )`
      );
      for (const row of pending.rows) {
        await writeBaseline(client, { communityId: row.id, userId: null, source: 'baseline', action: 'baseline' });
      }
      await client.query('COMMIT');
      if (pending.rows.length > 0) {
        console.log(`Phase 78a: wrote change-history baseline for ${pending.rows.length} curated community(ies)`);
      }
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }

    console.log('Database tables created/migrated successfully!');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error creating tables:', error);
    throw error;
  } finally {
    client.release();
  }
};

// Run migration
createTables()
  .then(() => {
    console.log('Migration completed');
    process.exit(0);
  })
  .catch((error) => {
    console.error('Migration failed:', error);
    process.exit(1);
  });
