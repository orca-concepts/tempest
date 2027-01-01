# The real graph files that the tests use

The tests 85a to 85e, 86a, 86b, 87a, 87b, 88 and 90 import a real graph and count what comes out. They read it through `index.js`. Until January 1, 2027, these files lay in a folder of another project that Git ignored, and one day they were gone.

**These files are frozen.** The tests expect exact numbers from them, so do not replace them with a newer export. All of it is public data: questions written about papers, short notes on their answers, and links.

| File | What it is | From |
|---|---|---|
| `graph-2026-12-20.json.gz` | the graph of December 20: 3,012 questions, 2,099 answers | `orca-concepts/question-extraction`, commit `fb3dd67`, `runs/mechinterp-decomposition/orca-import.json` |
| `graph-2026-12-28.json.gz` | the graph of December 28: 3,311 questions, 2,263 answers | the same, commit `b30e450` |
| `new-fields.json.gz` | the fields of Phase 85 for that graph, by question and answer | made again on January 1, 2027, see below |
| `orca-choices.json` | the 16 choices of "How this graph is made" | the same, commit `e52d8a2`, `orca-choices.json` |

`index.js` puts them together: `graphDec20()`, `graphDec28()`, `sample()`, `sampleWhere()`, `existingData()`, `choices()`, `choicesChangeable()` and `choicesAsGraph()`.

## How the new fields were made

With the script that made the first version on December 30, from the files of the run at commit `bd6d2da`. Every number in the table of `PHASE_85_ONE_IMPORT.md` came out again. Two things to know:

- **Links to code** (53 answers, 14 papers) are real links, but not the same 14 papers as in the first version, because the texts of the papers are not public.
- **One replication is left out on purpose** (`c2237`), because the first version did not have it and the tests count 45.

The later-work links (`bears_on`) were never checked by a person. They are for tests only.
