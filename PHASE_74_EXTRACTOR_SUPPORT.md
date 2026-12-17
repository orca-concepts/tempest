# Phase 74 — Extractor support: sub-question wording, paper counts, tags, import

Planned December 17, 2026. Three sub-phases, each built and committed separately, in order: **74a** (wording and descendant counts), **74b** (tags, curated communities only), **74c** (importing extractor output). The question-extraction framework (separate repository, see ORCA_STATUS.md "Closed Question Extraction Framework") gets a matching `qx export orca` command once 74c is specced in code.

## Decisions (December 17, 2026)

1. **Tags are curated-only in this phase.** Owners define tag groups and apply tags; readers see tags and can filter and sort by them. Open communities get no tags (endpoints return 403 `curated_only`). Open-community tagging needs its own design (who applies, disputes).
2. **Deleting a tag group or value that is in use is allowed, with a dry-run preview** showing how many questions and answers lose the tag, then a confirm (the Phase 73 pattern).
3. **Descendant counts in both modes, worded per mode.** Curated cards say "N papers", open cards say "N links". Both count the question and everything beneath it.
4. **Re-imports never remove anything on their own.** Questions and answers that are no longer in the source file are listed in the preview; they stay unless the owner ticks them for removal (soft delete).
5. **Owner edits in Orca always win over the source** on re-import (see 74c).

---

## 74a — "Sub-questions" wording and descendant counts

### 74a-1. Wording
Replace the user-facing word "child"/"children" for questions with "sub-question"/"sub-questions" everywhere it appears in the interface, in both modes: card counts, graph view, restructure bar and previews, ungroup confirm text, feedback kind labels shown to users (the `new_child` kind is labeled "New sub-question"; its stored value stays `new_child`), branch suggestion panels, inbox, empty states, tooltips, aria-labels and alt text.

Not in scope: code identifiers, API fields and routes, database columns and CHECK values, `ORCA_STATUS.md`, the "thoroughly conscious ignorance" essay text and the legal documents. Singular and plural must both read correctly ("1 sub-question", "3 sub-questions").

