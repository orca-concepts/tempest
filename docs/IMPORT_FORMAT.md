# Orca import format — `orca-import/1`

This document defines the file an external tool produces to populate a **curated**
Orca community. The Question Extraction Framework's `qx export orca` command writes
it, but any exporter can target it. The format is owned by the Orca repository; this
file is the source of truth.

Phase 74c. December 17, 2026. Phase 85a (December 30, 2026) adds the optional
top-level `provides` array and the optional `drawn_from`, `cause`, `approaches` fields
on questions and `code_url`, `names`, `bears_on` fields on answers. Phase 85e
(December 31, 2026) adds the optional `where` field on answers. Phase 87a (December 31,
2026) adds the optional top-level part `choices_sheet`, and a second, small file format,
`orca-choices/1`, for the page "How this graph is made" (see "The choices file" below).
Phase 90 (January 1, 2027) adds the optional `orca` field on questions, and an address that
says what people changed since the last import (see "What people changed" below).
Phase 91 (January 1, 2027) adds the optional top-level array `sentences`.
All of it is additive, so a file without them imports exactly as before.

## At a glance

- A single **JSON** file, **UTF-8**, at most **15 MB**.
- It describes three things: **questions** (a tree), **answers** (papers attached to
  questions), and **tag groups** (optional, with values).
- Every item carries a **stable id** (`id` for questions and answers, `key` for tag
  groups and values). Ids are strings, unique within their kind, and must stay the
  same across exports of the same source so that re-imports update the right rows
  instead of duplicating them.
- Imports go only into curated communities, through the community's **Import** button
  (owners only). Re-importing a newer file updates what changed and never removes
  anything on its own (see "Re-imports" below).

## Top-level shape

```json
{
  "format": "orca-import/1",
  "source": {
    "key": "question-extraction:mechinterp-decomposition",
    "name": "question-extraction",
    "version": "0.7",
    "generated_on": "2026-12-18"
  },
  "tag_groups": [
    {
      "key": "kind",
      "name": "Kind",
      "applies_to": "question",
      "multi": false,
      "show_on_cards": true,
      "values": [
        { "key": "answered", "label": "Answered question" },
        { "key": "ai_gap", "label": "AI-written open question" }
      ]
    }
  ],
  "questions": [
    { "id": "o1", "text": "How can a neural network be decomposed into interpretable parts?", "parent": null, "tags": { "kind": ["goal"] } },
    { "id": "c7", "text": "Do sparse autoencoders recover ground-truth features?", "parent": "o4", "tags": { "kind": ["answered"] } }
  ],
  "answers": [
    {
      "id": "c7:arxiv-2409.14507",
      "question": "c7",
      "url": "https://arxiv.org/abs/2409.14507",
      "title": "A is for Absorption: Studying Feature Splitting and Absorption in SAEs",
      "published_on": "2024-09-01",
      "comment": "Yes — but feature absorption degrades recovery as dictionary size grows.",
      "tags": { "answer_type": ["direct"] }
    }
  ]
}
```

## Fields

### `format` (required)
Must be exactly `"orca-import/1"`. Any other value stops the import.

### `source` (required)
- `key` (required, string, ≤255 chars): identifies this source across imports. The
  importer keys all of its bookkeeping on `(community, source.key)`, so the same
  export pipeline must always use the same `key`. Changing it makes the next import
  look like a brand-new source (everything created again).
- `name`, `version`, `generated_on` (optional): recorded for display only. Dates are
  `YYYY-MM-DD`.
- `export_id`, `previous_export_id`, `update_number` (optional; Phase 85a): the
  exporter's identifiers for this run and the run it was built from. Orca stores
  `export_id` and `update_number` with each import and uses them only to **warn** (never
  to block) when a file is the one already imported, is older than the last import, or
  was not built from it. Omitting them simply means no such warning.

### `provides` (optional, top-level array; Phase 85a)
Lists which of the link/approach/code kinds — `"drawn_from"`, `"names"`, `"bears_on"`,
`"code_url"`, `"approaches"`, `"where"`, `"sentences"` — this file carries **in full**. For a listed kind the file
is the whole truth for this source: whatever an earlier import of the same source stored
and this file does not hold is removed. A kind **not** listed is left exactly as it is;
if items in the file carry that kind anyway, it is ignored with one warning. An unknown
name in the array is a warning, not an error. `cause` is not one of these kinds — it is
always applied (like `reason`).

