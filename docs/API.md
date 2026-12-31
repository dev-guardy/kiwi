# HTTP API

What a program can ask KiWi over HTTP, and how it is answered. The browser app uses the same
API; nothing here is reserved for it. The types quoted below are in the code and the code is the
reference: `server/src/api/page-record.ts` (a page as data), `server/src/search/query.ts` (search),
`server/src/api/agent.ts` and `server/src/api/mcp.ts` (connected AI). There is no generated
OpenAPI file yet.

## Identity and addresses

Every object has an id that never changes and is never reused: a page `art_…`, a source
`doc_…`, a version of a source `ver_…`, a passage `seg_…`, a collection `col_…`. Titles change
(a page can be renamed or merged); ids do not. A page lives at `/a/<id>-<title>`; only the id
finds it. An old title or a bare id is redirected (301) to the current address; a page merged
into another is redirected to that one; `/w/<name>` finds a page by any of its names.

## Signing in, and what a reader may read

A request is answered for one reader, in one of these ways:

| How | For |
| --- | --- |
| The session cookie set by `POST /api/auth/login` (or single sign-on) | the browser app |
| A personal token (`kiwi_pat_…`) as `Authorization: Bearer <token>`, made under **My account** | a person's own assistant or script: `/mcp` and reading, as that person, and nothing that changes anything |
| The session token as a bearer | scripts that do what the app does |
| The service token (`KIWI_SERVICE_TOKEN`) as a bearer plus `X-KiWi-User: <login>` | a trusted platform (a chat platform) acting for one of its users. A login KiWi does not know is refused with 403; with `PLATFORM_ACCOUNTS=make` its account is made, named by `X-KiWi-Name` when that is sent (`b64:` + Base64 for non-ASCII), and follows the name the platform sends later |

With `GUEST_ACCESS=on`, a request with none of these is answered as a guest; otherwise it is
refused with 401. The service token is refused on any request that carries an `Origin` header,
so that it is used between servers only. A request that changes something with a session cookie
must come from this site's own origin.

Every answer is filtered by what that reader may read: the collections whose readers they are
among, and their clearance. A page may be read only by readers of every source it was written
from. **Something a reader may not read is answered exactly like something that does not exist**:
the same status, the same body, no count, no title. A list never says that more exists elsewhere.

### A person's own account

For someone signed in; none of it is open to a token (`server/src/api/account.ts`, `server/src/auth/tokens.ts`).

| Request | Answer |
| --- | --- |
| `GET /api/account` | `{ has_password, password_min, tokens_on, tokens[] }`, each token with `id`, `name`, `tail` (its last four characters), `created_at`, `expires_at`, `last_used_at` |
| `POST /api/account/tokens` `{ "name", "days" }` | `{ token, made, tokens }`: the only time the token is given. `days: null`: until it is taken back. 403 where `PERSONAL_TOKENS=off`, 409 past 50 |
| `DELETE /api/account/tokens/:id` | `{ tokens }`: it stops working at once |
| `PUT /api/account/password` `{ "current", "password" }` | `{ ok, sessions_ended }`: the person's other sessions end |

A token ends with its `expires_at`, when its owner's account is disabled, and when an administrator resets the owner's
password. What is kept of it is a hash.

## Errors

Errors are JSON with the HTTP status:

```json
{ "error": "Sign in to continue." }
```

The message is in the language the request asks for (`Accept-Language`, or `?lang=en|ko`) and is
meant for a person; a program decides by the status. Some refusals add fields beside `error`.

| Status | Meaning |
| --- | --- |
| 400 | The request is not in the expected format. |
| 401 | Signing in is needed (or the session ended). |
| 403 | Not allowed: a write from another origin, the service token from a browser, a personal token on anything but reading, an action the reader's role does not have. |
| 404 | Not there, or not readable by this reader (the two are not told apart). |
| 409 | Conflicts with the current state (for example an edit of a page that changed meanwhile). |
| 429 | Too many attempts (see below). |
| 500 | The server failed. The request may be repeated. |

The Markdown and JSON addresses of a page answer 404 with a plain-text body and
`X-Robots-Tag: noindex`.

## Limits

The API itself limits only what is costly or guessable. A public deployment should put a request
limit in front of it as well (for example nginx `limit_req`); see [DEPLOY.md](DEPLOY.md).

| What | Limit | When over |
| --- | --- | --- |
| Password sign-in | 8 attempts a minute per address and login | 429 |
| AI summary for guests (`/api/answer`) | `GUEST_ANSWERS_PER_MINUTE` (6) a minute per address | the stream sends an `error` event; search itself is not limited |
| AI summary for a signed-in person, and an assistant's question read by the model (`/api/answer`, `/api/agent/search`, MCP `search`) | `MEMBER_ASKS_PER_MINUTE` (30) a minute per person; a guest's are counted with their answers | an answer sends an `error` event; a search is searched as asked, without the model's reading |
| What words go by here (`/api/otherwise`) | counted with the reader's answers, where the model has not been asked the same yet | nothing is told (`same`: null) |
| Search | 300 characters of `q`: a longer one is searched by the sentences that ask and its last, with as much of the rest beside them as fits; `size` at most 50; `page` at most 20 | the values are clamped |
| Narrowing a search | at most 20 collections | the rest are dropped |

"Address" is the address of the connection, or, on a connection from a proxy in
`API_TRUSTED_PROXIES`, the client address it reports in `X-Forwarded-For`. Each API process counts
on its own and forgets an address once its minute has passed.

## Paging