### 74a-2. Descendant counts
- **What is counted:** the number of distinct URLs among links (curated: answers) on the card's own edge and on every path-scoped descendant edge. Only visible edges count (`is_hidden = false` and `deleted_at IS NULL`, the edge and every edge on the way down), and only links not under legal hold or legal removal. Distinct means the stored `url` after trimming; no further normalization in this phase.
- **Where it shows:**
  - Every card, replacing the current count text. Curated: "`N papers`" (was "`N answers`"). Open: "`N links`" (was the card's own link count). The sub-question count stays beside it: "`3 sub-questions · 12 papers`". A count of zero is shown as "`0 papers`" / "`0 links`" only when the card has sub-questions; leaf cards with nothing show nothing, as today.
  - Graph view rows (both modes), in the same muted style as the current counts.
  - The in-card answer section (curated) and `CardLinksSection` (open) are unchanged: they still show the card's own answers and links.
- **Backend:** add `descendantLinkCount` to each row of `GET /concepts/root`, each child of `GET /concepts/:id`, and each node of `GET /concepts/graph`. Compute it for all rows of a response in one query (no per-row query): for each card edge, the descendant edges are those whose `graph_path` begins with the card's `graph_path || child_id` (root cards: `ARRAY[child_id]`), plus the card's own edge. Path-scoped, per the AD #137 rule; never match on concept identity alone. Check `EXPLAIN ANALYZE` on the largest local community and keep each of these endpoints within about 50 ms of its current time; add an index only if the plan needs one (idempotent in `migrate.js`).
- **Sorting is unchanged** (curated recency sort, open save-count sort).

---

## 74b — Tags (curated communities only)

### 74b-1. Schema (idempotent in `migrate.js`)
- **`tag_groups`** — `id`, `community_id` (FK communities, CASCADE), `name` (VARCHAR 60), `applies_to` (CHECK `question` / `answer` / `both`), `multi` (BOOLEAN, default false: one value per question or answer), `show_on_cards` (BOOLEAN, default true), `position` (INT), `created_by` (FK users, SET NULL), `created_at`. Unique `(community_id, LOWER(name))`.
- **`tag_values`** — `id`, `group_id` (FK tag_groups, CASCADE), `label` (VARCHAR 60), `position` (INT), `created_at`. Unique `(group_id, LOWER(label))`.
- **`edge_tags`** — `edge_id` (FK edges, CASCADE), `value_id` (FK tag_values, CASCADE), `added_by` (FK users, SET NULL), `created_at`. PRIMARY KEY `(edge_id, value_id)`; index on `value_id`.
- **`link_tags`** — `link_id` (FK concept_links, CASCADE), `value_id` (FK tag_values, CASCADE), `added_by`, `created_at`. PRIMARY KEY `(link_id, value_id)`; index on `value_id`.
- Limits: 20 groups per community, 30 values per group (400 `tag_limit`).
- Tags sit on **edges** (a question in its context), matching path-dependent identity: the same question under two parents can be tagged differently. Restructuring moves keep edge ids, so tags move with their questions.

### 74b-2. API (`/api/tags`, new route file mounted in `server.js`)
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/community/:communityId` | Guest | Groups (ordered by `position`) with their values (ordered) and per-value usage counts (questions, answers). Open communities: empty list. |
| POST | `/groups` | Yes | Owners only. Body `{ communityId, name, appliesTo, multi, showOnCards, values: [label] }`. 409 `name_taken`. |
| POST | `/groups/:id/edit` | Yes | Owners only. Any of `{ name, appliesTo, multi, showOnCards, position }`; values: `{ addValues: [label], renameValues: [{ id, label }], reorderValues: [id] }`. Changing `multi` from true to false or narrowing `appliesTo` returns 409 `would_conflict` with counts unless `dryRun: false` and `confirm: true` (then extra tags are removed, keeping the lowest-position value per item). |
| POST | `/values/:id/delete` | Yes | Owners only. Body `{ dryRun }`. Returns `{ questionsAffected, answersAffected }`. |
| POST | `/groups/:id/delete` | Yes | Owners only. Body `{ dryRun }`. Same return shape. |
| POST | `/edges/:edgeId/set` | Yes | Owners only. Body `{ groupId, valueIds }` replaces that group's tags on the edge. 400 `not_applicable` if the group does not apply to questions; 400 `single_value` if `multi` is false and more than one id is given; 400 `wrong_community` if the group, values and edge are not in the same community; 409 `edge_deleted`. |
| POST | `/links/:linkId/set` | Yes | Same for answers (`applies_to` must include `answer`). |

Gating uses the `communityAccess.js` helpers (403 `curated_only`, 403 `curated_owner_only`). All writes are rate-limited like other owner writes.

**Read paths:** `GET /concepts/root`, `GET /concepts/:id` (children and the page's own question), `GET /votes/web-links/:edgeId` and the curated `answers[]` arrays carry `tagValueIds: [int]` per question and per answer (curated communities only; omitted in open ones). The frontend resolves ids against the community's group list, fetched once per community and cached.

### 74b-3. Interface
- **Tag settings (owners):** a "Tags" button in `CommunityHeaderControls` (curated, owners) opens a `TagSettingsOverlay`: list of groups; create, rename, reorder (up/down buttons), set "applies to", single or multiple values, "show on cards"; add, rename, reorder and delete values. Deletes run the dry run first and show "Removes this tag from N questions and M answers" with Confirm / Cancel.
- **On cards (everyone):** below the question text, small chips for the card's values in groups with `show_on_cards`, ordered by group then value position. Answers show their chips after the publication date. Chips: plain text, grey border, no colour coding, no italics, no emoji.
- **Editing (owners, Edit mode):** a "Tags" button on each card and on each answer opens a small picker listing the groups that apply, with radio buttons (single) or checkboxes (multiple). Saving calls the set endpoint per changed group.
- **Filter and sort (everyone, curated communities with at least one group):** a bar above the grid on the community root list and on question pages:
  - **Filter:** pick one or more values (grouped by tag group). A card matches if it, or one of its answers, has any selected value from each group with a selection (OR within a group, AND across groups). A "Clear" button. The count of hidden cards is shown ("Showing 7 of 12").
  - **Sort:** "Default" or "By <group>": cards ordered by the position of their value in that group (untagged last), then by the default order.
  - Filter and sort are client-side over the cards already loaded, kept per open tab in memory, and reset when the community changes. Apply the Stale-State Guard on navigation-keyed fetches.
- **Graph view, search and open communities:** no tag display or filtering in this phase.
- **Feedback:** readers suggest tag changes through the existing "general" feedback kind; no new kind.

---

## 74c — Importing extractor output into a curated community

### 74c-1. The import format (`docs/IMPORT_FORMAT.md`, owned by this repository)
A single JSON file, UTF-8, at most 15 MB:
```json
{
  "format": "orca-import/1",
  "source": { "key": "question-extraction:mechinterp-decomposition", "name": "question-extraction", "version": "0.7", "generated_on": "2026-12-18" },
  "tag_groups": [
    { "key": "kind", "name": "Kind", "applies_to": "question", "multi": false, "show_on_cards": true,
      "values": [ { "key": "answered", "label": "Answered question" }, { "key": "ai_gap", "label": "AI-written open question" } ] }
  ],
  "questions": [
    { "id": "o1", "text": "How can a neural network be decomposed into interpretable parts?", "parent": null, "tags": { "kind": ["goal"] } },
    { "id": "c7", "text": "Do sparse autoencoders …?", "parent": "o4", "tags": { "kind": ["answered"] } }
  ],
  "answers": [
    { "id": "c7:arxiv-2409.14507", "question": "c7", "url": "https://arxiv.org/abs/2409.14507", "title": "A is for Absorption…", "published_on": "2024-09-01", "comment": "Yes …", "tags": { "answer_type": ["direct"] } }
  ]
}
```
Rules:
- `source.key` identifies the source across imports; ids are stable strings unique within the source.
- Each question has at most one `parent` in this format version (null for roots). A source with several parents for one question exports its first parent; the export lists the rest in a warning.
- `text` at most 255 characters; answers need `url`, `title` (at most 255), `published_on` (YYYY-MM-DD) and may have `comment`.
- Tag group and value `key`s map to tag groups and values by key (stored, see below); `name` and `label` are used when creating them.

### 74c-2. Schema (idempotent in `migrate.js`)
- **`import_sources`** — `id`, `community_id` (FK, CASCADE), `source_key` (VARCHAR 255), `created_by`, `created_at`. Unique `(community_id, source_key)`.
- **`import_runs`** — `id`, `source_id` (FK, CASCADE), `user_id` (SET NULL), `file_sha256`, `counts` (JSONB), `created_at`.
- **`import_map`** — `source_id` (FK, CASCADE), `kind` (CHECK `question` / `answer` / `tag_group` / `tag_value`), `external_id`, `edge_id` (FK edges, SET NULL), `link_id` (FK concept_links, SET NULL), `tag_group_id` / `tag_value_id` (FK, SET NULL), `imported_text` (the question text or answer comment as last imported), `imported_parent` (the parent external id as last imported), `imported_hash` (hash of the answer's url, title, date and comment as last imported), `last_run_id`. PRIMARY KEY `(source_id, kind, external_id)`.

### 74c-3. API
`POST /api/communities/:id/import` — curated owners only (403 `curated_only`, `curated_owner_only`). Body `{ file, dryRun, removeIds?: [external ids] }`. A larger JSON body limit (15 MB) applies to this route only. Rate-limited.

Validation errors (400 `invalid_import` with a list) stop the import before any change: wrong `format`, duplicate ids, missing parents, cycles, over-long text, missing answer fields.

Per item, compared with `import_map`:
- **New** (no mapping): create it. Questions reuse an existing concept with the same text in the community (case-insensitive), as the app does elsewhere; each new placement is a new edge under its parent's mapped edge. Answers are new `concept_links` rows with `published_on`, `added_by` = the importer. URLs go through Safe Browsing in batches; unsafe URLs are skipped and listed.
- **Changed in the source, untouched in Orca:** apply it. Text change → rename (existing rename helper; a clash with another question is a conflict). Parent change → move (the Phase 73 path-rewrite helper). Answer change → edit the link. Tag change → set tags.
- **Changed in Orca since the last import** (current text differs from `imported_text`, current parent differs from the mapped `imported_parent`, answer hash differs, or the item was deleted in Orca): **skip and list as a conflict**. Owner edits win, including deletions: a question the owner deleted is never re-added by a re-import.
- **No longer in the source:** list it; remove (soft delete, one `delete_batch_id`; answers hard-deleted per curated answer rules) only the ids in `removeIds`.
- **Tag groups and values** are created by key if missing; existing ones keep their owner-edited names.

The dry run performs everything inside the transaction and rolls back, returning `{ counts: { newQuestions, newAnswers, renamed, moved, answersChanged, tagsChanged, conflicts, notInSource, unsafeUrls }, lists: { conflicts, notInSource, unsafeUrls, warnings } }` with each list item's external id, text and reason. The real run returns the same and writes an `import_runs` row.

### 74c-4. Interface
- An "Import" button in `CommunityHeaderControls` (curated, owners) opens an `ImportOverlay`: choose a `.json` file (read in the browser), then the dry run runs automatically and shows the counts and the lists. "No longer in the source" items have checkboxes (none ticked by default). Confirm runs the import with the ticked ids; the result shows the same counts. The overlay also shows the last import (date, counts; no usernames).
- Large previews: lists collapse after 20 items with "Show all".

### 74c-5. After 74c
- The extractor gains `qx export orca <run>` producing `orca-import/1` (prompt in the question-extraction repository). It will export tag groups for: kind (answered question, goal, review goal, open question from a paper, AI-written open question), answer type, central question, answer check (faithful, corrected), and gap type.
- `backend/scripts/import-qx.js` becomes a fallback for local experiments; the overlay is the supported path.

## Non-goals for Phase 74
Tags in open communities; tags in graph view or search; multi-parent imports; scheduled or automatic re-imports (owners re-upload a newer file); importing into open communities; exporting a community back to the format.

## Testing
Each sub-phase adds a section to `ORCA_TESTS.md` and runs Level 1. Scripted API tests on a separate-port backend cover success, every error code, and permissions (owner / reader / guest / open community). For 74c, the end-to-end test imports a fixture file, edits one question in Orca, re-imports a changed file, and checks that the edit wins and is listed as a conflict.
