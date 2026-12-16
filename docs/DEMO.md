# The demo and the evaluation suite

KiWi comes with a small fictional corpus ([examples/demo](../examples/demo/README.md)), a
command that turns it into a wiki, a prepared copy of that wiki for installations with no model
yet, and an evaluation suite that checks the result against a written ground truth.

| Command | What it does |
|---|---|
| `pnpm demo` | Builds the demo wiki with the model in `.env`, within a cost cap, then serves it on http://127.0.0.1:3200 |
| `pnpm demo:eval` | Runs the evaluation suite over the demo wiki; writes a Markdown and an HTML report |
| `pnpm demo:down` | Removes the demo's database, search indices and data directory |
| `pnpm demo:sample` | Loads the prepared demo wiki into this installation: readable and searchable with no model |
| `pnpm demo:corpus` | Rebuilds `examples/demo/files` from `examples/demo/src` (`--check` only compares) |
| `pnpm demo:snapshot` | Packs the finished demo wiki into `examples/demo/sample` |
| `pnpm demo:agents` | Runs the demo twice under the same cap, with the default agent alone and with two reviewers beside it, each in its own database, and compares cost and results (`data/demo-agents/compare.md`); `--keep` keeps both databases |

Words follow the [glossary](GLOSSARY.md): a *source* is an uploaded original, a *page* is what
the agents write from sources, a *passage* is a citable place in a source, a *citation* points
a sentence at its passage, a *revision* is a published state of a page and a *proposal* is a
change waiting for a person.

## Run the demo

Requirements: Node 24, pnpm 10, Docker, and a writer model. In `.env` (copied from
`.env.example`), set `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY`. Any OpenAI-compatible
endpoint works; the reference run below used `deepseek/deepseek-v4-flash` on OpenRouter.

```bash
pnpm install
cp .env.example .env      # then set the LLM_* lines
pnpm demo
```

`pnpm demo` starts PostgreSQL and OpenSearch with `compose.dev.yaml` if nothing answers on their
ports (a running container is never recreated), then works entirely in its own places, next to a development installation and never inside it:

| | Demo | Development |
|---|---|---|
| Database | `kiwi_demo` | `kiwi` |
| Search index prefix | `kiwi_demo` | `kiwi` |
| Data directory | `data/demo` | `DATA_DIR` |
| API | 127.0.0.1:4200 | 127.0.0.1:4100 |
| Web app | 127.0.0.1:3200 | 127.0.0.1:3001 |

It refuses to run against the development database or index. Then it runs these phases, each
until the task queue is empty:

1. **base**: the corpus is uploaded, except the two amended versions, and the agents read it
   and write pages. Two collections: `Demo` (everyone, guests included) and `Demo (members only)`,
   which holds the meeting minutes.
2. **amendment**: two amended versions arrive. The city regulation's (no. 117: grace period 50 →
   35 minutes, storage 8,000 → 12,000 won a day) and the Dongbu District rules' (no. 15, under a
   file name of its own: grace period 120 → 90 minutes, a report answered within 24 hours instead
   of 48). Each must be taken in as a new version of its source. Pages citing articles that
   changed are brought up to date; the others are left alone.
3. **patrol-1**, **patrol-2**: two patrol rounds. The second has nothing new to work on and
   should cost next to nothing.
4. **control**: an administrator, through the API: edits a page and reverts the edit; saves an
   edit over a revision someone else replaced (refused); uploads every file again (nothing new
   taken in); locks a page against the agents; holds a page for review and has it written again;
   adds a line of their own to a page and has the agents write that page again; uploads a draft
   that will be withdrawn. After the queue empties, part of the review's proposal is approved.
5. **access**: the members-only collection is given to the administrator alone and then back;
   the demo member is refused the pages drawn from it in between. The withdrawn draft is
   deleted. Last, the agents are paused through the API, a page is ordered written again, and
   nothing may be written or called while paused.

**Cost cap.** `DEMO_MAX_USD` (default 0.5) and `DEMO_MAX_TOKENS` (default 4,000,000) bound the
model spend of the run, as reported by the provider (`llm_calls`). At the cap the agents are
paused the way an administrator pauses them, the phase ends with what was written, and later
phases are skipped; the summary says so. Resume the agents in Admin → AI editing to let a worker finish.

When it is done it prints a summary and serves the wiki:

```
The demo wiki: http://127.0.0.1:3200/
  read as a guest, or sign in as  admin / kiwi-admin  (administrator; KIWI_ADMIN_PASSWORD if .env sets one)
                               or  demo-member / kiwi-demo  (sees the members-only minutes)
```

