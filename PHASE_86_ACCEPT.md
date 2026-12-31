# Phase 86: Accept a suggestion

The first step of the direction set on December 30: owners hone their own graphs (`ORCA_STATUS.md`, top of the To-Do List). Today an owner reads a suggestion, makes the change by hand, and then marks the suggestion "incorporated". With this phase the owner clicks **Accept** and the graph changes at once.

Picture, drawn on real questions: `docs/mockups/phase86-inbox.png` and `phase86-inbox-phone.png`. The third item there, new questions with a field and a tick box, is 86b.

## Decided

1. **Accept applies the change exactly as it is shown.** The owner always sees "Now" and "Suggested" first, with the changed words underlined.
2. **Only what the reader changed is applied.** The form for an answer sends all of its fields, also the untouched ones. A field counts only if the suggestion differs from the answer as it was when the suggestion was written (`snapshot`). Otherwise an old suggestion would undo later edits.
3. **Free-text comments have no Accept.** Orca never calls a model, so it cannot turn a comment into a change. The owner makes it on the page and clicks "Mark incorporated", as today. Later the owner's own run can take comments along (the guided command, step 3 of the plan).
4. **The status keeps its name, "Incorporated".** The live Terms use that word ("Owners can mark feedback incorporated or declined"), so a new name would mean new Terms. Only the button that also makes the change is called "Accept".
5. **The inbox is where owners decide.** It shows the change itself and the buttons, without opening the question first. The panels on the pages get the same buttons.
6. **The next import keeps an accepted change.** The importer already keeps what was changed in Orca (Phase 85a); this phase only tests it.
7. Owners only, as for the status today. Contributors and the site admin cannot accept.

## Parts

| Part | What |
|---|---|
| **86a** | Accept for rewordings and answer changes, and the new inbox |
| **86b** | A new kind, "this paper answers the question", and Accept for it and for suggested new questions |
| Later | A rule made from an accepted suggestion (next phase) |

## 86a. Rewordings, answer changes and the inbox

### What an owner sees

One block, the same in the inbox, in a card's feedback panel and in a page's panel.

- **Rewording:** "Now" and "Suggested". Changed words are underlined in "Suggested".
- **Answer change:** which answer, on which question, then only the fields that change. Short fields on one line, "arXiv → ICML 2026". The comment as "Comment, now" and "Comment, suggested". A comment that is taken away shows "(removed)".
- **New questions:** the questions with their answers, as today. Until 86b the button is "Mark incorporated".
- **Comment:** the comment, and "A comment has no change that Orca could make. Make it on the page, then mark this incorporated."
- **Buttons:** "Accept" (or "Mark incorporated"), "Decline", "Add a reply" (opens a text field; the reply goes out with the decision), and in the inbox "Open the question".
- **When an address changes,** the sentence that every new answer asks for must be ticked first ("I affirm this URL points to content that is publicly available..."). One shared constant for the text, used by the three places that show it.

After a decision the item **stays where it is** and says what happened, until the owner opens another tab of the inbox or leaves it:
"Accepted. The question now has this wording, and the next import keeps it." / "Accepted. The answer was changed, and the next import keeps it." / "Marked incorporated." / "Declined."

### Special cases

| Case | What the owner sees |
|---|---|
| The text has changed since the suggestion was written | "Now" is today's text, with the line "Changed since this was suggested." Accept still works |
| Orca already says what is suggested | "This is already in the graph." and "Mark incorporated" |
| The reader changed nothing in the answer, only wrote a comment | As a comment |
| Another question in the community has the suggested wording | "Another question here already has this wording.", no Accept |
| The question stands in several places | "This question is in 2 places. Both change." |
| The answer has been removed | "This answer has been removed since.", no Accept |
| A legal removal on the question or the answer | "This is held for legal reasons.", no Accept |
| The owner has hidden the item | No Accept until it is shown again |
| Someone else changed the text a moment ago | "The text was changed a moment ago, so nothing was accepted. This is the latest version." |
| The question was deleted | Archived and read-only, as today |

