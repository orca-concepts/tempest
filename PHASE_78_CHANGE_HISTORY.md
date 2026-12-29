# Phase 78 — Change history and lead owner

**Status:** specified December 25, 2026, not yet built.

## Why

Orca keeps almost no record of how a community changes. A rename overwrites the old wording, a move overwrites the old place, a removed answer is hard-deleted. Later steps need that record:

- a weekly "what changed" page and public data (step 2)
- subscriptions and update emails (step 3)
- owners running the extractor regularly, with their edits fed back to it (step 5)

This phase builds the record itself and makes ownership safe enough to invite other owners. It adds no page, no email and no public endpoint.

## Decisions (Miles, December 25, 2026)

- Curated communities only.
- Subscriptions (later) are for account holders only.
- Owners pay for their own extractor runs, with their own API key on their own computer or repository. **Orca never receives, stores or uses a model API key, and never calls a model.** Everything from a run arrives through the existing import.
- Any import may therefore come from a different owner than the last one. Every batch records who made it and which import it was.

---

## 78a — Change history

### Schema (`migrate.js`, idempotent)

**change_batches** — one row per user action (one import = one batch)

| Column | Type | Notes |
|---|---|---|
| `id` | SERIAL PK | |
| `community_id` | INTEGER NOT NULL, FK communities, CASCADE | |
| `user_id` | INTEGER, FK users, SET NULL | NULL for baseline |
| `source` | VARCHAR(20) NOT NULL | CHECK `user`, `import`, `baseline`, `copy` |
| `action` | VARCHAR(40) NOT NULL | e.g. `add_question`, `group`, `import` |
| `import_run_id` | INTEGER, FK import_runs, SET NULL | imports only |
| `created_at` | TIMESTAMPTZ NOT NULL DEFAULT now() | |

Index `(community_id, created_at)`.

**change_events** — one row per change

| Column | Type | Notes |
|---|---|---|
| `id` | BIGSERIAL PK | |
| `batch_id` | INTEGER NOT NULL, FK change_batches, CASCADE | |
| `community_id` | INTEGER NOT NULL, FK communities, CASCADE | |
| `kind` | VARCHAR(40) NOT NULL | CHECK, list below |
| `concept_id` | INTEGER | the question; no FK |
| `edge_id` | INTEGER | the question in its place; no FK |
| `link_id` | INTEGER | the answer; no FK, because answers are hard-deleted |
| `path` | INTEGER[] | concept ids root to this question, **including the question itself** (`graph_path \|\| child_id`), after the change |
| `question_text` | TEXT | the question's wording after the change |
| `before` | JSONB | |
| `after` | JSONB | |
| `legal_removal_id` | INTEGER, FK legal_removals, SET NULL | see "Legal removal" |
| `created_at` | TIMESTAMPTZ NOT NULL DEFAULT now() | |

Indexes: `(community_id, created_at)`, `(edge_id)`, `(link_id)`, `(batch_id)`, GIN on `path`.

Note `path` differs from the house `graph_path` convention (which ends at the parent). Comment this in the code wherever it is written.

**Phase 82a (December 28, 2026)** adds two nullable columns to `change_events`:
- `reason TEXT` — why a question is where it is (why a grouping question was added; otherwise why a question was moved there). Stored on `question_added` / `question_restored` / `question_moved` events. NULL = none; an empty string `''` = a reason that was erased. Both read as "no reason".
- `new_angle JSONB` (`{ "parentEdgeId": 123, "text": "…" }`) — a side of an existing question that a newly-added question opens. Stored on `question_added` events only.

They come from the import file (optional `reason` / `new_angle` on a question — see `docs/IMPORT_FORMAT.md`) or are typed by an owner when grouping or moving (`groupUnderNewParent` / `moveIntoSibling` accept an optional `reason`, ≤300 chars, 400 `reason_too_long`). **Filling in**: re-importing the same file with reasons sets them on the question's existing `question_added` / `restored` / `moved` event **only** when that most-recent event was written by an import from the same source, carries no legal mark, and the column is still NULL — never over a person's event, a baseline/copy, an existing reason, or an erased `''`. Filling in writes no event and no batch (the week and "last updated" do not move); `counts.reasonsFilled` reports how many were filled. A third erase target type, `change_reason`, lets the admin erase a typed reason (one reason across a batch → one search result); erasing an earlier wording also clears any reason containing that exact wording. The data export lists the reasons a user typed (source `user`, not erased or legally held).