### `questions` (required, array)
Each question:
- `id` (required, string, non-empty, unique among questions): the stable id.
- `text` (required, string, 1–255 characters): the question wording. A question over
  255 characters is a validation error — shorten it in the exporter (the extractor
  caps questions at 250 and shortens at a word boundary with "…").
- `parent` (required, `null` or a question `id`): the question's single parent.
  `null` makes it a root. The parent id must be another question in the same file.
  **One parent per question in this format version.** A source that places one
  question under several parents exports its *first* parent here and lists the rest in
  `warnings` (see below); Orca stores the one placement.
- `tags` (optional, object): a map of **tag group key → array of tag value keys**.
  Every group key and value key must be declared in `tag_groups`. Values must respect
  the group's `multi` flag (a single-value group takes at most one value) and
  `applies_to` (a question can only carry groups whose `applies_to` is `question` or
  `both`).
- `raised_by` (optional, array; Phase 75b, curated communities only): the papers that
  raised this question. An array of **1–20** items, each either a `http://`/`https://`
  URL **string** or an **object** `{ "url": <url>, "title": <title> }` with an optional
  `title` (1–255 characters after trimming). A mixed array of strings and objects is
  allowed. In both forms the URL must be `http://`/`https://`, ≤2048 characters, and
  unique within the array. The title shown for a raised-by URL is the item's own
  `title` when given; otherwise it is taken from an answer in the same file with the
  same URL; if neither exists, the URL is stored without a title (Orca then falls back
  to any answer with that URL already in the community, and otherwise shows the URL's
  host). Raised-by URLs are checked by Google Safe Browsing alongside the answer URLs;
  an unsafe one is skipped and listed in the preview. Omitting the field leaves Orca's
  raised-by for that question untouched.

  ```json
  "raised_by": [
    "https://arxiv.org/abs/2501.16496",
    { "url": "https://arxiv.org/abs/2409.14507", "title": "A is for Absorption" }
  ]
  ```

- `reason` (optional, string, 1–300 characters after trimming; Phase 82): why this
  question is where it is — for a question that groups others, why it was added;
  otherwise, why it was moved there. Shown on the "What changed" dashboard. On import it
  is stored on the question's `question_added` / `question_restored` / `question_moved`
  event. Re-importing a file with reasons **fills them in** on questions already
  recorded by a prior import from the same source, but never replaces a reason already
  present (or one an owner/admin erased), and never touches a person-made event.
- `new_angle` (optional, object `{ "parent": <question id>, "text": <string, 1–200
  chars> }`; Phase 82): a side of an **existing** question (`parent`, which must be
  another question in the same file) that this newly-added question opens. Stored on the
  created question's `question_added` event, with `parent` resolved to its edge id (if
  that question is not available in Orca, no angle is stored).
- `drawn_from` (optional, array; Phase 85a; gated by `provides`): **1–20** ids of
  **other** questions in the file that this (AI-written) question was drawn from. Each id
  must name another question; duplicates and self-references are errors. A link whose
  drawn-from question is unavailable in Orca is left out and counted, not an error.
- `cause` (optional, string; Phase 85a): `"new_work"` or `"tidy_up"` — why the question
  was added or moved to where it is. Not gated by `provides`; stored on the question's
  `question_added` / `question_restored` / `question_moved` event like `reason`
  (including being filled in on events a prior import from the same source already wrote,
  when still empty).
- `approaches` (optional, object; Phase 85a; gated by `provides`): the sub-questions of
  this question grouped into approaches (or, with `kind: "positions"`, rival claims),
  each a colour group. Shape:
  ```json
  "approaches": {
    "kind": "approaches",
    "choice": "What optimisation target to use in place of a plain sparsity penalty",
    "items": [
      { "id": "a1", "name": "Supervised signals", "description": "Use labels or known directions in the loss.", "questions": ["o616", "o182"] },
      { "id": "a2", "name": "Architectural changes", "description": "Change the encoder/decoder form.", "questions": ["o238"] }
    ]
  }
  ```
  `kind` is `"approaches"` or `"positions"`; `choice` is 1–160 characters; `items` has
  **2–8** entries. Each item has an `id` (1–20 characters, unique within the question,
  stable across imports), a `name` (1–50), a `description` (1–160), and `questions`
  (≥1 ids). **Every listed question must have this question as its `parent` in the file.**
  A question may appear in several items. Colours are assigned by Orca: an approach that
  was there before keeps its colour; a new one gets the lowest colour (0–7) not in use on
  that question.
