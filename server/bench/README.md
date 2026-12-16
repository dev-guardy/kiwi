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