A worker runs beside the API, so what you add through the web app is read and written up with
your model and paid for; the cap applies to the scripted run only. `--no-worker` serves without
it. A finished demo (or one stopped at its cap) is not run again: the next `pnpm demo` serves it.
`pnpm demo --fresh` starts over, `--no-serve` stops after the run, and `--eval` runs the
evaluation suite after it. `pnpm demo:down` removes everything the demo made.

### What needs which model

| Model | Without it |
|---|---|
| Writer (`LLM_*`) | Nothing is written. `pnpm demo` refuses to start; load the sample instead. |
| Vision (`VISION_*`) | The scanned notice is reported as needing OCR and has no text; the picture slide of the deck has none either. The suite expects exactly that and says so. |
| Embeddings (`EMBEDDING_*`) | Search is by keywords only (Korean through nori, English stemmed). |
| Reranker (`RERANK_*`) | Results are ordered without it; recall at the top drops a little. |

## Try it yourself

With the demo served (or the sample loaded, for the first three steps):

1. **Read a page and check its evidence.** Open http://127.0.0.1:3200 and search for
   `견인 유예시간` (towing grace period). Open the page on the city regulation. Every sentence
   ends in a citation; follow one to the passage it rests on, in the source, with its article
   and page. The history lists every revision with who wrote it.
2. **See an amendment.** The regulation's page says the grace period is 35 minutes and marks
   the change from 50; a change page for amendment no. 117 lists what changed.
3. **Permissions.** As a guest, search for `물푸레길`: nothing. Sign in as `demo-member` and
   search again: the members-only minutes and the pages drawn from them.
4. **Add new material.** Sign in as `admin`, open **Sources**, and upload
   `examples/demo/extra/dongbu-parking-rules-2026-12.txt`, the next version of the Dongbu rules
   (no. 18: the towing fee in the district goes from 25,000 to 20,000 won from 1 January 2027).
   It should be taken in as a new version of the rules already there, and the pages that cite the
   fee article amended within a few minutes; their history shows the amendment beside the version
   it came from. Check what each now says. This file is newer than the reference run below, which
   did this step with the previous version, now part of the amendment phase.
5. **Edit and revert.** On any page choose **Edit**, change a sentence and save: a new
   revision by you. In the history, revert to the revision before: the text is back, and the
   revert is a revision of its own. A line you write and keep is yours: when a source of the
   page changes, the agents amend around it.

## The screenshots in the README

The Korean screenshots (`docs/screenshots/*.ko.png`) are of the demo above. The English ones are of a wiki the agents
built the same way, with no person editing a page, from ten publications that NIST and CISA released for anyone to
read and share: the NIST ones are works of the U.S. Government, not under copyright in the United States, and the
CISA ones are marked TLP:CLEAR. The files are not in this repository; these are where they came from.

