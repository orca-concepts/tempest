# ORCA — Testing Checklist

**Purpose:** This file is the authoritative testing checklist for the Orca app. Claude Code must read this file after implementing any code change and run tests according to the Run Levels below. Do not consider a task complete until the required tests pass.

**Writing style:** Tests are written in natural language. Claude Code should interpret each test and determine the appropriate verification method (curl, psql, `npm run build`, file inspection, subagent checks, etc.).

**Test users:** alice, bob, carol, dave, eve, frank (all have bcrypt-hashed fake phone numbers and fake emails)

**Post-Phase 58 note:** Documents, corpuses, annotations, messages, and citations have been retired. Sections testing those features have been removed. The core testing surface is now: auth, concepts, edge votes, web links (now called "links"), superconcepts (combos), tunnels, sidebar/navigation, moderation, and legal admin.

---

## CRITICAL: Test Result Persistence Rules

**These rules are mandatory. Violating them wastes real money on token usage.**

1. **Every agent that runs tests MUST write its results to a file** in the project root, named `test-results-section-{range}.md`. Results returned only in conversation context WILL be lost to context window compression before they can be compiled.

2. **Never defer report compilation.** Process each agent's file as soon as it completes.

3. **The final compiled report MUST also be written to a file** — `test-results-full.md` in the project root — before presenting it to the user.

4. **After the report is delivered**, delete the intermediate files. Do NOT commit them to git.

5. **If an agent finishes with "Done" and no file was written, that agent's work is lost.** Re-run it.

---

## Run Levels

### Level 1 — Standard (default after every change)
Run these:
- **Section 0 (Build & Startup)** — always, no exceptions
- **Every section directly touched by your changes** — use your judgment
- **Core regression sweep (Sections 2, 3, 9, 12, 15)** — Concepts, Votes, Web Links, Sidebar, and Superconcepts

### Level 2 — Full Regression (run when prompted, or before major commits)
Run **every section, every test, no skipping.**

### Level 3 — Targeted (run when prompted for a specific section)
Run only the specific section(s) named.

---

## 0. Build & Startup (ALWAYS RUN — every level)

- [ ] Frontend builds cleanly: `cd frontend && npm run build` produces zero errors
- [ ] Backend starts without crashing: `cd backend && node src/server.js` starts and connects to the database
- [ ] No console errors on the backend startup log (watch for "Cannot find module" or similar)

---

## 1. Authentication (Password Login + Phone OTP Registration)

### Password Login
- [ ] Login with username + correct password returns JWT token and user object
- [ ] Login with email + correct password returns JWT token and user object
- [ ] Login with wrong password returns 401
- [ ] Login with non-existent username returns 401 (no account enumeration)
- [ ] Login without identifier or password returns 400

### Registration (Phone OTP + Password)
- [ ] Sending a verification code with `intent=register` to a new phone number returns success
- [ ] Sending a verification code with `intent=register` to an existing phone number returns 400 before sending OTP
- [ ] Cannot register without providing a password
- [ ] Cannot register with a weak password (zxcvbn score < 2)
- [ ] Cannot register without email or age verification
- [ ] Successful registration returns a JWT token

### Forgot Password
- [ ] Forgot password send-code returns generic success message
- [ ] Forgot password reset validates password strength
- [ ] Successful password reset returns JWT token (auto-login)

### General Auth
- [ ] `/api/auth/me` returns current user info with valid JWT
- [ ] `/api/auth/me` returns 401 with no/invalid token
- [ ] "Log out everywhere" invalidates all existing JWTs

---

## 2. Concepts & Graph Navigation

- [ ] Root concepts page (`GET /api/concepts/root`) returns all root concepts
- [ ] Creating a root concept requires an `attributeId`
- [ ] Creating a root concept creates both concept and root edge (`parent_id = NULL`, `graph_path = '{}'`)
- [ ] Creating a child concept creates edge with correct `graph_path` (root-to-parent inclusive)
- [ ] Concept names are capped at 255 characters
- [ ] Creating a concept with existing name reuses the concept ID (case-insensitive)
- [ ] Cycle detection prevents creating a child that would be its own ancestor
- [ ] Getting a concept with children returns sorted by save count descending (default)
- [ ] Sort by new (`?sort=new`) returns children sorted by `created_at` descending
- [ ] Hidden concepts (`is_hidden = true`) do not appear in children lists
- [ ] Concept search uses trigram similarity
- [ ] Guest users can view concepts but cannot create

---

## 3. Voting (Save / Swap / Link)

### Save votes
- [ ] Saving an edge creates a vote and saves the full path
- [ ] Unsaving cascades to all descendant edges in that branch
- [ ] Save count updates correctly after adding/removing saves

### Swap votes
- [ ] Swap votes only work between sibling edges (same parent_id + graph_path)
- [ ] Non-sibling swap returns 400
- [ ] Save and swap are mutually exclusive
- [ ] Auto-save on swap: casting swap A→B auto-saves B
- [ ] Auto-save persists after swap removal

---

## 4. Parent contexts (Diff modal / bridge targets)

Flip View is retired. The `GET /concepts/:id/parents` endpoint remains only to back
the Diff modal and the "also asked in" bridge target resolution.
- [ ] Getting parents returns all parent contexts (used by the Diff modal)

---

## 5. Graph Votes Page (SavedPageOverlay)

- [ ] The Graph Votes overlay shows a flat list of all user's saved trees
- [ ] Save removal works and cascading unsave removes descendants
- [ ] Clicking a tree card navigates to the concept in a graph tab

---

## 6. Web Links (Phase 58 — Link-Based References)

### Adding links
- [ ] URL validation: must start with `http://` or `https://`, max 2048 chars
- [ ] Duplicate URLs on the same edge are ALLOWED (no 409 — per Phase 58d-1)
- [ ] Only the creator can remove a link
- [ ] Link is auto-upvoted by the adding user
- [ ] Submitting with empty title auto-fetches OG title from the URL (server-side)
- [ ] Submitting with a title uses the provided title as-is

### Link display
- [ ] Links tab is the default tab on the concept page right panel
- [ ] Sort toggle (Top | New) is visible above the link list
- [ ] Clicking "New" reorders by created_at DESC
- [ ] Clicking "Top" reorders by vote count DESC
- [ ] Vote count is clickable to toggle upvote (logged-in users)
- [ ] Creator can edit comment and remove link
- [ ] "(edited)" indicator appears only after genuine edits

### Comment line clamping
- [ ] Short comments (under 3 lines) show no "Show more" toggle
- [ ] Long comments clamp to 3 lines with "Show more" toggle
- [ ] "Show more" expands to full; "Show less" collapses back
- [ ] Long unbroken URLs and words wrap within the panel (no horizontal overflow)

### Cross-instance buttons
- [ ] "Show N other instances on this concept" appears when count > 0
- [ ] "Show N instances across all concepts" appears when count > 0
- [ ] Both buttons hidden when count = 0 (after fetch completes)
- [ ] Expanding shows instance list with path breadcrumbs (root → ... → concept)
- [ ] Path direction is root-to-target left-to-right
- [ ] Whole instance row is clickable (not just trailing arrow)

### Cross-instance navigation
- [ ] Same-concept click: scrolls to target link on current page (no new tab)
- [ ] Different-concept click: reuses existing graph tab if one matches the concept
- [ ] Different-concept click: creates new tab if no existing tab matches
- [ ] Auto-scroll to destination link after navigation
- [ ] Brief highlight (2s yellow tint) on destination link

---

## 7. Superconcepts / Combos

### Browse Superconcepts
- [ ] "Browse Superconcepts" button in sidebar opens overlay
- [ ] Combo list shows name, description, creator, concept count, subscriber count
- [ ] Search bar filters by name
- [ ] Sort toggle: Subscribers (default) | New
- [ ] Create, subscribe, unsubscribe all work

### Combo Tab Content
- [ ] Header shows name, description, owner, stats
- [ ] Subconcept list visible to all; add/remove controls owner-only
- [ ] Aggregated links view shows links from all member edges
- [ ] Each link card shows "From [concept name]" indicator
- [ ] Sort toggle (Top | New) reorders links
- [ ] Vote count is display-only (readOnlyVote) — no clickable vote arrow
- [ ] Link cards are clickable — navigates to the source concept page with auto-scroll
- [ ] Title link opens URL in new browser tab (not navigation)

### Superconcepts Tab in Links Panel
- [ ] "Superconcepts (N)" tab appears when current edge belongs to N > 0 superconcepts
- [ ] Tab hidden when N = 0 or in flip/tunnel view
- [ ] Clicking a superconcept card subscribes and switches to the combo tab

### Add to Superconcept from Graph View
- [ ] Button appears for logged-in owners of at least one combo
- [ ] Button hidden for guests or users with zero combos
- [ ] Single-combo shortcut: direct add without picker
- [ ] Multi-combo: dropdown picker

---

## 8. Link Votes Overlay (Phase 58d-2)

- [ ] "Link Votes" button in sidebar opens the overlay
- [ ] Shows all links the user has upvoted with path breadcrumbs
- [ ] Vote count is display-only (no clickable arrow)
- [ ] Link cards are clickable — navigates to concept page with auto-scroll + highlight
- [ ] Empty state: "You haven't upvoted any links yet."

---

## 9. Tunnel Links

- [ ] Creating a tunnel inserts two rows (bidirectional)
- [ ] Both directions auto-voted for creator
- [ ] Vote toggle works; directional (A→B independent from B→A)
- [ ] Tunnel view shows columns per enabled attribute
- [ ] Per-column search filters by attribute
- [ ] Per-column sort (Votes | New) works independently
- [ ] Cards show concept name, path, tunnel vote count, save vote count
- [ ] Tunnel view persists in graph tab across refresh

---

## 10. Moderation & Flagging

- [ ] One flag per user per edge
- [ ] Edge hidden after 10 distinct flags
- [ ] Unflagging restores if count drops below 10
- [ ] Hide/show community voting works
- [ ] Moderation comments can be added
- [ ] Admin unhide requires `ADMIN_USER_ID` match

---

## 11. Sidebar & Navigation

- [ ] Sidebar shows three action buttons: Graph Votes, Link Votes, Browse Superconcepts
- [ ] Sidebar items (combos, groups, graph tabs) appear in correct display_order
- [ ] Drag-and-drop reordering works
- [ ] Graph tab create/close adds/removes sidebar item
- [ ] Tab groups: create, rename, delete, toggle expand/collapse
- [ ] Browser back/forward navigate through concept history
- [ ] Combo tabs appear/disappear with subscribe/unsubscribe
- [ ] Existing-tab reuse: navigating to a concept that already has a tab switches to it (no duplicate)

---

## 12. Account Deletion

- [ ] Cannot delete account if user owns superconcepts — returns 400
- [ ] After transferring all superconcept ownership, deletion succeeds
- [ ] CASCADE deletes: votes, subscriptions, tabs, flags
- [ ] SET NULL: concepts, edges, links `created_by`/`added_by`
- [ ] Combos owned by deleted user become ownerless

---

## 13. Info Pages

- [ ] Using orca page loads at `/using-orca`
- [ ] The "thoroughly-conscious-ignorance" info page loads at `/thoroughly-conscious-ignorance`
- [ ] Comments load for guests (without vote buttons)
- [ ] Authenticated users can add comments (max 2000 chars)
- [ ] Reply nesting is exactly 1 level
- [ ] Vote toggle and auto-vote on creation work

---

## 14. Search

- [ ] Concept search uses trigram similarity and returns relevant results
- [ ] Search results show "Voted" badge for concepts the user has voted on
- [ ] No corpus annotation badges (retired in Phase 58)

---

## 15. Guest Access

- [ ] Guests can browse root concepts and navigate the graph
- [ ] Guests can view web links and superconcepts
- [ ] Guests can navigate the children view and view web links
- [ ] Guests CANNOT: create concepts, vote, add links, flag, or subscribe
- [ ] Login prompt appears when guest attempts a restricted action

---

## 16. Design & UI Conventions

- [ ] All styling uses inline styles (no external CSS files)
- [ ] Font is EB Garamond on all interactive elements
- [ ] Background is soft off-white, text is black
- [ ] No emoji icons in UI chrome
- [ ] No italics anywhere
- [ ] No colored buttons

---

## 17. Diff Modal

- [ ] Right-click context menu shows "Compare" option
- [ ] Diff modal shows Shared/Similar/Unique grouping
- [ ] Drill-down navigation with breadcrumbs works
- [ ] Batch children endpoint respects max 10 panes

---

## 18. Vote Sets

- [ ] Color swatches shown for vote sets with 10+ users
- [ ] Filtering by vote set works
- [ ] Multi-select works

---

## 19. Admin Legal

- [ ] Legal removal works for target types: concept, edge, web_link
- [ ] legal_hold prevents community unhide
- [ ] DMCA strikes auto-insert on dmca removal
- [ ] Repeat-infringer queue shows users with 3+ active strikes
- [ ] Strike dismissal works

---

## 20. ORCID Integration

- [ ] OrcidBadge renders when orcidId is provided
- [ ] Badge appears next to combo creator names
- [ ] ORCID connect/disconnect flow works
- [ ] User search by username or ORCID works

---

## Phase 72a — Curated Communities (Mode, Owners, Share, Write Gating)

- [ ] Migration runs twice cleanly; `\d communities` shows the `mode` column with its CHECK constraint; `\d community_owners` shows the table; every community with a non-null `created_by` has its creator backfilled as an owner
- [ ] Create an open community and a curated community; the creator is an owner of both (`is_owner` true in the list and get-by-slug payloads)
- [ ] `POST /api/communities` with an invalid `mode` returns 400
- [ ] Curated: a non-owner gets 403 `curated_owner_only` on create root, create child, nest-under-sibling, add link, and copy link
- [ ] Curated: an owner can create a root and a child (201)
- [ ] Curated: both owners and non-owners get 403 `curated_no_votes` on save, unsave, swap add/remove, web-link upvote/unvote, moderation flag, and moderation vote
- [ ] Open communities behave exactly as before: a logged-in non-owner can create, save, and upvote
- [ ] Owners: add another owner by username (idempotent; 404 for unknown username); remove an owner; removing the last remaining owner returns 400 `last_owner`
- [ ] Account deletion is blocked (400, with the community list) for a user who is the sole owner of any curated community
- [ ] `/c/:slug` opens the community for a guest and for a logged-in user (selects it, opens its root, replaces the URL with `/`); an unknown slug shows the unavailable-link toast
- [ ] The community header Share control copies `…/c/<slug>`
- [ ] Curated, non-owner (and guests): no create affordances (root/child create, add-link form, nest-under-sibling, copy link) and no vote/flag affordances (save ▲, swap, vote-set bar/dots, link upvotes, flag) are shown
- [ ] Curated, owner: create affordances are shown; vote/flag affordances are hidden; an Owners panel is reachable from the community header
- [ ] An open community's UI is unchanged aside from the mode label in the create form

---

## Phase 72b — Answers, Card Answer Section (Curated), Recency Sorting

