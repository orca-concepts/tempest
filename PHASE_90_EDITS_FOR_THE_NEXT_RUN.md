# Phase 90: What people changed, for the next run

Specified January 1, 2027. The Orca half of number 9 of "The list since December 31, 2026" in `ORCA_STATUS.md`. Curated communities only. The extractor half is `question-extraction/docs/FOLLOW_ORCA.md`. (If number 90 is taken by then, use the next one and rename this file.)

**Goal.** The extractor's next run builds on what people changed in Orca. For that, Orca says what was changed since the last import, and an import recognizes a question that was added here by hand.

**Today.** The import keeps what people changed, but the extractor does not know it. So it files new papers under questions that are gone, and the import has to leave them out after they were paid for.

**Good enough when** the trial under "Check" comes out as written there, on the real graph. Nobody sees a new page or button; the import preview has one more line, and only when it applies.

**Tried already.** Claude ran both parts on a local copy with the real graph and its history on January 1. The reading and the changes to the importer are in `docs/mockups/phase90-edits-reference.js`. Take them over, adjust them to the conventions, and write the tests. The App chat tried them again the same day, with the same numbers, and found three things that the reference does not do yet. They are marked **(App chat)** below.

**Not part of this phase:** a button or page for this, accepting or declining anything, tags, "raised by" lists, approaches, comments, and any change to what an import does with files that do not use the new field.

## 90a. The address

`GET /api/communities/:slug/edits?source=<source key>`, guest (`optionalAuth`, `choicesLimiter`), registered before `/:slug`.

| | |
|---|---|
| 200 | the answer below |
| 400 `invalid_source` | `source` is missing, or longer than 255 characters |
| 404 | no such community |
| 404 `curated_only` | an open community |
| 404 `no_import` | nothing was imported here from this source |

```json
{
  "format": "orca-edits/1",
  "source_key": "question-extraction:mechinterp-decomposition",
  "last_import": { "export_id": "…", "update_number": 3, "imported_on": "2027-01-01" },
  "questions": {
    "reworded": [{ "id": "o261", "text": "…" }],
    "moved":    [{ "id": "c91", "parent": { "id": "o422" } }, { "id": "o101", "parent": { "orca": 10040 } }],
    "removed":  [{ "id": "c166" }, { "orca": 13388 }],
    "added":    [{ "orca": 10040, "text": "…", "parent": { "id": "o16" } }]
  },
  "answers": {
    "edited":  [{ "id": "c476:arxiv-2507.12990", "question": { "id": "c476" }, "url": "…", "title": "…", "published_on": "2025-07-17", "publisher": "arXiv", "text": "…" }],
    "removed": [{ "id": "c477:arxiv-2507.12990" }],
    "added":   [{ "orca": 6825, "question": { "orca": 10041 }, "url": "…", "title": "…", "published_on": "2026-12-20", "publisher": "arXiv", "text": "…" }]
  }
}
```

- **It is the full difference between what the last import of this source set (`import_map`) and what stands here now,** not a log of changes. A change leaves the list by itself once an import carries it. Nothing is stored and nothing is confirmed.
- **Names.** A question is `{ "id" }` when this source knows it, otherwise `{ "orca" }` with its edge id. `parent` is null at the top level.
- **"Added" is everything visible that this source did not bring,** whoever brought it.
- **"Removed"** is every question of the source, and every question added by hand, that is not visible here now. Those beneath a removed one are in the list too. Answers that went with their question are not listed again. **(App chat)** That also holds for an answer without a row here (`link_id` is null) whose question (`imported_parent`) is removed. In a copy of a community, the reference lists 6 removed answers where the original lists 1.
- **(App chat) `last_import` is null** when this source has no import run here, which is so in a copy until its first own import. That is a 200, not `no_import`.
- **The same rules as the importer.** "Reworded", "moved" and "edited" must mean here exactly what the importer calls changed in Orca: the same hash for answers (move `answerHash` out of `importController.js` into `utils/answerHash.js` and use it in both places), and the same way to find a parent. A row without a recorded version (`imported_text` is null, in copies) is never reworded or moved.
- **What must not get out.** Nothing that is removed, hidden or legally held comes with its text, only with its number, and nothing says why it is gone. No user, no role, no date of a change, no earlier wording. Use `edgeVisibleSql` and `answerVisibleSql`. All other content is on the public page already.
- **Four queries, whatever the size,** joined in JavaScript. A version with joins over `import_map` took 3 seconds right after an import, when the tables had no fresh statistics. The reference takes 50 milliseconds for 3,340 questions.

