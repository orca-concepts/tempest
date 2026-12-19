# Phase 75 — Search placements, raised-by links, copying a community

Planned December 19, 2026. Three sub-phases, each built and committed separately, in order: **75a** (search opens questions where they sit), **75b** (raised-by links, curated communities only), **75c** (copying a community). Motivated by the first real import (the question-extraction framework's mechanistic interpretability run: 3,014 questions, 2,099 answers, December 19, 2026), where search is the main way into a large graph and the papers' raised questions are part of what the graph shows.

## Decisions (December 19, 2026)

1. **Raised-by is shown as links in both directions, not on hover.** A paper's raised questions can be far from it on screen, and hover does nothing on touch screens.
2. **Raised-by is set by imports and editable by owners** in Edit mode. Owner edits win on re-import, as in Phase 74c (Decision 5 there).
3. **Raised-by is curated-only in this phase**, like tags (403 `curated_only` in open communities).
4. **Any logged-in user can copy any community they can see.**
5. **A copy is always a curated community** whose only owner is the copier. Copying an open community turns its links into answers.
6. **What a copy carries:** questions, their structure, answers or links (url, title, publication date, comment, "Published in", original author), tags and raised-by links. **Not copied:** votes of any kind, reader feedback, owners, import history, anything hidden or soft-deleted (with everything beneath it), and anything under legal hold.
7. **Credit and snapshot.** The copier is the poster of everything in the copy (`added_by` / `created_by` = copier), because they chose to republish it there and are responsible for it in the new community (including for copyright notices and strikes). The original poster of each answer or link is kept in `concept_links.original_added_by` for credit (revised December 19, 2026, after 75c was first built; it had kept the original `added_by`). The copy shows "Copied from [source] on [date]", linking to the source. A copy is a one-time snapshot: later changes to either side never flow across.
8. **Legal:** a line about copies goes into the Terms redlines already with the attorney; copying does not wait for it (content stays on Orca, authors credited).

---

## 75a — Search opens a question where it sits

### The problem
`SearchField.jsx` `handleResultClick` opens a chosen result as a decontextualized root (`path: []`). Children are path-scoped, so any question that is not a root shows "No sub-questions yet", even when it has sub-questions in its real place. Roots are unaffected.

### Behaviour
- **One visible placement in the community** (the usual case in curated communities): clicking the result opens the question at that placement (`path` = that edge's `graph_path`), exactly as if the reader had clicked down to it.
- **Several visible placements** (common in open communities, where the same question can sit under several parents): clicking the result expands it in the dropdown into one row per placement, each showing the placement's breadcrumb (ancestor names, root first, shortened with "…" in the middle when long) and, in muted text, its sub-question count. Clicking a row opens that placement. Show at most 10 placements, then "and N more" (not clickable).
- **No visible placement** (everything hidden or deleted): keep today's behaviour.
- Standalone mode (no graph tab) navigates to `/concept/:id?path=<graph_path>` for a single placement, and uses the same expanded rows for several.
- The rest of search (add-as-sub-question, exact-match logic, curated search-only bar) is unchanged.

### Backend
- The search endpoint used by `conceptsAPI.searchConcepts` adds `placements` to each result: `[{ edgeId, graphPath: [int], ancestorNames: [string], childCount }]`, visible edges only (`is_hidden = false`, `deleted_at IS NULL`, not `legal_hold`, and no hidden or deleted edge on the way down from the root), within the active community, at most 10, plus `placementCount` (the full count). Resolve ancestor names for all results in one query (no per-result query).
- No new route; the response grows. Guests get the same placements as logged-in users.

---

## 75b — Raised-by links (curated communities only)

### 75b-1. Schema (idempotent in `migrate.js`)
- **`edge_raised_by`** — `id`, `edge_id` (FK edges, CASCADE), `url` (VARCHAR 2048, trimmed), `title` (VARCHAR 255, nullable), `added_by` (FK users, SET NULL), `created_at`. Unique `(edge_id, url)`; index on `url`. At most 20 rows per edge (400 `raised_by_limit`).
- Raised-by sits on the **edge** (a question in its place), like tags, so restructure moves keep it.
- **`import_map`** gains `imported_raised_by` (JSONB, nullable): the sorted list of URLs the last import set on that question. Used to detect owner edits.

### 75b-2. Import format (`docs/IMPORT_FORMAT.md`, still `orca-import/1`)
- Questions gain an optional field **`raised_by`**: an array of 1–20 `http://` or `https://` URLs (≤2048 characters each, unique within the array), the papers that raised this question. Validation rule 4 extends to these URLs.
- The title shown for a raised-by URL is taken from an answer in the same file with the same URL; if none, it is stored without a title (see display below).
- Raised-by URLs pass through Google Safe Browsing with the answer URLs; an unsafe one is skipped and listed in the preview with the unsafe answers.
- Re-imports: if the question's current raised-by set in Orca equals `imported_raised_by`, the source's new set is applied; if it differs (an owner edited it), the source's set is skipped and listed as a conflict. New questions get the source's set. The dry-run preview counts raised-by changes alongside tag changes.

### 75b-3. API
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/raised-by/edges/:edgeId/set` | Yes | Owners only, curated only. Body `{ items: [{ url, title? }] }` replaces the edge's raised-by list. URLs validated (http/https, ≤2048), checked by Safe Browsing (400 `unsafe_url`), deduplicated after trimming. 400 `raised_by_limit` over 20. Rate-limited like other owner writes. |
| GET | `/api/raised-by/papers?communityId=&q=` | Guest | Papers already in the community for the picker: distinct trimmed answer URLs with their most recent title, matching `q` in title or URL (case-insensitive), at most 20. Curated only. |

**Read paths (curated communities only; omitted in open ones):**
- Each question row in `GET /concepts/root`, each child and the page's own question in `GET /concepts/:id`: `raisedBy: [{ url, title, linkId }]`. `title` is the stored title, else the most recent title of an answer with that URL in the community, else null. `linkId` is the answer to open in Orca for that paper (see below), else null.
- Each curated answer (`answers[]` and `GET /votes/web-links/:edgeId`): `raisedQuestions: [{ edgeId, conceptId, name, graphPath }]`, the visible questions in the community whose raised-by includes this answer's URL (trimmed match), at most 20, plus `raisedCount`.
- Compute both for all rows of a response in one query each (no per-row query).
- **Choosing `linkId`:** among visible answers in the community with that URL, the one whose edge's `graph_path` shares the longest leading run with the raised question's own path (usually its sibling); ties go to the oldest answer.

### 75b-4. Interface
- **On an answer (everyone):** when `raisedCount > 0`, a small muted line after the answer's tags: "Raised 1 open question" / "Raised N open questions". It is a `<button>` that expands a list of those questions; each opens the question at its placement. Collapsed by default.
- **On a question card and on the question's own page (everyone):** when `raisedBy` is not empty, a muted line below the question text and tag chips: "Raised by" followed by each paper's title (or the URL's host when there is no title), separated by "; ". A title with a `linkId` opens `/link/:id` (the paper's answer in this graph, highlighted); without one it opens the URL in a new tab (`noopener noreferrer`), with the external-link treatment other links use.
- **Editing (owners, Edit mode):** each question card and the question page get a "Raised by" button beside the Tags picker. It opens a small panel: the current list with a remove button per paper; a search box over the community's papers (`/api/raised-by/papers`); and "Add a paper by link" (URL and optional title). Save replaces the list (one call). No `window.confirm`.
- Raised-by lines appear in View and Edit mode, not in graph view or search results.

---

## 75c — Copying a community

### 75c-1. Schema (idempotent in `migrate.js`)
- **`concept_links`** gains `original_added_by` (FK users, SET NULL, nullable): for a copied answer or link, the User who first posted it. Null for everything not made by a copy.
- **`communities`** gains `copied_from_id` (FK communities, SET NULL), `copied_from_name` (VARCHAR 255, the source's name at copy time, kept if the source is later renamed or deleted), `copied_at` (TIMESTAMPTZ). All nullable.

### 75c-2. API
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/communities/:id/copy` | Yes | Body `{ name, description?, dryRun }`. Any logged-in user; the source must be one they can see. `dryRun: true` returns counts and creates nothing. Otherwise creates the copy in one transaction and returns `{ community }` (id, slug, name). 409 `name_taken` (the app's name rules); 404 if the source is not found; 413 `too_large` over 20,000 visible edges. Rate limit: 10 copies per user per 24 hours (429). |

**Dry-run counts:** `{ questions, answers, tagGroups, raisedBy, skippedHidden, skippedLegalHold, sourceMode }`.

### 75c-3. What the copy does
- Creates a `curated` community (name and description from the body; slug by the app's slug rules; `created_by` = copier; copier as the only `community_owners` row; `copied_from_*` set).
- **Questions and structure:** every visible edge of the source (not hidden, not soft-deleted, not `legal_hold`, and no hidden, deleted or legal-held edge above it) is copied. Each distinct concept becomes a new concept in the new community (same name, `created_by` = the copier). Each copied edge gets the new concept ids and a `graph_path` rewritten through the old-to-new concept map; `attribute_id` kept, `created_by` = the copier; `created_at` = now. Open communities' multiple placements of one question are all copied, as separate edges of the one new concept.
- **Answers:** every `concept_links` row on a copied edge that is not `legal_hold` becomes a new row on the new edge with the same `url`, `title`, `comment`, `published_on` and `publisher`; `added_by` = the copier; `original_added_by` = the source row's `original_added_by` if set (a copy of a copy), else its `added_by`. Open-community links without `published_on` stay without it; curated display must handle a missing date (show nothing where the date would be) and sort such answers last. Link votes and addenda are not copied.
- **Tags** (curated sources only): tag groups and values (names, settings, positions) are recreated in the new community; `edge_tags` and `link_tags` are recreated on the new edges and links, `added_by` = the copier.
- **Raised-by** (curated sources only): `edge_raised_by` rows recreated on the new edges, `added_by` = the copier.
- **Not copied:** votes (save, swap, link, feedback), vote sets, feedback items and replies, owners, import sources, runs and maps (importing the same source into a copy later treats everything as new), moderation flags and comments, graph tabs.
- Performance: set-based SQL (insert-select with mapping tables), not one query per row. The 3,014-question test community should copy in a few seconds.

### 75c-4. Interface
- **"Copy" button** in `CommunityHeaderControls`, both modes, logged-in users only (owners too). Guests do not see it.
- **Copy overlay:** name (required, prefilled "Copy of [source name]", trimmed to the name limit), description (optional, prefilled with the source's), then the dry-run counts in plain sentences ("3,014 questions, 2,099 answers, 5 tag groups and 395 raised-by links will be copied. 2 hidden questions will be left out."), and a short "Not copied" line: votes, reader feedback, owners and import history. For an open source, one more line: "The copy will be a curated community: you will be its only owner, and links become answers." Buttons: Copy, Cancel. Errors shown inline.
- After copying, switch to the new community (the same path as choosing it in Communities) and open its root page.
- **Attribution line** on the copy's community page, under the title row: "Copied from [source name] on [date]". The name links to the source community (`/c/:slug`) while it exists; plain text if it was deleted.

---

## Out of scope
- Raised-by and tags in open communities.
- Keeping a copy in step with its source, merging back, or notifying the source's owners.
- Copying a single branch rather than a whole community (possible later with the same machinery).
- Changing the import format version.