- [ ] Migration runs twice cleanly; `\d concept_links` shows a nullable `published_on DATE` column
- [ ] Curated: adding an answer requires a publication date — missing date returns 400 `published_on_required`; a malformed date and a date more than one year in the future both return 400 `invalid_published_on`; a valid `YYYY-MM-DD` succeeds (201) and the response echoes `publishedOn`
- [ ] Open: `publishedOn` is optional on add-link (link saves with or without it) and is echoed back when supplied
- [ ] Curated: a non-owner (and guest) gets 403 `curated_owner_only` on add answer; an owner can add
- [ ] `GET /votes/web-links/:edgeId` returns `publishedOn` for each link
- [ ] Curated `GET /concepts/:id`: each child carries `answers[]` (legal-held links excluded, newest `published_on` first, ties newest `created_at`) and `sortDate`; children are ordered in two groups — (a) **open questions first** (no answer on their own edge and none on any descendant edge; `sortDate` is `null`, not a `created_at` fallback), ordered by edge `created_at` DESC; then (b) **answered questions**, ordered by `sortDate` DESC (own newest answer date, else newest descendant answer date), then edge `created_at` DESC. Reference build (R1 → L1 2021-05-01, L2 2024-03-01, P→Q 2023-01-01, U1 created first, U2 created second, both no answers) orders **U2, U1, L2, P, L1**, with `sortDate` null for U2 and U1
- [ ] Curated `GET /concepts/root?communityId=` follows the same two-group rule (descendant dates included; open roots first by `created_at` DESC); the `sort` param is ignored in curated
- [ ] Open `GET /concepts/:id` and `/concepts/root` responses are unchanged in shape (no `answers`/`sortDate` keys) and order (votes/newest)
- [ ] Curated removal: any owner may remove any answer in the community; a non-owner cannot (403); a `legal_hold` answer cannot be removed even by an owner (403). Open communities keep author-only removal
- [ ] Curated UI: each question card in the children grid and the root grid shows its answers (title link opens in a new tab with `rel="noopener noreferrer"`, publication date, comment via LinkifiedText, clamped); no vote controls; no answer section on a card with no answers (non-owners/guests)
- [ ] Curated owner UI: a per-card "Add answer" form (URL with title preview on paste/blur, title, comment, `date` input, required affirmation checkbox) and a per-answer "Remove" with an inline confirm (no `window.confirm`/`alert`)
- [ ] Curated children view: no side links panel (answers render in-card and on the question's own page)
- [ ] `/link/:id` to a curated answer opens the parent question's page and scrolls to + highlights the answer row inside its card (300ms delay, 2s highlight)
- [ ] Open communities show no visible change (no card answer section; links panel intact)

---

## Phase 72c-1 — Curated Edit Mode (rename, answer edit, soft delete, inline add)

### Schema
- [ ] Migration runs twice cleanly; `\d edges` shows `deleted_at TIMESTAMP`, `deleted_by INTEGER` (FK users ON DELETE SET NULL), `delete_batch_id UUID`, and the partial index `idx_edges_delete_batch` (`WHERE deleted_at IS NOT NULL`)

### Rename (`POST /api/concepts/:id/rename`)
- [ ] Curated owner renames a question; the new name shows under every placement of that concept in the community (concept-level rename)
- [ ] Rename to a name already used by another concept in the community → 409 `name_taken` with the clashing `conceptId`; a no-op rename to the same text (any case) succeeds
- [ ] Non-owner (and guest) → 403 `curated_owner_only`; in an open community → 403 `curated_only`; a legal-held concept → 403 `legal_hold`

### Answer edit (`POST /api/votes/web-links/:linkId/edit`)
- [ ] Curated owner edits each field independently (title, comment, URL, publication date); `updated_at` advances
- [ ] A changed URL is re-checked by Safe Browsing (unsafe → 403 `unsafe_url`); a malformed URL → 400
- [ ] `publishedOn` cannot be cleared (empty → 400 `published_on_required`); a blank title falls back to the OG fetch of the resolved URL
- [ ] Non-owner → 403 `curated_owner_only`; open community → 403 `curated_only`; legal-held answer → 403 `legal_hold`

### Soft delete (`POST /api/concepts/edges/:edgeId/delete`)
- [ ] Deleting a question with two levels of sub-questions marks the edge and its entire path-scoped subtree `deleted_at` + `is_hidden = true` under one shared `delete_batch_id`
- [ ] The deleted questions vanish from `GET /concepts/:id`, `/concepts/root`, `/concepts/search`, parent-context data (`/concepts/:id/parents`), `/votes/me/all`, and child counts
- [ ] `GET /moderation/hidden/:parentId` does not list a deleted edge; unhide (admin), flag, moderation vote, and moderation comment on a deleted edge are refused
- [ ] If any affected edge or link is under `legal_hold`, the delete is refused with 409 `legal_hold` and nothing changes
- [ ] Re-adding the same concept under the same parent+path (create root/child) restores only that single edge (`restored: true`), leaving its former subtree deleted
- [ ] Non-owner → 403 `curated_owner_only`; open community → 403 `curated_only`

### Frontend — edit/view toggle and UI
- [ ] An Edit/View toggle appears in the header only for owners of curated communities (root page and question pages); state lives in AppShell per community, defaults to View, is not persisted, and resets on community change
- [ ] View mode is read-only: the per-card "+ Add answer" form and per-answer "Remove" (72b) appear only in edit mode
- [ ] Edit mode: cards get dashed outlines; question titles (cards and the page title) are inline click-to-edit (Enter/blur saves, Escape cancels); the "Also appears under N other question(s)" note shows when `altParentCount > 0`
- [ ] Edit mode: answer title/URL/comment/date are inline click-to-edit; each answer has a "Remove" with an inline confirm (no `window.confirm`)
- [ ] Edit mode: a bottom-right "+" opens an inline New question card at the top of the list (root → create root, child → create child); each card's "✕" soft-deletes with an inline confirm stating the sub-question count (no `window.confirm`/`alert`)
- [ ] In curated communities the search field never offers create (for anyone); search still works. Open communities are unchanged (no edit toggle, no dashed cards, search create intact)

---

## Phase 72c-2 — Precedent / subsequent sibling links (RETIRED)

Removed entirely (see "Flip View and sequence links retired" at the end). `question_sequence_links`,
the `/concepts/sequence-links/*` endpoints, `CardSequenceSection`, and the `precedents`/`subsequents`
response fields no longer exist.

---

## Phase 72d — Graph view (both modes)

### Endpoint (`GET /api/concepts/graph?communityId=&rootConceptId=`, guest-accessible)
- [ ] Registered before `/:id` in `routes/concepts.js`: `GET /concepts/graph?communityId=` returns 200 with a `nodes` array (not swallowed by `/:id` and treated as a concept id)
- [ ] `communityId` only returns every root's graph for the community; `rootConceptId` returns only that root's graph (its root edge + path-scoped descendants)
- [ ] Soft-deleted edges and their subtree are absent; `is_hidden` edges absent; legal-held links are excluded from each node's `answers[]`
- [ ] Curated nodes carry `answers[]` (newest publication date first) and `sortDate`; open nodes carry `saveCount` and `linkCount` and no `answers`/`sortDate`
- [ ] Curated sibling order (open questions first by newest `created_at`, then answered by `sortDate` desc, then `created_at` desc) matches `GET /concepts/:id` for the same parent; reference build orders `U2, U1, L2, P, L1`
- [ ] Open sibling order is `saveCount` desc, then newest `created_at`
- [ ] `parentEdgeId` links every non-root node to the edge whose child is `graph_path[last]` with path `graph_path[0..last-1]`; root nodes have `parentEdgeId: null`
- [ ] 400 without `communityId`; 404 when `rootConceptId` is not a live root of that community
- [ ] The number of SQL queries is small and fixed regardless of graph size (mode lookup + optional root validation + one edges query + one curated answers query; no per-node queries). Verified: identical count for a 5-node and a 50-node root scope (4 each with `rootConceptId`)
- [ ] Capped at 10000 edges (raised from 2000 in December 2026) with `truncated: true` when hit (ordered shallow-to-deep so dropped rows are the deepest leaves); when hit, `totalQuestions` is also returned (the true count in scope, same conditions as the edges query)

### Frontend (`GraphViewOverlay.jsx`)
- [ ] A "Graph" button in the page header on the community root page and on question pages, both modes, guests included, opens the overlay
- [ ] Full-pane overlay like the Votes overlay: `←` Back, "Graph" title, Collapse all / Expand all, Escape closes
- [ ] Each question row with children (or, in curated communities, answers) shows a `▸`/`▾` toggle as its own `<button>` separate from the question text; the toggle expands/collapses without navigating; collapsing a question hides its answers too
- [ ] Expand all / Collapse all apply to the whole tree; per-branch toggles work independently afterward; collapse state persists while the overlay stays open
- [ ] Siblings ordered per the spec (curated recency rule; open save count desc then newest)
- [ ] Clicking a question row navigates the current tab to that question with the correct path and closes the overlay
- [ ] Curated: answers nested under their question (`↗`, title link opening in a new tab with `rel="noopener noreferrer"`, publication date, comment clamped to two lines). Open: questions plus muted "N links"
- [ ] Opened from a question page: that question is highlighted (light background tint), its ancestor path expanded, and scrolled into view; other branches start expanded when ≤ 150 questions, otherwise collapsed below the current path
- [ ] Truncation note shown when the response is truncated
- [ ] Stale-state guard on the fetch; all controls are `<button>`s (external answer links are anchors); VotesOverlay behavior unchanged

---

## Phase 72e-1 — Reader feedback (curated)

### Schema
- [ ] Migration runs twice cleanly; `\d feedback_items` shows `kind` CHECK (allowing `new_child`), `status` CHECK (`open`/`incorporated`/`declined`), FKs (community CASCADE, edge CASCADE, target_link SET NULL, target_edge SET NULL, author/status_by SET NULL), and indexes `idx_feedback_items_community_status` / `idx_feedback_items_edge`; `feedback_replies` has `is_owner_reply`, `is_hidden`, and `idx_feedback_replies_feedback`; `feedback_votes` has PK `(feedback_id, user_id)`

### Endpoints (`/api/feedback`, curated only)
- [ ] Reader B can create one item of each live kind (`edit_question`, `edit_answer`, `general`) on a curated card → 201 (sequence kinds `add_precedent`/`remove_precedent`/`add_subsequent`/`remove_subsequent` are retired and rejected as unknown)
- [ ] Validation: empty `edit_question` name → 400 `name_required`; `edit_answer` with a link not on that edge → 400 `link_not_on_edge`; `general` with empty comment → 400 `comment_required`; comment > 2000 → 400 `comment_too_long`; `new_child` → 400 `unsupported_kind`; a retired sequence kind → 400 `invalid_kind`
- [ ] Feedback in an open community → 403 `curated_only`; guest POST → 401; guest GET → 200
- [ ] Snapshot: after the owner renames the question, an earlier `edit_question` item's `snapshot.questionText` still shows the old text
- [ ] Author edits/deletes their item before any owner reply (200); after an owner replies, or the status changes, both → 409 `locked`
- [ ] Reply: author edits own reply before an owner replies (200); after a later owner reply, → 409 `locked`
- [ ] Vote toggles on/off (`{ voted, voteCount }`); list ordering is open-first, then votes desc, then newest
- [ ] Owner sets `incorporated` with an optional reply in one transaction (owner reply appears, marked owner); owner hides an item and a reply — both vanish for readers and guests; owner still sees them flagged `isHidden`
- [ ] Non-owner hide / status → 403; site admin may also hide (existing admin check)
- [ ] Soft-deleting the target question archives its feedback: the card's feedback disappears, every write (create/vote/reply/status/hide/edit) → 409 `archived`; re-adding the question un-archives it (reachable again, `archived: false`)
- [ ] `GET /concepts/:id` and `/concepts/root` return `openFeedbackCount` per curated row (live, not hidden, status open), matching the live open count; no per-node N+1 (one grouped query)
- [ ] Create and reply are covered by the existing per-user rate limiter

### Frontend (`FeedbackPanel.jsx`, curated cards)
- [ ] A page-with-pencil feedback icon (inline SVG, not emoji) with the open count when > 0 shows on every curated card in both view and edit mode; clicking opens the feedback panel (overlay, Escape closes)
- [ ] Header shows the question text; "Suggest a change" form offers a kind picker with kind-specific prefilled fields (proposed question; which answer + proposed fields; comment on every kind); guests see "Log in to suggest a change"
- [ ] The list shows each item's kind label, before → after summary, comment, author + ORCID badge, time, status, vote button + count, replies (owner replies marked "Owner"), reply box, and author edit/delete while unlocked
- [ ] Owners additionally see status controls (Mark incorporated / Decline / Reopen, optional reply) and Hide/Unhide on items and replies
- [ ] The list and the card's open count refresh after every action; all controls are `<button>`s; no `window.confirm`/`alert`; comment and reply bodies render via `LinkifiedText`; Stale-State Guard on the panel fetch

---

## Phase 72e-2 — Branch suggestions, owner inbox, badges (curated)

### Schema
- [ ] Migration runs twice cleanly; `\d feedback_suggested_nodes` shows `feedback_id` (NOT NULL, FK feedback_items CASCADE), `parent_node_id` (FK self CASCADE), `name` (NOT NULL VARCHAR 255), `answer_url`/`answer_title`/`answer_published_on`/`answer_comment`, `position` (NOT NULL), and indexes `idx_feedback_suggested_nodes_feedback` / `_parent`

### Endpoints (`/api/feedback`, curated only)
- [ ] `POST /` with `kind: 'new_child'` and a nested `nodes` tree succeeds (201): `edgeId` = a page's parent edge, or `edgeId` null + `communityId` for the community root list; the item + all nodes are inserted in one transaction with `parent_node_id` + `position`; snapshot records the parent question text (or `community root`)
- [ ] `GET /feedback/page?communityId=&parentEdgeId=` (guest-readable) returns a page's `new_child` items with their nested nodes (and answers), same shape/sort as the per-card read; `parentEdgeId` omitted → the community root list (`edge_id IS NULL`)
- [ ] Validation: 0 nodes → 400 `nodes_required`; > 50 nodes → 400 `too_many_nodes`; empty name → 400 `name_required`; a bad answer URL → 400 `invalid_url` (Safe Browsing on valid URLs); a bad date → 400 `invalid_published_on`; open community → 403 `curated_only`; guest POST → 401
- [ ] Editing a `new_child` item while unlocked replaces its nodes and comment (one transaction); after an owner replies (or status changes) → 409 `locked`
- [ ] Soft-deleting the parent question archives its `new_child` items (page read `archived: true`, writes → 409 `archived`); root-list items (`edge_id IS NULL`) are never archived and stay live
- [ ] `new_child` items are excluded from the per-card read (`GET /feedback/edge/:edgeId`) and from the per-card `openFeedbackCount`
- [ ] `GET /feedback/inbox?communityId=&status=` (owners only; reader/guest → 403/401) returns every community feedback item (all kinds), newest first, with `counts` (open/incorporated/declined/archived/total), `archived` computed from the target edge's `deleted_at`, a `nav` target per live item, and the `status` filter (open/incorporated/declined/archived)

### Frontend
- [ ] A page-level page-with-pencil icon (inline SVG, not emoji) fixed in the bottom corner of the community root page and each curated question page, with the open count for that page's `new_child` items; positioned clear of the edit-mode "+" button and the Add / Search bar; opens `PageFeedbackPanel` (portal, Escape closes, stays open across actions)
- [ ] The page panel lists existing suggestions as nested trees (with suggested answers), replies, votes, owner status/hide; a branch builder lets a logged-in reader add a question, add a child under any node, remove a node, give per-node optional answer fields, and a comment, then Submit; guests get the login prompt
- [ ] An "Inbox" button in the curated community header (owners only) shows the total open count and opens `FeedbackInboxOverlay` with Open / Incorporated / Declined / Archived filters and counts; clicking a live item navigates to its page and opens the card's `FeedbackPanel` (or the page panel for `new_child`); archived items are read-only
- [ ] Badges (card open counts, page icon count, Inbox count) refresh after actions; all controls are `<button>`s; no `window.confirm`/`alert`; bodies render via `LinkifiedText`; Stale-State Guard on the new fetches

---

## Phase 72f — Answers and links in cards and on the question's own page (open mode)

### Backend (`GET /concepts/:id`, `GET /concepts/root`)
- [ ] Open community: each child row (`GET /concepts/:id`) and each root row (`GET /concepts/root`) carries `topLink` — the highest-vote link (ties: newest `created_at`), legal-held excluded, or `null` when the edge has no visible link. Fields: `{ id, edgeId, url, title, comment, voteCount, userVoted, addedBy, addedByUsername, authorOrcidId, createdAt }`. `link_count` unchanged
- [ ] `topLink.userVoted` is true for a link the requesting user upvoted; false for guests
- [ ] Reference build (child with 0 / 1 / 3 links, two of the three tied on votes, plus a legal-held higher-voted link): C0 → `null`; C1 → its single link; C3 → the newer of the two tied 3-vote links; the legal-held link is never chosen
- [ ] `topLink` added in ONE extra query per page (DISTINCT ON), no per-row N+1
- [ ] Curated responses are unchanged apart from the own-page `currentAnswers`: curated child/root rows still carry `answers[]`/`sortDate` and carry NO `topLink` key
- [ ] `GET /concepts/:id` returns `currentAnswers` — the current question's OWN edge answers (curated: the `answers[]` shape, newest date first; a leaf question with no children still returns its own answers; `null`/absent in open mode is acceptable)
- [ ] `GET /votes/web-links/:linkId/location` returns the link's own `conceptId` + `parentPath` so `/link/:id` opens the link's own question page — verified for an open child link (`parentPath=[parent]`), a curated answer, and a link on a ROOT question (`parentPath=[]`)

### Frontend — open-community cards (`ConceptGrid` → `CardLinksSection`)
- [ ] Each open-community card (children grid and root grid) shows its top link below the question: title link (new tab, `rel="noopener noreferrer"`), one-line clamped comment via `LinkifiedText`, and a vote button with count; a card with no links shows no link section (readers/guests)
- [ ] The vote button uses the existing upvote/unvote endpoints; guests clicking it get the login prompt
- [ ] "Show N more links" (N = `link_count - 1`) appears only when `link_count > 1`; clicking expands the full list inside the card via `GET /votes/web-links/:edgeId?sort=`
- [ ] The expanded list renders each link with the existing `LinkCard` (vote, Other instances, Copy, Remove, Add addendum, Share, ORCID badge, vote-set dots all intact), a Top / New sort toggle, and — for logged-in users — the existing add-link form (URL with title preview on paste/blur, title, comment, required affirmation checkbox) adding to that card's edge
- [ ] "Show fewer" collapses back to the top-link preview; the card's existing ▲ vote / ⇄ swap footer is unchanged
- [ ] Adding/removing/voting inside the expanded list refreshes the card/counts without unmounting the open panel (silent refresh)

### Frontend — own-page section (`Concept.jsx`, under the question title)
- [ ] Both modes show the question's own answers/links under its title, including root questions. Curated: the question's own answers in the 72b style; in edit mode owners can add/edit/remove them there exactly as on cards. Open: the same top-link + "Show N more links" pattern for the current edge, expanding to the full list with sort and the add-link form
- [ ] The open own-page section always lets logged-in users reach the add-link form (an "Add a link" affordance when there are 0–1 links)
- [ ] The side links panel is gone from the children view in open communities (curated already hid it); no empty column/space remains

### Frontend — `/link/:id` deep link (`AppShell`)
- [ ] `/link/:id` opens the link's own question page in both modes (conceptId + parentPath from the location endpoint), expands its own-page section, and highlights the link (300ms delay, scrollIntoView, 2s highlight) — for an open link, a curated answer, and an answer on a root question
- [ ] The 72b `cardConceptId`/`cardPath` parent-page navigation branch is retired (the endpoint may still return the fields)

### Conventions
- [ ] All controls are `<button>`s; no `window.confirm`/`alert`; inline styles with explicit `fontFamily`; no colored buttons, emoji, or italics; Stale-State Guard on the new on-demand fetches; `Promise.all` members in the instance-count fetch tolerate failures

---

## Post-72 UI fixes — Votes button relocation

### Votes button moved out of the sidebar
- [ ] The sidebar top shows only the Communities button (no "Votes" button) for logged-in users and guests
- [ ] In an **open** community, a logged-in user sees a "Votes" button in the page header immediately next to "Graph", on both the community root page and question pages; it is styled identically to the Graph button
- [ ] Clicking that Votes button opens the Votes overlay (`VotesOverlay`), whose contents are unchanged
- [ ] In a **curated** community the header shows Graph but no Votes button (any user, including owners)
- [ ] A **guest** in an open community sees Graph but no Votes button
- [ ] `VotesOverlay` behavior/contents are unchanged (still community-scoped, still opened via the overlay)

(The precedent/subsequent dropdowns tested here are retired — see "Flip View and sequence links retired".)

---

## Phase 73 — Restructuring curated graphs (group / move into / ungroup)

Scripted coverage lives in `backend/phase73-test.js` (throwaway communities + users on a separate-port server; 49 checks, all passing after the Flip View / sequence-link removal). Re-run with the backend on PORT 5050: `PORT=5050 node src/server.js` then `node phase73-test.js`.

### Backend — shared rewrite + endpoints
- [ ] `POST /concepts/group-under-new-parent` groups one, several, and root-level selections: inserts the new parent edge at the level, reparents the selection, and rewrites every path-scoped descendant (3+ levels) to the new paths; edge ids are unchanged
- [ ] Group reuses an existing same-name concept; `sibling_exists` (409, returns `edgeId`) when that concept is already a visible sibling; `empty_name`/`name_too_long`; `cycle` when the new-parent concept appears in the level path or inside a moved subtree; `conflict` (409) when a destination identity already exists (incl. soft-deleted); `not_siblings`; `legal_hold`; `too_large` (1000)
- [ ] `POST /concepts/move-into-sibling` moves the selection under an existing sibling (N = target concept); `target_selected`, `not_siblings`, `cycle`, `conflict`, `legal_hold` all enforced
- [ ] `POST /concepts/edges/:edgeId/ungroup` moves direct children up one level, soft-deletes Q (its answers hide with it); `no_children` (400), `conflict` (409) when a child name already exists at the upper level; root-level ungroup makes children roots
- [ ] All three accept `dryRun: true` and return `{ movedCount, descendantCount, answersRemoved }` (ungroup also `feedbackArchived`) with NO writes (verified by before/after row counts)
- [ ] Answers and feedback stay attached (same edge ids) after group/move/ungroup
- [ ] Soft-deleted descendants are rewritten to the new location and remain restorable by re-adding the same concept there
- [ ] `graph_tabs.path` is rewritten for every tab inside a moved subtree (tab = `path` + `concept_id`); tabs don't go blank
- [ ] Gating via `communityAccess`: `curated_only` (open community), `curated_owner_only` (reader), 401 (guest) on each endpoint
- [ ] `POST /concepts/nest-under-sibling` returns 403 `open_only` in curated communities (owners included) and is unchanged in open communities

### Frontend — curated edit mode (owners)
- [ ] Each card (root list and question pages) shows a top-left selection checkbox in Edit mode; selected cards get the ring; clicking the checkbox does not navigate
- [ ] The action bar above the Add / Search bar reads "N selected · Group under a new question · Move into… · Clear" and matches the nest-bar styling
- [ ] Group opens an inline name field; a dry-run preview line shows before Confirm; Move into… offers a picker of unselected siblings, then the preview line; Ungroup is a per-card control (children > 0) with an inline confirm + preview
- [ ] After any success: silent refresh, scroll-to + 2s highlight of the new/target card (`qcard-<edgeId>`), selection cleared, and AppShell reloads graph tabs (`onStructureChanged` → `reloadGraphTabs`)
- [ ] Selection clears on leaving Edit mode and on navigation; errors show inline in plain words (no `window.confirm`/`alert`)
- [ ] The right-click "Nest under sibling…" entry is hidden in curated communities; open communities are unchanged
- [ ] All controls are `<button>`s (native checkboxes for selection are fine); inline styles with explicit fontFamily; no colored buttons, emoji, or italics; `npm run build` passes

---

## Flip View and sequence links retired

Both features were removed completely. Verify they are gone and nothing else regressed.

### Flip View gone
- [ ] No "Flip View" button appears on any question or community-root page header (open or curated); only Edit (curated owners), Graph, Votes (open, logged-in), and Share remain
- [ ] `FlipView.jsx` and `ConceptLinksPanel.jsx` no longer exist; `npm run build` passes with no missing-import warnings
- [ ] `POST /votes/link/add` and `/votes/link/remove` and `GET /votes/web-links/all/:conceptId` are unmounted (404); `GET /concepts/:id/parents` still works (Diff modal / bridge targets)
- [ ] A clicked search result opens the concept in the normal children view (not flip); the "also asked in" bridge badge still opens the matched question (children view)
- [ ] A graph tab whose stored `view_mode` was `flip` opens in the children view (migrate normalizes `flip` → `children`; Concept also coerces it on read); no blank page
- [ ] `similarity_votes` table remains (used by data export); swap votes (⇄), "other instances" of a link, and search are unaffected

### Sequence (precedent/subsequent) links gone
- [ ] `question_sequence_links` table is dropped (`\d question_sequence_links` → does not exist); migrate runs twice cleanly
- [ ] `GET /concepts/:id` and `/concepts/root` curated rows no longer carry `precedents`/`subsequents`; curated cards show no precedent/subsequent section; curated sort (open questions first, then by date) is unchanged
- [ ] The three Phase 73 restructure endpoints and their dry runs no longer return `removedSequenceLinks` / `removedSequenceLinkIds`; the RestructureBar preview text no longer mentions removed precedent/subsequent links; group/move/ungroup otherwise behave as before (`backend/phase73-test.js` passes)
- [ ] Feedback no longer offers `add_precedent`/`remove_precedent`/`add_subsequent`/`remove_subsequent` kinds (FeedbackPanel form, inbox labels); `edit_question`, `edit_answer`, `general`, `new_child` still work

---

## Privacy/legal fixes (Nov 2026)

Three scoped fixes: data-export completeness, owner-roster visibility, and admin restore of legal removals. Scripted coverage was run with a throwaway admin on a separate-port backend (33 checks, all passing); re-create it from the fix spec if you need to re-run.

### FIX 1 — Data export completeness (`GET /api/users/me/export`)
- [ ] The export JSON adds, under `contributions`: `feedback_items` (authored, **including the user's own hidden items**, each with `community_name`/`community_slug`, `kind`, `comment`, `proposal`, `snapshot`, `status`, `is_hidden`, timestamps), `feedback_replies` (authored), `link_addenda` (authored, with `link_id`), `concepts_created`, and `edges_created` (**soft-deleted edges included, with `deleted_at`**)
- [ ] Under `votes_and_subscriptions`: `feedback_votes` the user cast
- [ ] A top-level `communities` array lists communities the user **created** (`role: 'creator'`) and communities they **own** but did not create (`role: 'owner'`, `is_creator: false`), each with id/name/slug/mode/created_at/added_at
- [ ] Another user's feedback items/replies/votes/questions do NOT appear in the requester's export
- [ ] The existing sections and the 2-exports-per-12-months limit are unchanged; all new queries use LEFT JOINs through SET NULL columns and `.catch(() => [])`

### FIX 2 — Owner usernames visible only to owners (`GET /api/communities/:slug`)
- [ ] An owner of the community still receives the `owners` array (userId/username/orcidId) and `is_owner: true`
- [ ] A reader (logged-in non-owner) receives the community with `is_owner: false` and **no `owners` field**
- [ ] A guest receives the community with **no `owners` field**
- [ ] `CommunityHeaderControls` still shows the owners panel for owners (its `|| []` fallback and `isOwner` gate mean readers/guests are unaffected). Note: `created_by_username` is still returned to everyone in `listCommunities` and `getCommunityBySlug` (unchanged, by design)

### FIX 3 — Admin restore for legal removals (`POST /api/admin/legal/removals/:id/restore`)
- [ ] Migration runs twice cleanly; `legal_removals` has `restored_at TIMESTAMP` and `restored_by INTEGER` (FK users ON DELETE SET NULL)
- [ ] Restoring a `concept` or `web_link` removal clears `legal_hold`; a 200 returns the removal row with `restored_at`/`restored_by` set and an `effect` string
- [ ] Restoring an `edge` removal also sets `is_hidden = false` — but only when the edge is NOT soft-deleted (`deleted_at IS NULL`) and its flag count is below 10; otherwise `is_hidden` is left in place and the `effect` says so (soft-deleted / flag threshold)
- [ ] A second restore of the same removal returns 409 `{ code: 'already_restored' }`; an unknown id returns 404
- [ ] Non-admins get 403, guests 401, and a rejected restore leaves `legal_hold` untouched; `dmca_strikes` are never modified by restore
- [ ] `AdminLegalRemovalsPanel` shows a "Restore" button (inline confirm, no `window.confirm`) on unrestored removals, a "Restored <date>" label afterwards, and the effect/errors inline

---

## Answer publisher field ("Published in") + curated community rename

Scripted coverage was run with a throwaway curated + open community and users on a
separate-port backend (PORT 5050), 26 checks all passing, then cleaned up.

### Publisher field (curated answers)
- [ ] Migration runs twice cleanly; `\d concept_links` shows `publisher varchar(200)` (nullable)
- [ ] Curated `POST /votes/web-links/add` without a publisher → 400 `publisher_required`; publisher > 200 chars → 400 `publisher_too_long`; a valid add trims and returns `publisher`
- [ ] Open `POST /votes/web-links/add` ignores any `publisher` sent (stored NULL, returned null/absent)
- [ ] Curated `POST /votes/web-links/:linkId/edit` changes `publisher`; omitted leaves it unchanged; an empty value → 400 `publisher_required`
- [ ] `POST /votes/web-links/copy` carries the source's publisher to the copy
- [ ] `GET /votes/web-links/:edgeId` returns `publisher` per link
- [ ] Curated `GET /concepts/:id` child `answers[]` and `currentAnswers`, and `GET /concepts/root` `answers[]`, carry `publisher`
- [ ] `GET /concepts/graph` curated nested `answers[]` carry `publisher`
- [ ] `GET /users/me/export` web links include `publisher` (and `published_on`)
- [ ] `edit_answer` feedback proposals accept `publisher` (snapshot records current publisher; proposal shows it); applying is manual — Orca does not auto-apply feedback
- [ ] Frontend `npm run build` passes
- [ ] Curated add form has a required "Published in" text input next to the date ("A publication venue is required." client check); answers display `<publisher> · <date>` under the title (date alone when publisher absent); edit mode edits publisher inline ("set publication" when empty); graph view nested answers show `<publisher> · <date>`

### Rename a curated community (`POST /api/communities/:id/rename`)
- [ ] Owner rename succeeds and the slug is unchanged; description provided updates, omitted leaves it unchanged
- [ ] Reader → 403 `curated_owner_only`; guest → 401; open community → 403 `curated_only`
- [ ] Duplicate name → 409; empty name → 400
- [ ] `GET /communities/<old slug>` still resolves to the renamed community (share links keep working)
- [ ] Frontend: curated owners see a "Rename" control in the community header; after saving, the new name shows in the page header, sidebar button, and communities list without a reload

---

## Phase 74a — "Sub-questions" wording and descendant counts

Scripted API coverage was run with throwaway curated + open communities on a
separate-port backend (PORT 5050), 15 checks all passing, then cleaned up.
EXPLAIN ANALYZE on the largest local community (118, 103 edges): each new query
≤ 1.3 ms, plain scans, so no index was added.

### 74a-1 — Wording ("child"/"children" → "sub-question"/"sub-questions")
- [ ] Cards (`ConceptGrid`): the count reads "N sub-questions" (singular "1 sub-question"), both modes
- [ ] Graph view rows (`GraphViewOverlay`): "N sub-questions" in both modes
- [ ] Ungroup confirm (`RestructureBar`): "Moves N sub-question(s) up to this level…"; the ungroup card tooltip reads "Move its sub-questions up to this level and remove this question"
- [ ] Feedback kind label for `new_child` reads "New sub-question" in the per-card panel (`FeedbackPanel`) and the owner inbox (`FeedbackInboxOverlay`); the stored kind value stays `new_child`
- [ ] Branch builder (`PageFeedbackPanel`): "+ Add sub-question"
- [ ] Search (`SearchField`): "Add \"…\" as sub-question"; the result badge reads "sub-question"
- [ ] Concept page: filter line "Showing X of Y sub-questions…"; empty states "No sub-questions yet.(/ Use the + button… / Add one to get started!)"; new-card placeholder "New sub-question…"; "Add a sub-question" (+ button) and "Add sub-question to \"…\"" (page feedback launcher) tooltips
- [ ] Vote-set swatch tooltip (`VoteSetBar`): "…voted for the same N sub-questions"
- [ ] Using Orca page (`InfoPage`): the `goal-page.png` alt text says "sub-questions"
- [ ] A frontend grep for the standalone words `child`/`children` returns only code identifiers, API routes/fields, React `children` props, comments, and the (out-of-scope) "thoroughly conscious ignorance" essay text
- [ ] `npm run build` passes

### 74a-2 — Descendant counts (`descendantLinkCount`)
- [ ] `GET /concepts/root` adds `descendantLinkCount` to each root row; `GET /concepts/:id` to each child; `GET /concepts/graph` to each node — both modes
- [ ] The count is the number of distinct trimmed URLs of links on the card's own edge and every path-scoped descendant edge (`graph_path` prefix = card's `graph_path || child_id`; root cards `ARRAY[child_id]`)
- [ ] Visible edges only (`is_hidden = false` and `deleted_at IS NULL`); links under legal hold/removal (`legal_hold`) excluded
- [ ] A URL that appears on two levels is counted once; a soft-deleted descendant's link is excluded; a hidden edge's link is excluded; a root card counts its whole graph
- [ ] Computed for all rows of a response in one query (grouped SQL for root/children; one URL query + in-memory bottom-up union for graph); no per-row N+1
- [ ] Cards show "N sub-questions · M papers" (curated) / "N sub-questions · M links" (open); a zero count shows ("0 papers"/"0 links") only when the card has sub-questions; a leaf card with no descendant links shows nothing
- [ ] Graph view rows show the same count in the muted count style, both modes
- [ ] The in-card answer section (curated) and `CardLinksSection` (open) are unchanged (still the card's own answers/links)
- [ ] Sorting is unchanged (curated recency, open save-count)

---

## Phase 74b — Tags (curated communities only)

Scripted API coverage was run with throwaway curated + open communities and
owner/reader users on a separate-port backend (PORT 5050), 38 checks all passing,
then cleaned up.

### 74b-1 — Schema
- [ ] `npm run migrate` runs twice cleanly
- [ ] `\d tag_groups` — `community_id` (FK communities CASCADE), `name` VARCHAR(60), `applies_to` CHECK (question/answer/both), `multi`, `show_on_cards`, `position`, `created_by` (FK users SET NULL); UNIQUE `(community_id, LOWER(name))`
- [ ] `\d tag_values` — `group_id` (FK tag_groups CASCADE), `label` VARCHAR(60), `position`; UNIQUE `(group_id, LOWER(label))`
- [ ] `\d edge_tags` — PK `(edge_id, value_id)`; FKs edges/tag_values CASCADE, added_by SET NULL; index on `value_id`
- [ ] `\d link_tags` — PK `(link_id, value_id)`; FKs concept_links/tag_values CASCADE, added_by SET NULL; index on `value_id`

### 74b-2 — API (`/api/tags`)
- [ ] `GET /community/:communityId` (guest) returns groups (ordered) with values (ordered) and per-value usage counts; open communities → `{ groups: [] }`
- [ ] `POST /groups` (owner) creates a group + values; duplicate name → 409 `name_taken`; >30 values → 400 `tag_limit`; 21st group → 400 `tag_limit`
- [ ] `POST /groups/:id/edit` renames/sets applies_to/multi/show_on_cards/position and adds/renames/reorders values; rename clash → 409 `name_taken`; multi true→false (or narrowing applies_to) with affected items → 409 `would_conflict` with `{ questionsAffected, answersAffected }` and no change; with `confirm: true` it applies and keeps the lowest-position value per item
- [ ] `POST /values/:id/delete` and `POST /groups/:id/delete` return `{ questionsAffected, answersAffected }`; `dryRun: true` makes no change; `dryRun: false` deletes (CASCADE removes edge_tags/link_tags)
- [ ] `POST /edges/:edgeId/set` replaces that group's tags on the edge; answer-only group → 400 `not_applicable`; >1 value on a single-value group → 400 `single_value`; value not in group / group in another community → 400 `wrong_community`; soft-deleted edge → 409 `edge_deleted`; single-value replacement swaps the value
- [ ] `POST /links/:linkId/set` same for answers (question-only group → 400 `not_applicable`)
- [ ] Permissions on every write: reader → 403 `curated_owner_only`; guest → 401; open community → 403 `curated_only`
- [ ] Restructure moves keep tags: tag two sibling questions, group them under a new question, and both edges still carry their tags (edge ids unchanged)
- [ ] Read paths carry `tagValueIds` (curated only, omitted in open): `GET /concepts/root` per root, `GET /concepts/:id` per child + `currentTagValueIds` + `currentAnswers[]`/children `answers[]` per answer, `GET /votes/web-links/:edgeId` per link

### 74b-3 — Interface
- [ ] A "Tags" button in `CommunityHeaderControls` (curated owners) opens `TagSettingsOverlay`: list/create/rename/reorder groups, set applies-to, single/multiple, show-on-cards, add/rename/reorder/delete values; deletes and narrowing changes show an inline "Removes this tag from N questions and M answers" confirm (no `window.confirm`)
- [ ] Cards show grey-bordered tag chips (groups with show_on_cards) below the question text; answers show their chips after the publication date; no colour coding, no italics, no emoji
- [ ] In Edit mode (curated owners) a "Tags" button on each card and each answer opens a radio/checkbox picker that calls the set endpoint per changed group
- [ ] A filter + sort bar shows on the community root list and question pages (curated, ≥1 group): filter by values (OR within a group, AND across groups, over a card or its answers), "Showing X of Y", Clear; sort "Default" or "By <group>"; state is per open tab and resets on community change
- [ ] No tags appear in open communities, the graph view, or search; `npm run build` passes

---

## Phase 74c — Importing extractor output (orca-import/1) into a curated community

Scripted API coverage was run with throwaway curated + open communities and
owner/reader users on a separate-port backend (PORT 5050), 34 checks all passing,
then cleaned up (`backend/phase74c-test.js`; fixtures written to and removed from
`backend/tmp-74c-fixtures/`). No Safe Browsing key is configured locally, so
`checkUrls()` fails open and the unsafe-URL skip path is exercised by the code
branch, not a live rejection. Re-run with the backend on PORT 5050:
`PORT=5050 node src/server.js` then `node phase74c-test.js`.

### 74c-1 — Format document
- [ ] `docs/IMPORT_FORMAT.md` describes `orca-import/1` exactly: top-level `format`,
  `source` (`key` across imports), `questions` (stable `id`, `text` ≤255, one
  `parent`), `answers` (`url`/`title`/`published_on` required, `comment`/`publisher`
  optional), `tag_groups`/`tag_values` keyed by `key`, the limits, the validation
  rules, the re-import behaviour, and the spec's example

### 74c-2 — Schema
- [ ] `npm run migrate` runs twice cleanly
- [ ] `\d import_sources` — `community_id` (FK communities CASCADE), `source_key`
  VARCHAR(255), `created_by` (FK users SET NULL); UNIQUE `(community_id, source_key)`
- [ ] `\d import_runs` — `source_id` (FK import_sources CASCADE), `user_id` (SET NULL),
  `file_sha256`, `counts` JSONB
- [ ] `\d import_map` — PK `(source_id, kind, external_id)`; `kind` CHECK
  (question/answer/tag_group/tag_value); `edge_id`/`link_id`/`tag_group_id`/
  `tag_value_id` (all FK SET NULL); `imported_text`, `imported_parent`,
  `imported_hash`, `last_run_id`

### 74c-3 — API (`POST /api/communities/:id/import`, curated owners only)
- [ ] 15 MB JSON body limit applies to this route only (a matching parser runs before
  the default 100 KB `express.json`); every other route keeps the default
- [ ] Rate-limited (`importLimiter`)
- [ ] Permissions: owner → 200; reader → 403 `curated_owner_only`; guest → 401; open
  community → 403 `curated_only`; owner of a different community → 403
  `curated_owner_only`
- [ ] Invalid files return 400 `invalid_import` with a list and change nothing: wrong
  `format`, duplicate id, missing parent, cycle, over-long text (>255), answer missing
  `published_on` (and invalid url/title/date, unknown tag references)
- [ ] First import into an empty curated community creates the questions (reusing a
  same-text concept), new edges under the parent's mapped edge with the correct
  `graph_path`, answers as `concept_links` with `published_on` and `added_by` = the
  importer, and tags on edges/links; the dry run beforehand reports the same counts
  and leaves no rows
- [ ] Re-import of a changed file: a renamed question and a moved question untouched in
  Orca are applied (rename via the concept rename, move via the Phase 73 path rewrite);
  a question the owner renamed in Orca is skipped and listed as a conflict (keeps the
  owner name); a question the owner deleted is a conflict and never re-added; an item
  missing from the new file is listed under `notInSource` and kept, then soft-deleted
  only when its id is in `removeIds`; dry-run and real counts agree
- [ ] Safe Browsing runs in one batch over new/changed answer URLs; unsafe URLs are
  skipped and listed in `unsafeUrls` (with no key locally the check fails open)
- [ ] `dryRun: true` performs everything in the transaction and rolls back; a real run
  commits and writes an `import_runs` row; the response is
  `{ counts: { newQuestions, newAnswers, renamed, moved, answersChanged, tagsChanged,
  conflicts, notInSource, unsafeUrls }, lists: { conflicts, notInSource, unsafeUrls,
  warnings }, lastImport }`

### 74c-4 — Interface
- [ ] An "Import" button in `CommunityHeaderControls` (curated owners) opens
  `ImportOverlay`
- [ ] Choosing a `.json` file reads it in the browser, parses it, and runs the dry run
  automatically; invalid JSON and `invalid_import` lists are shown without changing
  anything
- [ ] The preview shows the counts and the lists (conflicts, unsafe URLs, notes), each
  list collapsing after 20 items with "Show all"
- [ ] "No longer in the source" items have checkboxes (none ticked by default); Confirm
  runs the real import with the ticked ids and shows the result counts
- [ ] The overlay shows the last import's date and counts (no usernames)
- [ ] All controls are `<button>`s / native checkboxes; inline styles with explicit
  `fontFamily`; no colored buttons, emoji, or italics; `npm run build` passes

## Phase 75a — Search placements

Scripted API coverage lives in `backend/phase75a-test.js` (throwaway curated/open
communities with hand-made edges on a separate-port backend; 8 checks all passing,
then cleaned up). It also times a search over the large "MechInterp Import Test"
community read-only. Re-run with the backend on PORT 5050: `PORT=5050 node src/server.js`
then `node phase75a-test.js`. Last run (December 19, 2026): search over the
3,014-concept MechInterp community returned 10 results with placements in ~295 ms.

### Backend (`GET /api/concepts/search`)
- [ ] Each result carries `placements: [{ edgeId, graphPath, ancestorNames, childCount }]` (at most 10) and `placementCount` (the full visible count); existing fields (`id`, `name`, `matchType`, `isChild`, `childAttributes`, `savedTabs`), the exact-match logic and `exactMatchRootAttributes` are unchanged
- [ ] A placement is a visible edge: `is_hidden = false`, `deleted_at IS NULL`, `legal_hold = false`, AND no hidden, soft-deleted or legal-held edge anywhere on the path above it (verified by the hidden-ancestor and legal-hold cases)
- [ ] `graphPath` is root-to-parent inclusive; `ancestorNames` are the names for `graphPath`, root first; a root question has `graphPath []` and `ancestorNames []`
- [ ] `childCount` is the number of visible sub-questions at that placement
- [ ] A question under two parents (open community) returns two placements; `placementCount` reflects the full count
- [ ] A question whose only placement sits under a hidden (or soft-deleted, or legal-held) edge returns no placements though it still surfaces in search
- [ ] Placements are scoped to the active community (same name in another community does not leak)
- [ ] Placements and ancestor names are computed in a fixed number of queries (one recursive edge-tree query + one name query), independent of the number of results; no per-result query
- [ ] Guests and logged-in users get identical placements

### Frontend (`SearchField.jsx`)
- [ ] Clicking a result with one placement opens the question at that placement (graph tab: `path` = `graphPath`; standalone: `/concept/:id?path=<comma-joined graphPath>`)
- [ ] Clicking a result with several placements expands it in the dropdown into one row per placement, each showing the breadcrumb (root first, middle shortened with "…" when long) and a muted "N sub-questions"; clicking a row opens that placement; after 10 rows "and N more" shows as plain text
- [ ] Clicking a result with no placement keeps today's behaviour (opens as a root, path [])
- [ ] All placement rows are `<button>`s; keyboard focus order works; Escape closes the dropdown; clicking outside and typing a new query collapse the expansion
- [ ] The add-as-sub-question flow, exact-match create/root options, and the curated search-only bar are unchanged
- [ ] The behaviour applies on the root page, question pages, and the curated search-only bar (all three mount the same `SearchField`)
- [ ] `npm run build` passes

## Phase 75b — Raised-by links (curated communities only)

Scripted API coverage lives in `backend/phase75b-test.js` (22 checks, all passing),
run against the test launcher `backend/phase75b-launch.js` on PORT 5051 (which mocks
Safe Browsing to flag any URL containing `unsafe-sentinel`, since no SB key exists
locally). Re-run: `PORT=5051 node phase75b-launch.js` then `node phase75b-test.js`.
A read-only import of the real extractor file
(`question-extraction/runs/mechinterp-decomposition/orca-import.json`) into a NEW
scratch curated community applied raised-by to **395 questions** (matching the file)
and **962 answers** showed `raisedCount > 0`; dry-run and real counts agreed; the
scratch community was deleted afterwards.

### 75b-1 — Schema
- [ ] `npm run migrate` runs twice cleanly
- [ ] `\d edge_raised_by` — `id`, `edge_id` (FK edges CASCADE), `url` VARCHAR(2048) NOT NULL, `title` VARCHAR(255), `added_by` (FK users SET NULL), `created_at`; UNIQUE `(edge_id, url)`; index `idx_edge_raised_by_url` on `url`
- [ ] `import_map` has an `imported_raised_by JSONB` column (nullable)

### 75b-2 — Import format + importer
- [ ] `docs/IMPORT_FORMAT.md` documents the optional `questions[].raised_by` field, extends validation rule 4 (1–20 unique http/https URLs ≤2048), and documents the raised-by re-import rule; the format version stays `orca-import/1`
- [ ] A file with a question's `raised_by` sets it on import (titles taken from an answer with the same URL); `counts.raisedByChanged` reflects it
- [ ] Re-import with a changed set, untouched in Orca → applied; after an owner edits raised-by in Orca, re-import lists a conflict and keeps the owner's set
- [ ] An invalid `raised_by` (not an array, empty, >20, bad/overlong URL, duplicate) fails whole-file validation (400 `invalid_import`, no changes)
- [ ] Raised-by URLs ride the same Safe Browsing batch as answer URLs; an unsafe one is skipped and listed in `unsafeUrls`

### 75b-3 — API (`/api/raised-by`)
- [ ] `POST /edges/:edgeId/set` (curated owner): sets/replaces/clears the list; dedupes trimmed URLs; 400 `invalid_url`, 400 `raised_by_limit` (>20), 400 `unsafe_url`; reader → 403 `curated_owner_only`, guest → 401, open community → 403 `curated_only`; rate-limited (`tagWriteLimiter`)
- [ ] `GET /raised-by/papers?communityId=&q=` (guest): distinct trimmed answer URLs with their most recent title, `q` filters title/URL, ≤20, scoped to the community; open community → empty
- [ ] Read paths (curated only, omitted in open): `raisedBy` on `GET /concepts/root` rows, `GET /concepts/:id` children and `currentRaisedBy`; `raisedQuestions` + `raisedCount` on curated answers (`answers[]`, `currentAnswers`, and `GET /votes/web-links/:edgeId`)
- [ ] `linkId` rule: among visible answers with the paper's URL, the one whose edge shares the longest leading `graph_path` with the raised question (a sibling answer wins over a distant one), ties to the oldest answer; `title` falls back to the most recently created answer's title, else null
- [ ] Hidden / soft-deleted / legal-held raised questions are not listed in `raisedQuestions`; all read helpers run a fixed number of queries (no per-row query)

### 75b-4 — Interface
- [ ] On a curated answer, when `raisedCount > 0`, a muted "Raised N open question(s)" expander (`RaisedByExpander`, collapsed by default); each listed question opens at its placement (`graphPath`)
- [ ] On a question card and the question's own page, when `raisedBy` is non-empty, a muted "Raised by" line (`RaisedByLine`) below the text and tag chips: each paper's title (or the URL's host); a title with a `linkId` opens `/link/:id`, without one opens the external URL in a new tab (`noopener noreferrer`)
- [ ] In Edit mode (curated owners) a "Raised by" button (`RaisedByPanel`) beside the Tags picker on each card and on the question page: current list with per-paper remove, a search over `/api/raised-by/papers`, "Add a paper by link" (URL + optional title), one Save call; no `window.confirm`
- [ ] Raised-by appears in View and Edit mode, not in graph view or search results; open communities show nothing
- [ ] All controls are `<button>`s / anchors; inline styles with explicit `fontFamily`; no colored buttons, emoji, or italics; `npm run build` passes

## Phase 75c — Copying a community

Scripted API coverage lives in `backend/phase75c-test.js` (25 checks, all passing),
run against two backends: a normal one on PORT 5053 and `backend/phase75c-launch-small.js`
on PORT 5054 (which lowers the edge cap to 1 for the 413 check). Re-run:
`PORT=5053 node src/server.js` and `PORT=5054 node phase75c-launch-small.js`, then
`node phase75c-test.js`. A read-only copy of the existing "MechInterp Import Test"
community (3,014 questions / 2,099 answers / 5 tag groups / 395 raised-by) completed
in ~3.9 s; the copy's counts matched the source exactly and the scratch copy was
deleted (source untouched).

### 75c-1 — Schema
- [ ] `npm run migrate` runs twice cleanly; `communities` has `copied_from_id` (FK communities ON DELETE SET NULL), `copied_from_name` VARCHAR(255), `copied_at` TIMESTAMPTZ, all nullable

### 75c-2 — API (`POST /api/communities/:id/copy`)
- [ ] Any logged-in user can copy any community they can see; guest → 401; unknown source → 404
- [ ] Body `{ name, description?, dryRun }`; dry run returns `{ questions, answers, tagGroups, raisedBy, skippedHidden, skippedLegalHold, sourceMode }` and creates nothing; a real copy returns `{ community, counts }` and dry-run counts equal the real copy's counts
- [ ] 409 `name_taken` on the real copy (case-insensitive, app name/slug rules; the dry run does not fail on a clash); 413 `too_large` over the edge cap (20,000; lowered in the test); 429 after 10 real copies per user per 24h (Postgres-backed counter); dry runs do not count against the limit
- [ ] Shared logic in `utils/communityCopy.js` is used by both dry run and real copy (counts and copy cannot disagree); the copy is one transaction with set-based SQL (no per-question/per-answer query)

### 75c-3 — Copy rules
- [ ] The copy is a new `curated` community with the copier as `created_by` and the only `community_owners` row; `copied_from_id` / `copied_from_name` / `copied_at` set
- [ ] Only visible edges are copied (not hidden, soft-deleted or legal-held, and nothing beneath such an edge); one new concept per distinct source concept (same name, `created_by` kept); `graph_path` remapped through the concept map; `attribute_id` / `created_by` kept
- [ ] `concept_links` (not legal-held) copied with url/title/comment/published_on/publisher/added_by kept; no link votes or addenda; legal-held links left out
- [ ] Curated sources: tag groups + values recreated (names/settings/positions); `edge_tags`, `link_tags`, `edge_raised_by` recreated
- [ ] Not copied: votes, vote sets, feedback, owners beyond the copier, import sources/runs/maps, flags, moderation comments, graph tabs
- [ ] Open source: multiple placements of one question all copied as separate edges of one new concept; links become curated answers; undated answers (no `published_on`) are allowed, show no date, and sort after dated ones
- [ ] Editing the copy never changes the source and vice versa (distinct rows)

### 75c-4 — Interface
- [ ] A "Copy" button in `CommunityHeaderControls` for logged-in users in both modes (hidden for guests)
- [ ] `CopyCommunityOverlay`: name prefilled "Copy of [source]" (trimmed to 255), description prefilled, dry-run counts as plain sentences, a "Not copied" line, an extra line for open sources ("will be a curated community… links become answers"), Copy and Cancel, inline errors; Stale-State Guard on the dry-run fetch
- [ ] After copying, the app switches to the new community (same path as choosing it in Communities) and opens its root page
- [ ] An attribution line "Copied from [source name] on [date]" under the community title row; the name links to `/c/:slug` while the source exists, plain text otherwise
- [ ] All controls are `<button>`s (navigational links are anchors); inline styles with explicit `fontFamily`; no colored buttons, emoji, or italics; `npm run build` passes

## Phase 76 — Reader-facing fixes before author outreach

Five independent fixes. Verified directly against the local database (community
"MechInterp Import Test", id 142, curated) by invoking the controllers with mock
req/res, plus scripted import tests into a throwaway curated community (created and
deleted). The existing suites `phase75a-test.js` (8/8), `phase75b-test.js` (22/22)
and `phase74c-test.js` (39/39) all still pass after the changes.

### 76A — Collapsible tag filters (`TagFilterBar.jsx`)
- [ ] The tag-group filter rows are collapsed by default behind a "Filter by tag"
  button; the button shows " (N active)" when N tag values are selected and a ▸
  (collapsed) / ▾ (expanded) indicator; clicking toggles the rows
- [ ] The Sort row is always visible, outside the collapsible section
- [ ] "Showing X of Y" and Clear appear whenever a filter OR a tag sort is active
- [ ] Collapse state is in-memory per mounted bar (not persisted; resets on remount)
- [ ] `npm run build` passes

### 76B — Most recent paper (curated communities)
- [ ] Backend: a curated card's recency date (`sortDate`) is the newest `published_on`
  among its OWN answers AND every visible path-scoped descendant answer (max of both),
  for root rows (`GET /concepts/root`), child rows (`GET /concepts/:id`) and graph-view
  nodes (`GET /concepts/graph`). Legal-held answers stay excluded. Field name unchanged
- [ ] The open-questions-first rule is unchanged: a card with no paper at or below it
  has `sortDate` null and still sorts first
- [ ] Synthetic check (scratch curated community, deleted after): a child question with
  its own answer dated 2020-01-01 and a grandchild answer dated 2024-06-15 returns
  `sortDate` 2024-06-15 (the newer descendant) through `getConceptWithChildren`; the
  old `own || descendant` rule would have returned 2020-01-01. (The real MechInterp
  dataset has zero cards with both an own and a descendant answer, so it cannot show
  the difference.)
- [ ] Frontend: curated cards (root list and question pages, every depth) and graph
  view rows show "most recent paper YYYY-MM-DD" after "N sub-questions · N papers",
  only when `sortDate` is non-null; same date format as answers
- [ ] `TagFilterBar`: the "Default" sort button now reads "Most recent paper"

### 76C — Search placeholder (`SearchField.jsx`)
- [ ] The input placeholder is "Search..." when the field cannot create (curated
  communities, guests, or `canCreate` false) and "Add / Search..." otherwise; no
  behaviour change

### 76D — Whole-word search (`searchConcepts`)
- [ ] The query is split into words (whitespace; words under 2 characters dropped; at
  most 8); a concept matches when EVERY word appears anywhere in its name
  (case-insensitive ILIKE with `%`, `_`, `\` escaped)
- [ ] Ranking: names starting with the full query first; then all-words matches by
  `word_similarity(q, name)` DESC; then, only to fill up to 20 results, typo-tolerant
  matches with `word_similarity(q, name) > 0.4` not already included
- [ ] Community scope, visible-edge filter, attribute filter, `placements`/
  `placementCount`, `childInfo`, saved-tab info, exact-match create/root logic and the
  rest of the response shape are unchanged
- [ ] Uses only installed `pg_trgm` functions and parameterized queries
- [ ] Local checks (community 142): "holonomy" → 11 results (all whole-word);
  "geometric" → 20 results in ~0.30 s; "feature absorption" → 20, each containing both
  words; "lipschitz bounds" → 10, whole-word matches first then typo fill; "holonmy"
  (typo) → 3 typo-tolerant results; a full question prefix → that question first

### 76E — Titled raised-by in imports (`importController.js`, `docs/IMPORT_FORMAT.md`)
- [ ] `questions[].raised_by` items may be a URL string (as before) or an object
  `{ url, title }` with optional `title` (1–255 chars after trimming); mixed arrays
  allowed; the URL rules (http/https, ≤2048, unique, 1–20 limit, Safe Browsing) apply
  to the url either way
- [ ] On insert, `edge_raised_by.title` = the item's title if given, else a same-URL
  answer title from the file, else null
- [ ] Re-import comparison stays URL-based: a title-only change in the source (same
  URLs) is not treated as a change and does not re-apply (no `raisedByChanged`, no
  conflict)
- [ ] The format version stays `orca-import/1`; `docs/IMPORT_FORMAT.md` documents the
  object form, extends validation rule 4, and notes the URL-based re-import comparison
- [ ] Scripted tests (scratch curated community, deleted after; 12/12 passing): string
  raised_by stores with no title; object raised_by sets the title; mixed array keeps
  the object's title and leaves the string URL untitled; title > 255 → 400
  `invalid_import`; object without `url` → 400 `invalid_import`; a title-only re-import
  reports `raisedByChanged` 0, no conflicts, and leaves the stored title unchanged

---

## Phase 77 — Contributor role for curated communities

Scripted API coverage lives in `backend/phase77-test.js` (46 checks, all passing),
run against a normal backend on PORT 5055 and the shared dev database (it builds a
throwaway curated community with an owner, a contributor and a reader plus an open
community, exercises the whole permission boundary, verifies via SQL, then cleans
up). Re-run: `PORT=5055 node src/server.js`, then `node phase77-test.js`. No Safe
Browsing key locally, so answer/raised-by URL checks fail open. `phase73-test.js`
(49/49), `phase74c-test.js` (39/39) and `phase75a-test.js` (8/8) still pass after the
reads changes.

### 77-1 — Schema
- [ ] `npm run migrate` runs twice cleanly; `\d community_contributors` shows
  `community_id` (FK communities CASCADE), `user_id` (FK users CASCADE), `added_by`
  (FK users SET NULL), `created_at`, PRIMARY KEY `(community_id, user_id)`, and the
  index `idx_community_contributors_user` on `user_id` (mirrors `community_owners`)

### 77-2 — Contributor management + roster (`/api/communities`)
- [ ] `POST /:id/contributors/add` (owner, curated): 201; idempotent; reader → 403
  `owner_only`; open community → 403 `curated_only`; unknown username → 404; adding an
  existing owner → 409 `already_owner`
- [ ] `POST /:id/contributors/remove`: owner removes anyone; a contributor removes
  only themselves (Leave); their content stays
- [ ] `POST /:id/owners/add` on a user who was a contributor removes the contributor
  row in the same transaction
- [ ] `GET /:slug` returns `is_contributor` for the requester; owners additionally get
  `contributors: [{ userId, username, orcidId }]` (and `owners`); readers and guests
  get neither roster; `GET /communities` returns `is_contributor` per row

### 77-3 — Own-item gating (shared `communityAccess` helpers)
- [ ] A contributor may `POST /concepts/root`, `/concepts/child`,
  `/votes/web-links/add` and `/votes/web-links/copy` in a curated community (same
  curated required fields: publisher + date on answers) — via `assertCanWriteStructure`
- [ ] A contributor may rename / soft-delete / edit-answer / tag / set-raised-by only
  their own items (via `assertCuratedEditor` + the `conceptAllVisibleEdgesOwnedBy` /
  `edgeOwnedBy` / `linkOwnedBy` checks); others' items → 403 `not_own`:
  - rename a concept with any visible edge not theirs → 403 `not_own` (incl. an
    owner-made placement of the same concept)
  - delete an edge whose subtree contains any visible edge or answer not theirs
    (e.g. an owner added a sub-question beneath) → 403 `not_own`
  - edit / delete an answer not theirs, tag a question/answer not theirs, set
    raised-by on a question not theirs → 403 `not_own`
- [ ] Owner-only actions refuse a contributor: group / move / ungroup, import, tag
  group & value management, owner & contributor management, feedback status & inbox →
  403 `curated_owner_only` (or `owner_only` for people management)
- [ ] Readers are refused all contributor actions (403 `curated_owner_only`); guests
  401
- [ ] An owner may edit and delete a contributor's items; a user who is both owner and
  contributor is treated as an owner (`roleInCommunity` returns `owner`)

### 77-4 — Reads
- [ ] `GET /concepts/root` and `/concepts/:id` return `addedByUsername` on questions
  (edge `created_by`) and answers (`added_by`) added by a contributor (not an owner);
  `GET /concepts/:id` also returns `currentAddedByUsername`, `communityRole` and
  `currentEdgeMine`. Owners' items carry no `addedByUsername`
- [ ] `GET /feedback/contributions?communityId=` (owners only; reader/guest → 403/401)
  lists questions and answers added by contributors, newest first, each with
  contributor, date and a card `nav`

### 77-5 — Interface
- [ ] The community header's overlay is **People** with Owners and Contributors
  sections; owners add/remove contributors by username; a contributor (non-owner) sees
  a **Leave** control with inline confirm
- [ ] Contributors see the Edit toggle; in Edit mode they get the add controls (new
  root question, new sub-question, add answer) and, on their own items only, the edit /
  delete / tag / raised-by controls; others' items render as in View mode; the
  RestructureBar, Import, Tags settings, Copy and Inbox are not shown to contributors
- [ ] Readers see "Added by <username>" on questions and answers added by a
  contributor (small grey metadata style), not on owners' items
- [ ] The owner Inbox has a **Contributions** view listing contributor additions with
  Open links
- [ ] `npm run build` passes; open communities are unchanged; all controls are
  `<button>`s / native checkboxes; inline styles with explicit `fontFamily`; no colored
  buttons, emoji or italics

---

## Guest deep links adopt the community + question-page Share

Scripted API coverage lives in `backend/guest-community-deeplink-test.js` (6 checks,
all passing), run against a backend on PORT 5058 and the shared dev database (it
builds a throwaway curated + open community, exercises guest / logged-in / missing-id
callers, then cleans up). Re-run: `PORT=5058 node src/server.js`, then
`node guest-community-deeplink-test.js`. (Port 5058 — not 5060/5061, which Node's
`fetch` refuses as SIP "bad ports".) No browser driver is installed locally, so the
in-browser click-through (step 3) is unverified here.

### A — Guest deep links pick up the question's community
- [ ] `GET /api/concepts/:id/community` (optionalAuth) returns `{ communityId }` for a
  guest and a logged-in user, matching the value the logged-in `createGraphTab` path
  reads (`SELECT community_id FROM concepts WHERE id = $1`)
- [ ] A missing concept id returns 404 for both guest and logged-in, the same as the
  other concept GETs; the literal `/:id/community` route does not shadow the `/:id`
  catch-all
- [ ] In `handleOpenConceptTab` the guest branch resolves the concept's community and
  sets `community_id` on the guest tab (null for a root tab or on fetch failure), so
  the existing `/concept` and `/link` deep-link "adopt community" lines fire for guests
- [ ] Browser (logged out), curated question three levels deep via
  `/concept/<id>?path=a,b,c`: the sidebar shows the community name, Root in the
  breadcrumb opens that community's root, and each middle breadcrumb link works
- [ ] `/link/:id` as a guest likewise selects the link's community

#### A2 — Old `/concept/:id?path=` links resolve after a move/import (placement lookup)
Scripted API coverage lives in `backend/placement-test.js` (38 checks, all passing),
which spawns its own backend on PORT 5097 and the shared dev database (it builds
throwaway users/communities/graphs, drives the real move-into-sibling,
group-under-new-parent and community import endpoints, then cleans up every row).
Re-run: `node placement-test.js` (it starts and stops its own server; 5097 must be
free). Endpoint timing on the largest local community (3,014 concepts, depth 5): ~4.6 ms.
- [ ] `GET /api/concepts/:id/placement?path=<ids>` (optionalAuth), registered after
  `/:id/community` and before the `/:id` catch-all, returns `{ path, status }` where
  `path` is an edge's `graph_path` (root-to-parent, never the question's own id)
- [ ] An unmoved question returns `exact` with the same path — a root question (empty
  path) and one three levels deep
- [ ] After a real `move-into-sibling`, the old path returns `moved` with the new path,
  and that path gives the question's answers and sub-questions (the old path's
  `currentEdgeId` is null — the bug the lookup repairs)
- [ ] Moving a goal **above** the question (not the question): the question's old link
  still resolves (`moved`)
- [ ] A root question grouped under a new parent (`group-under-new-parent`): its old
  link, which has no path, resolves (`moved`)
- [ ] A question moved by a re-import (`POST /communities/:id/import`): its old link resolves
- [ ] Open community, a question under several visible placements: an exact path stays
  `exact`; a wrong path picks the placement sharing the most ids; ties fall to the same
  direct parent, then the lowest edge id
- [ ] A soft-deleted question returns `removed` (at its exact path and after a goal above
  it was moved), and the returned path gives `currentEdgeDeleted: true`; deleted at one
  placement but visible at another returns `moved`
- [ ] A placement beneath a hidden ancestor is not chosen as `moved`
- [ ] A legally removed question returns 404; a placement under legal hold is never returned
- [ ] An unknown id and a non-numeric id return 404; junk in `path` (letters, negatives,
  200 entries) does not 500
- [ ] A guest and a logged-in user get the same answer
- [ ] In the `AppShell` `/concept/:id` deep-link branch, the placement is fetched first
  and `handleOpenConceptTab` is called with the returned path (the old path never reaches
  it when the server gives a better one); on any failure it falls back to the link's own
  path; a re-entrancy guard keeps one link from opening two tabs during the wait
- [ ] Browser (logged in), opening a `/concept/<id>?path=` link with no tab already open
  for that question: a reload shows the same question (the branch runs `navigate('/')`
  before `handleOpenConceptTab`, so the seed-history `?gtab=` survives)

### B — Share on a question page copies the question's link
- [ ] `CommunityHeaderControls` Share copies `${origin}/concept/<id>?path=<root-to-parent ids>`
  when given a question context (`shareConceptId` set), omitting `?path` when the path
  is empty; it copies `/c/:slug` on the community root page; the button title reflects
  which one it copies; the "Copied!" feedback and `execCommand` fallback are unchanged.
  (The live question-page Share is rendered by `Concept.jsx`'s own button, which
  already copies the `/concept/<id>?path=` deep link.)
- [ ] `npm run build` passes; the community root page Share still copies `/c/:slug`
  (no concept context passed to `CommunityHeaderControls`)

## Phase 78a — Change history (curated communities only)

Scripted API coverage lives in `backend/phase78a-test.js` (57 checks, all passing),
run against a backend on PORT 5078 and the shared dev database. It builds throwaway
curated + open communities, exercises every row of the spec's "Where changes happen"
table, verifies events in SQL, tests legal marking / restore / account-deletion and
the same-transaction rollback guarantee directly through `utils/changeHistory.js`,
replays a built community (and a copy of it) from its events alone, and runs several
imports (first / re-import / removal / unchanged, plus the fix-pass cases below).
Re-run: `PORT=5078 node src/server.js`, then `node phase78a-test.js`. No Safe Browsing
key locally, so URL checks fail open. Import timing on the real 3,012-question /
2,099-answer extractor file (measured once, before/after disabling the recorder):
recording off 50351 ms, on 50592 ms — 0.5% overhead. The Phase 73 (49/49), 74c
(39/39), 75a (8/8), 75b (22/22), 75c (30/30) and 77 (46/46) suites still pass after
the changes; `npm run build` passes.

### 78a-1 — Schema and baseline
- [ ] `npm run migrate` runs twice cleanly; the second run adds no `change_batches`
  / `change_events` rows (idempotent)
- [ ] `\d change_batches` — `id` SERIAL PK, `community_id` (FK communities CASCADE,
  NOT NULL), `user_id` (FK users SET NULL), `source` VARCHAR(20) CHECK
  (`user`/`import`/`baseline`/`copy`), `action` VARCHAR(40) NOT NULL, `import_run_id`
  (FK import_runs SET NULL), `created_at`; index `(community_id, created_at)`
- [ ] `\d change_events` — `id` BIGSERIAL PK, `batch_id` (FK change_batches CASCADE),
  `community_id` (FK communities CASCADE), `kind` VARCHAR(40) CHECK (the 12 kinds),
  `concept_id`/`edge_id`/`link_id` (no FK), `path` INTEGER[], `question_text` TEXT,
  `before`/`after` JSONB, `legal_removal_id` (FK legal_removals SET NULL),
  `created_at`; indexes `(community_id, created_at)`, `(edge_id)`, `(link_id)`,
  `(batch_id)`, GIN on `path`
- [ ] Baseline: for each curated community with ≥1 visible edge and no prior batch,
  one `baseline` batch (user NULL) with a `question_added` per visible edge, an
  `answer_added` per non-legal-held answer, and one `tag_definitions_changed` per tag
  group. The added events carry each item's **actual** tags and raised-by (and answer
  tags), never empty placeholders, plus `after.addedAt`. Verified by comparing baseline
  **contents** (not just counts) with live data for every curated community — question
  text, path, tags and raised-by; answer url, title, date and tags — **0 mismatches**
  (Review 72b 4q/1a, Soil Carbon 9/5, MechInterp 103/45, MechInterp Import Test
  3012/2099; 3012 questions and 2099 answers carry ≥1 tag). `change_events.path` =
  `graph_path || child_id` (root-to-this inclusive), differing from the house
  `graph_path` convention — commented at every write site. The local dev DB's faulty
  baseline was wiped (`DELETE FROM change_batches`) and rewritten by `npm run migrate`.

### 78a-2 — Recording (same transaction as the change, curated only)
- [ ] Create root / child → `question_added` (new items fold their tags and raised-by
  in, rule 7); re-adding a soft-deleted question → `question_restored` whose `after`
  carries the text, tags, raised-by and own answers (each with tags) it comes back with
- [ ] `group-under-new-parent` → `question_added` (or restored, with payload) for the
  new goal + one `question_moved` per selected question, one batch; a moved question
  with a subtree gives ONE event whose `before.affectedEdgeIds` lists its descendant
  edges, **excluding any already soft-deleted before the move** (the path rewrite still
  moves them)
- [ ] `move-into-sibling` → `question_moved` per selected; `ungroup` →
  `question_removed` (reason `ungrouped`) + `question_moved` per former child;
  `edges/:id/delete` → one `question_removed` (reason `deleted`) with the subtree's
  descendant edge ids and `affectedLinkCount` (already-deleted descendants excluded)
- [ ] Rename → one `question_reworded` per VISIBLE placement, all in one batch; the
  authoritative "before" name is read `FOR UPDATE` inside the transaction and
  `legal_hold` is rechecked there (fix #8)
- [ ] `web-links/add` and `web-links/copy` → `answer_added` (tags folded in);
  `web-links/:id/edit` → `answer_edited` with changed fields only — the before values
  are read `FOR UPDATE` inside the transaction, `legal_hold` is rechecked there, and
  fields the caller did not provide follow the locked row (fix #8); `web-links/remove`
  → `answer_removed`
- [ ] `tags/edges/:id/set` → `question_tags_changed`; `tags/links/:id/set` →
  `answer_tags_changed`; `tags/groups` create/edit, `values/:id/delete`,
  `groups/:id/delete` → `tag_definitions_changed` (community-level: concept/edge/path
  null; delete-group `after` null). The event's `before`/`after` include `appliesTo`
  and `multi`, so changing only those is recorded; `editGroup` reads the before
  definition inside the transaction (fix #9)
- [ ] `raised-by/edges/:id/set` → `raised_by_changed`
- [ ] No-ops write nothing (unchanged name, answer, tag set, raised-by list); a
  refused edit (reader/contributor 403, legal-held answer 403) writes nothing; a dry
  run writes nothing; open communities write nothing; a contributor's edits are
  recorded under the contributor's `user_id`
- [ ] Import (`communities/:id/import`) records one batch, `source = 'import'`,
  `import_run_id` set, covering added / restored (payload) / reworded (per placement,
  fix #5) / moved / removed (`import_removed`) / answer added / edited / removed / tag
  / raised-by changes; an unchanged re-import writes no batch (though the `import_runs`
  row is still written); each real import batch is linked to its `import_run_id`
- [ ] Import fix cases: a re-import that changes **only** an answer's tags →
  `answer_tags_changed`, not `answer_edited` (fix #2); an import that creates a tag
  group or adds a value → `tag_definitions_changed` per group created/extended (fix #3,
  rule 9); an import under a **different** `source.key` that matches questions already
  visible writes **no** `question_added`, recording any tag/raised-by change as its own
  event (fix #4, rule 8); an import move of a question with one visible and one
  already soft-deleted child lists only the visible child in `affectedEdgeIds` while
  still path-rewriting both (fix #7)
- [ ] `communityCopy.performCopy` seeds the copy with one `copy` baseline batch whose
  added events carry the copied tags and raised-by (and a `tag_definitions_changed` per
  group)
- [ ] Forcing an error while recording (e.g. an invalid `kind`) rolls the edit back —
  recording shares the change's transaction

### 78a-3 — Legal removal, export, replay
- [ ] `legalRemove` sets `legal_removal_id` on matching events (concept → its
  `concept_id`; edge → its `edge_id` or a `path` starting with the edge's full path;
  link → its `link_id`), only where currently NULL; `restoreRemoval` clears it and
  re-applies any other still-active removal that still covers those events (overlaps
  keep the surviving removal's mark)
- [ ] Account deletion leaves the history in place with `change_batches.user_id` NULL
- [ ] `GET /api/users/me/export` adds `contributions.change_batches` (community name,
  action, source, date, event count) for the user's own batches
- [ ] Replaying a community's events in order reproduces its live questions, places,
  answers, **tags and raised-by** — verified for a built community (with a delete +
  restore of a question with two tagged answers) and for a `copy` baseline

## Phase 78b — Lead owner

Scripted API coverage lives in `backend/phase78b-test.js` (47 checks, all passing),
run against a backend on PORT 5080 and the shared dev database. It builds throwaway
curated + open communities and users, exercises every lead rule and error code in
both modes, owner / lead / non-lead owner / reader / guest permissions, two
simultaneous transfers, the delete-account lead handoff, the sole-owner block, and
the creator-backfill behaviour across a real `migrate` (it shells out to
`node src/config/migrate.js` mid-test), then cleans up. Re-run:
`PORT=5080 node src/server.js`, then `node phase78b-test.js`.
The Phase 73 (49), 74c (39), 75a (8), 75b (22), 75c (30), 77 (46) and 78a (57) suites
still pass (their owner-insert test helpers now make the first owner the lead);
`npm run build` passes. No browser driver is available locally, so the People-overlay
UI (Lead label, Make lead, owner Leave, the lead's "Choose a new lead before leaving."
note) was verified by reading the component, not by driving a browser.

### 78b-1 — Schema and backfill
- [ ] `npm run migrate` runs twice cleanly; `\d community_owners` shows
  `is_lead BOOLEAN NOT NULL DEFAULT false` and the partial unique index
  `idx_community_owners_lead ON (community_id) WHERE is_lead`
- [ ] Every community that has owners has exactly one lead after migrate (verified: 5
  communities, 0 with ≠1 lead); the second migrate leaves the lead assignment
  byte-for-byte identical (idempotent). Backfill picks `communities.created_by` if
  still an owner, else the earliest owner by `created_at`, then `user_id`
- [ ] The creator-owner backfill only seeds a community that has NO owner rows (guarded
  by `NOT EXISTS`). Since production runs migrate on every deploy, it must never
  re-add a creator who transferred the lead and left, or who was removed by the new
  lead; a community with a `created_by` and no owners gets the creator as owner + lead.
  `backend/scripts/import-qx.js` inserts its owner row with `is_lead = true`

### 78b-2 — Rules and API (both modes)
- [ ] Creating a community (`POST /communities`) makes the creator the lead;
  `communityCopy.performCopy` makes the copier the lead
- [ ] `POST /:id/owners/remove`: last-owner rule checked FIRST (400 `last_owner`,
  even when the last owner is the lead removing themselves); a non-lead owner removing
  **another** owner → 403 `lead_only`; a non-lead owner removing **themselves** → 200;
  the lead removing themselves while others remain → 409 `lead_must_transfer`; the lead
  removing another owner → 200; non-owner → 403 `owner_only`; guest → 401; target not
  an owner → 404; missing `userId` → 400
- [ ] `POST /:id/owners/transfer-lead` (lead only): success moves `is_lead` to the
  target; non-lead owner → 403 `lead_only`; non-owner → 403 `owner_only`; guest → 401;
  target not an owner → 404 `not_owner`; target already the lead → 400 `already_lead`;
  missing `userId` → 400; missing community → 404
- [ ] Two simultaneous transfers (both from the lead, to different owners) leave
  exactly one lead — the owner-row `FOR UPDATE` lock plus the partial unique index
  guarantee it; exactly one of the two requests succeeds
- [ ] `GET /:slug` adds `isLead` to each owner in the roster (owner view only; the
  roster is not widened to readers or guests)

### 78b-3 — Account deletion and UI
- [ ] Deleting a lead's account (`POST /auth/delete-account`) while other owners remain
  passes the lead role to the earliest remaining owner in the same transaction; the
  sole-owner block for curated communities is unchanged (sole owner → 400, account
  kept)
- [ ] `CommunityHeaderControls` People overlay: "Lead" in plain grey after the lead's
  username; the lead sees **Make lead** (inline confirm) and **Remove** on other
  owners; a non-lead owner sees **Leave** (inline confirm) on their own row only; the
  lead's own row (while other owners exist) shows "Choose a new lead before leaving.";
  all controls are `<button>`s, no `window.confirm`/`alert`, inline styles with
  explicit `fontFamily`, no colored buttons / emoji / italics
- [ ] **Remove** on another owner asks first (January 1, 2027): one click or a double click
  sends nothing and shows "Remove as an owner?" with **Yes, remove** and **Cancel**;
  "Yes, remove" removes exactly that owner; a refusal by the server is shown; only one
  question is open at a time (Make lead or Remove); closing the overlay clears it
- [ ] At 1280 and 375 wide, a row with a 30-character username and an open question stays
  inside the overlay (the controls go to a second line); contributor rows too
- [ ] A double click or double tap anywhere on **Make lead** hands over nothing ("Yes" ignores
  the first half second); Make lead, then Yes at a normal pace, still works
- [ ] With 30 owners and contributors, at 1280, 375 and 320 wide: the overlay stays inside the
  screen and scrolls, **Close** can be reached, nothing sticks out sideways; with few people
  there is no scroll bar. In a narrow window with a scroll bar, a double click on **Remove**
  removes nobody ("Cancel" stays on the right)

## Phase 79a — The weekly "What changed" page (curated communities only)

Scripted coverage lives in `backend/phase79a-test.js` (42 checks, all passing),
run against a backend on PORT 5082 and the shared dev database. It builds throwaway
curated/open communities with backdated `change_events` (made through the real
controllers, then each batch backdated to its week) and asserts digests both through
the shared engine (`changeDigest.buildDigest`) and through
`GET /api/communities/:slug/changes`. Re-run: `PORT=5082 node src/server.js`, then
`node phase79a-test.js`. The engine replay is the same function
`phase78a-test.js` now uses for its replay check (one replay implementation). The
Phase 73 (49), 74c (39), 75a (8), 75b (22), 75c (30), 77 (46), 78a (57) and 78b (47)
suites still pass; `npm run build` passes. A local demo,
`backend/phase79a-demo.js --owner <username>` (`--remove` to delete; refuses unless
DB_HOST is local), creates a "Changes Demo" community showing every part of the page.
No browser driver is available locally, so `CommunityChanges.jsx` and the Root
"Last updated · What changed" line were verified by `npm run build` and by exercising
the endpoint they render — not by driving a browser.

### 79a-1 — The engine (`backend/src/utils/changeDigest.js`)
- [ ] `buildDigest(client, { communityId, from, to })` works for any period (a week, a
  single day, or a single batch) — nothing assumes seven days; verified for a day
- [ ] It replays `change_events` into a state just before `from` and just before `to`
  and diffs them, so net changes resolve: a question added then removed in the week is
  absent; a question moved and moved back is not a "move"; a question reworded twice
  shows only the final wording
- [ ] A move is detected by comparing the question's PARENT EDGE ID in the two states,
  not its path — so moving a question with several levels beneath it is exactly one
  move (not one per descendant); grouping two parents-with-children is two moves plus
  one new question; ungrouping lists only the former direct children. The old goal's
  name and "a goal since removed" come from the old parent's edge id, so a goal that
  was itself moved later still shows its name. Path comparisons never mix a past
  state's paths with live paths (newGoals and firstAnswers each use one state's paths)
- [ ] `sinceRemoved` also counts an answer added with a new question and later removed
  while the question stayed (the question still shows, without that answer); each
  `edits.editedAnswers` entry carries its `linkId`
- [ ] `baseline` and `copy` batches are the starting point, never changes: baseline
  questions are not counted as added; a `copy` batch created within a week contributes
  no additions; a week that starts before the baseline has no changes
- [ ] Every output is joined to the live tables: a question whose edge is now deleted,
  hidden, or legally held (itself or an ancestor), or an answer now gone or legally
  held, never appears in ANY week (including past weeks); what was dropped is counted
  as `sinceRemoved`. Legally-held events are still replayed but their text is never
  emitted (searching the raw JSON finds none of it). No usernames, user ids or batch
  ids anywhere in the response
- [ ] Papers = distinct trimmed URLs new to the community, split into recent
  (published within 60 days before `from`, or later), older, and undated (shown only
  when present); `RECENT_DAYS = 60` is one constant
- [ ] Highlights by rule, each traceable to the graph: **Most new work** descends
  while one child goal holds ≥ 60% of the additions, then lists the stop node's child
  goals (≥ 2 each), at most 3 with a "more" count (both the step-down and the limit
  are tested); **Disagreements** = new answers tagged with a value "Dispute"
  (case-insensitive, any group); **Open questions with a first answer** = questions
  open at the start and answered at the end, deepest-per-path; **New goals** = added
  questions with visible sub-questions at the end
- [ ] Cached in memory keyed by community, period, highest event id, legal-marked
  count, and the current minute (≤ 200 entries). Timing on MechInterp Import Test
  (5,116 events): ~171 ms uncached, ~3 ms cached

### 79a-2 — API (`GET /api/communities/:slug/changes`, optionalAuth)
- [ ] Registered before `/:slug`; returns `{ community, week, weekEnd, isCurrentWeek,
  previousWeek, nextWeek, lastChangedAt, historyStartedOn, digest }`
- [ ] No `week` → the most recent week with changes; a community with no changes →
  `week: null`; `previousWeek`/`nextWeek` are the nearest weeks with changes (UTC
  Mondays) or null; weeks run Monday 00:00 UTC to the next Monday (an event at
  23:59:59.999 Sunday falls in the earlier week; one at Monday 00:00:00 in the new one)
- [ ] 400 `invalid_week` (not a date, not a Monday, or in the future); 404 unknown
  slug; 404 `curated_only` for an open community; a valid week with no changes → 200
  with empty lists; guests can read it
- [ ] `lastChangedAt` is the newest non-baseline/copy batch; `GET /api/communities/:slug`
  also returns `last_changed_at` for curated communities

### 79a-3 — Page (`frontend/src/pages/CommunityChanges.jsx`)
- [ ] Mounted in `AppShell.jsx` for `^/c/[^/]+/changes(/\d{4}-\d{2}-\d{2})?$`, full
  width, no sidebar; does not collide with the `/c/:slug`, `/concept/:id` or `/link/:id`
  deep links (`npm run build` passes; the deep-link regexes are single-segment)
- [ ] Back link, "What changed" + dates ("so far" for the current week), Earlier/Later
  week buttons (hidden when null), one-sentence counts, "At a glance" (omitted when all
  highlights empty), "All changes" grouped by current parent goal (8-item and 40-group
  "Show all" buttons), "Edits to the graph" (collapsed when > 10 rows), the
  `sinceRemoved` and history-start notes; question links are
  `/concept/:id?path=<root-to-parent ids>` (same tab), paper links open in a new tab
  with `rel="noopener noreferrer"`; groups/items have stable `#goal-<edgeId>` /
  `#q-<edgeId>` ids and the page scrolls to the URL hash on load; stale navigation
  fetches are guarded by a request-generation ref. Only "At a glance" links scroll
  within the page (expanding any "Show all N"/"Show all N goals" first, same for a
  `#q-`/`#goal-` hash on load, and leaving Ctrl/Cmd/Shift/middle clicks to open a new
  tab); links in "All changes" and "Edits to the graph" always open the question in
  Orca. On the changes page AppShell's two `replaceState`/`buildGraphTabUrl` effects
  do not run (the address keeps its path and `#hash` and gains no `?gtab`), and run
  again when the user moves to a graph view. Font is `"EB Garamond", Georgia, serif`;
  counts read "No new papers, N new questions." / "2 recent papers added" (not
  "(2 recent)"); "under [parent goal]" in a group heading is regular weight
- [ ] `Root.jsx` shows "Last updated <date> · What changed" under the title for curated
  communities (hidden when `last_changed_at` is null); Georgia stack, inline styles,
  underlined links, plain grey chips, `<button>` controls, no colored buttons/emoji/
  italics

## Phase 80a — Following curated communities and questions (storage, API, UI)

Scripted API coverage lives in `backend/phase80a-test.js` (35 checks, all passing),
run against a backend on PORT 5083 and the shared dev database. It builds throwaway
users/communities, exercises the `/api/follows` endpoints and every error code, moves
and soft-deletes/restores a followed question, and verifies via SQL, then cleans up.
80a sends nothing (that is 80b). No browser driver is available locally, so the UI
checks below are verified by `npm run build` and code inspection only. Re-run:
`PORT=5083 node src/server.js` then `node phase80a-test.js`.

### 80a-1 — Schema
- [ ] `npm run migrate` runs twice cleanly; `\d update_follows` shows `id`, `user_id`
  (FK users CASCADE), `community_id` (FK communities CASCADE), `edge_id` (FK edges
  CASCADE, nullable), `frequency` VARCHAR(10) CHECK (`every`/`daily`/`weekly`),
  `sent_through` TIMESTAMPTZ default now(), `created_at`; partial unique indexes
  `idx_update_follows_community` (`user_id, community_id` WHERE `edge_id IS NULL`) and
  `idx_update_follows_edge` (`user_id, edge_id` WHERE `edge_id IS NOT NULL`), plus the
  `idx_update_follows_community_id` index. (No `subscription` naming — that is retired
  combo code.)

### 80a-2 — API (`/api/follows`, logged-in; curated only)
- [ ] `POST /` creates a follow for exactly one target — a community (`communityId`) or
  a question (`edgeId`); neither or both → 400 `invalid_target`; a bad `frequency` → 400
  `invalid_frequency`; an unknown community or edge → 404; an open community → 403
  `curated_only`; a not-visible edge (hidden/deleted/legal-held anywhere on its path) →
  404; a user with `email_verified_at` null → 403 `email_unverified`; the 201st distinct
  follow → 409 `too_many` (cap 200)
- [ ] Re-posting the same target updates the frequency in place and leaves `sent_through`
  unchanged (so 80b never re-sends history)
- [ ] `GET /status?communityId=` / `?edgeId=` returns `{ follow, community }` for the
  requester (the edge follow and the whole-community follow separately); an unfollowed
  target returns `follow: null`
- [ ] `GET /` lists the user's own follows, communities first then questions, each with
  `communityName`/`communitySlug` and, for a question, `questionText`/`conceptId`/`path`
  and `available`; a removed followed question is listed with `available: false` and
  `questionText: null`, and becomes available again (with its text) after the question is
  restored
- [ ] A follow survives moving its question: the follow stores the edge id, so after a
  Phase 73 group/move the same follow still resolves (new `path`)
- [ ] `POST /:id/remove` removes the user's own follow (404 if it is not theirs or is
  already gone); `POST /remove-all` clears all of the user's follows; `/status` and
  `/remove-all` are registered before `/:id/remove`
- [ ] A user never sees or removes another user's follow; guests get 401 on every route
- [ ] Deleting the account removes the user's follows (CASCADE); `GET /users/me/export`
  includes an `email_updates` array (target community/question, frequency, created_at)

### 80a-3 — Interface (build + inspection; no browser driver)
- [ ] A shared `FollowButton.jsx` renders an "Email updates" button that, for logged-in
  users, loads `/status` on mount (guests make no request; a failed/stale status never
  breaks the page), opens a panel offering the three frequencies and "Stop these emails",
  closes on Escape/click-outside, fits phone width, and shows an `email_unverified`
  message when the account's email is unverified; guests are sent to login via
  `onRequestLogin`
- [ ] It is mounted (curated only) in `CommunityHeaderControls.jsx` (community level, on
  the community root page), on each question page in `Concept.jsx` (question/edge level),
  and in `CommunityChanges.jsx` next to the week nav; `onRequestLogin` is threaded from
  AppShell to `CommunityChanges`
- [ ] `ProfilePage.jsx` has an "Email updates" section listing the user's follows with
  per-follow frequency buttons, "Stop", and "Stop all email updates"; community entries
  link to `/c/:slug`, available questions to `/concept/:id?path=…`, unavailable ones read
  "A question that is no longer available"; empty state explains how to follow
- [ ] `npm run build` passes; inline styles with explicit `fontFamily`; no colored
  buttons, emoji, italics, or `window.confirm`/`alert`; all controls are `<button>`s;
  open communities show no follow controls

## Phase 80a fix pass — email verification and FollowButton polish

Scripted coverage is folded into `backend/phase80a-test.js` (48 checks, all passing),
run against a backend on PORT 5083. The UI items are verified by `npm run build` and
code inspection — no browser driver is available locally.

### Backend
- [ ] `PATCH /users/me`: the same address in a different case changes nothing (stays
  verified, no new token); a real change clears `email_verified_at`, mints a fresh
  64-char 24-hour token, sends the verification email, and returns `emailVerified:false`;
  an address already used by another account → 409 "An account with this email already
  exists"
- [ ] `POST /users/me/send-verification` (authenticated): mints a fresh token for the
  current address; 400 `already_verified` when the address is already verified; 502
  `send_failed` when the email cannot be sent; limited to 5 an hour per user (6th → 429)
- [ ] `GET /users/:id/profile` returns `emailVerified` only to the account's own user —
  a reader and a guest get no such field
- [ ] Data export: a followed question's `question_text` is null when the question is
  not visible now (same `isEdgeVisible` rule as the follows list)
- [ ] `utils/email.js`: the three send functions check the `{ error }` that
  `resend.emails.send` returns and report `success:false` on it; with no API key and
  `NODE_ENV` not production, `sendVerificationEmail` prints the verification link to the
  server console

### Interface (build + inspection)
- [ ] `FollowButton.jsx`: the open panel stays fully inside the window (≥ 8px from both
  edges) wherever the button sits, recalculated on resize; the button accepts a
  `buttonStyle` override so it matches the height of the buttons beside it (the question
  page passes `padding: 8px 16px` to match Share); under the `email_unverified` message a
  "Send verification email" button calls `POST /users/me/send-verification`
- [ ] `Concept.jsx` passes the community name to the question-page `FollowButton`
- [ ] `ProfilePage.jsx`: when the follows list fails to load it says "Could not load your
  email updates." (not the empty-state text); the email row shows "Not verified" and a
  "Send verification email" button when the own account is unverified, then "We sent a
  link to [address]. It works for 24 hours." (also shown right after changing the address)
- [ ] `VerifyEmailPage.jsx`: the failure screen reads "Log in and open your profile page
  to get a new link." (replacing the "coming soon" line)
- [ ] `phase79a-demo.js` sets the demo owner's `email_verified_at` if it is null (so the
  Email updates button works for them locally)

## Phase 80 sign-up hardening — the ORCID registration ticket

Scripted coverage lives in `backend/phase80-signup-test.js` (10 checks, all passing),
run against a backend on PORT 5084. Registration never trusts an ORCID iD or verified
email from the request body.

- [ ] `beginOrcidRegistration` returns a signed `registrationTicket` (and still the iD,
  name and emails). The ticket holds the ORCID iD and verified emails ORCID returned,
  valid 1 hour, signed with a key derived from `JWT_SECRET` via the label
  `orca-registration-v1` (`utils/registrationTicket.js`), so it is not a JWT and cannot
  be accepted as a login token
- [ ] `registerWithOrcid` requires the ticket and takes the ORCID iD and verified emails
  only from it; a `orcidId`/`verifiedEmailsFromOrcid` in the body is ignored; a missing,
  altered or expired ticket → 400 `registration_expired`
- [ ] An email in the ticket's verified list marks the new account verified; an email
  listed only in the body is not
- [ ] The ticket does not verify under `JWT_SECRET` and is rejected as a bearer token on
  `GET /auth/me`
- [ ] Frontend: `OrcidCallback` carries the ticket through `sessionStorage`;
  `LoginModal` sends it on the sign-up request and, on `registration_expired`, returns to
  step 1 with "Your ORCID connection expired. Please connect your ORCID iD again."; the
  dev-only "Skip ORCID" path mints a ticket from `POST /auth/orcid/dev-begin-registration`
  (404 in production); `npm run build` passes

## Security sweep hardening (December 2026)

Scripted coverage lives in `backend/phase-security-test.js` (71 checks, all passing),
which drives the controllers directly against the local database (so the test process
can act as admin) and spawns a server on PORT 5099 for the HTTP checks. It creates
throwaway users/communities and cleans them up. Re-run: `node phase-security-test.js`
(it starts its own server). The phase 77, 78a, 78b, 79a, 80a and sign-up suites and
`npm run build` still pass.

### Legal removals reach every read surface
- [ ] Admin `legalRemove` of a **concept** also hides and holds every edge where the
  concept is the child, so the question drops out of search, the root list, children,
  graph view, placements and copy at once; `migrate.js` carries an idempotent backfill
  that applies the same to concepts already held (runs twice cleanly, no-op the second
  time)
- [ ] A legally-removed question returns 404 on `GET /concepts/:id`, reads as "Removed
  question" from `GET /concepts/names/batch`, and is absent from `/concepts/:id/parents`
  (including as a parent of a visible child), `/concepts/:id/bridges`, `/concepts/:id/subtree`,
  `/concepts/batch-children-for-diff`, `/concepts/search`, `/concepts/graph`,
  `/feedback/edge/:edgeId`, combos, tunnels and the data export — checked as guest,
  reader and owner. An owner-soft-deleted (not legally held) question still reads, so
  breadcrumbs and restore flows are unchanged
- [ ] A legally-removed **link** is absent from `/votes/web-links/by-url`,
  `/votes/web-links/votes/me`, `/votes/me/all`, `/votes/web-links/:edgeId`,
  `/votes/web-links/:linkId/location`, combo links and the export
- [ ] A new placement of a held question is refused (409 `legal_hold`) in create-root,
  create-child and import; copy never carries held content
- [ ] Restore clears the hold and unhides, but leaves an edge hidden when it is
  soft-deleted or at the flag threshold, and leaves it held when another active removal
  still covers it (concept + edge overlap); the change-history mark is cleared and any
  other still-active removal re-applied

### Safer defaults
- [ ] The dev ORCID routes and the skipped ORCID existence check are enabled only when
  `ENABLE_DEV_AUTH=true` AND `NODE_ENV` is not `production` (404 otherwise, including a
  misconfigured production); `.env.example` documents the flag and `.env` is never
  committed
- [ ] Login runs a bcrypt compare against a fixed hash when the account does not exist,
  so a missing user is not measurably faster than a wrong password; both return 401
- [ ] `renderTemplate` HTML-escapes every interpolated value; the three existing email
  links still resolve (escaped `&` entities in an href)

### Limits, fetching, headers
- [ ] In-memory per-IP limiters return 429 with a plain sentence: search 120/min, graph
  and subtree 60/min each, the two legal forms 10/hour, begin-registration and
  register-with-orcid 30/hour; copy dry runs are limited to 30/hour per user (real
  copies keep their own 10/day limit); the frontend surfaces 429s without forcing a
  logout
- [ ] `ogTitleFetcher` follows redirects by hand (max 5), validates every resolved
  address and pins the connection to it (so a second lookup cannot swap the IP), keeps
  TLS host-name validation, and blocks private/loopback/link-local, IPv4-mapped IPv6,
  100.64.0.0/10, multicast and reserved ranges; a URL resolving to or redirecting to a
  private address returns null
- [ ] `helmet` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`, HSTS in production only, and no
  `X-Powered-By`; the CSP carries only `frame-ancestors 'none'`, `object-src 'none'`
  and `base-uri 'self'` (no script/style/default-src directives)
- [ ] `PATCH /api/users/me` draws on the same 5/hour/user budget as
  `POST /me/send-verification` when the email actually changes; saving the same address
  (any case) does not count

### Fix pass (December 2026)
- [ ] `ogTitleFetcher` answers the Node-20 lookup hook in both forms (an array for
  `{ all: true }`, otherwise `(address, family)`), so a local test server returns its
  `<title>` and a redirect is followed to a page; an 8s overall deadline (redirects
  included) stops a slow redirect chain even though each hop stays under the per-hop
  timeout. The local loopback address is reachable only through the test-only
  `allowAddress` argument — the same URL without it returns null (no env/default bypass)
- [ ] `helmet` is pinned to `^8.3.1` (v9 requires Node 22) and emits the same headers
- [ ] Moderation: `GET /moderation/hidden/:parentId` excludes legally-held edges and
  concepts; voting on, commenting on, reading comments for, or unhiding a legally-held
  edge is refused (404/403)
- [ ] One shared `namesForIds` helper ("Removed question" for suppressed ids) resolves
  every parent/path name returned to a non-admin: concepts (`nestedLocations`, search
  placement ancestor names, `names/batch`), votes (`by-url`, `votes/me`, `me/all`,
  `/saved`), combos, tunnels, and the data export
- [ ] A removed question with a VISIBLE sub-question (link, vote, feedback) and a second
  deeper placement: the removed text appears in NO response of any legal/moderation read
  route for a guest, reader, voter or owner; the sub-question stays reachable; a restore
  brings the text back
- [ ] Feedback snapshots on the card, the page panel and the owners' inbox show "Removed
  question" / "Removed" for a removed question or a removed link — the stored snapshot is
  unchanged, so a restore brings the real text back
- [ ] The "What changed" digest and the follows list resolve names only from edges that
  are visible with every ancestor visible, so a removed question — or a visible
  sub-question under a removed goal — never surfaces its text there

## Phase 80b — Email updates (digests, the email, the sender, unsubscribe)

Scripted coverage lives in `backend/phase80b-test.js` (111 checks, all passing). It
NEVER sends a real email: every send goes through an injected stub (with Resend-style
idempotency dedup) or preview mode. It builds throwaway users/communities on the dev
database, hand-authors change history where a precise move is needed, drives the real
sender with an injected clock, and verifies via SQL and against `buildUpdateEmail`
directly, then cleans up. It spawns its own server on PORT 5085 for the HTTP checks
(the stop routes + a login-rejection check). Re-run: `node phase80b-test.js`. The
phase 80a (48), 77 (46), 78a (57), 78b (47), 79a (42), sign-up (10) and security (71)
suites and `npm run build` in `frontend/` still pass.

A local demo, `backend/phase80b-demo.js` (refuses to run unless DB_HOST is local),
uses the "Changes Demo" community to write four example emails to
`backend/email-preview/` as `.html`/`.txt` (a weekly community email covering one
normal week, a single-question email, one with two communities, and one cut off for
length that shows some complete goals before the "N more changes" line) and restores
bob's follows exactly. No browser driver is available locally, so
`EmailUpdatesStopPage.jsx` and the no-sideways-scroll-at-375px layout were verified by
`npm run build`, by reading the rendered HTML, and by exercising the stop routes —
not by driving a browser.

Fix pass (after the first build): (1) the "All changes"/text lists are assembled by
concatenation, never `String.replace(ph, userText)`, so `$&`/`$$`/`$'`/`` $` ``/`$L_0$`
in titles survive; (2) the HTML follows `docs/mockups/update-email.html` (fluid
width:100% max-width:600px table, viewport meta, wrapping long text, comment on its own
line with the paper/publisher/date below, "N new items", footer below the panel,
per-section titles); (3) a merged section builds ONE digest over the earliest `from` to
the latest `to` of its covered follows (no changes lost between two start dates); (4)
the 85 KB cap holds for the WHOLE email — Edits show at most 10 of each kind then "and
N more …", later sections shrink to a title+summary+link, then "and N more followed
questions"; (5) a digest/email build error records a `failed` row (same one-hour wait
and 5-try give-up as a failed send), checked before any digest is built; (6) a section
spanning more than one week links highlights to each question's own page and its button
to `/c/<slug>/changes` ("See what changed on Orca"); (7) the stop page says "You have
already stopped these emails." with no button when nothing remains; (8) a stale comment
naming the wrong folder for `CommunityChanges.jsx` was corrected.

Second fix pass: (a) many-section emails now work — `buildUpdateEmail` first computes
`showCount` (the most leading sections whose minimal forms fit with the chrome, the
inter-panel gaps and the tail line), then shows those in full/minimal and ends with "and
N more followed questions" for the rest; the "All changes" budget reserves
AC_MIN_RESERVE for its own "more" line so a section cannot overshoot and push out later
ones. Verified at 30/50/80/200 sections (all under 85 KB; shown + tail = total; all 30
shown; >50 shown at 80 and 200). (b) With more than 5 sections the footer collapses to
one "You asked for email updates about N questions and communities on Orca." line.
(c) ~16px of page background separates the panels and precedes the tail line.
(d) In the sender, each user's whole turn is wrapped so an error in `isEdgeVisible`, the
retry-row query or `advanceFollows` is logged, recorded as that user's `failed` row, and
the run continues with the next user.

### 80b-1 — Schema and settings
- [ ] `npm run migrate` runs twice cleanly; `\d update_emails` shows `id`, `user_id`
  (FK users CASCADE), `follow_ids INTEGER[]`, `period_from`/`period_to` TIMESTAMPTZ,
  `status` CHECK (`sent`/`failed`), `error`, `provider_id`, `created_at`; indexes on
  `(user_id, created_at)` and `(status, created_at)`
- [ ] `.env.example` documents `UPDATE_EMAILS_ENABLED=false`, `UPDATE_EMAILS_PER_DAY=80`
  and `UPDATE_EMAIL_PREVIEW_DIR=`; `.gitignore` excludes `backend/email-preview/`
- [ ] `server.js` starts the sender ONLY when `UPDATE_EMAILS_ENABLED` is exactly
  `"true"`, and stops its timer on shutdown

### 80b-2 — Scoped digest (`changeDigest.buildDigest` gains `scopeEdgeId`)
- [ ] With no `scopeEdgeId` the result is identical to before (a `scopeEdgeId: null`
  call equals the no-arg call; the Phase 79a suite passes unedited)
- [ ] Scoped to a question: additions/rewordings/edited answers beneath it (live path)
  are kept; a move counts when its OLD or its NEW place is at/beneath the scope; a move
  entirely outside the scope is excluded; removals counted when at/beneath the scope at
  the start; "most new work" starts at the scope; "new to the community" for papers
  stays community-wide; a scope not visible now → empty digest

### 80b-3 — The email (`utils/updateEmail.js`, pure)
- [ ] `countsSentence` is worded exactly as `CommunityChanges.jsx` (verified against the
  Phase 79 examples: "8 papers added (6 recent, 2 older), bringing 28 new questions.",
  "No new papers, 5 new questions.", "2 recent papers added.")
- [ ] Every piece of graph text is escaped (`<script>` → `&lt;script&gt;`, `&` →
  `&amp;`, quotes); a `javascript:` URL is shown as text, not a link; an `https:` URL is
  a link; the subject has line breaks removed
- [ ] Replacement specials survive: `$&`, `$$`, `$'`, `` $` `` and `$L_0$` in a title,
  question, comment and paper title appear verbatim in both the HTML and the plain text
  (assembled by concatenation, never `String.replace` with user text); no `@@`
  placeholder is ever left behind
- [ ] Subject forms: one section "[name]: N new papers, M new questions" (zero parts
  dropped; "[name]: K edits" with neither); several "Updates in N communities" or
  "Updates to N questions"; names over 60 chars shortened at a word
- [ ] Size: the WHOLE HTML stays under 85 KB (bytes). "All changes" stops after a
  complete question with "N more changes under M goals" (N exact); "Edits to the graph"
  shows at most 10 of each kind then "and N more moved/reworded questions / edited
  answers"; with many sections the later ones shrink to a title+summary+link, and if
  even those do not fit, "and N more followed questions" (counts exact)

### 80b-4 — Due rules and the sender (`utils/updateSender.js`; time is an argument)
- [ ] Weekly/daily: not due 1 min before the 13:00-UTC trigger, due 1 min after, `to`
  is the period Monday/day; not due again once `sent_through` has passed it
- [ ] Every change: due when the newest batch is > 30 min old or the oldest > 3 h; `to`
  is 1 ms after the newest batch older than 10 min — never "now", so an import that
  commits late is not skipped
- [ ] A whole-community follow covers its due questions (one email, one section, both
  advance); nested question follows merge into the ancestor's section
- [ ] A merge keeps the earliest start: a question followed earlier and its community
  (or a nesting ancestor) followed later produce ONE weekly email whose digest and dates
  begin at the earliest `from`, so a change made between the two starts is included
- [ ] Tag-only changes send nothing, but `sent_through` still moves on
- [ ] The daily limit stops the run and leaves the rest due, longest-waiting first
- [ ] A failed send records a `failed` row and does not advance; it does not retry
  within the hour, retries after it, and gives up (advancing) after 5 failures for the
  same period. A digest/email BUILD error does the same — recorded as a `failed` row
  (the retry gate is keyed on the user's earliest `from`/latest `to` and checked before
  any digest is built), and one user's failure never stops the others
- [ ] A crash after sending does not send twice (same idempotency key on the rebuild)
- [ ] Two concurrent runs send once (Postgres advisory lock)
- [ ] Unverified and deleted users get nothing; deletion CASCADEs follows and the send
  log; a legally removed question never appears in a digest

### 80b-5 — Unsubscribe (token + routes + page)
- [ ] The token is `v1.<ids>.<HMAC>` signed with a key derived from `JWT_SECRET` (label
  `orca-email-stop-v1`), not a JWT: an altered signature or body is refused, a login JWT
  is not a valid stop token, and the stop token is rejected as a login (401/403)
- [ ] `GET /api/follows/stop` redirects to the page and `GET /api/follows/stop-info`
  lists what would stop — both change nothing; `POST /api/follows/stop` works logged out
  and a second time (200, removed 0); a bad token → 400 `invalid_token`; the three
  routes are registered before `/:id/remove` and need no login
- [ ] Every email carries `List-Unsubscribe` and `List-Unsubscribe-Post` headers
- [ ] `/email-updates/stop` is a standalone logged-out page; opening it changes nothing
  until its button is clicked; a valid link whose follows are already gone shows "You
  have already stopped these emails." with no button

### 80b-6 — Privacy
- [ ] The data export adds `email_updates_sent` (period, status, provider id, date; no
  message bodies); account deletion removes `update_emails` (CASCADE)

### 80b-7 — Layout and period-spanning links (`updateEmail.js`, `EmailUpdatesStopPage.jsx`)
- [ ] The email matches `docs/mockups/update-email.html`: a fluid `width:100%`
  `max-width:600px` table with the viewport meta tag (no sideways scroll at 375px),
  long unbroken text wraps, an answer's comment is on its own line with the paper title,
  publisher and date on the line below, "Most new work" reads "N new items" (singular
  "1 new item"), the footer (why you get this, stop, change how often) sits below the
  white panel, and each section starts with its own title, dates and summary
- [ ] A single-week section links highlights to `/c/<slug>/changes/<Monday>#q-/#goal-`
  and its button reads "See this week on Orca"; a section spanning more than one week
  links highlights to each question's own `/concept/:id?path=` page and its button and
  "see them all" to `/c/<slug>/changes` reading "See what changed on Orca"

## Phone layout (viewport ≤ 700px)

Frontend only (no backend/API/database change). A `useIsPhone` hook
(`frontend/src/utils/useIsPhone.js`) gates every phone style; it reads
`window.matchMedia('(max-width: 700px)')` synchronously on first render (no flash of
the desktop layout), updates on change, and cleans up its listener. Verified by
`npm run build` (zero errors). Checked in a browser on December 26, 2026 at 375x812
(logged in and as a guest), 900x800 and 1280x800 (logged in).

### Hook
- [ ] `useIsPhone` returns true at ≤ 700px and false above, updates when the viewport
  crosses 700px, and the media-query listener is removed on unmount; the first render
  already reflects the current width

### AppShell — header, menu drawer, sidebar
- [ ] At ≤ 700px the header shows only "orca" and a "Menu" button on one line; the nav
  links, username and account dropdown are not in the header. A guest (not outreach
  mode) also sees "Log in" beside Menu. In outreach mode Menu shows but Log in does not
- [ ] The desktop sidebar and the collapsed-sidebar strip are not rendered at ≤ 700px;
  the desktop `sidebarCollapsed` state is untouched (unchanged above 700px)
- [ ] Menu opens a left-anchored, full-height drawer (width `min(320px, 86vw)`) that
  scrolls as one column with `overscrollBehavior: contain` and a dimmed backdrop,
  rendered outside `<header>` with a zIndex above the graph overlay (backdrop 10060,
  panel 10061 > 10050)
- [ ] Drawer contents in order: (a) on the graph layout only — Communities button, the
  tabs and groups, and "+ New graph"; (b) the same page links as the desktop header,
  with the active one marked; (c) account — username (opens the profile), Log out, Log
  out everywhere, Delete account, or Log in / Sign up for guests
- [ ] On info, legal, contact, question-extraction and "What changed" pages the drawer
  shows only (b) and (c); in outreach mode only (b), without Legal (as on desktop)
- [ ] The tab list in the drawer renders WITHOUT the drag-and-drop wrappers (so touch
  scrolling works), reusing the existing item/group renderers; rows are ≥ 44px tall,
  including the tab close buttons' tap area
- [ ] The drawer closes after choosing a tab, the Communities button, + New graph, a
  page link, or an account action, and on Escape, a backdrop tap, the Close button, a
  route change, or the window growing past 700px; expanding a group, or closing a tab
  with its ✕, keeps it open
- [ ] Menu has `aria-expanded`; focus moves into the drawer on open and back to the
  Menu button on close
- [ ] Scrolling the drawer does not let tab rows paint over the sticky "Menu / Close"
  bar (drawerHeader has `zIndex: 1`, above the `position: relative` rows)
- [ ] Each drawer tab row's close (✕) button is a ≥ 44×44px centered tap target, and
  the row height stays about the same (the row's vertical padding is trimmed on a
  phone); the desktop sidebar close button is unchanged
- [ ] All widths: choosing a graph tab or situation tab, or clicking "+ New graph"
  (sidebar or drawer), closes any open Communities, Votes, Graph or feedback Inbox
  overlay so the chosen tab shows; the Inbox closes via `handleCloseInbox` so its count
  refreshes. The overlays are NOT closed when a tab is closed with its ✕, when a group
  is expanded, or on app-driven tab changes (loading, deep links, back/forward); the
  helper is not an effect on `activeTab`
- [ ] Crossing 700px does not remount the content area (Root and Concept tabs keep
  their state) — the content-area `<div>` stays at the same position among the
  `mainLayout` children in both layouts

### Breadcrumb
- [ ] At ≤ 700px the current question is omitted (the title sits below). With two or
  more ancestors it shows Root / … / immediate parent, where "…" is a `<button>`
  (aria-label "Show full path") that expands to every ancestor; the expansion resets to
  short when the path changes. With zero or one ancestor it shows what exists with no
  trailing separator. Each crumb keeps its existing click target (the indexes passed to
  `onBreadcrumbClick` are unchanged). Above 700px the breadcrumb is unchanged

### Concept / Root / SearchField
- [ ] Concept at ≤ 700px: title 24px (also the edit-mode input), headerBar padding
  `10px 16px`, main padding `20px 16px 120px` (the larger bottom padding while the
  restructure bar is open is kept). All widths: `breadcrumbWithBack` has flex-basis
  320px (100% on a phone), so the header buttons wrap below the path instead of
  squeezing it
- [ ] Root at ≤ 700px: main padding `20px 16px 120px`, keeping any larger bottom
  padding already applied
- [ ] SearchField at ≤ 700px: bottom 16px, input padding `11px 16px`, font size 16px
  (so iOS does not zoom in on focus), dropdown `maxHeight: 40vh`

### GraphViewOverlay
- [ ] At ≤ 700px the counts sit on their own line under the question, aligned with its
  text, and wrap; the question uses the full remaining width. The per-level indent is
  reduced from ~35px to ~14px (answers included) and the treeCard padding to 12px. The
  Back bar stays visible while scrolling (sticky, top 0, solid background), in the
  loading state too

### CommunityHeaderControls / RaisedByLine (all widths)
- [ ] `CommunityHeaderControls` button row wraps (`flexWrap: wrap`) at every width
- [ ] `RaisedByLine` paper-title button is left-aligned (`textAlign: left`), so long
  titles that wrap read from the left

### Not in scope / unchanged
- [ ] No phone layout added for VotesOverlay, RestructureBar, the nest bar, or the
  import / tag / people / feedback panels; above 700px nothing changes except the two
  all-widths tweaks (CommunityHeaderControls, RaisedByLine) and Concept's
  `breadcrumbWithBack` flex-basis
- [ ] `npm run build` passes with zero errors

## Phase 81 — Legal launch (erase from change history, postal address, Terms version)

Scripted coverage lives in `backend/phase81-test.js` (58 checks, all passing), which
spawns its OWN backend on PORT 5081 (with `ADMIN_USER_ID` set to a throwaway admin it
creates), drives the real curated endpoints over HTTP to build change history, then
exercises `GET/POST /api/admin/legal/history(/erase)`; it also spawns two short-lived
servers to check the start guard and builds update emails directly. It cleans up every
row and process. Re-run: `node phase81-test.js`. The 78a (57), 78b (47), 79a (42),
80a (48) and 80b (111) suites still pass; `npm run build` passes. No browser driver is
available locally, so `AdminLegalRemovalsPanel.jsx` was verified by `npm run build` and
by exercising the endpoints it calls — not by driving a browser.

### 81a-1 — Schema
- [ ] `npm run migrate` runs twice cleanly; the second run adds nothing. `\d history_erasures`
  shows `id` SERIAL PK, `community_id` (FK communities CASCADE), `target_type` VARCHAR(20)
  CHECK (`answer`/`question_wording`), `link_id`/`concept_id` (no FK), `events_changed`
  INTEGER NOT NULL, `stored_answer_deleted` BOOLEAN NOT NULL DEFAULT false, `reason`
  VARCHAR(20) CHECK (`user_request`/`legal`), `notes` TEXT, `erased_by` (FK users SET NULL),
  `erased_at` TIMESTAMPTZ NOT NULL DEFAULT now(); index `(community_id, erased_at)`

### 81a-2 — Erasing (`utils/changeHistory.js`, inside the admin transaction)
- [ ] A removed answer (no `concept_links` row): every stored field is nulled in the
  `answer_added`, `answer_edited` and `answer_removed` events AND inside every
  `question_restored` `after.answers[]` entry; `before`/`after`/`question_text` searched as
  text no longer contain the original url, titles or comment. `erased: true` is set on each
  changed object and replay skips the `erased` key
- [ ] A live answer on a visible question (earlier wording only): the earlier value is nulled,
  the current value and the live `concept_links` row stay unchanged
- [ ] An answer under a SOFT-DELETED question: the `concept_links` row is deleted and a
  `link_removal_log` row written; restoring the question does not bring the answer back
- [ ] An answer whose question is not visible because a question ABOVE it is under a legal
  removal (`concept` or `edge` target): erasing is refused with 409 `legal_hold` (dry run too),
  the row and its history are untouched, and the answer is visible again once the removal is
  restored — the whole edge chain (`changeDigest.edgeChainFlags`) is checked, not just the
  answer's own edge/link/events
- [ ] An answer whose question is only hidden (not soft-deleted): 409 `hidden_not_removed`,
  nothing changed
- [ ] An earlier question wording (`question_text`, `before.text`, `after.text`) is nulled
  wherever it equals that wording, across every placement of a question in two places; the
  current name is kept
- [ ] After each case, replaying the community's events reproduces the current visible state
- [ ] A dry run reports `{ eventsChanged, storedAnswerDeleted, copiesElsewhere }` and changes
  nothing (rolled back; no `history_erasures` row); `copiesElsewhere` counts distinct OTHER
  communities (two copies in one community count as 1)
- [ ] Refusals: a covering event or any chain edge/concept under a legal removal → 409
  `legal_hold`; a hidden-not-removed question → 409 `hidden_not_removed`; nothing left to erase
  → 409 `nothing_to_erase`; the current name → 409 `current_wording`; an unknown target → 404
  `not_found`
- [ ] A real erase writes a `history_erasures` row that stores no erased text (and nothing is
  logged to the server), and calls `changeDigest._clearCache()`

### 81a-3 — Endpoints (`routes/adminLegal.js`, admin only)
- [ ] `POST /api/admin/legal/history/search` (body `{ q, username }`, not a GET, so the search
  text never lands in an access log): no token → 401, non-admin → 403, neither field (or a
  2-char `q` alone) → 400; the old `GET /api/admin/legal/history` is gone (404).
  `POST /api/admin/legal/history/erase`: no token → 401, non-admin → 403, bad
  `targetType`/`reason`/missing `wording` → 400
- [ ] Search by text (literal, so `%` and `_` match as written, earlier wording and
  `question_restored` payloads included), by a whole-number link id, and by username (the
  person who added or removed, from the batch user or the live `added_by`); a deleted user's
  item shows a null name; an item's `earlierValues` lists every distinct stored value that
  would be erased (both earlier values after two edits, not the current one); at most 50 items,
  `more` when there are more

### 81a-4 — Readers of erased text
- [ ] `changeDigest.replay` treats null text as null; the weekly digest's `reworded` entries
  carry the current name, and `CommunityChanges.jsx` and `updateEmail.js` (HTML and plain text)
  show "earlier wording removed" when `from`/`to` is null — never the literal "null" — and link
  the current name when `to` is null

### 81b — Postal address in update emails
- [ ] `buildUpdateEmail` shows the postal address in the HTML and the plain text when it is
  passed (and trims it); shows no address line when it is empty. `updateSender` passes
  `UPDATE_EMAILS_POSTAL_ADDRESS`
- [ ] With `UPDATE_EMAILS_ENABLED=true` and no postal address and no `UPDATE_EMAIL_PREVIEW_DIR`,
  `server.js` does NOT start the sender and logs that the address is missing; the rest of the
  server starts. Preview mode (a preview dir set) still starts without a postal address.
  `.env.example` documents `UPDATE_EMAILS_POSTAL_ADDRESS`

### 81c — Terms version
- [ ] `CURRENT_TOS_VERSION` is `'2.0'` in `backend/src/config/constants.js` and
  `frontend/src/config/constants.js`

## Phase 80c — Simpler emails with icons

Scripted coverage lives in `backend/phase80c-test.js` (66 checks, all passing). It
**refuses to run when `DATABASE_URL` is set** (local-only), never sends email, builds
throwaway communities with backdated change history, calls `changeDigest`/`updateEmail`
directly, and cleans up. `phase80b-test.js` (106) and `phase81-test.js` (75) had their
old-body-layout checks updated; `phase78a` (57), `phase79a` (42) and `phase80a` (48)
pass unchanged. `npm run build` passes. No browser driver locally, so the page, button,
empty state and missing-question tab were verified by build + the endpoints they call.

### The six icons (`frontend/src/components/ChangeIcon.jsx`; mirrored in `updateEmail.js`)
- [ ] White glyph on a coloured square, plain characters (no image/SVG/emoji):
  `+` `#2f6b3f` (added), `✓` `#1f5f8b` (answered), `≠` `#a34a12` (disagrees), `→`
  `#5f594e` (moved), `Aa` `#5f594e` (reworded), `−` `#5f594e` (removed). 26×26, radius 4,
  bold Arial/Helvetica, white, centred; `aria-hidden`; text beside it always says the
  change in words. In the email each is a table cell with `bgcolor` + inline background
  and `width`/`height` set

### Digest (`changeDigest.js`)
- [ ] Every existing field keeps its meaning; `firstSentence` and `TOP_CHANGES_MAX` are exported
- [ ] `edits.moved` entries carry `toGoalEdgeId` / `toGoalConceptId` / `toGoalPath` (null at the top level)
- [ ] `totals` = `{ firstAnswers, disagreements, moved, reworded, removed, broughtBack }`, full totals; `disagreements` counts a question once; `reworded` = reworded + edited answers; `removed` = questions + answers
- [ ] `topChanges` (≤ 8, `TOP_CHANGES_MAX`) returned in kind order, each with a `rank` (1 = picked first); no `anchor` field. `topChangesAreAll` true only when every candidate is picked AND no new goal was added
- [ ] Kinds in order: disagrees, first answer (with the answer that did it), new answer on an existing question, new question (with an answer), new open question (no sub-questions), moved (combined by destination; top level = "The top level", no link), reworded (current name when the newer wording was erased), answer edited, brought back. A new goal is not listed on its own. A question appears once, under the first kind it fits
- [ ] Picking order > 8 (one from each step, skip empty): disagreement, new, first answer, new, largest move, new, second disagreement (different paper if any), new open, rewording/edit, first answer, then more new, then anything left in kind order. `rank` records it; the 4 lowest-rank (what a two-section email shows) are a disagreement, two new and a first answer. Deterministic (ties by date then edge id); same data → same list twice. New answers/questions spread across papers (300 from 35 papers → 8 different papers) and over goals
- [ ] `firstSentence`: ends at `.`/`?`/`!` + space + capital/digit/quote/bracket (or end), not after `e.g.`/`i.e.`/`vs.`/`et al.`/`al.`/`Fig.`/`Eq.`/`Sec.`/`cf.`/`approx.`/`No.`-before-digit/a single initial; adds the next sentence when under 40 chars; cuts at a word with "…" over 240; never changes the words
- [ ] With a `scopeEdgeId` the scope rules hold; hidden, deleted, legally-held and erased content never appear in `topChanges`

### The email (`updateEmail.js`)
- [ ] Per section: title + dates, icon count lines (zeros omitted; "from N papers" only when a paper is new; correct singulars), the heading + entries, the **See all changes on Orca** button. Heading is **Changes** only when every entry is shown (`topChangesAreAll` and not cut to 4); otherwise **Highlights**
- [ ] Every highlight links to the question's own page (`/concept/:id?path=`), for a one-week and a longer email; no `#q-`/`#goal-` week anchors; a top-level move is plain text. The button still points at the week page (single week) or `/c/<slug>/changes` (multi-week)
- [ ] One section shows ≤ 8 highlights, two or more ≤ 4 each (the 4 lowest-rank, in kind order); the 85 KB cap and the many-section shrink (title+summary+link, then "and N more followed questions") hold; the first entry drops its top border
- [ ] All graph text escaped; `$&`/`$$`/`$'`/`` $` ``/`$L_0$` survive (no `String.replace` with user text); a `javascript:` URL is shown as text; `countsSentence` removed
- [ ] Footer reason line adds no full stop after `?`/`!`/`.` and shortens a long followed-question name to ~100 chars

### The "What changed" page + button
- [ ] `CommunityChanges.jsx`: icon count lines (recent/older split under the first), **Highlights** (same `topChanges`, scroll-or-open, move opens its goal, first entry has no top border), each "All changes" question gets its icon (`≠`→`✓`→`+`); "Edits to the graph" combines moves by destination largest-first (ties by goal name), shows 10 then "Show all N destinations", caps reworded and edited-answer lists at 10 with "Show all", and starts open; `#q-`/`#goal-` anchors and "Show all" still work; stays quick with many moves/questions
- [ ] An empty community says "Nothing has changed since <date>, when Orca started keeping a history of this community." (or the plain line when `historyStartedOn` is null), keeping the Email updates button
- [ ] A **What changed** button in `CommunityHeaderControls`, after Share, curated + community page only, always shown (guests too), opens `/c/<slug>/changes`; `Root.jsx` keeps "Last updated …" and drops the small "What changed" link

### Missing-question tab and dead links (`Concept.jsx`, `AppShell.jsx`)
- [ ] A 404 shows "This question no longer exists." and a **Close this tab** button (`onCloseTab`, for guests too); other errors keep "Failed to load concept" with **Try again**; a soft-deleted question still shows "This question has been removed."
- [ ] A `/concept/:id` or `/link/:id` deep link to a question that no longer exists (placement/location 404, or a null tab) falls back to a working tab (first open one, or Root), restores the stored community, and shows the unavailable-link toast — "This question no longer exists." for a 404, else "This question could not be opened."; never a blank page; guests too

## Phase 82 — What changed dashboard, with reasons

Scripted coverage lives in `backend/phase82-test.js` (55 checks, all passing). It
**refuses to run when `DATABASE_URL` is set** (local-only), drives the real curated
controllers (group / move / ungroup / import) and `changeDigest.buildDigest` /
`updateEmail.buildUpdateEmail` directly (no HTTP server, no real email), and cleans up
every row. Re-run: `node phase82-test.js`. The 78a (57), 79a (42), 80a (48), 80b (106),
80c (66) and 81 (75) suites still pass; three 79a checks were updated (group-under-new
is now a GROUPED change, not two moves — documented in the Phase 82 report). `npm run
build` in `frontend/` passes.

### 82a — Storing reasons
- [ ] `npm run migrate` runs twice cleanly; `change_events` has nullable `reason TEXT`
  and `new_angle JSONB`; `history_erasures_target_type_check` allows
  `answer`/`question_wording`/`change_reason`
- [ ] `docs/IMPORT_FORMAT.md` documents optional `reason` (1–300) and
  `new_angle` `{ parent, text 1–200 }`; both fail whole-file validation when malformed
  (bad type, empty, over length, a `new_angle` parent not in the file or itself)
- [ ] Import stores `reason` on a created/restored/moved question's event and `new_angle`
  (parent resolved to an edge id, even when the parent comes later in the file) on a
  created question's `question_added` event; an unavailable angle parent stores no angle
- [ ] Re-importing with reasons fills them in on existing events of the same source
  (dry run reports `counts.reasonsFilled` and changes nothing; the real run fills and
  writes **no new batch**); it never replaces an existing reason, an erased `''`, a
  person/baseline/copy event, or a reason on a moved-in-Orca question
- [ ] `groupUnderNewParent` / `moveIntoSibling` accept an optional `reason` (≤300; 400
  `reason_too_long`, checked in a dry run); a non-owner and an open community are refused
  as before; `RestructureBar` has a "Why?" box on both forms and the placeholder reads
  "New parent question…"
- [ ] Erasing a `change_reason` (one typed reason across a batch = one search result)
  sets it to `''` on every matching event, writes a `history_erasures` row with no
  text, refuses under a legal hold, and is reflected in the admin panel ("Reason for a
  change"); erasing an earlier wording also clears any reason containing that wording;
  the data export lists the reasons a user typed (not erased/legally held)

### 82b — The digest
- [ ] A question still beneath its old parent with a new intermediate above it is
  **grouped** (one new question between → grouped; two stacked → 2 intermediates; a
  brought-back question as the intermediate → grouped); a move into an existing sibling,
  under a new question elsewhere (import), an ungroup, and grouped-then-moved-away are
  **moves**; grouping at the top level works
- [ ] `edits.moved`/`totals.moved` hold moves only (each entry carries `reason`);
  `totals.grouped` / `intermediates` / `newAngles` are added; `counts.newQuestions`
  leaves out answerless intermediate questions (and counts one with its own answer)
- [ ] `lists` is returned complete: `disagreements`, `firstAnswers`, `newAngles`,
  `newQuestions` (by paper + `other`, new answers on existing marked `onExisting`),
  `grouped` (by old parent, intermediates with reasons), `moved`, and `byParent`;
  each count reconciles with its list; the digest is deterministic; a scoped digest limits
  correctly; nothing hidden/deleted/legally-held/erased appears
- [ ] The API response gains `weeks` (every week with changes, newest first)

### 82c — The page (`CommunityChanges.jsx`)
- [ ] A dashboard up to 1240px on `#f4f2ed`: count cards (each a `<button>` that opens
  its complete list in place of the tiles, open card bordered + `aria-pressed`, the list
  in `?show=`), example tiles (Disagreements, New angles, First answers, New questions,
  Grouped, Moved), and "All changes by parent question" on the right with coloured count
  chips; `ChangeIcon` has `angle` (`✦`) and `grouped` (`⊞`); the week `<select>`
  replaces the Earlier/Later buttons; rows build their contents on open; phone layout
  (cards two-up, tiles stacked, All changes last); `#q-`/`#goal-` anchors scroll; the
  nothing-changed-yet message is kept; `npm run build` passes

### 82d — The email (`updateEmail.js`)
- [ ] The counts show `+ N new questions, from M papers`, `⊞ N questions grouped under M
  new intermediate questions`, `→ N questions moved to a different parent` (correct
  singulars); the subject uses the new-questions count; highlights include `grouped` (the
  intermediate question with its reason as the finding) and `moved` entries; `$&`/`<b>`
  in a reason survive and are escaped; nothing about new angles

### 82e — Wording
- [ ] `InfoPage.jsx` Using Orca intro: "An open question holds together …"; 
  `QuestionExtractionPage.jsx`: "the open questions they serve"; the essay is unchanged

## Phase 83 — Links open a question's card in place (curated communities only)

Scripted API coverage lives in `backend/phase83-test.js` (22 checks, all passing),
which spawns its OWN backend on PORT 5088 and the shared dev database, builds
throwaway users / communities / graphs, drives the real HTTP endpoints, then cleans
up every row. Re-run: `node phase83-test.js`. The placement (38), 75a (8), 75b (22),
77 (46) and guest-deeplink (6) suites still pass; `frontend/ npm run build` passes.

**Browser verification (83c, December 30, 2026).** Driven headless in Microsoft Edge
(`playwright-core`, `channel: 'msedge'`) against a production build served from a
local backend on PORT 5097 (DATABASE_URL blank → the local dev database), as a guest,
at 1280×768 and 375×812, measuring positions 4 s after each action. The temporary
driver folder was outside the repo and deleted afterwards; only that server (5097) was
started and stopped. Results (both sizes): (1) `/concept/9439?path=8119,8122,8206`
opens `qcard-9490` centred in the band between the header and the search bar; (2)
`/link/3251` puts `#answer-3251`'s title in the band; (3) from that answer, "This paper
answers 3 other questions here" → the second question opens `qcard-9490` in the band;
(4) on `/concept/8135?path=8119`, card 9735's "Raised by" jumps to `qcard-9733` (in the
band) and Back returns to 9735; repeating the jump/Back several times within 2 s leaves
**no** card yellow after 4 s; (5) `/concept/35789` opens the community "Erase screen
test" with `qcard-35972` in the band (highlighted ~0.2–2.4 s, then faded — confirmed by
a separate highlight poll) and no "No community selected"; (6) a tag filter hiding the
target is cleared and the "Filter cleared to show this question." notice renders inside
the window; (7) a mouse-wheel scroll right after arriving is honoured (the page does not
snap back); (8) nothing scrolls sideways (`scrollWidth == clientWidth`).