"Decline" is always there for an open item. "Mark incorporated" is there whenever "Accept" is not, and as a quiet link beside it, for an owner who made the change by hand in other words. "Reopen" stays on decided items, with "Reopening does not undo the change." when it was applied.

### Data

`feedback_items`: `applied_at TIMESTAMP`, `applied_batch_id INTEGER REFERENCES change_batches(id) ON DELETE SET NULL`. Both empty for "Mark incorporated" and for everything decided before. The change itself is recorded in the change history like any edit by hand, in one batch with the action `accept_feedback`, by the owner who accepted. So it appears on "What changed" and in the emails without further work.

### Backend

**`utils/applyEdits.js`:** the parts of `renameConcept` and `editWebLink` that lock, write and record move here as two functions that run inside the caller's transaction. Both controllers and Accept use them, so a change made by Accept can never differ from the same change made by hand. The endpoints behave exactly as before.

**`utils/feedbackPlan.js`:** `planDecisions(items)` says for each open item what accepting would do:
`{ action: 'accept' | 'done', blocked: null | { code, message }, changes: [{ field, from, to }], changedSince, alreadyThere, places, needsAffirm }`. A fixed number of queries, however many items.

**Reads:** the card's panel, the page's panel and the inbox return `decision` for open items, to owners only. The inbox also returns `proposal` and the suggested questions.

**`POST /api/feedback/:id/accept`**, body `{ seen, affirmed?, reply? }`:
- `seen` holds the "Now" values the owner was looking at (`{ name }` or the changed fields). If one of them is different by the time of the write: 409 `changed_meanwhile`, and nothing is written. The page then shows the new text.
- Order: owner check, plan, Safe Browsing for a new address (outside the transaction), then one transaction: lock the item, check again that it is open, apply, set status and `applied_*`, add the reply.
- Codes: 403 `curated_owner_only`, `unsafe_url`; 404; 409 `archived`, `hidden`, `not_open`, `name_taken`, `answer_removed`, `legal_hold`, `changed_meanwhile`; 400 `nothing_to_apply`, `affirm_required`.

"Mark incorporated" and "Decline" use the status endpoint that exists.

### Frontend

- `components/FeedbackChange.jsx`: what would change, the same for owners and readers. Owners see "Now"; readers, and everyone on a decided item, see "Before", the text the suggestion was written against. `components/FeedbackDecision.jsx`: the owner's buttons. Both are used in the inbox and the panels. `utils/wordDiff.js`: which words are new, by whole words.
- For everyone, an answer suggestion lists only the fields that differ from the snapshot. Today it lists all five.
- After accepting a rewording, the new text also shows in open tabs and their names, as after a rename by hand. Leaving the inbox shows the changed page.

### Not now

Changing a suggestion before accepting it (accept it, then edit it on the page); an undo button; naming the reader on "What changed"; telling the reader; anything with rules. For the next change to the Terms: one sentence saying that accepting a suggestion makes the change in the graph.

## 86b. New answers and new questions

Two suggestions that add something: **a paper that answers a question** (a new kind) and **new questions** (exists since Phase 72e-2). Both end in the same step, adding an answer, so they are built together. The pictures show the new questions; a suggested paper looks like the answer in there.

### A paper that answers the question

The likeliest thing an author has to say is "my paper answers this". Today it fits only in a free comment.

