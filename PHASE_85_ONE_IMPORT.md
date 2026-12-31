# Phase 85: one import

December 30, 2026. Every field the To-Do List asks for, in one change to the import format, so the live community gets one import. Covers To-Do List tasks 1, 2, 3b, 4c, 4d, 4f, 8b (two fixes), 9 and 11. Miles agreed to all of it on December 30.

**Good enough:** the test file below imports with the counts in the table, a second import of it changes nothing, an owner's changes are kept without being reported as conflicts, and each new thing is visible on one page with real data. Then stop.

**Order.** 85a (December 30), 85b and 85e (December 31) are built and reviewed. 85c is specified in full and is next. 85d is an outline: it is worked out after 85c is reviewed. Nothing here goes live until all five are done, and nothing is imported into the live community before the new papers are placed.

| Part | What | Where |
|---|---|---|
| **85a** | Format, storage, importer, two importer fixes, copies | backend, import preview |
| **85b** | Links on answers and questions, and the code link | question cards and pages |
| **85c** | New work or tidy-up; new tag groups not read as edits | "What changed", emails |
| **85d** | Approaches in color | question pages |
| **85e** | Where in the paper each answer comes from (right after 85b) | format, importer, answers |
| Extractor phase | Writes the fields. Needs its own spec, once the search work in `question-extraction` pauses | `question-extraction` |

## Decided

1. **Two more facts from each paper** (evidence behind an answer; what the authors expected) are tested on 30 papers first, in `question-extraction` (`scripts/pilot-fields.js`). Only a field stated by a third of papers, and right 9 times in 10, is added here, as 85f. Hardware, funding and team are left out. **Result (December 30):** the names of the models (97% of papers) and datasets (83%) passed, 47 of 48 checked answers right. They become a `tested_on` field in 85f, later. Repeat runs and expectations did not pass and are dropped.
2. **Code links:** the authors' own repository only. No news, talks or social posts as sources.
3. **Tags:** "What was measured" and "Tested on", for filtering, not shown on cards. They need no format change.
4. **Links:** all three. Later work that changes how an answer reads is published only if at least 9 in 10 of those Claude checks are right.
5. **Cause of a change:** two values, new work and tidy-up. Orca marks owners' own changes itself.
6. **AI-written summaries for "What changed"** come right after this phase, not in it.
7. **Approaches** carry "AI-written" once, beside the heading.
8. **Importer:** the two fixes in 85a. The "Accept" button is a later phase.

## The test file

`question-extraction/tmp-out/orca-import-sample.json` (2.3 MB, not in git). It is the live file of December 28 plus every new field, filled from data the run already holds. Not for the live site: code links come from 14 papers only, and the "later work" links have not been checked.

| Field | In the file |
|---|---|
| `drawn_from` | 936 links on 260 questions |
| `names` | 45 on 45 answers: 37 disputes, 8 replications; 5 with an address |
| `bears_on` | 164 on 113 answers: 102 `qualifies`, 62 `scope_gap` |
| `code_url` | 53 answers, 14 repositories |
| `approaches` | 11 questions, 44 approaches, 109 questions placed |
| `cause` | 3,311 questions: 2,896 `new_work`, 415 `tidy_up` |
| tag group `measured` | 11 values, on 1,760 questions (2,336 tags) |

## 85a. Format, storage and importer

### The format

Still `orca-import/1`: every addition is optional, and files without them import as before. `docs/IMPORT_FORMAT.md` is updated in this phase.

**`provides`** (top level, optional array): which of `drawn_from`, `names`, `bears_on`, `code_url`, `approaches` this file carries **in full**. For a set that is listed, the file is the whole truth: what an earlier import of the same source stored and this file does not hold is removed. A set that is not listed is left exactly as it is, and if it appears on an item anyway, it is ignored with one warning. An unknown name in the list is a warning, not an error.

**On a question:**
- `drawn_from`: 1 to 20 ids of other questions in the file. For an AI-written question: the questions it was drawn from.
- `cause`: `"new_work"` or `"tidy_up"`: why the question was added or moved to where it is.
- `approaches`: `{ "kind": "approaches" | "positions", "choice": <1–160>, "items": [ { "id": <string, 1–20>, "name": <1–50>, "description": <1–160>, "questions": [<question id>, ...] } ] }`, with 2 to 8 items. Each listed question must have this question as its `parent` in the file. A question may be in several items. Item ids are unique within the question and stay the same between imports; an item needs at least one question.

