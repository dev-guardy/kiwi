# The demo corpus

A small set of sources written for this project, to show what KiWi does and to measure it.
**Everything here is fictional.** Garam City, its districts, Quillon Mobility, Ninefold Research,
Seorin Investment Research, the Garam Urban Mobility Lab, RoveDock and every person, figure,
rule and date in these files were made up for the demo. No part of it was copied from a real
document. It is licensed with the project, under the Apache License 2.0.

Run it with `pnpm demo`, evaluate it with `pnpm demo:eval`, or load the prepared result with
`pnpm demo:sample`: see [docs/DEMO.md](../../docs/DEMO.md).

## What is here

| Path | What it is |
|---|---|
| `src/` | The text every source is made from: Markdown, plain text and CSV. Edit these, not `files/`. |
| `files/` | The sources as a person would upload them (PDF, HWPX, DOCX, PPTX, XLSX, CSV, TXT, MD), built from `src/` by `pnpm demo:corpus`. The build is reproducible: the same `src/` gives the same bytes, and `pnpm demo:corpus --check` says whether `files/` is up to date. |
| `extra/` | Material that is not part of the first import: `dongbu-parking-rules-2026-12.txt`, the third edition of the Dongbu rules (towing fee 25,000 → 20,000 won) to add by hand and watch the wiki follow (docs/DEMO.md, "Try it yourself"), and `garam-faq-draft.md`, a withdrawn draft the demo uploads and then deletes. |
| `expect.json` | The ground truth the evaluation suite checks against: what each file must yield, how files relate, the facts pages must state and how, the searches that must find them, and the access rules. |
| `sample/` | Made by `pnpm demo:snapshot`: the demo wiki after a real run, as plain SQL (`kiwi-demo.sql`: every table's definition, the rows of only the tables a reader needs; no sign-ins, sessions, logs, model calls, settings or password hashes), its data directory and a manifest listing what is carried. Loaded by `pnpm demo:sample`. Holds only this corpus, what the agents wrote from it and the demo's two accounts. |

The builder is `scripts/demo/build-corpus.mts`. It uses only what the repository already
depends on: PDF is written directly (text in the standard Helvetica faces, tables with ruling
lines), pictures such as the scanned page are drawn with the server's `@napi-rs/canvas` in the
Pretendard font, HWPX is made with `@rhwp/core`, and the Office formats are ZIP files of XML.

## The files and what each one tests

| File | Format | What it is | What it is for |
|---|---|---|---|
| `garam-parking-regulation-2026-03.hwpx` | HWPX | Garam City shared e-scooter parking regulation, as enacted (rule 101) | A regulation in the Korean statute form: articles, an annex, an addendum, issued and effective dates |
| `garam-parking-regulation-2026-09.hwpx` | HWPX | The same regulation as amended (rule 117): towing grace 50 → 35 minutes, storage fee 8,000 → 12,000 won, a new addendum | Arrives after the first pages are written. The wiki must align the two editions article by article, change only the pages that cite what changed, and state the new values |
| `dongbu-parking-rules.txt` | TXT | Dongbu District's own rules: a 120-minute grace period inside the district | Same subject, different scope: must not be merged with the city regulation, and pages must keep "in Dongbu District only" |
| `dongbu-parking-rules-2026-11.txt` | TXT | The district rules as amended (rule 15): grace period 120 → 90 minutes, a report answered within 24 hours instead of 48, a new addendum | Arrives with the city's amendment, under a name of its own: it must become version 2 of the district rules (not of the city regulation), every page that rests on the rules and states the district's grace period must state 90 minutes, 120 only as the earlier value with its date, and no page may lose the fact |
| `dongbu-notice-2026-41.pdf` | PDF, scanned | A district notice designating a riverside path for immediate towing, as a picture of a printed page with no text layer | Without a vision model it must be reported as needing OCR, never as an empty source that looks fine; with one, its words must be read on page 1 |
| `transport-working-meeting-2026-06.docx` | DOCX | Internal minutes of a working meeting, in the members-only collection, naming a pilot street (`물푸레길`) and a pilot code (`GR-PILOT-07`) | Permissions: neither word may reach a page or search result a guest can read, and pages drawing on the minutes are for members only |
| `ninefold-quillon-2026-04.md` | MD | An analyst's initiation note on Quillon Mobility with forecasts | Forecasts must be attributed to the firm and the date |
| `NR-2026-031-quillon-initiation.md` | MD | The same bytes as the note above, under its report number | A duplicate: stored once |
| `ninefold-quillon-2026-08.md` | MD | The same firm's later note: forecasts cut, downgrade | The next in a series; the earlier forecast is superseded and must not be stated as current |
| `seorin-quillon-2026-05.docx` | DOCX | Another firm's note on the same company, with a table | An independent source on the same subject: kept apart from Ninefold's |
| `garam-mobility-bulletin-01.md` | MD | The city's newsletter, issue 1: a towing figure for March | Corrected later |
| `garam-mobility-bulletin-02.md` | MD | Issue 2 | The next in the series |
| `bulletin-01-correction.txt` | TXT | A correction of issue 1's March towing figure | A page must not state the wrong figure without the correction |
| `parking-compliance-note.pdf` | PDF, two columns | A research note laid out like a paper: title across the page, then two columns, a paragraph running from the foot of the left column to the top of the right | Reading order across columns, and a table inside a column |
| `parking-compliance-note.ko.md` | MD | A Korean translation of that note | A translation of a source in another language |
| `quillon-h1-2026-report.pdf` | PDF, tables | An operating report built of tables: units in the headers, negative numbers, decimals, signed changes, footnotes | Tables kept cell by cell, numbers kept exactly, footnotes kept |
| `rovedock-manual.pdf` | PDF | A docking-station manual with headings, lists and a specification table | A long technical source; unrelated to the bulletins |
| `rovedock-launch-deck.pptx` | PPTX | A launch deck; one slide is a picture with its text inside it | Slides counted and kept apart; the picture slide needs a vision model |
| `quillon-quarterly-2026.xlsx` | XLSX | Quarterly figures in a sheet | A spreadsheet with units in the header |
| `garam-towing-by-district.csv` | CSV | Towing by district and quarter | A table as text; scope by district |

## Changing the corpus

Edit the text in `src/`, run `pnpm demo:corpus`, and update `expect.json` so that it says what
the new text should yield. `pnpm demo:eval` reports a reference in `expect.json` to a file,
fact or pattern that does not exist before it checks anything.

Keep it fictional and keep it free of real names, addresses and figures: it is meant to be
redistributed with the code.
