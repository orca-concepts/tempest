# Phase 91: A sentence or two above a section of "What changed"

Specified January 1, 2027, by the Extractor chat, for the App chat. Number 6 of "The list since December 31, 2026" in `ORCA_STATUS.md` (formerly 3c). The extractor writes the sentences; its half is `question-extraction/docs/LATER_WORK.md` (AB3). Curated communities only. **If 91 is taken, give this another number.**

**Goal:** a researcher who opens "What changed" reads in one look what the new results say together and where that stops, and sees the questions it comes from directly below.

Pictures, drawn on the real page with this week's real numbers: `docs/mockups/phase91-sentences.png`, `phase91-sentences-open.png` (an opened list), `phase91-sentences-phone.png`. **The page must look like them.** The code behind them is `docs/mockups/phase91-sentences-reference.diff` (only `CommunityChanges.jsx`; the sentences were put into the answer of the server by hand).

Read by the App chat on January 1 and checked against the code. Its four additions are marked **(App chat)**.

**Good enough when** a file with sentences shows them in the right week, a sentence disappears by itself as soon as something it rests on is gone, an owner can take one away for good, and a community without sentences looks exactly as it does today.

## The import field

Top level, optional, gated by `provides` (`sentences`, added to `KNOWN_PROVIDES`):

```json
"sentences": [
  { "section": "new_angles", "text": "Two common tests come into question. …", "questions": ["c2205", "c2234"] }
]
```

- `section`: `disagreements`, `new_angles`, `first_answers` or `new_questions`.
- `text`: 1 to 400 characters after trimming, plain text. `questions`: 1 to 3 different question ids in the file. At most 400 entries, newest first.
- As for the other kinds in `provides`, the file is the whole truth: what this source stored before and the file does not hold is removed. The extractor therefore sends the sentences of all its updates every time.
- No event, no batch, no change of "last updated", no email. `counts.sentences`, and a line "AI-written sentences: 3" in the preview.
- A cited question that is not available in Orca: the sentence is left out and counted in `linksLeftOut`.

**Data.** `import_sentences`: `id`, `community_id`, `source_id` (both CASCADE), `section` (CHECK), `text`, `edge_ids INTEGER[]`, `basis JSONB`, `position`, `hidden_at`, `created_at`. An import keeps the row (and `hidden_at`) of a sentence with the same section, text and questions. A copy of a community does not take them along.

**(App chat) `basis`: the answers that the sentence rests on.** For every answer in the file on a cited question: its `link_id` here and the SHA-256 of its comment **in the file**. It is written when the row is made and stays as it is for as long as the row is kept. A cited question without an answer in the file: the sentence is left out and counted in `linksLeftOut`.

## Which week shows it

**No week is stored.** A sentence belongs to the week whose list of that section holds **all** the questions it cites. So it does not matter on which day the file is imported, or how many imports a week has, and nothing has to be cleaned up when a question is removed, hidden or taken down.

One pure function beside the digest: `sentencesFor(lists, rows)` → `{ newAngles: { id, text, questions: [{ edgeId, conceptId, path, text }] }, … }`, with the keys of the cards.
- Look up the cited questions in `lists.disagreements`, `lists.firstAnswers`, in the `questions` of `lists.newAngles`, and in the `entries` of `lists.newQuestions.papers`. The wording and the path come from there.
- Each one must still have a `finding`. Without an answer that can be seen, the sentence has nothing to rest on.
- **(App chat) Each answer in `basis` must still be visible and say the same** (the hash of its comment today). Otherwise the sentence is not shown. Tried on January 1: an owner corrects the answer of `c2169`, the page shows the corrected answer, and the sentence above it still says the opposite. One query for the week's candidates, with `answerVisibleSql`. A new answer beside the old ones changes nothing, and neither does a reworded question. Because `basis` stays, the sentence does not come back when the extractor takes the correction over (Phase 90) and sends the old sentence again. When the old comment is put back, it returns.
- **(App chat)** In `newQuestions`, entries with `onExisting` do not count. Otherwise a sentence could come back in a later week, when its question gets another answer.
- If several fit a section, the first in the file's order. `hidden_at` is skipped.
- What was folded away as tidying is in none of these lists, so no sentence can come from it.

`GET /api/communities/:slug/changes` gains `digest.sentences` (an empty object when there are none) and, for an owner, `canHideSentences`.

## On the page

- **On a tile,** between the heading and the examples: "AI-written" (13 px, `#777`, as on the approaches panel), then the text at 17 px in `#1a1a1a`, then a thin line. **The examples below are the questions it cites,** in its order, two or three, in place of the two newest. **(App chat)** The code in the reference cuts them to two: with a sentence, all that it cites are shown. So the evidence stands right under the sentence. The number on the card and "See all 32" stay as they are.
- **In an opened list,** above it: the same, then "Drawn from:" and the cited questions as links. The list itself does not change.
- **An owner** sees "Remove" after "AI-written". It asks in place: "Remove this sentence for good?", "Yes, remove", "Cancel". `POST /api/communities/:id/changes/sentences/:sentenceId/hide`, owner only (`curated_only`, `curated_owner_only`, 404 `sentence_not_found`). **(App chat)** The site's admin may do it too, in every curated community, as with the note for the week (`saveWeekNote`). It stays away as long as the source sends the same sentence; a new wording is a new sentence. There is no undo and no editing: the note for the week is the place for an owner's own words.
- A section without a sentence looks as it does today. With fewer than three entries there never is one.

## Checks

- The three sentences of this week (in `LATER_WORK.md`, AB3) on a copy of the live graph: each on its tile, with its own questions below it, in the week of December 28, also when the file is imported in a later week.
- Remove one cited question: the sentence goes, the tile shows its two newest again. Bring it back: it returns. The same with its only answer removed, and with a legal removal. **(App chat)** The same with the comment of one cited answer changed by an owner: the sentence goes; the next file carries the corrected answer and the old sentence: it stays away; the old comment put back: it returns.
- The same file again: nothing changes, and a removed sentence stays away. A file without `sentences` in `provides`: nothing is touched. With an empty list: all are gone.
- Two sentences for one section in one week: the first. A cited question that is in another week: not shown.
- 1280 and 375 wide, guest, reader, owner. Text of 400 characters without a space does not push the page sideways.
- The download and the emails are the same as before.

## Not now

Sentences in the emails or the download. Editing them. A section "Earlier answers that read differently now", from the links that the same file brings (`bears_on`, live since Phase 85).

## Afterwards

The next revision of the Privacy Policy and the Terms names AI-written sentences beside the other AI-written texts, if those are named there. Nothing personal is in them.