### Kinds

| `kind` | `before` | `after` |
|---|---|---|
| `question_added` | null | `{ text, tags, raisedBy }` |
| `question_restored` | null | `{ text, tags, raisedBy, answers }` |
| `question_reworded` | `{ text }` | `{ text }` |
| `question_moved` | `{ path, affectedEdgeIds }` | `{ path }` |
| `question_removed` | `{ text, path, reason, affectedEdgeIds, affectedLinkCount }` | null |
| `answer_added` | null | `{ url, title, comment, publishedOn, publisher, tags }` |
| `answer_edited` | changed fields only | changed fields only |
| `answer_removed` | `{ url, title, comment, publishedOn, publisher }` | null |
| `question_tags_changed` | `{ tags }` | `{ tags }` |
| `answer_tags_changed` | `{ tags }` | `{ tags }` |
| `raised_by_changed` | `{ raisedBy }` | `{ raisedBy }` |
| `tag_definitions_changed` | `{ group, appliesTo, multi, values }` or null | same shape, or null |

- `tags` is an array of `{ group, value }` labels, not ids, so the record stays readable after a tag is deleted.
- `raisedBy` is an array of `{ url, title }`.
- `publishedOn` is `YYYY-MM-DD` or null. With the event's own date it lets a later digest tell "new in the field" from "added to the graph".
- `reason` is `deleted`, `ungrouped` or `import_removed`.
- `affectedEdgeIds` lists every path-scoped descendant edge that moved or was removed with the question (not the question's own edge, and not descendants that were already removed before this action).
- `answers` on `question_restored`: bringing a removed question back also brings back its own answers, so list each non-legal-held one as `{ linkId, url, title, comment, publishedOn, publisher, tags }`. Record the tags and raised-by it comes back with.
- `tag_definitions_changed` is community-level: `concept_id`, `edge_id` and `path` are null.

### Rules

1. **Same transaction.** Events are written on the same client, inside the same transaction, as the change. If recording fails, the change rolls back.
2. **Curated only.** The helper writes nothing for open communities.
3. **Dry runs leave nothing**, because they roll back.
4. **No-ops leave nothing.** Saving an unchanged name, answer, tag set or raised-by list writes no batch. A batch with no events is never left behind.
5. **One event per thing the person acted on.** Moving or deleting a question with 200 beneath it is one event with 200 `affectedEdgeIds`, not 201 events.
6. **A rename is one event per visible placement** of the concept in the community, all in one batch.
7. **New items carry their tags and raised-by** in the `added` event; no separate tag events for them.
8. **Only real additions are `added`.** When an import matches a question that is already visible in that place, nothing was added: write no `question_added`, and record any tag or raised-by change as its own event.
9. **An import that creates tag groups or values** writes one `tag_definitions_changed` per group it created or extended.

### Helper

`backend/src/utils/changeHistory.js`:

- `startBatch(client, { communityId, userId, source, action, importRunId })` returns a recorder that collects events in memory
- `recorder.add(event)`
- `recorder.flush()` inserts the batch and its events (multi-row inserts in chunks, so an import of several thousand items stays fast); does nothing when there are no events

Controllers call the helper. Do not scatter INSERTs, and do not use database triggers: a trigger cannot tell a person's move from the descendant path rewrites it causes.

### Where changes happen

| File | Function | Events |
|---|---|---|
| conceptsController | `createRootConcept`, `createChildConcept` | added, or restored when a removed edge is brought back |
| conceptsController | `groupUnderNewParent` | added (or restored) for the new goal question, moved for each selected question |
| conceptsController | `moveIntoSibling` | moved for each selected question |
| conceptsController | `ungroupEdge` | removed (`ungrouped`) for the question, moved for each former child |
| conceptsController | `renameConcept` | reworded |
| conceptsController | `softDeleteEdge` | removed (`deleted`) |
| votesController | `addWebLink`, `copyWebLink` | answer_added |
| votesController | `editWebLink` | answer_edited |
| votesController | `removeWebLink` | answer_removed |
| tagsController | `setEdgeTags`, `setLinkTags` | question_tags_changed, answer_tags_changed |
| tagsController | `createGroup`, `editGroup`, `deleteValue`, `deleteGroup` | tag_definitions_changed |
| raisedByController | `setEdgeRaisedBy` | raised_by_changed |
| importController | `importGraph` | all of the above, one batch, `source = 'import'`, `import_run_id` set |
| communityCopy | `performCopy` | baseline events for the new community, `source = 'copy'` |

Several of these (`renameConcept`, `addWebLink`, `copyWebLink`, `editWebLink`) currently write with `pool.query`, outside a transaction. Move the write, the read of its "before" values (`SELECT ... FOR UPDATE`) and the recording into one transaction. Keep slow network calls (Safe Browsing, page title fetch) **outside** it. Their responses and error codes must not change.

Before building, search for any other write to `edges`, `concepts`, `concept_links`, `edge_tags`, `link_tags`, `edge_raised_by`, `tag_groups` or `tag_values` that can reach a curated community, and list what you find.

### Baseline

In `migrate.js`: for every curated community that has at least one visible edge and **no** `change_batches` rows, write one `baseline` batch with a `question_added` for each visible edge and an `answer_added` for each answer on one, skipping legal-held items, and one `tag_definitions_changed` per tag group. The added events carry each item's **actual** tags and raised-by, never empty placeholders. `after` also gets `addedAt` (the item's original `created_at`). Use set-based `INSERT ... SELECT`; the largest community has about 3,000 questions and 2,100 answers. Running the migration again adds nothing.

