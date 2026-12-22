# Contributing

Thanks for looking. This is a short guide to getting the project running and to what a change is expected to look like.

## Development environment

What the project is built and tested with. CI uses the same versions.

| Tool | Version | Where it is fixed |
| --- | --- | --- |
| Node.js | 24 | `.github/workflows/ci.yml`, `docker/*/Dockerfile` (`NODE_VERSION`) |
| pnpm | 10.28.1 | `packageManager` in `package.json`; `corepack enable` installs exactly that |
| Docker | with Compose v2 (`docker compose`) | For the development services and the images |
| PostgreSQL | 17 | `compose.dev.yaml` (`postgres:17-alpine`), on 127.0.0.1:54329 |
| OpenSearch | 3.10.1, with the Korean analyser `analysis-nori` | `docker/opensearch/Dockerfile`, on 127.0.0.1:9209 |

```bash
corepack enable                 # the pnpm version package.json names
pnpm install --frozen-lockfile
cp .env.example .env            # see below for what to set
pnpm infra:up                   # PostgreSQL and OpenSearch for development (compose.dev.yaml)
pnpm migrate                    # the API and the worker also migrate when they start
pnpm dev:api                    # API on 127.0.0.1:4100; makes the administrator and the first collection on its first start
pnpm dev:worker                 # the worker: reads sources, writes pages, keeps them current
pnpm dev:web                    # web app on 127.0.0.1:3001, which passes /api on to the API
pnpm --filter @kiwi/server cli check   # what works, what is missing (prints no secret)
```