## 90b. The import

**1. A question that was added here is recognized by its number.** A question in the file may carry `"orca": <positive whole number>`, its edge id here. Before anything is compared, each such question that has no `import_map` row yet is connected to that edge, when the edge belongs to this community and no other question of this source has it. `imported_text` and `imported_parent` are what the file says. From then on it is treated like every question that was imported before. So:
- it is not new, writes no change event, and counts as `connected`;
- when a person reworded it while the run was going on, the person's wording stays ("Your versions kept"). **Today it would come in a second time;**
- when it was removed meanwhile, it stays removed;
- questions that a person grouped under it are not reported as conflicts any more. Today "moved in Orca since the last import" comes up for each, because the importer does not know the group.

A number from another community (in a copy, for example) or one that is taken is ignored, and the question is matched by its text, as today. A value of the wrong type is a validation error.

**(App chat) What counts as wrong:** anything but a whole number from 1 to 2147483647, and the same number on two questions of one file. Missing or null means that there is none. The reference lets "12", 1.5, 0 and true pass silently, and the question then comes in a second time; 99999999999 stops the import with a server error.

**2. What was removed here is not "No longer in the source".** When the file leaves out a question that was removed here, the preview says nothing. The same for answers on such questions. Today each of them would be listed at every import, with a box to remove what is gone already.

**3. The preview** gets the line "Added here, now known to the tool" with the number, only when it is not 0.

**4. `docs/IMPORT_FORMAT.md`:** the field `orca`, a row under "Re-imports", and the address of 90a in a short part of its own, with the format above.

## Check

`backend/phase90-test.js`, in the manner of the earlier ones. A small community first, for every row of the tables above, every field, copies, legal holds, a contributor's question, and a second source in the same community. Then **the trial with the real graph** (`question-extraction/runs/mechinterp-decomposition/orca-import.json`):

1. Right after the import, every list is empty.
2. As an owner: remove `c166` and `o204` (four questions stand beneath it); reword `o261`; group the first three sub-questions of `o16` under a new question; move one question into a question beside it; add a question under `o1059` with an answer; add an answer to `o1059` itself; edit one answer and remove another.
   → reworded 1, moved 4, removed 6, added 2; answers edited 1, removed 1, added 2.
3. Make the file that the extractor would make from this, with one new paper under the new group and one on the added question. Reword the added question before importing.
   → the preview shows **1 new question, 2 new answers, 1 version kept, 2 connected, no conflict, and nothing under "No longer in the source"**.
4. Import it. Nothing stands there twice, and the history has only the new question and the two new answers. The same file again changes nothing.
5. Afterwards the lists have only what is still different: the wording from step 3, the six removed questions, the removed answer, and the two added answers.
   **(App chat)** With the two added answers in the file as well, they are connected ("already added in Orca"), not doubled, and leave the lists after the import. An added question that is removed while the run is going on stays removed.
6. Add `o204` again by its wording at its old place: it leaves the list of removed ones. Add a question and remove it: it is in the list with its number.

Also: `phase74c`, `82`, `85a`, `86a`, `86b` and `87b` still pass, and a file without the new field gives the same preview as before.

## Afterwards

- **It should be live before the January update** (number 15). The extractor works without it, but then knows nothing of what was changed.
- For the next revision of the Privacy Policy: wordings and answers that people add can be taken into the public files of a graph on GitHub. The Terms allow this already ("Public data", Section 10), and removed content is left out of later versions.
