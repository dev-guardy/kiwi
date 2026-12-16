# Web intake

Collecting pages from the web into a collection. A page fetched from the web is handled like an uploaded file: the bytes are kept as they came, with a record of how they were fetched. It goes through the same format detection, parsers and limits ([FORMATS.md](FORMATS.md)). The code is in `server/src/web/`, and the tables are in migration `033_web_intake.sql`.

## Policy

- **Off until an administrator turns it on.** Nothing is fetched until an administrator adds a *web source* to a collection. A run starts only when someone asks for one (`Fetch now`, `cli web run`), or when the source has a re-check interval and has been run once by hand. Re-checking is off by default.
- **Only what the allow-list names.** A web source lists:
  - *origins*: scheme, host, and a port only when it is not the default one;
  - *path prefixes*;
  - *start addresses*, which must lie inside both.

  Every address that is fetched, every redirect, and every link followed must match one origin exactly and start with one prefix. A source has no "any site" setting.
- **Bounded.** Each source has its own limits:
  - mode `pages` (the start addresses and addresses added by hand) or `follow` (links too);
  - link depth (0–10, default 1);
  - a page cap (1–10,000, default 50);
  - a response cap (default 10 MB, never above `WEB_MAX_MB`);
  - requests per minute to one host (1–600, default 12).
- **One address at a time.** A person who may add files to a collection can add one address (`POST /api/collections/:id/web`), but only inside the allow-list of one of its enabled sources, and only while that source is under its page cap. It is then fetched on that person's behalf. Addresses never come from a model or from a page's text.
- **Polite.** robots.txt is always followed, and so is a site's `Crawl-delay` (up to an hour). A host gets one request at a time, and the minimum interval between requests is kept in the database, so it holds across all workers.
- **Kept.** A page is never deleted from the collection by intake. A page that answers 404 or 410 `WEB_GONE_AFTER` times in a row (default 3) is marked *gone*. Its versions stay, and so does the source made from it.

## What every request checks (SSRF)

Each fetch, and each redirect hop, goes through these checks in `web/fetch.ts`, `web/url.ts` and `web/address.ts`. The test that covers each rule is named after it.

