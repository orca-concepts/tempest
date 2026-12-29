# Phase 80 — Email updates

**Status:** specified December 25, 2026. 80a and 80b built December 26, 2026, tested locally and not deployed; no real email sent yet. Builds on the change history (`PHASE_78_CHANGE_HISTORY.md`) and the digest engine (`PHASE_79_WHAT_CHANGED.md`).

## Why

Researchers should not have to remember to visit. Someone who cares about a community, or about one question in it, gets an email when it changes, with the highlights first, the changes below, and links into the graph.

- **80a** — following: storage, API and controls. Sends nothing.
- **80b** — the emails: digests for one question, the email itself, sending on a schedule, unsubscribing.

## Decisions (December 25, 2026)

- **Account holders only, curated communities only.** Guests see the button and are asked to log in.
- A person can follow a **community**, or a **question**, which includes everything beneath it.
- Three choices: **every change**, **daily**, **weekly**. The starting choice is weekly for a community and every change for a question.
- **"Every change" groups edits made close together.** The email goes out once a community has been quiet for 30 minutes, or 3 hours after the first unsent change if editing goes on. Otherwise an owner making 40 edits in an afternoon would send 40 emails.
- **Nothing is sent when nothing changed.**
- **Highlights link to the "What changed" page**, because links that jump within an email do not work in every mail app.
- **The email lists every change up to a size limit.** Gmail cuts off long messages at about 102 KB. Past 85 KB, the email stops after a complete goal, says how much more there is, and links to the full list.
- The rules of the "What changed" page hold here too: nothing that is not visible in the graph today, net changes and not a log, no usernames, highlights picked by rules and not AI.
- No tracking pixels or click tracking. The Privacy Policy says there are none.
- What a person follows is private. Owners see no list and no count.

---

## 80a — Following

### Data (`migrate.js`, idempotent, after `change_events`)

`update_follows`
- `id` SERIAL PRIMARY KEY
- `user_id` INTEGER NOT NULL, FK users, ON DELETE CASCADE
- `community_id` INTEGER NOT NULL, FK communities, ON DELETE CASCADE
- `edge_id` INTEGER NULL, FK edges, ON DELETE CASCADE. NULL means the whole community. **Keyed by edge, not concept or path:** a move keeps the edge id, so the follow survives restructuring, and a question that sits in two places can be followed in either.
- `frequency` VARCHAR(10) NOT NULL, CHECK `every` / `daily` / `weekly`
- `sent_through` TIMESTAMPTZ NOT NULL DEFAULT now(). Changes before this moment have been dealt with. A new follow starts now; it never emails old changes.
- `created_at` TIMESTAMPTZ NOT NULL DEFAULT now()
- Unique indexes: `(user_id, community_id) WHERE edge_id IS NULL` and `(user_id, edge_id) WHERE edge_id IS NOT NULL`. Index on `community_id`.

Do not use the word "subscription" in new table names or code: `combo_subscriptions` is retired code.

### API: `/api/follows` (new controller and routes, all `authenticateToken`)

| Method | Path | Notes |
|---|---|---|
| GET | `/` | The user's follows, communities first: `id`, `communityId`, `communityName`, `communitySlug`, `edgeId`, `questionText`, `conceptId`, `path` (root to parent, for the link), `frequency`, `available`. `available` is false when the question, or anything above it, is not visible now; then `questionText` is null. |
| GET | `/status?communityId=` or `?edgeId=` | `{ follow: { id, frequency } or null, community: { id, frequency } or null }`. For an edge, `community` is the follow on its whole community, so the page can say so. |
| POST | `/` | Body `{ communityId, frequency }` or `{ edgeId, frequency }`, exactly one target. Creates the follow, or changes the frequency of the existing one. |
| POST | `/:id/remove` | 404 unless it is the user's own. |
| POST | `/remove-all` | Removes all of the user's follows. |