- **Without a model**, KiWi reads, indexes and searches sources but writes no pages. To write pages, set
  `LLM_BASE_URL` and `LLM_MODEL` in `.env`. Any OpenAI-compatible endpoint works; see
  [Extending KiWi](#extending-kiwi).
- **To have something to try**, use the demo corpus in `examples/demo/files`. It is fictional and made for
  this ([docs/DEMO.md](docs/DEMO.md)).
- **The administrator** is `admin`, with the password in `KIWI_ADMIN_PASSWORD`. Left empty in development,
  it is `kiwi-admin` (`server/src/seed.ts`); a production build refuses to start without one.
- **`pnpm infra:down`** stops the development services. Their volumes keep the data.

`.env` holds your keys and is ignored by git. Never commit it. Never put real documents, accounts, logs or
exports in the repository either: material to try things with goes into a running installation.
`scripts/check-publish.mjs` fails CI when such a file, a secret or a personal e-mail address is in the
repository. The one exception is data published on purpose, the sample wikis in `examples/sample`: their
rows are listed in `PUBLISHED_DATA` in that script with why, and must pass its checks on every run (no
account, password hash, key or e-mail address, no machine path or name, no rows of activity tables).

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing the compile pipeline, permissions or search: most of what looks arbitrary there is a rule with a reason. [docs/GLOSSARY.md](docs/GLOSSARY.md) gives the one word for each thing, in the interface, the documentation and the comments. [docs/STATUS.md](docs/STATUS.md) says what works today and what does not yet.

## Where the code is

The server (`server/src`) is one TypeScript program with two entry points, `main-api.ts` and
`main-worker.ts`, and a command line, `cli.ts`. Its folders follow the life of a source:

| Folder | What is in it |
| --- | --- |
| `parse/` | Reading files: one reader per format, listed in `registry.ts`; PDF text, tables and figures (`pdf*.ts`), the layout service (`layout.ts`); readers run in an isolated process (`isolate.ts`) |
| `segment/` | Cutting a version into passages by its structure, and aligning them with the previous version |
| `ingest/` | Taking a source in: upload, the watched folder, profiles, relations between sources, editions, removal |
| `compile/` | Writing pages: planning (`plan.ts`), writing, verifying and amending them (`write/`, from the task in `write/task.ts`), checking claims (`claims.ts`), coverage, links, the patrol, discovering new pages |
| `review/` | Reviewing proposals: the checks, their routes and outcomes |
| `agents/` | Agent profiles, the runners' seats, what each agent is doing (the Office) |
| `search/` | The index (`indexer.ts`, `schema.ts`), reading the question (`plan.ts`), the search itself (`query.ts`, sending the queries of `queries.ts` and ordering with `ranking.ts`), autocomplete (`suggest.ts`), choosing what an assistant is handed (`given.ts`, `turns.ts`) |
| `llm/` | Model access over OpenAI-compatible HTTP (`client.ts`) and what each provider is told (`provider.ts`) |
| `api/` | The HTTP API, MCP, the administrator's routes and the server-rendered pages |
| `auth/` | Sessions, sign-on, read rights and their audit |
| `tasks/` | The task queue, its lanes and schedule |
| `web/` | Collecting sources from the web |
| `content/`, `i18n/` | What is written into the wiki or told to a model (`content/`), and what the server says to people (`i18n/`), each in English and Korean |
| `eval/` | Search evaluation, the evaluation suite and the comparison with other ways of doing RAG (`eval/rag/`) |
| `util/` | Small shared helpers |

The web app (`web/src`) has its pages in `pages/`, the administrator's console in `admin/`, the Office in
`office/`, shared components in `components/` and every string in `i18n/locales/{en,ko}`. Its API client is
`api.ts`.

### Looking inside a file or a search

`server/scripts/` holds small programs that show what a reader or the search did. Run them from `server/` with
`npx tsx scripts/<name>.ts`; the two that use the database or the models also need `--env-file=../.env`.

| Script | What it shows |
| --- | --- |
| `inspect-file.ts <file>…` | How each file is read and cut into passages, one line per file; `--dump` adds its first lines and every passage |
| `parse-lines.ts <file>` | The lines a reader takes from a file (`--tables`, `--page N`) |
| `pdf-items-probe.ts <file.pdf> <page>` | The text runs of one PDF page with their positions, grouped into lines |
| `pdf-ops-probe.ts <file.pdf> <page>` | How a PDF page draws its paths, such as table rulings |
| `figures-probe.ts <file>…` | The pictures a file yields (`--save <dir>` writes them out) |
| `scan-fixture.ts <out.png>` | A picture of a page of text, for trying how scans are read |
| `score-probe.ts "<query>"…` | The raw lexical and vector scores of queries, from which `EMBEDDING_MIN_COSINE` is chosen (database, models) |
| `search.ts <query>` | A search as the administrator, with its stages (database, models) |

## Before you send a change

```bash
pnpm lint                   # formatting and lint rules (Biome); pnpm format rewrites what it can
pnpm knip                   # unused files, exports and dependencies
pnpm typecheck              # tsc --noEmit, server and web; also checks that every locale has every string and every style value is on the scale
pnpm test                   # server unit tests (vitest)
pnpm --filter @kiwi/server test:e2e   # upload → publish against a stub model; needs PostgreSQL (pnpm infra:up)
node scripts/check-publish.mjs          # no data, secrets or personal addresses in what git would publish
```

What the tests need:

- **Unit tests** (`pnpm test`) need nothing for most files.
  - Those that need PostgreSQL make their own database `kiwi_test_<random>` on
    `TEST_DATABASE_SERVER_URL` (by default the development server,
    `postgres://kiwi:kiwi@127.0.0.1:54329/postgres`) and drop it afterwards.
  - When no server answers, they are skipped with the message `[skip] tests that need a database`.
    CI treats that message as a failure.
  - No unit test needs OpenSearch or a model. Model and search servers are played by stubs inside the
    test (`server/test/check.test.ts`, `server/test/oidc.test.ts`).
- **The end-to-end scenario** (`test:e2e`, `server/test/e2e/pipeline.e2e.ts`) takes sources from upload to
  published pages against a stub model and a real PostgreSQL.
  - With `E2E_OPENSEARCH_URL` set to an OpenSearch with `analysis-nori`, it also searches for real, under an
    index prefix of its own. It then checks that search, suggestions and removal keep a restricted source
    from those who may not read it.
  - Without that setting, a stub stands in for search.
- **After a change to what is stored** (a migration, `server/src/storage.ts`, the backup scripts), run
  `scripts/restore-drill.sh`. It backs up and restores a throwaway wiki on the development stack and
  compares the two ([docs/BACKUP.md](docs/BACKUP.md)).

**CI** (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`, with no secret and
no model:

- the publication check, formatting and lint (`pnpm lint`), unused code (`pnpm knip`), the type check, the
  web build and the licence list check (`node scripts/third-party.mjs --check`);
- the unit tests against PostgreSQL 17;
- the end-to-end scenario against PostgreSQL and the project's own OpenSearch image;
- the four images, built and not pushed.

Third-party actions are pinned to commit SHAs. Dependabot (`.github/dependabot.yml`) proposes new versions
of packages, actions and base images every week. The images' base tags are set through build arguments,
which Dependabot may not follow: check `NODE_VERSION`, `NGINX_TAG`, `POSTGRES_VERSION` and
`OPENSEARCH_VERSION` by hand at a release.

After a change to ranking, the analyser or the reranker, also compare search quality before and after it on a
development stack with sources in it ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#measuring-search-quality)):

```bash
pnpm --filter @kiwi/server cli eval --out before.json                    # before the change; --queries adds your own
pnpm --filter @kiwi/server cli eval --baseline before.json               # after it: fails when a measure fell
RERANK_BASE_URL= pnpm --filter @kiwi/server cli eval --keyword-only --out before-keyword.json   # repeats exactly, no outside call
```

A configured reranker is used in every mode, so compare a run only with one taken in the same configuration. Small
groups of queries move by several points for one query; read the misses the command lists.

If you touched anything the containers depend on (dependencies, entry points, `docker/`, `compose.yaml`), also build the server image. The build runs a self-check that loads every server module and the native parsers the way production does:

```bash
docker build -f docker/server/Dockerfile -t ghcr.io/dev-guardy/kiwi-server .
```

## What the code expects

- **TypeScript, strict.** `noUncheckedIndexedAccess` is on. Do not reach for `any` to get past the checker.
- **The server runs as written.** There is no build step: development uses `tsx`, the container uses Node's own TypeScript support. Import with the `.ts` extension, use `import type` for types, and stay within syntax both can run (no decorators, no path aliases).
- **Formatting and lint** are Biome's (`biome.jsonc`): `pnpm format` rewrites, `pnpm lint` checks, and CI fails on
  any finding. Lines are up to 120 columns. A rule is turned off only in `biome.jsonc`, with the reason; a single
  finding is let through only with a `biome-ignore` comment that gives it.
- **Comments say why.** Code comments are in English and explain the reason for a rule or a limit, not what the next line does. No comment that restates the code, no banner, no note about how the code came to be.
- **No text for a person in code.** What the web app shows comes from `web/src/i18n`; what the server says in an answer (an error, a label, what an agent is doing) from `server/src/i18n`; what is written into the wiki or told to a model from `server/src/content`. See [Text and languages](#text-and-languages).
- **SQL is written by hand** with `postgres` tagged templates.
- **Migrations** are the files in `server/migrations/`.
  - Each is applied once, in order of its name, and remembered by that name in `schema_migrations`
    (`server/src/db.ts`).
  - A file that was edited after it ran is never run again where it already ran. So never edit a migration
    once it has been applied anywhere, a colleague's development database included.
  - A schema change is the next number: run `ls server/migrations` just before you create it, because
    others may have taken one meanwhile.
  - Migrations only go forward, and they run while the wiki is in use: `if not exists`, defaults for new
    columns, no long lock on a large table.
- **Settings** are environment variables read in `server/src/config.ts`. A new one needs a default that is safe, and an entry with a comment in `.env.example`.
- **Models are reached only through OpenAI-compatible HTTP endpoints** (`server/src/llm/client.ts`). Do not add a vendor SDK or anything that needs the internet at run time: the target is a closed network. See [Extending KiWi](#extending-kiwi) for what a provider has to speak.
- **Permissions are not optional.** Anything derived from source text carries the access rule of every source shown to the model, and anything listed, searched or linked is filtered by it. A change that returns titles, names or counts must say why it cannot leak the existence of something the viewer may not read.
- **Rules that guard the text do not depend on the model.** Checks such as "no citation, no line" are enforced in code after the model has answered. Keep it that way.
- **Tests** live in `server/test/`. A fix comes with a test that fails without it.
  - Logic that needs no database (parsing, splitting, alignment, markup, amendments, lines written by
    people, the content packs) is tested directly.
  - Permissions, export, review and scheduling are tested against a throwaway database, through
    `test/helpers/testdb.ts`. Never point a test at a database you want to keep.
  - The web app has no tests of its own; type checking and the style check are what guard it.

## Layout and sizes

The shared scale in `web/src/styles.css` sets the type, spacing and control sizes, and
[docs/DESIGN.md](docs/DESIGN.md) says why: the colours, the type, the patterns (a place's head, tiles,
segmented controls, side lists) and what we do not do. The web build runs
`pnpm --filter @kiwi/web check:styles` to catch values outside the scale.

- Use green for links, the current place and keyboard focus, and ink for a place's one main button.
  Reserve the vermilion line for KiWi and its citations. A peach background marks a quoted passage.
  Show status with words or icons as well as colour.
- Use the existing `--fs-*`, `--lh-*`, `--ls-*`, `--r-*`, `--sp-*` and `--h-*` values. Text, controls and
  spacing scale together with the reader’s text setting. The search field is the pill of ink (the island).
- Keep the header and content within `--edge`. On wide screens the results start at the same
  `--rail` offset as the search field. Give surplus space to the contents, citations or answer column.
  Sources and the console use `--index-width` and `--page-gap` to size their navigation.
- Use `Badge`, `Empty`, `SectionLabel` and `SkeletonRows` from `web/src/components/ui.tsx`. A selected tab
  is underlined. Use `.segmented` for a choice of views. Keep wide tables and the Office scrollable
  inside their own regions. Check the frame with long titles, empty results and increased text size.
- Check a change at 390, 768, 1280, 1440, 1920 and 2560 wide, light and dark, in both languages,
  signed out and as an administrator. Check the public pages with JavaScript disabled as well.
  Keep the server HTML in `server/src/api/app-markup.ts` aligned with the same components.

## Motion

- Use `--dur-1` (110 ms) for control feedback, `--dur-2` (180 ms) for changes of view or position and
  `--dur-3` (260 ms) for larger surfaces. The easing curves and distances are defined beside them.
  In JavaScript, read the duration with `duration()` in `web/src/motion.tsx`.
- Use `usePresence` for exits, `useModal` for dialogs, `Reveal` for disclosures, `Sliding` for selection
  markers and `useLive` for new rows. Warm page navigation and the theme use `crossFade`. Back and
  Forward restore position directly.
- See [KiWi motion](docs/brand/README.md#motion) for the SVGs and their still variants. Keep interaction
  available while motion plays. Reduced motion zeroes the durations and stops the loops. The Office
  switches to a still drawing that continues to reflect real work.
- Check a press, a drag and release, rapid repeated activation and Escape. Run
  `node web/scripts/search-behaviour.mjs` and `node web/scripts/scroll-check.mjs` on the development
  corpus to exercise Korean composition, result navigation, stale responses, click cancellation
  and scroll restoration.

## Performance

- **Each page is a file of its own** (`web/src/routes.tsx`), and libraries are in chunks that change only with their version (`web/vite.config.ts`). A page that does not render Markdown does not load it. Add a page by adding it to `routes.tsx`, with the reads it starts with, so that it can be fetched ahead.
- **Reads go through `useRead`** (`web/src/reads.ts`): the answer is kept in memory, shown at once the next time and refreshed behind (stale-while-revalidate); everything is asked again after any write and forgotten when the person changes. A link the pointer rests on, the keyboard reaches or a finger touches has its code and its first read fetched before the click.
- **Timers stop while the tab is hidden** (`every()` in `web/src/visible.ts`). Do not use `setInterval` for polling.
- **Measure before and after** a change to loading, with the production build served as nginx serves it (compressed, hashed files immutable):

```bash
pnpm --filter @kiwi/web build
node web/scripts/perf.mjs --dist web/dist --jar <cookie jar of a signed-in session> --article /a/<an article id> --runs 3 --out after.json
```

It drives a local headless Chrome against the running API and reports, per page, cold and warm, on a fast profile (1440×900) and a slow one (390×844, CPU four times slower, 150 ms round trip, 1.6 Mbit/s): requests, bytes by kind, first and largest contentful paint, layout shift, blocking time, and when the last read arrived. Bytes and requests repeat exactly; timings include the API's own time and the machine's load, so compare runs taken under the same conditions and say what they were. `--office-frames` reports the office canvas's frame times.

## Text and languages

The project ships in English, with Korean complete beside it. Three places hold text, and they answer to different people:

| Where | What | Language chosen by |
| --- | --- | --- |
| `web/src/i18n/locales/<locale>/<area>.ts`, and `work/<area>.ts` for the screens of those who keep the wiki | Everything the web app shows | The deployment (`DEFAULT_LOCALE`) |
| `server/src/i18n/<locale>/<area>.ts` | What the server words from data only it holds: errors, labels on search results, what an agent is doing | The request (`?lang=`, else `Accept-Language`, else `DEFAULT_LOCALE`) |
| `server/src/content/<lang>.ts` | What is written into the wiki and read by everyone later (revision notes, labels of passages, warnings kept with a file), and the prompts given to models | The deployment (`CONTENT_LANG`) |

Writing the strings:

- Use the words of [docs/GLOSSARY.md](docs/GLOSSARY.md): one word for each thing, everywhere, in the interface, in messages and in documentation. A page has revisions, a source has versions; do not swap them.
- Sentence case. Full sentences end with a period; labels and buttons do not. No exclamation marks, no apology, no cheer. Say what happened and what to do next.
- One sentence is one key. Never join fragments in code: word order differs between languages. Values go in as `{name}`; a count has `<key>_one` and `<key>_other` and is read with `t.n()`.
- English defines the keys. Add the English string first, then every other locale; the type checker fails until all have it.
- A reader's browser does not fetch `work/`: it comes with the console, the drive, the review and the editor. `pnpm typecheck` says when a string is on the wrong side, and when nothing shows it any more.
- A title or a name never goes into text that is stored or sent to more than one person: the server builds such sentences per viewer (see `server/src/agents/view.ts`).

### Adding a language

1. **Web.** Copy `web/src/i18n/locales/en/` to `locales/<lang>/` and translate each area file, typed as the Korean ones are (`Record<keyof typeof en, string>`); add `locales/<lang>.ts` and `locales/<lang>-work.ts` beside the Korean ones; register the locale in `web/src/i18n/index.tsx` (`Locale`, `FILES`, `DICTIONARIES`, `isLocale`).
2. **Server messages.** The same under `server/src/i18n/<lang>/` and `<lang>.ts`, registered in `server/src/i18n/index.ts`. Let `DEFAULT_LOCALE` accept it in `server/src/config.ts`.
3. **Content pack**, only if pages should be written in the language. Add `server/src/content/<lang>.ts` with the same entries in the same order as `ko.ts`, which defines the shape, and register it in `PACKS` in `content/index.ts`; let `CONTENT_LANG` accept it in `config.ts`. Read `ko.ts` and `en.ts` side by side first: the labels a prompt names must be the labels the code puts around what the model is shown, and `server/test/content.test.ts` checks that for every pack. Add the new pack to that test.
4. **What a pack does not cover.** How sources are split (`server/src/segment/segmenter.ts`) and how text is analysed for search (`server/src/search/schema.ts`) are code, written so far for Korean and English. A language with other heading conventions or one that needs its own analyser needs work there, and search queries of its own to measure it with (`cli eval --queries`).
5. Run `pnpm typecheck` and `pnpm test`, then set `DEFAULT_LOCALE` to the new language and restart the API. Check the result because lengths differ, and a label that fits in English may not fit elsewhere.

An interface language alone (steps 1 and 2) is a complete contribution.

## Extending KiWi

What can be added or swapped, and where. Where a swap needs code rather than a setting, this says so.
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#extension-points) has the same list with the reasons.

### A file format

Every format is one entry in `FORMATS` in `server/src/parse/registry.ts`. Detection
(`server/src/parse/index.ts`) only returns a format listed there, and the upload form's list, the watched
folder's filter and [docs/FORMATS.md](docs/FORMATS.md) are made from that list. The steps are in
[docs/FORMATS.md, "How to add a parser"](docs/FORMATS.md#how-to-add-a-parser). There is no plugin
mechanism: a parser is code in this repository, and it reads untrusted bytes, so it needs limits and tests
on broken input like the others.

### A model provider

KiWi speaks one protocol for each kind of model, over HTTP, with `Authorization: Bearer <key>` when a key
is set. A provider that offers it needs settings only.

| Kind | Endpoint | Settings |
| --- | --- | --- |
| Chat (writing, checking, planning, answering) | OpenAI-compatible `POST <base>/chat/completions` | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`; `LLM_STRONG_MODEL` for planning and checking; a model per stage with `LLM_MODEL_WRITE`, `LLM_MODEL_VERIFY`, `LLM_MODEL_PLAN`, `LLM_MODEL_ANSWER`; the kind of server and how much its model thinks with `LLM_PROVIDER` (`openrouter`, `vllm`, `openai`) and `LLM_REASONING` (`server/src/llm/provider.ts`); fields a server needs with `LLM_EXTRA_BODY` |
| Vision (pictures in sources) | The same, with an image in the message | `VISION_BASE_URL`, `VISION_MODEL`, `VISION_API_KEY` (falls back to the chat endpoint's key), `VISION_PROVIDER`, `VISION_EXTRA_BODY` |
| Embeddings | OpenAI-compatible `POST <base>/embeddings` | `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_API_KEY`, `EMBEDDING_DIMS` |
| Reranking | `POST <base>/rerank`, as TEI answers (`[{index, score}]`) or as Cohere and vLLM answer (`{results: [{index, relevance_score}]}`) | `RERANK_BASE_URL`, `RERANK_MODEL`, `RERANK_API_KEY` |

What needs code (`server/src/llm/client.ts`):

- a provider that authenticates otherwise (an `api-key` header, signed requests) or has another API shape;
- a provider told how much to think in a way of its own: a value in `PROVIDERS` and its body in
  `reasoningBody` (`server/src/llm/provider.ts`), with a case in `server/test/llm-provider.test.ts`;
- usage counting for a provider that reports tokens in fields of its own. The parsing is in `client.ts`.

What to know before switching:

- **Embedding dimensions are part of the search index.** Another embedding model with other dimensions
  needs `EMBEDDING_DIMS` changed and `cli reindex --drop`.
- **`cli check` shows whether a provider answers** as KiWi needs. It sends each configured model one
  small request.

`compose.models.yaml` runs open models (vLLM and Text Embeddings Inference) on a machine with a GPU. It is
one way to provide the endpoints, not a requirement.

### An agent profile

An agent is a lasting editing identity with a profile ([docs/GLOSSARY.md](docs/GLOSSARY.md)). Profiles
are data, kept with every version (`server/src/agents/store.ts`). Administrators make and change them
in **Admin → Agents** (`web/src/admin/editors/`), which reads only `/api/admin/editors`
(`server/src/api/editors.ts`). The same API exports and imports one as a file (`kiwi.agent/1`).

- **The policy layer cannot be changed by a profile.** Every line of a page cites a passage and is checked
  by the same verifier. Readers of a page are computed from its sources. What is published follows the
  publishing policy, and the installation's budget stops everyone. Nothing in a profile reaches these, and
  a change must keep it so.
- **A new example profile** is an entry in `PRESETS` (`server/src/agents/profiles.ts`): roles,
  dispositions, an icon. Its name and introduction go into `server/src/i18n/<locale>/agents.ts` as
  `agents.preset.<key>.name` and `.intro`, in every language; the console takes them from the server.
  - It must differ from the default and from every other example in the work it takes or how it does
    it, not only in its voice. The evaluation suite checks this (`diversity.settings_change_work`,
    `server/src/eval/suite/diversity.ts`), and `server/test/agents.test.ts` checks that every example
    passes the profile rules unchanged in every language.
- **A new disposition or choice** is a field in `Dispositions` and `DISPOSITION_CHOICES`, plus the parameter
  it changes in `server/src/agents/params.ts`. The table at the top of that file names the module that
  reads each one.
  - The middle choice must give no parameter, so that an agent with only middle choices behaves exactly
    as the wiki did before profiles.
  - A choice is a parameter the code uses, never only a sentence added to a prompt.
  - `server/test/agents.test.ts` shows each disposition changing what it should and nothing else. Add to it.
  - The console needs its words in every language (`web/src/i18n/locales/<locale>/agents.ts` and `work/agents.ts`): the
    disposition's label and one-line hint (`agents.d.<key>`, `.hint`), and for each choice its label
    and the behaviour it gives (`agents.d.<key>.<choice>`, `.note`). The effects panel
    (`web/src/admin/editors/Effects.tsx`) lists what a profile changes from the parameters the server
    returns; a new parameter gets a line there.
- **A new role** is a kind of editorial task (`ROLES`, `ROLE_KIND`), with its handler in the worker and its
  lane in `server/src/tasks/lanes.ts`.

### Search, storage and sign-in

These are not swappable by setting:

- **Search** is OpenSearch, with the Korean analyser `analysis-nori` (`server/src/search/`). Another
  engine means replacing that module. Requests carry no credentials: put a protected OpenSearch behind
  something that adds them.
- **Stored files** are on a local filesystem (`DATA_DIR`, `server/src/storage.ts`). There is no
  object-storage backend.
- **Sign-in** is local accounts (scrypt), plus one OpenID Connect provider when `OIDC_ISSUER` is set
  (`server/src/auth/`). Groups from the provider arrive as `oidc:<name>`.

### A language

See [Adding a language](#adding-a-language).

## Commits and pull requests

- **One change per pull request**, with what it is for in the description. The template asks for how it
  was checked and has a checklist; work through it.
- **Commit messages** say what changes and why, in the imperative, the first line under about 70
  characters (`Refuse an export larger than EXPORT_MAX_MB before it starts`).
- **English or Korean** are both fine for issues, pull requests and review. Code, comments and commit
  messages are in English.
- **Documentation changes with the behaviour.** The documentation is in English; `README.ko.md`, the one
  document in Korean, follows `README.md` in the same pull request.
- **A change users or operators will notice** adds a line to `CHANGELOG.md` under "Unreleased" ([docs/RELEASING.md](docs/RELEASING.md)).
- **A new or updated dependency** is followed by `node scripts/third-party.mjs`, which rewrites the package
  list in [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md). Read what changed: a copyleft licence, or one that
  restricts use, is flagged there; it needs a decision before the change goes in, as does a package whose
  licence is missing or unclear. CI fails when
  the list is out of date.
- **Fonts, pictures, icons and other files not written here** come with their licence. Add them to
  [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md#4-assets-fonts-and-data-inside-packages). A file whose origin is unknown
  is not accepted.

KiWi is licensed under the [Apache License, Version 2.0](LICENSE). A contribution you send is licensed under the
same terms, as section 5 of the licence provides, unless you say otherwise when you send it; there is no separate
contributor agreement. For a large change, open an issue first, so that its direction can be agreed before the work.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting problems

Open an issue with the bug report form. Include what you did, what you expected, the output of `cli check`, and the relevant lines of the API or worker log (one JSON object per line). Remove source text, names and keys from anything you paste.

**A security problem is not an issue.** Report it privately, as [SECURITY.md](SECURITY.md) describes.
