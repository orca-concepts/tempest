# Phase 89: A note for the week, and the changes as a download

Specified December 31, 2026. Curated communities only. Number 6 of "The list since December 31, 2026" in `ORCA_STATUS.md` (formerly 3a and 3d, also "79b"). The third part of number 6, sentences written by AI above each section, comes with number 4, because the extractor writes them.

**Goal:** on "What changed", owners can say in their own words what happened in a week, and anyone can take the changes with them.

Pictures, drawn on the real page: `docs/mockups/phase89-note-download.png` (the note, the download, the form) and `phase89-note-download-phone.png`. **The page must look like them.**

**Good enough when** an owner can write, change and remove the note of a week, and everyone sees it; its beginning stands in that week's update emails; and anyone can download one week or the whole history as CSV or JSON, with the same numbers as the page, and with nothing in it that is removed, hidden or legally held, no earlier wording and no person.

## 89a. The note

- **One note for each week and community.** Plain text, up to 1,000 characters. Line breaks are kept. Addresses are shown as text, not as links.
- **Where:** under the title, above the count cards. A small gray "From the owners", then the text. No name, no date. Without a note, readers see nothing.
- **Owners** see "Edit note" below it, or "Add a note about this week" where it would stand. Either opens the form in its place: "A note about this week", the text field, "Everyone can read it, and its beginning is part of this week's update emails.", a count ("180 of 1,000"), "Save" and "Cancel". Saving an empty text removes the note. An error keeps the text.
- **Only for a week that has changes,** because only such a week has a page.
- **The email:** in the section of a followed community, between the dates and the counts: "From the owners: " and the first 200 characters, cut at a word with "…". Only when the section covers one week (`spansWeeks` is false), and not in the section of a followed question. A note alone never causes an email.
- **Only the current text is kept.** Changing or removing a note leaves no earlier version anywhere. It is not in the change history, not in a copy of the community, and not in the download, because a person can ask for what they typed to be erased, and published copies cannot be recalled.
- **The person's own data export** lists the notes they wrote last (`week_notes`: community, week, text, dates). When an account is deleted, the note stays without a person.
- The site's administrator can remove a note too.

**Data.** `community_week_notes`: `id`, `community_id` (FK, CASCADE), `week` DATE (a Monday, by a CHECK), `body` TEXT, `author_id` (FK users, SET NULL), `created_at`, `updated_at`. Unique `(community_id, week)`.

**Backend.**

| Method | Path | Who | What |
|---|---|---|---|
| PUT | `/api/communities/:id/changes/note` | Owner | `{ week: "YYYY-MM-DD", body }`. An empty `body` (after trimming) removes the note; the administrator may do only this. Returns `{ note }`. 400 `invalid_week` (not a Monday, in the future), 400 `no_changes` (a week without changes), 400 `invalid_note` (not a text, over 1,000 characters), `curated_only` and `curated_owner_only` as elsewhere |
| GET | `/api/communities/:slug/changes` | Guest | Gains `note: { body }` or null, and `canEditNote`, true for an owner. Nothing about the author |

## 89b. The download

**On the page,** at the very end: "Download these changes". A line for the week shown ("This week so far", "This week", or for an earlier one "December 22 to 28, 2026") and, when more than one week has changes, a line "Everything since December 28, 2026" (`historyStartedOn`). Each has "Spreadsheet (CSV)" and "Data (JSON)". Below, small and gray: "Free to reuse with credit to <community> and Orca (CC BY 4.0). Removed questions, earlier wording and names of people are not in it." "CC BY 4.0" links to `https://creativecommons.org/licenses/by/4.0/`.

**Terms, Section 10, "Public data",** allows this and sets the limits: no usernames or ids of users, no earlier wording, nothing that is removed when the data is made, nothing from open communities.

`GET /api/communities/:slug/changes/download?format=csv|json&week=YYYY-MM-DD`, guest. Without `week`, every week that has changes, oldest first. 404 `curated_only`, 400 `invalid_format`, 400 `invalid_week`. Limited by address, 20 in 10 minutes. `Content-Disposition: attachment`, the file named `<slug>-changes-<week>.csv` or `<slug>-changes-all.json`.

**The content comes from `buildDigest`, week by week,** never from `change_events` directly. So the file and the page count the same, and what may not be shown is already gone. The mapping is one pure function in `backend/src/utils/changeExport.js`.

```json
{
  "format": "orca-changes/1",
  "community": { "name": "…", "url": "https://orcaconcepts.org/c/…" },
  "license": { "name": "CC BY 4.0", "url": "https://creativecommons.org/licenses/by/4.0/", "credit": "<community>, Orca (orcaconcepts.org)", "note": "The license does not cover the papers and web pages that are linked to." },
  "generated_on": "2026-12-31",
  "history_started_on": "2026-12-28",
  "weeks": [{
    "week": "2026-12-28", "week_end": "2027-01-04", "complete": false,
    "counts": { "new_questions": 12, "new_answers_on_existing": 3, "papers": 9, "first_answers": 2, "disagreements": 1, "grouped": 4, "moved": 1, "reworded": 2, "removed": 0, "brought_back": 0, "dates_corrected": 0 },
    "changes": [
      { "change": "new_question", "question": Q, "under": Q, "answers": [A] },
      { "change": "new_answer", "question": Q, "under": Q, "first_answer": true, "answers": [A] },
      { "change": "grouped", "question": Q, "under": Q, "previously_under": "…", "cause": "new_papers" },
      { "change": "moved", "question": Q, "under": Q, "previously_under": "…", "cause": "by_hand" },
      { "change": "reworded", "question": Q },
      { "change": "answer_edited", "question": Q },
      { "change": "brought_back", "question": Q }
    ]
  }]
}
```

- `Q` is `{ "text", "url" }`, the wording of today and the address of the card. `A` is `{ "text", "paper": { "title", "url", "publisher", "published_on" }, "disagrees" }`, with `disagrees` only when true.
- `under` is null at the top level. `previously_under` is the name of today, or null when that question is gone.
- **New questions and answers come from `groups`,** which holds every answer; `lists.newQuestions` shows only one for each question. A new question that other questions were only grouped under is not counted as new on the page; here it has `"grouping": true`.
- `dates_corrected` counts the papers where nothing but the date changed. They have no rows and are not in `reworded`; the page shows them as one line.
- `cause` is `new_papers`, `by_hand`, `tidying`, or left out when unknown. **What was folded away as tidying is in the file,** from `tidied.lists`, with `tidying`, and `counts` gets `"tidied": { "grouped": 0, "moved": 0 }`.
- **Left out on purpose:** the owners' note and the reasons for a change, for the same reason as above.
- A change whose text was erased (`to` is null) still says that the question was reworded, with its wording of today.

**CSV:** one line for each change, and one for each answer when a change has several. Columns: `week, change, question, question_url, under, previously_under, answer, paper_title, paper_url, publisher, published_on, disagrees, first_answer, cause`. UTF-8 with a byte order mark, so that Excel reads it; every field in quotes, quotes doubled, line breaks inside a text as a space. **A field that begins with `=`, `+`, `-`, `@`, a tab or a carriage return gets a `'` in front,** because a spreadsheet would run it as a formula.

## Not now

A copy on GitHub every week. Tags, "Raised by" and approaches in the file. A download of the whole graph. Notes for a period other than a week. A list of all notes.

## Afterwards

The next revision of the Privacy Policy names the note beside the reason an owner can give (Section 3) and beside what can be erased (Section 8).
