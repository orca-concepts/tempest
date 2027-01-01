# Phase 87: Choices

Specified December 31, 2026. **87a live since December 31, with the live graph's choices and the shared community. 87b-1 live since December 31; 87b-2 built and reviewed the same day.** Curated communities only. Step 2 of the plan "owners run and hone their own graphs" (`ORCA_STATUS.md`, To-Do List). It replaces a first draft of the same day, `PHASE_87_RULES.md`, which listed rules.

**Goal:** owners, readers and other tool builders see how a graph is made, as choices that could have been made differently, and can talk about them: about this graph, and about the choice in general.

Pictures, drawn with the live graph's choices: `docs/mockups/phase87-page.png`, `phase87-page-phone.png`, `phase87-used-in.png`, and with a made-up change `phase87-versions.png`.

## Decided by Miles, December 31

1. **Choices, not rules.** Each is a question ("When do two papers answer the same question?"), what this graph does, and what came out, with a real example where there is one. A choice is listed only if a sensible owner could make it differently. Rules that nobody would argue with are folded away at the end.
2. **No "weak point" field.** What is weak about a choice belongs in the discussion.
3. **Two places to talk:** about this graph, on its own page; about the choice in general, in a shared community.
4. **The shared place is an ordinary curated Orca community.** A choice is a question, each way of doing it is an answer that links to the tool on GitHub, something nobody has tried is an open question, and suggestions, comments and Accept work as everywhere.
5. Each way links to GitHub and to the communities that use it, straight to their page of choices.
6. **Changes leave a trace.** A choice has versions, and a comment belongs to the version it was written about. In the shared community a way is never rewritten: a new way is a new answer, and the old one stays.
7. From the first draft: the page is public. It opens with "Extraction Tool:" and the link, then "Orca cannot verify…", and points to the answers. No owner names on it. Owners are encouraged to publish their tool; without a link, readers see "Extraction Tool: not given".

## Parts

| Part | What |
|---|---|
| **Shared community** | No code. A file of 17 choices, 23 ways and 8 open questions from our own history, imported like any graph |
| **87a** | The page of choices, its discussion, and the links between it and the shared community |
| **87b** | Changing a choice: the owner writes it in Orca, and the extractor uses it from the next run on |
| **87c** | The same papers with different choices, side by side. Worth building once a second tool or community exists |

**87a is good enough when** the page shows the 16 choices from `question-extraction/tmp-out/orca-choices-mechinterp.json`; a guest can read all of it on a phone; a reader can start a discussion on a choice and the owner finds it in the inbox; an answer in the shared community says "Used in …" and the link opens that choice, and the other way round; a second file with a changed choice keeps the old version with its comments; and no question, answer, tag or change-history row changes through any of this.

## 87a. The page

### Where

`/c/:slug/how`, built like `/c/:slug/changes`. A button "How this graph is made" stands beside "What changed" in the community header, on the community page only, for everyone, in every curated community. `/c/:slug/how#same` opens the page at that choice and highlights it, like a link to a card.

It replaces the section "How this graph is made" from Phase 84b and its four text boxes, which are empty on the live site. The community page keeps the line "What is different: …" of a copy.

### What it shows

From top to bottom:

1. The community's name as a link back, and "How this graph is made".
2. **"Extraction Tool:"** and the link. Shown is the address without `https://`; for GitHub only owner and repository, also when the link goes to an exact version. A link the owner typed counts first, then the one from the file. With neither: "Extraction Tool: not given".
3. "Orca cannot verify that this tool was used, or that the choices below were followed. You can check the answers: each one links to its paper." When at least 90% of the visible answers have `source_location`, the last sentence ends "…links to its paper and says where in it to look." The first sentence names only what the page shows: with a tool and no choices "…that this tool was used.", with choices and no tool "…that the choices below were followed.", with neither "Orca cannot verify how this graph was made."
4. "Each choice could have been made differently. Last import December 28, 2026."
5. The choices in their groups, in the order of the file.
6. "▸ The tool's other rules (9)": the plain list.
7. "The choices and numbers come from the tool, as of December 31, 2026."

**A choice:** the question; what is done here; what came out, in gray; and a row of links:
- **"▸ Example"** opens the file's example: one line, and one or two questions of this graph, each a link to its card.
- **"Discuss here (3)"**: the discussion of this choice for this graph, with the number of visible comments on the current version. Decided ones count too, because they are still part of the discussion.
- **"Other ways of doing this"**: the card in the shared community (see below). Left out when there is none.
- **"See it on GitHub"**: the address of this way.

