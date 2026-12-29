# Phase 82: What changed dashboard, with reasons

December 28, 2026.

## Why

The "What changed" page is one long list. Miles wants a dashboard: counts that open the complete list of each kind of change, tiles with a few examples, and everything else a click away. Two things on it are also wrong or missing today:

- **"513 questions moved" is misleading.** 443 of them kept their parent. A new question was added between the parent and them, to split up a long list. Only 70 went to a different parent.
- **Nothing says why.** The question extractor knows, and is adding the reasons to its export.

## Words

On screen, the question above another is its **parent question**. Never "goal". "Open question" keeps its one meaning: a question with no answer yet. Names in code may stay as they are.

- **Grouped:** a question still sits beneath its old parent, now with one or more new questions in between.
- **Intermediate question:** a new question that others were grouped under.
- **Moved:** a question left its old parent for a different one.
- **New angle:** a result that opened a side of an existing question that nothing there had covered.

## 82a. Storing reasons

**Database** (`migrate.js`, safe to run twice): two nullable columns on `change_events`: `reason TEXT` and `new_angle JSONB` (`{ "parentEdgeId": 123, "text": "…" }`). NULL means none was given. An empty string means a reason was erased. Both are treated as "no reason" when shown.

**Import format** (`docs/IMPORT_FORMAT.md` and the validator), two optional fields on a question:
- `reason`: string, 1 to 300 characters after trimming. Why the question is where it is: for a question that groups others, why it was added; otherwise, why it was moved there.
- `new_angle`: `{ "parent": <question id>, "text": <string, 1 to 200 characters> }`. `parent` must be another question in the same file.

**Importing:**
- A question created, restored or moved by the import: its event stores `reason`. A created question's event also stores `new_angle`, with `parent` turned into the edge id. `parent` may come later in the file, so fill it in once every question is resolved. If that question is not available, store no angle.
- **Filling in what is already recorded.** The live update was imported before reasons existed, and re-importing the same file with reasons must fill them in. For each question that this import neither created, restored nor moved:
  - `reason`: take the question's most recent `question_added`, `question_restored` or `question_moved` event. If an import from this same source wrote it, it carries no legal mark and its `reason` is NULL, set it. If a person, a baseline or a copy wrote that event, leave it alone.
  - `new_angle`: the same, on its `question_added` event.
  - Never replace a reason that is there, or an erased one.
- Filling in adds no event and no batch, so the week does not change and "last updated" does not move. Do it in a few set-based queries, not one per question; there are more than 3,000.
- `counts` gains `reasonsFilled`. The preview shows "Adds reasons to N changes already recorded" when N is above 0, dry run included.

**Owners, in Edit mode.** `groupUnderNewParent` and `moveIntoSibling` accept an optional `reason`, trimmed, at most 300 characters (400 `reason_too_long`, checked in a dry run too). Grouping stores it on the new question's event. Moving stores it on each moved question's event. In `RestructureBar.jsx`, both forms get a text box: "Why? (optional, shown on the What changed page)". Also change the placeholder "New goal question…" to "New parent question…". Ungrouping gets no box.

**Erasing and export.** A reason is text a person may have typed, so the Phase 81 rules must reach it:
- An admin can find and erase a reason with the existing change-history search and erase tool: a third target type, `change_reason` (extend the CHECK on `history_erasures.target_type`). One reason typed for a move of several questions is one search result; erasing it sets it to `''` on every event of that batch that has the same text. The same dry run, audit row, legal-hold refusal and permission checks as the other two types. The admin list labels it "Reason for a change".
- Erasing an earlier wording also sets to `''` any reason in that community that contains that exact wording.
- Events with a `legal_removal_id` never have their reason or angle shown.
- In "export my data", each batch the user made with source `user` also lists the reasons they typed, leaving out erased and legally held ones.

## 82b. The digest (`changeDigest.js`)

**Grouped or moved.** For each question whose parent changed, start at its new parent. While that question was itself added or brought back in the period, step up to its parent. Reaching the question's old parent this way, after at least one step, means **grouped**; its intermediate question is its new parent. Anything else is **moved**. Compare edge ids in the state at the end of the period, never names.

