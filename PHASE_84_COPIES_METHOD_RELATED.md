# Phase 84: copies that can be updated, a method field, related communities

December 30, 2026. To-Do List tasks 5a, 5b and 5c, plus the one gap left from Phase 83. Curated communities only, except where stated. One migration. No change to the import file format.

## Why

We want owners to copy a graph, try a different method, and be found next to the original. Today a copy breaks at its first update, nothing says how a graph was made, and nothing connects two graphs built from the same papers.

Measured on December 30 with the real import file (3,311 questions, 2,263 answers) in a separate test database:

| Test | Today | With 84a |
|---|---|---|
| Copy a community, import the same file into the copy | 2,263 answers added a second time | Nothing added or changed |
| Owner deletes one answer, then imports the same file again | The answer comes back | Listed as a conflict, stays deleted |
| Same papers, questions in different words: what the two share | | 297 papers, 0 questions |

---

## 84a. Three corrections

### 84a-1. Keep a linked card in place until the tags have loaded (Phase 83 gap)
`showCard` (`frontend/src/utils/showCard.js`) stops correcting after half a second of stillness, without knowing whether the tag groups have arrived. If they arrive later, the cards above grow and push the linked card out of view.

- `showCard` takes an optional function `isReady`. When arriving on a page (the branch without animation), it does not count the layout as still until `isReady()` is true. Then the present rule applies: still for half a second.
- `Concept.jsx` and `Root.jsx` pass a function that is true once the tag groups **of the community being shown** have loaded or failed to load, and at once in an open community. A failed request must count as ready.
- The limit is 3 seconds after `isReady()` becomes true, and 10 seconds in total.
- Unchanged: any wheel, touch, click or key stops it at once; the highlight still lasts 2.5 seconds from arrival; the animated branch.

### 84a-2. A deleted answer must stay deleted
`docs/IMPORT_FORMAT.md` promises that anything an owner deleted in Orca is skipped and listed as a conflict. For answers that is not true. Deleting an answer sets `import_map.link_id` to NULL, and `importController.js` treats a row with no `link_id` like an answer it has never seen (`if (!mapped || !mapped.link_id)`), so it creates it again.

- A row that exists but has no `link_id` is a conflict: `deleted in Orca since the last import`. Only an answer with no row at all is new.
- Removing an answer through the import's own "no longer in the source" list already deletes the row, so an answer removed that way can still come back later. Keep that.
- Change the sentence in `IMPORT_FORMAT.md` so it names answers as well as questions.

### 84a-3. A copy keeps the import record
In `performCopy` (`backend/src/utils/communityCopy.js`), in the same transaction and with set-based queries like the rest:

- For each of the source community's `import_sources`, create one for the copy with the **same `source_key`** and the copier as `created_by`.
- Copy its `import_map` rows, with `edge_id`, `link_id`, `tag_group_id` and `tag_value_id` translated through the maps the copy already builds (`emap`, `lmap`, `gmap`, `vmap`). Copy `imported_text`, `imported_parent`, `imported_hash` and `imported_raised_by` as they are, so an owner's earlier edits are still recognised as edits. `last_run_id` is NULL. Do not copy `import_runs`.
- **A question or answer that was not copied** (hidden, deleted, legally held, or beneath one of those) keeps its row with only `source_id`, `kind` and `external_id`. All text, parent, hash and raised-by fields must be NULL: the copier must never receive the wording of something that was hidden or legally held. The empty row makes the importer treat the item as deleted, so importing the file cannot bring back what the original's owner or the law removed.
- A tag group or value that was not copied gets no row.
- In the importer, an item that no longer exists in the community has nothing to remove. Leave it out of "No longer in the source" instead of listing it without a name.
- The dry run also returns `importSources` (how many). `CopyCommunityOverlay.jsx`: replace "Not copied: votes, reader feedback, owners and import history." with "Not copied: votes, reader feedback and owners." When `importSources` is above 0, add: "You can import newer files from the same source into the copy."

Copies made before this phase are not repaired. Recognising an answer by its link, which would help them, stays in To-Do List task 8b.