**When a choice has changed,** a gray line stands below what came out: "Since January 9, 2027." and "▸ Earlier (1)", which opens the earlier versions, newest first: what was done, what had come out by then, until when, its link on GitHub, and "2 comments", which opens the discussion at that version.

**Without a file,** the page has points 1 to 3 and "The choices behind this graph have not been described yet." **A community that never had an import, a link or a file** shows only "Nothing has been imported here. The questions and answers were added by hand."

An owner also sees "Add the link" or "Change the link" beside the tool, with "If you changed the tool, link to your own copy. Check that it holds no keys or private papers.", and in a copy "What is different from the original" in the same form. There is no "Change" for a choice yet, because it would change nothing until the extractor reads it (87b).

### Versions

- Each file that comes in is compared with the one before, choice by choice, by `key`. **A new version begins when `here` says something else** (spaces aside). A new number in `result`, a new wording of `question` or a newer address updates the current version: numbers change with every run, and that is no change of mind.
- A choice that is missing in a new file ends; if it comes back later, that is the next version.
- The date of a version is the day its file was imported.

### Discussion of a choice

It is reader feedback, with everything that has: comments, replies, votes, hiding, editing until the owner answers, the limits, and the rules in the Terms.

- A comment on a choice is a feedback item of kind `general` with `choice_key` set and no `edge_id`. `snapshot` holds the choice's question and what was done here at that time.
- The comment also stores the version (`choice_version`), and `snapshot` what had come out by then.
- **In the panel,** comments on the current version come first. Those on earlier versions stand below, under "About an earlier version, until January 9, 2027:" and what was done then. They can still be answered and decided. New comments always belong to the current version. With only one version there are no headings.
- When the number has changed since a comment was written, the comment shows "When this was written: 8 of 2,255 questions have answers from more than one paper."
- An owner who changes a choice because of a comment marks the comment incorporated, as for every other suggestion.
- "Discuss here" opens a panel like the one on a card: the choice, "Add a comment" and the comments. A guest sees them and is asked to log in to write.
- The owner's inbox shows it as "Comment" with "On a choice" and the choice's question, and "Open the choice". Instead of the line about changing the page it says "To follow it, change the choice in your file and import the file, then mark this incorporated."
- Everything that today reads "no `edge_id`" as "the list of root questions" must leave these out: the page panel's list, its count, and the numbers on the community page.
- When a later file no longer has the choice, its comments move to "Archived" in the inbox, like those of a deleted question.

### The links between a graph and the shared community

**The address of the way is the key.** A choice in the file has `way`, for example `https://github.com/orca-concepts/question-extraction/blob/<version>/prompts/place.md#same-comparable-settings`. The answer in the shared community has the same address. The name after `#` stands for this way of doing it and stays the same for as long as the tool does it this way. **For GitHub, the version in the address does not count when two addresses are compared,** because a graph links to the exact version it was made with, and that changes with every run. Other addresses must be equal (trimmed). Nobody has to maintain a list:

- **On an answer, in any curated community:** "Used in Mechanistic Interpretability: Network Decomposition", a link to `/c/:slug/how#same`, when a curated community has a choice with this address. Up to three by name, then "and 4 more", which opens the rest. A community that has moved on stands below: "Used before in …, until January 9, 2027". Nothing is shown when there is none, and the community itself is left out.
- **On a choice:** "Other ways of doing this" opens the card whose answer has this address, in another curated community. If several do, the oldest answer counts. When the current way is not there yet, the card of the version before it is used: the choice is the same.

Both are found with a fixed number of queries for a page.

### A comment on one of several answers

A card in the shared community often has several ways, and a comment should say which one it means. So the form for a comment ("Something else") gets "About", with "The whole question" and each answer, when a card has an answer. It uses `target_link_id` and the answer in `snapshot`, which exist, and the comment shows "On “Two sentences and about 40 words”". This is for every curated community.

### The file

`orca-choices/1`, a small file through the community's **Import** button. It changes nothing in the graph, so the page can be brought up to date at any time. `orca-import/1` may carry the same block as an optional top-level part `choices_sheet`, without `format` and `source`.