With the baseline, replaying a community's events in order gives its current state: questions, places, answers, tags and raised-by. Later digests ignore `baseline` and `copy` batches.

### Legal removal

The history holds copies of text, so a legal removal must reach it:

- `legalRemove` sets `legal_removal_id` on matching events in the same transaction. Concept: events with that `concept_id`. Edge: events with that `edge_id`, or whose `path` starts with the edge's full path. Link: events with that `link_id`.
- `restoreRemoval` clears it, then re-applies any other active removal that still covers those events.
- Every future reader must exclude rows where `legal_removal_id IS NOT NULL`.

Known limit, to solve before step 2 makes history public: an answer an owner already removed has no `concept_links` row, so the admin tool cannot target its history.
Solved in Phase 81 (`PHASE_81_LEGAL_LAUNCH.md`).

### Privacy

- Account deletion: `change_batches.user_id` becomes NULL; the history stays, like other contributions.
- Data export (`/me/export`): add `changeBatches` — community name, action, source, date and event count for the user's own batches.
- The Privacy Policy needs a line saying that Orca keeps a history of changes in curated communities, including earlier wording and removed items. Publish it before or with the deploy.

---

## 78b — Lead owner

Today any owner can remove any other owner, including the creator. Before inviting others to be owners, each community gets one lead.

### Schema

`community_owners.is_lead BOOLEAN NOT NULL DEFAULT false`, with a partial unique index on `(community_id) WHERE is_lead`. Backfill each community that has owners and no lead: `communities.created_by` if still an owner, otherwise the earliest owner by `created_at`, then `user_id`. Idempotent.

### Rules (both modes)

- Creating or copying a community makes that user its lead.
- Any owner may add owners (unchanged).
- Only the lead may remove **another** owner. Any non-lead owner may remove themselves.
- The lead cannot leave until they hand the role to another owner.
- The last-owner rule is unchanged and is checked first.
- If a lead deletes their account while other owners remain, the role passes to the earliest remaining owner in the same transaction. The sole-owner block for curated communities is unchanged.
- The lead has no other extra powers.

### API

- `POST /api/communities/:id/owners/remove`: adds 403 `lead_only` (a non-lead removing someone else) and 409 `lead_must_transfer` (the lead removing themselves while others remain).
- `POST /api/communities/:id/owners/transfer-lead`, body `{ userId }`, auth required, lead only. One transaction with the community's owner rows locked. 400 invalid ids or `already_lead`; 403 `owner_only` (not an owner) or `lead_only`; 404 community not found, or target not an owner.
- `GET /api/communities/:slug`: wherever the owner roster is already returned, add `isLead` to each owner. Do not widen who can see the roster.

### Interface (People overlay, `CommunityHeaderControls.jsx`)

- "Lead" in plain grey text after the lead's username.
- Lead sees **Remove** and **Make lead** on other owners. Other owners see **Leave** on their own row only.
- **Make lead** and **Leave** ask for confirmation inline, in the overlay.
- The lead's own row, while other owners exist, says "Choose a new lead before leaving."

---

## Not in this phase

A history page, any public read endpoint, the weekly page, public data files, subscriptions, emails, scheduled jobs, undo from history, and any change to the import file format.