### 83a — Backend: placement fields + raised-by target
- [ ] `GET /concepts/:id/placement` also returns `communityMode` and `subQuestionCount`:
  the visible sub-questions directly beneath the question at the returned path
  (same conditions as the card `child_count`, `is_hidden = false`), a fixed number of
  queries. Checked: an answered leaf (curated, count 0, status `exact`); a question
  with two visible sub-questions where a hidden and a soft-deleted sub-question are NOT
  counted (count 2); a root question (empty path, count 1); a moved question (status
  `moved`, count of the NEW placement); a removed (soft-deleted) question (status
  `removed`, count 0); an open community (`communityMode: "open"`)
- [ ] `loadRaisedByForEdges` items carry `conceptId` and `graphPath` of the question
  whose answer `linkId` points at; both null (with `linkId`) when there is no answer
  in the community. Verified via `GET /concepts/root` raised-by rows

### 83a — AppShell / pages (build + endpoints)
- [ ] One AppShell function decides rule 2 (`openQuestionByRule2`) and one opens a card
  in place (`showCardInPlace`); every table row routes through them. A target is
  `{ conceptId, path, answerId }`; pendingShowCard is passed only to the active tab and
  consumed once (the `pendingFeedback` pattern)
- [ ] `utils/showCard.js` replaces both `highlightCard` copies: looks the card up inside
  the tab's own container (not a bare `document.getElementById`, so a hidden tab's card
  is never matched), centres it (top-aligned when taller than the viewport), brings an
  `answerId` answer row into view, highlights `#fffbcc` for ~2.5s, moves focus without a
  second scroll, and animates only on the same page / not under prefers-reduced-motion