```json
{
  "format": "orca-choices/1",
  "source": { "key": "question-extraction:mechinterp-decomposition", "name": "question-extraction", "generated_on": "2026-12-31" },
  "tool": { "name": "question-extraction", "url": "https://github.com/orca-concepts/question-extraction" },
  "choices": [
    {
      "key": "same",
      "group": "What is taken from a paper",
      "question": "When do two papers answer the same question?",
      "here": "Only when they tested the same thing in comparable settings.",
      "result": "8 of 2,255 questions have answers from more than one paper.",
      "way": "https://github.com/orca-concepts/question-extraction/blob/289a0e1…/prompts/place.md#same-comparable-settings",
      "example": { "note": "Two studies with nearly the same question, kept apart", "questions": ["c941", "c1427"] }
    }
  ],
  "basics": ["A question never gives away its answer."]
}
```

- `key`: letters, digits, `-`, `_`, up to 60, unique in the file and the same in every file of this tool. Comments and links hang on it. `group`: up to 80. `question`: up to 200. `here`: up to 500. `result`: up to 500, optional. `way`: http or https, up to 2048, optional. At most 60 choices, 60 basics of up to 300 characters.
- `example.questions`: up to two question ids of the same source. One that is not in this community, or not visible, is left out; an example without questions shows only its line.
- All addresses go through Safe Browsing. An unsafe one is left out with a warning.
- Each file replaces the one before it. Any mistake refuses the whole file, with one message for each, like every import.
- **In the import window:** "Choices: 16", how many are new, changed or gone, and "Nothing in the graph changes." When neither the owner nor the file has given a link to the tool, the window asks for one before "Confirm": "Extraction Tool. Orca cannot verify how your file was made. A public tool lets readers see for themselves, so they are more likely to trust your graph." It can stay empty.

### Data

- `communities.choices_sheet JSONB`: the last block, with the time it came in. It is replaced as a whole. Lists of communities must not send it.
- `community_choice_versions`: `id`, `community_id` (CASCADE), `choice_key`, `version` (from 1), `question`, `here`, `result`, `way`, `way_key` (the address without the version, indexed), `started_at`, `ended_at` (NULL for the current one). Unique `(community_id, choice_key, version)`, and one current version for each choice. The page and "Used in" read from here; the sheet gives the order, the groups, the examples and the plain rules.
- `feedback_items.choice_key VARCHAR(60)` and `choice_version INTEGER`, with an index on `(community_id, choice_key)`.
- `communities.method` stays. The page reads `tool_url`, `tool` (shown when there is no link) and `differs`. The other four parts are no longer shown or edited, but saving the link keeps what is stored.