**Changed fields:**
- `edits.moved` and `totals.moved` hold only the moved ones. Each entry gains `reason`: the latest reason among that question's `question_moved` events in the period. If it has none and its new parent was added in the period, use that question's reason.
- New `totals.grouped`, `totals.intermediates` (how many different intermediate questions) and `totals.newAngles`.
- `counts.newQuestions` leaves out intermediate questions that have no answer of their own. They are counted under Grouped instead. `newOpenQuestions` follows it.

**New: `lists`.** The complete list of each kind, never cut short. An entry has the same shape as a `topChanges` entry, without `rank`; `finding` still comes from `firstSentence`.
- `disagreements`, `firstAnswers`: every one, newest paper first.
- `newAngles`: `{ parent: {link, text}, text, questions: [entry] }`. Questions with the same parent and the same text share one entry, newest paper first. `totals.newAngles` counts these entries. Only for questions added in the period. Leave one out if its parent question is not visible now.
- `newQuestions`: `{ papers: [{ title, url, publisher, publishedOn, entries }], other: [entry] }`. A question belongs to the paper that answers it (the newest, if several); with no answer, to the first paper in its raised-by list; with neither, to `other`. New answers on existing questions sit in the same list under their paper, marked `onExisting: true`. Papers newest first, undated last, ties by title.
- `grouped`: `{ parent: {link, text}, count, intermediates: [{ link, text, reason, questions: [{link, text}] }] }`. Largest first at both levels. An intermediate question that is itself under another new one is listed under the same old parent, beside it. `reason` is the one on its added or restored event.
- `moved`: `edits.moved`, those with a reason first, then by question text.
- `byParent`: one row for each question that something changed directly beneath: `{ parent, added, disagrees, grouped, moved, reworded, items: [{ kind, link, text }] }`. `added` leaves out disagreements, so a question is counted once. In `grouped`, count the questions, but list the intermediate questions as the items. Sort by `added + disagrees` first, then by the total of the rest, then by text, so a big tidy-up does not bury new research.

Everything keeps the existing rules on what a reader may see: nothing hidden, deleted, legally held or erased. The order must be the same every time for the same data. With a `scopeEdgeId`, a grouped or moved question counts when its old or its new place is at or beneath the scope.

If `highlights` or `groups` is no longer used by anything but tests, remove it and its tests, and say so.

**API:** the response gains `weeks`: every week with changes, newest first, as `{ week, weekEnd }`. Keep `previousWeek` and `nextWeek`.

## 82c. The page (`CommunityChanges.jsx`)

Up to 1240 px wide, on `#f4f2ed`; cards and panels white with a 1 px `#dcd8cf` border and 6 px corners. "EB Garamond", Georgia, serif. Use `useIsPhone` for the phone layout, and one column of tiles below about 1000 px.

**1. Top.** The link back to the community; "What changed"; on the right, a week menu (a labelled `<select>` of `weeks`, "Dec 28 to Jan 3 (so far)") in place of the Earlier and Later buttons, and the Email updates button. The address keeps its form, `/c/<slug>/changes/<Monday>`.

**2. Counts.** A row of cards, each a `<button>`: icon, number, name, small line. Leave out a card whose number is 0.

| Icon | Name | Small line |
|---|---|---|
| `+` `#2f6b3f` | New questions | "from 35 papers"; add ", and 3 new answers" for answers on existing questions. If there are only new answers, the card is "New answers" |
| `✓` `#1f5f8b` | First answers | "open questions answered" |
| `≠` `#a34a12` | Disagreements | "with earlier work" |
| `✦` `#6b3f7a` | New angles | "not covered before" |
| `⊞` `#5f594e` | Grouped | "under 89 new questions" |
| `→` `#5f594e` | Moved | "to a different parent" |
| `Aa` `#5f594e` | Other edits | "reworded, edited or removed" |