| Publication | File |
| --- | --- |
| The NIST Cybersecurity Framework (CSF) 2.0, NIST CSWP 29 (2024) | [NIST.CSWP.29.pdf](https://nvlpubs.nist.gov/nistpubs/CSWP/NIST.CSWP.29.pdf) |
| Framework for Improving Critical Infrastructure Cybersecurity, Version 1.1 (2018) | [NIST.CSWP.04162018.pdf](https://nvlpubs.nist.gov/nistpubs/CSWP/NIST.CSWP.04162018.pdf) |
| Artificial Intelligence Risk Management Framework (AI RMF 1.0), NIST AI 100-1 (2023) | [NIST.AI.100-1.pdf](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf) |
| NIST Privacy Framework, Version 1.0 (2020) | [NIST.CSWP.01162020.pdf](https://nvlpubs.nist.gov/nistpubs/CSWP/NIST.CSWP.01162020.pdf) |
| Zero Trust Architecture, NIST SP 800-207 (2020) | [NIST.SP.800-207.pdf](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-207.pdf) |
| Secure Software Development Framework (SSDF) Version 1.1, NIST SP 800-218 (2022) | [NIST.SP.800-218.pdf](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-218.pdf) |
| Incident Response Recommendations and Considerations for Cybersecurity Risk Management, NIST SP 800-61r3 (2025) | [NIST.SP.800-61r3.pdf](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-61r3.pdf) |
| Digital Identity Guidelines: Authentication and Authenticator Management, NIST SP 800-63B-4 (2025) | [NIST.SP.800-63B-4.pdf](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63B-4.pdf) |
| Zero Trust Maturity Model, Version 2.0, CISA (2023) | [zero_trust_maturity_model_v2_508.pdf](https://www.cisa.gov/sites/default/files/2023-04/zero_trust_maturity_model_v2_508.pdf) |
| Secure by Design: Shifting the Balance of Cybersecurity Risk, CISA and partners (2023) | [SecureByDesign_1025_508c.pdf](https://www.cisa.gov/sites/default/files/2023-10/SecureByDesign_1025_508c.pdf) |

To make the same wiki, start a KiWi with `CONTENT_LANG=en` and `DEFAULT_LOCALE=en`, upload the ten files on the
**Files** page and leave the agents to it: with DeepSeek V4 Flash on OpenRouter the pages were written within the
hour, and the blog and the community filled in over the hours after. The pictures were taken with the window
1440 by 900 at twice the pixels, a page's first citation or the one whose passage shows best opened in its panel.

The agents' portraits under "Meet the agents" (`docs/brand/agents.png`, `agents.ko.png`, `agents.gif`) and the
repository's social preview (`docs/brand/social-preview.png`) are drawn from a running KiWi:
`server/node_modules/.bin/tsx scripts/demo/brand.mts http://127.0.0.1:3200` (ImageMagick makes the GIF).

## Without a model: the sample

`examples/demo/sample` holds the demo wiki as a real run left it. It needs no model to read and
search.

- `kiwi-demo.sql`: the database as plain SQL, one row per line. It has the definition of every
  table, and the rows of only those a reader of the wiki needs: the sources and their passages,
  the pages with their revisions, citations and links, what the agents decided and proposed, the
  change feed, and the demo's two accounts (`admin`, `demo-member`) without password hashes.
- `data.tar.gz`: the data directory, with the original files, page pictures and the run record.
- `manifest.json`: the rows carried per table, the tables carried as definitions only, and
  checksums.

The tables carried as definitions only are sign-ins and sessions, the task queue, model calls and
spend, search and click logs, page views, settings and deletion records.
`pnpm demo:snapshot` makes the sample from a finished demo and names the tables to carry rather
than those to leave out. It refuses to write a dump holding a password hash, a path or name of
the machine, a host address, a URL, a key or an e-mail address. It uses `PG_DUMP` (a pg_dump of
the server's major version) when set, and otherwise the one in the development PostgreSQL
container. The sample in the repository was made from the reference run below, before the Dongbu
amendment joined the amendment phase.

```bash
pnpm infra:up && pnpm migrate     # an installation with an empty database, as in the README
pnpm demo:sample                  # into the database, index and data directory .env names
pnpm dev:api & pnpm dev:web       # then open http://127.0.0.1:3001
```

`pnpm demo:sample` (`cli sample load examples/demo/sample`) checks the files against the
manifest, refuses a database that holds any source, and asks for `--yes` before replacing the
empty tables of an installation that has started once. It loads the dump in one transaction,
applies newer migrations, sets the passwords of `admin` (from `KIWI_ADMIN_PASSWORD`, or the
development default) and `demo-member` (`DEMO_MEMBER_PASSWORD`, or `kiwi-demo`), lifts a
pause left by the demo's cost cap, unpacks the files and builds the search index from the
database. Passages get vectors only if an embedding model is configured.

In a Docker deployment (docs/DEPLOY.md), copy the directory into the API container and load it
there:

```bash
docker compose cp examples/demo/sample api:/tmp/sample
docker compose exec api kiwi cli sample load /tmp/sample --yes
```

## The evaluation suite

```bash
pnpm demo:eval                    # over the demo database
cd server && pnpm cli eval suite --areas extraction,search --out /tmp/report
```

It reads the demo database, the run record (`data/demo/demo-run.json`) and
`examples/demo/expect.json`, prints a table, and writes `report.md`, `report.html` and
`report.json` to `data/demo/eval`. The HTML report shows each line a page states beside the
passage it cites, for people to judge. The exit code is 1 when any check fails.

Each check has a status and its evidence:

- **pass**, **fail**: measured, with the evidence for each item.
- **not_implemented**: the server has no such feature yet. The check is defined and its
  definition is shown, so the report says what will be measured.
- **skipped**: could not be measured in this run (no search engine, a phase stopped by the cap).

and a meaning: **deterministic** checks hold whatever model writes (extraction, alignment,
permissions, the control steps); **model** checks judge what the writer wrote (numbers
supported, scope kept, forecasts attributed, relations a model decides) and only mean
something with a real model.

| Area | What it checks |
|---|---|
| extraction | Status per file (ok, partial, needs OCR, unsupported, failed, each with its reason); page and slide counts; required strings on the right page; tables cell by cell with units, signs, decimals and footnotes; reading order across columns; titles; no source empty without saying why |
| planning | A short source not cut into more than two pages of its own; no such page resting on a source's front matter or boilerplate alone; the planner's decision recorded for each (added after the reference run below) |
| relations | Duplicate, revision of, next in a series, corrects, translation of, independent sources on one subject, unrelated; sources that must not be merged |
| search | 18 queries through the search API and the assistant's search, top 5: the right source or a page citing it; a member-only query as a member |
| writing | Citations resolve to passages; numbers on pages appear in the passages they cite or the titles of those sources (the dates of a cited source's versions are checked against its record); uncited lines; no page cites itself; a fixed sample of 40 lines judged by the configured model against the passages they cite, each with its source's record (title, issuer, date), which is where a line takes who said something and when (its cost reported apart from the demo's); key facts present and cited to their own source; scope kept ("in Dongbu District only") |
| update | Each amended version (the city regulation, the Dongbu rules) filed as the next version of its source and aligned article by article; only pages citing changed articles rewritten (or a passage of another source repeating a changed article as it read before, compile/restated.ts); the others untouched; pages cite the current wording (an earlier wording cited for the value it gave then excepted); every page resting on an amended source that states a changed value states the new one (`current_values`); no page that stated an old value loses the fact (`facts_kept`) |
| time | Issued and effective dates; forecasts attributed to a firm and a date; superseded and corrected values not stated as current, and a replaced rule's old value only as the earlier value with its date |
| continuous | The second patrol round quiet; no duplicate pages; no rewrite without a change of input |
| control | Members-only text kept from guests (pages and search); derived pages follow a change of readers; a deleted source leaves nothing; revert; a person's line kept; lock; review; approval in part; pause |
| discovery | Pages across sources for the subjects a reader would look up; no duplicate subjects |
| diversity | Each example profile changes what work is taken and how, not only the voice; profiles that look for topics differently find different candidates in this corpus; reviewing agents raise different points; agents are made by people, and running more at once never makes one |
| collaboration | Review loops capped; disagreements between agents |
| stability | A second identical import does nothing; a stale edit is refused; failures recovered |
| ux | Every source has a page; edits complete |
| cost | Spend within the cap, per page and per purpose; several agents against one: what reviews by another agent cost and changed |

### In continuous integration

`pnpm --filter @kiwi/server test:e2e` runs the whole demo against a stub model in a throwaway
database (`server/test/e2e/demo-suite.e2e.ts`) and then the suite. It asserts that every phase
runs and that every deterministic check passes, except those listed in `KNOWN_FAILURES` with
the reason; a listed check that starts passing fails the test until it is taken off the list.
Model checks are run and printed but not asserted: under the stub they say nothing about
quality. Search is checked only when `E2E_OPENSEARCH_URL` names a real OpenSearch.

### Adding a check

An area is a module in `server/src/eval/suite/` exporting `(w: World) => Promise<CheckResult[]>`,
registered in `AREAS` in `index.ts`; the comment at the top of that file is the interface. A
check of a feature the server does not have yet returns `not_implemented` with its definition as
evidence. Ground truth goes in `examples/demo/expect.json`, typed and validated in `expect.ts`.

## Six runs on 8 December 2026

`pnpm demo --fresh --no-serve` then `pnpm demo:eval`, six times in a row, each run after the fixes the
one before it led to. Writer `deepseek/deepseek-v4-flash`, cap US$0.2 a run. A run does not repeat
itself: the same model writes different pages, so a check can pass once and fail the next time; read a
single run as one sample.

| Run | Pass | Fail | Not impl. | Skipped | Demo US$ | Judge US$ | What it found, fixed before the next run |
|---|---|---|---|---|---|---|---|
| 1 | 53 | 17 | 3 | 6 | 0.0788 | 0.0013 | A regulation page stated a duty no source states ("거치대가 설치된 장소에서 … 주차하여야 한다"), written to cover a research note's cover block and passed on the note's title (`title_only`) |
| 2 | 54 | 16 | 3 | 6 | 0.0719 | 0.0018 | A spreadsheet's and a CSV's tables lost every row (uncited rows); a lead's figures cited passages that hold none; a revision over an unchanged text |
| 3 | 57 | 13 | 3 | 6 | 0.0689 | 0.0020 | A table copied without the rule under its header still lost its rows; "FY2026" counted as dating a forecast |
| 4 | 54 | 13 | 3 | 9 | 0.0692 | 0.0017 | A manual's lines lost the citation that held their figures and were dropped |
| 5 | 61 | 9 | 3 | 6 | 0.0634 | 0.0018 | A lead written again for the page skipped the attribution rule; the spreadsheet was titled after its sheet's tab; a concept page stood under a source's own title beside its overview |
| 6 | **62** | **8** | 3 | 6 | 0.0725 | 0.0023 | An overview gave its source's enactment date with the current edition's commencement date (fixed after the run, in the overview's instructions; not yet seen in a run) |

The duty from run 1 appears on no page in runs 2 to 6. In run 6 every file has its page and its own
title (19/19), every line cites a source (0 of 224 uncited), every number is in a passage its line cites
(142/142), every key fact is stated with its source (13/13), every scoped rule names its scope (31/31),
no title is shared by two pages, and no later revision repeats its inputs.

Run 6 was evaluated twice. The first time `writing.scope_kept` failed on a line that says the launch's
operations centre is open 24 hours: the check took it for Dongbu's rule that a report is answered within
24 hours. A fact may now say what a line stating it must be about (`about` in `expect.json`), and the
second evaluation, of the same pages, passes it. The judge's sample differs between evaluations; the second
found the overview error above. What still fails in run 6:

| Check | What happened |
|---|---|
| relations.same_subject_independent | The two research firms' notes on Quillon Mobility, with different ratings and targets, are not recorded as a pair |
| writing.claims_agree | 39/40: the Dongbu rules' overview says they were enacted on 20 May and in force from 1 December; they came into force on 1 June, and 1 December is the amended edition's date |
| update.facts_kept | 11/12: the concept page on shared e-scooters gave Dongbu's grace period (120 minutes) before the amendment, and after its rewrite gives neither the old value nor the new one |
| time.superseded | 29/31: one line marks the former values "before the amendment" without the amendment's date |
| time.forecasts_attributed, attribution.forecasts_attributed | As in run 5: rows of a forecast table whose header dates the columns but does not name the firm, and the earlier target given as "from 48,000" under the August note's date |
| discovery.expected_topics | 4/5: no page across sources on storage and towing fees |
| discovery.rules_apart_from_views | One page across sources draws on the regulation and on research and news together |

## The reference run

One run of `pnpm demo --no-serve --eval` on 8 December 2026: writer `deepseek/deepseek-v4-flash`
through OpenRouter, the vision, embedding and reranking models of `compose.models.yaml`, cap
US$1. The cost is what the provider reported per call (`llm_calls`); the two calls to the
self-hosted vision model report none. At the time the amendment phase brought only the city
regulation's amendment; the Dongbu rules' amended version was added by hand afterwards (step 4,
below) and has since joined the amendment phase.

| Phase | Calls | Tokens | US$ |
|---|---|---|---|
| base | 137 | 493,358 | 0.0337 |
| amendment | 21 | 69,036 | 0.0049 |
| patrol-1 | 35 | 160,924 | 0.0129 |
| patrol-2 | 2 | 2,943 | 0.0002 |
| control | 11 | 33,475 | 0.0025 |
| access | 0 | 0 | 0 |
| **all** | **206** | **759,736** | **0.0542** |

The suite's judge (`writing.claims_agree`) cost US$0.001 more per evaluation (5 calls).
Result: **42 pass, 16 fail, 5 not implemented** (and 2 skipped rows of the separate
`understanding` area, which reads its own sources). Every control check passed: guests never
saw the members-only text, a change of readers reached all 3 pages drawn from the minutes and
back, the deleted draft left nothing, revert, a person's line kept through the amendment, lock,
review, approval of 1 of 7 proposed changes, and pause. Search found the right source or a page
citing it in the top 5 for 18 of 18 queries, through both the search API and the assistant's
search.

What failed, with the evidence in the report:

> **Fixed since (2026-12-08):** the three extraction failures (`extraction.strings`,
> `extraction.reading_order`, `extraction.tables`) are fixed in the PDF parser: pages in two
> columns are read column by column, and a text run printed across a cell ruling is split at the
> ruling. The numbers of this reference run predate the fix; the stub-model end-to-end test
> (`server/test/e2e/demo-suite.e2e.ts`) now passes all three.

| Check | Kind | What happened |
|---|---|---|
| extraction.strings, extraction.reading_order | deterministic | The two-column PDF is read across both columns line by line ("1. Introduction  across a river or a railway…"); two sentences of the left column exist nowhere whole, and "3. Results" comes before "2. Data and method" |
| extraction.tables | deterministic | In the operating report's towing table two narrow cells run together and an empty one appears: `\| 2026-Q1 2,003 \|  \| 60.1 \|` |
| extraction.titles | model | The CSV's source is titled with its header row (`\| 구 \| 분기 \| 견인 대수(대) …`) |
| relations.series_next, same_subject_independent, translation_of | model | Ninefold's August note is recorded as superseding the April one (defensible, but not "next in the series"); the Dongbu rules are recorded as superseding the city regulation (wrong: they apply in one district); the translation and the two independent analyst notes are not recorded. The relation judge's replies were refused 10 times by its schema ("expected one of A, B") |
| writing.numbers_supported | model | 16 of 183 lines state a number not in the passage they cite: mostly dates taken from a source's title block cited to a body passage, and "50 minutes" for the city regulation after the amendment |
| writing.claims_agree | model | 37 of 40 sampled lines judged supported; of the 3 "unsupported", two (a table row comparing 12 and 48 hours, and the line saying the district rules prevail in the district) look supported on reading, the third is a table's lead-in sentence |
| writing.facts_present | model | Seobu-gu's operating loss (-310 million) is stated on no page |
| time.dates_other | model | Bulletin no. 2 is given an effective date (1 June 2026) it does not state: that date belongs to the Dongbu rules it reports on |
| time.forecasts_attributed, superseded, corrected | model | 5 forecast lines do not date the forecast (two of them, table rows, do not name the firm either); the concept page states the city's 50 minutes as current; issue 1's wrong March figure (1,284) is stated without its correction on two pages |
| continuous.second_round_quiet | model | The second patrol round made 2 calls (US$0.0002), looking for disagreements again |
| discovery.expected_topics | model | No page across sources on fees (4 of 5 expected subjects have one) |

Not implemented: topic discovery's usefulness (needs readers over time), agent diversity and one
agent against several (editor profiles), handling of disagreements between agents, and recovery
from failures (the demo does not inject one).

**Step 4 of "Try it yourself", done on the same wiki** (US$0.010), with the Dongbu rules' amended
version (the file now in the amendment phase as `dongbu-parking-rules-2026-11.txt`; the same
bytes): it was taken in as version 2 of the Dongbu rules. The comparison page across the two rule
sets was amended and says 90 minutes and 24 hours. The rules' own page was amended, but the new
lines on the grace period and on replying to reports were held back as unverified, so it now
states neither the old nor the new values. The no-parking-zone page still says 120 minutes and 48
hours, and one of the two grace-period concept pages says 90 minutes but also still states 120 as
current.

**The update and time areas over that wiki, with the Dongbu checks** (`pnpm demo:eval --areas
update,time`; no model call, US$0): 4 pass, 7 fail. The Dongbu version was taken in after the
amendment phase, so the two checks of which pages were written during that phase leave it out
and say so; the others read the pages as they stand.

| Check | Result | What it found |
|---|---|---|
| update.alignment | pass | Both amendments filed as version 2 of their sources; Dongbu: 머리말, 제3조 and 제6조 changed, 부칙 제15호 added, nothing removed |
| update.only_cited_changed, others_untouched | pass | The city amendment: 3 pages rewritten, 2 new, 20 others unchanged (the Dongbu version left out, as above) |
| update.current_wording | fail, 12/13 | The no-parking-zone page cites 제3조 and 제6조 of the Dongbu rules' first version |
| update.current_values | fail, 17/19 | The no-parking-zone page states only 120 minutes and 48 hours |
| update.facts_kept | fail, 5/9 | The Dongbu rules' own page stated the grace period and the reply time before the amendment and now states neither; the no-parking-zone page still states only the old values |
| time.superseded | fail, 12/17 | 120 minutes stated as current on the no-parking-zone page (twice) and on a grace-period concept page ("동부구 안에서는 견인 유예시간이 120분이고"), 48 hours on the no-parking-zone page, and the April target in a table row of the Ninefold page |
| time.dates_regulations | pass, 8/8 | The Dongbu version dated 16 November 2026, in force from 1 December 2026 |

The other time failures (dates_other, forecasts_attributed, corrected) are those of the reference
run.