- POST errors: 400 `invalid_target`, 400 `invalid_frequency`, 404 for an unknown or not visible target, 403 `curated_only`, 403 `email_unverified` when `users.email_verified_at` is null, 409 `too_many` above 200 follows.
- Changing the frequency keeps `sent_through`, so nothing is skipped or repeated.
- Use the existing per-user rate limiter for the write routes.

### Controls

**One shared component,** `FollowButton.jsx`, takes a community or an edge.
- Label: "Email updates" when not following, "Email updates: weekly" (or daily, every change) when following.
- Clicking opens a small panel in place, not a browser dialog: "Email me about changes to [community name]" or "Email me about changes to this question and everything beneath it", then three choices, each a button:
  - "Every change" — "Edits made close together arrive in one email."
  - "Daily" — "One email on days with changes."
  - "Weekly" — "One email on Mondays, if anything changed."
- The starting choice is marked "suggested" and nothing is saved until the person clicks one. Clicking saves straight away and shows "Saved".
- When following, the panel also has "Stop these emails".
- On a question, when the whole community is already followed: "You already get [weekly] emails about all of [community name]."
- Guests: the button calls `onRequestLogin`.
- `email_unverified` shows: "Verify your email address first, then you can get updates."

**Where it goes** (curated communities only):
1. The community header, in `CommunityHeaderControls.jsx`, after Share.
2. The question page, in `Concept.jsx`, after Share.
3. The "What changed" page, on the line of the week buttons, for the community.

**Profile page** (own profile only), a new "Email updates" section above "Privacy & Data": each follow with its name as a link, the three choices, and "Stop". Above one follow, also "Stop all email updates", with an inline confirm. When a followed question is not available: "A question that is no longer available", with only "Stop". When there are none: "You are not following anything. Use the Email updates button on a curated community or question."

### Privacy
- Account deletion removes follows (CASCADE).
- Data export: add `email_updates` with what is followed, frequency and date.

---

## 80b — The emails

### A digest for one question

`buildDigest` gains an optional `scopeEdgeId`. It keeps only what is at or beneath that question, then computes counts, highlights and groups from what is left.
- "Beneath" is judged on the live path for additions, rewordings and edited answers.
- A moved question is included when its old or its new place is at or beneath the scope.
- Removed questions and answers are counted when they were at or beneath the scope in the state at the start.
- "Most new work" starts stepping down from the scope question.
- "New to the community" for papers stays a community-wide test.
- The scope is part of the cache key.
- A scope that is not visible now gives an empty digest.

Without `scopeEdgeId` the result must not change: the Phase 79a tests pass unedited.

### When an email is due

All times UTC. `to` is the end of the period; it always starts at the follow's `sent_through`.

- **Weekly:** W is the latest Monday 00:00. Due from W + 13 hours when `sent_through` < W. `to` = W. (13:00 UTC is 7 or 8 in the morning in Chicago.)
- **Daily:** D is today 00:00. Due from D + 13 hours when `sent_through` < D. `to` = D.
- **Every change:** look at the community's `user` and `import` batches created at or after `sent_through`. Due when the newest is more than 30 minutes old, or the oldest is more than 3 hours old. `to` = 1 millisecond after the newest batch that is more than 10 minutes old. **Never set `to` to the current moment:** a batch is stamped when its transaction starts, and a large import can take a minute to finish, so a later cutoff could skip it for good.

If there was no batch in the period, or the digest has nothing to send, move `sent_through` to `to` and send nothing. A digest is worth sending when it has at least one new question, new answer, moved or reworded question, edited answer, or question brought back. Removals and tag changes alone do not send an email; they are mentioned in an email sent for something else.

### One email per person per run

Gather all of a person's due follows into one email, with a section for each community. Within a community:
- If the whole community is due, it covers any of its questions that are also due.
- If only questions are due, one that sits beneath another is covered by the higher one. The rest get a section each, headed by the question.
- A section that covers several follows uses their earliest `sent_through`, both for the dates shown and for the changes listed.

Different frequencies stay separate: a person who follows a community weekly and one of its questions for every change gets both, because they asked for both.

