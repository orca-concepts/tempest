# Phase 79 — What changed: weekly page and public change data

**Status:** specified December 25, 2026, not yet built. Builds on the change history in `PHASE_78_CHANGE_HISTORY.md`.

## Why

Let researchers see how their field is moving: what was asked, what was answered and where the activity is, week by week, with links into the graph. The digest emails (next phase) will reuse the engine built here.

- **79a** — the weekly page (this is ready to build)
- **79b** — public change data (waits for a Terms change, see below)

## Decisions (December 25, 2026)

- Curated communities only. Open to guests, like the communities themselves.
- **Highlights are picked by rules, not AI.** Every one can be traced to the graph.
- **The page never shows anything a reader cannot see in the graph today.** The Terms say removed questions are hidden from view, so the page counts removals but does not show what was removed. This applies to past weeks too: a question added in week 1 and removed in week 3 disappears from week 1's page. It also means legally removed content never appears.
- **Net changes, not a log.** A question added and reworded in the same week is one added question with its final wording. A question moved and moved back is not a change.
- **Papers new to the field and older papers added late are told apart**, so filling gaps in the graph is not mistaken for new research.
- Usernames are not shown.

---

> **Superseded by Phase 82 (December 28, 2026, `PHASE_82_WHAT_CHANGED_DASHBOARD.md`).** The page below is replaced by a dashboard (count cards that open complete lists, example tiles, and "All changes by parent question"); the engine gains `lists`, `totals.grouped`/`intermediates`/`newAngles`, and a `byParent` structure, and the API gains `weeks`. **The "moved" count no longer includes grouped questions**: a question still beneath its old parent with a new intermediate inserted above it is **Grouped**, not Moved; only a question that left for a different parent is Moved. `edits.moved`/`totals.moved` hold moves only. `highlights` and `groups` are still produced for compatibility.

## 79a — The weekly page

### Address

- `/c/:slug/changes` — the most recent week that has changes
- `/c/:slug/changes/:week` — one week, where `:week` is its Monday, `YYYY-MM-DD`

A week runs Monday 00:00 UTC to the next Monday 00:00 UTC. The current, unfinished week is allowed and labelled "so far".

### The engine: `backend/src/utils/changeDigest.js`

`buildDigest(client, { communityId, from, to })` returns the digest for any period. The page uses weeks; emails will later use a day or a single batch, so nothing in it may assume seven days.

**Compute it by replaying, not by reading events one at a time:**

1. Replay the community's `change_events` in `id` order into two states: just before `from`, and just before `to` (by the event's `created_at`). A state holds each question's place (path), wording, tags, raised-by and answers, keyed by edge id and link id.
2. `baseline` and `copy` batches are the starting point, never changes. If `from` is earlier than that batch, start from the state it wrote.
3. The digest is the difference between the two states. Added-then-removed, moved-and-moved-back and reworded-twice resolve themselves.
4. Join to the live tables. Drop any question that is not visible now: its edge deleted or hidden, its edge or concept legally held, or any ancestor edge on its path the same. Drop any answer that no longer exists, is legally held, or sits on a dropped question. Count what was dropped as `sinceRemoved`.

Replay events whose `legal_removal_id` is set so the states stay correct, but never output their text; step 4 removes them.

Put the replay in one exported function and have `phase78a-test.js`'s replay check use it, so there is one replay implementation.

Cache the result in memory, keyed by community, period, the community's highest event id, its number of legally marked events, and the current time rounded to the minute. Keep at most 200 entries.

### What a digest contains

**Counts:** papers new to the community (distinct trimmed URLs not present at the start of the period), split into *recent* and *older*; new answered questions; new open questions; new answers on questions that already existed.

- *Recent* means published within 60 days before `from`, or later. Everything else with a date is *older*. Papers with no date are counted separately and shown only if there are any. Keep 60 as one named constant.
- *Answered* and *open* follow the existing rule: a question is open when neither it nor any visible question beneath it has an answer.

**Highlights,** each a list of links with a short reason:

1. **Most new work** (up to 3 goals). Start at the root and count additions (new questions plus new answers on existing questions) under each child goal. While one child goal holds at least 60% of them, step down into it. Then list the child goals of where you stopped, most additions first, with at least 2 each. With several roots, treat them as children of one invisible root. If this gives nothing, leave the heading out.
2. **Disagreements** (up to 5): new answers carrying a tag whose value label is "Dispute" (any group, ignoring case).
3. **Open questions with a first answer** (up to 5): questions that existed and were open at the start, and are answered at the end. List only the deepest one on each path.
4. **New goals** (up to 3): questions added in the period that have visible sub-questions at the end.

When there are more than the limit, say how many more. Leave out empty headings. If all four are empty, leave out the whole "At a glance" section.

