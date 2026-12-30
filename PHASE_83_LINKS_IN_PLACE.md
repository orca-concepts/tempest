# Phase 83: links open a question's card in place

December 29, 2026. Curated communities only. No database change, no import change.

## Why

A link to a question opens the question's own page, one level below its card. In a curated community the card already shows the question's papers and answers in full. In the live graph all 2,255 answered questions have nothing beneath them, so their own page adds nothing and hides the questions around them.

Also missing: 593 of the 595 papers answer more than one question, usually under different parent questions, and nothing leads from one to the next.

## The rule

*In place* means: open the page of the question's parent, scroll to the question's card among its siblings, and highlight it. If that page is already open, only scroll. If the question has no parent, the page is the community's root list.

1. **Links between cards inside the graph always open in place.** "Raised by", "Raised N open questions", and the new "This paper answers N other questions here".
2. **Links that arrive from elsewhere open in place, except when the question has sub-questions.** Then its own page opens, because its sub-questions are the one thing its card cannot show. This covers search, graph view, "Also asked in", and every `/concept/<id>?path=` address (Share, "What changed", emails, the profile page). Emails already sent contain links of both kinds, and this makes both open well without changing them.
3. **Clicking a card still goes into the question.** So do the breadcrumb and the Inbox: no change.
4. **Open communities do not change.** There a question's own page is where people add sub-questions and links.

| Link | Today | New |
|---|---|---|
| Raised by, on a card or a question's page | Own page of the paper's answered question, in another tab | In place, in the same tab |
| Raised N open questions | Own page | In place, same tab |
| This paper answers N other questions here | Does not exist | In place, same tab |
| Search result, and a row for one of several places | Own page | Rule 2, same tab |
| Question in graph view | Own page | Rule 2, same tab |
| `/concept/<id>?path=` | Own page | Rule 2 |
| `/link/<id>` | Own page | In place, scrolled to that answer |
| Also asked in | Own page, with an empty path | Rule 2, in the other community, at the question's real place |

## 83a. Opening in place

### Backend
- **`GET /api/concepts/:id/placement`** also returns `communityMode` and `subQuestionCount`: the visible sub-questions directly beneath the question at the returned path, counted with the same conditions as the `child_count` on that question's card. 0 when `status` is `removed` or `none`. Keep the number of queries fixed.
- **`loadRaisedByForEdges`** (`utils/raisedByReads.js`): each item also carries `conceptId` and `graphPath` of the question whose answer `linkId` points at. Both null when `linkId` is null.

### AppShell
- One function decides rule 2 and one opens a card in place. Every link in the table goes through them. Do not repeat the logic in the components.
- A target is `{ conceptId, path, answerId }`, where `path` is the question's `graph_path` (root to parent). The parent is its last id, and the parent's own path is the rest. Keep it as a pending card, passed only to the active tab, consumed once: the same pattern as `pendingFeedback`.
- From inside a tab, use that tab. Do not open another. From an address, reuse or create a tab the way `handleOpenConceptTab` does now; for a question with no parent, follow what `/c/:slug` does. The community must be adopted as it is now, for guests too.
- `/concept/<id>`: `status` of `removed` or `none`, an open community, or a failed placement lookup behave exactly as today.

### The page (`Concept.jsx`, `Root.jsx`)
- Act only when the loaded page is the target's page. Right after navigating, `children` still holds the previous page, so compare with the path in the response, not only the loading flag.
- If a tag filter hides the card, clear the filter, keep the sort, and show "Filter cleared to show this question." for a few seconds (where: see 83c).
- If the card is not on the page (moved or removed since), open the question's own page, once. That page already has the notices.
- Highlight and scroll live in one shared helper, `utils/showCard.js`, which replaces the two copies of `highlightCard`.
  - Look for the card **inside this tab's own container**. All open tabs are in the document at once, hidden ones included, so `document.getElementById('qcard-…')` can find a card in a hidden tab.
  - Smooth scrolling on the same page; no animation when arriving from another page, or when the reader prefers reduced motion.
  - Center the card. If it is taller than the visible area, put its top at the top. With an `answerId`, make sure that answer is in view.
  - The existing highlight colour, `#fffbcc`, for about 2.5 seconds. Move keyboard focus to the card without a second scroll.

### Going back
A jump can take the reader far away, so Back must return them to the card they left. When a link inside a card is followed, note that card in the current history entry (`replaceState`), then push the new entry with its target card, also when the page stays the same. On `popstate`, an entry with a card shows that card again. The card is never sent to the server with the tab.