- [ ] Concept and Root consume pendingShowCard only when the loaded page is the target's
  page (comparing the response path, not just the loading flag); a card hidden by a tag
  filter clears the filter (keeping the sort) and shows "Filter cleared to show this
  question."; a card not on the page opens the question's own page once
- [ ] Going back: a link inside a card records that card in the current history entry
  (`replaceState`) and pushes a new entry carrying the target card (also when the page
  stays the same); `popstate` re-shows an entry's card. The card is never persisted to
  the server with the tab
- [ ] Rows wired: Raised by (`RaisedByLine` → in place, same tab, no longer
  `navigate('/link/…')`); Raised N open questions (`RaisedByExpander` → in place);
  Search result / placement row (`SearchField`, curated only → rule 2); graph view
  (`GraphViewOverlay`, curated only → rule 2); `/concept/<id>?path=` (curated, resolvable,
  no sub-questions → in place; else today's own page); `/link/<id>` (curated → card in
  place scrolled to the answer; open community unchanged); Also asked in (bridge → rule 2
  at the question's real place, in its community). Open communities, the breadcrumb, card
  clicks and the Inbox are unchanged

### 83b — A paper's other questions
- [ ] Each curated answer carries `samePaperCount` (other visible questions in the
  community whose answer URL, trimmed, matches), on `GET /votes/web-links/:edgeId`,
  `GET /concepts/root` and `GET /concepts/:id` answers/`currentAnswers`, via
  `utils/samePaperReads.js` (one query per page)
- [ ] `GET /votes/web-links/:linkId/same-paper` (`optionalAuth`): `{ count, questions:
  [{ linkId, edgeId, conceptId, name, graphPath, parentName, sameParent }] }`, ≤ 50,
  same-parent first then by path; `parentName` via `namesForIds`. Checked: count equals
  list length; the answer's own question is excluded (incl. a second same-URL answer on
  it); hidden / deleted / legally-held questions, placements and answers are in neither;
  another community with the same URL is never included; guest and logged-in get the
  same answer; 404 for an unknown or not-visible answer; an open community →
  `{ count: 0, questions: [] }`