### The email: `backend/src/utils/updateEmail.js`

A pure function that takes sections and links and returns `{ subject, html, text }`. No database and no sending, so it can be tested on its own.

**The body layout below was replaced by 80c ("Simpler emails with icons", December 28, 2026) — see that section.** The subject, `digestWorthSending`, the footer links, the postal address, the unsubscribe headers, the escaping, the 85 KB size discipline and the $-bug protection are unchanged; the body is now four-or-so counts (each with an icon), at most 8 highlights (the digest's `topChanges`, each with an icon), and one button. "At a glance", "All changes" and "Edits to the graph" left the email.

**Subject:** one section: "[Community or question]: 8 new papers, 28 new questions". Leave out a part that is zero; with neither, "[…]: 3 edits". Several sections: "Updates in 3 communities" (or "Updates to 4 questions" when they are in one community). Shorten a name over 60 characters at a word. Remove line breaks.

**Body,** laid out as in `docs/mockups/update-email.html`: one column, full width up to 600px so it fits a phone, Georgia, black on `#faf9f7` with a white panel, underlined links, plain grey labels, tables for layout, styles inline, no images:
1. "orca", then the name and the period: "December 14–20, 2026", or one date
2. The counts sentence. Use one shared function for the wording. The page's copy lives in `CommunityChanges.jsx`; keep the two identical and test the backend one against the examples in the Phase 79 spec.
3. **At a glance**, each linking to `/c/:slug/changes/<Monday of the week the period ends in>#q-<edgeId>` (or `#goal-<edgeId>`). When the period starts before that week, link to the question's own page instead, and point the button at `/c/:slug/changes`.
4. **All changes,** grouped by goal as on the page: the question (link to it in Orca), each answer's comment, the paper (link), "Published in" and date, and the labels
5. **Edits to the graph,** as on the page, at most 10 of each kind and then a count of the rest
6. "See this week on Orca" (link)
7. The end: why they got it ("You asked for weekly emails about [name]."), "Stop these emails", "Change how often" (the profile page), and "Orca, orcaconcepts.org". The postal address comes from `UPDATE_EMAILS_POSTAL_ADDRESS` (Phase 81b), passed in by the sender; when set, it is shown here, above "Orca, orcaconcepts.org".

**Safety:** escape every piece of text from the graph, with `escapeHtml` from `utils/email.js`. Link only `http:` and `https:` addresses; show anything else as plain text. All of it was written by other people.

**Size:** build group by group. When the next group would take the HTML past 85 KB (measured in bytes), stop and write "and N more changes under M goals", linking to the page. A single group that is too long is cut after a complete question in the same way. The limit covers the whole email. With many sections, the first ones are shown in full and later ones shrink to a title, summary and link; when even those do not fit, the email ends with "and N more followed questions".

**Plain text version:** the same content with bare links.

### Unsubscribing

- Every email carries these headers, which mail apps use for their own unsubscribe button: `List-Unsubscribe: <…/api/follows/stop?token=…>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
- "Stop these emails" in the body opens `/email-updates/stop?token=…`, a small page that works without logging in: it names what would stop and has a "Stop these emails" button. **Opening the page changes nothing**, because mail scanners open links by themselves.
- `GET /api/follows/stop?token=` redirects to that page. `GET /api/follows/stop-info?token=` returns the names. `POST /api/follows/stop?token=` removes the follows in the token and returns 200, also when they are already gone. A bad token gives 400 `invalid_token`. These three take no login, and must be registered before `/:id/remove`.
- **The token is not a JWT.** It is `v1.<follow ids joined by "-">.<signature>`, signed with HMAC-SHA256 using a key derived from `JWT_SECRET` with the label `orca-email-stop-v1`, compared in constant time. A JWT signed with the login secret could be accepted by the login check. The token does not expire: an old email must still be able to stop the emails.

### Sending

`backend/src/utils/updateSender.js`, started from `server.js` after `listen`, only when `UPDATE_EMAILS_ENABLED=true`. Default off, so a developer's or a test server never emails anyone.

- Runs every 5 minutes. A Postgres advisory lock makes sure only one copy works at a time. Errors are logged and never stop the server. Stop the timer on shutdown.
- Only to users with an email address and `email_verified_at` set.
- New table `update_emails`: `id`, `user_id` (FK, CASCADE), `follow_ids` int[], `period_from`, `period_to`, `status` (`sent` / `failed`), `error`, `provider_id`, `created_at`. Rows older than 90 days are deleted by the same job. The Privacy Policy states 90 days.
- For each person: build, send, then in one transaction write the row and move `sent_through` to `to` for every follow covered. Pass Resend an `idempotencyKey` made from the user id, follow ids and `to`, so a crash between sending and recording does not send twice (Resend remembers keys for 24 hours).
- **`resend.emails.send` does not throw when it fails; it returns `{ data, error }`.** Check `error`, as the three functions in `utils/email.js` now do.
- After a failure leave `sent_through` alone, and try that person again after 1 hour. After 5 failures in a row for the same period, move on. An error while building the email counts as a failure too, and never stops the run for other people.
- At most 5 sends per second.
- **Daily limit:** `UPDATE_EMAILS_PER_DAY`, default 80, counted from `update_emails` for the current UTC day. Resend's free plan allows 100 emails a day for the whole account, and new members' verification and password emails need room. When the limit is reached, log it once and stop; follows stay due and go out the next day, longest waiting first.
- **Trying it without sending:** when `UPDATE_EMAIL_PREVIEW_DIR` is set, write each email to that folder as `.html` and `.txt` and never call Resend. Add `backend/email-preview/` to `.gitignore`.

New settings in `.env.example`: `UPDATE_EMAILS_ENABLED=false`, `UPDATE_EMAILS_PER_DAY=80`, `UPDATE_EMAIL_PREVIEW_DIR=`.

### Before turning it on in production
1. The Terms and Privacy Policy that cover email updates are published.
2. In Railway, the service's "Serverless" setting (sleep when idle) is off. A sleeping server sends nothing.
3. In Resend, open and click tracking are off for the domain.
4. Set `UPDATE_EMAILS_POSTAL_ADDRESS` in Railway (a PO box).
5. Set `UPDATE_EMAILS_ENABLED=true` in Railway.
6. Watch the count. At about 80 emails a day it is time for Resend's paid plan.

---

---

## 80c — Simpler emails with icons (December 28, 2026)

**Status:** built December 28, 2026, tested locally; sending stays off (`UPDATE_EMAILS_ENABLED` unchanged). No database, API, scheduling or "who gets what" change — frontend and the two pure builders only.

**Why.** The 80b email was a wall of text — the first import ran to ~84 KB and ~70 questions, every goal's wording repeated. The new design: a few counts, at most 8 highlights (each with an icon that says what kind of change it is), then a button to the full "What changed" page. On the real mechanistic-interpretability import (299 new questions, 35 papers, 514 moves) the email is **~20 KB with 8 highlights** instead of ~84 KB. The "What changed" page gets the same icons, and a **What changed** button so it can be found.

### The six icons
White text on a small coloured square (plain characters, no image/SVG/emoji), so they show when images are blocked. One shared React component `frontend/src/components/ChangeIcon.jsx`; the email draws the same squares with table cells (both `bgcolor` and inline background, `width`/`height` set, `aria-hidden`). Text beside every icon always says the same thing in words.

| Key | Char | Colour | Used for |
|---|---|---|---|
| `added` | `+` | `#2f6b3f` | new question, new answer, question brought back |
| `answered` | `✓` | `#1f5f8b` | an open question got its first answer |
| `disagrees` | `≠` | `#a34a12` | a new answer tagged Dispute |
| `moved` | `→` | `#5f594e` | questions now under a different goal |
| `reworded` | `Aa` | `#5f594e` | question reworded, or answer edited |
| `removed` | `−` | `#5f594e` | questions or answers removed |

26×26 px, radius 4, bold Arial/Helvetica 18 px (13 px for `Aa`), white, centred. (PHASE_79's "no colored badges" is relaxed for these six icons only; buttons, chips and everything else are unchanged.)

### The digest (`changeDigest.js`)
Every existing field keeps its meaning. Added:
- Each `edits.moved` entry carries `toGoalEdgeId`, `toGoalConceptId`, `toGoalPath` (the destination goal's own link, root-to-parent; all null for the top level), so the page and email combine moves by destination.
- `totals`: `{ firstAnswers, disagreements, moved, reworded, removed, broughtBack }` — full totals (not the capped lists). `disagreements` counts a question once however many disputed answers it gained; `reworded` = reworded questions + edited answers; `removed` = questions + answers.
- `topChanges`: the picked list (`TOP_CHANGES_MAX = 8`), **returned in kind order**, each entry carrying a `rank` (1 = picked first). `topChangesAreAll` is true only when every candidate is picked **and** no new goal was added in the period (new goals are never listed on their own). Each entry: `{ type, label, conceptId, path, edgeId, text, finding, paper, rank }`. `finding` is the first sentence of the answer's comment (`firstSentence`), `paper` is `{ title, url, publisher, publishedOn }` or null. (There is no `anchor` — highlights always link to the question's own page.)

**Kinds and labels** (the "kind order" the list is shown in): (1) `disagrees` "Disagrees with earlier work"; (2) `answered` "First answer" (with the answer that did it); (3) `added` "New answer" (on a question that already had one); (4) `added` "New question" (new, with an answer); (5) `added` "New question, no answer yet" (new, open, no sub-questions); (6) `moved` "N question(s) moved here" (combined by destination; top-level destination is "The top level", no link); (7) `reworded` "Reworded" (new wording; the current name when the newer wording was erased — Phase 81 rule); (8) `reworded` "Answer edited"; (9) `added` "Brought back". **New goals** (added questions with sub-questions) are not listed on their own — they appear as a move destination or in the full list. A question appears once, under the first kind it fits.

**Picking order (used when there are more changes than places).** Take one from each step in turn, skipping an empty step, until the 8 places are full: (1) a disagreement; (2) a new answer / new question with an answer; (3) a first answer; (4) a new; (5) the largest move; (6) a new; (7) a second disagreement — from a different paper than the first if there is one; (8) a new open question; (9) a rewording or answer edit; (10) a first answer; then more new answers/new questions until they run out, then anything left in kind order. New answers/new questions are ordered newest paper first, one from each paper until every paper has had a turn, preferring a goal not yet in the list. `rank` records this pick position; the list is still shown in kind order. **The email, when it shows only 4 per section, takes the 4 lowest-`rank` entries and shows them in kind order** — so a digest with every kind gives a disagreement, two new, and a first answer. Deterministic: ties break by date then edge id. With a `scopeEdgeId` the scope rules hold; nothing hidden, deleted, legally held or erased is ever included.

**`firstSentence(text)`** (exported, tested): a sentence ends at `.`/`?`/`!` followed by a space and a capital, digit or opening quote/bracket (or end of text), but not after `e.g.`, `i.e.`, `vs.`, `et al.`, `al.`, `Fig.`, `Eq.`, `Sec.`, `cf.`, `approx.`, `No.`-before-a-digit, or a single initial. A result under 40 chars adds the next sentence; over 240 it is cut at a word with "…"; the words are never changed.

### The email (`updateEmail.js`)
Per section: title + dates; counts (one icon line each, zeros left out; the first line carries "from N papers", the page also shows the recent/older split); the heading **Highlights** (or **Changes** when every entry is really shown — `topChangesAreAll` *and* the section was not cut to 4) then the entries; the button **See all changes on Orca**. Every highlight links to the question's own page (`conceptUrl`), not a week-page anchor — a reworded/edited/brought-back question and most move destinations have no in-page anchor, so an anchor would land the reader at the top of a long page; a top-level move has no page and is plain text. One section shows up to 8 highlights, two or more up to 4 each (the 4 lowest-`rank`, shown in kind order). The 85 KB cap and the many-section shrink (later sections → title+summary+link, then "and N more followed questions") stay. `countsSentence` and `sectionSeeLabel` were removed. The footer reason line no longer adds a full stop after `?`/`!`/`.` and shortens a long followed-question name to ~100 chars.

### The "What changed" page (`CommunityChanges.jsx`)
Icon counts replace the counts sentence (with the recent/older split in muted text under the first line); **Highlights** (the same `topChanges`) replace "At a glance", keeping the scroll-or-open click behaviour (a move opens its destination goal); every "All changes" question gets its icon (`≠` if a new answer disagrees, else `✓` if first-answered, else `+`); "Edits to the graph" combines moves by destination (largest first, ties by goal name), shows the first 10 destinations with a "Show all N destinations" button, caps reworded and edited-answer lists at 10 each the same way, and starts open (it is short now). The first Highlights entry drops its top border so there are not two lines under the heading. A **What changed** button sits in `CommunityHeaderControls` after Share (curated, community page only, always shown); the small "What changed" link under "Last updated" in `Root.jsx` was removed. When nothing has changed yet the page says so (using `historyStartedOn`), keeping the Email updates button.

### A clearer missing-question tab and dead links (`Concept.jsx`, `AppShell.jsx`)
A saved tab whose question returns 404 shows "This question no longer exists." and a **Close this tab** button (`onCloseTab` from AppShell), for guests too. Other errors keep "Failed to load concept" with a **Try again** button. A soft-deleted question still shows "This question has been removed." (unchanged). A `/concept/:id` or `/link/:id` deep link to a question that no longer exists (placement/location 404, or `handleOpenConceptTab` returns null) no longer leaves a blank page: it falls back to a working tab (the first open one, or Root), restores the stored community, and shows the unavailable-link toast — "This question no longer exists." for a 404, "This question could not be opened." otherwise. The toast now takes a message string (`true` keeps the generic wording). Guests are covered.

### Phase 82 changes to 80c (December 28, 2026)
The email counts gain a `⊞` **grouped** line ("443 questions grouped under 89 new intermediate questions") just before the `→` **moved** line, which now reads "70 questions moved **to a different parent**" (moves only, not groupings). The `+` new-questions line and the subject use the grouped/moved-adjusted `counts.newQuestions` (answerless intermediates are not counted as new questions). `topChanges` gains `grouped` entries (the intermediate question, label "N questions grouped under this new question", its reason as the finding) and single-move entries carry their reason as the finding; in the picking order "the largest move" becomes "the largest grouping, or the largest move if there is none", and in the display order grouped comes just before moved. The `grouped` icon (`⊞`, `#5f594e`) is added to `ChangeIcon.jsx` and the email `ICONS` table (keep them in step). Nothing about new angles appears in the email.

### Tests
`backend/phase80c-test.js` (refuses to run if `DATABASE_URL` is set): `firstSentence`; each kind of entry; the fixed picking order with every kind present and more than 8 changes (which kinds for 8 and for 4); two chosen disagreements from different papers when one has a different paper; 300 new questions from 35 papers → 8 different papers; spread over goals; the heading in each case (shown-all → "Changes", a new goal or a cut-to-4 → "Highlights"); determinism; every highlight link is a `/concept/` address, each kind, one-week and longer; moves combined by destination (incl. top level and from a removed goal); totals vs lists; singulars/zeros and the footer sentence; a scoped digest; and that hidden/deleted/legally-held/erased content never appears. `phase80b-test.js` and `phase81-test.js` had their old-body-layout / anchor checks updated. The digest/email timing is unchanged (picking is in-memory work). On the real mechanistic-interpretability import the 8 highlights now include three new papers (instead of one before the fix).

---

## Not in this phase

Open communities, emails to people without accounts, emails to owners about reader feedback, AI-written summaries, tracking, bounce handling, RSS, time zone settings, and public change data (79b).
