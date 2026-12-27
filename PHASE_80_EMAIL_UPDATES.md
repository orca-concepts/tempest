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

## Not in this phase

Open communities, emails to people without accounts, emails to owners about reader feedback, AI-written summaries, tracking, bounce handling, RSS, time zone settings, and public change data (79b).