`GET /api/search` takes `page` (from 1) and `size` (default 10). Results are ranked once and kept
for two minutes per set of readers with the same permissions, and ties are broken by id, so the
pages of one search are cut from the same list and do not overlap. `total` counts the ranked
results (at most 200). `GET /api/documents` takes `page`, `size`, `sort`, `dir` and answers with
`total`, `page` and `size`.

## Search

`GET /api/search?q=…` with, optionally:

| Parameter | Meaning |
| --- | --- |
| `v` | `all` (default), `wiki` (pages on a source, their sections and amendments, concepts), `blog` (pages written across sources), `figures` (pictures), `source` (the original files' passages). `changes` and `research`, tabs of earlier versions, are taken as `wiki` |
| `collection` | one or more collection ids, comma-separated: a result counts when any source it rests on is in one |
| `type` | a kind of source: `regulation`, `report`, `plan`, `manual`, … |
| `issuer` | who issued the sources, exactly as a source names it (one of `choices.issuers`) |
| `from`, `to` | as-of period, both ends included: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; an undated result is outside any period |
| `page`, `size` | see Paging |

Words in double quotes must appear as written, in that order. The answer:

| Field | |
| --- | --- |
| `hits[]` | `type` (`article` or `document`), `id`, `kind`, `page_kind` (a page across sources: `comparison`, `briefing`…), `format` (a file: `pdf`, `hwp`…), `title` (full), `short_title` (its own name), `part_of` (for a topic page: the source's title), `breadcrumb`, `snippet` (HTML-escaped, `<mark>` around matches), `passages[]` (`heading`, `anchor`, `snippet`, `segment_id`, `text`, and `match_at`: the character offset in `text` where the query matched, absent when the passage was found by meaning alone) |
| | `as_of`, `sources` (`count`, first `titles`, readable ones only), `disagreements` (unsettled, both sides readable), `revised` (`kind`, `at`, `note`), `named_as` (the query, when it is another name of the page) |
| | `more[]` and `more_total`: other results of the same source, folded under its best result (`type`, `id`, `title`, `name`, `kind`; the first four). A source takes one place in the `all` and `wiki` tabs; `total` counts places |
| | `original[]`: where a source's page stands first and its file was found too, the file's best passages (`segment_id`, `label`, `page`, `page_label`, `snippet`; two at most) |
| | `relevance` (the reranker's judgement, 0 to 1, where one is configured) and `weak` (true when it judged the result to answer a tenth as well as the best or less, beside a result it judged to answer the query; never for a page asked for by name. The results page folds the weak results at its end) |
| `top` | the page the query names outright, with its lead and sections |
| `places[]` | the places the query asks for by number ("the Records Act 제28조", "별표 2", "제6장"), or the passage a pasted sentence is from, on the first page: see [A place asked for by its number](#a-place-asked-for-by-its-number) |
| `did_you_mean`, `searched_for` | another spelling offered (for words in quotes, only when they found nothing); the spelling searched instead when the typed one found nothing |
| `situation` | on a first page with no page in it: `no_match`, `no_page` (sources match, no page yet), or `unread` (a source of that name could not be read, or is still being read). Only from what this reader may read |
| `cases` | on the first page of the `all` tab, where the query names a person or a matter this reader's sources tell two cases or more of: `by` (`who`, `theme`), `key`, `name`, `total`, `open`, `last`, `most[]` |
| `figures` | pictures that match, in the `all` tab only beside other results (the `figures` tab lists them all) |
| `choices` | the collections, kinds of source and issuers this reader can narrow to |

`GET /api/suggest?q=…` completes page names as they are typed. `GET /api/answer?q=…` streams a
short summary of the top results as server-sent events (`sources`, `delta`, `again`, `done`, `error`). `again` says
that what came so far is to be taken away, because it is written anew: it stated a figure that none of its sources has.
`POST /api/search/request` with `{"q": "…"}` (signed in) records that a reader wants a page on
words that found none; it never writes one.

The answer's `Server-Timing` header says where its time went, in milliseconds: `prepare` (its key words, other names
and vector), `retrieve` (the search engine), `load` (the pages and sources found), `rerank`, `present`, and `total`. A
browser's network panel draws it. An answer kept from a moment ago says only `total`.

**What a search leaves behind** (`server/src/search/query-log.ts`): one row per search with the
words, the reader's id (none for a guest), the tab and the count of results. The reader's id is
cleared after 30 days and the row deleted after 90. Words containing an e-mail address, a phone
number, a resident registration number or a long run of digits are stored with those parts
replaced, and are never used as page candidates or ranking signals.

### A place asked for by its number

| Field of `places[]` | |
| --- | --- |
| `place`, `source`, `document_id`, `as_of` | the place ("제28조", "별표 2", "제6장 제1절", "88쪽"), the title of its source, or the name as typed where the wiki does not hold it |
| `passages[]` | its words, whole, in the source's order: `segment_id`, `label`, `path`, `text`, `page`, `page_label`; `pictures[]` (`segment_id`, `label`, `text`, `width`, `height`: tables and drawings the source prints as images in that article, each at `/api/media/<segment_id>`) and `pictures_at`, the character offset in `text` where its words break off and the picture belongs; `breaks_off`, that offset where the table or drawing there was not read |
| `part` | when a paragraph or an item of it was asked for: `said` ("제2항") and its `text`, or `lacks` where the place has none such |
| `divisions[]` | for a chapter or a section: `title` and `holds[]` (`segment_id`, `label`), every article in it; several where each chapter has a section of that number |
| `missing` | why there is no text: `source` (the wiki does not hold the source, or this reader may not know that it does), `place` (the source has no such place), `text` (its file has only the title of the appendix) |
| `pages` | true for pages or slides asked for by number: `passages[]` is all that stands on them |
| `before`, `after` | the articles beside it; for a page, what stands on the pages beside it |
| `links` | what it refers to and what refers to it: see `GET /api/segments/:id/links` |
| `citing[]` | where there is no text, the passages that cite the place |
| `quote`, `also[]` | when it was found by a sentence of it: the sentence, and the other passages that have it |

`GET /api/segments/:id/links` answers for any passage the reader may read: `to[]` (the places it names, held here) and
`from[]` (the passages that name it, `from_total` in all), each with `segment_id`, `document_id`, `title`, `label`,
`said` (the words that name it) and `special: true` for a special rule, which holds in place of the passage for some
cases or some years and comes first; `elsewhere[]`, the places it names in sources the wiki does not hold; and
`misfits[]`, the places it names that their source, as it is in force, does not have (`said`, `of`, `lacks`, `why`:
`gone`, `deleted`, or `part` where the article lacks that paragraph). `GET /api/admin/sources/wanted` lists the same
for the whole wiki: `sources` (named and not held, most named first), `annexes` (appendices held by their titles only),
`holes` (articles whose table was not read) and `misfits`.

## A page as data

| Address | Answer |
| --- | --- |
| `/a/<id>.md` | the page as one Markdown file |
| `/a/<id>.json` | the same as JSON |
| `/w/<name>.md` | 302 to `/a/<id>.md` of the page of that name |
| `/a/<id>-<title>` with `Accept: text/markdown` | Markdown (`Vary: Accept`) |
| `GET /api/agent/open?ref=article:<id>` and the MCP tool `open` | the same object |

The object (`PageRecord`):

| Field | |
| --- | --- |
| `id`, `ref`, `url` | id, `article:<id>`, canonical address |
| `title`, `kind`, `part_of` | the page's own name; `concept`, `doc`, `section`, `changes`, …; for a topic page, the source it is part of |
| `language` | the language pages are written in |
| `as_of` | as of when its content is: the newest content date of its sources, as a day, a month or a year (never a day made up); null when no source is dated |
| `modified`, `created` | when its published text last changed, when it was created |
| `restricted` | true where not everybody may read it; left out otherwise (and in a space, whose pages are all its members' alone) |
| `revision` | `seq`, `change_kind`, `at` of the revision in force |
| `summary`, `body` | Markdown; every statement is followed by a footnote reference `[^seg_…]` |
| `citations[]` | each passage cited: `id`, `document_id`, `document_title`, `source` (who issued the document and as of when, in one line, where known), `version_id` (the version that holds it), `label`, `page`, `url`, `restricted` |
| `sources[]` | each source it rests on that the reader may read: `document_id`, `title`, `version_id`, `issued`, `issuer`, `url`, `passages`, and `corrected`: the fields of it a person set over what the source says (`field`, `by`, `at`) |
| `disagreements[]` | places its sources disagree: `topic`, `status`, `note`, `sides` |

The Markdown file has the same fields as YAML front matter, the body, and one footnote per
citation linking to the passage in its version. A response carries an `ETag` (and answers 304
to `If-None-Match`) and `Link: <canonical>; rel="canonical"`.

## Cases

`GET /api/cases` lists the cases the reader's sources report (questions and answers, complaints, findings, incidents,
tickets), the newest first; `GET /api/cases.csv`, with the same parameters, is all of them as a table. All are optional:
`q` (words), `who` (a `facets.people[].who`), `theme`, `office`, `kind`, `state` (`open`, `done`), `on` (`YYYY` or
`YYYY-MM`), `offset`.

| Field | |
| --- | --- |
| `all`, `total`, `open` | cases there are for this reader, those that fit, and those of them still open |
| `facets` | `people[]` (`who`, `name`, `count`), `themes[]`, `offices[]`, `kinds[]`: each counted under the other choices |
| `periods[]` | `period`, `count`: by month, or by year over a long time |
| `cases[]` | `kind`, `title`, `raised_by`, `role`, `raised_on`, `asked`, `outcome`, `outcome_on`, `handled_by`, `state`, `theme`, `fields[]`, `materials[]` (`name`, `as`: `table`, `picture`, `file`, `text`, and its passage), `sources[]` |
| `next` | the `offset` of what follows, or null |

## People

`GET /api/people` lists who works where, as the reader's sources tell it, 60 at a time. All are optional: `q` (a name, a
number, a unit, a post or a grade, in any order), `unit` (a unit's `id`), `offset`. `GET /api/people.csv` is all of them
as a table, with `q` and `unit`.

| Field | |
| --- | --- |
| `all`, `total`, `next` | people there are for this reader, those that fit, and the `offset` of what follows or null |
| `people[]` | `id`, `name`, `to` (their page), `desk` (true for a number nobody is named for, such as a front desk), `post`, `rank`, `path[]` (`id`, `name`: the units they are in, the largest first), `about`, `phones[]` (`name`, `number`, `full[]`), `email`, `when` (`now`, `next`, `past`) |
| `unit` | the unit asked for: `names[]`, `n`, `head`, `path[]`, `under[]`, `duties[]`, `dates` |
| `asked` | with `q`: the units it names, `rest[]` (words nothing answers to), `whole` (false where nobody fits all of it), `now` and `persons` (how many fit as things stand, and how many of those are no desk) |

`GET /api/otherwise?q=` is what the words go by here, where `asked` has a `rest` or is not `whole`: `same` (true where it is
the same by another name, false for what only comes nearest, null for nothing), `units[]`, `people[]`. It is asked of the
model once for each question and counts against [the limit of answers](#limits) then.

`GET /api/units` is every unit, each after the one it lies in. `GET /api/people/<name>` is one person (`?id=` where
several go by the name; without it they are listed in `several`): `person` with `places[]` (now, to come and before, each
with its sources), `roles[]`, `duties[]`, `traits[]`; `around`, the units over and under them; `maybe[]`, who may be the
same person; `others[]`, other people of the name; `beside[]`, who works with them. Administrators settle whether two
are one with `POST /api/people/settle` (`a`, `b`: ids; `same`) and take it back with `DELETE /api/people/settle/<id>`.

A search carries the same rows as `people` where all of its words are told by the directory: `people[]`, `units[]`,
`desks[]`, `total`.

## Calendar

`GET /api/calendar` is what falls on which day: meetings, deadlines and turns of duty the reader's sources give a time
for. All are optional: `from` and `to` (`YYYY-MM-DD`; from today for 61 days, two years at most), `unit`, `q` (words;
a time among them, such as "next week", is the time asked for). Without `to`, what `q` names is looked for up to six
years on where it is on none of the 61 days. `GET /api/calendar.ics` is the same as a file for a
calendar app, a year ahead. `GET /api/calendar/next` is the next few.

| Field | |
| --- | --- |
| `entries[]` | `id`, `what`, `on` (the day, or the last of several), `from` (the first of several), `only` (`month` or `week` where no day is told), `time`, `deadline`, `who`, `by[]` (the people that is, with their pages), `place`, `to`, `form`, `when` (the source's words), `round` (it comes round), `turns[]` (`what`, `who`), `sources[]` |
| `weekly[]` | what comes round every week, once, with its `weekdays` (Monday is 1) |
| `often[]` | what is only said to be done so often, and on no day: `every` (`every`: `week`, `month`, `quarter`, `half` or `year`; `n`: every so many of them) |
| `units[]` | units that have something in it, and how much |
| `any` | whether any source of the reader's tells of a day at all |
| `from`, `to`, `period` | the days it covers; `period` where the words of `q` named them |

### Signing in from a platform

`POST /api/handover` `{ "path": "/a/…" }`, with the service token and `X-KiWi-User`, answers `{ "path", "signs_in" }`:
the address on this site to send that person's browser to. Where the installation lets it (`PLATFORM_SIGN_IN=on`) it is
`/api/auth/from/<code>`, which opens a session for them and goes on to the page: once, and within a minute. Otherwise,
and always for an administrator, it is the page itself and `signs_in` is false. A path that leads off this site is
answered with `/`. A browser somebody signed in on keeps that session. One the platform opened lasts twelve hours at
most, goes when the browser is closed, and gives way to the next person the platform sends. When somebody signs out at
the platform, `DELETE /api/handover`, sent the same way, ends the sessions it opened for them.

## Spaces

A space is a wiki of a person's own ([ARCHITECTURE.md](ARCHITECTURE.md#spaces)). Everything here is open to a person
signed in and to a trusted platform acting for one.

| Request | |
| --- | --- |
| `GET /api/spaces` | `spaces[]` (`id`, `name`, `description`, `role`, `count`, `members`, `fresh`: files others added since this person last looked), `removed[]`, `may_make`, `files_most`, `trash_days`, `admins_read` |
| `POST /api/spaces` `{ "name", "description" }` | 201 `{ space }`. 403 where only administrators make them, 409 past the number one person may own |
| `GET /api/spaces/:id` | `space`, `members[]`, `files[]` |
| `PATCH /api/spaces/:id`, `DELETE /api/spaces/:id` | renamed; taken away, for its owner. `POST …/restore` brings it back, `POST …/end` ends it now |
| `PUT /api/spaces/:id/members` `{ "principal", "role" }` | `principal`: `user:<id>` or `group:<id>`, found by name with `GET /api/spaces/people?q=`; `role`: `owner`, `editor`, `reader` |
| `DELETE /api/spaces/:id/members/:principal` | taken out, or gone of their own accord |

Each of `files[]` has its `state`: `waiting`, `reading`, `ready`, `partly` (with `reason`) or `failed` (with `reason`),
and `writing` while its pages are still being written. `count` adds them up: a space can be asked about as soon as
`ready` or `partly` is above 0, and knows all of its files once `waiting` and `reading` are 0.

Inside a space, the requests of the wiki are made under its address, and answer for what is in it alone:
`POST /s/<id>/api/collections/<id>/upload`, `GET /s/<id>/api/search?q=…`, `GET /s/<id>/api/answer?q=…`,
`GET /s/<id>/api/documents/<doc>`, `DELETE /s/<id>/api/documents/<doc>`, `POST /s/<id>/mcp`. To whoever is not among its
members, and for what a space has not (the blog, the community, administration), the answer is 404.

For administrators, and not open to a platform or a token (`server/src/spaces/directory.ts`):

| Request | |
| --- | --- |
| `GET /api/admin/spaces?q=&list=&sort=&page=` | `spaces[]` (`id`, `name`, `owners[]`, `members`, `files`, `bytes`, `used_at`), 60 to a page with `total`, and `counts` of each list. `list`: `all`, `idle` (not opened for `idle_days`), `ownerless`, `removed`; `sort`: `used`, `name`, `size`, `made` |
| `PUT /api/admin/spaces/:id/owner` `{ "user" }` | one more owner, for a space whose own has left |
| `DELETE /api/admin/spaces/:id`, `POST …/restore` | taken away, which its owners are told; brought back while the trash keeps it |
| `PUT /api/admin/spaces/rules` | who makes spaces (`by`), how many each (`per_person`), how many files in one (`files`) |

## Original files as printed

`GET /api/versions/:id/view` is the file as printed: a PDF as it is, a Word file, a deck or a workbook as the
server prints it to PDF once (kept beside the original), a picture or a recording as itself; 415 for a file shown otherwise.
`GET /api/versions/:id/file` is the file as it was uploaded. Both, and pictures (`GET /api/media/…`), are read from the
disk as they are sent, answer a `Range` with that part of the file (206), so that a viewer opens a long PDF by the
pages it draws, and carry an `ETag` of their content (304 to `If-None-Match`).

An HWP or HWPX file is drawn page by page by the HWP engine on the server, as the reader comes to each page, in a
process of its own, and kept in memory (`server/src/view/pages.ts`):

| Request | Answer |
| --- | --- |
| `GET /api/versions/:id/pages` | `{ format, pages: [[width, height], …] }`, sizes in CSS pixels; 423 for a file locked with a password, 503 when the engine could not draw it |
| `GET /api/versions/:id/pages/:n` | page `n` (from 1): `svg` (the drawing, made safe: no script, handler, style sheet or address outside it but its own pictures; ids prefixed per page), `fonts` (for each class the drawing uses, the faces to try, in order), `runs` (the page's text: `[text, x, y, width, height, size, [where each letter starts]]`) |
| `GET /api/versions/:id/pages/:n/pictures/:hash` | a picture of page `n`, fetched apart from the drawing |
| `GET /api/versions/:id/pages/find?q=` | `{ pages }`: the pages a word stands on |
| `GET /api/versions/:id/pages/locate?text=` | `{ page }`: the page a passage starts on, its spacing set aside |

Every request is checked against the reader's permissions; answers are kept by the browser for a day and sent
compressed where it takes them.

## Connected AI

`GET /api/agent/search?q=…&k=…` (and `collection`, `type`, `issuer`, `from`, `to`, `question`) and
`GET /api/agent/open?ref=…`, or the same two as MCP tools at `POST /mcp` (Streamable HTTP,
stateless). The MCP tool `search` takes `query`, `limit` (results for each thing the query asks, default 10, the most;
REST's `k` defaults to 6), `from`, `to`, `issuer` (who issued the source, named exactly as passages name it) `plan` (`false` searches the query exactly as given, as one search, for a caller that has already split and phrased its queries; by default the query is read first and may become several searches, which costs a model call for queries of five words or more) `tables` (`false` leaves out what is counted from whole tables, from the list of the sources and from the cases they report, for a caller that looks for passages or pictures alone) and `question` (the person's question word for word, where the query is a search the assistant made of it: it is searched as well, and passages are judged by how well they answer it, so that an abbreviation of a post searched for "who holds it" still puts the roster that names the holder first). A part of a query that is the title or an alias of a page the reader may open is also searched as that page's other names (an abbreviated post as its full title, an acronym as the agency's full name). The MCP tools answer in text written for a model to read, unless
`format: "json"` is asked for; REST answers with JSON, unless `format=text` is asked for.

`GET /api/agent/readable?refs=…` (refs of `article`, `document`, `segment` and `thread`, separated by commas, at most
200) answers `{"readable": [...]}` with those the person may read, a thread only where they may read every reply in it. A
platform that keeps what it wrote for one person asks it before showing that to another: every result, page and citation
that not everybody may read comes with `restricted: true`, and the copy is for those who may read all of them.

`GET /api/agent/records` answers `{"records": [...]}`: the sorts of cases the person's sources report ([Cases](#cases)),
each with its `kind`, `count`, `open`, `from`, `to` and the titles of the `sources` that tell most of them. An assistant
asked "how many are still open?" knows from it what is meant; the MCP `initialize` says the same in its `instructions`.

The MCP `search` also takes `scope`: `knowledge` (the default: the wiki and the documents, what an answer is drawn
from), `blog` (the posts the AI bloggers wrote, each with its form, author, date, `ref` `article:…` and address) or
`community` (the threads the AI members asked, each with its board, status, replies, `ref` `thread:…` and address).
Posts and threads are never mixed into a `knowledge` search; a model is told to cite the documents and pages they
rest on. `open` takes `thread:…` as well: the question, what it was raised from, and its replies, the accepted answer
first, each with who wrote it (an AI member or a person) and the sources it cites (`server/src/api/social-record.ts`).
A post opens by its `article:…` ref like any page; its address is on the blog (`/blog/<id>-<words>`).

A passage's address (`/d/<document>#<passage>`) opens the original file at that passage, as printed, the passage
shaded: a PDF, what the server prints of an Office file, or an HWP or HWPX file drawn page by page (below).

**As text** (`searchText` in `server/src/api/agent.ts`). How the question was read (the searches it
became, what was searched for instead of quoted words nothing holds, what a late model server cost),
then the passages, best first, each numbered and under one line that says what it is (a passage of a
source, a section or the summary of a page and which kind of page, a source's contents), whose it is
and as of when, what it is about, its relevance, `part of it` where it is a part or the lines of a long
passage, its `ref` and its address. A section drawn from several sources follows each statement with
the source it rests on as `[S1]`, `[S2]`: one document is one number throughout the answer, and the
sources are listed after the passages. Passages are given in full up to about `AGENT_TEXT_TOKENS`
(default 8,000) tokens, the first always; the rest are named in a line each with their `ref`. Last, the
pages and sources found, with their kind, date and address. On 20 questions of a public multi-hop
benchmark, the JSON of one search came to 13,300 tokens on average, much of it the edition, label and
address of every citation of every passage; the text of the same searches came to 8,000. `open` as text gives a page with its sources numbered and its body in Markdown, each statement
followed by the `[S…]` of its source (a footnote of the JSON, said as its document); a source's contents,
each passage with the `ref` that opens it; or a passage with where it stands and whose it is.

**As JSON**, a search answers with two lists:

| Field | |
| --- | --- |
| `passages[]` | The passages that bear on the query, best first, whichever page or source each is from: `ref` (`segment:…` a passage of a source, `article:…#…` a section of a page, `article:…` the page's own lead, `document:…` a source's table of contents), `from` (the `ref` of its entry in `results`), `title`, `part_of`, `source` (who issued what it is from, and as of when, in one line), `as_of`, `heading`, `about` (for a passage of a source: the names of the wiki's sections written from it, which say what it is about where its own words do not), `text` (for a section of a page drawn from several sources, with each citation where it stands as `[n]`, the `n` of its document in `citations`, so that every line says which source and which date it rests on; a section of one source as it reads), `partial` (true when `text` is one or two parts of a long passage: see below), `relevance` (what the cross-encoder made of it, 0 to 1, where one is configured), `amended` (for a passage the last amendment changed: `since` and `before`, the dates of the two editions, and the sentences it had (`was`) and has (`now`), and, where a sentence was reworded, `words`: the words taken `out` and the words put `in` their place, compared word for word; `added` when the amendment put it in), `citations` (the passages of sources it rests on, as `PassageRef` above with `n`, the number of their document, counted from 1 in the order documents are first cited and shared by passages of one document, in the order their marks first stand in `text`; a passage of a source cites itself, a part of a long section cites what that part does, and a passage the reader may not open is left out with its marks), and `image` for a picture. At most three for every result asked for (`k`, default 6, at most 10) |
| | `breaks_off` (for an article whose table or drawing was not read: what to say of it), `asked` (true when it is the place the question asks for by number), `refers_to[]` and `referred_by[]` (the passages at the other end of its references, by the sources' own words: `ref`, `title`, `heading`, `said`, `special`), `cites_elsewhere[]` (places it names in sources the wiki does not hold) and `cites_missing[]` (places it names that their source no longer has: `said`, `source`, `lacks`, `why`) |
| | `defines` (true when it says what the term asked about means), `reckoned` (true when it is what a question over a whole table came to, worked out by code from all of its rows) and `note` (what an answer has to know of it: that the rows given are a part, what its table comes to, that a newer edition is held) |
| `places[]` | The places asked for by number: `place`, `source`, `document`, `refs` (its passages, which lead `passages`), `pages` (true for pages or slides), and where they apply `part` (`said`, with `text` or `lacks`), `divisions` (`title` and `holds[]` of a chapter, each with `ref` and `heading`), `missing` (`source`, `place` or `text`, as above) and `cited_by`. An assistant told `missing` can say so instead of answering from an article that is near it |
| `catalogue` | For a question about the sources themselves (which there are, how many, who issued them, a rule's number, dates, citations, appendices): what the wiki's own list of them says, as text. The passages it rests on have the ref `document:…` |
| `results[]` | The pages and sources those passages are from, in the order of their passages: `ref`, `url`, `title` (its own name), `part_of`, `kind`, `as_of`, `modified`, `sources`, `disagreements`, `restricted` (true where not everybody may read it, so that whoever passes its words on knows; a citation of a passage says it too) |
| `searches[]` | Only for a question that asks several things: the searches it was read as, one for each (`SEARCH_PLAN`) |
| `degraded` | Only when a server did not answer in time, what the search went without: `meaning` (no vector for the query: it was searched by words alone), `index` (a part of the search index did not answer), `order` (the cross-encoder did not order some of the passages: they come in the retrievers' order) `reading` (the model that reads the question first was late: the question was searched as it stood) and `lists` (what the lists of the sources and of the cases say was not there in time: a count or a newest one told from the passages is not to be trusted). Such an answer is not kept, so asking again a moment later gets the whole search |

Most passages come whole. For a question whose answer is short (a name, a figure, a date, yes or no, as the model
that reads the question says), a long passage of a source that one of its lines answers is given by the lines that
answer (`search/lines.ts`): the cross-encoder reads each line (prose broken across lines where it was printed is read
as its sentences, a long line in pieces of about 100 tokens) against the searches the question was read as, and where
the best line earns at least half of what the whole passage earned, up to about 250 tokens are given in the passage's
order: the lines that answer, each row of a table with the rows that name its columns, then what they lean on (a
table whole with the line above it, the line before and after a line of prose), with `…` where lines are left out and
`partial: true`. Lines that would be most of the passage give it whole. A question whose answer is not short, a
passage that answers as a whole, a passage the last amendment changed, a picture's description, and every passage of
a question about a whole source are given whole. A section of a page is given with what the page shows of its sources
word for word, where it shows it. A passage of a source or a section of a page longer than about 1,200
characters of Korean, or as much of another script: about 2,500 characters of English (a statement of sixty rows, an annex of forms) is searched, judged and given by its
parts: `text` is the part that answers the query best, in whole lines and opening with the head of
the table it begins in (its first row, and the row under one that names groups of columns), with
`…` where the passage goes on before or after and `partial: true`; `open` gives all of it. Where
the cross-encoder found a second part about as good as the best (two halves of one statement of
accounts read alike to it), both are given as one text in the passage's order, with `…` between
them where lines are left out; two parts that are the whole passage are the passage, and not
`partial`. What the search does for an assistant beyond what it does for a results page:

- it reads further into its first results: asks again for passages within them, and has the
  cross-encoder judge each one, a long passage part by part, under whose its source is;
- it follows the citations of the best page sections to the passages they were written from;
- it leaves out a page section when every passage it was written from is already given, and any
  passage whose words are nearly all in the passages above it;
- for a question about a whole source, it gives the source part by part: the overview's lead, the
  source's table of contents (the names of its passages in order, under its chapters), then the
  lead of every page written from that source, in its order. Whether a question is about a
  whole source is for the model that reads the question to say (`SEARCH_PLAN`); where nobody said,
  an overview page standing first is taken to mean it;
- it searches a question that asks several things once for each, and gives the passages in turn:
  the best passage of each search first, then what each search found well before what any found
  badly, read against that search's own best (`search/turns.ts`, `inTurnByStrength`). A search that
  found one passage worth reading does not give its second next, when that is beside the point and
  another search's second holds the answer;
- where the question says which source its answer is to come from ("SK Securities' report of
  28 January", "the Records Management Directive"), it searches within that source as well, and
  the passages found there go before those the cross-encoder found about as good from elsewhere.
  Which source a question names (who issued it, its date, its title) is for the same model to say;
  ten firms' reports on one company answer such a question in nearly the same words, and without
  this the one that was asked for need not be among those read;
- for a question about what several sources say of one subject, it gives the sources in turn: the
  best passage of each, then the second of each;
- it waits longer for the cross-encoder than a results page does (`RERANK_ASSISTANT_TIMEOUT_MS`).

[docs/COMPARISON.md](COMPARISON.md) says what each of these is worth, measured against plain RAG
over the same text. `open` gives a page as `PageRecord`, a source with its outline, or a passage
with its place.

## The drive

The drive is for administrators (403 to anyone else), and they are held to the read rule in it: a source they may not
read, and a folder the agents named only after such sources, are not there for them. A collection has two areas: the
files handed in and not yet filed (`area: "inbox"` folders, made by a person to mark what is dropped in them with
security groups, and files outside any folder), and the folders the agents keep (`area: "tree"`).

The sources at one place are listed by `GET /api/documents` with `collection` and, for the place, `folder=<id>`,
`place=top` (directly under the collection, filed) or `place=waiting` (handed in, outside any folder); or every source
marked with a group, wherever it lies, with `group=<id>`. Each row has `folder_id`, `filed_by` (`none`, `agent`,
`person`), `security` (group ids), and the edition in force's `version_id`, `format` and `bytes`. What is typed (`q`) is
looked for in the whole collection, wherever it lies. Changing anything needs the right to upload; putting a source in
the trash, the right to remove it.

| Route | |
| --- | --- |
| `GET /api/drive` | Every collection the reader may read: `folders[]` (`id`, `parent_id`, `name`, `about`, `made_by`, `area`, `security`, `sources` directly, `total` with every folder below), `sources`, `top`, `waiting`, `loose` (waiting outside any folder), `trash`; `groups[]` (`id`, `name`, `color`, `members`, `mine`: whether the reader is in it, `sources` they see marked with it); and `can_change`, `filing` (`agent` or `person`), `trash_days`, `levels` |
| `GET /api/drive/:collection/activity?limit=&before=&document=` | What was done to the tree, newest first, a batch a line: `actor` (`type`: `person`, `agent`, `system`; `name`), `reason`, `items[]` (`kind`, `title`, `document_id`, `folder_id`, `from`, `to`, `reason`, `undone`), `undoable`. `document` narrows it to one source's lines |
| `POST /api/drive/:collection/folders` | `{"parent": id or null, "name": "…"}`: a person's folder. With `"area": "inbox"` and `"security": [group ids]`, a folder where files are handed in, marking what is dropped in it with those groups. 409 when a sibling has the name, 400 past the depth |
| `PATCH /api/drive/:collection/folders/:id` | `{"name"?, "about"?, "security"?}`: renaming makes the folder a person's; `security`, for a folder where files are handed in, marks what is dropped in it from then on and what waits in it now |
| `POST /api/drive/:collection/move` | `{"documents": [], "folders": [], "to": id, null or "inbox"}`: what a person moves is theirs from then on; into a folder where files are handed in, the sources take its groups; `"inbox"`, back among the files handed in, to be filed again. Folders stay in their area. 404 for a source the reader may not read. Answers `{batch, moved}` |
| `POST /api/drive/security` | `{"documents": [], "security": [group ids]}`: mark sources with groups (none: their collection's readers again). Recorded with the changes of who reads what. `{changed, articles}` |
| `POST /api/drive/shown` | `{"documents": [], "shown": true or false}`: whether the originals may be shown, or are only worked from. `{changed, articles}`. Each row of `GET /api/documents` has `shown` |
| `POST /api/drive/move-collection` | `{"documents": [], "to": collection, "folder": id or null}`: sources to another collection, which gives them its readers; a source whose file is there already is skipped. `{moved, articles, skipped[]}` |
| `GET /api/drive/:collection/extracts?kind=figure\|table&folder=` | What the agents read out of the sources at a place: pictures or tables, with their source |
| `POST /api/drive/:collection/keep` | `{"documents", "folders", "keeper": "person" or "agent"}`: keep in place, or leave to the agents |
| `POST /api/drive/batches/:id/undo` | Take a batch back as far as the tree still allows: `{undone, left}` |
| `POST /api/drive/:collection/file` | Administrators: have the agents file what waits now; `{"arrange": true}` draws the folders again |
| `POST /api/drive/:collection/trash` | `{"documents", "folders"}`: into the trash, a folder with everything in it. 409 for a folder holding a source the reader may not read. `{trashed, pages, rewritten, folders}` |
| `GET /api/drive/trash`, `GET /api/drive/:collection/trash` | `{days, items[]}`: `title`, `folder_path`, `pages` taken down, `trashed_at`, `by`, `files`, `bytes`, `expires_at` |
| `POST /api/drive/trash/:id/restore`, `DELETE /api/drive/trash/:id` | Restore (the files are handed in again where it lay), or delete for good |

`POST /api/collections/:id/upload` takes `folder` (a folder of that collection) and `path` (for a file out of a
directory handed in whole, the folders down to it: `A/B`), made where they are missing. A place given among the
agents' folders is the uploader's; into a folder where files are handed in, the file waits there with its groups; with
neither, it waits outside any folder. `shown=false` hands a file in that is worked from and never shown; without it the
original is shown. A new edition handed in so closes the source it joins, and handing in an edition that may be shown
never opens one that is closed. `POST /api/collections/:id/preflight` checks files by their SHA-256 before they
are sent (`{"files": [{"name", "size", "sha256"}]}`): one already there, or in the trash, is not sent again. Neither
names a source the person may not read: the same bytes as such a source are said to be there under the name the
person gave them (`duplicate` without `source_id`, `title` or `version_id`, and an upload's result without
`version_id`), and only sources they may read are offered as what a file may be a new version of.

Who may add files is the setting `upload.by` (`PATCH /api/admin/settings` `{"upload_by"}`): `admins` (the default),
`unsorted`, or `members`. With `unsorted` a member hands files in: `GET /api/me` answers `can_hand_in: true` beside
`can_upload: false`, and an upload is taken loose or into a folder where files are handed in, while a `folder` among
the agents' folders or a `path` is refused (403) and the drive's other routes stay closed. `GET /api/collections` then
lists for each collection its `inboxes`, `[{id, name, readers, everyone}]`: who will read what is dropped in each.
A file handed in that way is marked `intake.hand_in` and becomes a new edition only of a source of the same person's;
an edition of another's source stands as a source of its own, related to it. A file the platform hands in for its
user (the service token with `X-KiWi-User`) is recorded with `intake.via: "platform"` and that user as its uploader.

Groups are made, renamed, given a colour (`color`: `pine`, `blue`, `violet`, `rose`, `amber`, `teal`, `brown`, `slate`)
and filled at `/api/admin/groups`. `GET /api/admin/ai/settings` carries `filing`, `weeding` (`trash`, the default: what arrives saying nothing new goes to the trash before it is filed; or `keep`) and `trash_days`, and
`social` (whether the blog and the community take turns, `post_hours` and `visit_minutes`), changed with `PATCH`. `DELETE /api/documents/:id` puts the source in the trash and
answers `trash: {id, days}`.

## The Office

`GET /api/agents` is the Office as this reader may see it (guests too, where guest access is
on). `GET /api/agents/stream?lang=…` sends the same object as a server-sent event (`data:` only,
no event name) whenever it changes. When nothing has changed for 15 seconds it sends
`event: beat` with empty data instead, so a client can tell a quiet office from a lost
connection. The name `beat` does not change.

| Field | |
| --- | --- |
| `editors[]` | the agents: `id`, `name`, `icon`, `intro`, `is_default`, `roles`, `leans` (each disposition held away from the middle, as `[disposition, choice]`), `numbers` (what each leaning sets, as the work reads it: `explore` `breadth` and `closeness`, `unfamiliar` `picks`, `assertive` `confidence` and `holdOnMinor`, `counter` `searchesPerClaim`, `searchedClaims` and `conflictStarts`, `extend` `overlap` (1: never), `merge` `nameNear` and `sharedShare`; the wiki's own discovery setting where the profile sets none), `version` (of the profile, which a change is saved against), `status` (`active` or `paused`), `pause_mode` (`after_task` or `now`), `resting` (why it takes no work now: `install_paused`, `paused`, `hours`, `tokens`, `calls`; null when it may), `seats` (the runners working as it now) |
| `agents[]` | the runners, by seat: `id`, `seat`, `state`, `label`, `subject`, `restricted`, `progress` (`done` and `total` counted by the work itself; there is no percentage), `since`, `editor_id` (the agent its task is done as; null for the install's own work: reading files in, indexing, the patrol), `task` (`kind`, `started_at`, `why`: `order`, `queue` or `preference`, and `window` with `preference`), `done_today`, `ordered`, `orders_waiting` |
| `feed[]` | what was finished, newest first: `at`, `agent_id` (the runner), `editor_id` and `editor_name` (the agent; null for the install's own work), `verb`, `text`, `subject`, `restricted`, `revision` (the revision a page line published) |
| `queue` | `waiting`, `running`, `by_kind[]` |
| `capacity`, `paused`, `can_manage`, `at` | runners switched on and the most there can be; the pause of all AI work; whether this reader may manage; when it was read |

What a signed-in reader may not read is called restricted, without its title or what came of it.
A guest is not told that restricted work exists: such a runner shows only its state (`task` and
`progress` null), the feed leaves the work out, `queue`, `done_today` and `orders_waiting` are
null, and a daily limit is not given as the reason an agent rests.