- `orca` (optional, whole number from 1 to 2147483647; Phase 90): the question's number in
  this community, for a question that a **person added in Orca** and that the exporter took
  up from "What people changed" (below). The import connects the two by this number before
  it compares anything, so the question is neither new nor there twice, whatever its wording
  is by then. It counts as `connected` and writes no change event. Missing or `null` means
  that there is none. The same number on two questions is an error. Only used while the
  source has no record of the question yet, so an exporter can keep sending it. A number from
  another community, or one that another question of this source already has, is ignored, and
  the question is matched by its text.

The questions form a tree: parents must be acyclic. A question that is its own
ancestor through the `parent` chain is a validation error.

### `answers` (required, array; may be empty)
Each answer is a paper attached to one question. It becomes a curated **answer**
(`concept_links` row) on that question's edge.
- `id` (required, string, non-empty, unique among answers): the stable id. A natural
  choice is `"<question id>:<paper id>"`.
- `question` (required, string): the `id` of the question it answers. Must be a
  question in the same file.
- `url` (required, string): `http://` or `https://`, ≤2048 characters.
- `title` (required, string, 1–255 characters).
- `published_on` (required, string, `YYYY-MM-DD`): a real calendar date, at most one
  year in the future.
- `comment` (optional, string): the answer text (for the extractor, the checked
  answer to the closed question).