**`docs/IMPORT_FORMAT.md`, new section "Copies":**
- A copy keeps the record of its original's imports, so a newer file with the same `source.key` updates it.
- Someone who takes over the extractor's run folder for a copy should **keep the same `source.key`**. With a new key, every answer is added again.
- Once a copy has been updated from its owner's own run, do not import the original's files into it any more. Both runs give new items the next free id, so the same id would mean two different questions.

---

## 84b. "How this graph is made"

### Data
`communities.method` (JSONB, NULL) and `communities.method_updated_at` (TIMESTAMPTZ, NULL). Every part is optional. Unknown keys are refused.

| Key | Label | Hint under the box | Limit |
|---|---|---|---|
| `differs` | What is different from the original | Shown on this page and in lists of related communities. | 300 |
| `papers` | Where the papers come from | Sources, search terms and dates. | 1,000 |
| `placement` | How questions are placed | Who or what decides where a question goes. | 1,000 |
| `answers` | What counts as an answer | | 1,000 |
| `checks` | What a person checks | | 1,000 |
| `tool` | Tool and version | | 200 |
| `tool_url` | Link to the tool | | 2,048 |

`differs` exists only for a community that is a copy (`copied_from_name` is not NULL).

### Backend
- **`POST /api/communities/:id/method`**, login required, body `{ method: { ... } }`. Replaces the whole set. Trim each value; an empty one is dropped; if none is left, store NULL. `method_updated_at` is set on every save that changes something. Returns `{ method, methodUpdatedAt }`. Gate with `assertCuratedOwner`; use `tagWriteLimiter`.
- Errors: 400 `invalid_method` (not an object, unknown key, not text, too long, or `differs` on a community that is not a copy; the message names the part); 400 `invalid_url` (not http or https); 400 `unsafe_url` (Safe Browsing, as for raised-by); 403 `curated_only`, `curated_owner_only`; 404.
- `GET /api/communities/:slug` returns `method` and `method_updated_at` for curated communities, to everyone.
- **Copying:** `POST /:id/copy` accepts an optional `differs` (same limit and error), stored as the copy's `method.differs`. The original's other parts are **not** copied: they describe someone else's work, and would be wrong as soon as the copier does something different.

### Interface
A new component, `CommunityMethod.jsx`, on the community page under "Last updated" and "Copied from". Not on question pages.

- **What is different: …** is always visible when it is filled in.
- **▸ How this graph is made** opens the other parts as label and text, then "Last edited December 30, 2026". Hidden when no other part is filled in. Closed at first.
- Text is shown as plain text with its line breaks. Do not turn addresses inside it into links; only `tool_url` is a link (`target="_blank"`, `rel="noopener noreferrer"`), on the text of `tool`, or on the address when `tool` is empty.
- Owners see **Edit** inside the opened part, or **Describe how this graph is made** when nothing is filled in. It opens an overlay like Rename, one box for each part, with a counter that appears when fewer than 100 characters are left. Save keeps what was typed if the request fails.
- Readers and guests see nothing when nothing is filled in.
- `CopyCommunityOverlay.jsx`: a third box, "What will you do differently? (optional)", with the hint "Shown on the copy's page. You can change it later."

---

## 84c. Related communities

### Which communities count
Shown on curated communities' pages. The related community itself can be curated or open.

Count over visible items only: the answer, its placement and its question are not hidden, deleted or legally held (the same conditions as `utils/samePaperReads.js`).

- **Papers in common:** different answer addresses, trimmed, exact match.
- **Questions in common:** different `normalized_name` values.

A community is related if **any** of these is true:
1. one is a copy of the other (`copied_from_id`, in either direction);
2. papers in common are at least 10% of the smaller community's papers, and at least 3;
3. questions in common are at least 25.

**A community that is itself a copy is listed only when its `method.differs` is filled in.** Otherwise every untouched copy would appear on its original's page. It also gives people a reason to say what they changed. This rule does not stop a copy's page from showing its original.

At most 10. Copies and originals first, then by papers in common, then by questions in common.

