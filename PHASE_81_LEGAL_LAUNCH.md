# Phase 81: Legal launch

## 81a: Erase from the change history (admin only)

The new Privacy Policy says a User can ask Orca to erase the copy of an answer they wrote that has been removed, or earlier wording they wrote. Today nothing can do that, and the legal removal tool cannot reach an answer whose `concept_links` row is gone.

### What erasing means

Erasing removes TEXT and keeps the event. The event row, its kind, ids, path, dates and batch all stay, so replay and counts keep working.

**Target `answer` (a link id).** The stored fields are `url`, `title`, `comment`, `publishedOn` and `publisher`. They appear in `before` and `after` of `answer_added`, `answer_edited` and `answer_removed` events with that `link_id`, and also INSIDE `question_restored` events, in `after.answers[]` where `linkId` matches. Those events have a different or null `link_id`, so search them separately.
- No `concept_links` row left: set every stored field to null everywhere.
- Row still there, on a visible question: this erases earlier wording only. Set to null each stored value that differs from the live value of the same field. Values equal to the live value stay.
- Row still there, but its question is not visible: look at the whole chain — the answer's own edge and every ancestor edge on its path, with their concepts (`changeDigest.edgeChainFlags`). A question stops being visible when a question ABOVE it is under a legal removal, and a `concept` removal stamps only that concept's events, so the event and link/edge legal checks do not catch it; the answer must never be deleted in that case. So:
  - if any edge or concept in the chain is under legal hold: refuse with 409 `legal_hold`, change nothing.
  - delete the stored row (erasing every field everywhere first, writing `link_removal_log` as `removeWebLink` does) only when an edge in the chain has `deleted_at` set — a genuine soft-delete that a restore would otherwise revive.
  - if it is not visible for any other reason (e.g. hidden by flags, no `deleted_at`): change nothing and return 409 `hidden_not_removed`.

Only change a key that is present in the object. Never add keys to an `answer_edited` payload, because replay applies every key it finds. Tags stay.

**Target `question_wording` (a concept id and the exact wording).** Set the text to null wherever it equals that wording, in events with that `concept_id`: the `question_text` column, `before.text` and `after.text`. Refuse if the wording is the concept's current name.

Every changed object gets `"erased": true`. An erased answer inside `after.answers[]` gets it on that answer only. Adding this one key to an `answer_edited` payload is fine only if replay ignores it: make replay skip the key `erased`.

### Refusals

- Any covering event has a `legal_removal_id`, or the live row, or any edge or concept in the answer's chain, is under legal hold: 409 `legal_hold`. Text under a legal removal may be needed for a counter-notice.
- An answer whose question is hidden but not soft-deleted (so it was not removed): 409 `hidden_not_removed`, change nothing.
- Nothing would change: 409 `nothing_to_erase`.
- The wording is the current name: 409 `current_wording`.

### Schema (`migrate.js`, idempotent)

`history_erasures`: `id` SERIAL PK; `community_id` INTEGER FK communities CASCADE; `target_type` VARCHAR(20) CHECK (`answer`, `question_wording`); `link_id` INTEGER; `concept_id` INTEGER (neither has an FK, as in change_events); `events_changed` INTEGER NOT NULL; `stored_answer_deleted` BOOLEAN NOT NULL DEFAULT false; `reason` VARCHAR(20) NOT NULL CHECK (`user_request`, `legal`); `notes` TEXT; `erased_by` INTEGER FK users SET NULL; `erased_at` TIMESTAMPTZ NOT NULL DEFAULT now().

Never store the erased text here or write it to the server log.

### Endpoints (`routes/adminLegal.js`, `authenticateToken`, same ADMIN_USER_ID check as the others)