- `publisher` (optional, string, ≤200 characters): the publication venue ("Published
  in"). Orca shows it before the date when present; it is left blank when omitted.
- `tags` (optional, object): same shape as question `tags`, but only groups whose
  `applies_to` is `answer` or `both` may be used.
- `code_url` (optional, string; Phase 85a; gated by `provides`): the authors' own code
  repository. `http://`/`https://`, ≤2048 characters. Checked by Safe Browsing (an unsafe
  one is skipped and listed; the rest of the answer stays). **Not** part of the answer's
  change hash — a changed `code_url` does not make an answer "changed" on re-import.
- `where` (optional, string; Phase 85e; gated by `provides`): where in the paper the
  answer comes from, e.g. `"Section 5.1, Table 4"`. Plain text, 1–200 characters after
  trimming (line breaks collapse to spaces). Not an address, so it is not Safe-Browsing
  checked. Like `code_url`, it is **not** part of the answer's change hash — a changed
  `where` does not make an answer "changed" on re-import.
- `names` (optional, array; Phase 85a; gated by `provides`): **1–5** of
  `{ "kind": "disputes" | "replicates", "text": <1–400>, "url"?: <http(s)>, "title"?: <1–255> }`
  — the earlier work this answer says it disputes or repeats. `text` is required (most
  such works are not in the graph). A `url`, when present, rides the Safe Browsing batch.
- `bears_on` (optional, array; Phase 85a; gated by `provides`): **1–20** of
  `{ "answer": <answer id in the file>, "kind": "qualifies" | "scope_gap", "text": <1–400> }`
  — this (later) answer changes how the named (earlier) answer reads. `answer` must name
  another answer in the file. A link whose earlier answer is unavailable in Orca is left
  out and counted, not an error.

### `tag_groups` (optional, array)
Owners can create tag groups by hand in Orca; this section lets an exporter ship them.
Each group:
- `key` (required, string, unique among groups): the stable key the importer maps on.
- `name` (required, string, ≤60 characters): the display name. On re-import an
  owner-edited name is kept — the group is matched by `key`, not `name`.
- `applies_to` (required): `"question"`, `"answer"`, or `"both"`.
- `multi` (optional, boolean, default `false`): whether a question/answer may carry
  more than one value from this group.
- `show_on_cards` (optional, boolean, default `true`): whether chips show on cards.
- `values` (required, array): each `{ "key": <stable key>, "label": <display label ≤60 chars> }`.
  Value `key`s are unique within their group.

Limits match the in-app tag limits: at most **20 groups per community** and **30
values per group**. Exceeding them stops the import.

### `choices_sheet` (optional, object; Phase 87a)
What the page "How this graph is made" shows: `tool`, `choices` and `basics`, with the
same shape and limits as in "The choices file" below, without `format` and `source`. It is
checked and applied together with the graph: a mistake in it stops the whole import. A
file without this part leaves the page as it is.

### `sentences` (optional, array; Phase 91; gated by `provides`)
A sentence or two, written by AI, that stands above a section of "What changed" and says
what its new results say together. Newest first, at most **400**.

```json
"sentences": [
  { "section": "new_angles", "text": "Two common tests come into question. …", "questions": ["c2205", "c2234"] }
]
```

- `section` (required): `"disagreements"`, `"new_angles"`, `"first_answers"` or
  `"new_questions"`.
- `text` (required, string): 1–400 characters after trimming. Plain text: addresses do not
  become links.
- `questions` (required, array): the **1–3** different questions of the file that the
  sentence rests on. Readers see them directly below it, in this order.

**There is no week in the file.** Orca shows a sentence in the week whose list of that
section holds all the questions it cites, whenever the file is imported. If several fit, the
first in the file counts. A new answer to an older question does not make that question one
of the week's new questions.

**A sentence is shown only while what it rests on still stands.** Orca remembers every answer
that the file has on the cited questions, with its `comment` as it was when the sentence
first came. If a question or one of those answers is removed, hidden or held for legal
reasons, or the comment of one is changed, the sentence is not shown. It returns when the old
state does.

A sentence is left out, and counted under "Links left out", when a question it cites is not
available in Orca or has no answer in the file, or, for a new sentence, when one of those
answers is not in Orca (for example because an owner deleted it).

### `warnings` (optional, array of strings)
Free-text notes from the exporter (for example, "question c7 also placed under o2;
only the first parent was exported"). They are shown to the owner in the import
preview and are never acted on.

## Validation rules (checked before any change)

The whole file is validated first. If anything below fails, the import makes **no
changes** and returns `400 invalid_import` with a list of the offending items (each
with its id, text, and the reason):

1. `format` is exactly `orca-import/1`.
2. `source.key` is a non-empty string (≤255 chars).
3. Question `id`s are present, non-empty, and unique; answer `id`s likewise; tag group
   `key`s unique; value `key`s unique within a group.
4. Every question `text` is 1–255 characters; every answer has a valid `url`, a
   `title` of 1–255 characters, and a valid `published_on`. A question's optional
   `raised_by`, when present, is an array of 1–20 items, each a `http://`/`https://`
   URL string or an object `{ url, title? }` (title 1–255 characters when given); every
   URL is ≤2048 characters and unique within the array.
5. Every `parent` is `null` or references a question in the file (no missing parents).
6. The question tree has no cycles.
7. Every tag reference in `questions[].tags` / `answers[].tags` names a group and value
   declared in `tag_groups`, respects `applies_to`, and respects `multi`.
8. (Phase 85a) Every new field present is well-formed: `provides` is an array of
   strings; `drawn_from` is 1–20 ids of other questions in the file; `cause` is
   `new_work`/`tidy_up`; `approaches` has a valid `kind`, a `choice` of 1–160, 2–8
   `items` with unique 1–20 ids, 1–50 names, 1–160 descriptions, and `questions` that are
   sub-questions of the bearing question; `code_url` is an http(s) URL ≤2048; `names` is
   1–5 items with a valid `kind`, 1–400 `text`, and optional valid `url`/`title`;
   `bears_on` is 1–20 items each naming another answer in the file with a valid `kind`
   and 1–400 `text`; (Phase 85e) `where` is a string of 1–200 characters after trimming.
   A wrong shape or an id not in the file stops the import.
9. (Phase 87a) `choices_sheet`, when present, keeps the rules under "The choices file".
10. (Phase 90) A question's `orca`, when present and not `null`, is a whole number from 1 to
    2147483647 (not a string), and no two questions in the file have the same one.
11. (Phase 91) `sentences`, when present, is an array of at most 400 objects, each with a
    valid `section`, a `text` of 1–400 characters, and 1–3 different ids of questions in the
    file.

## Re-imports (how the importer treats each item)

Imports are compared against what the previous import of the same `source.key` left
behind (the `import_map` bookkeeping). Per item:

- **New** (never imported before): created. A question reuses an existing
  same-text concept in the community (case-insensitive) and gets a new edge under its
  parent's edge; an answer becomes a new `concept_links` row (`added_by` = the
  importer). Answer URLs are checked by Google Safe Browsing; an unsafe URL is skipped
  and listed.
- **Added in Orca by a person, and now in the file with its number** (`orca`; Phase 90):
  connected, not created. What the file says is recorded as the last-imported version, and
  from then on the question is treated like every other. So if a person reworded, moved or
  removed it while the tool was running, their version stays ("Your versions kept").
- **Changed in the source, untouched in Orca since the last import**: applied. A text
  change renames the question; a parent change moves it; an answer change edits the
  link; tag changes are set.
- **Owner changed it in Orca** (Phase 85a fix 1): wording and place are judged
  separately, each by comparing three versions — what the last import set, what the file
  says now, and what Orca says now:

  | File since last import | Orca since last import | Result |
  |---|---|---|
  | same | same | nothing |
  | changed | same | applied |
  | same | changed or deleted | **kept** (listed under "Your versions kept", not a conflict) |
  | changed | changed to the same thing | agreed: recorded, nothing else |
  | changed | changed differently, or deleted | **conflict**: listed, the owner's version stays |

  The same rule applies to an answer's fields and to a question's raised-by list. A
  **conflict is reported once**: a real import then records the file's version as the
  last-imported version, so the next import sees "same / changed" (kept). A question an
  owner deleted counts as deleted; a question or answer deleted in Orca is never re-added.
  A **new** question or answer beneath a deleted question is still a conflict. A question
  whose wording or place was kept still receives its tags, raised-by, links and
  approaches. In a copied community an item that was not copied has no recorded version,
  so it counts as "same / deleted" (kept, and its wording is never written to the record).
- **No longer in the source**: **listed, and kept** unless the owner ticks it for
  removal in the preview. Removal soft-deletes the question (and its subtree) or hard-
  deletes the answer. What is gone in Orca already (a question that was removed or is held
  for legal reasons, everything beneath it, and their answers) is not listed (Phase 90).

The `provides` link/approach/code kinds are rebuilt from the file on each import (for
the kinds listed), but an unchanged re-import leaves their rows — and the approach
colours — exactly in place. None of these writes a change event.

**Sentences** (Phase 91): a later file replaces the earlier ones, so it has to hold the
sentences of all earlier updates as well; an empty list takes them all away. A sentence with
the same section, text and questions stays the same sentence. So one that an owner removed
stays away for as long as the file sends it, and one that stopped being shown because an
answer was corrected does not come back when the file carries the correction. With a new
wording it is a new sentence. They are not in copies of a community, the emails or the
download.

Tag groups and values are created by `key` when missing; existing ones keep their
owner-edited names. The preview is produced by a **dry run** that performs the whole
import in a transaction and rolls it back, so the preview and the real import can never
disagree.

**Raised-by re-imports** follow the same owner-edits-win rule, per question: the
importer records the raised-by set it last applied (`imported_raised_by`). On the next
import, if the question's current raised-by set in Orca equals that recorded set, the
source's new set is applied; if it differs (an owner edited raised-by in Orca), the
source's set is skipped and the question is listed as a conflict. New questions always
get the source's set. Raised-by changes are counted in the dry-run preview alongside
tag changes. The comparison is **URL-based**: changing only a raised-by item's `title`
in the source (with the same set of URLs) is not treated as a change and does not
re-apply.

## What people changed — `orca-edits/1` (Phase 90)

`GET /api/communities/<slug>/edits?source=<source.key>`, no login needed, curated
communities only. It lets an exporter build its next file on what people changed in Orca.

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

- **It is the full difference** between what the last import of this source set and what
  stands in Orca now, not a log. Nothing has to be confirmed: a change leaves the list by
  itself once an import carries it, so the same change can come several times.
- A question is `{ "id" }` when this source knows it, otherwise `{ "orca" }` with its number
  in Orca, which is what goes into the `orca` field of the next file. `parent` is `null` at
  the top level.
- **`added`** is everything visible that this source did not bring, whoever brought it.
- **`removed`** is every question that is not visible now, those beneath a removed one
  included. It has only the id or number, and never says why. Answers that went with their
  question are not listed again.
- **`reworded`, `moved` and `edited`** mean what the importer calls changed in Orca.
  `publisher` alone does not make an answer edited.
- `last_import` is `null` in a copied community until its first own import.

## Copies (Phase 84)

A copied community keeps the record of its original's imports, so a newer file with
the same `source.key` **updates** the copy instead of adding everything a second time.
It also carries the Phase 85a/85e extras: `code_url` and `where` (source location) on
each answer, the graph links whose
**both ends were copied** (a `drawn_from` needs both questions, a `bears_on` both
answers; a `names` link needs only its answer), and each approach set with its questions
and colours (an approach with no copied question is left out, and so is a set left with
fewer than two approaches). The new rows point at the copy's own source record, so a
later import updates them.

- Someone who takes over the extractor's run folder to update a copy should **keep the
  same `source.key`**. With a new key, every answer is created again (the importer has
  no record to reconcile against).
- A question or answer that was not copied (it was hidden, soft-deleted or legally held
  in the original, or sat beneath one of those) is carried over as a *deleted* item in
  the copy's record: the file cannot bring it back, and the copier never receives its
  wording.
- The numbers in `orca` (Phase 90) belong to one community. In a copy, those of the original
  are ignored.
- In a copy, Orca does not know which question an answer belonged to when that answer was not
  copied. "What people changed" then reads it from the answer's id, so use ids of the form
  `<question id>:<paper id>`.
- Once a copy has been updated from its owner's own run, do not import the original's
  files into it any more. Both runs hand each new item the next free id, so the same id
  would come to mean two different questions.

## The choices file — `orca-choices/1` (Phase 87a)

A small file for the page "How this graph is made" (`/c/<community>/how`). It says which
tool made the graph and what it does where it could have done something else. It goes in
through the same **Import** button, curated communities only, owners only. **It changes
nothing in the graph**, so it can be imported at any time, before or after a graph file.

```json
{
  "format": "orca-choices/1",
  "source": {
    "key": "question-extraction:mechinterp-decomposition",
    "name": "question-extraction",
    "generated_on": "2026-12-31"
  },
  "tool": {
    "name": "question-extraction",
    "url": "https://github.com/orca-concepts/question-extraction"
  },
  "choices": [
    {
      "key": "same",
      "group": "What is taken from a paper",
      "question": "When do two papers answer the same question?",
      "here": "Only when they tested the same thing in comparable settings.",
      "result": "8 of 2,255 questions have answers from more than one paper.",
      "way": "https://github.com/orca-concepts/question-extraction/blob/289a0e1/prompts/place.md#same-comparable-settings",
      "example": {
        "note": "Two studies with nearly the same question, kept apart",
        "questions": ["c941", "c1427"]
      }
    }
  ],
  "basics": ["A question never gives away its answer."]
}
```

| Field | Required | What it is |
|---|---|---|
| `source.key` | no | The `source.key` of the graph file. The ids in `example.questions` belong to it. Without it, they are looked up in every source of the community. |
| `source.generated_on` | no | Shown as "as of …". `YYYY-MM-DD`. |
| `tool.name`, `tool.url` | no | At most 200 and 2048 characters. A link the owner entered in Orca counts before this one. Without any link, readers see the name, or "not given". |
| `choices` | yes | At most 60, in the order of the page. |
| `choices[].key` | yes | 1–60 letters, digits, `-` or `_`; unique. Must stay the same from file to file: comments and earlier versions hang on it. |
| `choices[].group` | yes | The heading it stands under, at most 80 characters. |
| `choices[].question` | yes | The choice, as a question that could be answered differently. At most 200. |
| `choices[].here` | yes | What is done in this graph. At most 500. |
| `choices[].result` | no | What came of it, preferably in numbers. At most 500. |
| `choices[].way` | no | The address of this way of doing it, usually the lines in the tool that do it. See below. At most 2048. |
| `choices[].example` | no | `note` (at most 300) and up to two question ids from the graph file. Questions that are not visible are left out. |
| `basics` | no | At most 60 plain rules of at most 300 characters, for what nobody would do differently. Shown folded up. |

Every link starts with `http://` or `https://` and goes through the same safety check as
paper links; a flagged one is left out and reported. Any other mistake stops the import
with `400 invalid_import`, and nothing changes.

### What counts as a change

- **A different `here`** begins a new version. The old one stays on the page under
  "Earlier", with its comments. A corrected typing mistake counts too, so reword `here`
  only when something else is done.
- **A different `question`, `result`, `group`, `way` or `example`** updates the current version:
  numbers and addresses change with every run.
- **A choice that is missing from the file** is no longer listed. Its comments can then only
  be read, in the owner's inbox. If the key comes back, that is the next version, and the
  comments return with it.

So the file always holds **all** choices, not just the changed ones.

### `way`: the link to other graphs

An answer in any curated community whose address is the same as `way` belongs to this
choice. The answer's card then says "Used in <this graph>", or "Used before in …, until …"
after a change, and the choice gets "Other ways of doing this", a link to that card.

- For a GitHub address of the form `github.com/<owner>/<repository>/blob/<version>/<path>#<name>`,
  the `<version>` does **not** count in the comparison. Each graph can link to the exact
  version it was made with.
- So `<path>#<name>` has to stand for one way of doing it. Keep the name as long as the tool
  does it this way, and use a new name when it does something else.
- Every other address has to be exactly the same.

### `choices[].change` — what an owner may change (Phase 87b)

A choice may carry an optional `change` part that says whether, and how, an owner can change
it on the page. Orca knows nothing about any particular choice; the tool says so here. When
an owner changes a choice, nothing in the graph changes: Orca records a waiting change, which
the tool reads from the public page and uses **from the next run on**. The run's import file
then carries the new wording in `here` and the number of the change in `change.followed`,
which turns the waiting change into a new version.

```json
"change": {
  "kind": "number",
  "value": 10,
  "min": 4,
  "max": 50,
  "text": "A group is split when it passes {value} questions.",
  "applies": "Groups already in the graph are split only when they grow further or are tidied up.",
  "note": "…",
  "own": 10,
  "followed": 12
}
```

| Field | For | Rule |
|---|---|---|
| `kind` | all | One of `words`, `number`, `date`, `list`, `pick` (changeable), or `start`, `code` (shown as gray text, not changeable). With no `change` at all, nothing is shown. |
| `value` | number, date, list, pick | The value now: a whole number; `YYYY-MM-DD`; 1–60 texts of 1–100 characters; one of the option values. |
| `min`, `max` | number | Whole numbers, `min` < `max`. |
| `options` | pick | 2–12 of `{ value, label }`, each at most 100 characters, values unique. |
| `text` | number, date, list, pick | The sentence for the page, at most 300, with `{value}` (number, date, pick) or `{count}` (list) exactly once. |
| `text_zero` | number (optional) | The sentence when the value is 0, at most 300. |
| `applies` | optional | What happens to what is already in the graph, at most 200. |
| `note` | optional | A hint shown under the form, at most 200. |
| `own` | optional | The tool's own way (a text for `words`, otherwise a value). Only given once the choice has been changed; it lets the owner go "Back to the tool's own way". |
| `followed` | optional | The number of the Orca change this file's state follows. On import, a waiting change with this id becomes a new version. Not shown on the page. |

The kinds `words`, `number`, `date`, `list`, `pick` are the twelve changeable choices of the
reference tool (`reach`, `split`, `same`, `length`, `under`, `conflict`; `size`, `gaps`; `age`;
`sources`; `check`, `judge`). `start` (`top`) and `code` (`raised`, `order`, `reword`) are
shown but cannot be changed. A mistake in `change` stops the whole file, like any other.

**After a change, the choice has no `way` in the file.** The address in `way` stands for the
tool's own way of doing it, and that is no longer what happens here. The page then shows no
link to GitHub for it, the earlier version keeps its link, and "Other ways of doing this"
still leads to the same card. A change back to the tool's own way brings the `way` back.

An option in `own` that is no longer among the `options` is ignored: there is then no way back
to it.