### Backend
- **`GET /api/communities/:id/related`**, guests allowed. Returns `{ related: [{ id, name, slug, mode, relation, papersInCommon, questionsInCommon, differs }] }`. `relation` is `original` (this community was copied from it), `copy` (it was copied from this one) or null. `differs` is that community's own text, or null. An open community returns an empty list. 404 for an unknown id.
- One query, no cache. A version with materialized CTEs took about 25 ms with five communities, four of them with 3,300 questions. **If it takes over 300 ms on the local database, stop and report instead of adding a cache.** Add a limiter in `securityLimiters.js`, 60 a minute for each address.
- **Hiding.** Anyone with an account can make a copy, so an owner needs a way to take one off their page. New table `community_related_hidden` (`community_id` and `hidden_community_id`, both FK CASCADE and together the primary key; `hidden_by` FK users SET NULL; `created_at`). **`POST /api/communities/:id/related/hide`**, body `{ communityId, hidden }`, curated owners only, idempotent. 400 for a missing or non-boolean `hidden`, or the community itself; 404 for an unknown community. Hidden ones are left out for readers. Owners get them with `hidden: true`, and they do not count towards the 10.

### Interface
A new component, `RelatedCommunities.jsx`, below `CommunityMethod` on the community page.

- **▸ Related communities (2)**, closed at first. Not shown when there are none. Loading it must never delay or block the rest of the page.
- Each row: the name as a link to `/c/<slug>`; "The original of this community." or "A copy of this community."; "594 papers and 3,309 questions in common." (leave out a part that is 0; use the singular for 1); and "What is different: …".
- Owners see **Hide** on each row, and at the end "Hidden (1)" with **Show again**. The number in the button counts only what readers see.

---

## 84d. Corrections after the first review

December 30, 2026. Reviewed in code, in a separate test database with the real graph, and in a browser logged in as an owner. 84a works, including slow and failing tags at both sizes. Points 1, 2, 4, 5 and 6 were reproduced; 3 and 7 were found by reading the code.

1. **Saving can wipe the existing method text.** `Root.jsx` starts with `method = null`, and also sets it to null when the request fails. An owner then sees "Describe how this graph is made" as if nothing had been written, opens empty boxes, and Save replaces everything. Show an owner's button (Describe or Edit) only after this community's method has loaded successfully. While it is loading, or if it failed, show no owner button.
2. **Typed text is lost by a click outside the editor.** Selecting text and letting go of the mouse outside the box also closes it. In the method editor, and in the copy overlay, a click outside closes the box only when nothing in it has been changed. Cancel always closes. A press that starts inside the box and ends outside must never close it.
3. **Nothing may carry over between communities.** `Root` stays mounted when the community changes, so an open editor could keep one community's text and save it to another. Give `CommunityMethod` and `RelatedCommunities` `key={communityId}`, and ignore a save that answers after the community has changed.
4. **"Is a copy" means `copied_from_name` is not NULL**, everywhere. `setMethod` and `getRelated` test `copied_from_id`, which becomes NULL when the original is deleted. After that, the owner of a copy with a "What is different" text gets a 400 for every edit, and untouched copies appear in lists.
5. **A copy's page always shows its original**, also when that original is itself an untouched copy. The rule about `differs` must not apply to that one row.
6. **Order of the related list.** `(a = comm.id OR comm.copied_from_id = $1)` gives NULL for communities that are not copies, and NULL sorts below false. On a copy's page, a copy of something else with 4 papers in common came before an independent community with 40. Wrap it in `COALESCE(..., false)`.
7. **Late tag groups.** In `loadTagGroups` (`Concept.jsx` and `Root.jsx`), ignore an answer for a community that is no longer the current one, both for the tag groups and for `tagsReadyForRef`.

---

## Later, not in this phase

**Lines on cards and answers** ("Also asked in …", "In [community], this paper answers …"). There is no second real community to try them on, and a plain version would put a line on all 3,311 cards of any graph that has been copied. The rule to start from: show only what differs, meaning a question this paper answers there and not here. Build it when a second community covers the same papers.

**Comparing two communities on one page** (task 5d).
