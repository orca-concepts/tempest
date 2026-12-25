# ORCA — Project Status & Technical Reference

**Last Updated:** December 21, 2026 (guest deep links adopt the question's community; question-page Share copies the question link; author outreach drafts started. December 20: Phase 77: contributor role in curated communities, deployed the same evening; Phases 72–75 deployed to production; the mechanistic interpretability run imported into the live curated community "Mechanistic Interpretability: Network Decomposition" (`/c/mechanistic-interpretability-network-decomposition`); Phase 76: collapsible tag filters, "most recent paper" dates and sort label, whole-word search, titled raised-by entries in imports; December 19 Terms and Privacy Policy published; extractor export: plain-text titles, "No sub-goal yet" placement tag, the seed review as raised-by on its goals, trimmed Kind tags. Earlier, December 19: Phase 75 complete (75a search placements, 75b raised-by links, 75c copying a community; spec `PHASE_75_SEARCH_RAISED_BY_COPY.md`). December 17: Phase 74 complete (74a sub-questions and descendant counts, 74b tags, 74c import); spec `PHASE_74_EXTRACTOR_SUPPORT.md`, format `docs/IMPORT_FORMAT.md`)

This file is the canonical technical reference for Orca. It describes the system **as it is now**. Completed-phase narratives, commit lists, and the design history of removed features live in `ORCA_HISTORY.md`. `CLAUDE.md` holds the conventions loaded into every Claude Code session. `ORCA_TESTS.md` is the testing checklist.

---

## Current State

Orca is an open-source (AGPL v3) research-question graph platform for academics, live at **orcaconcepts.org** (Railway + Cloudflare). Users build hierarchical graphs of research questions, where a parent question is a goal that its children decompose, and attach links to the papers that bear on each question.

What is live:
- **Communities (Phase 71).** Every question lives in a community. Communities partition the graph: opening one shows only its questions. Anyone logged in can create a community. A cross-community "also asked in" bridge flags questions whose normalized text also exists in another community.
- **Community modes and owners (Phase 72a).** Each community is `open` or `curated`, chosen at creation and fixed. The creator is the first owner; owners can add and remove owners (any owner can remove any other, but never the last one). In curated communities only owners can add content, and nobody can vote or flag. Every community has a share link, `/c/:slug`.
- **Curated answers (Phase 72b).** In curated communities, links are shown as *answers* inside each question's card (title, publication date, comment), with no side links panel and no vote UI. Siblings sort open-questions-first, then by newest publication date.
- **Curated editing (Phase 72c).** Owners switch between View (exactly what readers see) and Edit. Edit mode: dashed outlines, click-to-edit question text (renames the question everywhere it appears in the community) and answer fields, add/remove answers, a "+" button to add questions, and soft delete of a question and its subtree. In curated communities the Add / Search bar is search-only.
- **Graph view (Phase 72d, both modes).** A "Graph" button on community and question pages opens the whole graph as a collapsible tree: from a question, that question's root graph with the current question highlighted and its path expanded; from the community page, every root. Curated trees nest answers; open trees show link counts.
- **Reader feedback (Phase 72e-1, curated only).** Each card has a feedback icon (with the open count) opening a panel where logged-in readers suggest a rewording, an answer change, or something else, with a comment. Feedback is public immediately; anyone logged in can reply and upvote; owners mark items incorporated/declined (optionally with a reply) and hide items or replies. Authors can edit/delete until an owner replies or the status changes. Feedback on deleted questions is archived (read-only).
- **Branch suggestions and inbox (Phase 72e-2).** A page-level icon (bottom corner of community and question pages) lets readers suggest new questions, nested to any depth with optional answers. Owners get an Inbox (header button with the open count) listing all feedback with Open / Incorporated / Declined / Archived filters; each item links to its card or page panel.
- **Links in cards and on the question's own page (Phase 72f, both modes).** Open-community cards show the question's top link (most votes, ties newest) with its vote button, and "Show N more links" expands the full list inside the card (all link features, Top / New sort, add-link form). Every question page shows that question's own links (open) or answers (curated) under its title; curated owners edit answers there in edit mode. There is no side links panel. `/link/:id` opens the link's own question page and highlights it.
- **Question-only graphs.** `question` is the only attribute (`ENABLED_ATTRIBUTES=question`).
- **Path-dependent identity.** The same question under two parents is two contextual entities with independent children, votes, and links.
- **Links on edges.** URLs with titles, immutable comments, author addenda, and upvotes, attached to one specific edge. **A link applies only to the question it is placed on and never surfaces on ancestor questions** (link inheritance was fully removed in October 2026).
- **Votes.** Save votes, swap votes (sibling-only), vote sets, and a display-only Votes overlay.
- **Restructuring curated graphs (Phase 73).** In Edit mode owners tick cards (root list or question page) and use an action bar to **Group under a new question** (inserts a goal question above the selection at the same level), **Move into…** (an existing sibling), or **Ungroup** a question (its children move up; it is soft-deleted). These are true moves: answers and feedback stay attached. Every action shows a dry-run preview first. Supports the recommended journal method: collect leaf questions from recent publications, then build upward.
- **Sub-questions and descendant counts (Phase 74a, December 17, 2026).** The interface says "sub-question(s)" wherever it used "child/children" for questions (both modes; code identifiers, API fields, the stored `new_child` feedback kind, the essay and legal pages unchanged). Cards and graph-view rows show "N sub-questions · N papers" (curated) or "· N links" (open), where the count is distinct trimmed URLs on the question's own edge and every visible path-scoped descendant edge (legal-held links excluded). The in-card answer and link sections still show only the card's own.
- **Tags (Phase 74b, December 17, 2026, curated communities only).** Owners open **Tags** in the community header to define tag groups (applies to questions, answers or both; single or multiple values; shown on cards or not) and their values, and delete or narrow them after a dry-run preview of how many questions and answers lose a tag. In Edit mode each card and each answer has a **Tags** picker. Everyone sees plain grey tag chips on cards (below the question) and answers (after the date), and a filter and sort bar on the root list and question pages: OR within a group, AND across groups, a card matching through its own tags or its answers'; sort by a group's value order. Filtering is client-side over loaded cards and per tab. Tags sit on edges (a question in its place) and answers, so restructure moves keep them. Not in open communities, graph view or search.
- **Import (Phase 74c, December 17, 2026, curated communities only).** Owners click **Import** in the community header and choose an `orca-import/1` JSON file (format in `docs/IMPORT_FORMAT.md`; written for exporters such as the question-extraction framework's `qx export orca`). A dry run runs automatically and previews counts and lists: new questions and answers, renames, moves, answer and tag changes, conflicts, items no longer in the source (with checkboxes, none ticked) and unsafe URLs; Confirm applies it in one transaction. Re-imports are keyed on the source's stable ids (`import_map`): source changes apply only to items untouched in Orca since the last import; anything an owner renamed, moved, edited or deleted in Orca is skipped and listed as a conflict, and deleted questions are never re-added; items missing from the source are removed only if ticked. Moves reuse the Phase 73 path rewrite (mapped placements are re-read after every move, so new items attach at current paths). The overlay shows the last import's date and counts. Fields the format does not know are ignored, so exporters can add fields before Orca uses them. Since Phase 75b, `questions[].raised_by` (1–20 entries) sets raised-by links. Since Phase 76 an entry is a URL string or `{ url, title }` (title 1–255 characters); the title is the entry's own, else a same-URL answer's title in the file, else none. Re-import comparison stays URL-based (a title-only change is not a change). Raised-by URLs share the answers' Safe Browsing check, and the preview counts raised-by changes. First real use December 19, 2026: the mechanistic interpretability run (3,014 questions, 2,099 answers, 2.5 MB file) imported cleanly into a local curated community.
- **Search opens questions where they sit (Phase 75a, December 19, 2026).** Choosing a search result opens the question at its placement (its real path, with its sub-questions) instead of as a decontextualized root. A question with several visible placements (open communities) expands in the dropdown into one row per placement (breadcrumb root first, middle shortened with "…", sub-question count); clicking a row opens it; at most 10 rows, then "and N more". A question with no visible placement opens as before. Search over the 3,014-question imported community answers in about 0.3 s.
- **Raised-by links (Phase 75b, December 19, 2026, curated communities only).** A question can record the papers that raised it. Cards and the question's own page show "Raised by" and the paper titles (the URL's host when there is no title); a title opens the paper's answer in this graph (`/link/:id`, the answer whose path shares the most with the question's, usually its sibling), or the paper itself in a new tab when it has no answer in the community. Each answer whose paper raised questions shows "Raised N open questions", a button that expands links to those questions at their placements. Imports set raised-by from `questions[].raised_by`; owners edit it in Edit mode with a **Raised by** button beside the Tags picker (remove, search the community's papers, or add a paper by link). Owner edits win on re-import. Not in open communities, graph view or search.
- **Copying a community (Phase 75c, December 19, 2026).** Any logged-in user can click **Copy** in a community's header (both modes) to make a new **curated** community they solely own. The overlay prefills "Copy of [name]" and the description, shows dry-run counts in plain sentences and what is not copied, and adds a line for open sources (links become answers). The copy carries visible questions and structure, answers or links (url, title, date, comment, "Published in"), and for curated sources tags and raised-by links. The copier becomes the poster of everything in the copy (so copyright notices, strikes and legal removals for copied content reach them); each copied answer's first poster is kept in `original_added_by` for credit (not displayed). It leaves out votes, feedback, other owners, import history, flags, graph tabs, link addenda, and anything hidden, soft-deleted or legal-held (with everything beneath). It is a one-time snapshot; the copy's page shows "Copied from [source] on [date]", linking to the source while it exists. Copying the 3,014-question imported community takes about 4 seconds.
- **Nest under sibling (open communities only since Phase 73).** Copy selected sibling questions' subtrees (with their links) under another sibling.
- **Auth.** ORCID-first registration plus email/password; Resend for transactional email.
- **Question Extraction Tool page (December 5, 2026).** A static page at `/question-extraction`, opened from a "Question Extraction Tool" header tab placed after "What is Orca?" (shown in outreach mode too). Four paragraphs describing the framework and a link to github.com/orca-concepts/question-extraction. No comments section. See "Closed Question Extraction Framework" below.
- **"Using Orca" illustrations (December 2026).** The "what is orca?" page's Using Orca section (`InfoPage.jsx`) opens, after its one-paragraph intro, with three titled sections, each a short paragraph and a looping GIF at 640 px: "How a graph grows" (`question-graph-growth.gif`), "How papers fill a goal" (`papers-filling-a-goal.gif`) and "AI restructuring from results (in development)" (`results-reshaping-the-graph.gif`), all in `frontend/public/images/using-orca/`. "Goal questions as categories" (its two paragraphs and the `goal-page.png` screenshot) follows them, before "Curated communities with researcher feedback". They are illustrations with invented soil-carbon questions, not screenshots. The source animation pages are claude.ai artifacts ("How a question graph grows"; "Question graph animations" for the two newer GIFs) and can be re-recorded if the wording changes.
- **Phase 76 (December 20, 2026).** (a) The tag filter rows in `TagFilterBar` are collapsed by default behind a "Filter by tag" button (with "(N active)"); the Sort row stays visible. (b) Curated cards (every depth) and graph view rows show "most recent paper YYYY-MM-DD" after the counts; the date is the newest `published_on` among the card's own answers and every visible descendant answer (the larger of the two; it used to be own-wins). The "Default" sort button is now labelled "Most recent paper"; open questions (no paper at or below) still sort first. (c) The search field says "Search..." whenever it cannot create (curated communities, guests) and "Add / Search..." otherwise. (d) Whole-word search: see the `/search` row under API Surface. (e) `questions[].raised_by` items in imports may be a URL string or `{ url, title }` (see Import).
- **Live mechanistic interpretability community (December 20, 2026).** The extractor's first run is imported on production as the curated community "Mechanistic Interpretability: Network Decomposition" (`https://orcaconcepts.org/c/mechanistic-interpretability-network-decomposition`), owned by Miles: 3,012 questions, 2,099 answers, one root (the review's), 560 papers. Owner edits made after import (they win on re-import and are listed as conflicts): the text-to-SQL question (c166) deleted as out of scope; the Lipschitz question (o219) moved under the deviation-bounds goal and reworded to stand alone; o261 reworded to stand alone. Tag cleanup done by hand in Orca (re-imports do not remove tags the file stops sending): Kind values "Goal" and "Open question from a paper" deleted; Central question not shown on cards. This is the community linked in author outreach.
- **Contributors (Phase 77, December 20, 2026, curated communities only).** A role between owner and reader. Owners add contributors by username in the **People** overlay (community root-page header; formerly Owners), which lists Owners and Contributors; a contributor can **Leave** there. Contributors add root questions, sub-questions and answers, which go live immediately, and edit, delete, tag and set raised-by only on their own items: own question = `edges.created_by`, own answer = `concept_links.added_by` (imported and copied items belong to the importing or copying owner). Rename needs every visible placement of the question to be theirs; delete needs every visible descendant edge and answer beneath to be theirs (403 `not_own` otherwise). Restructure, import, tag groups and values, owner and contributor management, feedback status and the Inbox stay owner-only (403 `curated_owner_only` / `owner_only`). A user who is both is treated as an owner; adding someone as owner removes their contributor row. Readers see "Added by <username>" on contributor-added questions and answers (not on owners'). Owners' Inbox has a **Contributions** view (contributor additions, newest first). Permission checks live in `utils/communityAccess.js` (`roleInCommunity`, `assertCuratedEditor`, `edgeOwnedBy`, `linkOwnedBy`, `conceptAllVisibleEdgesOwnedBy`); reads in `utils/contributorReads.js`. Tests: `backend/phase77-test.js` (46). Planned use: inviting the authors of papers in the live mechanistic interpretability community. The published Terms describe owners and readers only; whether contributors need a line is for counsel.
- **Guest deep links and question links (December 21, 2026).** `/concept/<id>?path=<root-to-parent ids>` now works for logged-out visitors: the guest branch of `handleOpenConceptTab` fetches `GET /api/concepts/:id/community` and sets `community_id` on the guest tab, so the existing adopt-community step runs (before, guests landed on the question with no community selected, and Root in the breadcrumb showed "No community selected"). `/link/:id` benefits the same way. On a question page the header Share copies the `/concept/<id>?path=` link; on a community root page it still copies `/c/:slug`. Bare `?c=&p=` URLs (the in-app tab URLs) are not share links and still open the root for a fresh visitor. Tests: `backend/guest-community-deeplink-test.js` (6) and the "Guest deep links adopt the community + question-page Share" section of ORCA_TESTS.md; the guest click-through was checked on production.
- **Author outreach (started December 21, 2026).** Emails to authors of papers in the live mechanistic interpretability community. Drafts: Google Doc "Author Outreach Emails" (one tab per author), in the same Drive folder as the template doc (macro-concept-notes, tab "Email Draft"). Each email: subject "Your <short paper name> Paper"; a screenshot of the parent goal page (breadcrumb path on top, then the row with the author's question card, outlined, among its siblings; the two halves joined with a labelled break because the card is usually far down the page), linked to the parent goal's `/concept` link; then each question the paper answers as a `/concept` link with its answer only (no goals, no raised questions); then the template's closing paragraphs and two images. Screenshots are uploaded through a Google Doc "Outreach screenshots" in the same folder (Docs can only insert images from a URL Google can reach). Tracker: tab "Mech interp paper authors" in the Claude workbook "Orca outreach contacts" (22 people; frontier-lab authors first; email sources and gaps noted per row). Pilot: Leo Gao (OpenAI), *Scaling and evaluating sparse autoencoders*.
- **Moderation and legal.** Community flagging (10 flags hides an edge), admin legal removal with `legal_hold`, DMCA strikes, and copyright infringement / counter-notice forms.

What is next: email the authors of the mechanistic interpretability papers (and/or Sharkey et al.), linking the live community, with the Model Decisions list; then the extractor's SPEC v0.11 results-as-prediction-error changes (see "Closed Question Extraction Framework"). Other candidates: Crossref auto-fill for DOIs and the header-crowding fix.

### Retired / dead code — do NOT surface as live or propose using
Backend code for some of these remains intact and must not be "fixed up" into use:
1. **Multi-attribute model** — `action`/`tool`/`value` rows remain seeded but are disabled at read time. Any mention of them is historical.
2. **AI seeding effort** — Chaos/Koios (Ouranos/Gaia/Krius). `chaos/` is tracked; `koios/` and `chaos (retired)/` are git-ignored local folders.
3. **Situations** (internally "combos"/"superconcepts") — UI removed in Phase 70. Tables, routes, `comboController`, `ComboListView`, `ComboTabContent` remain as dead code. `/situation/:id` redirects to `/`.
4. **Tunnels** (cross-graph tunnel links) — `TunnelView`, `tunnel_links`, `tunnel_votes`, `tunnel_link_addenda`, `/api/tunnels` are dead code.
5. **Mentions** ("Mentioned by" backreferences, Phase 65b) — **intentionally removed**. All code is gone and the `comment_mentions` table is dropped by `migrate.js`. In-comment linkification of in-orca URLs (`LinkifiedText`) still works; it is a separate feature.
6. **The Storm** essay page — **intentionally replaced** by the "thoroughly-conscious-ignorance" info page.
7. **Link inheritance / context-scoped link votes** — removed. There is one vote per user per link, everywhere.
9. **Flip View** — **intentionally retired November 8, 2026.** With every concept a question, searching and following "Also asked in" / "Other questions with this link" is the natural way to see a question in other contexts. `FlipView.jsx`, `ConceptLinksPanel.jsx`, the Flip button, `/votes/link/add|remove` (similarity votes) and `/votes/web-links/all/:conceptId` are gone. `similarity_votes` remains only because the user data export reads it; `GET /concepts/:id/parents` remains because DiffModal uses it. Stored `graph_tabs.view_mode` values `flip`/`links`/`fliplinks` are normalized to `children` by `migrate.js`, and any legacy value opens the children view.
10. **Precedent/subsequent (sequence) links** — **intentionally retired November 8, 2026** (built in 72c-2). Goal questions should be scoped narrowly enough that the date-ordered children show the progression at a glance; sibling links risked encouraging overly broad goals. `CardSequenceSection.jsx`, the `/concepts/sequence-links/*` routes, `precedents`/`subsequents` in concept responses, the sequence feedback kinds, and Phase 73's sequence-link cleanup are gone; `migrate.js` drops `question_sequence_links`. Do not reintroduce either feature without a design discussion.
8. **Legacy vote/tab endpoints** — `/tabs/*`, `/tree-order/*`, `/rankings/*`, `/tab-activity/*`, `/remove-from-tab`, `/drift/:parentEdgeId` are still mounted in `routes/votes.js` but belong to retired features (several return 410). `child_rankings` is a dormant table.

---

## Tech Stack

- **Backend:** Node.js v24 / Express / PostgreSQL 16+ with `pg_trgm`. Local database: `concept_hierarchy` (Windows service `postgresql-x64-18`).
- **Frontend:** React 18 / Vite / React Router v6 / Axios
- **Auth:** JWT + ORCID OAuth (required) + email/password (bcryptjs, zxcvbn). `users.orcid_id` is NOT NULL.
- **Transactional email:** Resend, from `noreply@orcaconcepts.org`.
- **Hosting:** Railway (backend + Postgres), Cloudflare (DNS + registrar).
- **Styling:** Inline styles only. CSS lists `EB Garamond, Georgia, serif`; Georgia is the intentionally rendered brand font — do not "fix" EB Garamond loading.
- **License / repo:** AGPL-3.0-only, github.com/orca-concepts/tempest (public). Local path `C:\Users\17wil\orca\orca-public`; the developer uses Windows Command Prompt.

---

## Security Posture

- **Production secrets** live only in Railway environment variables: `JWT_SECRET`, `DATABASE_URL`, `ORCID_CLIENT_ID`, `ORCID_CLIENT_SECRET`, `RESEND_API_KEY`, `GOOGLE_SAFE_BROWSING_API_KEY` (restricted to the Safe Browsing API in Google Cloud Console). Rotation procedures live in an off-repo runbook.
- **Local `backend/.env`** holds only dev-safe values. ORCID, Resend, and Safe Browsing keys are absent locally: ORCID linking uses `POST /api/auth/orcid/dev-connect` (404 in production), emails are silently skipped, and Safe Browsing fails open. **Never add a production key to local `.env`** — test external integrations against production.
- **Git ignore** is layered: root `.gitignore` and `backend/.gitignore` both exclude `.env`. Root `.gitignore` also excludes production database dumps (`orca-prod-backup.sql`, `*-backup.sql`), the retired `koios/` and `chaos (retired)/` folders, and one-off files. **The repo is public — production dumps contain user data and must never be committed.** Stage files by name rather than `git add -A`.
- **Account access:** the Gmail account owning Railway, Resend, ORCID, Cloudflare, and GitHub has 2FA.
- **R2 storage is retired** (key revoked, bucket deleted, no SDK or config in code).

---

## Operational Modes

### Outreach Mode (Phase 59a)
A Vite build-time flag, `VITE_OUTREACH_MODE` in `frontend/.env` (`"true"` to enable; default `false`, documented in `frontend/.env.example`). When ON, `AppShell.jsx` hides the Legal nav and login/signup section and replaces the sidebar and main content with `<OutreachLanding />`. The info pages (`/using-orca`, `/thoroughly-conscious-ignorance`), the Question Extraction Tool page (`/question-extraction`, its header tab included) and direct legal-page URLs stay reachable. Flipping it requires a redeploy (a new Railway build), not a restart.

**Phase 72 note:** journals will post community share links on their sites. Outreach mode must be OFF in production for those links to work.

---

## Static Assets & Social Sharing (Phase 63a)

- **Favicon:** `frontend/public/favicon.svg` — lowercase "o" in Georgia, black on `#FAF9F6`.
- **Fallback OG/Twitter tags** in `frontend/index.html` (`summary` card, favicon image).
- **Page-specific previews:** the `OG_OVERRIDES` map in `backend/src/server.js` has entries for `/`, `/using-orca`, and `/thoroughly-conscious-ignorance`, each with a 1200x630 PNG in `frontend/public/` and `summary_large_image`. The Express SPA-fallback handler injects the override tags (HTML-escaped) into the cached `index.html`; no User-Agent gating.
- **Gotcha:** `express.static(frontendDist, { index: false })` is required so `/` falls through to the SPA fallback and gets its override.
- **Adding a card:** add the PNG, add one `OG_OVERRIDES` entry, verify after deploy at `https://cardyb.bsky.app/v1/extract?url=...` (platforms cache aggressively; append a dummy query string to force a refetch).

---

## Database Schema

All tables are created and maintained idempotently in `backend/src/config/migrate.js`, which also drops tables from retired features. **Run `npm run migrate` (from `backend/`) before restarting the backend whenever tables or columns change.**

### Core
**users** — `id`, `username` (unique), `email`, `password_hash`, `token_issued_after`, `age_verified_at`, `orcid_id` (NOT NULL, partial unique index), `tos_accepted_at`, `tos_version_accepted`, `email_verified_at`, `email_verification_token` / `_expires_at`, `password_reset_token` / `_expires_at`, `created_at`. Tokens are single-use 64-char hex; consuming a token clears it.

**communities** (Phase 71) — `id`, `name`, `slug`, `description`, `mode` (Phase 72a: `'open'` default or `'curated'`, CHECK `communities_mode_check`; fixed after creation), `created_by` (FK users, SET NULL), `created_at`, and (Phase 75c) `copied_from_id` (FK communities, SET NULL), `copied_from_name` (VARCHAR 255, the source's name at copy time), `copied_at`. Case-insensitive unique indexes on `name` and `slug`.

**community_owners** (Phase 72a) — `community_id` (FK communities, CASCADE), `user_id` (FK users, CASCADE), `added_by` (FK users, SET NULL), `created_at`. PRIMARY KEY `(community_id, user_id)`; index on `user_id`. Creators are inserted at creation (and were backfilled). Ownership grants powers only in curated communities.

**community_contributors** (Phase 77) — `community_id` (FK communities, CASCADE), `user_id` (FK users, CASCADE), `added_by` (FK users, SET NULL), `created_at`. PRIMARY KEY `(community_id, user_id)`; index `idx_community_contributors_user`. Curated communities only (`contributors/add` returns 403 `curated_only` in open ones).

**concepts** — `id`, `name` (VARCHAR 255), `community_id` (FK communities, **NOT NULL**), `normalized_name` (GENERATED STORED: lowercase, trimmed, whitespace-collapsed, trailing `?`/`.`/`!` stripped — the bridge match key), `created_by` (FK users, SET NULL), `legal_hold`, `created_at`.
- `idx_concepts_community_name` — UNIQUE `(community_id, LOWER(name))`. A name is unique **within** a community; the same text in two communities is two rows.
- Bootstrap: if any concept has a NULL `community_id` (pre-71 data), migrate creates a "General" community and backfills. A fresh database gets no communities.

**attributes** — `id`, `name` (unique), `created_by`, `created_at`. Four rows seeded; only `question` enabled.

**edges** — `id`, `parent_id` (FK concepts, CASCADE), `child_id` (FK concepts, CASCADE), `graph_path` (int[], root-to-parent inclusive), `attribute_id` (NOT NULL), `created_by`, `is_hidden`, `legal_hold`, `created_at`. UNIQUE `(parent_id, child_id, graph_path, attribute_id)`. Root edges: `parent_id = NULL`, `graph_path = '{}'`. Edges inherit their community from their concepts (no `community_id` column on edges). Phase 72c-1 soft delete: `deleted_at`, `deleted_by` (FK users, SET NULL), `delete_batch_id` (UUID, one per delete action; partial index). A deleted edge also has `is_hidden = true`, so all ordinary visibility filters exclude it; moderation surfaces additionally exclude `deleted_at IS NOT NULL`.

### Votes
- **votes** — save votes on edges. UNIQUE `(user_id, edge_id)`.
- **similarity_votes** — retired Flip View link votes; kept only for the user data export. UNIQUE `(user_id, origin_edge_id, similar_edge_id)`.
- **replace_votes** — swap votes (sibling-only). UNIQUE `(user_id, edge_id, replacement_edge_id)`.
- **vote_set_changes** — append-only save/unsave event log.

### Links
- **concept_links** — `id`, `edge_id` (FK edges, CASCADE), `url`, `title`, `comment` (immutable after creation), `published_on` (DATE, Phase 72b; required for curated answers, optional elsewhere), `publisher` (VARCHAR 200, the "Published in" venue; required at the API for new curated answers alongside `published_on`, nullable in the database: older answers, open-community links and imported answers without a venue have none), `added_by` (FK users, SET NULL), `legal_hold`, `created_at`, `updated_at`. No uniqueness on `(edge_id, url)` — duplicate URLs with different comments are allowed. Hard-deletable by `added_by` when `legal_hold = false`; in curated communities any owner may delete any answer. In curated communities these rows are the "answers".
- **concept_links.original_added_by** (Phase 75c, FK users, SET NULL) — for an answer or link made by copying a community, the User who first posted it (a copy of a copy keeps the first poster). `added_by` on copied rows is the copier. Not shown in the interface or included in data exports.
- **concept_link_votes** — UNIQUE `(user_id, concept_link_id)`: one vote per user per link. (The `context_edge_id` column and its constraints were dropped in the link-inheritance removal.)
- **concept_link_addenda** — `id`, `concept_link_id` (CASCADE), `author_id` (SET NULL), `body`, `created_at`. Author must be the link's `added_by` (enforced in backend).

### Navigation
- **graph_tabs** — persistent in-app tabs (type, concept_id, path, view_mode, label, group_id). `view_mode` is always `children` now (Flip View retired). The API attaches `community_id` derived from the tab's concept (root tabs: null).
- **tab_groups** — flat named groups. **sidebar_items** — polymorphic ordering (`group` / `graph_tab` / `combo`).
- **child_rankings** — dormant.


**feedback_items** (Phase 72e-1) — `id`, `community_id` (FK, CASCADE), `edge_id` (the card; for future `new_child` items the parent edge, NULL = root list), `kind` (CHECK: `edit_question`, `edit_answer`, `new_child`, `general`; the sequence kinds were removed November 8, 2026 — the narrower CHECK applies to newly created databases), `target_link_id` (FK concept_links, SET NULL), `target_edge_id` (FK edges, SET NULL), `proposal` JSONB, `snapshot` JSONB NOT NULL (server-built at submit time), `comment`, `author_id` (SET NULL), `status` (CHECK `open`/`incorporated`/`declined`), `status_by`, `status_at`, `is_hidden`, `created_at`, `updated_at`. Indexes on `(community_id, status)` and `edge_id`. Archived state is computed (target edge `deleted_at` set), not stored.

**feedback_replies** (Phase 72e-1) — `id`, `feedback_id` (CASCADE), `author_id` (SET NULL), `is_owner_reply` (set server-side), `body`, `is_hidden`, `created_at`, `updated_at`.

**feedback_suggested_nodes** (Phase 72e-2) — `id`, `feedback_id` (CASCADE), `parent_node_id` (self FK, CASCADE; NULL = top of the suggested branch), `name`, `answer_url`, `answer_title`, `answer_published_on`, `answer_comment`, `position`. Belongs to a `new_child` item; at most 50 nodes per item.

**feedback_votes** (Phase 72e-1) — PRIMARY KEY `(feedback_id, user_id)`, `created_at`.

### Tags (Phase 74b, curated communities only)
- **tag_groups** — `id`, `community_id` (FK, CASCADE), `name` (VARCHAR 60), `applies_to` (CHECK `question`/`answer`/`both`), `multi`, `show_on_cards`, `position`, `created_by` (SET NULL), `created_at`. Unique `(community_id, LOWER(name))`. At most 20 per community (controller).
- **tag_values** — `id`, `group_id` (FK, CASCADE), `label` (VARCHAR 60), `position`, `created_at`. Unique `(group_id, LOWER(label))`. At most 30 per group.
- **edge_tags** — PK `(edge_id, value_id)`, both CASCADE; `added_by` (SET NULL), `created_at`; index on `value_id`. **link_tags** — the same for `link_id` (concept_links).

### Import (Phase 74c)
- **import_sources** — `id`, `community_id` (FK, CASCADE), `source_key` (VARCHAR 255), `created_by`, `created_at`. Unique `(community_id, source_key)`.
- **import_runs** — `id`, `source_id` (FK, CASCADE), `user_id` (SET NULL), `file_sha256`, `counts` (JSONB), `created_at`.
- **import_map** — PK `(source_id, kind, external_id)`; `kind` CHECK `question`/`answer`/`tag_group`/`tag_value`; `edge_id`, `link_id`, `tag_group_id`, `tag_value_id` (SET NULL); `imported_text`, `imported_parent`, `imported_hash` (answer url/title/date/comment; publisher excluded), `last_run_id`. Records what was last imported so Orca-side edits can be detected.

### Raised-by (Phase 75b, curated communities only)
- **edge_raised_by** — `id`, `edge_id` (FK edges, CASCADE), `url` (VARCHAR 2048, trimmed), `title` (VARCHAR 255, nullable), `added_by` (FK users, SET NULL), `created_at`. Unique `(edge_id, url)`; index `idx_edge_raised_by_url`. At most 20 per edge (controller). On the edge, like tags, so restructure moves keep it.
- **import_map.imported_raised_by** (JSONB, nullable) — the sorted URL list the last import set on a question; if Orca's current list differs, a re-import treats it as an owner edit (conflict, owner's list kept).

### Moderation
- **concept_flags** — edge flags; 10 flags from distinct users hides the edge. UNIQUE `(user_id, edge_id)`.
- **concept_flag_votes** — hide/show votes. **moderation_comments** — discussion on hidden edges.

### Page comments
**page_comments** (slug-scoped, one level of replies via `parent_comment_id`), **page_comment_votes**.

### Legal and audit
- **legal_removals** — admin removal log (target_type: concept, edge, web_link). `restored_at`, `restored_by` (FK users, SET NULL) added November 2026 for admin restores; the older `restored_reason` column is unused. **dmca_strikes** — per-user strikes.
- **copyright_infringement_notices**, **copyright_counter_notices** — submissions from the public notice forms.
- **link_removal_log** — sparse audit of user link deletions (URL sha256 only, no plaintext).
- **safe_browsing_rejections** — sparse audit of URLs rejected by Safe Browsing (URL sha256, threat types, `source` = `add`/`preview`).

### Infrastructure
**rate_limit_counters** (Postgres-backed rate limit store), **data_export_requests** (2 exports per 12 months).

### Dead-code tables (still created; do not build on)
`combos`, `combo_edges`, `combo_subscriptions`, `combo_votes` (situations); `tunnel_links`, `tunnel_votes`, `tunnel_link_addenda` (tunnels).

---

## API Surface

All routes are mounted in `backend/src/server.js`. "Guest" = `optionalAuth`; "Yes" = `authenticateToken`.

### Authentication (`/api/auth`)
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/login` | No | Password login (username or email). Rejects rows with NULL `orcid_id`. |
| POST | `/orcid/begin-registration` | No | Registration step 1: exchange ORCID code, return iD + emails. 409 if the iD already has an account. |
| POST | `/register-with-orcid` | No | Registration step 2: create account. ORCID-verified email → verified + welcome email; otherwise a verification email. |
| GET | `/verify-email` | No | Consumes the verification token, then redirects to `/email-verification?status=...`. |
| POST | `/forgot-password` | No | Always 200 (timing-safe), 5/hour/IP, 1-hour token. |
| POST | `/reset-password` | No | Sets new password, advances `token_issued_after` (logs out all sessions). |
| GET | `/me` | Yes | Current user. |
| POST | `/logout-everywhere` | Yes | Advances `token_issued_after`. |
| POST | `/delete-account` | Yes | Requires zero owned combos (legacy pre-check) and not being the sole owner of any curated community (Phase 72a). |
| GET | `/orcid/authorize-url` | Guest | ORCID OAuth URL (`state` = register / link). |
| POST | `/orcid/callback` | Yes | Link ORCID to an existing account. |
| POST | `/orcid/dev-connect` | Yes | Dev-only ORCID linking; 404 in production. |

### Concepts (`/api/concepts`)
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/root?communityId=&sort=` | Guest | Root questions of a community (400 without `communityId`). Includes per-card link count and (Phase 74a) `descendantLinkCount`, also on `/:id` children and `/graph` nodes. Curated (72b): each row adds `answers[]` and `sortDate`, rows use the curated recency order, and `sort` is ignored. |
| GET | `/attributes` | Guest | Enabled attributes (returns only `question`). |
| GET | `/search?q=&communityId=` | Guest | Whole-word search scoped to a community (Phase 76; 400 without `communityId`): the query is split into words (at least 2 characters, at most 8), a question matches when every word appears anywhere in its name (escaped `ILIKE`), ranked full-query prefix first, then by `word_similarity`; typo-tolerant matches (`word_similarity` > 0.4) fill up to 20 results. About 0.3 s on the 3,012-question community. Excludes concepts with no visible edge (so deleted and fully hidden questions drop out). Each result carries `placements` (Phase 75a: up to 10 `{ edgeId, graphPath, ancestorNames, childCount }`, visible edges with nothing hidden, soft-deleted or legal-held above them; one recursive CTE plus one name query) and `placementCount`. |
| GET | `/names/batch` | Guest | Batch name resolution. |
| GET | `/graph?communityId=&rootConceptId=` | Guest | Phase 72d graph view data. `communityId` required (400); optional `rootConceptId` limits to one root's graph (404 if not a root of that community). Returns `{ mode, truncated, nodes: [{ edgeId, parentEdgeId, conceptId, name, graphPath, childCount, linkCount, saveCount (open), sortDate + answers[] (curated) }] }`. Excludes deleted/hidden edges and legal-held links. Fixed query count (about four) regardless of size; capped at 2000 edges, shallow-first, `truncated: true` when hit. Registered before `/:id`. |
| GET | `/:id/community` | Guest | December 21, 2026. `{ communityId }` for a concept (null if none), the same value logged-in tab creation reads; 404 for a missing id. Used by guest deep links. Registered before `/:id`. |
| GET | `/:id?path=` | Guest | Question with children. Returns per-child link counts, `nestedLocations` (cross-sibling descendant flag), `altParentCount`, `currentEdgeId`, and (Phase 72a) `communityId`, `communityMode`, `isCommunityOwner`. Curated (72b): each child adds `answers[]` (`id, edgeId, url, title, comment, publishedOn, createdAt, addedBy`; legal-held excluded; newest `published_on` first) and `sortDate`, in the curated recency order. Phase 73: returns `currentEdgeDeleted` (the page's own edge is soft-deleted). Phase 72f: open rows (here and in `/root`) add `topLink` (`{ id, url, title, comment, voteCount, userVoted, addedBy, addedByUsername, authorOrcidId, createdAt }` or null; most votes, ties newest; one `DISTINCT ON` query per page via `loadTopLinkByEdge`, no N+1); curated responses add `currentAnswers` (the current edge's own answers, same shape as `answers[]`) for the own-page section. |
| GET | `/:id/parents` | Guest | Parent contexts (excludes root edges); used by DiffModal. |
| GET | `/:id/votesets` | Guest | Vote-set analysis. |
| GET | `/:id/subtree?path=` | Guest | Path-scoped descendant tree (500-edge cap, depth 50); used by CopyLinkPicker. |
| GET | `/:id/bridges` | Guest | Same-`normalized_name` questions in other communities, each with a legacy `viewMode` field the frontend now ignores; a bridge opens the target in the normal view. |
| POST | `/batch-children-for-diff` | Guest | DiffModal data. |
| POST | `/root` | Yes | Create a root question. Body `{ name, attributeId, communityId }`. Rate-limited. |
| POST | `/child` | Yes | Create a child question; community derived from `graphPath[0]`. Rate-limited. |
| POST | `/:id/rename` | Yes | Phase 72c-1. Body `{ name }`. Curated only (403 `curated_only`), owners only (403 `curated_owner_only`). Renames the concept row, so the text changes everywhere it is placed in the community. 409 `name_taken` (with the clashing id) on a case-insensitive clash; 403 on legal-held concepts. |
| POST | `/edges/:edgeId/delete` | Yes | Phase 72c-1 soft delete. Curated owners only. Marks the edge and its path-scoped descendant edges deleted (one transaction, one `delete_batch_id`, `is_hidden = true`). 409 `legal_hold` if any affected edge or link is held. Returns `deletedCount`. Re-creating the same concept under the same parent and path (via `/root` or `/child`) restores that one edge. |
| POST | `/group-under-new-parent` | Yes | Phase 73. Body `{ selectedEdgeIds, name, dryRun? }`. Curated owners only (`curated_only`, `curated_owner_only`). Selected edges must be visible siblings (same `parent_id` + `graph_path`; root level: same community) — 400 `not_siblings`, 409 `edge_deleted`. Name: `empty_name`, `name_too_long`; an existing same-name concept in the community is reused; if it is already a visible sibling here → 409 `sibling_exists` with its `edgeId` (a soft-deleted one is restored as the new parent). 409 `cycle`, `conflict` (with `names`), `legal_hold`; 400 `too_large` (1000 edges). Returns `{ newEdgeId, newConceptId, movedCount, descendantCount }`. |
| POST | `/move-into-sibling` | Yes | Phase 73. Body `{ selectedEdgeIds, targetEdgeId, dryRun? }`. Same gating and checks; target must be a visible sibling not in the selection (400 `target_selected` / `not_siblings`). Returns `{ targetEdgeId, movedCount, descendantCount }`. |
| POST | `/edges/:edgeId/ungroup` | Yes | Phase 73. Body `{ dryRun? }`. Curated owners only. Moves the question's subtree up one level (root level: children become roots), soft-deletes its edge (new `delete_batch_id`; its answers hide with it, its feedback becomes archived). 400 `no_children`, 409 `conflict` (a child's name already at the upper level), `legal_hold`, `edge_deleted`. Dry run returns `{ movedCount, descendantCount, answersRemoved, feedbackArchived }`. |
| POST | `/nest-under-sibling` | Yes | **Open communities only** (403 `open_only` in curated, owners included; Phase 73). Copy selected sibling questions' full subtrees (edges + links, original authors preserved) under another sibling. Additive; originals untouched. Body `{ parentConceptId, path, selectedEdgeIds, targetEdgeId }`. Works on the root list (empty `path`). All selected and target questions must be in the same community (400 otherwise — matters on the root list). 1000-edge cap. |

### Communities (`/api/communities`, Phase 71)
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | Guest | All communities with `mode`, `is_owner` (when logged in), `concept_count`, `root_count`, ordered by name. No usernames (creator name removed November 2026). |
| GET | `/:slug` | Guest | One community by slug (case-insensitive) with `mode`, `is_owner` and `is_contributor` (Phase 77; owners also get `contributors`, never readers or guests); `owners: [{ userId, username, orcidId }]` is included **only when the requester is an owner** (November 2026; readers and guests get no roster). No creator username is returned anywhere. 404 if missing. Used by the `/c/:slug` share link. |
| POST | `/` | Yes | Create. Body `{ name, description, mode }` (`mode` defaults to `open`; 400 if not `open`/`curated`). ≤255 chars; 409 on case-insensitive name clash; slug auto-generated with `-2`, `-3` on collision. Creator inserted into `community_owners` in the same transaction. |
| POST | `/:id/owners/add` | Yes | Owner only (403 `owner_only`). Body `{ username }`; 404 if no such user; idempotent. |
| POST | `/:id/import` | Yes | Phase 74c. Curated owners only (`curated_only`, `curated_owner_only`); `importLimiter`; 15 MB JSON body limit on this route only (registered before the default parser in `server.js`). Body `{ file, dryRun, removeIds? }`. Whole-file validation first (400 `invalid_import` with a list; no changes). Returns `{ counts, lists, lastImport }`; a real run writes `import_runs`. Safe Browsing checks new and changed URLs in one batch (`safeBrowsing.checkUrls`; fails open without a key, as elsewhere). Logic in `importController.js`; tests in `backend/phase74c-test.js`. |
| POST | `/:id/copy` | Yes | Phase 75c. Any logged-in user; source must be visible to them. Body `{ name, description?, dryRun }`. Dry run returns `{ questions, answers, tagGroups, raisedBy, skippedHidden, skippedLegalHold, sourceMode }`; a real copy returns the new community. 404 unknown source, 409 `name_taken`, 413 `too_large` (over 20,000 visible edges), 429 after 10 real copies per user per 24 hours (dry runs not counted). Logic in `utils/communityCopy.js` (one recursive CTE for visible edges, temp mapping tables for concepts, edges, links (new ids pre-assigned with `nextval`, so identical answers on one edge map one-to-one), tag groups and values, insert-selects, one transaction). Every copied row's creator (`created_by` / `added_by`) is the copier. `GET /` and `GET /:slug` also return `copied_from_name`, `copied_at` and the source's current `copied_from_slug`. |
| POST | `/:id/owners/remove` | Yes | Owner only. Body `{ userId }`. Locks owner rows (`FOR UPDATE`) then refuses to leave zero owners (400 `last_owner`). An owner may remove themselves if another remains. |
| POST | `/:id/contributors/add` | Yes | Phase 77. Owners only (403 `owner_only`), curated only (403 `curated_only`). Body `{ username }`; 404 unknown user; idempotent; 409 `already_owner`. |
| POST | `/:id/contributors/remove` | Yes | Phase 77. Owners only, or a contributor removing themselves (leave). Body `{ userId }`. Their content stays. |

**Curated gating (Phase 72a; Phase 77 lets contributors through on add routes and on their own items).** In curated communities these return 403 `{ code: 'curated_owner_only' }` for readers (owners and contributors may add; contributors get 403 `not_own` on others' items for rename, delete, answer edit, tags and raised-by): `POST /concepts/root`, `/concepts/child`, `/votes/web-links/add`, `/votes/web-links/copy`, `/votes/web-links/:linkId/addenda`. These return 403 `{ code: 'curated_no_votes' }` for everyone, owners included: `POST /votes/add`, `/votes/remove`, `/votes/swap/add`, `/votes/swap/remove`, `/votes/link/add`, `/votes/link/remove`, `/votes/web-links/upvote`, `/votes/web-links/unvote`, `/moderation/flag`, `/moderation/vote`. `POST /auth/delete-account` returns 400 with `curatedCommunities` when the user is the sole owner of any curated community. `POST /concepts/nest-under-sibling` returns 403 `open_only` in curated communities (Phase 73).

**Dry runs (Phase 73).** The three restructure endpoints accept `dryRun: true`: every check runs inside the transaction and it is rolled back, returning `{ movedCount, descendantCount, answersRemoved }` (ungroup adds `feedbackArchived`). The UI always previews with a dry run before Confirm.

### Votes and Links (`/api/votes`)
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/web-links/by-url?url=` | Guest | Every instance of a URL across questions ("Other instances"). |
| GET | `/web-links/preview-title?url=` | Yes | Safe Browsing check, then OG title fetch for the add-link form. 403 `{ code: 'unsafe_url' }` on unsafe URLs. |
| GET | `/web-links/votes/me` | Yes | Legacy (retained for rollback). |
| GET | `/web-links/:linkId/location` | Guest | Resolves a link to `{ linkId, edgeId, conceptId, parentPath }` for `/link/:id` share URLs; opaque 404 if hidden/held/deleted. Since 72f the AppShell opens the link's **own** question page (`conceptId` + `parentPath`) in both modes; the 72b `cardConceptId` / `cardPath` fields are still returned but no longer used for navigation. |
| GET | `/web-links/:edgeId?sort=top\|new` | Guest | Links on one edge, with `addenda[]`, `authorOrcidId`, vote count, `voterUserIds`, `publishedOn`. |
| POST | `/web-links/add` | Yes | Add a link. Safe Browsing check, then OG title fallback. Accepts `publishedOn` (YYYY-MM-DD, ≤1 year ahead; 400 `invalid_published_on`); required in curated (400 `published_on_required`). Open: the author's upvote is added automatically; curated: no vote row is written. |
| POST | `/web-links/copy` | Yes | Copy own link to a descendant edge in the same root graph. |
| POST | `/web-links/remove` | Yes | Hard-delete a link (single atomic DELETE with `legal_hold = false`; generic 403). Open: author only. Curated: any owner of the community. Writes `link_removal_log`. |
| POST | `/web-links/upvote`, `/web-links/unvote` | Yes | Body `{ linkId }`. One vote per user per link. |
| POST | `/web-links/:linkId/edit` | Yes | Phase 72c-1. Body any of `{ title, comment, url, publishedOn }`. Curated owners only (403 `curated_only` in open communities, whose comments stay immutable). Safe Browsing on URL change; `publishedOn` cannot be cleared; blank title falls back to OG fetch; updates `updated_at`; legal-held links refused. |
| POST | `/web-links/:linkId/addenda` | Yes | Author-only addendum, 2000 chars. |
| GET | `/me/all?communityId=` | Yes | Votes overlay payload `{ savedEdges, linkVotes, contextEdges, ancestorEdges }`, optionally scoped to a community. |
| GET | `/saved` | Yes | Legacy (retained for rollback). |
| POST | `/add`, `/remove` | Yes | Save / unsave an edge (unsave cascades to descendants). |
| GET/POST | `/swap/:edgeId`, `/swap/add`, `/swap/remove` | Yes | Swap votes. |
| GET/POST | `/graph-tabs`, `/graph-tabs/create\|update\|close` | Yes | Graph tabs (responses carry `community_id`). |
| GET/POST | `/tab-groups`, `/tab-groups/create\|rename\|delete\|toggle\|add-tab\|remove-tab` | Yes | Tab groups. |
| GET/POST | `/sidebar-items`, `/sidebar-items/reorder` | Yes | Sidebar ordering. |
| — | `/tabs/*`, `/tree-order/*`, `/rankings/*`, `/tab-activity/*`, `/remove-from-tab`, `/drift/:parentEdgeId` | — | Retired features, still mounted. Do not use. |

**Route-ordering gotcha:** literal `/web-links/*` routes must be registered before the `/web-links/:edgeId` catch-all in `routes/votes.js`.

### Feedback (`/api/feedback`, Phase 72e-1 — curated communities only)
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/page?communityId=&parentEdgeId=` | Guest | Phase 72e-2. A page's `new_child` suggestions with nested `nodes` (omit `parentEdgeId` for the community root list); same shape and sort as the card read. |
| GET | `/inbox?communityId=&status=` | Yes | Phase 72e-2, owners only (403 otherwise). Every item in the community (all kinds), newest first, with per-status counts, computed `archived`, and a navigation target (card or page). |
| GET | `/edge/:edgeId` | Guest | Live feedback for one card with snapshot, proposal, comment, author + ORCID, status, vote count, `userVoted`, `locked`, `canEdit`, replies. Sorted open first, then votes, then newest. Owners also get hidden items/replies flagged `isHidden`. |
| POST | `/` | Yes | Create. Body `{ edgeId, kind, targetLinkId?, targetEdgeId?, proposal?, comment? }`. Kind-specific validation (sibling rules from 72c-2, Safe Browsing for URLs); `new_child` (72e-2): `edgeId` is the parent card's edge or omitted with `communityId` for the root list; body carries nested `nodes: [{ name, answer?, children }]` (1–50 nodes, names ≤255, answer URLs Safe Browsing-checked, valid dates), inserted in one transaction; editing while unlocked replaces the node tree. Root-list suggestions are never archived. `new_child` items are excluded from the per-card read and card counts. Rate-limited (`feedbackCreateLimiter`). |
| POST | `/:id/edit`, `/:id/delete` | Yes | Author only, while unlocked (409 `locked`). Delete is hard. |
| POST | `/:id/replies` | Yes | Any logged-in user; rate-limited. |
| POST | `/replies/:replyId/edit`, `/replies/:replyId/delete` | Yes | Reply author only, while unlocked. |
| POST | `/:id/vote` | Yes | Toggle; returns `{ voted, voteCount }`. |
| POST | `/:id/status` | Yes | Owners. Body `{ status, reply? }`; the optional reply is posted as an owner reply in the same transaction. |
| POST | `/:id/hide`, `/replies/:replyId/hide` | Yes | Owners or the site admin (`ADMIN_USER_ID`). Body `{ hidden }`. |

Every write returns 409 `archived` when the target question is deleted, and 403 `curated_only` outside curated communities. **Locked** = an owner has replied or the status is not `open` (replies: an owner replied after them or the status changed). `GET /concepts/:id` and `/root` return `openFeedbackCount` per curated row.

### Tags (`/api/tags`, Phase 74b — curated communities only)
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/community/:communityId` | Guest | Groups with values and per-value usage counts; empty outside curated communities. |
| POST | `/groups` | Yes | Owners. Body `{ communityId, name, appliesTo, multi, showOnCards, values }`. 400 `tag_limit`, 409 `name_taken`. |
| POST | `/groups/:id/edit` | Yes | Owners. Group fields and `addValues` / `renameValues` / `reorderValues`. Turning off `multi` or narrowing `appliesTo` returns 409 `would_conflict` with counts unless `confirm: true` (keeps the lowest-position value). |
| POST | `/groups/:id/delete`, `/values/:id/delete` | Yes | Owners. Body `{ dryRun }`; returns `{ questionsAffected, answersAffected }`. |
| POST | `/edges/:edgeId/set`, `/links/:linkId/set` | Yes | Owners. Body `{ groupId, valueIds }` replaces that group's tags. 400 `not_applicable`, `single_value`, `wrong_community`; 409 `edge_deleted`. |

Writes are gated by `communityAccess.assertCuratedOwner` (403 `curated_only`, `curated_owner_only`) and rate-limited (`tagWriteLimiter`). Read paths carry `tagValueIds` (curated only) on `GET /concepts/root` rows, `GET /concepts/:id` children, answers and `currentTagValueIds`, and `GET /votes/web-links/:edgeId`, built by `utils/tagReads.js`.

### Raised-by (`/api/raised-by`, Phase 75b — curated communities only)
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/edges/:edgeId/set` | Yes | Owners only. Body `{ items: [{ url, title? }] }` replaces the question's list. 400 `invalid_url`, `raised_by_limit` (over 20), `unsafe_url` (Safe Browsing). `tagWriteLimiter`. |
| GET | `/papers?communityId=&q=` | Guest | Distinct trimmed answer URLs in the community with their most recent title, filtered by `q`, at most 20, for the owner picker. Empty list outside curated communities. |

Read paths (curated only, via `utils/raisedByReads.js`, fixed query count): `raisedBy: [{ url, title, linkId }]` on question rows of `GET /concepts/root` and children of `GET /concepts/:id` (`currentRaisedBy` for the page's own question); `raisedQuestions` (at most 20 visible questions) and `raisedCount` on curated answers (`answers[]`, `GET /votes/web-links/:edgeId`).

### Other namespaces
- **Moderation (`/api/moderation`):** POST `/flag`, `/unflag`, `/vote`, `/vote/remove`, `/comment`, `/unhide` (admin); GET `/hidden/:parentId`, `/comments/:edgeId`.
- **Pages (`/api/pages`):** GET/POST `/:slug/comments`, POST `/comments/:commentId/vote`.
- **Users (`/api/users`):** GET `/search`, `/:id/profile`, `/me/export`, `/me/export-status`; PATCH `/me`. **Export contents (November 2026):** `contributions` (web links, page comments, moderation comments, situations owned, feedback items incl. the user's own hidden ones, feedback replies, link addenda, concepts created, edges created incl. soft-deleted with `deleted_at`), `votes_and_subscriptions` (existing members + feedback votes), and `communities` (created → role `creator`, owned → role `owner`). Any new user-authored table must be added to the export.
- **Legal (`/api/legal`):** POST `/infringement`, `/counter-notice` (public notice forms).
- **Admin (`/api/admin`):** POST `/legal-removal`; GET `/legal/notices`, `/legal/counter-notices`, `/legal/removals`, `/legal/repeat-infringers`; POST `/legal/removals/:id/mark-notified`, `/legal/strikes/:id/clear`, `/legal/removals/:id/restore` (November 2026: admin only; one transaction; 409 `already_restored`; clears `legal_hold` on the concept/edge/link, and for an edge also unhides it unless it is soft-deleted or has ≥10 flags, saying so in the response's `effect`; sets `restored_at`/`restored_by`; never touches `dmca_strikes`). Every legal removal is reversible: `legalRemove` only sets flags, never hard-deletes. AdminLegalRemovalsPanel has a Restore button with inline confirm.
- **Dead code:** `/api/combos/*`, `/api/tunnels/*`.

---

## Backend Utilities

- **`utils/communityAccess.js`** (Phase 72a) — the curated permission boundary. `getCommunityForConcept` / `getCommunityForEdge` / `getCommunityForLink` → `{ id, mode }` (an edge's community is its child concept's); `isOwner(communityId, userId)`; `assertCanWriteStructure(community, userId)` and `assertVotingAllowed(community)` return `{ ok }` or `{ ok: false, status, code, error }` for the controller to send. New write or vote endpoints must use these helpers rather than inline permission SQL.

All external-service utilities share one contract: **never throw**; return a result object and log a warning on failure.
- **`utils/email.js`** — Resend wrapper (`sendVerificationEmail`, `sendWelcomeEmail`, `sendPasswordResetEmail`). Templates in `src/email-templates/`. No key → sends are skipped.
- **`utils/orcid.js`** — `exchangeOrcidCode`, `fetchOrcidEmails`, `verifyOrcidExists` (5s timeouts).
- **`utils/orcidValidator.js`** — `ORCID_DISPLAY_REGEX`, `isValidOrcid`, `orcidForDisplay`. Mirrored in `frontend/src/utils/orcidValidator.js`; keep the two regexes in sync manually.
- **`utils/safeBrowsing.js`** — `checkUrl(url) → { safe, threats }`. Fails open. Called from `votesController.addWebLink` and `previewTitle`.
- **`utils/ogTitleFetcher.js`** — `fetchOgTitle` with SSRF protection (DNS resolve + private-IP block), 5s timeout, returns null on any failure.
- **`utils/inOrcaLinks.js`** — in-orca URL grammar. The same regex is inlined in `frontend/src/components/LinkifiedText.jsx`; keep them identical.
- **`utils/userRateLimiter.js`**, **`utils/pgRateLimitStore.js`** — per-user and global rate limiting.
- **Scripts:** `backend/scripts/test-email.js <address>`, `backend/scripts/manual-verify-email.js <user-id>`.
- **`backend/scripts/import-qx.js`** (December 16, 2026) — local preview import of a question-extraction `graph.json` as a curated community: `node scripts/import-qx.js <graph.json> --community "<name>" --owner <username> [--dry-run] [--replace]`, run from `backend/`. Refuses to run unless the database host is localhost/127.0.0.1 and `NODE_ENV` is not production. One transaction: community (mode `curated`, owner row, app slug rules), one concept per distinct question (case-insensitive reuse), one edge per placement (`graph_path` root-to-parent inclusive), each closed question's answers as `concept_links` (url = paper link, title, `published_on`, comment = answer text, `added_by` = owner). Questions over 255 characters and over-long titles are shortened at a word boundary with "…" and listed. `--dry-run` rolls back; `--replace` hard-deletes an existing community of that name first (local only). Imports every active node, gaps included, with no tags. Superseded for real use by the Import overlay (Phase 74c) with the extractor's `qx export orca`; kept for quick local checks of a run in progress.

---

## Frontend Component Map

### Routing
`App.jsx` routes `/profile/:userId`, `/orcid/callback`, `/reset-password`, `/email-verification`; `/login` and `/register` redirect to `/`; everything else goes to `AppShell`. AppShell handles info slugs (`thoroughly-conscious-ignorance`, `using-orca`), legal slugs, the static `/contact` and `/question-extraction` pages (flags `isContactPage`, `isQuestionExtractionPage`; the "Use Orca" tab is active only when none of these apply), and deep links `/c/:slug` (Phase 72a), `/concept/:id?path=`, `/link/:id`, `/tunnel/:id` (dead), `/situation/:id` (redirects to `/`). The active community is held in AppShell state and remembered in `localStorage` (`orca_active_community`, a slug). `/c/:slug` resolves the slug, selects the community through the same path as choosing it in Communities, opens its root page, and replaces the URL with `/`; an unknown slug shows the unavailable-link toast. Works for guests. `/concept/:id?path=` and `/link/:id` also select the question's community for guests (December 21, 2026, via `GET /concepts/:id/community`).

### Pages (`frontend/src/pages/`)
- **Root.jsx** — root questions of the active community; shows a "No community selected" nudge and hides search/create when none is active.
- **Concept.jsx** — question page: children grid, bridge badge ("also asked in"), nest-under-sibling mode, share button (always emits `?path=`, empty for roots), `#link-:id` scroll-and-highlight. Derives `votingAllowed` (not curated) and `canCreate` (curated: owner; open: logged in) from the concept response and threads them to ConceptGrid, VoteSetBar, LinkCard, and SearchField. Root.jsx does the same for the root grid. In curated communities both pages hide the sort toggle, the "N votes" count, and the "N users" count. **Phase 72f:** Concept shows the question's own links/answers under its title (open: `CardLinksSection`; curated: `CardAnswerSection` fed by `currentAnswers`, editable by owners in edit mode) and no longer renders a side links panel. `/link/:id` expands the own-page section and highlights the link. Both pages pad the bottom of the content so the fixed Add / Search bar never covers it (and add 260px more while the Phase 73 restructure bar is open). **Phase 73:** curated owners in Edit mode get card selection and `RestructureBar`; the right-click nest-under-sibling entry is hidden in curated communities. When `currentEdgeDeleted` is true (e.g. an old sidebar tab), Concept shows "This question has been removed." in place of answers, children and add controls, keeping the path header.
- **ResetPasswordPage.jsx**, **VerifyEmailPage.jsx** — standalone auth pages.
- **Saved.jsx**, **SavedTabContent.jsx**, **Login.jsx**, **Register.jsx** — legacy files, not routed.

### Components (`frontend/src/components/`)
- **AppShell.jsx** — header (shows "Community: <name>"), sidebar, tabs, overlays, deep links, outreach mode. Holds the active community; graph tabs are filtered to it (root tabs always shown; groups with no in-community tabs hidden). `hasDeepLinkInUrl` suppresses default-tab activation during async deep-link resolution. Tab-state rules (October 2026 fixes): the mount effect waits for `authLoading` to settle and a `tabsLoaded` flag gates the deep-link effect, so deep links and `/c/:slug` resolve against the user's real tabs (no duplicates, no blank page); `?gtab=` is read on load and activates that tab and its community; a one-shot reconcile switches to a tab in the active community if the restored tab belongs elsewhere and corrects the URL with `replaceState`; `handleConceptRenamed` updates other tabs' labels and broadcasts `renamedConcept` so mounted Concept/Root tabs showing that question reload. **A deep link decides the community:** on a deep-link load (`/concept`, `/link`, `/c/:slug`) the stored community is not restored, the deep-link branch adopts the target tab's `community_id`, and the reconcile effect is skipped (`handleOpenConceptTab` returns the resolved tab). Holds the per-community `editMode` (default View, not persisted, reset on community switch). **Root-tab reload fix (November 2026):** root tabs carry no community, so a reload on `?gtab=<root tab>` falls back to the stored community (`applyStoredCommunity`); an order-independent effect applies it once communities and tabs have loaded if none is active. Non-root `?gtab` tabs and deep links still decide the community themselves. **Sidebar** (October 23, 2026): the top holds only the Communities button; the Votes overlay opens from a **Votes** button beside Graph on Root and Concept pages (`onOpenVotes` prop), shown only in open communities to logged-in users.
- **CommunitiesBrowse.jsx** — community list (plain "Curated" label on curated ones) and inline create form with an Open / Curated choice; selecting one sets the active community and opens a root tab.
- **CommunityHeaderControls.jsx** (Phase 72a) — in the community header: Share (copies the `/c/:slug` URL) for everyone, and an owners panel (list, add by username, remove; remove disabled for the last owner) for owners.
- **ConceptGrid.jsx** — Phase 73: in curated Edit mode a top-left selection checkbox per card and an **Ungroup** button on cards with children. Child/root cards (Phase 74a): `N sub-questions · N papers` (curated) or `· N links` (open), from `descendantLinkCount` (curated also shows the in-card answer section; open, 72f: `CardLinksSection` with the top link), `↘` cross-sibling-descendant flag, vote-set dots.
- **CardLinksSection.jsx** (Phase 72f) — open-community links in a card or on the own page: the top link (title in a new tab, one-line clamped comment, vote button with count) and "Show N more links", which loads `GET /votes/web-links/:edgeId?sort=` on demand and renders full `LinkCard`s with a Top / New toggle, the add-link form (affirmation, title preview) for logged-in users, and "Show fewer". On cards the expander is hidden when the question has 0–1 links, so first links are added on the question's own page (own page always offers "Add a link"). Highlight color `#fffbcc`.
- **PageFeedbackLauncher.jsx** / **PageFeedbackPanel.jsx** (Phase 72e-2) — fixed page-level icon (bottom: 150px, right: 28px, clear of the edit-mode "+" and Add / Search bar) with the page's open count, opening a portal panel that lists branch suggestions as nested trees (with suggested answers, replies, votes, owner status and hide) and a branch builder (add question, add child, add answer, remove, comment).
- **FeedbackInboxOverlay.jsx** (Phase 72e-2) — owners' inbox opened from **Inbox (N)** in `CommunityHeaderControls`; filter tabs with counts; "Open" navigates and auto-opens the card or page panel via AppShell's `pendingFeedback` signal; archived items read-only with their snapshot. `inboxRefreshKey` refreshes the header count.
- **FeedbackPanel.jsx** (Phase 72e-1) — per-card feedback overlay rendered through a portal to `document.body` (above the fixed Add / Search bar). Header with the question; "Suggest a change" form offering only the kinds that make sense for that card (prefilled fields, sibling picker, comment); the list with From → To proposals, comments and replies via `LinkifiedText`, votes, Reply, Edit/Delete for unlocked authors, and owner status controls and Hide/Unhide. Stays open across actions (pages refresh counts silently via `loadConcept({ silent: true })` / `loadRootConcepts({ silent: true })`). Guests: Reply, vote and "Log in to suggest a change" close the panel and open the login prompt.
- **GraphViewOverlay.jsx** (Phase 72d) — full-pane graph view (← Back, Collapse all / Expand all, Escape closes). Per-row ▸/▾ toggle buttons are separate from the question text (toggle expands/collapses; text navigates the current tab and closes). Siblings follow the grid order (curated recency; open save count then newest). Curated answers nested (↗ title link, date, 2-line comment). Current question highlighted and scrolled into view; graphs of 150 questions or fewer start fully expanded, larger ones collapsed below the current path. Opened from AppShell like the Votes overlay.
- **RestructureBar.jsx** (Phase 73) — curated Edit-mode action bar (fixed, `bottom: 90px`): "N selected · Group under a new question · Move into… · Clear", the inline group form, the Move into… sibling picker, and the Ungroup confirm. Each action calls its endpoint with `dryRun: true` and shows the preview line (moves, descendants, answers removed, feedback archived) before Confirm. After success the page refreshes silently, highlights the new or target card (`qcard-<edgeId>`), clears the selection, and calls AppShell's `onStructureChanged` (reloads graph tabs).
- **ImportOverlay.jsx** (Phase 74c) — owners' import flow from **Import** in `CommunityHeaderControls`: file picker, automatic dry run, counts and collapsible lists, removal checkboxes, Confirm, last import summary; refreshes the root list via `Root.jsx`.
- **CopyCommunityOverlay.jsx** (Phase 75c) — the copy flow from **Copy** in `CommunityHeaderControls` (logged-in users, both modes): name and description, automatic dry run, Copy/Cancel; AppShell's `handleCommunityCopied` refreshes the community list and switches to the copy. Root.jsx shows the "Copied from" line.
- **RaisedByLine.jsx**, **RaisedByExpander.jsx**, **RaisedByPanel.jsx** (Phase 75b) — the "Raised by" line on cards and question pages, the "Raised N open questions" expander on answers, and the owners' Edit-mode panel.
- **TagSettingsOverlay.jsx**, **TagPicker.jsx**, **TagChips.jsx**, **TagFilterBar.jsx** (Phase 74b) — owners' tag settings (opened from **Tags** in `CommunityHeaderControls`), the Edit-mode picker on cards and answers, the chips, and the filter and sort bar on `Root.jsx` and `Concept.jsx`.
- **EditableField.jsx** (Phase 72c-1) — click-to-edit text/textarea/date field with inline error; Enter (single-line) or blur saves, Escape cancels.
- **NewQuestionCard.jsx** (Phase 72c-1) — inline new-question card opened by the edit-mode "+" button.
- **CardAnswerSection.jsx** (Phase 72b) — curated in-card answers: title link (new tab), publication date, comment via `LinkifiedText`; in edit mode owners get "+ Add answer" (URL with title preview, title, comment, date, affirmation) and per-answer "Remove" with an inline Yes/No confirm. All controls are `<button>` elements. `/link/:id` highlights the row.
- **LinkCard.jsx** — link card: vote, "Other instances" dropdowns, Copy (adder only), Remove (adder only), Add addendum (author only), Share (`/link/:id`), ORCID badge, vote-set color dots.
- **LinkifiedText.jsx** — comment renderer that turns in-orca URLs into links (new tab); external URLs stay plain text. **ClampedText.jsx** — line-clamp with expand.
- **CopyLinkPicker.jsx** — subtree picker for copy-to-descendant.
- **VotesOverlay.jsx** — display-only Votes tree (saved + context + ancestor edges, link votes nested), community-scoped. Its tree rendering was the base for the Phase 72d graph view.
- **SearchField.jsx** (add/search, community-scoped; search-only in curated communities), **AddConceptModal.jsx**, **Breadcrumb.jsx**, **DiffModal.jsx**, **SwapModal.jsx**, **VoteSetBar.jsx**, **HiddenConceptsView.jsx**.
- **LoginModal.jsx** (ORCID-first registration, password login, forgot password), **OrcidBadge.jsx**, **OrcidCallback.jsx**, **ProfilePage.jsx**, **DeleteAccountFlow.jsx**, **ProtectedRoute.jsx**, **SidebarDndContext.jsx**.
- **InfoPage.jsx** — generic info page with comments (used for both info slugs). **OutreachLanding.jsx**.
- **ContactPage.jsx** — static contact page. **QuestionExtractionPage.jsx** (December 2026) — static page modeled on ContactPage (same inline styles): the framework blurb and the GitHub link (new tab, `noopener noreferrer`). Copy lives in the component.
- **LegalPage.jsx**, **TermsPage.jsx**, **PrivacyPage.jsx**, **CopyrightPage.jsx**, **CopyrightPolicyPage.jsx**, **InfringementNoticePage.jsx**, **CounterNoticePage.jsx**, **AdminLegalRemovalsPanel.jsx**.
- **Dead code:** `ComboListView.jsx`, `ComboTabContent.jsx`, `TunnelView.jsx`.

---

## Architecture Decisions (Still in Force)

### Graph model
- **Path-dependent identity.** A question's contextual identity is `graph_path` + attribute. Same question under different parents = independent votes, children, and links.
- **`graph_path` semantics (AD #137).** Root-to-parent inclusive; the parent is the last element. Never append the parent separately. Location-style responses use the field name `parentPath` to make this explicit.
- **Root edges** have `parent_id = NULL` and `graph_path = '{}'`. Subqueries over non-root edges must filter `parent_id IS NOT NULL`.
- **Single-attribute graphs.** The attribute comes from the root edge; descendants inherit; backend enforces via `graph_path[0]`.
- **Path-scoped recursive queries.** Any recursive CTE over descendants must match the full `graph_path` (`e.graph_path = st.graph_path || st.child_id`), not just `parent_id`. Filtering by concept identity alone leaks across contexts.

### Communities (Phase 71)
- **Partition, not overlay.** Concept identity is community-scoped; a `graph_path` never crosses communities, so every path- or id-scoped query is automatically community-safe. Only the three entry points that find concepts **by name or list all roots** filter by community: `getRootConcepts`, `searchConcepts`, and the reuse lookups in `createRootConcept` / `createChildConcept`.
- **Bridge, not shared identity.** Sameness across communities is discovered by `normalized_name` match, never by shared rows. A bridge click opens the target question in its own community (normal view).
- **Two governance modes (Phase 72a).** Open communities: anyone logged in adds content, votes, and flags. Curated communities: owners only add content; votes and flags are off for everyone. Communities are not user-deletable in either mode. The backend helpers in `communityAccess.js` are the security boundary; hidden UI is cosmetic.
- **Ownership policy.** Any owner can add or remove any other owner, including the creator; the last owner can never be removed. Owner rows are locked during removal so concurrent removals cannot empty the list.
- **No default community.** Only a community the browser explicitly chose before is restored on load.

### Shared structure and authorship
- **Append-only for shared graph structure (open communities).** Concepts and edges are never user-deletable; they are hidden by moderation or removed by legal action. **Curated exception (72c-1):** owners may rename questions, edit answers, and soft-delete edges (never hard-delete); deletions are batched and reversible by re-adding. **Phase 73 extends this:** owners may also *move* questions (group, move into, ungroup) — see Restructuring below.
- **Self-authored link removal.** A user may hard-delete their own link when not under legal hold: one atomic DELETE, generic 403 on failure, votes cascade, sparse `link_removal_log` row. User removal, moderation hide, and legal removal are three separate pathways with separate audit trails — never substitute one for another.
- **Immutable comments + addenda.** Link comments cannot be edited; authors post timestamped addenda.
- **Curated answers reuse `concept_links`** (Phase 72b) so Safe Browsing, OG titles, share URLs, legal removal and the removal log apply unchanged; `published_on` is the only addition.
- **Curated recency sort** (Phase 72b, server-side in `conceptsController` `sortByRecency`): **open questions first** — no answer on the question's edge or any descendant edge (path-scoped) — newest added first; then **answered questions** by `sortDate` (the newest `published_on` among the question's own answers and all its visible path-scoped descendant answers; Phase 76, previously own-wins) DESC, then edge `created_at` DESC. `sortDate` is null for open questions.
- **Restructuring is an in-place path rewrite (Phase 73).** Moving edges never changes edge ids; it rewrites `graph_path` and `parent_id` for the moved edges and every path-scoped descendant (prefix match on the full `graph_path`, soft-deleted edges included so restore-by-re-add works at the new location), and rewrites every user's `graph_tabs.path` (tabs store `path` = the edge's `graph_path` and `concept_id` = the child; root-question tabs store `{}`). Because `concept_links` and `feedback_items` reference edge ids, they need no rewrite. Destination collisions (visible or soft-deleted) are checked before any write (409 `conflict`). Each action is one transaction with `FOR UPDATE` row locks. Shared helpers in `conceptsController.js`: `validateSelectedSiblings`, `lockMovedSet`, `applyPathRewrite`, `anyLegalHoldInSet`.
- **Ungroup restore is partial by design.** Re-adding an ungrouped question at its level restores its edge and own answers, not its old children (they stay where ungroup moved them).
- **Links are shown where they live (72f).** A question's own links appear on its card (top link + expander) and under its title on its own page — never in a side panel in children view. Cards stay compact: no add button on cards with 0–1 links.
- **Links live on edges, and only there.** A link applies only to the edge it was placed on. It does not surface on ancestors in any view, and votes are one per user per link. Duplicate URLs on one edge are allowed (different comments are different contributions).
- **Copy-to-descendant.** The adder may copy a link to a descendant edge in the same root graph; a new row with zero votes.
- **Votes pages are display-only.** The Votes overlay only navigates; votes change from question pages.
- **Save/swap.** Saving removes an existing swap; swapping removes the save (cascading). Swaps are sibling-only; casting a swap auto-saves the replacement. Vote sets with 10+ users get swatches.

### Link safety
- **Link affirmation.** The add-link form requires ticking an affirmation that the URL is legitimately public; not stored per link.
- **OG title fetch** is server-side with SSRF protection and never throws; any failure shows "Couldn't fetch title".
- **Safe Browsing** checks every submitted URL at preview and at add (MALWARE, SOCIAL_ENGINEERING, UNWANTED_SOFTWARE, POTENTIALLY_HARMFUL_APPLICATION), rejects with 403 `unsafe_url`, logs a hash-only row, and fails open if the API is unreachable. Chosen over a domain allowlist because the threat is content, not origin.

### Auth and identity
- **ORCID is required at the database level** (`orcid_id` NOT NULL), re-verified at registration, and checked defensively at login. It is friction, not identity verification.
- **Email flows:** a flow that mutates state without user input (verification) links to the **backend** first, then redirects; a flow needing input (password reset) links to the **frontend** form.
- **Auth context stays minimal.** `AuthContext` holds only `id`, `username`, and the JWT. Everything else is fetched from the API at mount and re-fetched after mutations.
- **User IDs:** frontend `user.id`; backend `req.user.userId`. Never mix.
- **Auth middleware:** `const authenticateToken = require('../middleware/auth')` — never destructure the default export.

### Frontend patterns
- **Stale-state guard on navigation.** Edge-keyed async fetches below a navigable parent must clear param state at navigation start, use a request-generation `useRef` counter and bail out of stale setters, and await dependent setters before marking loaded. Concept components are keyed by tab, not concept, so they do not remount.
- **Tab reuse.** `handleOpenConceptTab` reuses existing tabs via `graphTabsRef`.
- **Deep links.** The deep-link effect depends on `location.pathname`. Share links build from the API's `path`, not the tab's stored path. Deep-link entry suppresses default-tab activation.
- **Cross-concept scroll and highlight.** `pendingScrollLinkId` flows AppShell → Concept → the own-page links/answers section (72f; previously ConceptLinksPanel): expand, 300ms delay, scrollIntoView, 2s highlight.
- **`Promise.all` fault tolerance.** Every member in `loadAllTabs` needs `.catch(() => [])`.
- **LEFT JOIN** any join to `users` through a SET NULL provenance column.
- **Legal hold** on concepts, edges, and links prevents community unhide.

---

## Key Learnings

- **Phase transitions leave zombie code.** When a phase changes an assumption (a constraint, a feature removal), search for code paths that relied on the old assumption, not just the ones the phase touches. Removing a feature should come with a checklist of every page/component that consumed it. (Examples: the ORCID disconnect endpoint in 62c; the link-inheritance vote machinery that outlived the feature until October 2026.)
- **Docs drift silently.** The October 2026 audit found 44 mismatches, including a whole removed feature (Mentions) still documented as live. After each phase, update this file; periodically run a read-only Claude Code audit comparing it to the code.
- **Diagnose before fixing.** Investigation-only Claude Code prompts have been the highest-leverage tool for bugs.
- **Cite the closest existing consumer.** When a prompt adds a new producer of a behavior (a new endpoint returning a path, a new async step), name the most-similar existing consumer and match its conventions. Most path bugs have been `graph_path` convention mismatches.
- **Counts and panels must share a WHERE clause.** A badge count and the list it summarizes must use identical filters.
- **Async can break implicit ordering.** Making a previously synchronous step async can break effects that won a race by accident.
- **Precise examples in prompts are copied verbatim.** Double-check every URL, path, and SQL fragment in a prompt.
- **Frontend success pages should verify, not trust a query param.**
- **Over-general ADs outlive their rationale.** Re-evaluate principles written for removed features.
- **Keep commits to one feature, and stage files by name.**
- **Privacy surfaces follow features.** Every new user-authored table must be added to the data export, to account-deletion behavior (CASCADE vs SET NULL, documented), and to the Privacy Policy. Every new third-party call (e.g. Google Safe Browsing) needs a Privacy Policy entry. Check what public endpoints return, not just what the UI shows.
- **Prefer in-place rewrites that keep ids.** Phase 73 moved subtrees by rewriting paths on existing edge rows rather than copying, so every id-keyed attachment (answers, feedback) followed automatically. Copying (nest-under-sibling) would have needed a remap for each.
- **Dry runs make previews trustworthy.** Running the real transaction and rolling it back means the preview and the action can never disagree.
- **Windows Smart App Control blocks PostgreSQL's `pg_trgm.dll`** (December 16, 2026). Symptom: `could not load library ".../PostgreSQL/18/lib/pg_trgm.dll": An Application Control policy has blocked this file` on any concept insert (the `idx_concepts_name_trgm` index) or trigram search from a new connection. A running backend can mask it, because pooled connections loaded the DLL earlier; it appears after a restart or in a script. Smart App Control can switch itself from Evaluation to On without asking. Fixed on the dev machine by turning Smart App Control off (Windows Security > App & browser control); the alternative is PostgreSQL in WSL. Production (Railway, Linux) is unaffected. Anyone self-hosting Orca on Windows will hit the same thing.

---

## Known Tech Debt

- **Descendant counts and moderation-hidden ancestors (Phase 74a).** The root and children count queries exclude hidden or deleted edges themselves but not visible edges beneath a moderation-hidden ancestor (open communities only; curated soft delete hides whole subtrees). Such links still count on cards above, while the graph view's bottom-up count excludes them, so the two can disagree in that rare case.

- **Legacy votes endpoints** (`/saved`, `/web-links/votes/me`) and retired-feature routes in `routes/votes.js` should be removed once confirmed unused.
- **Dead code** for situations and tunnels (backend + frontend) could be deleted in a dedicated cleanup phase. `DeleteAccountFlow` and `/delete-account` still pre-check owned combos.
- **Legal docs (December 20, 2026).** The December 19, 2026 Terms and Privacy Policy (tags, imports, raised-by links, copying communities; what Orca stores about them; Safe Browsing on imported and raised-by URLs) are published in `frontend/public/legal/` and `legal-docs/` (both dated "updated on 12/19/2026"); `legal-docs/` had lagged since August and now matches. The Copyright Policy is unchanged. Masters live in the private OrcaLegalDocs Drive folder; the publishing steps are in `frontend/public/legal/updateinstructions.txt` (export from Google Docs as a web page after accepting suggestions and resolving comments).
- **Legacy page files** `Saved.jsx`, `SavedTabContent.jsx`, `Login.jsx`, `Register.jsx` are unrouted.
- **Tabs on removed questions** stay in the sidebar after a delete or ungroup (they now show "This question has been removed."); they could be closed or flagged automatically.
- **Restructure bar crowding:** on narrow windows the bar sits close to the page-feedback icon and the edit-mode "+" button.
- **Bare `/concept/N` URLs** (no `?path=`) produce a blank shell when opened; UI no longer generates them.
- **DOI title fetch:** publisher pages often serve bot checks, so pasted DOI links get titles like "Client Challenge". Better: for DOI URLs, fill title and publication date from the Crossref API. Valuable for journals.
- **Question-page header crowding:** with Edit, Graph, Votes, and Share, a narrow window squeezes the breadcrumb into a thin wrapped column; let the buttons wrap below the breadcrumb.
- **"Also appears under N"** rename warning shows only on a question's own page, not when renaming from a card.
- **Deep-link tab labels** default to "Concept" until the name loads; update the label after the API response.
- **In-orca URL regex** is duplicated between `inOrcaLinks.js` and `LinkifiedText.jsx` with no enforcement.
- **Email verification page** trusts the redirect's `status` param; could confirm via a backend call.
- **`FRONTEND_BASE_URL`** is really the public base URL; consider renaming to `PUBLIC_BASE_URL`.
- **Production database access** (backups, migrations, backfills) needs the Railway public proxy URL (`set DATABASE_URL=<public-url>`) because `railway run` can't resolve the internal hostname. `DATABASE_PUBLIC_URL` exists on the Postgres service only while Public Access (TCP proxy) is on: enable it from the service's Connect button, use it, then remove it under Settings → Networking. Deploy procedure used December 20, 2026: `pg_dump` the live database to `C:\Users\17wil\OrcaBackups\` first, run `npm run migrate` twice from `backend/` with the public URL in a separate Command Prompt window (closed afterwards), then `git push` (Railway builds on push).
- **Copy-link subtree depth** is hardcoded at 50.
- **AppShell** tab-management complexity warrants a refactor.
- **Stale `/the-storm` OG image** `og-the-storm.png` may remain in `frontend/public/`; safe to delete.

---

## Closed Question Extraction Framework (separate repository)

A companion project, first published December 5, 2026 and rebuilt in December as a graph builder. Given a corpus of papers and a seed review, it extracts the closed questions each paper answers, checks the answers against the text, and builds a graph of open (goal) questions over them in publication order, with every structural decision checked by a separate AI review. It supplies the bottom-up journal method that Phase 73 restructuring supports.

- **Repo:** github.com/orca-concepts/question-extraction (public). Local path `C:\Users\17wil\orca\question-extraction`. It has its own `CLAUDE.md`; nothing in it is part of the Orca app. Claude Code never commits there or edits `SPEC.md`.
- **Licence:** MIT for code and prompts; CC BY 4.0 for `SPEC.md` and the evaluation set. Copyright holder Orca Concepts LLC. Deliberately not AGPL, so journals and publishers can adopt it.
- **Source of truth:** `SPEC.md`, **version 0.10** (December 19, 2026). Implementation plan and per-phase build notes: `docs/GRAPH_MODE_BUILD.md` (Phases A to O). Every prompt carries a `prompt_version`, bumped on any change; `extract-run` re-extracts papers whose stage 1 record predates the current prompt.
- **Pipeline** (`node src/cli.js <step> <run>`; each step resumable; a run lives in `runs/<name>/` with `config.json`): `corpus search` (arXiv or OpenAlex) → `corpus screen` → `corpus fetch` (arXiv HTML, then PDF, then abstract) → `extract-run` (per paper: closed questions with answers and evidence anchors, exactly one central question, the paper's stated motivation, and its stated open questions by kind) → `verify` (each answer checked against the text; corrected or removed, originals kept) → `seed` (top goals and their ideals from the seed review) → `notes` (goal notes: ideal, provisional aspects and routes, thread, disputes, dependencies, surprises) → `place` (chronological; notes refreshed every N papers, with splitting of over-full goals after each refresh) → `notes` → `match` → `notes` → `split` → `notes` → `source` (searches for missing papers; they then go through screen to place again) → `restructure` (skipped for a goal whose prompt would exceed `restructure.max_prompt_tokens`, 150k) → `notes` → `gaps` → `roots` → `report`. `export orca` then writes `runs/<name>/orca-import.json` for Orca's Import overlay. Also `corpus redate` (fixes OpenAlex year-only dates from the arXiv id month), `paper-summary` (plain-text summary of one paper's questions for emails), `cost`, and `retro` (Phase M, read-only: surprise calibration, raised questions placed vs matched, take-up by kind/depth/age, goal growth by creation path, replications and disputes, tag use, cost growth; writes `retro.md` and `retro.json`).
- **Core rules (SPEC v0.10):**
  - Goals are categories: a question sits under a goal because it is part of achieving it (part-of, not kind-of), recorded as a one-sentence `relation`. Children are provisional aspects (sides of a goal) and alternatives (routes), never claimed complete.
  - Breadth test: a goal must be an aim beyond one paper, never named after one paper's method, model or testbed; restructure may not create a goal from one paper's questions.
  - Divergence and granularity: a paper is split only when its parts serve different goals; a method's ablations, design choices and repeats on other models belong to one question.
  - Writing rules: questions at most 250 characters (Orca stores 255); answers at most two sentences and about 40 words, with no abbreviations the paper coined.
  - Stated open questions: `explicit`, `future_work` and `dependency` are reviewed and placed (usually beside their paper's own questions); `vague`, `implementation` and `scope_extension` ("does our method scale") are recorded but never placed.
  - Prediction and surprise (after Lisa Feldman Barrett's concept cascade): each goal note is an expectation; each new closed question is checked against it (expected, new route, new aspect, conflict); surprise flows to parent goals and directs where restructuring looks. It reads what papers ask, not yet what they found; SPEC "Future direction" records the aim of results reshaping the graph once graphs are in use.
  - Splitting (v0.8): a goal with more than `fan_out_max` sub-questions is split along its note's aspects into intermediate goals; each needs at least three members from at least two papers, one batched Opus review per goal, up to four rounds; also runs during placement (`notes.split_during_place`).
  - Matching (v0.9): each open question a paper raised is compared with closed questions in its parent goal's subtree from other papers published the same month or later (top 40 by word overlap); Sonnet proposes matches (full or partial, with a relation), Opus reviews them, and accepted answers move beneath the raised question. Resumable through `match_done.json`.
  - Looking back (v0.10, from `qx retro` on the first run): only new aspects and conflicts count as surprise (new routes are nearly every paper and saturated the signal: load 2,156 vs 888); placement treats raised questions as explicit targets, marked "[raised by paper, month]" in its outline (the first run filed only 5 of 212 such answers itself); replications must name the study they repeat (`replicates`, like `disputes`), and placement offers a named corpus paper's question first; the Orca export tags exceptions only (no "Answered question", no "Direct", no answer-check group, only values in use) and appends "Conflicts with: …" or "Repeats: …" to answers whose named work isn't beside them; a replication or dispute with no named work and no earlier answer beside it gets no tag. A named work never resolves to the paper that names it, and is matched by arXiv id, DOI, title, or first author and year (`src/named-work.js`). `qx link-named` (Phase O) applies this to an existing graph: on the first run it recovered the named study for 8 of 10 replications (2 relabeled as ordinary answers), found 14 disputes naming a paper in the graph, proposed 5 same-question links and accepted 2 (an AxBench steering dispute and an Archetypal SAE stability dispute now sit beside the work they dispute), for under $1.
  - AI-written gaps are a finishing touch: only under goals with at least three answered questions from at least two papers, at most one per goal, each typed and grounded on real nodes.
- **Models:** Claude Sonnet 5.5 for extraction, placement, notes, splitting and matching (screening ran on Haiku in the full run); Claude Haiku 5.5 for answer checking; Claude Opus 5.5 for self-review and gaps. Settings in Command Prompt only, never in files: `QX_PROVIDER=anthropic`, `QX_MODEL`, `ANTHROPIC_API_KEY`, `OPENALEX_API_KEY` (OpenAlex requires a key since February 2026). Each run tracks cost in `usage.jsonl` and stops at `max_cost_usd`.
- **First run: `mechinterp-decomposition`.** Mechanistic interpretability, seeded by section 2.1.2 ("Neural network decomposition") of "Open Problems in Mechanistic Interpretability" (Sharkey et al., arXiv:2501.16496); papers from 2025 to 2026 (plus some late-2024 preprints formally published in 2025). OpenAlex search: 4,760 candidates, 561 in scope. Several small pilots (up to 13 papers) shaped v0.4 to v0.7 (about $28 spent, including screening).
  - **Full run completed December 18, 2026** for $357.20 (cap raised $250 → $320 → $360): place $126.77, review $84.08, notes $69.68, extract $41.38, screen $10.82, gaps $8.34, match $6.16, split $6.03; about 9,500 model calls. Placement cost per paper grew with the graph outline (about 142k tokens late in the run); that, not extraction, is the main cost to watch in larger runs.
  - **Result:** 561 papers, 3,014 questions: 2,093 answered (2,099 answers), 395 open questions raised by papers, 246 goals built by the extractor (216 from splitting), the review's 20 goals, and 260 AI-written gaps (more than planned, because splitting made many goals eligible; each is tagged). Median goal has 5 sub-questions (90% have 12 or fewer); 67 goals remain above 10, the largest ("downstream uses such as steering and concept detection") at 122. 18% of goals rest on one paper. 110 of 395 raised questions were matched to later answers (207 answers, median lag 6 months). Answers average 37 words. Only 6 questions are answered by two or more papers, because questions name their models and settings. Rejection rates in review: goals 39%, stated open questions 65%, generated gaps 5%. The root page also holds 8 answered questions that fit no sub-goal. `roots` suggested 3 new root questions (scaling laws, cognitive frames, compute allocation); all are out-of-scope papers that passed screening, and none were added.
  - **Output fixes (December 20, 2026):** the export converts LaTeX in paper titles to plain Unicode (`plainTitle` in `src/text.js`, also used by `paper-summary`). One question over 250 characters is still shortened on export (c392). A sample check of the answer check (40 papers, 147 answers): it rewrote 59, about two-thirds restoring dropped conditions or hedges and about a third fixing real errors (wrong metric, a claimed result the paper doesn't contain, a reversed finding); the four rewrites checked against paper text were all correct.
  - **Structural issues found December 20, 2026 (not yet fixed in the extractor):** (1) when placement's proposed new goal is rejected, a closed question falls back to the root, which reads as a direct partial answer to it (8 questions from 4 papers; the export now tags them "No sub-goal yet"; the SPEC should instead hold them as unplaced, top-level surprise); (2) a raised question proposed in the same batch as a new goal can't attach to it and falls to the root (o219); (3) stated open questions can depend on their paper ("…obtained here", "…used here"); the writing rules need a stand-alone rule; (4) split cannot move questions into an existing sub-goal, which is what most of its remaining rejections ask for; the restructure step can.
  - **Coverage gap found during outreach (December 21, 2026):** 529 of the 561 papers are from 2025–2026 (by design: the search window starts at the review), so the graph is mostly follow-up work by MATS scholars, universities and interpretability companies (Goodfire 16 papers, Apollo 8, EleutherAI 6 by first-page affiliation). Frontier-lab work is thin: Anthropic publishes most interpretability research on transformer-circuits.pub, which the arXiv/OpenAlex search never sees, and well-known lab papers from before 2025 (Gemma Scope, JumpReLU, Gated SAEs) are outside the window. A future run should add non-arXiv sources (or seed known lab papers) and consider a wider date window. Paper dates come from OpenAlex and can be the venue date rather than the arXiv date (2406.04093 shows 2025-05-01, its ICLR 2025 publication).
  - The `runs/mechinterp-decomposition` folder is committed except `runs/*/cache/` (paper text), which is gitignored and never redistributed.
- **Seeing a graph in Orca:** `node src/cli.js export orca <run>` (Phase L, December 18, 2026; no model calls) writes `orca-import.json` in `orca-import/1`, validated against every rule in `docs/IMPORT_FORMAT.md` before writing. Every active node becomes a question (first parent if several, with a warning); each answer carries the paper's link, title (LaTeX converted to plain text), date, the answer as its comment, and a publisher (venue, else "arXiv"). Tag groups (exceptions only, emitted only when used): Kind (Goal from the review, AI-written open question; goals the tool built, paper-raised questions and answered questions get no Kind tag), Answer type, Central question (not shown on cards), Gap type, and Placement ("No sub-goal yet" on closed questions whose parent is a root). Open questions from papers carry `raised_by` (the raising paper's link); the review's goals and root carry the seed review as `raised_by` `{ url, title }` (title "<review title> (section N)"). Owners load the file with **Import** in a curated community. `backend/scripts/import-qx.js` remains for quick untagged local checks.
- **Tests:** 330 (`npm test`), none calling a real API.

---

## Forward Roadmap

### Phase 72 — Curated communities (complete; full spec in `PHASE_72_CURATED_COMMUNITIES.md`)
- ~~72a: mode + owners + `/c/:slug` + write gating~~ **completed October 19, 2026** (with a follow-up fix: same-community check in nest-under-sibling, row lock in owner removal)
- ~~72b: answers + in-card answer section + recency sort~~ **completed October 19, 2026** (sort rule revised to open-questions-first; follow-ups: no auto-vote in curated, vote UI hidden, "answers" wording, button accessibility, bottom padding)
- ~~72c: edit mode, rename, answer editing, soft delete, precedent/subsequent links (retired November 8, 2026)~~ **completed October 21, 2026** (follow-ups: picker clipping; tab-state fixes for auth transition, `?gtab` restore, URL sync, and cross-tab rename)
- ~~72d: graph view (both modes)~~ **completed October 21, 2026**
- ~~72e-1: reader feedback threads, votes, owner status and moderation~~ **completed October 22, 2026** (follow-ups: panel stays open across actions, overlays above the search bar, guest prompts; fixed cross-community deep links)
- ~~72e-2: branch suggestions, owner inbox, badges~~ **completed October 22, 2026**
- ~~72f: links/answers in cards and on each question's own page; side panel removed from children view; `/link/:id` opens the link's own page~~ **completed October 22, 2026**. **Phase 72 complete.**

Purpose: let a journal own a community built from its published papers, share it by link, and collect reader feedback. Decisions locked in planning (October 2026):

- **Built:** 72a (modes, owners, `/c/:slug`, gating), 72b (answers, in-card answer section, open-first recency sort), 72c (edit mode, rename, answer editing, soft delete; its precedent/subsequent links were later retired), 72d (graph view), 72e (feedback threads, branch suggestions, owner inbox), 72f (links in open cards, own-page section, side panel removed).
- **Navigation stays page-based.** Path-dependent identity is kept.
- **Later (not scheduled):** one-click "incorporate" (apply a suggestion, especially a branch, automatically), email notifications to owners, Crossref auto-fill for DOIs, a restore UI for deleted batches, OG preview cards for `/c/:slug`.
- **Production:** Phases 72–76 deployed December 20, 2026 (migrations run, outreach mode off).

### Phase 73 — Restructuring curated graphs (completed November 4, 2026; spec in `PHASE_73_RESTRUCTURE.md`)
Follow-ups shipped with it: restructure-bar bottom padding, "feedback items will be archived" in the ungroup preview, removed-question notice for deleted-edge pages (`currentEdgeDeleted`), and the root-tab `?gtab` reload fix. Reusable API test: `backend/phase73-test.js` (54 checks; run against a separate-port backend).
Purpose: the recommended journal method is bottom-up — collect leaf questions (with answers) from a lookback period of publications, then group them under goal questions so each common goal is explicit and the remaining gap invites new work. Decisions (November 4, 2026):
- Edit-mode checkboxes on curated cards (root list and question pages) and an action bar: **Group under a new question**, **Move into…** (an existing sibling), **Clear**; plus an **Ungroup** control on cards with children (children move up, the question is soft-deleted).
- True moves, not copies: edge ids are kept, so answers and feedback stay attached; descendant `graph_path`s (including soft-deleted ones) and all users' `graph_tabs` are rewritten. Each action previews with a dry run first.
- Selecting one question is allowed (inserts a level). The 72b sort rule is unchanged: a goal question with answered descendants sorts as answered.
- Nest-under-sibling (copy) becomes open-communities only (403 `open_only` in curated; right-click entry hidden).

### Other
- Phase 63b: `robots.txt` + `sitemap.xml` (unscheduled).
- **Phase 74 — Extractor support (spec `PHASE_74_EXTRACTOR_SUPPORT.md`, December 17, 2026).** 74a ("sub-questions" wording, descendant counts), 74b (tags, curated only) and 74c (import) complete, December 17, 2026. 74c: import of `orca-import/1` files into a curated community with a dry-run preview, re-imports keyed on stable ids, owner edits and deletions winning, and items no longer in the source listed for the owner to remove. `qx export orca` built December 18 and used December 19. Decisions: tags curated-only for now; descendant counts in both modes; re-imports never remove on their own. Later: a "submit your paper here" suggestion kind.
- **Phase 75 — Search placements, raised-by links, copying a community (spec `PHASE_75_SEARCH_RAISED_BY_COPY.md`, December 19, 2026).** Complete December 19, 2026 (75a, 75b, 75c). 75c: any logged-in user can copy any community into a new curated community they own (questions, structure, answers with original authors, tags, raised-by; no votes, feedback, owners, import history, hidden or legal-held items), credited "Copied from [source] on [date]", a one-time snapshot. Terms and Privacy Policy covering Phases 74–75 published December 20, 2026.
- **Phase 76 — reader fixes before outreach (December 20, 2026, complete).** Collapsible tag filters, "most recent paper" dates and sort label, search placeholder, whole-word search, titled raised-by in imports. No spec document; described under Current State.
- **Phase 77 — Contributor role (December 20, 2026, complete and deployed).** Described under Current State. Possible follow-up: a Leave control on question pages.
- Question extraction framework: the author email (with the Model Decisions list); publish example outputs. **SPEC v0.11 direction (December 20, 2026, from reading Active Inference and The Experience Machine against the extractor):** give goal notes predicted answers per aspect and route and show answer text to the check, so results produce prediction error; keep per-route counts of supporting, null and conflicting results (replications weighted more) so a route can be marked weakening and the evidence needed scales with how settled a goal is; route surprise by type (new aspect → structure proposal; conflict → a disambiguating question; repeated nulls → weakening route; a contradicted ideal → a reword proposal for people); score generated gaps by expected information gain about the goal; add a periodic pruning pass; correct the SPEC sentence contrasting brains and communities (active inference agents also seek expected surprise). Also the four structural fixes listed under the first run. Possible later: a restructure pass on the over-full goals (about $15–30; the run cap of $370 has about $12 left), a fresh smaller run to test v0.10, the AI-gap backtest.
- Welcome banner / verification reminder for unverified users.
- Revised legal documents (Copyright Policy review for pre-Phase-58 references, user-removal pathway).
- Public data API; federated / connected community graphs (the long arc: connecting journal "islands").
- Retire legacy votes endpoints once the Votes overlay is proven stable.