**On an answer:**
- `code_url`: `http(s)`, at most 2,048 characters. The authors' own code.
- `names`: 1 to 5 of `{ "kind": "disputes" | "replicates", "text": <1–400>, "url"?: <http(s)>, "title"?: <1–255> }`. The earlier work this answer says it disputes or repeats. `text` is always there, because most of these works are not in the graph.
- `bears_on`: 1 to 20 of `{ "answer": <answer id in the file>, "kind": "qualifies" | "scope_gap", "text": <1–400> }`. This (later) answer changes how the named (earlier) one reads.

A wrong shape or an id that is not in the file is a validation error, like the other fields: the import stops and changes nothing.

### Storage (`migrate.js`, safe to run twice)

- **`graph_links`**: `id`, `community_id`, `source_id` (→ `import_sources`), `kind` (`drawn_from`, `names`, `bears_on`), `from_edge_id`, `from_link_id`, `to_edge_id`, `to_link_id`, `relation` (`disputes`, `replicates`, `qualifies`, `scope_gap`, or NULL), `text`, `url`, `title`, `position`. Every reference is `ON DELETE CASCADE`. `drawn_from` uses the two edges, `names` uses `from_link_id`, `bears_on` uses the two links. Indexes on each of the four ends.
- **`approach_sets`**: `id`, `edge_id` (unique), `source_id`, `kind`, `choice`. **`approaches`**: `id`, `set_id`, `external_id`, `name`, `description`, `position`, `color` (0 to 7); unique on set and external id. **`approach_questions`**: `approach_id`, `edge_id`; primary key on both. All `ON DELETE CASCADE`.
- `concept_links.code_url VARCHAR(2048)`, `change_events.cause VARCHAR(12)` (`new_work`, `tidy_up` or NULL), `import_runs.export_id TEXT` and `import_runs.update_number INTEGER`.

**Color:** an approach that was there before keeps its color. A new one gets the lowest color not in use on that question. Work this out before removing the approaches that are gone.

### Importing them

- After the questions and answers, in the same transaction, with set-based statements (as in Phase 82a), never one query for each item. The dry run goes through the same code.
- New addresses (`code_url`, and `url` in `names`) join the one Safe Browsing check. An unsafe one is left out and listed, and the rest of the item stays.
- A link whose other end was skipped, is unavailable or was deleted in Orca is left out and counted, with its reason. It is not a conflict and not an error.
- None of these writes a change event. They are not edits to the graph.
- `cause` is stored on `question_added`, `question_restored` and `question_moved`, exactly as `reason` is, including filling it in on events an earlier import from the same source wrote, when it is still NULL.
- `code_url` is not part of the answer's hash, and a changed one does not make an answer "changed".
- A first import of the real file must not take noticeably longer than today. Report both times.

### Fix 1: a conflict only when both sides changed

Today a question an owner renamed, moved or deleted is reported at every import for ever, even when the file has not changed. In the live community that is the same four items each time: `c166` (deleted, with its answer), `o219` and `o261` (reworded).

Compare three versions: what the last import set, what the file says now, and what Orca says now. For a question, judge the wording and the place separately.

| The file since the last import | Orca since the last import | Result |
|---|---|---|
| same | same | nothing |
| changed | same | applied, as today |
| same | changed or deleted | **kept, not a conflict** |
| changed | changed to the same thing | agreed: record it, nothing else |
| changed | changed differently, or deleted | conflict: listed, the owner's version stays |

- The same rule for an answer's fields, and for a raised-by list.
- **A conflict is reported once.** A real import then records the file's version as what the last import set, so the next one sees "same / changed". A dry run records nothing.
- An answer whose question the owner deleted counts as deleted. A **new** question or answer beneath a deleted question stays a conflict.
- In a copied community, an item that was not copied has no recorded version (Phase 84a). It counts as "same / deleted": kept, and its wording is never written to the record.
- A question whose wording or place was kept still gets its tags, raised-by list, links and approaches. Today these are skipped.
- The preview gets a line "Your versions kept" with a list that can be opened, apart from "Conflicts".

### Fix 2: warn about an old file

The extractor already writes `source.export_id`, `source.previous_export_id` and `source.update_number`. Store the first and the last with each import. Compare with the last import from the same source:
- the same `export_id`: say "This is the file you imported last."
- a lower `update_number`, or the same number with a different `export_id`: warn "This file is older than your last import, or was made separately from it (update 1; your last import was update 2, on December 28). It may undo newer changes."
- exactly one number higher, but its `previous_export_id` is not the last one's: warn "This file was not built from your last import."
- anything missing on either side, or a number more than one higher: no message. Every file is complete, so an update that was never imported does no harm.

