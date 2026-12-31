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
| **86b** | Accept for suggested new questions, with their answers |
| Later | "My paper answers this question" as a kind of its own; a rule made from an accepted suggestion (next phase) |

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

- `components/FeedbackDecision.jsx`: the block above, used in all three places. `utils/wordDiff.js`: which words are new, by whole words.
- For everyone, an answer suggestion lists only the fields that differ from the snapshot. Today it lists all five.
- After accepting a rewording, the new text also shows in open tabs and their names, as after a rename by hand. Leaving the inbox shows the changed page.

### Not now

Changing a suggestion before accepting it (accept it, then edit it on the page); an undo button; naming the reader on "What changed"; telling the reader; anything with rules. For the next change to the Terms: one sentence saying that accepting a suggestion makes the change in the graph.

## 86b. Suggested new questions (outline)

- Accept adds all suggested questions under the page's question, in one transaction and one batch, with their answers.
- An answer needs a date and "Published in". The form does not ask for the second one today, so it gets the field, and the owner fills in what is missing before accepting. The address sentence is ticked once for the whole suggestion.
- A suggested question that is already on that page is not added twice; its answer and sub-questions go below the one that is there. One that stands elsewhere in the graph blocks Accept and says where it is.
- The answers belong to the owner who accepts, as if added by hand.

## Order

86a, review, 86b, review, live. Then the rules page.