- [ ] `SamePaperExpander.jsx`: a collapsed `<button>` "This paper answers N other
  questions here" ("1 other question"), above "Raised N open questions", hidden when the
  count is 0; opened, it loads the list and each question opens its card in place (scrolled
  to the answer), each with "on this page" or "under: <parent question>"; on failure
  "Could not load these. Try again". Not in graph view or search. Inline styles with an
  explicit `fontFamily`, `<button>` controls, no colored buttons / emoji / italics

### 83c — Corrections after the first review
- [ ] `showCard.js` keeps the card in view as the page settles: after arriving it
  re-corrects the position until the card's document position is still for ~0.5 s (3 s
  max), stopping at once on a wheel/touch/pointer/key; after a same-page smooth scroll it
  corrects once when the scroll ends. The visible area is measured between the header and
  the fixed search bar (`data-orca-searchbar`), at phone width too; the card is centred,
  or top-aligned when taller, and an `answerId` row is brought into the band
- [ ] Only one card is highlighted at a time: showing another card (or the same one again)
  first restores the colour the card had before any highlight, so the yellow is never
  stored as the original and two cards are never yellow at once (checked in a browser:
  rapid Raised-by/Back leaves no card yellow after 4 s)
- [ ] A top-level question (no parent) adopts its community like `/c/:slug`
  (`adoptCommunityForConcept` + `handleSelectCommunity`, reusing the root tab) and shows
  the card on the root list — for `/concept`, `/link` and "Also asked in", guests included;
  no "No community selected" and no extra tab. In search, a top-level question with a
  visible placement follows rule 2
