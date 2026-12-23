# Changelog

What changed for the people who use and run KiWi, newest first, in the form of
[Keep a Changelog](https://keepachangelog.com). Versions follow [semantic versioning](https://semver.org);
how releases are made is in [docs/RELEASING.md](docs/RELEASING.md).

## Unreleased

Nothing has been released yet; the first release will be 0.1.0. What it will contain, and how far
each part goes, is in [docs/STATUS.md](docs/STATUS.md).

### Changed

- What stands in a source is found by its place. An article, paragraph, appendix or chapter asked for by number is shown
  whole above the results and given first to a connected assistant, however the source's name is typed. Of 185 real
  articles, those asked for by the source's name and the number come first 98.9% of the time where 92.4% did; asked as
  a question, 98.4% where 16.2% did. A sentence pasted out of a source finds the passage it is from (97.9% of 243,
  6.2% before), and a source and a row of one of its tables the table (95.0% of 160, 64.4% before).
- Sources are connected by what they say of one another: what an article refers to, what refers to it, the special rule
  that holds in its place, the sources named and not held, and citations of articles that are not there now
  (Admin → Relations).
- Tables that acts from the national law database print as pictures are read and shown where they stand in their
  article. They were left out before without a word: read such files again (`cli reparse`) to bring them in.
  An article whose table is still missing says so, and is listed in Admin → Relations.
- A regulation of two articles is cut at its articles like any other, and a list of a law's articles printed before the
  law is no longer taken for the law itself.
- Searches answer sooner: the middle one in 143 ms where it took 205, one in twenty in more than 229 where it was 360,
  and an assistant's deep search in 513 where it took 656 (on the same machine, one wiki, nothing remembered). The words
  of a page are marked only for the pages shown, and while the reranker reads; the reranker reads a fifth less and
  orders results as well or a little better (first result right for 79.0% of 632 queries, 77.8% before).
  `RERANK_TOP_N` is now 30 by default.
- A name typed with a slip, or by its initial consonants, is offered as it is typed: for every such query of the test
  set, where it was 73% of them. Suggestions stay while the next letter is typed instead of going and coming back.
- A review by another agent takes out what is wrong and leaves the rest. A sentence the reviewer finds no support for
  goes to the verifier, and stays where its words are found, or is put right instead of taken out. In whole reviews
  of real proposals with faults planted in them, 92% of the faults were found and put right (82% before) and 1.2% of
  the sound sentences were taken out (6.7% before). A reviewer that says a sentence contradicts the passage it cites
  is listened to: a duty turned into its opposite, or a changed number, went through unseen.
- Pages turn in one piece. The search field and the logo travel between the first page and the bar, and a title pressed
  in a list becomes the title of the page it opens. Menus and cards grow from what opened them, buttons give under the
  pointer, and a second citation's card is there at once. All of it is off for a reader who asked for less movement
  (docs/DESIGN.md, Motion).
- A wiki page's head is three lines where it was six; a result says where it is from in one line where it took two; the
  search field stands over the results it found. The written answer is a plain panel, and its words come up as they are
  written.
- Pages are written sooner and for less with a hosted model. What a page's calls begin with alike, its sources, is read
  once ahead of them, and the calls after it are charged a fifth for it; its lines are checked in smaller parts, all at
  once. The same twelve pages took 42 seconds where they took 66 (the middle one), and cost 11% less. How many calls
  and tasks go on at a time follows the provider where nobody set it: 24 and 12 through OpenRouter, 8 and 6 otherwise.
- Reading stays quick as the wiki grows. Every read was timed on a wiki of 2,000 sources and 28,000 pages
  (`server/bench`), and the ones that went through a whole table no longer do: the wiki's front page answers in 7 ms
  where it took 300 to 670, and is 5 KB where it was 430 to 670 (it sends its sources a page at a time,
  `GET /api/wiki/sources`); a source's page in 13 to 50 ms where it took 140 to 190; the blog's figures in 2 where they
  took 120. A page asks the database for what it shows in three rounds rather than thirty. Migration 052 adds the
  indexes.
- A search asks for its key words, its other names and its vector side by side, and says where its time went
  (`Server-Timing`). What people type is no longer kept in the database as vectors. Its answer is half the size.
- A first visit fetches less. The words of the console, the drive, the review and the editor are a file of their own,
  fetched with those screens (`scripts/check-words.mjs` keeps the two apart, and finds words nothing shows: 167 were taken
  out); a source's overview page no longer fetches every passage of the source to list its pages, nor counts as the
  source opened; a small picture is re-encoded from a hundred bytes to each pixel across, where only one of 120 KB was.
- A source's page is drawn before the viewer of its file is here, which is fetched for the kind of file it is; a PDF no
  longer brings the faces HWP files are drawn in, nor an HWP file the PDF library.
- Files and pictures are sent as they are read from the disk, in parts where a viewer asks for a part, and not again
  to a browser that has them.
- The pages listed as leading to a page are the ones most linked to, and sixty of those the reader may read; sixty of
  all were taken first, and a reader of few groups could be shown almost none.
- A question's ending is no longer marked as a match in a result's text ("되나" marked every "되").
- A statement of the API that runs longer than a minute is ended (`DATABASE_STATEMENT_TIMEOUT_MS`), and a search
  engine that does not answer is waited for 15 seconds.
- HWP and HWPX files are read with what their text boxes hold (and groups of them, a table in a box kept a table),
  their footnotes after the paragraph that calls them and their endnotes at the end; a notice laid out inside a text
  box was read as empty, and an exam's answers in its endnotes were lost. HWP 3.0 files are read by the same engine,
  without LibreOffice. A password-protected HWP file is reported as encrypted. On 543 real HWP and HWPX files, the
  share of their printed lines the reading has went from 94% to 98%. An equation in a paragraph is read where it
  stands, as a formula is typed ("(a+b)/c"); and a paragraph with more than six objects in it (equations, then a
  table) no longer loses the objects after the sixth.
- Charts in Word documents and workbooks are read as the tables of the numbers they draw, where they stand, as a
  slide's were. A Word document's headers and footers are kept once, ahead of its text. A worksheet's text boxes, the
  notes on its cells and its pictures are read after its rows.
- `server/bench/formats.ts` measures, file by file and format by format, how much of what a file says the reading
  keeps, against a reading of the same file made another way (bench/README.md).
- A citation a writer narrows to a part of its passage ("[S6:1]", "[S2②]", "[S1 서문]") is read as the passage it
  names; it was left in the text as written, so a post or an answer showed the writer's own numbering. Migration 051
  takes such leftovers out of what agents already wrote.

- Results the reranker judged to answer a query hardly at all (a tenth as well as the best or less), beside results it
  judged to answer it, are folded at the end of the results page under "Less relevant results (n)". A query that
  shares one word with a book's index no longer shows the index among the answers. Where nothing answers well, nothing
  is folded; the API marks such results `weak`.
- A picture read for its text (a screenshot, a photographed notice, a scanned page) is drawn for the vision model by
  the height of its lines of text, with its blank margin cut away, and read in bands when that makes it too large
  for the model's window, whatever its proportions. A screenshot of a wide window was drawn by its shorter side and
  read with words dropped or written out in Latin letters; drawn this way the same model reads it as written. A picture
  of a screen is copied for what it shows, without the screen's buttons, counts ("2 comments") and side boxes, and a
  raised note number is written apart (`[1,2]`) instead of being run into the word before it. Readings of such
  pictures made before are made again when their files are read again (`cli reparse`).
- Note numbers in a source's text ("…이다[1,2]", "[12]" after a sentence of a printed encyclopedia page, a Markdown
  note's mark) are set small and raised where the source shows the text, as the original set them.
- Search has tabs for what people look for: all, wiki, blog, community, images and files. A file opens as the file
  itself, at the page the result or a citation points to, with the passage shaded and the words searched for marked,
  in the app's own viewer (Word files, decks and workbooks are printed to PDF for it). Readers no longer see how a
  source was read (its extracted text, structure, versions, processing); administrators do.
- Pages are laid out by what they are. A wiki entry keeps the encyclopedia's layout; a blog post opens on a headline,
  what it is about, who wrote it and how long it takes, a picture of its subject, and ends with what to read next.
- Agents are personalities, not job titles. A new installation starts with nine; any of them writes and reviews
  pages, posts on the blog and answers in the community, in the order its leanings prefer, each in a voice of its own.
  Pages are signed with the agent that wrote them.
- The drive is the administrators'. Each collection has its unsorted files, where files are handed in loose or into a
  security folder, and the folders the agents keep. A security folder marks what is dropped in it with security
  groups (several at once, each with its colour); only members of a source's groups find it and read what is written
  from it, administrators included, and an assistant asking through MCP asks as the person. Groups get a colour in
  Admin → Groups. Files are checked by their fingerprint before they are sent, the agents' filing can be turned off,
  sources can be moved to another collection, and what was read out of the sources at a place (figures, tables) is
  shown by folder. The drive shows icons or a list, and a box drawn over items selects them.
- The sources page is now a drive. Each collection's sources are kept in folders, shown as a tree beside what lies
  at the place open; files and whole folders are dropped onto the page or onto a folder to upload them there, and
  folders and sources are selected, dragged, moved, renamed and put in the trash like a desktop's files, with a menu
  on a right click and the keyboard (arrows, Space, Enter, F2, Delete). Uploading has moved from its own page into
  the drive.
- The agents keep the folders in order. What is handed in without a folder waits in the inbox until the agents have
  read it and filed it; when new material no longer fits the folders there are (another owner's rules arrive, a
  folder fills up), they draw the tree again. They never rename, move or take away what a person made or placed,
  make no folder for one source or for "other" material, and give a reason for every source they file. Everything
  done to the folders, by a person or an agent, is in the drive's activity with its reason, and can be taken back.
- Removing a source puts it in the trash. What was written from it is taken down at once; the source and its files
  stay for 30 days and can be restored, which reads it again and writes it up anew. A source's page says where it
  lies in the folders.

- A change the agents could not settle between themselves no longer waits for ever. When a review by another
  agent does not pass, the statements still in dispute are left out, the verified rest is published, and the
  history says "published by policy" with how many statements were left out. Pages, collections or a wiki set
  to `Review first`, locked pages and sections, and agents that may only propose wait for a person as before.
  Set **Admin → AI editing → Unsettled changes** to `A person` (`ai.publish.unsettled`) to keep the old
  behaviour. A page is no longer drafted again while its first draft waits.
- Search results give each source one place: its best result, with its other matching pages as links under it,
  instead of a column of one report's sections. A result shows a sentence rather than a row of a table's
  figures, and a chart with no caption is described by what it shows, not by the letters on its axes. Pages
  written across sources say what they are above their title ("Across sources › Comparison").
- The home page opens on the pages written across sources (comparisons, outlooks over time, briefings,
  explainers), newest first, where there are any.
- The editors no longer decide on the same page twice while its first draft is being written, and an organising
  agent joins pages across sources that were made twice (`cli twins --pages` lists them). A comparison of
  several authors' values has a layout of its own, a row to an author; a table cell no source fills is a dash;
  and a row that sets sources side by side is cited to the passages that hold its values instead of being
  dropped by the verifier.
- Three more kinds of page across sources: a briefing on what newly arrived sources say about a subject, an
  explainer that answers one question from several sources, and a roundup that guides through the sources on
  a subject.

- Search opens with the query above a single reading column of results. On wide screens an AI
  summary or a matching concept can sit beside them. Completions support Hangul composition,
  keyboard navigation and click selection. Dragging across controls cancels accidental clicks.
- Reading, history, comparison, review, upload, editing and the management console share a consistent
  layout, keyboard focus and feedback. The kiwi appears on search, source and save events, with
  still artwork for reduced motion.
- Set `DEFAULT_LOCALE` to `en` or `ko` for the whole interface. Existing language preferences in
  browsers are ignored. `CONTENT_LANG` still controls the language of generated content.
- A writer no longer describes its own work in a page: a passage's caution or its label ("S2 조각은 표가 깨져 …")
  is never copied in, and a sentence that does so is dropped before the page is published. The search answer keeps
  forecasts from different publishers or dates apart rather than joining them into one trend, and is written in
  the wiki's plain style.
- The Office grows with the team in a continuous room. Scroll or drag to explore, or select an agent
  in the list to locate it. Its details take the place of the activity feed while selected. Each kiwi
  moves between its desk and its seat in the lounge according to its work. Only the visible area is drawn.
- An agent's leanings are drawn as scales: each leaning between its two poles, the usual choice marked, and beside
  it the number the choice sets in the work (the confidence a new page needs, the searches for counter-evidence per
  claim, how much two topics must overlap), with a nine-mark signature of how far the agent leans from usual. The
  Office's card and the console's editor share them. Administrators change an agent's name, introduction, kinds of
  work and leanings on the Office's card, with the numbers following the draft, and add an agent from the Office; it
  takes its desk at once. An agent made from a preset whose introduction nobody changed takes the preset's current
  words, recorded in its history.
- The admin console follows the same design: every place has one heading pattern, filters as tabs with counts,
  tables that scroll inside their own box with the header kept, one action per row and the rest in a menu, and
  settings as rows. The AI's topic decisions name pages and sources rather than the labels the model worked with,
  give one sentence on why, and keep the full reasoning a click away. Lists that refresh themselves pause while the
  window is hidden and ask less often.
- A number in the search answer shows, in place, the source it stands for and the opening of what was read, with
  the way there; on a phone the pictures that answer a query come after the first results rather than above them.
- Interface text says what a thing is and what happens, not how the software works inside or how it used to:
  messages about reading a file, an assistant's tools and the guide for crawlers are in the interface's plain voice.
- The list of sources gives one fact per column (the title with its publisher, the date and which date it is, the
  collection, how many pages cite it), narrows by collection and kind at its side, and finds a source by its title,
  publisher or number.
- Recent changes lists pages and sources together, narrowed by what changed (pages, sources) and by who (people,
  AI). A run of AI changes or an upload that touches three or more pages or sources is one line, opened into its
  changes; every line is when, what, the change in a few words, who, and one action. Comparing two revisions of a
  page or two versions of a source sets them side by side (one column on a phone), aligns sections and then
  sentences, paints only the words, numbers and citations that changed, folds what did not, and says when a sentence's
  number changed, its source was dropped, updated or added, or it moved.
- Pages published before a writer's notes on its own work were caught are stored again without them, once, by the
  patrol: a revision in the page's history in the system's name, with the same sources. A note that only says a line
  combines its sources ("(위키 정리: [S1], [S2]의 내용을 종합함)") gives way to its citations, there and in what a
  writer publishes from now on. A person's words are never touched: a page a person saved last is left alone, and so
  are the lines a person wrote and locked sections; a person's edit is saved as written.
- A page or source changed several times is one line on the first page, at its latest change. A passage of a page's
  own document is quoted in its box alone, not under a line that repeats its name, and a passage that is only a
  heading is neither asked of the writer nor quoted; a search excerpt no longer starts with a section's name twice.
- The interface's Korean no longer speaks in "~합니다": labels are nouns, notices and errors short phrases
  ("결과 없음", "불러오지 못함"), and explanations plain sentences. English sentences that only narrated or repeated a
  label were cut.
- What an assistant's search gives of a long passage depends on the answer asked for. The model that reads the question
  says whether the answer is short (`brief`: a name, a figure, a date, yes or no); only then is a long passage given by
  the lines of it that answer, and any other question has its passages whole. The lines come with what they lean on:
  the line before and after each, a table whole where it fits, with the line above it that says what it is. Lines are
  cut by tokens rather than by 400 characters, which in Korean was all the room a passage's lines had, and the items
  of a Korean report (lines opening with ※, □, ㅇ and the like, ending with no full stop) stand apart. On the Korean
  benchmark KiWi answers 80.7% right where it answered 76.0%, first of the thirteen ways; on MultiHop-RAG every place
  of the answer is in the context for 44.4% of the questions, against 43.8% ([docs/COMPARISON.md](docs/COMPARISON.md)).
- A question searched as several things has its passages in the order of the question as a whole: the best passage of
  each search first, and every other one where the cross-encoder puts it for the question as asked, not in the turn
  of the search that found it. On the questions the planner split, 3 points more right answers on the Korean set and
  on UltraDomain alike.
- What a page shows of its sources word for word (`{{원문:…}}`) is indexed, searched and given with the page, as a
  reader sees it there. Before, the index left it out, and of the Korean benchmark's 650 pages, 391 lost 1,411 passages
  from what search gave of them, most of them the pictures their numbers are read from. `cli reindex` brings an index
  up to date.
- The project is named KiWi, and was called AIWiki before. Everything that carried the old name
  carries the new one: the packages (`kiwi`, `@kiwi/server`, `@kiwi/web`), the images (`kiwi-server`,
  `kiwi-web`, `kiwi-postgres`, `kiwi-opensearch`) and the command in them (`kiwi`), the settings
  (`KIWI_SERVICE_TOKEN`, `KIWI_ADMIN_PASSWORD`, `KIWI_VERSION`), the defaults of `DATABASE_URL` and
  `INDEX_PREFIX`, the session cookie, the header an assistant names its user by (`X-KiWi-User`), the crawler's
  name (`KiWiBot`), the formats of an export and of an agent's profile, and the browser's saved settings. An
  installation made under the old name keeps its database and indexes by setting `DATABASE_URL` and
  `INDEX_PREFIX` to them.

### Added

- A new installation starts with `docker compose up -d` and nothing else. No `.env` is needed: the first page makes the
  administrator (where `KIWI_ADMIN_PASSWORD` is empty), and **Admin → Overview** leads through what comes next.
- Models are chosen in the console (**Admin → Models**): OpenRouter, OpenAI, Ollama or any OpenAI-compatible server. The
  page lists what the service offers, tries each model before it is used (that it answers in JSON, that its vectors have
  the index's length, that it sees a picture, that its context window is long enough), and says in words what is wrong.
  A model named in `.env` stays the operator's and is shown as such. The keys are kept in the database and never sent
  to a browser.
- The context window of a model is read from its server (OpenRouter, vLLM, Ollama, LM Studio, llama.cpp) and what is
  sent is fitted to it. Ollama's default window of 4,096 tokens cut pages off without a word; it is now refused with
  the setting that widens it.
- Finished wikis to look round before any model is connected: one in English from five NIST publications, one in Korean
  from the demo corpus. **Admin → Overview → Load the sample**, or `kiwi cli sample load <en|ko>`; cleared as easily.
- People connect their own assistants (Claude Code, Codex, Cursor, VS Code, Gemini CLI, any MCP client) under **My
  account**: a token of their own, with the lines to paste. It reads what its owner may read, changes nothing, and is
  taken back in one click. `PERSONAL_TOKENS=off` turns this off. Migration 053.
- People change their own password, under **My account**. Their other sessions end.
- A release builds the images for x86-64 and arm64 and publishes them to `ghcr.io/dev-guardy` (`release.yml`).

- Search reads what is asked about apart from how it is asked. The morphological analyzer's parts of speech say which
  words of a query those are (nouns, numbers, words in other scripts); pronouns, adverbs, verbs, endings and particles
  are left to the meaning search and the cross-encoder, which still see the question whole. A name or a title is found
  however it is spaced in the source or in the query (a name broken over two lines of a table cell read from a PDF, a
  question typed without spaces). A part of a source asked for by the source's title and the part's key or heading
  (a clause by its number) comes first. On the development wiki, 441 queries for people and posts found the answer
  first for 85% before and 94% after (96% and 100% among the first six); 280 queries for sections and clauses, 66%
  and 96% first. **Upgrade:** the index has a new view of each text field; run `cli reindex --drop`.
- What arrives saying nothing new goes to the trash before it is filed, with the reason in the drive's activity: a
  file every word of which a source already here says (to readers who may all read that one), or a small file the
  agents are sure holds nothing to look up, such as a test file or a personal photo. A new edition, a correction,
  anything a person placed or took back out of the trash stays. Admin → AI work → what says nothing new turns it off.
- Members can be let hand files in without arranging the drive: Admin → Settings → who may upload files offers
  "Signed-in users, to Unsorted only" (`upload.by: unsorted`) beside administrators only and everyone. Their files wait
  among the unsorted files, loose or in a security folder, and the agents file them; they find the upload page in
  their account menu. A file handed in that way never becomes a new edition of a source another person brought: it
  stands on its own, related to it. `GET /api/me` says `can_hand_in`, and `GET /api/collections` lists where files
  can be handed in and who will read them. A file the platform hands in for its user is marked as come that way.
- A query that names something by one of its names is searched under its other names too: an abbreviated post as its
  full title, the words of the roster that answers it, and an agency's acronym as its full name. The names are
  those of pages the reader may open (titles, former titles, aliases), and the cross-encoder is told them.
- The MCP tool `search` (and `GET /api/agent/search`) takes `question`: the person's question word for word, where
  the query is one an assistant made of it in its own words. It is searched as well, and passages are judged by how
  well they answer it. An assistant had searched a question about who holds a post as the post and "its duties and
  powers", and the answer, who holds it, was not among what it was given.
- KiWi is licensed under the Apache License, Version 2.0 (`LICENSE`, `NOTICE`). The server and web images carry
  both files and the OCI label `org.opencontainers.image.licenses`.
- Formatting and lint for the whole repository with Biome (`pnpm lint`, `pnpm format`), and a check for unused
  files, exports and dependencies with knip (`pnpm knip`); CI runs both. Lines are now at most 120 columns.
- The chat and vision models run on OpenRouter, on vLLM or on any other OpenAI-compatible server, and each is told
  what the OpenAI request has no field for in its own terms: `LLM_PROVIDER` and `VISION_PROVIDER` (`openrouter`,
  `vllm`, `openai`; empty: OpenRouter at openrouter.ai, a plain OpenAI-compatible server elsewhere) and
  `LLM_REASONING` (`off` by default), sent as OpenRouter's `reasoning`, as vLLM's
  `chat_template_kwargs.enable_thinking` or as OpenAI's `reasoning_effort`. `LLM_EXTRA_BODY` and the new
  `VISION_EXTRA_BODY` are added last. `cli check` names the provider of each model, and says to set `vllm` for a
  server that reports itself as vLLM. An unknown provider or level stops the process at start.
- PDF tables printed without ruling lines, as most tables of an analyst's report are, are read as tables where a
  layout service is set (`LAYOUT_BASE_URL`: Docling Serve, the new `layout` service of `compose.models.yaml`). The
  service says where each table of a page is and where its cells are, and nothing else; the cells are filled with
  the PDF's own text, every piece of it once, and a note under a table stays text. A chart or diagram the model sees
  as a picture, where nothing drawn on the page named one, becomes a picture for the vision model to read, its words
  (axis, legend) kept with it. What the service said of a file is kept by the file's checksum, so every reading of the
  file agrees, and while it is away a file read again uses the layout kept last. On 11 of the development PDFs (353
  pages), the rows read as rows of a table rose from 2,093 to 4,029, the rows of figures left outside any table fell
  from 1,295 to 107, 247 charts and diagrams became pictures to read, and no character went missing; on the 64 PDFs of
  the Korean benchmark (1,450 pages, most tables ruled), table rows rose from 2,027 to 3,121 and rows outside any table
  fell from 254 to 58, with none missing either. The extraction
  record names the service and counts the tables it found (`tables_by_layout`) and the pages it did not read
  (`pages_without_layout`); the processing tab of a source says so. Read the PDFs already taken in again after
  switching it on: `cli reparse --all`.
- Export: everything a person may read, as one ZIP of Markdown pages (the same as each page's `/a/<id>.md`),
  a manifest and, for administrators, the original files (`GET /api/export`, `cli export`; `EXPORT_MAX_MB`).
- **Export pages (ZIP)** in the account menu: what was an address to know (`/api/export`) is one click for
  anyone signed in.
- `cli check`: whether the database, the search engine and every configured model and service answer,
  without printing any secret.
- `scripts/backup.sh` and `scripts/restore.sh`, with checksums, refusals that change nothing, and a
  documented restore drill ([docs/BACKUP.md](docs/BACKUP.md)).
- Continuous integration: typecheck, unit tests with PostgreSQL, the end-to-end pipeline with OpenSearch,
  the web build, image builds, a licence list check and a publication check.
- `scripts/check-publish.mjs`: no source material, stored data, secret or personal address in the repository;
  data published on purpose (the demo sample) is listed in the script and checked on every run.
- `scripts/third-party.mjs` and [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md): the licences of what is shipped.
- Documents for running and joining the project: [docs/STATUS.md](docs/STATUS.md),
  [docs/GLOSSARY.md](docs/GLOSSARY.md), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md),
  [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [docs/RELEASING.md](docs/RELEASING.md), issue and pull request templates.
- Agents are editor profiles, each with its roles (writing, reviewing, looking for new topics, organising
  concepts), leanings, scope of sources, limits, working hours and a memory of what people turned down. A new
  installation has one, “General editing”; administrators add more from presets and try them on sample
  material (Admin → Agents). Runners, the seats of the worker processes, are counted apart and add no agent.
- Review before publishing: an agent's change can wait as a proposal with its diff, reasons, claims and
  evidence, to be approved in part or turned down with a reason the agents keep. A page can be closed to AI
  edits, a section of it locked so that an agent's change there waits as a proposal, and all AI work paused.
- Discovery: agents look across the sources in their scope for topics no single source covers, decide with
  their evidence whether each becomes a page, extends one or waits, and list every decision and its reason in
  Admin → AI editing.
- Folding topic pages into their source's overview, answered per source in Admin → AI editing: which of a
  source's topic pages a new plan would not make, and why; an administrator folds them all or leaves them all,
  and the overview is written again once. Agents never take a page down themselves.
- Source profiles (kind, issuer, dates, what a source applies to, how it is written), every field correctable
  by people, and relations between sources (duplicate, new edition, next in a series, same subject,
  correction, withdrawal, replacement, translation); an uncertain relation waits for a person.
- Web intake: per collection, web addresses fetched within an allow-list and robots.txt, off by default
  ([docs/WEB-INTAKE.md](docs/WEB-INTAKE.md)).
- Search narrowed by issuer, beside collection, kind of source and date.
- Editing by people: an unsaved draft survives a closed tab, a save made over a newer revision is merged three
  ways, and a revert asks for its reason, which the agents keep.
- `/login`: the sign-in form at an address of its own.
- `cli eval rag`: KiWi compared with plain RAG on the documents of an installation. Questions of ten kinds
  (a fact, the same in everyday words, a table value, two places of one document, two documents, a whole
  document, what several documents say of one subject, what an amendment changed, what stands now, and what
  the documents do not answer) are written from the documents themselves and checked: a question another
  document answers differently is dropped, and one meant to have no answer is read against far more of the
  documents than any arm reads. The same model answers each from six kinds of context (chunks by embedding, by
  hybrid search with a cross-encoder, the same with compound questions planned, KiWi's passages, KiWi as an
  assistant gets it, and the right places handed over with no search, which is the ceiling) within one token
  budget; answers are graded one by one, and arms are compared question by question with bootstrap intervals
  ([docs/COMPARISON.md](docs/COMPARISON.md), with the results on the development corpus).
- `cli eval rag import`: questions people wrote, from a table (a question and its answer in each row, and where
  known the file and page the answer stands on, and groups of the table's own), run through the same comparison.
- `cli eval rag run --arms all`: the comparison against the other ways retrieval-augmented generation is done,
  each as hybrid retrieval with a cross-encoder and one thing changed: semantic chunking, parent-document
  retrieval (small-to-big), sentence-window retrieval, contextual retrieval, HyDE, multi-query retrieval
  (RAG-Fusion) and RAPTOR; and plain RAG given what KiWi's search learns from reading the question: query
  decomposition, and a self-querying retriever that searches within the documents the question names. What a model writes for them (a line for every chunk, a summary for every cluster)
  is kept on disk, and an index built from the same documents is kept between runs.
- `cli eval rag run --external name=file.json`: any other system in the same comparison. The context it found
  for each question is read from a file, cut to the same budget, answered from and graded like the rest;
  `cli eval rag export` writes the documents and the questions out for such a system to read.
- `cli eval rag evidence`: the half of a run that needs no model to answer and none to judge (what each arm
  finds, and whether the answer's place is in it), in minutes. `--carry dir` runs some arms again and carries
  the others over from an earlier run; `cli eval rag relocate` brings a question file up to documents read
  again; `cli eval rag figures` draws a report as pictures for a light and a dark page.
- `cli eval rag import questions.json`: a list of questions in place of a table, for what a row cannot say: an
  answer that rests on several documents (each with the sentence that counts), set answers to choose among
  (graded without a judge: the option chosen is the right one or it is not), and questions meant to have no
  answer. `scripts/benchmarks/prepare.py` writes such lists, and the files to ingest, from public benchmark
  datasets (MultiHop-RAG, QuALITY, UltraDomain), and `scripts/benchmarks/ingest.sh` puts them in.
- `cli ingest --collection name [--readers all|members|login,…]` puts files into a collection of that name,
  made if there is none, and `cli user add <login>` adds a person: what the administrator's pages do, for a
  script that sets an installation up. Making a collection this way is recorded among the access changes.
- `cli eval rag run --no-holds` leaves out the judge's reading of each context (as many model calls again as
  the answers took; the place of the answer in the context is counted without a model either way), and
  `--at-once n` takes more questions in hand where the model servers have room.
- The comparison says how crowded each question is (how many documents hold a passage the cross-encoder takes
  for an answer) and counts right answers by it: what an index grows by, and what a retriever has to tell
  apart to stay right as it grows.
- An assistant's search says which source a question names ("SK Securities' report of 28 January", "the
  Records Management Directive"): that source is searched on its own as well, and its passages go before those
  found as good from elsewhere. Ten reports on one company answer such a question in nearly the same words.
- A passage of a source is indexed, judged and given with the names of the wiki's sections written from it
  (`about`), which say what it is about where its own words do not: a statement of accounts deep in a report
  on a dozen companies names none of them.
- `pnpm demo` builds a wiki from a self-written sample corpus within a cost cap, and `pnpm demo:eval` scores it
  ([docs/DEMO.md](docs/DEMO.md)).
- Coverage: how much of each source the published pages carry (of its lines, table rows and figures, and how much
  only by quoting a passage whole) is measured for every source and kept up as pages and editions change; the
  patrol repairs the sources carried least, in quiet time and within the day's budget, and publishes a page written
  again for it only if it carries more (`compile/coverage.ts`, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#coverage)).
  `cli coverage` reports it by collection, with the sources carried least and the trend by day; **Admin → Overview**
  shows the share carried and lists the sources still under the target after two repairs, and **Admin → Usage** has
  a **Carried** column and a view of the sources under the target (`COVERAGE_TARGET`, `PATROL_COVER_PER_ROUND`).
- A source is planned again when its plan cannot carry it (`cli coverage --replan`, or the coverage duty): each block
  of the new plan keeps the page it shares most with, so pages keep their addresses, histories and links; a page
  divided answers to its old name too.
- The audit finds a citation standing where a word of the sentence should be (`cite.as_word`).
- A comparison of sources is said in words ("Taken together, the two reports …"), never as a note of citations such
  as "(Synthesis of [S3] and [S5])", which read "(Synthesis of and )" once the marks were taken out for search.
- `EMBEDDING_BASE_URL` and `RERANK_BASE_URL` may name several servers of one model, comma-separated; requests go to
  them in turn.
- The MCP tools answer in text written for a model to read (`format: "json"` for the data as before; `format=text` on
  `GET /api/agent/search`): each passage numbered under one line that says what it is, whose and of when, how well it
  answers, its ref and its address; the statements of a section drawn from several sources marked with their sources as
  `[S1]`, one number to a document throughout the answer; passages in full up to `AGENT_TEXT_TOKENS` (8,000), the rest
  named in a line each with the ref that opens it. `open` gives a page with its sources numbered and each statement
  followed by its source, a source's contents with a ref for every passage, or a passage under where it stands. On 20
  questions of MultiHop-RAG one search came to 8,000 tokens where its JSON came to 13,300.
- `cli eval rag run --arms wiki-agent,rag-agent`: a model that searches for itself, as an assistant does over MCP, with
  KiWi's tools or with plain RAG done well as its search (hybrid search with a cross-encoder, a question that asks
  several things searched once for each) and the text around a chunk to open; the same model, instructions, rules for
  the answer and number of calls (three) for both. Asked for by name: `--arms all` does not include them.

### Changed

- `cli eval` measures search with the questions stored with the pages unless `--queries <file>` adds questions people
  wrote; the file format is described in `server/src/eval/queries.ts`. The hand-written questions and the baselines
  that came with the repository were about documents that are not in it, and are no longer included.
- The documentation is in English, with `README.ko.md` as the one document in Korean; the Korean copies of the
  other documents were removed. The interface stays in English and Korean.
- A PDF page read in columns counts a table on one side as lines of that side, and does not draw the band between the
  columns through a table; the usual spacing of its lines counts the rows of its tables. A report's sidebar of figures
  in tables is read before the text beside it, and two statements side by side one after the other.
- The words drawn inside a chart (its axes, its legend) stay with the picture when a caption beside it names it: they
  were dropped for the caption. They are joined as lines of text are ("200,000", not "200,0 00"), and the vision
  model is given them with the caption.
- A question searched once for each thing it asks takes turns by what each search found well: the best passage of
  each search first, then what each found well before what any found badly, each passage read against its own search's
  best. A search that found one passage worth reading had given its second next, an article on another man's trial,
  in the place of a passage another search had found for the same answer. Plain RAG with the same reading of the
  question takes turns the same way in the comparison.
- A long passage of a source that one of its lines answers is given by the lines that answer (prose broken across
  lines where it was printed read as its sentences, not as halves of them), up to about 250 tokens in its own order, a table's rows with the rows that name its columns, `…` where lines are left out (`partial`); one that
  answers as a whole is given whole. With the change above, all the places of the answer were in the 3,000 tokens given
  for 44.2% of the answerable questions of MultiHop-RAG, where they had been for 35.6%. Not on every set: on the
  Korean PDFs read with the layout service, the lines leave out part of the answer for 52 of 300 questions, against 30
  with passages given whole ([docs/STATUS.md](docs/STATUS.md)).
- The model that reads a question leaves out of each search who reported the fact it looks for: that goes in `named`,
  and in the search's words it found whatever else that reporter wrote.
- A question that asks who or what one thing is, and says it by facts different reports gave, is searched once for
  each fact. Asked one thing, the model had searched one in six such questions of MultiHop-RAG whole, and the places of
  their answers were in what was given 50% of the time, where those of the questions it split were 64%. Read so, nine
  in ten are searched by their facts, and the questions of the other benchmarks are not split more often than before.
- An assistant's search where nothing came near enough in meaning to count keeps its word matches for the cross-encoder
  to judge: the searches a model makes of a question's parts are vaguer than people's words, and one in seventy of those
  of MultiHop-RAG had come back with nothing ("individual who recruited a colleague from Jane Street…", sixty word
  matches thrown away with the article that says so). A results page for people is as before.
- The MCP tool `search` asks for ten results for each thing a question asks unless told otherwise (it was six): its
  text gives in full only what fits, and names the rest in a line each.
- A source a question names by who wrote it and what it is called is looked for by its title alone where no source
  bears both: a story asked about as `"Diamonds in the Rough" by John Pastier` is held under its title and nobody's
  name, and the search had gone to another story with the same words. Every question of QuALITY names its story so.
  The self-querying baseline of the comparison does the same.
- The passages of the source a question names go first among what its search found, unless they are beside the point
  (judged under a quarter of the best): a question that sets one paper's article beside another's ("does the Verge
  suggest this, while TechCrunch's articles imply that?") asks about the articles it names, and they may read as less
  of an answer to the search than another paper's account of the same matter. Only those within 0.1 of the best had
  gone first: on MultiHop-RAG the passage of the paper asked about stood at 0.43 against another paper's 0.85, and was
  left out of what was given. A page across sources is the named source's only in the sections that cite it: its
  section on what another paper reported had gone first as the named paper's. The self-querying baseline of the
  comparison puts the named source first the same way.
- An assistant is told, line by line, which source each statement of a page rests on: a section of a page drawn from
  several sources comes with each citation where it stands as `[n]`, the number of its document, and each citation
  names who issued its document and as of when (`source`). A page on a company built from five reports could not
  otherwise be read for what one of them reported, or which came first. A section of one source comes as it reads, its
  citations all under one number: numbered by passage, the 1,679 sections of the UltraDomain pages were 7.7% longer
  than their text, and by document 3.7%, the room an answer has in a context. The MCP tool says how to read them.
- A section of a page across sources is searched, embedded and narrowed by the issuers of the passages it cites, not
  by those of every source of its page: a search narrowed to one paper finds the sections that say what that paper
  reported, and leaves out those that say what others did.
- A question that describes one thing by facts different sources reported is searched once for each fact, each with
  its own reporter named; searched whole, it was given the first reporter's articles and not the second's.
- A section of a page written from one passage that was found as well is given as that passage, in its place. An
  article's overview and the article's own passage had stood side by side in 29% of what was given for questions
  that need several articles.
- A page on one subject across sources takes from each source what it says of that subject when its gaps are filled,
  and an added line goes under the section it is about: a witness's story had stood on the page of another man. A line
  added there that names nothing of the subject is left out, and a source the page could say nothing of the subject
  from is listed under **Related sources** with whose it is and of when, not printed whole under the page.
- Every sentence of a page names who or what it is about; a pronoun stands only for what its own sentence or the
  subject of the sentence before names, and the verifier puts right a line whose subject could be read as someone
  else. A line is read alone in search results and by assistants: a page said "She was first changed into a vapour"
  after a sentence about a witch, meaning her mother, and an assistant given it answered that the sources do not say.
- What one page carries is set (`PAGE_CARRY_TOKENS`, 4,000 tokens of passages), and the rule for pages follows it.
  A source that fits one page is its overview alone, which carries every block of it, whatever the planner wanted.
  A longer source is carried by topic pages within that budget; its overview carries the source's abstract, purpose
  and conclusions in brief and the short blocks between pages, and says of each page what that part of the source
  says. Before, an overview held up to 9,800 tokens of passages and gave each part a sentence or two: of 785 public
  benchmark sources, 778 were their overview alone, and an overview kept a tenth of a source of 9,000 tokens.
- An overview owes every line of the passages it holds, as a topic page owes its own, and what a page leaves out is
  asked for a second time when the first request brought some of it in.
- A block planned longer than one and a half pages is divided by a model into the parts a reader looks up
  separately, each titled by what it covers, rather than into numbered runs of passages.
- A block the overview cannot carry becomes a page of its own, a block of pictures after every block of text,
  instead of being spread over the neighbouring pages, which are about something else.
- What a source's memo or its planner marks as about the source itself is written on no page, so the mark is
  confirmed passage by passage before it stands (`compile/aside.ts`). A seventh of a public Korean set had been
  marked so, the claims of a judgment and a paper's introduction among it.
- The writers are told that a citation is a mark after what it supports, never a word of the sentence, and that two
  passages of one document are no difference between sources.
- Showing a passage whole never stands in for writing it: it is for wording that is itself the point (a clause, a
  definition, a table best read as set, a picture). A passage of prose a writer showed whole is taken out and owed like
  any passage left out; what the page still does not say is shown under it as left out. On 64 Korean sources a third of
  what topic pages carried had been shown so, and none of it was in what search reads of a page.

- The words of the interface and the documentation follow [docs/GLOSSARY.md](docs/GLOSSARY.md): sources,
  versions, passages, pages, revisions. A source is no longer called a document.
- Amendment marks are the reader's choice, off by default.
- A new plan gives a short source its overview only, and no page of its own to what is about the source itself
  (notices, contacts, its history) or rests only on tables whose numbers were not read reliably. Pages made
  before stay until an administrator folds them.
- Looking for new topics follows the agent's scope, like reviewing and organising.
- Citation marks after a sentence stand behind the full stop, in number order, once for a run of sentences on
  the same sources; a numeral never starts a line alone.
- Recent changes name the agents that took part (people first) and group the rewrites of one upkeep run.
- The admin console is grouped as an administrator looks for things (people and access, sources, editing,
  agents and work, operations), and its overview puts what needs attention first, then the service's state,
  recent AI changes and cost. Usage counts each kind of use apart and adds none of them up; a click on a search
  result is not a use. A task opens to its inputs, result and cost. Changes to settings and to who may read what
  are listed with who made them, and uncertain relations between sources wait in a list of their own
  (Admin → Relations to confirm).
- The Office draws one person for every runner at work. An agent working at three runners is three people in
  the room, each coming in with a piece of work and leaving when it is done; a click on any of them selects
  the agent. Runners with nothing to do are not drawn.
- A page's list of sources names the source before the place in it ("Rules · Article 20 (Replies)"). A page
  drawn from one source names only the place, because the page itself names the source.
- A passage is cited as its source, the heading it falls under and its pages ("Report · Outlook (pp. 3–5)"),
  everywhere a passage is named: the source list, the card over a citation, a figure's source, the exports.
  A slide without a title is named by its own most prominent text, not "Slide 4".
- An assistant's search (`/api/agent/search`, the MCP tool `search`) answers with one list of passages, best
  first, whichever page or source each is from (`passages[]`, each with `from`, `title`, `source`, `as_of`,
  `relevance` and its citations), and then those pages and sources (`results[]`). It gave results each with three
  passages of its own, which put the second passage of the first result before the best passage of the next. To
  make the list the search now reads further into its first results and has the cross-encoder judge each
  passage; shows every passage under who issued its source and as of when; follows the citations of the best
  page sections to the passages they were written from; leaves out a section whose passages are all given; gives
  a source part by part (its overview's lead and the lead of each of its pages) where the question is about the
  whole of it; tells of a passage what the last amendment changed in it (`amended`); gives a page's lead as a
  passage; and searches a question that asks several things once for each (`SEARCH_PLAN`, on by default: one short
  call to the answering model). The answer above the wiki's own search results is written from the same passages.
- A long passage is searched, judged and given by its parts. One passage in ten is long (a statement of sixty
  rows, an annex of forms, a section with a long table) and those hold a third of all the text: whole, such a
  passage had one vector for everything in it, was judged by its opening, and filled an assistant's context with
  rows nobody asked for, so that three of them left no room for the passage that held the rest of the answer.
  It is now indexed as runs of whole lines of about 1,200 characters, each opening with the head row of the table
  it begins in; a result gives the passage once, by the part that answers best (`partial: true`, with `…` where
  it goes on), and `open` gives all of it. A part of a page's section is given with the passages that part
  cites, and a page of amendments is searched change by change. Run `cli reindex` once to cut the passages of an
  existing index.
- An assistant is not given the same thing twice: a passage whose words are nearly all in the passages above it
  (a clause, the section that restates it, the overview that copies the section) is left out.
- A question about a whole source ("what does this instruction lay down?") is answered by the source's overview,
  its table of contents (the names of its passages in order, under its chapters; `document:<id>`) and the lead
  of each page written from it. Whether a question asks for that is said by the model that reads it, in the
  same call that plans its searches, whichever page comes first in the results.
- A question about what several sources say of one subject ("how do the brokers see next year's profit?") is
  given its sources in turn: the best passage of each, then the second of each. The same call says whether a
  question is of that kind. Before, the best five passages could all be one firm's.
- A passage the last amendment changed is judged with what it said before, as it is given: to a question about
  what changed, that is what the passage says.
- An assistant's search waits longer for the cross-encoder than a results page does
  (`RERANK_ASSISTANT_TIMEOUT_MS`, 6 seconds by default, against `RERANK_TIMEOUT_MS`): on a loaded machine one
  such search in eight had gone on without it, and handed over passages in an order nobody had judged.
- A passage the last amendment changed says which words went and which stand in their place, where a sentence
  was reworded and not replaced (`amended.words`: of a definition of sixty words with four changed, the four),
  the two editions compared word for word by letters and digits; a renumbered item or heading is not named. The writers of a page of amendments and the editor that amends
  a page are given the same list under each amended clause and say what changed from it: reading two long
  clauses against each other, a model called "added" what had stood there all along and missed what was. Pages
  of amendments are written again as they are next refreshed; `cli rewrite <top_…>` does one now.
- A model server that does not answer is left alone for two seconds at first, twice as long each time it is
  found still down (half a minute at most), and asked again at once when a call answers in time. It was left
  alone for half a minute from the start, so two late answers in a row cost every search of the next half
  minute its ranking. A list of results made without a model server that was late (no vector for the query, so
  that it was searched by words alone, or no order from the cross-encoder) is no longer kept for two minutes for
  the next asker, and an assistant's search says what it went without (`degraded`: `meaning`, `order`, or `reading`
  when the model did not read the question in time).
- A question the model reads as being about a whole source is given the source part by part only when the
  cross-encoder bears it out: it must find the overview about as good an answer as the best passage. The model
  said "whole" of questions about one matter in a source ("what are this service's main features?"), and the
  overview and the leads of its pages then took the room of the passage that held the answer.
- Deciding on pages across sources, the editors are told that several authors' own values for one item of one
  thing (an estimate for the same period, a target price, the deadline or quorum of the same procedure) are the
  subject of a comparison page: candidates of exactly that kind had been held "because each estimate is its
  author's own". Candidates held before are asked again.
- `cli eval rag`: the reference of a question about what several sources say holds every source that answers
  it, not the few it was written from (the others are found by a search far wider than any arm's and read one
  by one), and each of its points is checked against the text it was taken from; `--tries` writes more
  candidates for a kind few of which pass. A search that comes back in an order the cross-encoder did not
  judge is asked again, in every arm alike, and the report says how often.
- A source's overview says of every page written from the source what that page is about, in a line or two with
  a link, in the source's order: its writer is shown a passage of each page and owes each a mention. Before, it
  was shown the source's parts without a word of which pages there were, and the overview of a ninety-page
  report could have three paragraphs and no way to any of its eleven pages. Overviews are written again as
  their sources are next touched; `cli rewrite <top_…>` does one now.
- A passage reads as its source set it: list items hang at their depth, a chart is set apart with its name, its
  figures and the figures written on it, speaker notes stand apart, units and sources under a table are in small
  print, figures in a table line up on the right, and rows of figures printed without rules (a financial
  statement) are set as a table. A heading spaced out to fill its line ("제 1 장 총 칙") is shown closed up.
- A source's text keeps prose to a reading width while a wide table takes the width of the page, two statements
  side by side are parted by a rule, and the list of its contents names each heading once, where it starts.

### Fixed

- The titles of recent changes stand on one edge, whether a line is one change or many, and a result's "and 5 more" is
  never cut off with the names before it.
- One review in eleven was thrown away whole, because its answer ran longer than its room, and one malformed remark
  let a proposal pass with none looked at. The first is asked again in halves; the second costs that remark only.
- A new edition of a long document is planned. Where its passages go was asked in one question whose answer did not fit,
  three times over, and one edition in three was left without a plan; it is asked eighty passages at a time.
- A correction broken off at a quotation mark (the model closed its own string) no longer stands for the sentence.
- Opening a page from a link, its contents list and facts no longer jump when the app takes over: the page the server
  sends is the one the app draws, with the source's effective date, kind of revision, format and pages.
- With no model connected, the drive says that what arrives waits for one, instead of "The agents are filing", and
  the mark beside Sources counts only work that can go on; both turned for ever in an installation without a model.
  They say as much while the agents are paused or the budget is spent. The mark asks for its number alone
  (`GET /api/pipeline/reading`), where it asked for the state of 200 files every eight seconds.
- A file with no printed form (Markdown, plain text, CSV, a letter, a web page) opens as its text for administrators, as
  it did for readers; they were told that it could not be shown.
- A PDF opens in the app served by the web image. The script that reads PDFs was sent under a type no browser runs
  (nginx has none for `.mjs`), and every PDF, and every file printed to one, said that it could not be opened.
- A scanned page compressed as fax (CCITT), JBIG2 or JPEG 2000 is drawn and read. The decoders of these were not given
  to the PDF library, which then draws the page blank and reports nothing: the reader saw an empty sheet, and so did the
  vision model. Scans read before are read again with `cli reparse`.
- A search while the search engine is down or its index is being made again says so (503, or `degraded: index`) where it
  answered "no results"; an empty answer is no longer kept for the next person who asks.
- An index that is lost is made again from the database by itself.
- On a disk that is nearly full by percentage but has tens of gigabytes left, OpenSearch no longer refuses to write: its
  limits are in gigabytes (`OPENSEARCH_DISK_LOW`, `_HIGH`, `_FLOOD`).
- A model going round in circles is stopped once it does, not at its token limit, whatever it was asked: a loop of line
  breaks and one of any words are both told, in every reply that is JSON. It is asked once more, less predictably; a
  picture's reading made before the loop is kept. On a development wiki some hundred replies a week had been paid for to
  the last token and thrown away, a minute or two each. A streamed reply that breaks off is asked for again; it was
  taken as whole.
- The first page, the wiki's front and the blog's figures follow a change at once on a small wiki: how long an answer is
  kept goes by what it cost to work out. A new installation showed "No sources yet" for minutes after its first source.
- The posts and threads beside a search's results are those about what was asked. "What is a …?" found, and marked,
  every post with an "is" and an "a" in it.
- An English wiki shows its own words where a picture or a quotation is searched, quoted, edited or read by an assistant:
  the marks these are stored with are Korean, and showed. Quotations found by search follow with `cli reindex`.
- The line under a post's title is no longer the title said again.
- A list a page lost the cited items of is not left with only its shortest one: an item let stand without a citation goes
  with the others of its list.
- A sentence cited before its full stop and again after it is cited once.
- The words read in a picture keep their lines, where a model wrote its line breaks out as `\n`.
- An address that names no board says the page is not there, not that the board is empty.
- A proposal's page says which passage is shown whole where one is; it left the place empty and the passage's name in
  asterisks, and counted that name as a claim without a source.
- The reasons in the drive's activity name the folders and sources they are about. They said "F6" and "N25", the numbers
  the librarian's model was shown them under.
- A source and its passage are named once where they have one name ("Parking near docks Parking near docks (p. 1)").
- The upload page no longer shows sources as being planned once the record of their planning is gone, or when they came
  with a sample wiki. Every kind of work waiting there is named.

- A picture asked for at a width the server makes (now 320, 480 and 760 pixels) is sent re-encoded when it is heavy,
  however near that width it is: a screenshot kept as a large PNG was sent whole. Cards and the citation popup asked
  for 480 pixels, a width the server did not make, and were sent the original. The blog's first view, on a slow
  device, waited 7.8 s for its largest picture.
- An administrator's bar shows the drive's place from the first frame, from what the browser last saw, instead of
  putting it in when the account is known and moving every place after it.
- A web page, an e-book chapter or a mail whose head declares its encoding after a long script or style is read in
  that encoding: a Russian page in windows-1251, declared past its fifth kilobyte, was read as Korean CP949.
- A blog post brought up to date is no longer given a revision whose only change is a line saying the source changed
  and the post agreed with it: what a post says unchanged makes no revision and no note to its readers.
- A date's day or a number's last digits after a period or a comma ("('72. 7.14)", "(1,234)") is no longer shown as a
  raised note number with its parenthesis gone; a note after a sentence's period ("…따른다.3)") still is.
- A word set with its letters spread across a line or a cell to fill its width ("목      차", "검 사 항 목",
  "당 직 근 무 일 지") is read as the word, so it is found and shown as one; a line of a form's fields ("년 월 일" among
  others) is left as it is.
- A blog post its blogger looked at again and left as it was is no longer handed back to them every ten minutes: the
  reasons it was due are answered once it has been weighed, and the patrol sees a post's own work waiting. One post
  of a development wiki had been weighed 64 times in two days.
- A model reply stuck on one mark (a verifier copying a table of contents' leader dots) is stopped after 500 of them
  instead of running to its token limit.
- A long question (a paragraph pasted into search, an agent's question) is no longer refused by the search engine for
  having too many clauses: it is asked for as a phrase only when it is as short as a title or a name.
- A search snippet's separators are cleaned up in linear time, "&amp;lt;" in a converted document stays "&lt;", and a
  number is looked for in a text as the number it is, whatever characters it holds.
- A passage that runs over pages is shaded on every page it covers when its file is shown at a citation, from its head
  on the page it starts on to its end on the page it runs on to, and the file opens where the passage starts. The
  shading followed only the first page, and stopped at the first letter the read text and the printed runs disagree
  on; it now takes the passage up again after a note, a page number or a quotation mark printed otherwise.
- Text that runs over a page goes on past the notes printed at the foot of the page, and past a picture set between
  two halves of a sentence (on the page, or on a page of its own before the text goes on): they are moved to where the
  paragraph ends, so a sentence no longer reads cut in two. A picture is moved only where the break is plainly inside
  a sentence; notes, a chart's title and a caption under a paragraph that ended stay where they are.
- A table that runs over a page is read once: the head printed again over its rest is taken out.
- Note marks set against a word in Korean print ("것임19).", "인바,16)17)") are set small and raised as well.
- Numbered headings are set at the depth their numbers say: a run that starts again at 1 under an item with text lies
  within it ("14. …" holding "1. 문제의 제기" … "3. 결론"), the next item goes back beside it, and a chapter holds
  the items numbered in it. A sub-item is named with the item it stands in ("14. 해당 진급연도의… › 3. 결론")
  wherever a passage is named. A heading printed larger may run past sixty characters, wrapped over lines.
- An index whose entries are followed by their volume and page ("… 대상인지 23-41") is a listing, as a table of
  contents is: no agent reads it as text, and a search result shows a passage of text before it.
- A book of rulings or any text that quotes articles as it reasons is no longer cut as a regulation from the first
  article it quotes: a document is cut by the statute grammar only from articles that run in order. One such book had
  dozens of pages under a single quoted article; each of its rulings is now a passage named by its question, a number
  set against the word after it ("3.단시간근무자") read as a heading.
- Tables of contents are taken out wherever they stand, as a run of entries with leader dots and pages (an ellipsis
  counted as three dots), entries that wrapped onto a second line and, under a contents marker, the chapter and article
  names listed without a page. Their entries had become passage names ("18. … ……… 44").
- A word broken at a line's end is joined by what the document writes where no line breaks it, rather than always
  glued between two Hangul letters: "수있는", "필요가있는", "것으로전망한다" and the like read "수 있는", "필요가 있는",
  "것으로 전망한다" across the regulations and reports tried. A heading printed larger that wrapped is one heading again
  (its next line opening with a word that did not fit), a date broken after its month goes on with its day instead of
  opening item "28.", and words a PDF draws twice in one place are read once ("목목 차차").
- A page brought up to date after one of its sources was read again keeps its citations. Lines citing a passage that
  the new reading cut differently lost their citations when the page was revised, as if the source had dropped them;
  they are now cited as the passage that holds the text now, as the page already showed them. This holds for blog
  posts and wiki pages alike.
- A PDF whose pages are turned on their side (`/Rotate`) is read as it is shown. Such a page had been read word by
  word in the order of its own space, every word a line of its own; a book of 346 pages, 331 of them so, read as a heap
  of words. Run the files again (`cli reparse`) to read such PDFs anew.
- In a table of a PDF printed from a browser or a word processor, a word cut by a narrow cell is whole again (a name
  over two lines of a centred column, a label set a letter to a line), while a title that wrapped where its words end
  keeps its spaces, and a small line over a large one (a number over a name) stays apart. Each table is read for how
  it breaks its lines.
- A citation shows its source's own file at the cited place: the page of a PDF, an office file or an HWP file with
  the passage shaded, or the picture a passage was read from; the text read out of it is a click below. The page can
  be read at its printed size in a wide sheet over the article, without leaving it.
- A part of a source was found under the name of every concept whose passages fell in it most, as if it were that
  concept's page. Searching a post's name put a travel rule that names the post once second, just under the post's
  own page, and a list of generals said "Also known as" one of the posts it lists. Those names are now what the part
  covers: searched as words, never as its name, and a part is found by such a name only where the reader has no page
  called so. Its other names are its own aliases alone.
- One thing stood twice under a full name and a shortened one ("Cybersecurity and Infrastructure Security Agency"
  and "CISA"), since names were compared by the letters they share, and twins by their titles only. A name that
  keeps some syllables of another in order, or the initials of its words, is now put to the model as a possible twin
  when a source comes in and when twins are looked for, and twins are looked for by all their names ("JADC2 concept"
  beside a page that answers to "JADC2"). Asked about forty pairs at once, the model had called every pair
  different; it is now asked about eight at a time, shown each concept where a passage names it and what its source
  is, and writes what each of the two is before it decides, so that a licence is no longer taken for its holder.
- A page on a concept went source by source, so that the page on a post opened on its seal, its travel approvals and
  its overtime rules and never said who held it, though a source listing the incumbent was among its own. A concept
  page is now laid out in the order readers ask: who holds it or what state it is in now (as of when), how it comes
  about, what it does, then each source's further rules, the incidental ones in one last section. Concept pages are
  written again under the new layout.
- A concept page could open with a sentence that defines another term and names the concept as one case of it
  ("'heads of units' means …"), which then stood for the page in search results and in its description to search
  engines. The writer is now told what a definition is (what kind of thing the concept is and what it does) and to
  say it from what the sources say of the concept where none defines it. A page keeps its lead until it is written
  again; a small writing model still leans on such a sentence where the sources offer nothing better.
- A table with a picture in each row (a column of portraits beside names, a flag beside each country) lost its
  pictures. A PDF's were joined into one strip of faces set apart from the rows; an HTML, Word or HWP table's were
  moved out after the table; the column came out empty. A picture in a row with words now stays in its cell (a
  small one too: a tick or a flag is a cell's content), and a row of pictures alone is still a figure. No model is
  shown the pictures, which it read as figures and dropped or wrote out as sentences: a page's table is written from
  the words, and when the page is read each row it copied gets its source row's picture back, in the column the page
  kept for it or one put back where the source had it. A reader who may not open the source does not get the picture.
  A table whose rows all rest on the same source is marked once, at the end of its head, not on every row. A Word
  table's rows are now written as every other format's (`| a | b |`), so they are found as tables.
- A page could show a source's markup as text ("{{원문:…}} 작전본부장은 …") where the writer, adding what a page
  still owed, opened a sentence with the passage it meant to show; and could show the same passage whole twice. A
  passage to be shown now always stands on a line of its own, and is shown once, where it is first shown, on pages
  written before as well.
- A picture that is only words the file also gives as text (a title or a banner drawn in a box, as web pages saved
  to PDF have) was shown as a figure, with a description of itself, and its words were lost to the text around it.
  Read as a picture of words and holding no more than the file says inside it or beside it, it is now those words,
  as a line of their own that no heading above runs on into. A picture the file names with a caption of its own stays
  a figure.
- Rulings drawn round text with nothing side by side in them (a banner whose emblem leaves its cell empty, a note in
  a frame) were read as a table of one row, and shown as a box of one cell. In PDF, HTML, Word and HWP files they are
  now read as the text they hold. In a web page, the cells of a table read as text no longer run their words
  together ("AlphaBeta").
- A document's overview could write out every row of a roster its pages hold, or show those pages' passages whole
  where the checker held back a sentence about them. It now says what a page's list holds, without its items, and a
  passage that stands for a page is never shown whole on the overview, whichever step would put it there. The way to
  each page goes under the section named for it where two pages rest on one passage.
- A file handed in showed nowhere in the drive until it had been read and filed, minutes later. It now shows at
  once where it was handed in, with its count, saying how far its reading has come; one that could not be read is
  read again or taken back from there. Pictures are marked IMG rather than IMAG.
- The agents drawing the folder tree again could carry sources into folders no one meant for them: the model tagged
  its folders in an order of its own, so "7" was its seventh folder and the folder shown as F7 at once, and sources
  went by the wrong one. It now tags a folder it keeps with its F number and a new one with a tag of another kind,
  and a tree that names a folder two ways, or says it is one folder while naming it as another, is not carried out.
- Pictures were read at their own size: a screenshot's 13-pixel Korean put two or three letters in each of the vision
  model's tiles, and an 8B model misread names (an organisation's name read as another body's). A page, a figure and
  a drawn slide are now drawn large enough for their letters before they are read (shorter side 1,400 pixels, three
  times at the most), a very large photograph smaller to fit, and a long screenshot is read in bands cut on blank rows.
  Pages read the old way are read again the next time their file is.
- An agent answering a person who said a passage read off a picture was wrong held the person to the misreading. It
  now looks at the picture again: where the picture bears the person out, the misread words are corrected in the kept
  reading (and in any later reading of the same picture), the file is read again and its pages follow; where it bears
  the reading out, the agent is told what the picture prints.
- Without an embedding model, every new edition was read against what is known again every two minutes, without end:
  the reading waited for passage vectors that never come. It now goes by lineage and relation alone there.
- A file's reading process was held to its memory limit in the old generation only; V8 sized the young one from the
  machine's memory, so a reading limited to 16 MB could take 208 MB on a large Linux server. Both are held now.
- A passage with no heading of its own was named by its source's title again, and a long passage cut in pieces gave
  its pages twice ("…Version 1.1: (pp. 16–18) (1/2) (pp. 16–18)"); it is named by its pages, and a piece by its name
  and number, the pages once. Words quoted in support of a sentence end where a word ends, and two quotes that are one
  run of the passage show as one.
- Search results marked every "the" and "what" of a question; only the words that say what it is about are marked,
  the ranking unchanged. The AI summary numbers its sources 1, 2, 3 in the order it cites them, where it read 4, 5, 1, 3.
- Concept and overall pages titled as a source writes a term in running text ("risk tolerance") take a capital, as
  do their categories. An overview whose writing began before its source was renamed kept the old title; the patrol
  renames it.
- A board's name was cut inside a word ("Cybersecurity Framew"); it is cut where a word ends, and a name that is only
  the start of another ("가람" beside "가람시") is one board with it. A question raised on a passage with no heading
  no longer names it by its count ("본문 1").
- A sentence of a page's opening that repeats its lead is left to the lead even when the line goes on with another,
  and concept pages are told not to open their body with the lead's definition again under another heading.
- A word broken after its hyphen at a PDF's line end is joined without a space ("high-level", not "high- level").
- The line that says a post was brought up to date writes its day as the page does ("16 Dec 2026"), and leaves out
  what was done to the citations.
- A question split into a search for what each of several sources says lost the source each search names: the model
  that read it also said it was about several sources, and such a question was taken to name none. With who reported a
  fact kept out of the search's words (see Changed), its searches went over every paper: 64 of the 150 comparison
  questions of MultiHop-RAG and 123 of its 150 temporal ones named their papers for nothing. A question searched as it
  stands and asked of several sources still names none. With the named source's passages put first (see Changed),
  MultiHop-RAG graded again went from 66.7% right to 71.0% (its comparison questions from 50.7% to 60.0%, its temporal
  ones from 30.0% to 36.7%), and the self-querying baseline, which reads a question's sources the same way, from
  66.5% to 70.8%.
- The comparison took a search of the source passages that found two sources or fewer for one a model server had been
  late for, and asked it again up to three times: such a search has nothing for the cross-encoder to order. Its report
  said 19% to 72% of that arm's questions were ordered, where all were, and the questions asked again slowed the others.
- A long question lost the pages of its search: OpenSearch takes no query of more than 1,024 clauses, and a question
  of sixty words asked of sixteen fields is past that (one question in nine of a benchmark of long questions). A long
  question is now asked of fewer fields (`search/clauses.ts`), and so are the baselines of the comparison.
- A line a verifier quoted with its spacing restored was taken for unquoted when the file had lost the spaces between
  words (a PDF read as "2년 4개월동안 … 사무실로출근하였던"): every line of such a page was held for a person. A quote is
  now found with its spacing ignored when it is not found otherwise.
- A slide's text read through a font whose map sends glyphs to arbitrary code points ("ⲏፏէ ϴὓ ☐↷⚀ 㑏") was taken for
  text. A garbled font's text is now dropped, and a page that loses a tenth of its text so is read from its picture.
- A plan whose reply did not fit (a source of many concepts) failed; such a window is now planned in halves.
- A quoted phrase that no source holds as written found nothing at all; such a search is now made again unquoted, and
  says so (`searched_for`).
- A question the planner read as more than eight searches (one listing ten companies) was searched unplanned, as if
  the reply had failed; its first searches are now taken.
- A plan failed whole when the planner gave one block a title longer than 120 characters (a headline copied whole) or
  one skipped passage a long reason; the title is now cut at a word, and a malformed entry is left out alone.
- Two sources could not be made one once their coverage had been measured: the merge now carries the measure over.
- A table row a verifier passed was held back when its quote could not be found where the writer had put the cells
  in another order or another form, and the passage was shown whole in its place: of 58 such lines in a sample, all
  were rows of a table restructured. A row now stands on its cells, each found in the passages it cites.
- A statement written twice in one page's body (a gap filled with a line the page had already said: 10 of 527 pages
  of a wiki of Korean reports) now stands once; the first copy keeps its place and the later copy's citations.
- A verifier's quote was not found, and its line held back or its page held for a person, when it differed from its
  passage only in a mark ("'24년" for "’24년", "~" for "∼", "·" for "ㆍ"), left out a table's bars, named another of
  the passages its line cites, or ran down one column of a page whose columns were read into each other line by line.
  Such quotes are now found. A letter or a digit that differs is still a difference, and a break across one line is
  held to the rules of breaks between words, so that an omission cannot turn what a passage says: of 34 quotes not
  found on the Korean pages with most lines held, 11 are found now and the rest were not the passage's words.
- An opinion or a forecast given its source's name and date by code had the note after the sentence when the line
  ended in a citation and a full stop ("…상황이다[3]. (협회, 2023.)"), and on every such line of a page about one
  report. The note now goes inside the sentence, before its citation, and is not added where the page's lead or a
  line before it under the same heading has said who and when; an English date reads "25 October 2023".
- The audit and the verifier took a citation after a word, with the word's particle after it ("자료[3]에 따르면",
  "회의록[3]과 공고[4]"), for a citation standing as a word; only one with no word before it is.
- A blank picture (a white box, an empty frame, a page number alone) was sent to the vision model and became a
  figure that pages described ("the figure is blank"); it is now left out before it is read, and the vision model
  is told that a blank picture is decoration.

- A long passage is cut into parts by how much it says, not by its count of characters. A paragraph of English
  takes about twice the characters of the same amount of Korean, and one that the segmenter had cut to its
  usual size was always two parts: found and judged by halves, with one half given to an assistant. A table of
  figures, likewise, is cut less often. `cli reindex` cuts the passages of an index made before.
- An assistant's search gives up to twelve passages of one result, where it gave six. Where one long source
  holds the answer, its passages are what there is to give, and the context an assistant received was two
  thirds full while retrieval over chunks of the same text filled it.
- A question that describes one thing by facts reported in several places ("the company one paper says builds
  its own factories and another says runs its own sales day") is searched once for each fact, four at most.
  It was searched as one sentence, or with a search for "who reported it" that found nothing, and the passage
  of the last fact was not looked for at all.
- A source whose top heading runs longer than a title usually does (a news headline of 140 characters) is
  titled by that heading. It was titled by the short line under it ("Source: …") or by its file's name, and
  its pages with it. Read the file again to have it (`cli reparse`).
- A table cut in two keeps the whole of its head: its first row, and the row under one that names groups of
  columns. A table of marks under "Measure | Measure | Measure" was cut with that row alone, and its marks stood
  under columns nobody named; asked which measure a finding draws, an assistant named the column beside the
  right one. This holds where a table too long for one passage is cut when a file is read (read the file again
  to have it: `cli reparse`), and where a long passage is searched and given in parts (`cli reindex`).
- A long passage is given by two of its parts where the cross-encoder found both about as good. Two halves of
  one statement of accounts read alike to it, and a quarter of the answers missed in tables stood in the half
  that was not given.
- A passage the last amendment changed is no longer left out of what an assistant is given when a page's
  section restates it. It was dropped as a repeat of the section above it, and with it went what the passage
  read before: a question about what an amendment changed was then answered from the page's word on the
  amendment alone.
- An assistant is no longer given a passage cut after its first 1,500 characters. A tenth of all passages are
  longer (financial statements, long articles), and the row or sentence searched for stood past the cut. A
  passage of a source now comes whole; a long section of a page comes as the part that matched, in whole lines,
  with the head row of a table it cuts into (`partial`). The cross-encoder likewise reads the part of a passage
  that matched instead of its opening. Measured against plain RAG over the same text, KiWi went from 7 points
  behind a well-built hybrid pipeline to level with it ([docs/COMPARISON.md](docs/COMPARISON.md)).
- A report's first page no longer runs its sidebar into its sentences. The analyst, rating and price printed
  beside the text were read across with it ("인상하기로 했목표 요금 (인상) 1,500원"); a sidebar is now read on its own.
  Rows of a table printed without rules are no longer joined into one line, and a table's title names it.
  Rows under a head of periods are kept as a table, and two statements printed side by side stay side by side
  instead of one statement's figures running into the other's row names.
- Running headers that alternate between facing pages, and headers of two lines, are taken out of a report's
  text and no longer name its passages; a note under a chart that ends the page ("자료: …") is no longer taken
  for a footer, and a heading word wrapped onto the next line ("조정했" / "다.") is no longer read as item 다.
  A line set with wide gaps inside it (a heading beside the company's name, two titles side by side) is no
  longer run into the line before or after it.
- A banner printed over each part of a report ("COMPANY UPDATE" over every company's note) no longer names the
  part: the title printed on its page does ("Quillon Mobility (900120) (p. 69)", not "UPDATE (p. 69)").
- A deck's name and page number repeated on every slide, and the boxes over a chart, are no longer read as the
  slide's text. The deck's name stays once, on the first slide, and names the deck when it has no title slide.
- A page that cites a passage of a file read again since shows it where it went, under its current name and pages,
  instead of as it was first read ("슬라이드 1", "previous version"). Migration 041; `cli successors` places the
  passages of files read again before.
- A file read again is set out as it is read now even where a passage's words did not change. A passage is known by
  its words, and a reading that only set them out better (a heading no longer run into the line under it, a
  table's rows kept as rows) was dropped for the text first read.
- A file whose text holds a character the database cannot store is read. A PDF whose font maps a glyph to NUL
  put U+0000 into a line, or into a running header taken out as furniture, and the whole file failed to be read
  (three of sixty-four public PDFs). Every text a parser returns is now cleaned of such characters, wherever it
  stands.
- A sentence is no longer cut at a date or a decimal. "…제101호(2026. 3. 2. 개정)이다." was three sentences to the parts
  that take a line apart (claims, a reviewer's fix, a lead kept through an amendment), and when the half that carried
  the citation was taken out, "12. 7." stayed: two overview pages had it for a lead. All of them now cut a line in one
  place (`sentencesOf`), never after a digit's full stop.
- A page is not left without a lead, nor a heading over nothing. A reviewer's removal of a page's only lead sentence
  left the lead empty (29 pages), and removals and moved detail links left headings with nothing under them (17
  headings on 15 pages). The lead is then taken from the page's first cited line, and such headings go, wherever
  lines are taken out.
- Reading a file again no longer has its pages written again when the words are the same. A passage cut anew had no
  lineage to the passage it became, so its pages lost it as evidence and were rewritten: two thousand lines of evidence
  after fifty files were read again. The evidence now follows the passage to where it went
  (`passage_successors`), and the page is marked only when what it went to says something else.
- While a model server is down the search no longer waits out its deadline on every query (1.5 seconds each): after
  two failures in a row the server is left alone for half a minute. `cli eval` says so when the search it measured
  ran without the embedding server or the cross-encoder it was configured with.
- Tasks left running by a worker that was killed are taken back also when their work was queued again since.
  Taking them back failed as a whole on the rule that a kind and key wait only once, so they stayed running,
  filled their lane, and nothing more was written until someone cleared them by hand.
- A middle dot typed as a one-dot leader (U+2024) or as the old Hangul letter araea (U+318D, U+119E), as
  Korean files often have it, shows as a middle dot in titles, page names and the places in a source.
  Migration 040 rewrites the names stored before.
- A web fetch that runs out of time while its body is arriving is reported as a timeout, not as a broken
  connection. The request's timer and the body reader's timer were set for the same moment, and whichever fired first
  named the failure; the body reader now keeps the deadline alone once the answer has come.
- An overview gives each commencement date with the edition it belongs to. The demo's Dongbu rules, in force from 1
  June 2026 and amended with effect from 1 December, were described as enacted on 20 May and in force from 1 December.
- A workbook is no longer titled after a sheet's tab. The demo's spreadsheet, which carries the title "Quillon
  Mobility quarterly figures" in its file properties, was titled "Quarterly", the name of its one tab: the tab stood on
  the cover as a heading and at the top of the first passage, and the model took it. A tab now names a part of the
  file only; it is never the file's title.
- A source's title no longer becomes a concept page beside the source's overview. A rule proposed its own title
  as a concept, and a newsletter proposed the title of a rule it reported on: each left two pages under one name.
  A source now makes no concept of its own title, and another source's title is put to the model as a candidate;
  named as that source, it gets no page of its own. A concept made before the source came in is asked about when
  the source is planned, and folded into its overview if it is that source. Found by the demo's evaluation.
- A page no longer takes a rule from a source's title. Filling the gaps of a page, a model asked to cover a
  research note's cover block (its title, byline, date and a notice) wrote a duty to park at the dock that no source
  states, and the verifier passed it on the words of the note's title. A passage that only identifies its document
  now gets no line, the verifier takes no title or heading as support for more than it says, and code takes out an
  added line whose only support is its source's title (reason `title_only`). Found by the demo's evaluation.
- A page carries a source's table of three columns or more over as a table. A deck's page wrote each row of a
  table by year as a list item ("Aerial: 33, 43, 82, …"), where no figure could be told to its year.
- A table the writer cited nowhere near it, under a heading of its own, keeps its rows: each row cites the passage
  of the page that holds all its cells. The verifier dropped such rows for want of a citation number, and a
  spreadsheet's and a CSV's pages lost their whole table and waited for review.
- A lead written again for the page as a whole is held to what any line is held to: its figures must stand in the
  passages it cites, not anywhere in the sources (a lead gave three growth rates citing two passages that hold none),
  and an opinion or a forecast in it says who stated it and when.
- A pass that moves no word of a page no longer makes a revision because it read more passages. The history said
  "2 sources taken in" over an unchanged text; the passages read are noted on the revision that stands.
- A forecast or an opinion counts as dated only by the year and month it was made, written as a date. "Ninefold
  Research cut its FY2026 revenue forecast" passed for dated on the year inside "FY2026"; such a line now gets its
  source's name and date.
- A table copied from a passage without the rule under its header is given its rule before its rows are checked,
  so the rows find their passage; a spreadsheet's page still lost its table that way.
- A citation the verifier quoted nothing from stays when it alone holds a figure of the line. Taking it off left the
  figure cited to nothing, and the line was dropped: a manual's page lost three lines and waited for review.
- The evaluation no longer counts against a line what it takes from its sources' records. The number check sets
  aside a cited source's title and the dates of its versions, written any common way and only when they match;
  the judge of claims reads each passage with its source's title, issuer and date, where a line takes who said
  something and when; a table row is read with its table's header and its heading, as the writer's gate reads it.
- A worker that is stopped hands back the tasks it could not finish within `WORKER_STOP_GRACE_SECONDS` (50 by
  default), the try not counted, so the next worker takes them at once. They used to show as running, and wait,
  until their 15-minute lease ran out.
- The Office no longer moves as it loads: the room is sized before it is first drawn, and on a phone the
  connection's state has a line of its own (cumulative layout shift 0.117 → 0.001).
- A passage quoted word for word on a page opens and closes with a button of its own, so its citation is
  no longer a link inside a control; finding a word in the page opens a closed one.
- Screen readers: scrolling tables are numbered so that each has a name of its own; the search results
  have a heading of their level; page numbers and the "Read again" and "Send again" buttons are named by
  what they show.
- A single tilde no longer strikes text through.
- The search page no longer moves while a query is typed, and suggests no related searches.
- Pages written out by the server (for readers without scripts and for crawlers) show citations as the app
  does: numbered, and linked to their passages. Pages awaiting review are left out of sitemaps and `llms.txt`
  and marked `noindex`; `llms.txt` is in one language.
- Accessibility: muted text has at least 4.5:1 contrast in both themes, headings come in order, controls are
  named by what they show, a table that scrolls sideways can be reached with the keyboard, and a skip link
  leads to the content. axe-core finds no violations on the reading pages, search, history, the editor, the
  source pages, review and sign-in.
- A screen that fails to load (offline, or after an update removed old files) says so and offers to try again
  instead of leaving a blank window, and loads by itself once the connection returns.
- `/a/<id>/diff` without revisions opens the page's last change instead of “Page not found”.
- PDFs in two columns are read in order, charts are no longer read as tables, and a table read from an
  unreliable passage is marked as such on the source's page.
- Source titles: words repeated on every cover of a series (such as “COMPANY UPDATE”) are no longer taken for
  the headline, and quotes and brackets are balanced.
- A database restart no longer ends the API or the worker. While the database is away the API answers 503
  with `Retry-After` and `/api/health` reports `"db":"down"`; both reconnect within about 2 seconds of its
  return, wait for it at start, and a task whose ending could not be written is run again once its lease
  runs out ([docs/DEPLOY.md](docs/DEPLOY.md#when-the-database-restarts)).
- Merging two sources keeps everything. The merged source's versions, passages (with what cites
  them), relations, field corrections, memos, plan decisions and history move to the source it is
  merged into, in one transaction; a merge that would leave anything behind is refused and changes
  nothing.
- An address added by hand that web intake already knew under a web source that was taken away,
  turned off or narrowed is taken up by the web source that allows it now, and fetched.
- An administrator is held to the read rule in more places. Sources they may not read answer as
  missing when setting or clearing a field, deciding a relation, viewing the plan, splitting and
  merging. Failed tasks show their key and error only to those who may read what they were about
  (Admin → Tasks, the pipeline, an agent's work). Retrying a task, cancelling an order, reading a
  file or a collection again and removing a file need the read right. Web intake lists only the
  web sources of readable collections. The AI-work list shows and counts only readable work, and
  names a merged concept only to readers of a source that gives the name. An order to write a page
  again, with or without people's lines, reaches only the versions its giver may read.
- A note or instruction pinned to a page stays with the readers of the version it was written on.
  An instruction is given to the writer only for versions its author may read. A note's author, and
  who corrected a source's fields (on the source's page, `/a/<id>.md`, `/a/<id>.json` and MCP
  `open`), are named only to signed-in readers.
- Counts of links to a page take in only pages all of its readers may read.
- Guests are no longer told that restricted work exists in the Office: no queue totals, no per-agent
  counts, no feed entries about restricted subjects.

### Security

- A source marked with security groups, or a file waiting to become one, is no longer reached by the collection's
  other readers through its original file, its printed view, the list of uploads, an export, an administrator's
  order, the agents' record or the counts on the collections page.
- The service token reaches only what an assistant needs (MCP, `/api/agent/*`, reading, handing files in), whoever it
  names; the console is refused to it.
- Sign-in takes JSON only and is refused from another site's page; a login that does not exist takes as long as a
  wrong password; tries sent at once are held to the limit.
- AI answers and assistants' questions the model reads are limited per person, `MEMBER_ASKS_PER_MINUTE` (30) a minute;
  past it an assistant's question is searched as asked.
- The first administrator's password must be at least 12 characters in production.
- A picture is measured before it is opened, and one of more than 100 million pixels is not opened. The parser, the
  HWP page drawing and LibreOffice no longer receive the server's secrets, and LibreOffice is told what a file is by
  its detected format, not its name. A file's text can no longer name another source's picture.
- The librarian no longer shows the model, or files, a source marked with security groups (a folder's name is shown
  to whoever reads a source in it). A challenge's conclusion is carried to other content only as far as its readers
  may read what it was drawn from. A person's correction of a picture's reading changes it only where a second look,
  without their words, finds the same.
- A file in the watched folder is read through the handle it was looked at by, never following a link put in its
  place, so a folder people drop files in cannot hand over one of the server's own files.
- The web server sends `Strict-Transport-Security` over HTTPS. Without `PUBLIC_URL`, texts that name the server's
  address are kept by the browser only. Search highlights are HTML-escaped. CodeQL scans every change.
- Checking files before an upload no longer names sources the person may not read: not as the source the same bytes
  already are, nor as what a file of a like name may be a new version of, nor in the trash. Uploading the same bytes
  again says they are there without saying which source they are.
- A file dropped in a security folder is, until it is read into a source, read only by the members of the folder's
  groups and the person who dropped it, as the source will be. It was read by the collection's readers meanwhile.
- The model stack (`compose.models.yaml`) no longer reports usage to the model servers' developers
  (`VLLM_NO_USAGE_STATS`, `DO_NOT_TRACK`, `HF_HUB_DISABLE_TELEMETRY`).
- The web server's access log no longer records query strings, where search text and one-time sign-in
  codes travel.
- Changes to who may read what (accounts, groups and their members, clearances, collection readers,
  password resets) are recorded with who made them and when, and listed by `GET /api/admin/audit`.
  An administrator's change to their own rights is marked as such (`?own=1`). Migration 037.
- Cached answers (sessions, search, search choices, the home page's figures, sitemaps, `llms.txt`)
  are dropped as soon as who may read what changes, instead of when they expire.
- `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` are believed only from a proxy the
  API trusts (`API_TRUSTED_PROXIES`, this machine by default; Compose sets the stack's web server)
  and, in the stack's web server, only from `TRUSTED_PROXY`. The sign-in limit can no longer be got
  round by varying a header, forgets an address after its minute, and keeps at most 20,000. Without
  `PUBLIC_URL`, a forged host no longer decides the origin check or the addresses the server hands out.