## 83b. A paper's other questions

- **Count.** Each curated answer also carries `samePaperCount`: how many *other* visible questions in this community have an answer with the same URL (trimmed, exact match, as raised-by does). A new `utils/samePaperReads.js`, called wherever `loadRaisedQuestionsForLinks` is called, one query for all answers on the page.
- **List.** `GET /api/votes/web-links/:linkId/same-paper` (`optionalAuth`), read only when opened: `{ count, questions: [{ linkId, edgeId, conceptId, name, graphPath, parentName }] }`, at most 50. Questions with the same parent first, then by path. The count and the list share one piece of SQL for "visible": not hidden, not deleted, not legally held (question, placement and answer). `parentName` goes through `namesForIds`. 404 when the answer itself is unknown or not visible. An open community gets `{ count: 0, questions: [] }`.
- **On the answer.** Above "Raised N open questions", in the same style and as a `<button>`: "This paper answers 3 other questions here" ("1 other question"). Closed at first; hidden when the count is 0. Opened, it lists each question as a button, with a small grey line: "on this page", or "under: <parent question>". If loading fails: "Could not load these. Try again".
- Not in graph view or search.

## Tests

`backend/phase83-test.js`, in the style of `placement-test.js` and `phase75b-test.js`:
- `placement`: both new fields for an answered question, a question with sub-questions, a root question, a moved one, a removed one, and one in an open community. A hidden or deleted sub-question is not counted.
- Raised-by items carry the right `conceptId` and `graphPath`, and null without a `linkId`.
- Same paper: the count equals the list; the answer's own question is left out; hidden, deleted and legally held questions, placements and answers are in neither; another community with the same URL is never included; guest access; 404; open community.
- Existing tests that compare these responses exactly are updated, not loosened.

In a browser, if a driver is available, at 1280 and 375 px wide, as a guest and logged in: every row of the table; the same page and another page; a hidden second tab holding the same card; an active tag filter; a root question; a removed question; Back after a jump on the same page and after a jump to another page; `/concept` and `/link` addresses in a fresh window; nothing scrolls sideways.

## 83c. Corrections after the first review (December 29, 2026)

Found by using the links in a browser, logged in, on the 3,311-question local community.

1. **The card must end up in view.** The page scrolls to the card about 0.2 s after the click. The tag chips then arrive, make every card above it taller, and push it down. On the page with 69 sub-questions (`/concept/8206?path=8119,8122`), the card was placed at 169 px and ended at 660 px in a 768 px window. On `/link/3251` the answer ended up behind the search bar.
   - After arriving on a page, keep the card in position until the layout has been still for about half a second with the tag groups loaded, for 3 seconds at most. Stop at once if the reader scrolls, taps, clicks or presses a key.
   - After a smooth scroll on the same page, check the position when it ends, and correct it.
   - The visible area is what lies between the header and the search bar, at phone width too. Center the card in it, or put its top at the top if it is taller. With an `answerId`, that answer's title and first lines must be inside it.
2. **A question with no parent.** `/concept/35789` opens "No community selected", in a new tab named "Question". A top-level tab has no community of its own, so nothing adopts one. For a target with no parent, find the question's community and select it as `/c/:slug` does, which also reuses the root tab, then show the card. This covers `/concept`, `/link` and "Also asked in", for guests too. In search, a top-level question that has a visible placement follows rule 2 like any other.
3. **The highlight can stay for good.** Showing the same card twice within 2.5 seconds stores the yellow as its original colour. Two cards can also be yellow at once after Back. Only one card is highlighted at a time; showing another, or the same one again, first restores the colour the card had before any highlight.
4. **"Filter cleared to show this question."** appears beside the filter bar, which the page has just scrolled away from. Show it where the reader is looking, in the style of the existing notice for unavailable links.
5. **No outline on the card** when it gets keyboard focus this way. After a search typed on the keyboard, an orange outline stays until the next click. The highlight already marks the card.
6. **A pending card is dropped** when the reader goes somewhere else first, or its page fails to load, so that it cannot cause a scroll later.
7. Remove what is not used: `openCardInPlace` and the `SamePaperExpander` import in `Concept.jsx`.

## Not in this phase

Links from a dispute to the study it names, and "Drawn from" on AI-written questions: both need new fields in the import file. "Also asked in" on cards, related communities, and a page for each paper: later. No change to email or "What changed" code: their links are `/concept` addresses and follow rule 2.

END OF SPEC