- [ ] The "Filter cleared to show this question." notice is a fixed toast (style of the
  unavailable-link notice), inside the window, not beside the scrolled-away filter bar
- [ ] The card gets no focus outline when shown this way (focus with `outline: none`,
  `preventScroll`)
- [ ] A pending card is dropped on a plain navigation (`handleGraphTabNavigate`, nav change
  with no `navCardRef`) and when the target page fails to load (`error` in the consume
  effect), so it cannot scroll later
- [ ] `openCardInPlace` and the `SamePaperExpander` import were removed from `Concept.jsx`

## Phase 84 — Copies that can be updated, a method field, related communities

Scripted API coverage lives in `backend/phase84-test.js` (64 checks, all passing),
which spawns its OWN backend (`phase84-launch.js`, stubbing Safe Browsing to flag
`unsafe-sentinel` URLs) on PORT 5090, drives the real HTTP endpoints, and cleans up
every row. 84a-1 (showCard `isReady`) is frontend-only and was checked in Microsoft
Edge, not here. Re-run: `node phase84-test.js` (port 5090 free). The 74c (39), 75b (22),
75c (30 — one check updated for 84a-3, below), 78a (57), 82 (68), 83 (22) and placement
(38) suites still pass; `npm run build` passes.

Browser checks (Microsoft Edge, `playwright-core`, `channel: 'msedge'`, headless,
against a production build on PORT 5097 with `DATABASE_URL` blank, `RESEND_API_KEY=local-test-only`;
temp folder outside the repo, deleted after). Two passes: (1) the guest 84a pass
(32/32 at 1280×768 and 375×812); (2) the 84d owner pass (48/48 at both sizes) — a
throwaway owner token is put in `localStorage.token` before load, with throwaway
communities built in the local DB and removed after (never a real account; the token
and secret are never printed). The copy-overlay checks run in their own context with
nothing else open, because Edge fails to load the SPA in a second simultaneous context.

### 84a-1 — A linked card stays in place until the tags load
- [ ] `showCard` takes an optional `isReady`; on arrival (the non-animate branch) the
  layout is not counted "still" until `isReady()` is true, then the present half-second
  rule applies; caps at 3s after ready and 10s total; a wheel/touch/click/key still
  stops it at once; the animated (same-page) branch is unchanged
- [ ] `Concept.jsx` and `Root.jsx` pass `isReady` = true in an open community, else true
  once this community's tag groups have loaded **or failed** (tracked by community id, so
  tags left from a previous community never count as loaded)
- [ ] Browser: a `/concept/<id>?path=` link and `/link/<id>` to a card far down a long
  tagged page put the card (or the linked answer) in the band ~2s after the tags arrive,
  normally, with the tags delayed 1.5s, and with the tags request failing; with a 4s
  delay and a manual scroll before the tags arrive, the page does not jump back

### 84a-2 — A deleted answer stays deleted on re-import
- [ ] An answer whose `import_map` row has no `link_id` (the owner deleted it in Orca;
  the SET NULL FK cleared `link_id`) is a conflict (`deleted in Orca since the last
  import`), never re-created; only an answer with no row at all is new
- [ ] An answer removed through the import's "No longer in the source" list still deletes
  the whole row, so it is new again in a later file (unchanged)
- [ ] `docs/IMPORT_FORMAT.md` names answers as well as questions in the owner-deleted rule

### 84a-3 — A copy keeps the import record
- [ ] `performCopy` copies `import_sources` (same `source_key`, copier as `created_by`)
  and `import_map` rows, translating `edge_id`/`link_id`/`tag_group_id`/`tag_value_id`
  through the copy's maps and keeping `imported_text`/`imported_parent`/`imported_hash`/
  `imported_raised_by`; `last_run_id` NULL; `import_runs` not copied
- [ ] A question/answer that was not copied (hidden, deleted, legally held, or beneath
  one) keeps a row with only `source_id`/`kind`/`external_id` and NULL in every text,
  parent, hash and raised-by column; a not-copied tag group/value gets no row
- [ ] The importer leaves a nameless "No longer in the source" row out of the list
- [ ] The copy dry run returns `importSources`; `CopyCommunityOverlay` says "Not copied:
  votes, reader feedback and owners." and, when `importSources > 0`, adds the "import
  newer files from the same source" line, and has a third "What will you do differently?"
  box
- [ ] Import, copy, re-import the same file into the copy → 0 new questions, 0 new
  answers, 0 conflicts; a changed file applies one rename and one new answer once, and a
  second import changes nothing; an owner's rename/delete in the original is still a
  conflict in the copy; tags are matched not duplicated; a copy of a copy works
- [ ] Real-size: copying community 142 (3,311 questions) ≈ 5 s, and the dry-run import of
  the live file into the copy adds 0 answers
- [ ] `phase75c-test.js` "copy: no votes/feedback copied; import source carried (Phase
  84a-3)" asserts the copy now carries the import source (was `=== 0` before 84a-3)

### 84b — "How this graph is made"
- [ ] `communities.method` (JSONB) + `method_updated_at` (TIMESTAMPTZ); migrate runs twice
  cleanly
- [ ] `POST /api/communities/:id/method` (curated owners): replaces the whole set, trims
  each value, drops empties, stores NULL when nothing is left; `method_updated_at` moves
  only on a real change; returns `{ method, methodUpdatedAt }`. 400 `invalid_method`
  (not an object, unknown key, non-text, too long, or `differs` on a non-copy), 400
  `invalid_url`, 400 `unsafe_url`, 403 `curated_only` / `curated_owner_only` (contributors
  included), 401, 404
- [ ] `GET /api/communities/:slug` returns `method` and `method_updated_at` for curated
  communities (null for open); `POST /:id/copy` accepts an optional `differs` stored as
  the copy's `method.differs` (its other parts are not copied)
- [ ] `CommunityMethod.jsx` on the community page (not question pages): "What is
  different: …" always when filled; "▸ How this graph is made" (closed at first; hidden
  when no other part is filled); text plain with line breaks, only `tool_url` a link;
  owners get Edit / "Describe how this graph is made" opening a one-box-per-part overlay
  with a counter under 100 chars left, keeping typed text on failure; readers/guests see
  nothing when nothing is filled

### 84c — Related communities
- [ ] `community_related_hidden` table; migrate runs twice cleanly
- [ ] `GET /api/communities/:id/related` (guests): `{ related: [{ id, name, slug, mode,
  relation, papersInCommon, questionsInCommon, differs }] }`; related when a copy either
  way, or ≥10% and ≥3 papers in common, or ≥25 questions in common, over visible items
  only; a candidate that is itself a copy with no `differs` is left out; at most 10,
  copies/originals first then papers then questions; open community → empty; 404 unknown.
  One query, no cache (≈83 ms on the local DB with community 142 present, < 300 ms)
- [ ] `POST /api/communities/:id/related/hide` (curated owners): `{ communityId, hidden }`,
  idempotent; 400 missing/non-boolean `hidden` or the community itself; 404 unknown;
  hidden ones left out for readers, given to owners with `hidden: true`, not counted
  toward the 10; `relatedLimiter` 60/min per IP
- [ ] `RelatedCommunities.jsx` below the method section: "▸ Related communities (N)"
  (closed at first, not shown when none, loads without blocking the page); each row a
  `/c/<slug>` link, the relation line, the papers/questions-in-common sentence and "What
  is different: …"; owners get Hide per row and a "Hidden (N)" section with Show again

### 84d — Corrections after the first review
- [ ] **(1)** The owner's Describe/Edit method button appears only after this
  community's method has loaded **successfully** (`Root.jsx` tracks `methodLoaded`;
  `CommunityMethod` gates the owner button on it). Browser: with a method saved, delay
  the community request 4s then fail it → no owner button before load and none after a
  failure; a normal (delayed) load → the Edit button appears with the saved text
- [ ] **(2)** In the method editor (`CommunityMethod`) and the copy overlay
  (`CopyCommunityOverlay`), a backdrop click closes the box only when nothing has
  changed; Cancel always closes; a press that starts inside the box and ends on the
  backdrop (text selection) never closes it (tracked by `downOnBackdrop` + a `dirty`
  flag). Browser: verified for both overlays at both sizes
- [ ] **(3)** Nothing carries over between communities: `CommunityMethod` and
  `RelatedCommunities` take `key={communityId}` (so an open editor/section resets on a
  community change), and a method save that resolves after the editor has unmounted is
  ignored (`mountedRef`). Browser: typed-but-unsaved text does not appear on the next
  community, the editor does not reopen with it, and Back/Forward raise no console errors
- [ ] **(4)** "Is a copy" is `copied_from_name IS NOT NULL` (survives the original's
  deletion) in `setMethod` and `getRelated`. Test: a copy whose original was deleted can
  still save a method with `differs`; an untouched copy whose original was deleted is not
  listed (`phase84-test.js` H3)
- [ ] **(5)** A copy's page always shows its original, even when that original is itself
  an untouched copy — the `differs` exclusion skips the row that is this community's own
  original (`comm.id IS DISTINCT FROM me.copied_from_id`). Test: `phase84-test.js` H1 (a
  copy of an untouched copy lists its original, relation `original`)
- [ ] **(6)** Related ordering wraps the copy/original test in `COALESCE(..., false)`, so
  on a copy's page an independent community with more papers in common sorts before a
  (listed) copy with fewer. Test: `phase84-test.js` H2
- [ ] **(7)** `loadTagGroups` (`Concept.jsx`, `Root.jsx`) ignores a tag-groups answer for
  a community that is no longer current, for both `tagGroups` and `tagsReadyForRef` (a
  `tagReqRef` generation guard)

## Phase 85a — One import: new fields, two importer fixes, copies

Scripted coverage lives in `backend/phase85a-test.js` (65 checks, all passing), which
runs `migrate.js` twice, then spawns its OWN backend (`phase85a-launch.js`, which stubs
Safe Browsing to flag `unsafe-sentinel` URLs and neutralises the per-user import limiter
so the many back-to-back imports are not rate-limited) on PORT 5091 against the shared
dev database. It imports the real December-28 file and the sample (`backend/test-files`,
`graphDec28()` and `sample()`), exercises
fix 1 / fix 2 / validation / permissions / a copy, and cleans up every throwaway row.
Re-run: `node phase85a-test.js` (5091 must be free). Timing (last run): the real
December-28 import took **58.5 s** before and after this change (no noticeable change);
the first sample import **8.6 s**. The 74c (39), 75b (22), 75c (30), 78a (57), 79a (42),
82 (68), 83 (22) and 84 (64) suites still pass; `frontend/ npm run build` passes.

### Schema (`migrate.js`, runs twice cleanly)
- [ ] `graph_links` (id, community_id, source_id, kind drawn_from/names/bears_on,
  from_edge_id/from_link_id/to_edge_id/to_link_id, relation, text, url, title, position;
  all FKs ON DELETE CASCADE; indexes on each of the four ends)
- [ ] `approach_sets` (edge_id unique, source_id, kind, choice), `approaches` (set_id,
  external_id, name, description, position, color 0–7; unique (set_id, external_id)),
  `approach_questions` (PK (approach_id, edge_id)); all CASCADE
- [ ] `concept_links.code_url VARCHAR(2048)`, `change_events.cause VARCHAR(12)`,
  `import_runs.export_id TEXT`, `import_runs.update_number INTEGER`

### The five checks (with the sample file, in a community that first holds the Dec-28 file)
- [ ] CHECK 1: the counts match the spec table — `drawn_from` 936 on 260 questions,
  `names` 45, `bears_on` 164, `code_url` 53 answers, approaches 11 questions / 44
  approaches — with 0 conflicts and 0 links left out; dry run and real import agree
- [ ] CHECK 2: importing the sample again changes nothing — no new question/rename/move/
  tag/reason, 0 conflicts, no new change batch, and graph_links ids + approach ids and
  colours are byte-for-byte unchanged
- [ ] CHECK 3: delete `c166`, reword `o219`/`o261` as an owner, re-import → 0 conflicts,
  **4 kept** (c166 + its answer + o219 + o261), and the one drawn_from link to c166
  (from o662) is left out and counted; a further re-import keeps them (conflict reported
  once)
- [ ] CHECK 4: a file without `provides` keeps every new row in place and warns that the
  kinds it carries were ignored
- [ ] CHECK 5: a copy carries graph_links, approaches (with colours) and code links;
  importing a file with one drawn_from, one names, one bears_on, one code link and one
  approach removed takes exactly those out of the copy, and the remaining approaches keep
  their colours

### Fix 1 (a conflict only when both sides changed)
- [ ] Every row of the table for a question's **wording** (same/same→nothing,
  changed/same→applied, same/changed→kept, changed/agreed→no conflict, changed/diff→
  conflict), a question's **place**, an **answer's fields**, and a **raised-by list**
- [ ] A conflict is reported once and is "kept" at the next import; a dry run in between
  records nothing (`import_map` unchanged)
- [ ] A new child question beneath an owner-deleted question is still a conflict

### Fix 2 (old-file warning, never blocks)
- [ ] Same `export_id` → "you imported last"; a lower `update_number` (or same number,
  different export) → older/separate warning; one higher with a wrong `previous_export_id`
  → not-built warning; a jump of more than one, or missing fields, → no message

### Validation, permissions, copy
- [ ] One wrong example of each new field (`drawn_from`, `cause`, `approaches`,
  `code_url`, `names`, `bears_on`) → 400 `invalid_import`, nothing created
- [ ] Owner can import; contributor and reader get 403 `curated_owner_only`; guest 401;
  an open community 403 `curated_only`
- [ ] Preview (`ImportOverlay.jsx`): the old-file warning above the counts; the extra
  counts (Your versions kept, Drawn-from links, Disputes and replications named,
  Later-work links, Code links, Questions with approaches, Links left out) shown only
  when not 0; "Your versions kept" and "Links left out" as openable lists; `npm run build`
  passes

## Phase 85b — Links and code (reading the 85a links on answers and questions)

Scripted coverage lives in `backend/phase85b-test.js` (54 checks, all passing), which
spawns its OWN backend (`phase85a-launch.js`) on PORT 5092 against the shared dev
database, imports the real December-28 file then the sample (`backend/test-files`) into a
throwaway curated community, drives the read endpoints, and cleans up every row.
Re-run: `node phase85b-test.js` (5092 free; dev DB migrated). Reading only — nothing
here writes. Curated communities only. The 75b (22), 83 (22), 84 (64) and 85a (64)
suites still pass unchanged; `frontend/ npm run build` passes. Browser-checked in
Microsoft Edge (`playwright-core`, `channel: 'msedge'`, headless) against a production
build on PORT 5097 (`DATABASE_URL` blank) at 1280×768 and 375×812, as a guest and a
throwaway owner — 28 checks, all passing; screenshots in `backend/email-preview/85b/`.

### 85b-1 — Backend reads (same fields on all three surfaces)
- [ ] `graphLinkReads.js` is the one helper: `attachGraphLinks` adds `drawnFromCount`
  to question rows and `{ codeUrl, namedWorks:[{ id, relation, text, title, url,
  otherQuestionCount }], laterCount, bearsOnCount }` to each answer; `attachCuratedRaisedBy`,
  `getConceptWithChildren` (currentAnswers + `currentDrawnFromCount`) and `getWebLinks`
  all call it, so `/concepts/root`, `/concepts/:id` and `/votes/web-links/:edgeId` emit
  the same shape. A FIXED number of queries per page (verified: a 9-child page and a
  1-question page both run 6 queries)
- [ ] One visibility rule for both ends of every link, exported from `samePaperReads.js`
  (`answerVisibleSql`/`edgeVisibleSql`): a link appears only when the answer is not
  legally held and its placement and question are not hidden/deleted/held. Hiding,
  deleting or legally-holding either end (its answer, its placement, or its question)
  drops the link from both the count and the list on BOTH sides, and it returns on undo
- [ ] `getSamePaper` is unchanged in behaviour (now via the shared `shapeQuestionRows`);
  `otherQuestionCount` and every list stay scoped to the community (no cross-community
  leakage)

### 85b-2 — The on-demand lists (optionalAuth, ≤ 50 rows, opaque 404)
- [ ] `GET /votes/web-links/:linkId/bears-on?direction=later|earlier` →
  `{ count, items:[{ linkId, edgeId, conceptId, name, graphPath, parentName, sameParent,
  text, relation, answerTitle, publishedOn }] }`, newest publication date first (null
  last); any other direction → 400; unknown/hidden/deleted/held answer → 404; open
  community → `{ count: 0, items: [] }`
- [ ] `GET /votes/web-links/named/:namedId/questions` and
  `GET /concepts/edges/:edgeId/drawn-from` → the same shape as `same-paper`
  (`{ count, questions }`); drawn-from keeps the file's stored order (`linkId` null, no
  answer to scroll to); named-work scopes same-paper to the named work's url excluding
  the answer's own edge; both 404 opaque, empty in open communities; registered before
  the `/web-links/:edgeId` and `/:id` catch-alls
- [ ] For every answer/question with a non-zero number, the endpoint's count equals its
  list length (checked for ALL of them, not a sample); guest, reader and owner get the
  same answer

### 85b-3 — The test file (`sample()` in `backend/test-files`)
- [ ] `o528` `c35:arxiv-2501.16615`: Disputes once + later work (3); `c94:arxiv-2502.12892`:
  later work (4); `c653:arxiv-2510.07364`: Code + later work (1) + Bears on (1);
  `o800`: Drawn from 2 questions (`c35`, `c349`)
- [ ] `o533` `c93:arxiv-2606.02061`: "Disputes: Fel et al. (2025) …" with the title as a
  link, and "That paper answers 4 other questions here"
- [ ] `c2:arxiv-2409.14507`: later work (5); each of the 5 later answers has "Bears on"
  at its own end
