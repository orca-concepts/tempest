# Phase 88: Threads

Specified, built and reviewed December 31, 2026. Curated communities only. Number 5 of "The list since December 31, 2026" in `ORCA_STATUS.md`.

**Goal:** a public page that shows what exists only because the questions of a graph are linked to each other: a paper asks, a later paper answers and asks the next. It is for people who might become owners of the graph, for authors who find their own paper in it, and later for funders.

**Decided by Miles, December 31:** the page speaks in terms of the graph. It must not feel like an analysis that anyone could make of a field, so there are no counts of papers over time. "What grew out of it" is part of it.

Pictures, drawn with the real graph: `docs/mockups/phase88-threads.png`, `phase88-threads-phone.png`. The calculation exists and was tried on a copy of the live graph: `docs/mockups/phase88-threads-reference.js`.

**Good enough when** the page shows the three parts below for the real graph with the numbers under "Check", a guest can read it on a phone, every question leads to its card, and nothing in the graph changes. No AI, no import, no new table.

## The page

`/c/:slug/threads`, built like `/c/:slug/how`. A button "Threads" stands in the community header before "How this graph is made", for everyone, in curated communities.

1. The community's name as a link back, and "Threads".
2. "How questions travel through this graph. A paper asks, a later paper answers, and asks the next." Below: "Papers asked 439 questions here. Later papers have answered 110 of them, at least in part."
3. **What grew out of a question.** "21 questions led to an answer, and from there to further papers." The first one is open, two more are closed rows, then "Show all 21". An open one is a tree:
   - the paper that asked, with month and year, "asked", and the question in bold;
   - for each paper that answered: month and year, its title, "answered part of it", **the paper's own question** as a link to its card, and the first sentence of its answer in gray (with the next one when the first has fewer than 60 characters);
   - then "and asked" and each question of that paper that was answered in turn, with its own branch;
   - "and asked 2 questions nobody here has answered yet".
4. **Picked up most.** "Questions one paper left open, and how many later papers answered part of them." Rows with the number, the question and "Asked by …, September 2024". A row opens the list of the papers that answered. Five rows, then "Show all".
5. **Passed by.** "No paper in this graph answers these, although the questions right beside them keep getting answers." Rows with "41 of 68 beside it answered since", the question, and who asked. Five rows, then "Show all".
6. At the end: "Counted by Orca from this graph. Which paper answers which question was decided when the graph was made, and can be wrong: comment on the card if it is." and a link to "How this graph is made".

**The paper's own question must stand between the paper and its answer.** Answers begin with "No" or "Yes, in part", and that refers to the paper's own question. Right under the question somebody else asked, it says something false.

**The word is "answered", never "responded to" or "took up".** The later authors may not have seen the question.

Questions are links to their cards (`/concept/<id>?path=…`), titles of papers go to the paper in a new tab. A question or part that has nothing is left out. With nothing at all: "No paper in this graph has answered a question that an earlier one asked."

**On a phone** the branches are indented by 20 pixels a step, and from the fourth step on no further.

## The rules

- **Visible** questions and answers only, by `edgeVisibleSql` and `answerVisibleSql`, so nothing removed, hidden or legally held shows, not even as a number.
- **A paper** is an answer's address (trimmed) in this community. Its title is that of its first answer.
- **When a paper appeared:** its oldest `published_on` here. **For arXiv the month in the address counts when it is earlier** (`2406.04093` is June 2024), as the first of that month. Conference papers are often listed with the date of the conference, and 40 papers of the real graph carry a date two months to two and a half years too late. Without this rule the page said that "Scaling and evaluating sparse autoencoders" answered a question asked nine months after it came out.
- **Asked:** a question with a "Raised by" paper that is itself in the graph and has a date. This leaves out the largest questions, which come from a review that answers nothing here.
- **Answered later:** another paper has an answer on that question or on a question directly beneath it, and appeared **at least 30 days** after the asking paper. Papers of the same weeks did not follow each other. Each paper counts once for a question, with its first such answer.
- **Grown:** from a question to the papers that answered it, to the questions those papers asked, to the papers that answered them, and so on. Each paper and each question counts once. Listed are questions with at least one paper beyond the direct answers, most such papers first. A question that is part of a tree already listed is not listed again.
- **Picked up most:** at least three papers, most first, then the newer question.
- **Passed by:** no answer on it and nothing beneath it, asked at least half a year ago, and at least five questions beside it (same parent) have an answer that appeared 30 days or more after it was asked. One question for each parent, the one with the most.

## Check

On a copy of the live graph (December 31, 3,311 questions): 439 asked, 110 answered, 21 grown, 16 picked up by three or more, 40 passed by. The first tree begins with "How can superposition be directly manipulated in real models…": 7 papers, one of them direct. Most picked up: 9, asked by "A is for Absorption". The live graph can differ by one or two, because Miles deleted one question and reworded two.

Reading the rows took 60 ms and the calculation 25 ms.

## Backend

`GET /api/communities/:slug/threads`, guest. 404 `curated_only` in an open community. Limited by address, like `/how`.

```json
{
  "community": { "id": 1, "name": "…", "slug": "…" },
  "asked": 439, "answered": 110,
  "grown": [{ "papers": 7, "direct": 1, "tree": { "question": Q, "asker": P, "answers": [{ "paper": P, "question": Q, "answer": "…", "linkId": 1, "next": [tree], "unanswered": 1 }] } }],
  "picked": [{ "count": 9, "question": Q, "asker": P, "answers": [{ "paper": P, "question": Q }] }],
  "passed": [{ "beside": 41, "of": 68, "question": Q, "asker": P }]
}
```

`Q` is `{ conceptId, path, name }`, `P` is `{ title, url, month: "2025-08" }`. No names or ids of users. At most 50 entries in each list; the totals are sent beside them when there are more.

Three queries for the whole page and one pure function in `backend/src/utils/threads.js`, which the test can feed with made-up rows.

## Not now

- **One bet or several:** how the papers of a question spread over its approaches. After the full run of approaches (number 3 of the list).
- A funder's view. "Who is closest to this question." A mark "working on this".
- **Whether early interest foretells later interest.** Tried on December 31 with the corrected dates: 5 of 21 questions answered within half a year were answered again in the next half, against 30 of 196 of the others. That is too little to claim anything.
- Threads in "What changed" and the emails. A line "part of a thread" on cards.

## Before it goes live

Claude read all 21 trees of the real graph on December 31: about 60 steps, none wrong, about six loose.

## As built

As specified, with three small differences. The open thread stands in the same card as the closed ones. Months are short ("Aug 2025"). "Picked up most" opens with "Show which", in the same form as a thread. With more than 50 entries the button reads "Show the first 50 of 120". `backend/phase88-test.js`, 47 checks; walked through at 1280 and 375 as a guest with every row open, and with a made-up thread of eight steps.