### Backend

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/api/communities/:slug/how` | Guest | Everything the page needs, with the examples' questions and links, the number of visible comments for each version of a choice, and `isOwner`. No user name or id |
| GET | `/api/feedback/choice?communityId=&key=` | Guest | The comments on one choice, in the same shape as those of a card |

- `POST /api/feedback` takes `{ communityId, choiceKey, kind: 'general', comment }`. 404 `unknown_choice` when the choice has no current version. The server sets the version. The other feedback endpoints work as for every item.
- The reads of a page's questions add `usedIn: [{ name, slug, key, until }]` to answers, in curated communities.
- **Import:** `importGraph` recognizes `orca-choices/1` before `validateFile`, with the same owner check and `dryRun`. For `orca-import/1` the block is checked with the file and written in the same transaction as the graph.
- **Copying** takes the sheet along, with the link that the original's page shows. Each choice starts at version 1 in the copy. Comments are not copied, as for other feedback.

### As built (December 31)

- Backend: `utils/communityChoices.js` (checking, versions, the page, "Used in"), `controllers/choicesController.js`. Frontend: `pages/CommunityHow.jsx`, `components/ChoiceFeedbackPanel.jsx` (the discussion; each comment is the same `FeedbackItem` as on a card), `components/ExtractionToolForm.jsx` (the link, and "What is different" in a copy).
- "Other ways of doing this" links to the answer (`/link/<id>`), which always opens the card that holds it. A `/concept` link would open the question's own page when it has sub-questions.
- The ids in an example belong to the `source.key` of the choices file, so they are looked up in that source only.
- The format is described in `docs/IMPORT_FORMAT.md`, "The choices file".
- Tests: `backend/phase87a-test.js`, 76 checks. Checked in a browser as guest, reader and owner at 1280 and 375 pixels, with the real graph and both files.

### Not now

Changing a choice (87b). Comparing tools on the same papers (87c). The word "papers" on cards whose answers are tools. Choices in "What changed" and in the emails. Posting a comment in both places at once. Telling the shared community by itself that a graph has changed its way (later: "Suggest this way there", which fills in a suggestion).

## The shared community

File: `orca-import-extraction-choices.json`, made by Claude from the commits, build notes and records of `question-extraction`; every number was counted again on December 31. **Live since December 31** at `/c/how-to-extract-questions-from-papers`. The prepared first comments (`first-comments.md`) are not posted for now (Miles, December 31).

**Who can change it**

| Who | What |
|---|---|
| Owners | Everything: questions, answers, the structure, accepting suggestions |
| Contributors | Add questions and answers at once; change or remove only their own. The right role for people who maintain a tool |
| Anyone with an account | Suggest a rewording, another way, a new question, or a comment. An owner accepts or declines |
| A tool or a graph | Nothing by itself |

What came in through Accept belongs to the owner who accepted it, so the person who suggested it can suggest further changes but not edit it. Someone with a tool of their own is therefore better off as a contributor.

**How changes are kept**

- **A way is not rewritten when a tool changes its mind.** The new way becomes a new answer and the old one stays with what came of it. So each card shows what was tried, and comments stay true.
- An answer is edited only to correct it or to bring its numbers up to date. Every edit is recorded with the text before and after (Phase 78) and shows on "What changed" and in the emails.
- "Used in" follows by itself: after the next import of a graph's file, the graph moves from the old way to the new one, and stays visible at the old one with its date.

Tools by other people come in as suggestions ("Suggest a paper that answers this") and are added with Accept. Orca does not check their code. Someone who copies another tool's instructions reads them first; nothing is taken over by itself.

## 87b. Changing a choice

Specified December 31, 2026. Miles asked whether this needs laborious testing. It does not: a changed choice only means that the extractor is given other words or another value. So there is **no comparison page and no separate trial.** The first run with a changed choice is kept small (`qx update <run> --max-papers 10`), and nothing reaches the graph before the owner has seen the import preview.

Pictures: `docs/mockups/phase87b-change.png` (owner, words), `phase87b-number.png` (owner, a number, and two choices that cannot be changed), `phase87b-reader-phone.png` (reader).

**Two parts, in two repositories.** They meet in two places only: the page's data, `GET /api/communities/:slug/how`, and the choices block in the import file.
- **87b-1, in `orca-public`:** the owner changes a choice on the page. This section.
- **87b-2, in `question-extraction`:** the tool reads the change, works by it and reports back. Spec there: `docs/CHOICES.md`.

**Good enough when** an owner can change each of the twelve choices that the tool can take, with the kind of field that fits; everyone sees "From the next run on: …"; the next import turns it into a new version with "Since …" and "Earlier"; an undone change leaves nothing behind; and a change never alters a question, answer, tag or change-history row.

### The way of a change

1. The owner presses **Change** on a choice, writes what should be done instead, and saves.
2. The page shows it to everyone as **"From the next run on: …"**. Nothing else changes.
3. At the start of the next run the tool reads the public page, shows the owner the change, and uses it. No key or password is involved, because the page is public and only owners can write on it.
4. The run's import file carries the choices block. The changed choice has the new text in `here` and the number of the change in `change.followed`.
5. The import begins a new version, as in 87a, and the "From the next run on" line goes.

### What can be changed

The tool says so in its file, with an optional part `change` for each choice. Orca knows nothing about any particular choice.

| `kind` | What the owner sees | Choices of our tool |
|---|---|---|
| `words` | A text field, "What should be done instead?" | reach, split, same, length, under, conflict |
| `number` | A number between `min` and `max`, inside its sentence | size, gaps |
| `date` | A date, inside its sentence | age |
| `list` | A text field, one entry on each line | sources |
| `pick` | A choice from `options`, inside its sentence | check, judge |
| `start` | "Chosen when the graph was started", in gray | top |
| `code`, or no `change` | "Built into the tool", in gray (with no `change` at all: nothing) | raised, order, reword |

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
| `kind` | all | one of the seven |
| `value` | number, date, list, pick | the value now: a whole number; `YYYY-MM-DD`; 1 to 60 texts of 1 to 100 characters; the `value` of one of the options |
| `min`, `max` | number | whole numbers, `min` < `max` |
| `options` | pick | 2 to 12 of `{ value, label }`, each at most 100 characters, values unique |
| `text` | number, date, list, pick | the sentence for the page, at most 300, with `{value}` (number, date, pick) or `{count}` (list) exactly once |
| `text_zero` | number, optional | the sentence when the value is 0, at most 300 |
| `applies` | optional | what happens to what is already there, at most 200 |
| `note` | optional | a hint for the form, at most 200 |
| `own` | optional | the tool's own way: a text for `words`, otherwise a value. Only given when the choice has been changed. An option that no longer exists is ignored |
| `followed` | optional | the number of the change in Orca that this state follows |

A mistake in `change` stops the import like any other mistake in the block.

### What it shows

**The owner** sees "Change" at the end of the row of links, or the gray text instead. It opens a form inside the choice, above the row of links; only one is open at a time.
- *Words:* "What should be done instead?" and a text field, filled with the change that is waiting, or else empty. At most 500 characters.
- *Number, date, pick:* the sentence of `text` with the field in the place of `{value}`, and behind it "(now 10)" in gray.
- *List:* the entries, one on each line, and "13 now".
- Below, in gray: "Used from the next run on." and `applies` and `note`.
- "Save", "Cancel", and "Back to the tool's own way" when `own` is given.
- Cancel closes it, and Escape too as long as nothing has been typed. An error keeps the text. While the open form holds typed text, "Change" on another choice only leads back to it.

**Everyone** sees a change that waits, between the result and the row of links: "From the next run on:" in gray, the new sentence, and `applies` in gray. The owner also sees "Undo", without a question, because nothing is lost: the text can be written again.

**After the import,** "Since January 9, 2027." is followed by "What was there before was not redone." when the version follows a change made in Orca.

**In the inbox,** the hint on a comment about a choice that can be changed reads: "To follow it, open the choice and press Change, then mark this incorporated."

### Rules

- Owners only, curated communities only. Contributors and readers see no "Change".
- One change waits for each choice. A new one takes its place; the old one is kept as `replaced`. Saving what is waiting already changes nothing and keeps its number, because a run may have read it.
- The sentence for the page is made by Orca: for `words` the text itself, otherwise `text` with the value put in (a date as "January 1, 2025", a list as its number of entries, an option by its `label`, 0 as `text_zero` when given).
- A change that is the same as what is done now is refused with a friendly message.
- **An import** marks a waiting change as used when a choice has its number in `followed`. Any other file leaves it waiting, for example an older one, or one made before the change. A choice that is no longer in the file takes its waiting change with it (`withdrawn`).
- Comments written while a change waits belong to the current version.
- A copy of a community gets the choices with what can be changed, but no waiting changes, and no `followed`.
- The page sends no name with a change. The person's own data export lists the changes they made. When an account is deleted, the change stays without a person.

### Data and backend

- `community_choice_changes`: `id`, `community_id` (CASCADE), `choice_key`, `words` TEXT, `value` JSONB, `is_reset` BOOLEAN, `here` TEXT (the sentence for the page), `created_by` (users, SET NULL), `created_at`, `status` (CHECK `pending`, `used`, `withdrawn`, `replaced`), `decided_at`. At most one `pending` for each `(community_id, choice_key)`, by a partial unique index.

| Method | Path | Who | What |
|---|---|---|---|
| POST | `/api/communities/:id/choices/change` | Owner | `{ key, words }`, `{ key, value }` or `{ key, reset: true }`. 400 `invalid_change` or `same_as_now`, 404 `unknown_choice`, 409 `not_changeable` |
| POST | `/api/communities/:id/choices/undo` | Owner | `{ key }`. 404 `nothing_waiting` |
| GET | `/api/communities/:slug/how` | Guest | Gains `sourceKey`, and for each choice `change` (without `followed`, but with `changedInOrca: true` when it is set) and `pending: { id, words, value, reset, here, since }` or null |

This answer is what the tool reads, so its shape must not change without the tool.

### As built, the Orca half (December 31)

As specified. An error message says what is allowed ("Please choose a whole number from 4 to 50."). Walked through at 1280 and 375 as owner, reader and guest, with an import that followed five changes: five new versions, the earlier ones under "Earlier", nothing left waiting. `backend/phase87b-test.js`, 72 checks.

### Both halves together (December 31)

A copy of the run `mechinterp-decomposition` read seven waiting changes from a local Orca, and its file was imported: seven new versions, nothing left waiting. Four changed back to the tool's own way: the old settings, results, examples and links to GitHub returned. Both sides write the same sentence for every kind of change. No AI was called; whether the AI follows a changed rule is seen in the first small run.

### Not now

A comparison of old and new answers in Orca. Choices in "What changed" and the emails. "Suggest this way in the shared community" after a change. Making a choice out of an accepted comment. Changes by contributors. Turning a change into a commit in the tool.