`POST /api/admin/legal/history/search`, body `{ q, username }` (a POST, not a GET, so the text being searched for never lands in a hosting access log)
- At least one of the two, otherwise 400. `q` of 3 characters or more, matched case-insensitively against stored answer url, title and comment, and question wording (matched in memory, so `%`, `_` and `\` are literal). A whole number in `q` also matches a link id or concept id.
- `username` matches the person who added OR removed the item. The person is `change_batches.user_id`, which is NULL for baseline events and after an account is deleted, so for an answer that still has a row also use `concept_links.added_by`. LEFT JOIN users.
- Returns at most 50 items, newest first, and `more: true` if there were others. Each item: `targetType`, `linkId` or `conceptId`, `communityName`, `questionText`, `status` (`removed`, `under_removed_question`, `earlier_wording`), `earlierValues` for an answer (the list of `{ field, value }` that would be erased — every distinct stored value that differs from the live one for an `earlier_wording` answer, or every distinct stored value for a removed answer, across all five fields and including those inside `question_restored`) or `wordingText` for a wording, `addedBy` and `removedBy` usernames or null, dates, and `onLegalHold`.
- List only items that can be erased: removed answers, answers under a removed (soft-deleted or legally-held-above) question, live answers with earlier values, and earlier question wordings. An answer under a legally-held question is listed with `onLegalHold` true and no Erase button; an answer merely hidden (not removed) is left out. Leave out what is already erased.

`POST /api/admin/legal/history/erase`, body `{ targetType, linkId | conceptId, wording, reason, notes, dryRun }`
- One transaction, with the covering events locked `FOR UPDATE`.
- `dryRun: true` returns `{ eventsChanged, storedAnswerDeleted, copiesElsewhere }` and rolls back.
- `copiesElsewhere`: how many OTHER communities hold a visible answer with the same trimmed URL and the same comment (distinct communities, not answers). They are not touched. This is for the admin's information.
- Otherwise it erases, writes the `history_erasures` row, commits, and calls `changeDigest._clearCache()`.
- 400 invalid input, 403 not admin, 404 not found, and the 409s above.

### Reading erased text

- `changeDigest.replay` treats null text as null.
- Reworded questions: when `from` or `to` is null, `CommunityChanges.jsx` and `updateEmail.js` (HTML and plain text) show "earlier wording removed" in its place, never "null" or an empty gap. When `to` is null, link the question's current name. Keep the wording identical in both places.
- An erased paper URL no longer counts as already known to the community. That is accepted.
- Search the backend for every other reader of change_events text and list what you find.

### Interface (`AdminLegalRemovalsPanel.jsx`)

A new section, "Change History Erasure", below "Legal Removals (Audit History)", in the style of the sections there:
- Two fields (text or id; username) and a Search button. Each row shows exactly what would be erased (the fields and their stored values), shortened, with a button to show all of it.
- **Erase** opens an inline confirm in the row. It runs the dry run and says in plain words what will change, for example "This erases the text from 3 history entries. It cannot be undone." When they apply, also: "It also deletes the answer still stored under a removed question." and "2 other communities have a copy of this answer. Those stay." **Erase permanently** stays disabled until the dry run for that row has succeeded; if the dry run fails, its error shows in place of "Checking…". A dry-run reply that arrives after the admin moved to another row or pressed Cancel is ignored.
- Reason (User request / Legal), optional notes with the hint "Do not paste the erased text here", then **Erase permanently** and **Cancel**.
- After a successful erase, a line above the results ("Erased the text from N history entries.") stays until the next search the admin starts, even if the refresh after the erase fails.
- Items on legal hold show "On legal hold" and no Erase button.
- No `window.confirm` or `alert` in the new code.

## 81b: Postal address in update emails

- Read the address from a new setting, `UPDATE_EMAILS_POSTAL_ADDRESS`, in place of the empty `POSTAL_ADDRESS` constant. `buildUpdateEmail` stays a pure function: the sender passes the address in. Trim it. It is one line.
- In `server.js`, when `UPDATE_EMAILS_ENABLED=true`, the address is empty and `UPDATE_EMAIL_PREVIEW_DIR` is not set: do NOT start the sender, and log one clear line saying that `UPDATE_EMAILS_POSTAL_ADDRESS` is missing. The rest of the server starts normally.
- Add it to `.env.example`, empty, with a one-line comment.
- In PHASE_80_EMAIL_UPDATES.md, "Before turning it on in production", add the step "Set `UPDATE_EMAILS_POSTAL_ADDRESS` in Railway (a PO box)".

## 81c: Terms version

Set `CURRENT_TOS_VERSION` to `'2.0'` in `backend/src/config/constants.js` and `frontend/src/config/constants.js`. Existing accounts keep the version they accepted. There is no re-acceptance step.

END OF SPEC
