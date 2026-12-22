# Bench: the wiki at ten thousand documents

Writing ten thousand documents with a model costs days and money, and the questions that
matter at that size are not about the writing: does every page still open quickly, does a
list still fit on a screen, does a query still use an index. The bench answers those. It
fills a **separate database and separate search indices** with a wiki of that size by
inserting rows directly, in the shape the pipeline leaves them in, and then times every
read the application offers. No model is called and nothing is uploaded.

It never touches the wiki you work on: the database is `kiwi_bench` (next to the one in
`DATABASE_URL`) and the indices are `bench_kiwi_*`.

## Use

From `server/`, with the development stack up (`docker compose -f compose.dev.yaml up -d`):

```sh
npm run bench -- fill                 # about 5 minutes and 6 GB for 10,000 documents
npm run bench -- fill --docs 500      # a smaller wiki, same proportions
npm run bench -- social --docs 500    # only the blog and the community, written again over what is there

# a server on the bench, on its own port, with no worker and no patrol
env $(npm run -s bench -- env) PORT=4121 npx tsx src/main-api.ts

npm run bench -- measure              # every read, as a guest, a member, an administrator
BENCH_OUT=before.json npm run bench -- measure --runs 9

npm run bench -- drop                 # removes the database and the indices
```

The pages a crawler is served (`/`, `/docs`, `/a/…`, `/d/…`) are built from the web app's
`index.html`. To have them measured too, build the web app, serve it (`npx vite preview`)
and start the bench server with `WEB_SHELL_URL=http://127.0.0.1:<port>/index.html`; without
it those four answer 503 and the rest is measured as usual.

`fill` always starts from nothing, and the same `--seed` (default 20261207) fills the same
wiki row for row, so two measurements can be compared. To look at a query plan, connect to
`kiwi_bench` with `psql` and run `explain (analyze, buffers)` on it; the sessions of the
two signed-in readers answer to the cookies `kiwi_session=bench-partial` and
`kiwi_session=bench-admin`.

## What is in it

Per 10,000 documents, in 36 collections: 14 open to everyone, 6 for signed-in members, 16
for one group or a pair of groups, at three levels.

| | rows |
|---|---|
| clauses (segments), a fifth of the documents in two to six editions | 740,000 |
| pages: overviews, groups of clauses, amending editions, concepts in one or two variants | 136,000 |
| revisions, 1 to 30 per page, one page in a hundred edited by a person | 370,000 |
| citations | 2,200,000 |
| change feed, three years | 380,000 |
| finished tasks (a patrol round every ten minutes included), model calls | 580,000 / 820,000 |
| daily use counts for 60 days, searches, clicks | 1,200,000 / 400,000 / 160,000 |
| what is read most, and which result each search led to | 116,000 / 160,000 |
| people, groups | 2,000 / 60 |
| blog posts, community threads, comments on them | 5,000 / 10,000 / 50,000 |
| search: pages, passages, names to complete | 136,000 / 1,190,000 / 252,000 |

On disk: 3.7 GB in PostgreSQL and 1.9 GB in OpenSearch.

Titles, names and clauses are compounded from a few hundred Korean nouns and a few dozen
English terms with a skewed distribution (`vocab.ts`): some words are in half the corpus,
most are rare, which is what makes a search behave as it does on real documents.

## What it does not tell you

- **Search quality.** The text is not prose and the vectors are random. Relevance is
  measured on real documents with `npm run cli -- eval`.
- **Vector search at full size.** One passage in eight carries a vector (`--vector-every`).
  Building the graph for all 1.2 million needs more heap than the development OpenSearch
  has (1 GB); a deployment of this size should give it 4 GB or more. Keyword search, filters
  and completion are measured at full size.
- **Writing.** How long the pipeline takes, and what it costs, depends on the model. The
  queue and the patrol are measured here only as queries over a large history.
- **The embedding cache.** It is read by primary key only and is left empty.

If the shape of a table or of an indexed document changes, `fill.ts` has to follow: it
writes rows itself and does not go through the code that normally does.

# Formats: how much of each file the reading keeps

`formats.ts` reads every file under the folders it is given as an upload is read (each in a process of its own, with
the same limits) and sets what it read against a reading of the same file made another way:

| Format | Second reading | Measure |
| --- | --- | --- |
| DOCX, PPTX, XLSX, EPUB | every text node of the package, part by part: body, text boxes, headers and footers, notes, comments, charts, SmartArt, equations, drawings | trigram recall, by part |
| HWP, HWPX, HWP 3.0 | every line the HWP engine prints, page by page | share of the printed lines whose text the reading has |
| PDF | `pdftotext -layout`, where it is installed | share of the lines whose text the reading has |
| HTML | the text outside scripts and styles | trigram recall |

Trigram recall cuts the letters and digits of both into runs of three, spaces and punctuation taken out, and counts
how many of the second reading's runs the reading has: spacing and the order of paragraphs do not move it, a text box
or a cell left out does. A PDF's and an HWP file's running headers, page numbers and contents are printed on every page
and kept once, which counted runs would read as lost; for those the measure is by line. Some of what the second reading
holds is left out on purpose: comments of a Word document or a deck, a deck's footer placeholders, a sheet's rows past
its limit, strings a workbook keeps that no cell shows. A file's figure is to be read with that in mind.

```sh
npx tsx bench/formats.ts ~/files --out before.json          # a table by format, the files kept least, the failures
npx tsx bench/formats.ts ~/files --baseline before.json     # and what got better or worse since
npx tsx bench/formats.ts ~/files --only docx,xlsx --worst 30
npx tsx bench/missing.ts ~/files/report.pdf                 # the lines of a PDF or HWP file the reading lacks
npx tsx bench/read.ts ~/files/report.hwp --lines 120        # what a file is read as, line by line
```

No model is called and nothing is stored: pictures are counted, not read. Public sets of real files to run it on:
Apache POI's `test-data` (Office files, Apache-2.0) and the `samples` of the HWP engine, rhwp (HWP, HWPX, HWP 3.0;
MIT). Neither is part of this repository.