- [ ] `o662`: Drawn from 4 questions, then 3 after `c166` is deleted (number and list)
- [ ] Totals over the community: later-work numbers sum to 164, bears-on numbers sum to
  164, drawn-from numbers sum to 936 on 260 questions, 45 named works, 53 answers with
  Code, and no answer shows the same dispute twice
- [ ] A copy of the community: its links open questions in the copy, never the original

### 85b-4 — Interface
- [ ] `GraphLinkList.jsx` is the shared opened-list base (loading / error / "Try again");
  `SamePaperExpander` is refactored onto it and looks and works as before; the four new
  controls (`NamedWorkLine`, `BearsOnExpander` ×2, `DrawnFromExpander`) are built on it
- [ ] `CardAnswerSection.jsx`: "Code" after the same `·` beside publication/date (view
  and edit, read-only, new tab `noopener noreferrer`); "Disputes:"/"Repeats:" line(s)
  directly below the comment with the title as a link when there is an address and a
  "That paper answers N other questions here" control when N > 0; "This paper answers
  N"; "Later work bears on this (N)" and "Bears on N earlier answers" (each with an
  "AI-written comparison" header); "Raised N open questions"; the comment shown WITHOUT
  the repeated "Conflicts with:"/"Repeats:" sentence (`utils/trimRepeatedNamedWork.js`,
  end-only), while edit mode shows and edits the full stored comment
- [ ] `trimRepeatedNamedWork.displayComment`: on the sample, 43 of the 45 named answers
  are trimmed and 2 are not (`c38:arxiv-2505.20063`, `c93:arxiv-2606.02061`); a comment
  that is only the sentence → empty; the same sentence in the middle stays; the previous
  sentence's own full stop is kept
- [ ] `ConceptGrid.jsx` and `Concept.jsx`: "Drawn from N questions" where "Raised by"
  sits (card and own page), after "Raised by" when both are present, and shown when a
  question has no "Raised by"; the own-page expander is keyed by the edge so a
  still-loading list never shows on the next question (Stale-State Guard)
- [ ] Every list opens a question through the existing `onOpenInPlace` with the same
  `sourceCard`, so Back works as for "Raised by"; all controls are `<button>`s (outside
  links `<a>`), inline styles with explicit `fontFamily`, no colored buttons, emoji or
  italics; `npm run build` passes

## Phase 85e — Where in the paper each answer comes from

Scripted coverage lives in `backend/phase85e-test.js` (30 checks, all passing), which
runs `migrate.js` twice, then spawns its OWN backend (`phase85a-launch.js`) on PORT 5093
against the shared dev database, imports the sample without and with `where`
(`backend/test-files`) into a throwaway curated community, and
cleans up every row. Re-run: `node phase85e-test.js` (5093 free; dev DB migrated).
Reading `where` follows `code_url` everywhere; no change event, not part of the answer
hash. The 84 (64), 85a (64) and 85b (54) suites still pass (85b's one flaky
query-count check — a `childEdges` query with no `ORDER BY`, unrelated to 85e — passes
on re-run); `frontend/ npm run build` passes. Browser-checked in Microsoft Edge
(`playwright-core`, `channel: 'msedge'`, headless) against a production build on PORT
5097 at 1280×768 and 375×812, as a guest and a throwaway owner — 22 checks, all passing;
screenshots in `backend/email-preview/85e/`.

### Storage, importer, copies
- [ ] `migrate.js` runs twice cleanly; `concept_links.source_location VARCHAR(200)`
  exists beside `code_url`
- [ ] `where` joins `provides` (KNOWN_PROVIDES): a listed `where` makes the file the whole
  truth for the column; a file that does not list `where` leaves the stored ones alone
- [ ] Importing the sample then the sample-where file stores 2,263 source locations, with
  **no** answer counted as changed and **no** new change batch; c93 stores "Sections 5
  and 6, Figure 1, Table 3"; a re-import changes nothing
- [ ] A file that lists `where` and omits five answers' `where` clears exactly those five
- [ ] An answer whose wording an owner changed keeps the owner's wording (versionsKept)
  and still gets its `source_location`
- [ ] Validation (stops the import, changes nothing): `where` as a number, an empty
  string, and 201 characters; a valid 1–200 value imports and line breaks collapse to
  spaces; the new preview count "Answers that say where in the paper" is shown when not 0
- [ ] A copy carries each answer's `source_location` (same count as the source)
- [ ] An open community's `GET /votes/web-links/:edgeId` answers carry no `sourceLocation`
  key (unchanged); `loadAnswersByEdge` (grid + own page) and `getWebLinks` add it with no
  new query

### Interface
- [ ] `CardAnswerSection` shows one muted "In the paper: …" line below the publication
  and date, on cards and on the question's own page, in view and edit mode (read-only),
  wrapping; nothing shown when empty; no sideways scroll at 375px; no console errors
- [ ] `GraphLinkList` note colour is `#777` (was `#aaa`); `npm run build` passes
- [ ] `docs/IMPORT_FORMAT.md` documents `where`, its place in `provides`, and that copies
  take it

## Phase 85c — "What changed": tidying up is not news

Scripted coverage lives in `backend/phase85c-test.js` (65 checks, all passing). Local-only:
it REFUSES to run when `DATABASE_URL` is set. It drives the real curated controllers and
the real importer directly (no HTTP server), builds digests with `changeDigest.buildDigest`
and emails with `updateEmail.buildUpdateEmail`, and cleans up every row. It imports the real
Dec-20 and sample files (`backend/test-files`). Re-run: `node phase85c-test.js`
(`SKIP_A=1 node phase85c-test.js` skips the slow real-history section). Reading only — no
change to the importer, the change events, how highlights are picked, or the email-send rule.
The 79a (42), 80b (106), 80c (66), 82 (68), 84 (64), 85a (64), 85b (54) and 85e (30) suites
still pass; `frontend/ npm run build` passes. phase85b's one query-count check is now
deterministic (an `ORDER BY` picks a single-question page that has an answer).

### 85c-1 — The four causes and the fold (`changeDigest.js`)
- [ ] `loadEvents` reads `ce.cause`. A moved question's cause = its LAST `question_moved`
  event in the period; a grouped question's cause = its intermediate's LAST `question_added`
  / `question_restored` event in the period (never the grouped question's own cause). A
  `user` batch is `by_hand` whatever its cause; an import event with `new_work` / `tidy_up`
  keeps it; an imported event with no cause is `unknown`. A legally-held event's cause is a
  count, not text, and is read as normal.
- [ ] A move or grouping whose cause is `tidy_up` LEAVES `totals.moved`, `totals.grouped`,
  `totals.intermediates`, `lists.moved`, `lists.grouped`, `lists.byParent`, `edits.moved`
  and `topChanges`, and goes to `tidied: { grouped, intermediates, moved, lists: { grouped,
  moved } }` (lists the same shape as today's). `new_work` / `by_hand` / `unknown` stay.
- [ ] The answerless intermediate questions made by a folded grouping are STILL not "new
  questions" (the intermediate set spans all groupings for the count). Real-history check:
  new questions stays 210 (not 298).
- [ ] `totals.movedBy` and `totals.groupedBy` are `{ new_work, by_hand, unknown }` and add up
  to `totals.moved` and `totals.grouped`. Every `lists.moved` entry and every `lists.grouped`
  intermediate carries its `cause`. `emptyResult()` has the same keys and the endpoint passes
  `tidied` on.

### 85c-2 — A new tag group is one line, not thousands of edits
- [ ] A group CREATED in the period (`tag_definitions_changed` with no `before`, not from a
  `baseline`/`copy` batch) is `edits.newTagGroups: [{ name, appliesTo, count }]`. Renames in
  the same period chain by name (the last name shown); a group deleted in the same period is
  not listed. Its tags are left out of the two-state tag comparison (so `tagsOrRaisedByChanged`
  counts only real changes; a new VALUE in an OLDER group is still a real change). Listed only
  when a question/answer that existed at the start carries it now (a just-filled community and
  a copy list nothing); `count` is the visible items carrying it at the end (within the scope
  for a per-question digest).

### 85c-3 — Real history
- [ ] Import `graphDec20()`, backdate its batch 10 days, import `sample()`;
  the digest of the last two days matches the spec table: New questions 210; Grouped 1 under 1
  (from new papers); Moved 1 (from new papers); Tidied 443 grouped under 88 new / 69 moved;
  All-changes rows 115; tag/raised-by changes 0; New tag group "What was measured" on 1760
  questions; first answers / disagreements / new angles 2 / 3 / 30. Shown + tidied = 444 grouped
  / 70 moved (the pre-phase totals).

### 85c-4 — The page (`CommunityChanges.jsx`)
- [ ] A muted quiet line below the columns: "The graph was also tidied up: N questions grouped
  under M new ones, K moved. Show them" (parts that are 0 left out; nothing when both 0), the
  button opening `?show=tidied` (Back works) with "Grouped" and "Moved" lists as today.
- [ ] A second muted line on the Grouped and Moved count cards when a cause is known ("from new
  papers", "by hand", or "3 from new papers, 1 by hand"; unknown not mentioned). An opened Moved
  row and each Grouped intermediate add "Because of: new papers / an edit by hand / tidying up"
  (nothing when unknown). "Other edits" counts each new tag group as one and shows its line
  ("New tag group: … on N questions/answers"); its card shows even when nothing else changed. A
  week with nothing but tidying says "Nothing new this week." with the quiet line.
- [ ] One place holds the cause words; inline styles, `<button>` controls, no colored buttons,
  emoji or italics.

### 85c-5 — The email (`updateEmail.js`)
- [ ] The grouped and moved count lines carry the cause in brackets when known ("(from new
  papers)" for a single cause, "(3 from new papers, 1 by hand)" for several, none when all
  unknown). One muted last line after the counts, no icon: "The graph was also tidied up: N
  questions grouped, K questions moved." (HTML and plain text), only when a part is non-zero.
  Tidying alone is not worth sending and is left out of the subject and the short summary. The
  whole email stays under its size limit.

## Phase 85d — Approaches in colour (curated communities, reading only)

Scripted API coverage lives in `backend/phase85d-test.js` (59 checks, all passing), which
spawns its OWN backend (`phase85a-launch.js`) on PORT 5095 against the shared dev database,
imports the real Dec-28 file and the sample (`backend/test-files`) into a throwaway curated community, drives the read endpoint, and cleans up every
throwaway row. Re-run: `node phase85d-test.js` (5095 free; dev DB migrated). Reading only —
nothing here writes; curated communities only. The 79a (42), 80b (106), 80c (66), 82 (68),
84 (64), 85a (64), 85b (54) and 85e (30) suites still pass; `frontend/ npm run build` passes.
Browser-checked in Microsoft Edge (`playwright-core`, `channel: 'msedge'`, headless) against a
production build on PORT 5097 at 1280×768 and 375×812, as a guest and a throwaway owner — 89
checks, all passing; screenshots in `backend/email-preview/85d/`.

### 85d-1 — The backend read (`utils/approachReads.js`, `getConceptWithChildren`)
- [ ] `loadPageApproaches(edgeId, communityId)` returns `null`, or `{ kind, choice, items:
  [{ id, name, description, color, edgeIds, papers, newest }] }` in the file's `position` order;
  one query on a page without a set, at most three with one (verified: o8 and o332 run the same
  number; a page without approaches runs exactly one more than before)
- [ ] `getConceptWithChildren` returns `approaches`: `null` in open communities, on pages with no
  sub-questions, and when fewer than two approaches still have a question on this page
- [ ] The spec's table — all 11 pages / 44 approaches of the sample, with `[questions / papers /
  newest]` and colours (each 0–7, distinct within a page), sub-question and no-colour counts — match
  exactly (o8 44/11, o218 10/3, o263 7/1, o267 9/1, o332 4/1, o471 24/3, o480 19/10, o540 7/1 with
  two "1 question · no papers", o598 5/0, o599 4/0 with two no-paper, o1121 8/1)
- [ ] An approach with one question shows that question's card numbers (o332: `papers` =
  `descendantLinkCount`, `newest` = `sortDate`)
- [ ] "On this page" = the set of the page's own edge; a member counts only when its edge is visible
  AND still a direct child of this page (same `parent_id`/`graph_path`). Papers = distinct trimmed
  addresses on the member questions and everything beneath them (as `descendantLinkCount`); newest =
  the newest answer date among the same; a deeper question counts in papers/newest, not in questions
- [ ] A question deleted → gone from its approach (the others stay; down to one approach → `null`);
  restored → back. A question moved to another page, or grouped under a new one → loses its colour
  on the old page and is gone from the old numbers; no colour on its new page
- [ ] A question or an answer under legal hold is not counted (a held question drops from its
  approach; a held answer drops from the papers count); a paper answering two questions of one
  approach counts once; the same address with a trailing space counts once (trimmed)
- [ ] A made-up file with `kind` `positions` and a question in two approaches: `kind === 'positions'`,
  the question appears in both items' `edgeIds`, each item's papers count the shared paper once
- [ ] A copy of the community shows the same approaches (same `[q/papers/newest]`, same colours),
  opening questions in the copy
- [ ] An open community and a page without approaches return `null`; guest, reader and owner get the
  same `approaches`

### 85d-2 — The panel, cards, filter, grouping (`ApproachPanel`, `ConceptGrid`, `Concept`,
`approachColors`)
- [ ] `approachColors.js` is the eight colours in the spec's order; a dot is `aria-hidden` and the
  name stands beside it; no colour is the only sign
- [ ] The panel sits above the tag filter on the sub-question list: heading "Approaches" (or
  "Positions"), muted "AI-written" once, `choice` below it; one row per approach (dot, name,
  description, "N questions · M papers · newest YYYY-MM-DD", or "· no papers yet"); two columns where
  there is room, one on a phone, where the descriptions hide behind "Show descriptions" / "Hide
  descriptions"
- [ ] Nothing at all is shown when fewer than two approaches have a question on the page
- [ ] Clicking a row filters (several at once; a question shows with any of them); a row that is on has
  a dark border, a light background and `aria-pressed`; one line below reads "Showing X of Y questions.
  N that are not tied to one approach are hidden." (the second sentence left out when none), with
  "Show all" that clears only the approach filter; keyboard reaches every row and Enter and Space work
- [ ] On the cards, one line per approach (dot + name) below the question and above the counts; left out
  in a section of its own approach, kept in "In more than one approach"; the line is not a button
- [ ] "Group by approach" ("Group by position") makes one section per approach (dot, name, number shown),
  then "In more than one approach", then "Not tied to one approach"; every card stands once; empty
  sections left out; grouping works with a filter on
- [ ] The approach filter runs before the tag filter/sort; the tag filter and sort work together with it
  ("Showing X of Y" reflects both; the tag sort orders inside the sections); the filter and grouping
  reset when another page opens (not when the community changes) and stay through a silent reload after
  an edit; an approach that is gone is dropped from the filter
- [ ] A link that lands on a card the approach filter (plain or grouped) hides clears both filters and
  shows "Filter cleared to show this question." (verified on o480 plain and o332 grouped)
- [ ] One `renderGrid` function builds the plain list and each section; the root page, open communities
  and the open-community vote tiers are unchanged; owner edit mode keeps the panel + filter and the
  cards stay editable; a question page without approaches shows no panel; no sideways scroll, no console
  errors; `npm run build` passes

### 85d-3 — Owner edits keep the page in place (`reloadInPlace` in `Concept.jsx` and `Root.jsx`)
- [ ] In edit mode, far down a page with many questions: rename a question, delete one, add an answer,
  change or remove one, add a question, group or move questions. The page stays where it was, the form
  or confirmation closes, and the numbers follow
- [ ] Delete a question and open another question page at once, before the reload has answered: the new
  page keeps its own questions

## Phase 86a — Accept a rewording / answer change from the feedback inbox and panels

Scripted API coverage lives in `backend/phase86a-test.js` (32 checks, all passing),
which spawns its OWN backend (`phase86a-launch.js`, stubbing Safe Browsing to flag
`unsafe-sentinel` URLs and neutralising the per-user limiters) on PORT 5096, builds
throwaway users/communities/graphs with SQL and the real HTTP endpoints, uses real
question/answer text from `backend/test-files`,
then cleans up every row. Re-run: `node phase86a-test.js` (5096 free; dev DB migrated).
The phase73 (49), 75c (30), 77 (46), 78a (57), 78b (47), 79a (42), 80b (106), 80c (66),
82 (68), 84 (64), 85a (64), 85b (54), 85d (59) and security (71) suites still pass;
`frontend/ npm run build` passes. Owner-only; curated communities only. No change to
the importer, the Terms, the Privacy Policy or InfoPage.

### 86a-1 — Schema and shared write core
- [ ] `npm run migrate` runs twice cleanly; `feedback_items` has `applied_at TIMESTAMP`
  and `applied_batch_id INTEGER REFERENCES change_batches(id) ON DELETE SET NULL`
- [ ] `utils/applyEdits.js` (`applyRename`, `applyAnswerEdit`) holds the lock + legal
  recheck + write + change-history record of a rename and an answer edit, inside the
  caller's transaction; `renameConcept`, `editWebLink` and the Accept endpoint all use
  it, so the same change by hand and by Accept records the identical event (before,
  after, path, text). `renameConcept`/`editWebLink` responses and error codes are
  unchanged

### 86a-2 — The plan (`utils/feedbackPlan.js`)
- [ ] `planDecisions(items)` returns a plan per item `{ action, blocked, changes,
  changedSince, alreadyThere, places, needsAffirm }` in a FIXED number of queries (1 and
  30 items use the same count)
- [ ] For an answer, a field counts as a reader change only if the proposal differs from
  the snapshot (trimmed, empty equals missing); the "Now → Suggested" for each change is
  the live value → the proposal
- [ ] Special cases: changedSince (snapshot differs from live, Accept still works);
  alreadyThere (live equals the suggestion exactly → Mark incorporated); answer with no
  reader change (only a comment); name_taken (another concept has the wording, no
  Accept); places > 1 (a concept in several placements, all change); answer removed
  (blocked); legal hold on the question or answer (blocked)

### 86a-3 — The accept endpoint (`POST /api/feedback/:id/accept`, owners only)
- [ ] A rewording: the concept gets the new text in every placement, one `accept_feedback`
  batch with one `question_reworded` per placement, status `incorporated`, `applied_at`
  and `applied_batch_id` set, the optional reply posted
- [ ] An answer change: the form sends all five fields; only the two that differ from the
  snapshot are applied; a third field an owner changed by hand before accepting keeps the
  hand change; a comment taken away is removed; a new address needs the affirmation (400
  `affirm_required` without it) and is Safe-Browsing-checked (403 `unsafe_url`)
- [ ] `seen` out of date → 409 `changed_meanwhile`, nothing written (not the status, the
  reply, or any batch); two owners accepting at once → one 200, one 409 `not_open`, one
  batch
- [ ] Codes: 403 `curated_owner_only` (reader, the author, a contributor, the site admin
  who is not an owner), 401 (guest); 409 `archived` / `hidden` / `not_open` /
  `name_taken` / `answer_removed` / `legal_hold` / `changed_meanwhile`; 400
  `nothing_to_apply` (comment, new question, already there) / `affirm_required`
- [ ] `decision` is returned on open items only to a community owner (not a reader, the
  author, a contributor, the site admin, or a guest); the inbox also returns `proposal`
  and the suggested questions; legally-removed text is withheld from `proposal` and
  `decision` as from the snapshot
- [ ] After accepting, re-importing the same file keeps the accepted text with no
  conflict; a file that also changes that question lists a conflict and keeps Orca's text
- [ ] "What changed" shows the rewording and the edited answer; the owner's data export
  lists the `accept_feedback` batch

### 86a-4 — Interface (build + browser)
- [ ] `components/FeedbackChange.jsx` (with `utils/wordDiff.js`) shows what would change,
  the same for owners and readers: Now / Suggested with changed words underlined (not
  coloured) for an owner, Before / Suggested for a reader or a decided item, only the
  answer fields that differ from the snapshot, and the special-case notes. Used in the
  inbox and both panels
- [ ] `components/FeedbackDecision.jsx` shows the owner's buttons in the inbox, a card's
  panel and a page's panel: the affirmation when the address changes, and Accept /
  Decline / Mark incorporated / Reply / (inbox) Open the question; after a decision the
  item stays and says what happened
- [ ] The affirmation sentence is one shared constant (`LINK_AFFIRMATION`) used by
  `CardAnswerSection`, `CardLinksSection` and `FeedbackDecision`
- [ ] For everyone, an answer suggestion lists only the fields that differ from the
  snapshot
- [ ] After an accepted rewording, the new text shows in open tabs and their names (the
  rename-by-hand signal); leaving the inbox shows the changed page; all controls are
  `<button>`s, inline styles with explicit fontFamily, no colored buttons, emoji or
  italics; `npm run build` passes

## Phase 86b — Suggest a paper, accept papers and new questions

Scripted API coverage lives in `backend/phase86b-test.js` (71 checks, all passing),
which spawns its OWN backend (`phase86b-launch.js`, stubbing Safe Browsing + the OG
title fetch and neutralising the per-user/IP limiters) on PORT 5094, builds throwaway
users/communities/graphs with real question/answer text from
`backend/test-files`, drives the HTTP endpoints,
and cleans up every row. Re-run: `node phase86b-test.js` (5094 free; dev DB migrated).
Owner-only; curated communities only. The phase73 (49), 75c (30), 77 (46), 78a (57),
78b (47), 74c, 75b, 79a, 80b, 80c, 82, 84, 85a, 85b, 85d, 85e, 86a and security suites
and `frontend/ npm run build` still pass.

### 86b-1 — Schema and shared write core
- [ ] `npm run migrate` runs twice cleanly; `feedback_items`' kind CHECK allows
  `new_answer` and every kind already present in rows (the live table's older, wider
  check is not narrowed); `feedback_suggested_nodes` has `answer_publisher VARCHAR(200)`
- [ ] `utils/applyEdits.js` gains `applyAddAnswer`, `applyCreateChild`, `applyCreateRoot`
  — the locked write-and-record core of adding an answer, a child question and a root
  question, each taking the caller's client and a `recorder` (so several adds share one
  batch). `addWebLink`, `createChildConcept` and `createRootConcept` call them and behave
  exactly as before (open communities too); the phase73/75c/77/78a/78b/security suites
  pass unchanged

### 86b-2 — `new_answer`: a paper that answers the question
- [ ] A reader can suggest a paper (kind `new_answer`, proposal `{ url, comment, title?,
  publishedOn?, publisher?, isAuthor? }`): address and comment required, the rest
  optional; the URL rides Safe Browsing. A paper already on the question (same trimmed
  address) → 409 `already_answers`, and the card form says so and does not post
- [ ] An owner accepts (403 `curated_owner_only` for a reader, a contributor and the site
  admin who is not an owner; 401 for a guest): the paper becomes an answer owned by the
  accepting owner, one `answer_added` event in one `accept_feedback` batch, the item
  `incorporated` with `applied_at`/`applied_batch_id`; the same paper added by hand
  records the same event. Accept without the affirmation → 400 `affirm_required`
- [ ] A paper with only an address and comment: accept without the date/venue → 400
  `fields_missing`; with them filled in (`filled.answer = { publishedOn, publisher }`) it
  is added; a missing title is fetched from the page
- [ ] A paper added between suggesting and accepting is not added a second time (the plan
  says already there; a tx race says `changed_meanwhile`)

### 86b-3 — New questions (`new_child`): accept a branch
- [ ] A branch of three levels with two answers is added in one `accept_feedback` batch
  (3 `question_added` + 2 `answer_added`), each question at the right path, each answer on
  the right question; on the community root list too (new roots; response `rootList`)
- [ ] The spec's table: a question already on the page (`here`) is reused, its answer and
  sub-questions go below the existing one and it is not added again; one deleted there
  before (`restored`) is brought back; one that stands elsewhere → blocked
  `exists_elsewhere`; the same question twice → blocked `suggested_twice`; a legally-held
  question → blocked `legal_hold`; all of it already there → action `done`, `alreadyThere`
- [ ] A failure at the last question of a branch rolls the whole accept back (nothing
  added, the suggestion stays open); two owners accepting at once → one 200, one 409, one
  batch; the same address twice in one suggestion is checked and fetched once (both added)
- [ ] `planDecisions` runs the same number of queries for an inbox of 1 and of 30 items;
  `needs` and `state` appear in no response to a reader, a contributor or a guest

### 86b-4 — The importer must not add the same paper twice
- [ ] Importing the sample without two answers, adding those two papers by hand with other
  comments, then importing the whole file: each file answer CONNECTS to the existing one
  (mapped to its link id), Orca's wording stays, the file's tags/links apply, it counts as
  kept ("already added in Orca") with no conflict and no second copy; the same file again
  changes nothing; after the owner deletes one, a re-import leaves it deleted

### 86b-5 — Interface (build + browser)
- [ ] `FeedbackChange.jsx` renders a suggested paper (`new_answer`: title linked, venue ·
  date, comment, author note) and a branch's suggested questions (`new_child`) as a tree
  with per-node state notes ("Already here", "This was removed here before…", "already in
  the graph under another question") from the owner's decision — one component for the
  inbox and the page panel (the duplicate `NodeView`s removed)
- [ ] `FeedbackDecision.jsx` shows, for an add, the fields still needed ("Published in,
  needed to accept" / "Publication date, needed to accept"), the affirmation once, Accept,
  and the message afterwards ("Accepted. The paper was added…" / "Accepted. N questions
  and M answers were added…")
- [ ] `FeedbackPanel.jsx` has a second button, "Suggest a paper that answers this" (guests
  are sent to log in), opening a form (address, "What does the paper answer?", optional
  title / Published in / date / a comment for the owner, an "I am an author" tick)
- [ ] `PageFeedbackPanel.jsx`'s branch answer editor has a "Published in" field (stored on
  `feedback_suggested_nodes.answer_publisher`); the page behind reloads in place after an
  accept, including the root list; `npm run build` passes

## Phase 87a — How this graph is made (choices page, discussion, cross-community links)

Scripted API coverage lives in `backend/phase87a-test.js` (76 checks, all passing),
which spawns its OWN backend (`phase87a-launch.js`, stubbing Safe Browsing on
"unsafe-sentinel" and neutralising limiters) on PORT 5196, builds throwaway
users/communities/graphs with SQL and the real HTTP endpoints, uses the real choices
file (`choices()` in `backend/test-files`, 16 choices) and a graph about these choices
(`choicesAsGraph()`), then cleans up every row
(concepts first — the concepts→communities FK is RESTRICT, not CASCADE). It purges
leftover `p87-%` communities at startup because the cross-community reads search all
curated communities. Re-run: `node phase87a-test.js` (5196 free; dev DB migrated).
Curated communities only; reading-only for the graph. The 74c (39), 75c (30), 78a (57),
84 (64), 85a (64), 85b (54), 85d (59), 85e (30), 86a (32), 86b (71) and security (71)
suites still pass, as do 73, 75a, 75b, 77, 78b, 79a, 80a, 80b, 80c, 81, 82, 83 and 85c; `frontend/ npm run build` passes. No browser driver assertion is
scripted here; see the browser notes below.

### 87a-1 — Schema
- [ ] `npm run migrate` runs twice cleanly, also on a database in the live shape (no new
  columns before the run). `communities` gains `choices_sheet JSONB`. `feedback_items`
  gains `choice_key VARCHAR(60)` and `choice_version INTEGER` with index
  `idx_feedback_items_choice (community_id, choice_key)`. `community_choice_versions`
  exists: `id`, `community_id` (FK CASCADE), `choice_key`, `version`, `question`, `here`,
  `result`, `way`, `way_key` (indexed), `started_at`, `ended_at` (NULL = current),
  UNIQUE `(community_id, choice_key, version)`, and the partial unique index
  `idx_choice_versions_current` keeping exactly one current version per choice

### 87a-2 — The file and the public read (`GET /api/communities/:slug/how`, guest)
- [ ] The real choices file imported into an empty community and into a community with a
  graph: 16 choices in the right groups and file order; before and after the choices
  import the concepts / edges / concept_links / tag_groups / change_events counts and
  newest ids are unchanged (the import changes nothing in the graph)
- [ ] A dry run previews `counts.choices / choicesNew / choicesChanged / choicesGone` and
  writes nothing
- [ ] An `orca-import/1` file may carry a `choices_sheet` block: the graph and the choices
  apply in one transaction; a mistake in the block refuses the WHOLE file (graph
  included); a file with no block leaves the choices page as it is
- [ ] Validation: a bad key (characters), a duplicate key, a missing `here`, a bad `way`,
  over-limits — reported together (one message each) with 400 `invalid_import`, nothing
  created. An unsafe address (Safe Browsing) is left out with a warning and the choice is
  kept with its `way` cleared
- [ ] `/how` sends no user name and no user id, as a guest and as an owner; `GET
  /communities` and `GET /communities/:slug` never carry `choices_sheet`
- [ ] States: a community that never had an import, a link or a file → `blank`; a tool
  link but no choices file → `no_choices`; a file present → `full`

### 87a-3 — Versions
- [ ] A changed file gives a NEW version for each choice whose `here` changed (the old
  version gets `ended_at`), and updates the others in place (a new number in `result`, a
  reworded `question`, or a newer address — no version change, no date change)
- [ ] Re-importing the same changed file changes nothing (0 new / 0 ended)
- [ ] A choice missing from a later file ends; re-adding it is the next version
- [ ] The partial unique index keeps exactly one current version per choice (a second
  current insert is refused)

### 87a-4 — Discussion of a choice
- [ ] `POST /api/feedback` with `{ communityId, choiceKey, kind: 'general', comment }`
  creates a comment on the choice's current version (the server sets the version); 401
  for a guest; 404 `unknown_choice` when the choice has no current version; 403
  `curated_only` in an open community
- [ ] `GET /api/feedback/choice?communityId=&key=` returns the comments (same shape as a
  card) with each item's `choiceVersion` and the choice's `versions`; reply, vote, edit,
  delete, owner mark-incorporated / decline / reopen / hide all work; an owner reply locks
  the thread
- [ ] Comments on version 1 stay with it after the choice changes (a new comment belongs
  to the new version); the `/how` `comments` count is every visible comment on that version,
  decided ones included, for the current and for each earlier version; each comment keeps a snapshot of what had come out then (for "When this was
  written" when the number has changed)
- [ ] A choice comment appears in NO root-question list or count: the page panel list
  (`GET /feedback/page`), its count, and the per-card counts all exclude it (they filter
  `kind = 'new_child'` / `edge_id = ANY`)
- [ ] The owner inbox shows it with `nav.kind = 'choice'` and the choice's question ("On a
  choice" / "Open the choice"); when a later file drops the choice, its comments move to
  Archived and are read-only (409 `archived` on a write)

### 87a-5 — The links between a graph and the shared community
- [ ] On a choice, "Other ways of doing this" opens the card in another curated community
  whose answer has the same `way` address (oldest answer wins; the version in a GitHub
  blob URL does not count, other addresses must be equal); the falls-back-to-an-earlier-
  version case; a different `#fragment` / file / repo / owner does not match; a non-GitHub
  address matches only when equal
- [ ] On an answer (any curated community), `usedIn: [{ name, slug, key, until }]` lists
  curated communities whose choices cite this paper (active first, then "used before … ,
  until <date>"); the community itself is excluded; version-insensitive match works with a
  different blob ref; a hidden / deleted / legally-held answer or question is never matched
- [ ] Both are found with a fixed number of queries per page (`attachUsedIn` is one query;
  `cardForWayKey` is one query per choice)
- [ ] An example resolves its 1–2 question ids to visible cards in this community (both
  there / one there / none there); a deleted or legally-held example question is left out

### 87a-6 — Examples, comment-on-one-answer, copy, delete, export
- [ ] The comment form's "About" (a general comment with `targetLinkId`) snapshots that
  answer's title and shows "On "…""; an answer on another card is refused
  (`link_not_on_edge`); this is for every curated community
- [ ] Copying a community carries the choices and the tool link (each choice starts at
  version 1 in the copy) and no comments; a new choices file imported into the copy does
  not touch the original's versions
- [ ] Deleting a community (or a user) with choice comments works; the data export
  includes a user's choice comment (an authored feedback item)
- [ ] Saving the tool link keeps the other stored method parts (the `/how` owner form
  resubmits the whole method set plus the new `tool_url`)

### 87a-7 — Frontend (build + browser)
- [ ] `frontend/ npm run build` passes. `/c/:slug/how` is mounted in AppShell exactly like
  `/c/:slug/changes` (shared `isFullCommunityPage` flag: no `?gtab=` rewrite, phone menu,
  active "Use Orca" link off, back button); "How this graph is made" stands beside "What
  changed" in the curated community header; `CommunityMethod` keeps only "What is
  different"; `CardAnswerSection` shows "Used in …" on answers; the choice discussion panel
  and the `ExtractionToolForm` (page + import window) use inline styles, `<button>`
  controls, no colored buttons / emoji / italics; links to other pages are `<a>`
- [ ] Browser (Edge) at 1280×900 and 375×812 — guest: community page → How → back;
  `#<key>` deep link highlights; an example and "Other ways" open a card; "Used in" →
  choice and back; "Discuss here" → login prompt. Reader: a comment, reply, vote, edit,
  delete; a comment about one answer on a card with two. After a changed file: "Since …",
  "Earlier" and both versions' comments. Owner: the inbox comment, "Open the choice",
  reply/mark-incorporated; the tool link; the import window with and without a link; a
  community with no file, one never imported, and a copy. No sideways scroll, no console
  errors
- [ ] In the discussion, Escape and a click outside do not lose a text that has been started;
  deleting asks "Yes / No"; the "2 comments" link at an earlier version opens the panel at
  that version
- [ ] The form for a comment on a card ("Something else") has "About" with "The whole
  question" and every answer; the comment shows "On “…”" on the card and in the inbox
- [ ] Inbox: a comment on a choice says "On a choice", has "Open the choice", and tells the
  owner to change the choice in the file; when the choice is no longer listed it is read-only
  under "Archived"
- [ ] Import window: with no tool link from the owner or the file it asks for one; a link
  without http(s) stops before anything is imported; with a link it does not ask
- [ ] In a copy, "Change the link" also has "What is different from the original"; saving one
  keeps the other
- [ ] The sentence under "Extraction Tool" names only what is there: "…that this tool was
  used, or that the choices below were followed", only one of the two, or "…how this graph
  was made"
- [ ] "Used before in …, until <date>" shows the same day as "Until <date>" on the choices
  page (also in a time zone west of Greenwich)

## Phase 87b — Changing a choice (the Orca side)

Scripted API coverage lives in `backend/phase87b-test.js` (72 checks, all passing), which
spawns its OWN backend (reuses `phase87a-launch.js`, stubbing Safe Browsing on
"unsafe-sentinel" and neutralising limiters) on PORT 5197, builds throwaway
users/communities with SQL and the real HTTP endpoints, uses the real changeable choices
file (`choicesChangeable()` in `backend/test-files`, 16 choices,
12 changeable), and cleans up every `p87b-%` row. Re-run: `node phase87b-test.js` (5197
free; dev DB migrated). Owners only; curated communities only; nothing in the graph, the
answers, the tags or the change history changes. The 73, 74c, 75c, 77, 82, 84, 85a, 86a,
86b and 87a suites still pass; `frontend/ npm run build` passes.

### 87b-1 — Schema
- [ ] `npm run migrate` runs twice cleanly, also on a database in the live shape.
  `community_choice_changes` exists: `id`, `community_id` (FK CASCADE), `choice_key`,
  `words` TEXT, `value` JSONB, `is_reset` BOOLEAN, `here` TEXT, `created_by` (users, SET
  NULL), `created_at`, `status` CHECK (`pending`/`used`/`withdrawn`/`replaced`),
  `decided_at`; the partial unique index `idx_choice_changes_pending` keeps one `pending`
  per `(community_id, choice_key)`, and `idx_choice_changes_community` on `community_id`

### 87b-2 — The `change` part and the page data
- [ ] `validateChoicesBlock` validates each choice's optional `change` (the table under
  "What can be changed") in both formats (`orca-choices/1` and `choices_sheet`): `kind`
  one of the seven; `value`/`min`/`max`/`options`/`text`/`text_zero`/`applies`/`note`/
  `own`/`followed` rules; every mistake reported with the choice's key; unknown extra
  fields inside `change` ignored; a file without `change` works as before
- [ ] `GET /:slug/how` gains `sourceKey`, and each choice gains `change` (without
  `followed`, with `changedInOrca: true` when `followed` is set) and `pending:
  { id, words, value, reset, here, since }` or null. No user name or id; readable for a
  guest
- [ ] `changeSentence` builds the page sentence: for `words` the text itself; otherwise
  `text` with the value put in (a date as "January 1, 2025", a list as its count, an
  option by its label, 0 as `text_zero`). `$` in a value is shown as typed (split/join,
  never `String.replace`)

### 87b-3 — The endpoints
- [ ] `POST /:id/choices/change` (owners only): `{ key, words }` / `{ key, value }` /
  `{ key, reset: true }`. Every changeable kind succeeds and the sentence on the page is
  right (words, number, date → "June 1, 2024", list → count, pick → label); `undo` leaves
  nothing and sets the row `withdrawn`; a second `undo` → 404 `nothing_waiting`
- [ ] Permissions/codes: guest 401; reader, contributor and an owner of another community
  403 `curated_owner_only`; open community 403 `curated_only`; unknown key 404
  `unknown_choice`; a `code`/`start` kind 409 `not_changeable`; not exactly one of
  words/value/reset 400 `invalid_change`; the value that is in use (or the current
  wording) 400 `same_as_now`
- [ ] Wrong shapes → 400 `invalid_change`: words for a number, a value above/below the
  limits, a date that does not exist, an empty list, a list of blanks, an unknown option,
  `reset` without `own`, words shorter than 3. Words holding `{value}`, `$&` and `<b>` are
  accepted and shown as typed (repeated spaces collapsed)
- [ ] A second change replaces the first (the old one kept as `replaced`, one `pending`);
  two saves at the same time both resolve with no 500 and leave exactly one `pending`

### 87b-4 — The whole way, copy, export, deletion
- [ ] Change → import a file whose choice has a different `here` and `change.followed` =
  the pending id: `counts.choicesTakenUp` = 1, the pending becomes `used`, a new version
  begins, the page shows "Since …" with `changedInOrca` true and the comments written
  before under the earlier version (current-version count 0); `GET /feedback/choice`
  reports the comment on v1, `currentVersion` 2, and `choiceChangeable` true. The same
  works when the choices block rides inside an `orca-import/1` file (`choices_sheet`)
- [ ] An older or unrelated file (no matching `followed`) leaves the change waiting; a
  file that drops the choice withdraws its waiting change and removes it from the page
- [ ] The counts and newest ids of concepts, edges, concept_links, tags and change_events
  are unchanged by every change, undo and re-import
- [ ] A copy carries the choices (with what can be changed) but no waiting changes and no
  `followed` (`changedInOrca` false, no `community_choice_changes` rows); the data export
  lists the user's own changes (community name, choice key, sentence, status, date);
  deleting the user who made a change leaves the row with `created_by` null and the page
  still shows it

### 87b-5 — Frontend (build + browser)
- [ ] `frontend/ npm run build` passes. On `/c/:slug/how` an owner sees "Change" at the
  end of a changeable choice's links (or "Chosen when the graph was started" / "Built into
  the tool" in gray for `start`/`code`); the form fits the kind (textarea for words/list,
  number/date/select inside the sentence with "(now …)"), shows `applies`/`note` in gray,
  has Save, Cancel and "Back to the tool's own way" when `own` is given; only one form
  open at a time; Escape closes it only when nothing is typed; an error keeps the text;
  "Change" on another choice while a form holds typed text leads back to it. Everyone sees
  a waiting change as "From the next run on: …" with `applies`; the owner also sees "Undo".
  `ImportOverlay` shows "… · 1 change made in Orca taken up". The inbox note on a
  changeable choice reads "To follow it, open the choice and press Change, …"