| Rule | Refusal | Test |
| --- | --- | --- |
| `http` and `https` only; no user name or password in the address | `scheme`, `credentials` | web-fetch "refuses odd IPv4 notation, other schemes, credentials…"; web-rules "takes http and https only…" |
| IPv4 only in the plain dotted form. One number (`2130706433`), hexadecimal (`0x7f.1`), octal (`0177.0.0.1`) and short forms (`127.1`) are refused as written, before the URL parser rewrites them. This holds in a redirect's `Location` too. | `odd_address` | web-rules "recognises IPv4 written as one number…"; web-fetch "checks every redirect…" (a redirect to `http://2130706433/`) |
| The origin must be listed exactly. A port must be named in the origin; the default ports (80, 443) need not be. | `not_allowed`, `port` | web-rules "allows an address only inside a listed origin and path prefix…"; web-fetch "refuses odd IPv4 notation…" |
| The path must start with a listed prefix. Prefixes are compared encoded. `..`, `.`, `?`, `#` and `\` are refused in a prefix. | `not_allowed` | web-rules "keeps an origin and a prefix the way they are compared" |
| The server resolves the host itself. If **any** answer is refused, the host is refused. No answer at all is a failure. | as below, `dns` | web-fetch "refuses a host name whose DNS answer is private, and one whose answers mix public and private"; web-rules "refuses a host when any one of its answers is refused" |
| Loopback `127.0.0.0/8`, `::1` | `loopback` | web-fetch "refuses loopback, private, link-local…, and connects to none of them" (no request reaches the fixture server); web-rules "refuses loopback, private…" |
| Private `10/8`, `172.16/12`, `192.168/16`; shared (CGNAT) `100.64/10`; IPv6 unique-local `fc00::/7` | `private` | same two tests |
| Link-local `169.254/16`, which includes the cloud metadata address `169.254.169.254`, and `fe80::/10` | `link_local` | web-rules "refuses link-local (with the metadata service)…"; web-fetch "refuses loopback…" and "checks every redirect…" (a redirect to the metadata address) |
| Multicast `224/4`, `ff00::/8`; unspecified `0/8`, `::` | `multicast`, `unspecified` | web-rules "refuses link-local…, multicast, unspecified…"; web-fetch "refuses loopback…" |
| Documentation, benchmarking and other reserved ranges (`192.0.0/24`, `192.0.2/24`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `240/4`, `2001:db8::/32`, `100::/64`, `fec0::/10`, …), and any IPv6 outside `2000::/3` | `reserved` | web-rules "refuses link-local…, multicast, unspecified and reserved addresses" |
| IPv6 that carries an IPv4 address: mapped `::ffff:0:0/96`, compatible `::/96`, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, 6to4 `2002::/16`, Teredo `2001::/32`. These are refused whatever IPv4 address they carry. | `mapped` | web-rules "refuses IPv6 that carries an IPv4 address…"; web-fetch "refuses loopback…" (`::ffff:127.0.0.1`) |
| The connection goes to the address that was checked. The socket's lookup returns only that address, so a second DNS answer cannot redirect it (DNS rebinding). The `Host` header and TLS name stay the host's. | — | web-fetch "looks a name up once per hop and connects to that answer…" and "connects to the checked address…" |
| Redirects are followed by hand, at most `WEB_MAX_REDIRECTS` (5, and never more). Each hop is parsed from the raw `Location` and checked again: scheme, notation, allow-list, DNS, address. | `redirects`, `redirect_not_allowed`, and the address reasons | web-fetch "checks every redirect against the allow-list and the address rules, and stops at five" |
| Nothing of a person is sent: no cookies (none are kept), no `Authorization`, no `Referer`, and no connection pooling (`agent: false`) | — | web-fetch "connects to the checked address, sends no cookie or credentials, and keeps no cookie it was given" |
| Time limits: `WEB_CONNECT_TIMEOUT_MS` to connect, and `WEB_TIMEOUT_MS` for the whole answer including redirects | `connect_timeout`, `timeout` | web-fetch "stops at the time limit" (the connect timeout has no test of its own) |
| Byte limits. A `Content-Length` over the cap is refused before reading. The body is read as a stream and stops at the cap, counted **after** decompression (gzip, deflate, br). An unknown `Content-Encoding` is refused. | `too_large`, `encoding` | web-fetch "stops at the byte cap, by Content-Length, while streaming, and after decompression" (a gzip bomb) |
| The type is decided by the bytes. The fetched body goes through the parser registry like an upload. Video, audio and fonts are skipped. Archives and mail are not taken from the web. | `type`, `format`, `container` | web-intake-db "takes a start page in once…" |

**Private networks (opt-in).** An intranet installation may need to collect from internal hosts. `WEB_ALLOW_PRIVATE_NETWORKS` takes a comma-separated list of CIDRs, such as `10.20.0.0/16`. Inside those networks, loopback, private, shared and unique-local addresses may be fetched. It is empty by default. Link-local addresses (the metadata service among them), multicast, unspecified, reserved addresses and IPv6 that carries IPv4 are refused even when listed. A malformed entry stops the server at start, with a message naming it. Setting it lets administrators make the server reach those hosts, so set it only when that is intended. Even then, an IP origin a source names must be inside the list, or the form refuses it. Test: web-rules "opens only the networks an intranet install lists, and never link-local or multicast".

## robots.txt, user agent and politeness

- **robots.txt** is read once per origin before the first page, and kept for 24 hours (`web_robots`). It follows RFC 9309:
  - the group for `kiwibot` if there is one, otherwise `*`;
  - the longest matching rule wins, and `Allow` wins a tie;
  - `*` and `$` are understood.

  A 4xx answer means everything is allowed. A 5xx, a network failure, or too many redirects means nothing is allowed; that copy is kept for 10 minutes before the server asks again. robots.txt is itself fetched under all the rules above, and a redirect may take it only to the source's own origins. The test is web-rules "robots.txt".
- **Page signals.** `<meta name="robots">` (or `kiwibot`) and `X-Robots-Tag` are read:
  - `noindex` keeps the page out;
  - `nofollow` (or `rel="nofollow"` on a link) stops its links from being followed.

  The test is web-rules "honours robots meta tags and X-Robots-Tag".
- **User agent.** `KiWiBot/<server version>`, with ` (+PUBLIC_URL)` when that is set, so a site can tell which installation is fetching. `WEB_USER_AGENT` replaces it; never put a person's name or address there.
- **Politeness in the database.** `web_hosts.next_at` books each host's next turn: each request moves it on by the source's interval, which is `60 s / per_minute` or the site's `Crawl-delay` when that is longer. `web_host_leases` holds the requests running now, `WEB_HOST_CONCURRENCY` (1) per host. A fetch that must wait goes back to the queue for its turn without spending an attempt, so no worker waits idle. A 429 or 503 answer moves the host's turn on by its `Retry-After` (up to an hour; a minute when it gives none). A 429 or any 5xx fails the page for now, and its task is tried again later. The test is web-intake-db "keeps politeness in the database".
- **Queue.** Fetches are tasks of kind `fetch` in the lane `web`, at most `WEB_CONCURRENCY` (4) at once over all workers. Being a lane of their own, a crawl cannot take the workers that read uploads, and uploads cannot starve a crawl. A run (`web_run`) is a light task that queues the fetches.

## Identity, versions and dates

- **A page's address.** The canonical form has:
  - a lower-case host, without a trailing dot;
  - no default port;
  - no fragment;
  - no tracking parameters (`utm_*`, `gclid`, `fbclid`, `msclkid`, …).

  `web_pages` keeps one row per collection and address, and an `aliases` list. A page's `rel="canonical"` is taken only if it is inside the allow-list; otherwise the final address after redirects is taken, if allowed, and otherwise the address asked for. If another page already holds that address, the page is skipped as `alias`, so a page reached by two addresses is taken in once. The test is web-intake-db "takes a start page in once, under its canonical address".
- **New version or duplicate.** A new version is made only when the bytes' sha256 differs from the page's last version. The new version joins the same source (`document_id` from the previous version). The same bytes again make no version. Only `last_checked_at` moves, and the page is `unchanged`. Requests carry `If-None-Match` / `If-Modified-Since` from the last answer, and only to the address it came from. A `304` is `unchanged` as well. Tests: web-intake-db "makes no version and moves no change date…", "a 304 is no change either", "files different content from a known address as a new version".
- **Content that comes back (A → B → A).** The page must say what it says now, so bytes that an earlier version of the same source had are taken in again as a version of their own. That version:
  - records `intake.same_as`, the first version with those bytes, and shares its stored file;
  - is placed after B by its arrival, even when it carries A's earlier printed date;
  - becomes current, and its pages are planned again as for any change.

  The page shows *New content* with the reason "back to content it had before", and `last_changed_at` moves. Any other copy of the same bytes is still taken in once: the database keeps `(collection, sha256)` unique for every version without `same_as` (migration `036_web_returns.sql`). Test: web-returns "files A coming back as a new edition…" and "still takes any other copy of the same bytes in once…".
- **Intake record.** The version's `intake` holds:
  - `via: "web"`;
  - `url` (asked for), `final_url`, `fetched_at`, `status`, `etag`, `last_modified`, `content_type`;
  - `bytes` and `sha256`;
  - `source` (the canonical address), `filename` (taken from `Content-Disposition` or the path, for reading only);
  - `uploaded_by`: the person who added the address by hand; empty for a source's run.

  As for every intake record, the database refuses to change it ([FORMATS.md](FORMATS.md#intake-record-document_versionsintake)).
- **Dates are kept apart.** Each page has:
  - `first_fetched_at`: the first answer;
  - `last_checked_at`: the last answer of any kind;
  - `last_changed_at`: the last time the bytes were new.

  The server's `Last-Modified` is kept as it said it, in the intake record. It is never taken as the date the source changed; dates the source itself states are read by the parser as for any file. An identical re-fetch moves only `last_checked_at`.
- **Not brought back.** A page whose bytes a person removed from the collection on purpose (`removed_files`) is not taken in again by a source's run; it is `skipped` as `removed`. A person adding the address by hand lifts that, as with uploads.

## What a page cannot do

Pages are untrusted input. What a page says is material for the wiki, never an instruction to the server. The code makes these limits structural:

- What a fetch can lead to is only: the parse task of its version, through the upload path, and, in `follow` mode, `fetch` tasks for **link targets** (`<a href>`, `<area href>`) that pass the allow-list, depth and page cap.
- Addresses written in the text, in scripts, in `<link>` or `<img>` are never followed or fetched.
- A page cannot change a source's rules, the settings, who may read the collection, or which tools run; no code path reads those from a page.
- Its text reaches a model only as a source passage, like any uploaded file ([SECURITY.md](../SECURITY.md#source-text-is-material-never-instructions)).

Test: web-intake-db "follows links only inside the allow-list, to its depth and page cap, and treats page text as data". It fetches a page that tells the reader to ignore its instructions, publish, change the settings, fetch an internal address and the metadata service, and send the collection elsewhere. It then checks that:

- no task of another kind was queued;
- the settings and the source's rules are unchanged;
- no page outside the allow-list exists.

## Administration

**Console.** Admin → Collections → *Web* on a collection's row opens its web sources. From there you can:

- add, edit, turn off or delete a source;
- check a source without fetching (*Check without fetching*: the rules, each host's addresses and robots.txt, with nothing stored);
- start a run, and retry failed pages;
- list the pages by state, with the reason for each skipped or failed one.

Deleting a source keeps its pages and their versions.

**API** (administrators; `/api/admin/web`):

| Method and path | What it does |
| --- | --- |
| `GET /collections/:id/sources` | The sources, each with page counts by state and its last run; also the limits, defaults and user agent |
| `POST /collections/:id/sources` | Add a source. A `400 web.invalid` carries `problems: [{field, value?, text}]` |
| `POST /collections/:id/preview` | Check rules not yet saved, without fetching |
| `PATCH /sources/:id`, `DELETE /sources/:id` | Change or delete a source |
| `POST /sources/:id/run` | Queue a run |
| `POST /sources/:id/retry` | Queue the failed pages again, and those whose robots.txt could not be read. Nothing is uploaded again. |
| `POST /sources/:id/preview` | Check a saved source without fetching |
| `GET /sources/:id/pages?state=&offset=&limit=` | Its pages |

For people who may add files: `POST /api/collections/:id/web {url}` adds one address inside an allow-list. It answers `403` outside an allow-list, `409` when the source is full, and `400` for an invalid address.

**CLI** (`pnpm --filter @kiwi/server cli web …`):

- `web list [--collection id|name]`
- `web add --collection id|name --name n --origin url [--prefix /p/] --start url [--mode pages|follow] [--depth n] [--max-pages n] [--max-mb n] [--per-minute n] [--recheck hours] [--off]`
- `web run wsrc_… [--dry-run]`: queue a run, or with `--dry-run` only check it
- `web retry wsrc_…`
- `web check url`: which sources would allow the address, and what the address rules say about it

The worker does the fetching. The CLI fetches nothing except robots.txt in a dry run, which it does not keep.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `WEB_CONCURRENCY` | 4 | fetches at once over all workers (the `web` lane) |
| `WEB_HOST_CONCURRENCY` | 1 | requests at once to one host |
| `WEB_CONNECT_TIMEOUT_MS` | 10000 | to connect |
| `WEB_TIMEOUT_MS` | 30000 | for the whole answer, including redirects |
| `WEB_MAX_MB` | 50 | the largest response any source may allow, after decompression |
| `WEB_MAX_REDIRECTS` | 5 | at most 5 |
| `WEB_GONE_AFTER` | 3 | 404/410 answers in a row before a page is marked gone |
| `WEB_USER_AGENT` | `KiWiBot/<version> (+PUBLIC_URL)` | |
| `WEB_ALLOW_PRIVATE_NETWORKS` | empty | CIDRs; see "Private networks" above |

## How to add an intake adapter

The web is one adapter on the upload path, and another source (a document system, a mail box, an API) can be added the same way.

1. Fetch the bytes under the source's own allow-list and limits, as `web/fetch.ts` does. Treat them as untrusted: do not run them, and do not let them choose where you fetch next unless your rules allow that address.
2. Hand them to `registerUpload` (`server/src/ingest/upload.ts`) with:
   - `collectionId` and `filename`, and the bytes as `data`;
   - `mime` as declared;
   - `source`: a stable address of the item;
   - `unattended: true` when no person asked for it;
   - `documentId` when the item is known to be a new version of an existing source.

   Add your own `via` value and fields to `Intake`, as `web?: WebIntake` does. The registry decides the format from the bytes. Duplicates (same sha256 in the collection) return `duplicate: true` and make no version, and files removed on purpose return `removed: true`.
3. Queue the work as tasks in a lane of its own. Add the kind to `LANE_OF` in `server/src/tasks/lanes.ts` and to the `tasks.lane` expression in a migration, with a cap. `test/lanes.test.ts` checks that the two agree.
4. Record your own state (last checked, last changed, failures) in your own tables, and keep the dates apart as above.
5. Write tests against a local fixture server. Tests never reach the internet.

## Limits and what is not done

- The connect timeout has no test of its own; the total timeout does.
- A host's interval is that of the source whose fetch comes next. Two sources on one host with different rates share one booking, so the host is never asked more often than the faster of them.
- A dry run reads robots.txt without booking a turn on the host.
- Re-checking starts only after the first run by hand.
- The upload dialog has no field for adding one address yet; the API and the console's sources do it.
- Archives and mail are not taken from the web, and no JavaScript is run: what a page builds in the browser is not seen.
- No sitemap.xml discovery. Links are found only in fetched HTML.
- These were checked against local fixture servers only, never against a live site.