Add `✦` (U+2726) and `⊞` (U+229E) to `ChangeIcon.jsx` as `angle` and `grouped`. "Other edits" covers rewordings, edited answers, removals and questions brought back. Correct singulars everywhere.

Clicking a card opens that complete list in place of the tiles; the open card has a 2 px border in its icon's colour and `aria-pressed`. Clicking it again, or **Back to overview**, returns. The open list is in the address (`?show=grouped`), so it can be linked to and the browser's Back button works. **The number on a card must always equal the number of things in its list.**

**3. Two columns below:** tiles on the left; **All changes** on the right, about 400 px wide. The right column stays while a list is open.

**Tiles,** two by two: one for each card shown, except Other edits. Order: Disagreements, New angles, First answers, New questions, Grouped, Moved. Each has its icon, its name, "See all 37" (opens the same list as the card) and its first two entries: the question (a link, two lines at most), one line on what happened (two lines at most), and a small line for the paper.
- New angles: the parent question; "New angle: …"; the paper.
- New questions: from two different papers.
- Grouped: the parent question; "62 of its questions are now grouped under 9 new intermediate questions."
- Moved: the question; "Why: …" if there is a reason, otherwise "Now under: …".

**The lists:**
- **Disagreements, First answers:** question, finding, paper.
- **New angles:** the parent question, "New angle: …", then each result: question, finding, paper.
- **New questions:** "20 recent papers, 15 older" in small text, then one closed row for each paper: title, date, "+4". Open it for the questions with their findings and a link to the paper. `other` is the last row, "Not from a paper".
- **Grouped:** "These kept their parent. A long list was split up by adding new intermediate questions between the parent and its questions." Then one closed row for each parent question, with "62 questions grouped under 9 new intermediate questions". Open it for the intermediate questions, indented with a line at the left: the question, "Why: …" if there is a reason, and a "16 questions under it" button that lists them. Show 3, then "Show all 9".
- **Moved:** "These left their old parent for one that fits better." One closed row for each question. Open it for **From**, **To** and **Why**. No reason: leave out the Why line. Old parent no longer visible: "a question since removed". Top level: "the top level".
- **Other edits:** what "Edits to the graph" shows today for these, including the line about tags and raised-by changes.

Rows start closed. In every list show 40 rows, then "Show all N".

**All changes,** "by parent question": one closed row for each `byParent` entry: the parent question on two lines at most, and at the right the counts that are not 0, in their icons' colours: `+5 ≠2 ⊞6 →1`. Give each count words for screen readers. Open it for its items, each with its icon and a link; the parent question's own link goes first. Show 12 rows, then "Show all 153 parent questions".

On a phone: cards two to a row, tiles one below the other, All changes last. Nothing scrolls sideways.

`#q-<edgeId>` and `#goal-<edgeId>` in old links open the right row in All changes and scroll to it.

The page must feel quick with 500 moves and 300 new questions: build a row's contents only when it is opened.

Keep: the message when nothing has changed yet, "since been removed", "Changes have been recorded since …", and guests seeing everything.

## 82d. The email (`updateEmail.js`)

- `+` "**210** new questions, from 35 papers". The subject line uses the same count.
- `⊞` "**443** questions grouped under 89 new intermediate questions"
- `→` "**70** questions moved to a different parent"
- Highlights: "16 questions grouped under this new question" (kind `grouped`: the intermediate question, with its reason as the finding) and "3 questions moved here" (kind `moved`, only the moved ones; when it is one question, its reason is the finding). In the picking order, the step "the largest move" becomes the largest grouping, or the largest move if there is none. In the display order, grouped comes just before moved.
- Nothing about new angles. Everything else in the email stays as it is.

## 82e. Wording elsewhere

- `InfoPage.jsx`, the first paragraph of Using Orca: "An open goal question holds together" becomes "An open question holds together".
- `QuestionExtractionPage.jsx`: "the open goal questions they serve" becomes "the open questions they serve".
- Leave the essay ("Goal-Derived Categories", "goal question") exactly as it is.

END OF SPEC