**All changes:** additions grouped by their current parent goal, most additions first. Each group shows its goal and the goal above it. Under it, each new question or new answer on an existing question:
- the question (links to it in Orca)
- each answer's comment, then the paper's title (links to the paper), "Published in" and date
- "Open question" when it has no answer, and "New paper on an existing question" where that applies
- a "Dispute" chip where that applies

A new goal and its new sub-questions appear once each: the sub-questions in the goal's own group, the goal in its parent's group.

**Edits to the graph:**
- moved questions: the question, and "from [old goal] to [new goal]" ("a goal since removed" if the old one is not visible now)
- reworded questions: earlier and new wording
- edited answers: the question, and which fields changed, without old values
- counts only: questions removed, answers removed, questions brought back, questions and answers whose tags or raised-by changed

### API

`GET /api/communities/:slug/changes` and `GET /api/communities/:slug/changes?week=YYYY-MM-DD` (`optionalAuth`; register before `/:slug`).

- Returns `{ community, week, weekEnd, isCurrentWeek, previousWeek, nextWeek, lastChangedAt, historyStartedOn, digest }`. `previousWeek` and `nextWeek` are the nearest weeks that have changes, or null.
- 400 `invalid_week` (not a date, not a Monday, or in the future). 404 for an unknown slug, or an open community (`curated_only`). A week with no changes returns 200 with empty lists. A community with no changes yet returns 200 with `week: null`.
- `lastChangedAt` is the newest batch that is not `baseline` or `copy`.
- No usernames, user ids or batch ids in the response.

`GET /api/communities/:slug` also returns `lastChangedAt` for curated communities.

### Page: `frontend/src/pages/CommunityChanges.jsx`

Mounted in `AppShell.jsx` the way the static pages are (full width, no sidebar), for `^/c/[^/]+/changes(/\d{4}-\d{2}-\d{2})?$`. This must not collide with the existing `/c/:slug` deep link.

Top to bottom, in one readable column (about 760px):

1. "← [Community name]", linking to `/c/:slug`
2. Title "What changed", then the dates, for example "December 21–27, 2026", with "so far" for the current week
3. "← Earlier week" and "Later week →" (buttons; hidden when null)
4. The counts — one line each with a small change icon (Phase 80c), zeros left out; under the new-questions line, the recent/older/undated split in muted text. (This replaced the single counts sentence.)
5. **Highlights** (Phase 80c, replacing "At a glance"): the digest's `topChanges`, each with its change icon, label, question/goal link, finding and paper. Each names its goal or question; clicking it scrolls to that item further down when it is on the page, and otherwise opens it in Orca (a move opens its destination goal). Heading "Highlights", or "Changes" when the list covers every change
6. **All changes:** the groups. A group with more than 8 items shows the first 8 and a "Show all N" button. With more than 40 groups, show 40 and a "Show all N goals" button
7. **Edits to the graph**, closed by default when it has more than 10 rows
8. If `sinceRemoved` is above zero: "N items from this week have since been removed."
9. If the history began after the week started: "Changes have been recorded since [date]."

Links to questions use `/concept/:id?path=<root-to-parent ids>` and open in the same tab. Links to papers open in a new tab with `rel="noopener noreferrer"`. Give each group and item a stable `id` so an email can link straight to it (`#q-<edgeId>`), and scroll to it on load once the data has arrived.

House style: Georgia stack, inline styles, black text on warm off-white, underlined links, plain grey chips. No charts. (Phase 80c relaxed "no colored badges" for the six small change icons only — `ChangeIcon.jsx`; buttons, chips and everything else stay as they are.) Each "All changes" question and "Edits to the graph" row carries the matching icon, and moves are combined by destination with a "Show" button.

**On the community page** (`Root.jsx`), under the title and above any "Copied from" line, curated communities show "Last updated December 24, 2026". Nothing is shown when `lastChangedAt` is null. (Phase 80c moved the "What changed" link out to a header button in `CommunityHeaderControls`, after Share, always shown; only the date remains under the title.)

---

## 79b — Public change data (blocked, not yet specified in detail)

**Blocked on the Terms.** As written, users license Orca to display their content "for as long as the Content is on the Website", readers may save one copy for personal use, and the Privacy Policy says the database is not public. A public dataset that others can analyze, and that includes earlier wording and removed items, needs those changed by the attorney first, including which license the data is offered under.

Direction, once that is settled:
- A download per curated community: the current graph and the change history, without usernames or user ids, and without anything under a legal removal.
- A weekly copy on GitHub as a **release file that is replaced**, not as commits, because a commit keeps legally removed content in its history forever. A scheduled GitHub Action fetches the public download, so Orca holds no GitHub credentials.
- Before it ships: let the admin legal tool target an answer an owner has already removed (its history has no `concept_links` row).

---

## Not in this phase

Emails, subscriptions, scheduled jobs, public downloads, AI-written summaries, open communities, a history view for single questions, and preview images for shared links.
