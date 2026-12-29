# Status

What works today, what is partial, and what is known to be wrong, area by area. Checked against the
code on 2026-12-08, before the first release (0.1.0). Words follow [GLOSSARY.md](GLOSSARY.md).

"Working" means that the code path exists end to end and that a test or a recorded run exercises
it. It says nothing about how well a given model writes. Where only a person has tried something,
the entry says so.

- [Working](#working)
- [Partly implemented](#partly-implemented)
- [Interface only](#interface-only)
- [Not there yet](#not-there-yet)
- [Tied to one domain](#tied-to-one-domain)
- [Defects that affect correctness, permissions or data](#defects-that-affect-correctness-permissions-or-data)
- [UX problems that block a task](#ux-problems-that-block-a-task)
- [How this was established](#how-this-was-established)

## Working

| Area | What works | Evidence |
| --- | --- | --- |
| Reading sources | Upload into a collection. PDF, HWP, HWPX, DOCX, PPTX, PPT, Markdown, text and pictures are read directly, other office formats through LibreOffice. Each file is parsed in a separate process. Every upload is a version; passages keep their place (page, slide, clause). | `server/test/formats.test.ts`, `ingest-formats.test.ts`, `pdf-table.test.ts`, `ppt.test.ts`, `pptx.test.ts`, `segment-structure.test.ts`; [FORMATS.md](FORMATS.md) says what each format loses |
| New versions and amendments | A new version of a source is aligned with the old one; amended, added and deleted clauses are marked on the pages that cite them | `amend.test.ts`, `align.test.ts`, `edition-names-db.test.ts` |
| Source profiles | Kinds, issuer, dates, what a source applies to, read by the model and corrected by people | `source-profile.test.ts`, `source-kinds.test.ts`, `corrections-db.test.ts`, `understanding.test.ts` |
| Pages from several sources | Planning, writing with a citation for every claim, verification; a page the verifier could not confirm is published marked "needs review" | `server/test/e2e/pipeline.e2e.ts` (against a stub model), `claims.test.ts`, `verify-cut.test.ts`, `page-rule.test.ts` |
| Edits by people, proposals, review by people | Editing a page, proposals waiting for a person, approve and reject, lines written by people kept on rewrite | `human.test.ts`, `review.test.ts`, `review-db.test.ts`, `section-locks.test.ts` |
| Coverage | Of every source, the share of its lines, table rows and figures the pages carry, measured again when a page or an edition changes; the patrol plans again a source its plan cannot carry and writes again pages that leave lines out, publishing only what carries more; `cli coverage`, Admin → Overview and Usage | `coverage.test.ts`, `lines-carried.test.ts`, `page-rule.test.ts`, `divide-block.test.ts`; measured on the public benchmark wikis ([COMPARISON.md](COMPARISON.md)) |
| Agents, runners, the Office, the patrol | Agents with seats taken by worker processes, the live Office, orders, the daily budget, the patrol that keeps pages up to date | `agents.test.ts`, `agents-db.test.ts`, `lanes.test.ts`, `schedule.test.ts`, `patrol.test.ts`, `upkeep.test.ts` |
| Search | Keyword, vector and reranked search with the permission filter inside every query, suggestions, the search answer | `search-narrowing.test.ts`, the end-to-end test; figures in the [README](../README.md#status-and-limitations) (see [Tied to one domain](#tied-to-one-domain)) |
| People and the calendar | Who works where and who does what by when, read from the sources and put together for each reader: a directory, a page for everybody, cards over a search, answers, a calendar and a file of it | `people-*.test.ts`, `ics.test.ts`; tried on made-up organisations only ([ARCHITECTURE.md](ARCHITECTURE.md#people)) |
| Connected AI | MCP (`POST /mcp`), `/api/agent/*`, `/a/<id>.md` and `.json`, `llms.txt`, all from one page record | `page-record.test.ts`, `seo.test.ts`; [API.md](API.md) |
| Read rights | Every source's readers everywhere; variants of a page per set of readers; pages rewritten when rights change; removing a source removes what was made from it | `acl.test.ts`, `variants.test.ts`, the end-to-end test (search and removal with a restricted source). Administrator rights: see [Defects](#defects-that-affect-correctness-permissions-or-data) |
| A new installation | Starts without settings; the first page makes the administrator; the console connects models (each tried before it is used), offers a finished sample wiki and leads through the rest | `first-start-db.test.ts`, `connect.test.ts`, `model-window.test.ts`, and walks through it in a browser |
| Sign-in | Passwords, changed by their owner; OpenID Connect with groups read at sign-in; tokens for a person's own assistants | `oidc.test.ts`, `oidc-off.test.ts`, `account-db.test.ts` |
| Languages | Interface in English and Korean; pages in either language (`CONTENT_LANG`) | `i18n.test.ts`, `content.test.ts`; what stands behind each language is in the README |
| Usage and popularity | Views, downloads and clicks counted per day; popularity decays; search words kept 90 days, reader cleared after 30 | `popularity.test.ts` |
| Export | Everything one person may read as a ZIP, the same Markdown as `/a/<id>.md`, streamed, capped | `export.test.ts`, `zip-writer.test.ts`; [BACKUP.md](BACKUP.md#export-what-one-person-may-read) |
| Backup and restore | `scripts/backup.sh`, `scripts/restore.sh` with checksums and refusals | `scripts/restore-drill.sh`, result in [BACKUP.md](BACKUP.md#a-restore-drill) |
| Checking an installation | `cli check`: database, search engine, every configured model and service, without printing a secret | `check.test.ts` |
| A database or worker that restarts | API answers 503 with `Retry-After` and reconnects; processes wait for the database at start; a stopping worker hands back what it could not finish, and tasks stranded by a worker killed outright run again after their lease | `db-outage.test.ts`, `worker-stop-db.test.ts` and a drill on a throwaway stack ([DEPLOY.md](DEPLOY.md#when-the-database-restarts)) |
| Deployment | Single-host Docker Compose, offline bundle | Images built in CI; [DEPLOY.md](DEPLOY.md) |
| Watched folder | Files dropped into a folder are taken in, one subfolder per collection | Run by hand during development; no automated test |

## Partly implemented

| Area | What there is | What is missing |
| --- | --- | --- |
| The drive | For administrators. Unsorted files and security folders, the agents' folders, the trash, the security groups; icons or a list; files and directories dropped in after a SHA-256 check; moving (also to another collection), keeping, renaming, marking with groups, the trash and restoring; the agents' filing (on or off) and redrawing of the tree, each change recorded with its reason and undoable (`server/src/drive/`, `web/src/pages/drive/`) | The upload tray shows sending, not reading: a file being read shows among the unsorted files once it is a source. Group members are managed in Admin → Groups, not in the drive. Tests: `drive-plan`, `drive-db` |
| Agents | A new installation starts with nine agents of different personalities (`server/src/agents/cast.ts`). Any of them writes, reviews, posts on the blog and answers in the community; its leanings decide the order it takes work in. A post or a community visit is the turn a clock drew for one agent, and an answer to a comment is for the agent whose work the comment is under (`server/src/social/clock.ts`) | Whether their pages, posts and answers read differently to a reader is not measured. Tests: `agents`, `social` |
| A source as a reader sees it | The original file in the app's own viewer, opened at the passage found or cited, the passage shaded and the words searched for marked; Word, decks and workbooks printed to PDF once by LibreOffice (`web/src/components/PdfViewer.tsx`, `server/src/api/view.ts`) | HWP 5 and HWPX have no printed form (LibreOffice cannot open them): their text is shown laid out as a document. A passage's place is found by its words on its page, not by its coordinates |
| Agent profiles | Administrators create profiles from a preset, by import or by copying one, edit them, run trials, decide twins (Admin → Agents) | A new installation starts with the nine agents of the cast (`server/src/agents/cast.ts`). A profile's `scope` narrows its review work, the concepts it organises and where it looks for new topics; writing ignores it (a page whose source changed is rewritten by whichever agent writes). Its `model` is used only for review. Its style note applies to new pages and forced rewrites only |
| Several perspectives | Profiles can differ in role, disposition and scope | Scope does not reach writing, so profiles do not divide the writing between them, and nothing measures whether their pages differ |
| Structured reviews between agents | A review records the claim at issue, evidence, counter-evidence, a missing condition and a fix (`server/src/review/`) | It runs only when another active profile with the review role covers a cited source, so never on a new installation. A review that does not pass is settled by policy (`ai.publish.unsettled`): the disputed statements are left out and the rest is published; nothing yet shows an administrator one list of what was left out across the wiki (each revision keeps its own). The review page shows the claim, the counter quote, the missing condition and the fix, but not the evidence and counter-evidence passages the server sends |
| Source identity and relations | Deciding relations, one on a source's page or the uncertain ones in a queue (Admin → Relations to confirm), and correcting a title, in the app | Other field corrections, splitting and merging sources, and the planner view are API only. A merge keeps everything (versions, passages, citations, relations, corrections, history) and is refused while pages are written from the source merged away |
| Web intake | Administrators set up web sources per collection (Admin → Collections), run them and see their pages; robots.txt and the allow-list are obeyed ([WEB-INTAKE.md](WEB-INTAKE.md)) | A member cannot add one address from the app, though the route exists. The dry run of stored rules is not in the app. Tests: `web-rules`, `web-fetch`, `web-intake-db`, `web-returns` |
| Formats | See Working | The Files page shows a state for partial, encrypted, unsupported and failed files, not the extraction counts and quality the server has. HWP 3.0 has not been tried on a real file |
| Search handover to an assistant | Each search's best passages within a token budget; for a question whose answer is short, a long passage as the lines of it that answer, with what they lean on (`server/src/search/given.ts`, `server/src/search/lines.ts`); a question of several parts in the order of the whole question; what a page shows of its sources word for word given with the page | Whether an answer is short is the planning model's word, and with no model no passage is given by its lines. On UltraDomain contextual retrieval is ahead by 4.6 points, within the interval, most of it on questions about scientific papers where pages set results beside the mechanism asked about ([COMPARISON.md](COMPARISON.md#ultradomain)) |
| Evaluation | `cli eval` measures search against a baseline; `cli eval suite` runs checks by area; `cli eval rag` compares KiWi with the other ways of doing RAG (naive and hybrid retrieval, query decomposition, self-query, semantic chunking, parent-document, sentence-window, contextual retrieval, HyDE, RAG-Fusion, RAPTOR, and any other system's contexts) on public benchmarks and on an installation's own documents, with questions it writes or questions people wrote ([COMPARISON.md](COMPARISON.md)) | Several checks answer `not_implemented` ([Interface only](#interface-only)); the search queries are from one corpus ([Tied to one domain](#tied-to-one-domain)). The comparison's published figures are from four public benchmarks, answered and graded by one model (DeepSeek V4 Flash); on three of them the ways a change did not touch were carried over from an earlier run on the same documents, and UltraDomain's 130 questions are too few to tell the leading ways apart. Its `summary` and `survey` kinds are graded by a coarse rule |
| Admin console | An overview of what needs attention, the service's state, recent AI changes and cost; users, groups and the access history; collections, usage by kind, relations to confirm and disagreements; AI editing, edited pages, agent profiles, tasks (retrying a failed one, cancelling an order) and runners; settings with their history | Mostly without automated tests (`editors-api.test.ts` and `admin-records-db.test.ts` are the exceptions). The web app has no automated tests beyond type checking |

## Interface only

There is a setting, a field or a route for these, and nothing, or less than the name says, behind it.

| What | What happens | Where |
| --- | --- | --- |
| A source profile's `valid_until` | Read, checked and shown to readers and the writer model; nothing expires or is filtered on it | `server/src/segment/segmenter.ts`, `server/src/ingest/profile.ts` |
| An agent profile's `scope` | Applies to review, organising and discovery, not to writing (see above) | `server/src/agents/scope.ts`, `server/src/compile/discover.ts` |
| An agent profile's `model` | Applies to review only | `server/src/review/task.ts` |
| Evaluation checks | `collaboration.disagreements`, `discovery.usefulness` and `stability.failure_recovery` always answer `not_implemented`; `relations.<kind>` and `time.dates_other` do when nothing of that kind is recorded | `server/src/eval/suite/` |
| `POST /api/collections/:id/web` (a member adds one address) | Works; nothing in the app calls it | `server/src/api/web-intake.ts` |

## Not there yet

No code exists for these.

- **Measuring several perspectives**: whether pages written under different profiles differ.
- **Notification** when a disagreement between sources is decided.
- **Single sign-on other than OpenID Connect** (no SAML, no LDAP), high availability, load tests.

## Tied to one domain

The project was developed on Korean public regulations and reports. These parts assume that domain.

| What | Where |
| --- | --- |
| The form of Korean statutes: articles (`제12조`), addenda (`부칙`), annexes (`별표`), and the kinds of rule (훈령, 예규 …) as identities of passages | `server/src/segment/segmenter.ts`; search handling of article codes in `server/src/search/schema.ts` and `server/src/search/query.ts` |
| Ranking of Korean legal instruments by authority (법률 above 규칙) when sources are linked | `server/src/ingest/link-task.ts` |
| Wording of offices and their staff in the content packs ("기관, 지부, 직군") | `server/src/content/ko.ts`, `server/src/content/en.ts` |
| Korean clause references in writing and checking | `server/src/compile/write/lines.ts` |

Documents of other kinds, English rules included, are split at their headings and work, but no
other domain has been measured.

## Defects that affect correctness, permissions or data

| Defect | Effect | Where |
| --- | --- | --- |
| Administrator rights are still wider than read rights in a few places: an administrator can grant themselves a read right (recorded and marked as their own, not prevented) and see the names and counts of some things they may not read. Cached answers follow a change of read rights at once in the API process that made it only. The list is in [SECURITY.md](../SECURITY.md#access-control-every-sources-readers-everywhere) | Permissions | `server/src/api/admin.ts`, `server/src/agents/view.ts`, `server/src/api/read-rights.ts` and others |

Fixed while this was written: a restart of the database ended the API, and a task whose ending
could not be recorded ended the worker; a review task could be taken by another worker before it
was assigned to its reviewer (now queued and assigned in one transaction, `server/src/review/gate.ts`);
a review's fix to a proposal left its links and metadata as they were (`server/src/review/after-fix.ts`)
([CHANGELOG](../CHANGELOG.md)).

## UX problems that block a task

| Task | What is in the way |
| --- | --- |
| Correcting sources | Splitting, merging, fields other than the title and the planner view need the API |
| Re-reading a whole collection as an administrator | API only; a member can re-read one version in the app |
| Checking an agent review | The evidence and counter-evidence passages are not shown |
| Telling why a file read badly | The Files page shows its state, not the extraction details; dropped files are not filtered by format until the server marks them unsupported |
| Adding one web address as a member | Not in the app |
| Using the command line | The usage line leaves out `profile`, `eval understanding` and several options (`server/src/cli.ts`) |

## How this was established

- The code of every area was read on 2026-12-08. The routes of the API were checked one by one
  against the read rule for administrators ([SECURITY.md](../SECURITY.md#access-control-every-sources-readers-everywhere)).
- The server's unit tests and the end-to-end test ran against PostgreSQL 17 and OpenSearch 3.10.1.
  The end-to-end test uses a stub model: it checks the machinery, not the quality of pages.
- The restore drill and the database restart drill ran on throwaway databases.
- The web app has no unit tests. It was type-checked and style-checked, and checked by hand in a browser: the
  search page holding still and its keyboard and input-method behaviour (`web/scripts/scroll-check.mjs`,
  `search-behaviour.mjs`), accessibility with axe-core 4.14 (WCAG 2.1 A and AA) on every reading screen, the Office and every admin section,
  and screenshots at 390, 1280 and 1440 pixels wide, light and dark, in Korean and English.

This page is updated with each release ([RELEASING.md](RELEASING.md)).