- **Where:** a card's feedback panel gets a second button beside "Suggest a change": **"Suggest a paper that answers this"**. Guests see it too and are asked to log in.
- **The form:** address, and "What does the paper answer?" (shown to readers later as the answer's comment). Both are required. Optional: title, "Published in", publication date, and a comment for the owner, each empty field with the hint "The owner fills in what is missing". A tick box: "I am an author of this paper".
- **Kind** `new_answer`; `proposal`: `{ url, title?, comment, publishedOn?, publisher?, isAuthor? }`. The address goes through Safe Browsing, as for every suggestion.
- **Shown to everyone** in the panel, and to owners in the inbox as "Paper" with "For" and the question: title (linked), "arXiv · 2026-06-24", the comment, and "Suggested by someone who says they are an author of this paper."
- Already an answer to this question (same address, trimmed): the form says "This paper already answers this question." and does not post.

### New questions

- The form for an answer inside a suggestion gets "Published in" (optional), stored as `feedback_suggested_nodes.answer_publisher`.
- **Accept adds everything that was suggested,** all or nothing. An owner who does not want one of the questions deletes it on the page afterwards.

### What Accept does for both

- An answer needs a title, a date and "Published in". **What is missing is asked of the owner,** in fields right at the suggestion ("Published in, needed to accept"). A missing title is fetched from the page, as when adding by hand.
- The affirmation sentence is ticked once for the whole suggestion.
- The added questions and answers belong to the owner who accepts, as if added by hand. One transaction, one batch `accept_feedback`.
- Afterwards: "Accepted. The paper was added, and the next import keeps it." or "Accepted. 2 questions and 1 answer were added, and the next import keeps them." The page behind shows them.

| Case | What the owner sees |
|---|---|
| The paper already answers this question | "This is already in the graph.", "Mark incorporated" |
| A suggested question is already on that page | It is not added again: "Already here.", and when it has an answer or sub-questions, "What is suggested below it is added to the one that is there." |
| All of it is there | "This is already in the graph.", "Mark incorporated" |
| A suggested question was deleted on that page before | "This was removed here before. Accepting brings it back.", as when it is added again by hand |
| A suggested question stands somewhere else in the graph | "“…” is already in the graph, under “…”." ("This question …" when it is the only one suggested, "at the top" for a first-page question.) No Accept |
| Someone added the paper, or accepted the suggestion, a moment ago | "The graph was changed a moment ago, so nothing was added. This is the latest version." or "This was decided a moment ago." |
| The same question twice in the suggestion, in different places | "“…” is suggested twice." No Accept |
| A question or answer with that text is held for legal reasons | "This is held for legal reasons." No Accept |

### The next import must not add the same paper twice

Today an import adds its answer even when the question already has one with the same address (checked in the code, `importController.js`, `toCreate`). A paper accepted now and found by the extractor later would stand there twice. **Fix:** when a new answer in the file has the same trimmed address as a visible answer on the same question that this source has not mapped, the import connects the two instead of adding one. Orca's text stays, the file's tags, links and "where in the paper" are applied, and it counts as kept ("already added in Orca"). In today's file no paper answers the same question twice, so the address decides without doubt. Questions already work this way: the same text in the same place is reused.

### Data

- `feedback_items.kind` allows `new_answer`. The live table still has the older, wider check from before November 8; the new check keeps every kind that exists in rows.
- `feedback_suggested_nodes.answer_publisher VARCHAR(200)`.

### Backend

- **`utils/applyEdits.js`** gets the write-and-record parts of `addWebLink`, `createChildConcept` and `createRootConcept`, as functions that take the client and the recorder, so that everything Accept adds lands in one batch. The three endpoints use them and behave exactly as before, in open communities too.
- **`planDecisions`** also covers `new_answer` and `new_child`: `needs: [{ nodeId | null, fields: [...] }]`, and for each suggested question `state`: `new`, `here`, `restored`. Still a fixed number of queries.
- **`POST /:id/accept`** takes `filled`: `{ [nodeId | "answer"]: { publishedOn?, publisher?, title? } }`. Safe Browsing and titles are fetched before the transaction, each address once. Inside it, the plan's checks for names and places run again. New codes: 400 `fields_missing`, 409 `exists_elsewhere`, `suggested_twice`, `changed_meanwhile`.

### Not now

Choosing some of the suggested questions; recognizing the same paper under another address (arXiv and the journal); looking the paper up by title; the extractor reading an accepted paper for other questions it answers (the owner's next run does that).

## Order

86a and 86b are built and reviewed (December 31). Both go live together. Then the rules page.