## Phase 88 — Threads (how questions travel through the graph)

Scripted coverage lives in `backend/phase88-test.js` (47 checks, all passing), which
tests the pure `buildThreads`/`firstPublic`/`answerText` with made-up rows (one test
per rule), then spawns its OWN backend (reuses `phase87a-launch.js`) on PORT 5198,
builds a throwaway curated graph with SQL, drives the endpoint, imports the real
`existingData()` (`backend/test-files`) into a throwaway curated community, compares with the
numbers under "Check", and cleans up every row. Re-run: `node phase88-test.js` (5198
free; dev DB migrated). Reading only; curated communities only; no migration, no new
table, no AI. The phase83 (22), 84 (64), 85a (64), 86b (71), 87a (76) and 87b (72)
suites still pass; `frontend/ npm run build` passes. The page was browser-checked in
Microsoft Edge (`playwright-core`, `channel: 'msedge'`, headless) against a production
build on PORT 5097 at 1280×768 and 375×812, as a guest.

### 88-1 — The pure function (`backend/src/utils/threads.js`)
- [ ] `firstPublic`: an arXiv month earlier than the stored date wins
  (`…/abs/2406.04093` + `2025-05-01` → `2024-06-01`); an earlier stored date is kept; a
  non-arXiv URL keeps the date; no date uses the arXiv month as the 1st
- [ ] `answerText` reuses `firstSentence`: a first sentence ≥ 60 chars stays one
  sentence; a first sentence < 60 chars adds the next; "No." stays "No."
- [ ] A paper answering 29 days later is excluded, 30 days is included (at least 30 days)
- [ ] The same paper answering a question twice counts once
- [ ] A paper that answers the very question it asked is excluded (own question)
- [ ] A question answered two levels below does not count (only the question or a direct
  child)
- [ ] A raised-by paper that is not itself in the graph (no answer anywhere) does not
  make the question "asked"
- [ ] A circle / revisit in the thread graph terminates, each paper counts once, and a
  question inside a listed tree is not listed again
- [ ] One "passed by" per parent — the one with the most besides

### 88-2 — The endpoint (`GET /api/communities/:slug/threads`, optionalAuth)
- [ ] Registered before the `/:slug` catch-all; 404 for an unknown community; 404
  `curated_only` for an open community; a guest, a reader and an owner get the identical
  payload; no user names or ids
- [ ] An empty curated community returns `asked` 0, `answered` 0 and empty lists
- [ ] A crafted graph returns the right counts: `asked`, `answered`, one grown tree
  (with its paper's own question between the paper and its answer, the next branch, and
  the first answer's first sentence), a picked (≥ 3) question with its papers, and a
  passed-by question; `Q` carries `conceptId`/`path`/`name` and `P` carries
  `title`/`url`/`month`
- [ ] Hidden, deleted and legally-held questions and answers do not show and do not count
  (absent from the whole payload)
- [ ] Counts and newest ids of concepts, edges, concept_links and change_events are the
  same before and after the read
- [ ] The real graph (`existingData()` into a throwaway curated
  community): 439 asked, 110 answered, 21 grown, 16 picked, 40 passed; the first tree is
  "How can superposition be directly manipulated in real models…" (7 papers, 1 direct)

### 88-3 — The page (`frontend/src/pages/CommunityThreads.jsx`, build + browser)
- [ ] Mounted in `AppShell` like `/c/:slug/how` (`isFullCommunityPage`: phone menu, back
  button, no `?gtab=` rewrite); a "Threads" button in `CommunityHeaderControls` before
  "How this graph is made" (curated, community page, everyone); `getThreads` in
  `services/api.js`
- [ ] The three parts render with their leads; a grown row opens into a tree and closes;
  "Show all N" reveals the rest of each part; a question is a `/concept/:id?path=` link
  that opens its card; paper titles open in a new tab; the footer links to "How this
  graph is made"
- [ ] A part with nothing is left out; with nothing at all: "No paper in this graph has
  answered a question that an earlier one asked."
- [ ] On a phone the branches indent 20px a step and stop at the fourth step; no sideways
  scroll; no console errors; inline styles, explicit `fontFamily`, no colored buttons, no
  emoji beyond ▸ ▾ ←, no italics

## Phase 89 — A note for the week, and the changes as a download

Scripted coverage lives in `backend/phase89-test.js` (116 checks, all passing). It spawns
its OWN backend (reuses `phase87a-launch.js`) on PORT 5199, builds throwaway
users/communities/graphs on the shared dev database, and cleans up every `p89-%` row.
Re-run: `node phase89-test.js` (5199 free; dev DB migrated). Four parts: (1) the
`changeExport` pure mapping (no DB); (2) the real pipeline (graph built via controllers →
`buildDigest` → `changeExport`); (3) the HTTP endpoints (server on 5199); (4) the email
(`updateEmail` pure plus one `updateSender` run). Browser-checked in Microsoft Edge
(`playwright-core`, `channel: 'msedge'`, headless) against a production build on PORT 5097
at 1280×900 and 375×812, as a guest and a throwaway owner — 25 checks, all passing;
screenshots in `docs/mockups/phase89-actual-*.png`. The 79a (42), 80b (106), 80c (66), 81
(75), 82 (68), 85c (65), 86b (71), 87a (76) and 88 (47) suites still pass; `frontend/ npm
run build` passes.

### 89-1 — Schema
- [ ] `npm run migrate` runs twice cleanly; `\d community_week_notes` shows `id`,
  `community_id` (FK communities CASCADE), `week` DATE with a CHECK `EXTRACT(ISODOW FROM
  week) = 1` (a Monday), `body` TEXT NOT NULL, `author_id` (FK users SET NULL),
  `created_at`, `updated_at`, and UNIQUE `(community_id, week)`.

### 89a-2 — The note (`PUT /api/communities/:id/changes/note`, owners; admin may only remove)
- [ ] Every code: guest → 401; reader, contributor and an owner of another community →
  403 `curated_owner_only`; an open community → 403 `curated_only`; a non-Monday, a
  garbage string and a future Monday → 400 `invalid_week`; a real Monday with no changes →
  400 `no_changes`; a 1001-char body and a non-text body → 400 `invalid_note`; a 1000-char
  body → 200; the admin setting a note → 403 (admin may only remove); the admin removing
  (empty body) → 200 `{ note: null }`; the owner removing with a blank body → 200.
- [ ] Saving a note writes NO `change_events` (the count and max id are unchanged), and is
  not in the change history, copies or the download (only the current text is kept).
- [ ] `GET /:slug/changes` gains `note: { body } | null` (no author) and `canEditNote`
  (true only for an owner, and only on a week that has changes; false for reader and
  guest); a guest can read the note.
- [ ] An import that changes nothing but dates shows one line under Other edits ("The
  dates of 40 papers were corrected"), no edited answers, and `dates_corrected` in the
  download; an edit of the date and something else is still an edited answer.

### 89a-3 — The note on the page + email
- [ ] `frontend/ npm run build` passes. `WeekNote.jsx` is mounted under the title
  (`key={community+week}`, so a form never carries to another week); it shows a grey "From
  the owners" then the text with `white-space: pre-wrap`; owners get "Edit note" / "Add a
  note about this week", which opens the form in place ("A note about this week", textarea,
  "Everyone can read it, …", an "N of 1,000" counter, Save, Cancel). Saving an empty text
  removes the note; an error keeps the text; focus moves into the field on open and back to
  the button on close; Escape closes only when nothing changed.
- [ ] Browser: as an owner add a two-paragraph note, change it and remove it (1280 and
  375); as a guest read it and see no edit control; the page matches
  `docs/mockups/phase89-note-download*.png`; no sideways scroll, no console errors.
- [ ] The email (`updateEmail.js`) shows the note between the dates and the counts, in the
  FULL form of a community section only, escaped, `$`-safe, shortened to 200 with "…",
  prefixed "From the owners: "; a section without a note shows none; collapsed (minimal)
  sections carry no note. The sender (`updateSender.js`) attaches the week's note only for
  a community section covering ONE week (`spansWeeks` false) — never a question section or
  a multi-week span (checked with a real `runOnce`).

### 89b — The download (`GET /api/communities/:slug/changes/download?format=csv|json&week=`)
- [ ] Guest-readable; `invalid_format` (not csv/json), `curated_only` (open community), 404
  (unknown slug), `invalid_week` (non-Monday/future). Without `week`, every week with
  changes oldest first; with `week`, that one. `Content-Disposition: attachment`, named
  `<slug>-changes-<week>.{csv,json}` or `<slug>-changes-all.{csv,json}`. Per-IP limit 20 in
  10 minutes.
- [ ] The content comes from `buildDigest` week by week (one `changeExport` pure function),
  so the file and the page count the same: `new_question` entries without `grouping` ==
  `counts.newQuestions`; `new_answer` answers == `counts.newAnswersOnExisting`; grouped and
  moved == the totals; tidied grouped/moved beside them in `counts.tidied` with
  `cause: "tidying"`. Verified on a made-up community and on the real graph
  (`existingData()`: 3311 new questions, 595 papers, 37 disagreements; file
  == page == change rows).
- [ ] New questions and answers come from `groups` (every answer), so a question with two
  new answers has both. Earlier wording never reaches the file (a question reworded twice →
  `questionText` only, never `from`/`to`). Removed, hidden and legally-held questions and
  answers, and questions beneath them, are absent (by text and by paper). The owners' note
  and the reasons for a change are left out.
- [ ] JSON shape: `format: "orca-changes/1"`, `community { name, url }`, `license` (CC BY
  4.0, credit, note), `generated_on`, `history_started_on`, `weeks[] { week, week_end,
  complete, counts, changes }`. `Q = { text, url }` (today's wording + the card address,
  root-to-parent), `A = { text, paper, disagrees? }`, `under` null at the top level,
  `previously_under` the name of today or null.
- [ ] CSV: one line per change and one per answer when a change has several; columns `week,
  change, question, question_url, under, previously_under, answer, paper_title, paper_url,
  publisher, published_on, disagrees, first_answer, cause`; UTF-8 with a BOM, every field
  quoted, quotes doubled, line breaks inside a text flattened to a space, and a field
  beginning with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`.
- [ ] The page shows "Download these changes" at the very end (also when a list is open;
  never when the community has no changes): a line for the week shown and, when more than
  one week has changes, "Everything since <date>"; each with "Spreadsheet (CSV)" and "Data
  (JSON)" as plain `<a … download>` links; then the CC BY 4.0 reuse line. Browser: all four
  files download, open, parse, and do not contain the owner note.

### 89 — Data export
- [ ] `GET /api/users/me/export` adds `contributions.week_notes` (community, week, text,
  dates) for the notes the user wrote last; `.catch()` like its neighbours.

## Phase 90 — What people changed, for the next run

Scripted coverage lives in `backend/phase90-test.js` (139 checks, all passing). It spawns
its OWN backend (`phase90-launch.js`) on PORT 5190, refuses to run when `DATABASE_URL` is
set, and removes everything it made. Part 1 is a small community for every rule; part 2 is
the trial with the real graph, which only reads
`existingData()` in `backend/test-files`. Re-run:
`node phase90-test.js` (a few minutes; `SKIP_TRIAL=1` runs part 1 alone). No migration.
Do not run it beside a test that runs `migrate.js` (85a, 85e): the table locks can stop an import.

### 90a — `GET /api/communities/:slug/edits?source=`
- [ ] Codes: source missing, empty, given twice or over 255 characters → 400
  `invalid_source`; unknown community → 404 without a code; open community → 404
  `curated_only`; nothing imported from this source → 404 `no_import`. Goes through
  `choicesLimiter`; guest, reader, contributor and owner get the same answer
- [ ] Right after an import every list is empty. Then each kind of change is listed:
  reworded; moved (under a known question, under one added by hand, to the top level);
  removed (by id, or by number when added by hand; all beneath a removed one too); added
  (a contributor's question and answer as well); answers edited, removed, added
- [ ] A change that is undone, or carried by an import, leaves the list. Publisher alone is
  not "edited"
- [ ] Nothing removed, hidden or legally held comes with its text; no user names, and only the
  fields of the format. What stands beneath a legally held question is listed as removed, not
  as moved to the top level
- [ ] An answer without a row is left out when its question is removed, in the original and in
  a copy. In a copy `last_import` is null until its first own import
- [ ] A second source in the community: what the other source brought is "added"
- [ ] Four queries, whatever the size

### 90b — The import
- [ ] `orca`: `"12"`, 1.5, 0, -1, true, 99999999999 and the same number on two questions →
  400 `invalid_import`, nothing changed; missing or null is none
- [ ] An added question in the file with its number is connected: not new, no change event,
  `counts.connected`. Reworded, moved or removed while the run was going on: the person's
  version stays. What was grouped under it is not a conflict
- [ ] A number from another community (also in a copy), a taken one and an unknown one are
  ignored, and the question is matched by its text
- [ ] What is gone here already, and its answers, are not under "No longer in the source"; what
  is still here and left out of the file is, and ticking it still removes it
- [ ] A file without `orca` gives the same preview as before, and no `connected` in the counts
- [ ] The preview shows "Added here, now known to the tool" only when it is not 0 (Edge, 1280
  and 375 wide, no sideways scrolling, no console errors)

### The trial with the real graph
- [ ] After the changes of the spec: reworded 1, moved 4, removed 6, added 2; answers edited 1,
  removed 1, added 2. The file made from them, with two new papers: 1 new question, 2 new
  answers, 1 version kept, 2 connected, no conflict, nothing no longer in the source
- [ ] After that import nothing stands there twice, the history has the new question and its
  two answers, and the same file again changes nothing

## Phase 91 — AI-written sentences above a section of "What changed"

Scripted coverage lives in `backend/phase91-test.js` (122 checks, all passing). It spawns its
OWN backend (`phase90-launch.js`) on PORT 5191 (5192 for part 2 alone), refuses to run when
`DATABASE_URL` is set, and removes everything it made. Part 1 is a small community for every
rule; part 2 is the real graph with the three sentences in
`backend/test-files/phase91-sentences.json`. Both can run side by side:
`SKIP_TRIAL=1 node phase91-test.js` and `SKIP_SMALL=1 node phase91-test.js`. Do not run them
beside a test that runs `migrate.js` (85a, 85e).

### 91-1 — Schema and import
- [ ] `npm run migrate` runs twice cleanly; `\d import_sentences`: `community_id`, `source_id`
  (both CASCADE), `section` with its CHECK, `text`, `edge_ids`, `basis` JSONB, `position`,
  `hidden_at`, and the index on `community_id`
- [ ] Every wrong value → 400 `invalid_import` and nothing changed: not an array, 401 entries,
  a wrong section, a text that is empty, over 400 characters or not text, no questions, four,
  the same one twice, one that is not in the file. 400 entries and 400 characters are fine
- [ ] Without the field the preview is as before (no `counts.sentences`); in the file but not in
  `provides`: ignored with one warning; an empty list in `provides` takes all away
- [ ] Left out and counted in `linksLeftOut`: a cited question that is not available here or has
  no answer in the file; a new sentence on an answer that is not here
- [ ] The same file again: same rows, no event, no batch, "last updated" does not move. A new
  wording is a new sentence. A copy does not take them along

### 91-2 — Which week, and when it is shown
- [ ] In the week whose list of that section holds all cited questions, whenever the file came; a
  question of another week, or an older question with only a new answer, does not count; of
  several the first in the file
- [ ] Gone, and back again: a cited question removed / brought back; the comment of any of its
  answers changed by an owner / put back (also after the next import carried the correction and
  the old sentence: it stays away until then); a legal removal of question or answer / restored.
  Its only answer removed: gone. A reworded question or a further answer changes nothing
- [ ] `GET /:slug/changes`: `digest.sentences` (`{}` when none), `canHideSentences` true only for
  an owner and the admin; never the basis, never a hidden sentence. The cached digest is not
  written to. The download and the emails are byte for byte the same with and without sentences

### 91-3 — Taking one away (`POST /:id/changes/sentences/:sentenceId/hide`)
- [ ] Guest 401; reader, contributor and an owner of another community 403 `curated_owner_only`;
  open community 403 `curated_only` (the admin too); unknown, malformed or another community's
  sentence 404 `sentence_not_found`; owner and admin 200, twice is fine
- [ ] It stays away when the same file comes again, also when its question was removed at an import
  in between

### 91-4 — The page (Edge, 1280 and 375 wide; guest, reader, owner)
- [ ] On the tile: "AI-written", the sentence, then all questions it cites, two or three; in an
  opened list also "Drawn from:" with the questions as links; the numbers stay as they are
- [ ] Owners see Remove, with its question in place; a double click on it sends nothing; Cancel;
  "Yes, remove" → the tile shows its two newest again, also after a reload; a request that fails
  shows its message
- [ ] 400 characters without a space do not push the page sideways; no console errors
- [ ] The import preview shows "AI-written sentences" only when it is not 0

**END OF TESTING CHECKLIST**