A warning never stops the import.

### Import preview

New counts, each shown only when it is not 0: Your versions kept; Drawn-from links; Disputes and replications named; Later-work links; Code links; Questions with approaches; Links left out. A warning about an old file is at the top, above the counts. No other change to the overlay.

### Copies

A copy takes the links whose two ends were both copied, approach sets with their questions and colors, and `code_url`. An approach with no copied question is left out, and so is a set with fewer than two approaches. The new rows point to the copy's own `import_sources` row, so a later import updates them.

### Checked with the test file

In a test community that already holds the December 28 file:
1. The import gives the counts in the table above, 0 conflicts, and 0 links left out.
2. Importing it again changes nothing: no new event, no row replaced by an identical one that changes ids or colors.
3. Delete `c166`, reword `o219` and `o261` as an owner, import again: 0 conflicts, 4 kept, and the one link to `c166` (`o662` was drawn from it) is left out and counted.
4. Import a file without `provides`: every new row is still there.
5. Remove one approach, one link of each kind and one code link from a copy of the file: exactly those go, and the remaining approaches keep their colors.

## 85b. Links and code

What readers see of the links stored in 85a. Reading only: nothing here can be edited, and nothing is written. Curated communities only; an open community's responses do not change. Everyone who can see the question sees these, signed in or not.

### On an answer

From top to bottom, in `CardAnswerSection.jsx`:

1. **"Code"**, a link beside the publication and date, after the same `·`: "arXiv · 2026-05-04 · Code". New tab, `rel="noopener noreferrer"`. It also shows when there is no publication or date, and in edit mode (not editable).
2. **"Disputes: ..." or "Repeats: ..."**, one line for each named work, directly below the comment, in the comment's size. After the label comes the stored `text`, unchanged. When there is an address, a second muted line has the work's title as a link (the address's host if there is no title), in a new tab.
   - When that work also answers **other** visible questions in this community: "That paper answers N other questions here", a control that opens like "This paper answers N other questions here", with the same rows. "Other" leaves out the question this answer is on. Nothing is shown when N is 0.
   - **Never the same sentence twice.** Today 43 of the 45 answers already end their comment with it, as "Conflicts with: <text>" or "Repeats: <text>". When a comment ends with exactly that (a last full stop may be there or not), leave it out of the comment **as shown**. Compare the end of the comment only. The stored comment is not changed, and in edit mode the owner sees and edits all of it. If the comment is nothing but that sentence, show only the new line.
3. **"Later work bears on this (N)"**, on the earlier answer, and **"Bears on N earlier answers"** ("1 earlier answer"), on the later one. Two controls below "This paper answers N other questions here". As built, all of an answer's links stand together below its comment: the disputed or repeated work, "This paper answers", later work, earlier answers, "Raised N open questions". An answer can have both.
   - Each row, when opened: the question at the other end, which opens its card in place, scrolled to that answer (exactly as `SamePaperExpander` does it); below it the stored sentence; below that, muted, the other answer's title and date and "on this page" or "under: <parent>".
   - "AI-written comparison" once, muted, at the top of the opened list.
   - Newest publication date first for later work, and the same for earlier answers; answers without a date last.
   - The kind (`qualifies`, `scope_gap`) is not shown: the sentence says it. It is in the response.

### On a question

**"Drawn from N questions"** ("1 question"), where a question from a paper shows "Raised by", on its card and on its own page. It opens like the others: each question, which opens its card in place, with "on this page" or "under: <parent>", in the stored order. If a question has both, "Raised by" is first. No "AI-written" here: these questions already carry the tag "AI-written open question".

### Loading

- The numbers and the named works come with the page, from one new helper file `backend/src/utils/graphLinkReads.js`, with a **fixed number of queries for a page**, however many questions it has. The answers are put together in three places today (`attachCuratedRaisedBy` and `getConceptWithChildren` in `conceptsController.js`, `getWebLinks` in `votesController.js`); all three call the same function.
  - On an answer: `codeUrl` (or null), `namedWorks: [{ id, relation, text, title, url, otherQuestionCount }]`, `laterCount`, `bearsOnCount`. On a question row, and beside `currentRaisedBy` for the page's own question: `drawnFromCount`.
- The lists load when a reader opens them, with `optionalAuth`:
  - `GET /api/votes/web-links/:linkId/bears-on?direction=later|earlier` → `{ count, items: [{ linkId, edgeId, conceptId, name, graphPath, parentName, sameParent, text, relation, answerTitle, publishedOn }] }`. Any other direction: 400.
  - `GET /api/votes/web-links/named/:namedId/questions` → the same shape as `same-paper`.
  - `GET /api/concepts/edges/:edgeId/drawn-from` → the same shape as `same-paper`, without an answer to scroll to.
  - An unknown, hidden, deleted or held answer or question: 404, as `same-paper` does. Open community: count 0 and an empty list. At most 50 rows.

### One rule for what is visible

A link is shown only when **both** its ends are visible: the answer is not legally held, and its placement and question are not hidden, deleted or held. One predicate, used by every count and every list, so that a number never differs from the list it opens. The rule already in `samePaperReads.js` is exported and used here, not copied.

### Checked with the test file

In a test community that holds the December 28 file and then the test file:

| Page | What it must show |
|---|---|
| `o528` (how much latents differ across random initializations) | `c35:arxiv-2501.16615`: "Disputes" once, and later work (3). `c94:arxiv-2502.12892`: later work (4). `c653:arxiv-2510.07364`: "Code", later work (1) and "Bears on". `o800`: "Drawn from 2 questions", `c35` and `c349` |
| `o533` (which changes make dictionaries more stable) | `c93:arxiv-2606.02061`: "Disputes: Fel et al. (2025) ...", the title as a link, "That paper answers 4 other questions here" |
| the page of `c2` | `c2:arxiv-2409.14507`: later work (5); each of the 5 has "Bears on" at its own end |
| `o662` | "Drawn from 4 questions"; 3 after `c166` is deleted, in the number and in the list |

Over the whole community, before anything is deleted: the later-work numbers add up to 164, and so do the bears-on numbers; the drawn-from numbers add up to 936 on 260 questions; 45 named works; 53 answers with "Code"; and no answer shows the same dispute twice.

## 85c. "What changed": why questions moved

The page mixes two things: the field moving, and the tool putting the graph in order. A reader must be able to tell them apart. A replay of the live history (the exports of December 20 to 28) is the example: 444 questions grouped (443 on the live page) and 70 moved look like a lot of news, and 512 of those 514 were tidying up.

Reading only: no new table or column, no change to the importer. Curated communities, as today.

### The four causes

Always in these words, on the page and in the email:

| Cause | Words | From |
|---|---|---|
| `new_work` | from new papers | the event's `cause` |
| `tidy_up` | from tidying up | the event's `cause` |
| `by_hand` | by hand | the event's batch has `source` = `user`, whatever its `cause` |
| `unknown` | cause not recorded | an imported event without a `cause` |

- **A moved question:** its **last** `question_moved` event in the period.
- **A grouped question:** the new question it now sits under (`intermediate` in `groupedRecords`), by that question's last `question_added` or `question_restored` event in the period. **Never the grouped question's own `cause`**: a file gives each question the cause of its own placing, so a question placed months ago and now put under a new one still says `new_work`. In the example, the question's own cause would report 387 of 444 as coming from new papers; the right number is 1.

### In the digest (`changeDigest.js`)

- `loadEvents` also reads `ce.cause`.
- `totals.movedBy` and `totals.groupedBy`: `{ new_work, tidy_up, by_hand, unknown }`. They add up to `totals.moved` and `totals.grouped`.
- `cause` on every entry of `lists.moved`, and on every intermediate in `lists.grouped`.
- `edits.newTagGroups`: `[{ name, appliesTo, count }]`, see below.
- `emptyResult()` has the same keys.

### On the page (`CommunityChanges.jsx`)

- **Cards.** A second muted line on Grouped and Moved, with the causes that are not 0, largest first: "69 from tidying up, 1 from new papers". With one cause: "all from tidying up" (for a single question, only the words). If every one is `unknown`, no line, as today.
- **Lists.** When a list has two or more causes, buttons above it: "All 70", "From tidying up 69", "From new papers 1". They narrow the list, and "Show all N" then counts the narrowed list. In Grouped, intermediates are narrowed, parents left with none disappear, and the numbers in each row follow. The choice goes back to "All" when another list or week is opened.
- **An opened Moved row** has one more line: "**Because of:** new papers", "tidying up" or "an edit by hand". Nothing when it is `unknown`. Under each intermediate in Grouped, the same line after "Why".

### In the email (`updateEmail.js`)

The two lines get the same words in brackets: "70 questions moved to a different parent (69 from tidying up, 1 from new papers)"; with one cause "(all from tidying up)", for a single question "(from tidying up)". HTML and plain text. Nothing when all are `unknown`. The subject, the short summary and the rule for whether an email is sent do not change.

### A new tag group is one line, not thousands of edits

The events are still written, so the history stays complete.

- **New in the period** means a `tag_definitions_changed` event with no `before`, inside the period, not from a `baseline` or `copy` batch. If the group is renamed in the same period, both names belong to it and the last one is shown. If it is deleted in the same period, it is not listed.
- Its tags are left out when the tags of the two states are compared, for questions and for answers. So `tagsOrRaisedByChanged` counts only real changes. A new **value** in an older group is a real change.
- "New tag group: What was measured, on 1,760 questions" (or "answers"), at the end of "Other edits". The number is what carries it at the end of the period and is visible, within the followed question in a per-question digest.
- Listed only if at least one question or answer that **was already there** at the start carries it. A community that was just filled does not list its first tag groups.
- "Other edits" counts each new tag group as one, so its card is there even when nothing else changed; its line then says "new tag group".
- Not in the email, and not a reason to send one.

### Checked with real history

Import `question-extraction/tmp-out/orca-import-dec20.json` (the export of December 20), move that import's batch and events 10 days back, then import `orca-import-sample.json`. The digest of the last two days:

| | Number | By cause |
|---|---|---|
| Moved | 70 | 69 tidying up, 1 new papers |
| Grouped | 444, under 89 new questions | 443 tidying up, 1 new papers |
| Tag or raised-by changes | 0 (1,760 before this phase) | |
| New tag group | What was measured, on 1,760 questions | |
| New questions | 210, as before this phase | |

The one from new papers is "Does masked-token training improve out-of-distribution probing performance ...", now under "Should an ideal sparse autoencoder ... outperform dense linear probes ...?".

**In the extractor:** the export should give a question the cause of whatever last arranged it, and being put under a new intermediate question counts. This belongs to the extractor phase; Orca's rule above does not depend on it.

## 85d. Approaches (outline)

The design is in `ORCA_STATUS.md`, To-Do List task 11: a row for each approach with its dot, name, description and counts above the cards; click to filter; "Group by approach"; colors that stay distinct with color blindness; the name always beside or behind the dot; "AI-written" once beside the heading; "Positions" when the rivals are claims.
- A question that has moved to another parent loses its dot on the old page. An approach whose questions are all gone is not shown, and a page left with one shows none.
- Questions without a color are needed whichever approach wins, or fit none. With a filter on, a line says how many of them are hidden.

## 85e. Where in the paper

Decided December 31. Orca cannot check how an imported file was made, so readers must be able to check the answers. The extractor already records where in the paper each answer comes from ("Section 5.1, Table 4"), for all 2,263 answers in the live graph, but never exported it. No paper has to be read again.

**Format.** On an answer: `where`, optional, 1 to 200 characters of plain text (the longest today is 145). `where` joins the names allowed in `provides`, with the same meaning: when it is listed, the file is the whole truth for it.

**Storage.** `concept_links.source_location VARCHAR(200)`.

**Importing.** Exactly as `code_url`: not part of the answer's hash, no change event, a new value does not make an answer "changed", and an answer whose wording the owner kept still gets it. New count in the preview, shown when it is not 0: "Answers that say where in the paper". Copies take it.

**What readers see.** On an answer, one muted line below the publication and date: "In the paper: Section 5.1, Table 4". Everyone sees it, on cards and on the question's own page. Nothing is shown when it is empty. The text is shown as it is: it is a place to look, not a quotation. In edit mode it is shown and cannot be edited.

**Not now.** Adding or editing it by hand; showing it in search, "What changed", emails or the download.

**Checked with** a second test file, `question-extraction/tmp-out/orca-import-sample-where.json`: the first test file plus `where` on every answer. It exists since December 31 (not in git). The import stores 2,263 of them (fewer only by answers that are left out, each with its reason), a second import changes nothing, and the page of `c93` shows "In the paper: Sections 5 and 6, Figure 1, Table 3" on `c93:arxiv-2606.02061`.

**Also in 85e:** the note "AI-written comparison" above a list of later work is too faint to read (`#aaa`); it becomes `#777`.

**In the extractor:** `src/export-orca.js` writes `evidence_anchor` as `where`. This belongs to the extractor phase, with the other new fields.
