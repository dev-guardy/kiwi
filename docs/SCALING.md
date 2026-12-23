# Loading many sources

What writing the wiki costs, how the work is ordered when there is more of it than can be done at once, and how to tell whether what was written is any good. For someone deciding whether to load ten thousand sources, and how. Code paths are relative to `server/src/`.

Nothing here was tested with ten thousand sources. The figures are measured on a small corpus and multiplied; the section [What is not known](#what-is-not-known) says where that can go wrong.

## What was measured

One development instance on 7 December 2026: 27 sources (regulations in HWP and PDF, slide decks), 47 versions, 2,067 passages, 365 published pages after 722 revisions. On average a source was 57 passages and 12,900 tokens and became 10.9 topic pages (3 to 21), one overview and, across the corpus, one concept page each. The writer was one small hosted model for every stage; pictures were read by a vision model on our own GPU and cost nothing per call.

2,327 calls to the writing model read 10.5 million tokens and wrote 2.1 million.

| Stage (`llm_calls.purpose`) | Calls | Input per call | Output per call | Share of input | Share of cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| Verifying every line against its sources (`compile.verify`) | 1,134 | 4,937 | 670 | 53% | 47% |
| Writing topic pages (`compile.write.section`) | 567 | 3,609 | 1,550 | 19% | 27% |
| Patching what a page left out (`compile.patch`) | 268 | 3,498 | 366 | 9% | 8% |
| Planning a source (`compile.outline`) | 32 | 14,965 | 1,340 | 5% | 3% |
| Overviews, concept pages, amendment pages | 167 | 3,967–18,912 | 1,174–3,263 | 10% | 11% |
| Amending, attaching concepts, conflicts, leads, answers | 153 | 1,000–4,400 | 45–470 | 4% | 3% |

Tasks almost never ran twice (1.00–1.02 attempts). Of 1,025 writing tasks, 30 ended at once because their inputs had not changed.

**Per page** (calls · input · output · seconds on one runner):

| Page | Calls | Input | Output | Seconds |
| --- | ---: | ---: | ---: | ---: |
| Topic page, written | 3.4 | 14,055 | 2,865 | 25 |
| Topic page, amended after a new version | 2.7 | 6,320 | 1,044 | 10 |
| Overview | 2.0 | 8,080 | 1,862 | 14 |
| Concept page | 3.6 | 25,574 | 4,228 | about 40 of work |
| Page about what a version changed | – | 27,505 | 4,979 | 60 |

A topic page reads about 14,000 tokens to present about 1,200 tokens of source: the sources are sent to the writer, to the verifier (1.8 times a page) and to the patcher, each with its own instructions (300 to 1,300 tokens) and the page itself. Verifying is the largest single cost.

## What ten thousand sources would take

Per source, with the shape of the corpus above:

```
plan        1.2 × 16,300                 =  19,600 tokens
overview    1   ×  9,900                 =   9,900
topic pages 10.9 × 16,900                = 184,400
concept     1   × 29,800 (an upper bound) =  29,800
                                           ───────
                                    about 244,000 tokens (205,000 read, 39,000 written)
```

| | 10,000 sources |
| --- | --- |
| Pages | about 109,000 topic pages, 10,000 overviews, up to 10,000 concept pages |
| Tokens | about 2.05 billion read, 0.39 billion written |
| Money | about 250 USD at the price recorded here (0.07 USD per million read, 0.28 written). Multiply by your model's price: a model twenty times dearer is 5,000 USD |
| Runner time | about 970 runner-hours: 760 for topic pages, 110 concept pages, 45 reading files in, 40 overviews, 20 planning |
| Days | the 930 hours of planning and writing go through the writing model `LLM_CONCURRENCY` at a time: 4.8 days at the default 8, 29 hours at 32, **if the endpoint answers that many calls at once at the speed measured here** (6 s to verify, 13 s to write). Reading in (45 hours, `VISION_CONCURRENCY` at a time) runs beside it |
| Runners | as many as the lanes can use: `LLM_CONCURRENCY` + `VISION_CONCURRENCY` + 5. More than that sit idle, and the console says so; fewer share out in proportion |
| On your own GPU | the limit is written tokens: 0.39 billion at your server's tokens per second, shared by the runners. At 2,000 tokens a second in total that is 54 hours of generation, plus the reading |

**Before and after the division into lanes** (the same load, the same model; the rules are under [How the work is ordered](#how-the-work-is-ordered)):

| | One line for everything | Lanes |
| --- | --- | --- |
| Plans, overviews, topic pages | 2.14 billion tokens, 223 USD, 820 runner-hours | the same: nothing about writing a page changed |
| The first hours | every runner reads files in (5.6 hours with 8) while the writing model is idle; no page exists until the last file is read | 4 runners read in, the others plan and write from the first minute |
| 32 runners, writing model limited to 8 calls | 32 runners look busy; 24 of them stand in line inside the model's limit. As slow as 8 | 8 write, 4 read in, and the console shows the writing lane full and some twenty runners idle. Raise `LLM_CONCURRENCY` if the endpoint can take it |
| The patrol, second reviews | last in one line: not once during the five days | the patrol every ten minutes; upkeep a tenth of the writing lane after six hours |
| Concept pages, loaded in one go (shape of the 10,000-source bench: 9,599 concepts with a page, 105,721 mentions, 957 concepts in more than twelve sources, one in 5,581) | every source that mentions the concept is sent, 1,500 tokens each without limit: 0.44 billion tokens read (about 42 USD with what is written), and the 120 concepts that a hundred or more sources mention cannot be written at all, their evidence being larger than the model's window | at most twelve sources a page: 0.24 billion tokens read (about 28 USD), every page writable, the other sources listed under it |
| Concept pages, sources arriving one at a time | a rewrite for every mention, each longer than the last: 96,000 rewrites with no bound on their size | 34,000 rewrites of bounded size: about 0.85 billion tokens read (about 100 USD) at the very worst |
| Claiming a task with 176,000 waiting (PostgreSQL 17, shared_buffers 128 MB, work_mem 4 MB) | 52,841 buffers and a sort on disk, 251 ms | 69 buffers, under 1 ms |

The formula, for your own corpus: `sources × (1.2 × plan + overview + pages per source × topic page + concept pages per source × concept page)`. Take the per-task figures from your own instance once it has written a few hundred pages (below); they move with the model, the language and how long your passages are.

**Measuring it on your own instance.** Load a sample of a few dozen sources that looks like the rest, let it finish, then:

```sql
-- where the tokens went
select purpose, count(*), round(avg(prompt_tokens)) as input, round(avg(completion_tokens)) as output,
       sum(prompt_tokens + completion_tokens) as tokens, round(sum(cost_usd)::numeric, 3) as usd
from llm_calls group by 1 order by 5 desc;
-- what one task of each kind took
select kind, count(*), round(avg(extract(epoch from finished_at - started_at))::numeric, 1) as seconds, round(avg(attempts), 2) as attempts
from tasks where status = 'done' group by 1;
-- pages per source
select t.kind, round(count(*)::numeric / (select count(*) from documents), 1) from topics t where t.status = 'active' group by 1;
```

The admin console does the same sum for what is waiting: **Admin → Runners → Work waiting** lists the queue by class with estimated tokens and time at the current number of runners, from the last 2,000 finished tasks of the instance (`tasks/schedule.ts`, `backlog`). Before anything has been measured it uses the per-task figures of this document (`TYPICAL`) and says so.

## How the work is ordered

With one source the order does not matter. With ten thousand it decides whether the wiki is usable on day one or on day five, and whether the hardware is used at all.

Work is divided twice: by what it waits on (lanes), and by how much it matters (classes). A free runner takes the next task of a lane that has room; inside the lane, the lowest class, then the lowest turn.

**Lanes** (`tasks/lanes.ts`). How much of a kind of work can run at once is decided by the thing it waits on, not by how urgent it is. One line for everything put every runner to reading files while the writing model sat idle, and later put more runners to writing than the model would answer, each holding a seat while it stood in line.

| Lane | Work | At once | Why that number |
| --- | --- | --- | --- |
| Reading in | parsing files | `VISION_CONCURRENCY` (4) | a file with pictures is in the vision model the whole time it is being read |
| Writing | plans and pages | `LLM_CONCURRENCY` (8; 24 with OpenRouter) | a page being written is in a model call for 96% of its time (measured: 22.6 of 23.5 s); more tasks than calls only wait |
| Light | linking versions, indexing | 4 | seconds each; indexing sends passages to the embedding model four requests at a time |
| Control | the patrol | 1 | it is one round |

The limit is counted in the claim itself, over all worker processes, so a task that cannot have its model is never started. Nothing is reserved: a lane with no work uses no runners. A free runner looks at the lanes in this order: orders wherever they are (an order starts even in a full lane); then corrections, except that while one is in hand each other lane with work and none of it running gets a runner first (a source read again can leave fifty pages to correct, and with every runner at them the source itself was not indexed for ten minutes); then the patrol and light work, which take seconds and are what lets other work start; then reading in and writing, whichever is using less of its limit, so that neither model idles while the other is full and a small number of runners is shared in proportion. The claim reads the head of one lane's index and costs the same with ten tasks waiting or two hundred thousand.

**Classes** (`tasks/schedule.ts`, `BAND`) order the work inside a lane, soonest first:

1. **Orders.** What an administrator or an editor asked for. Never held back by anything.
2. **Corrections.** A page whose source was revised, removed or changed readers is wrong until it is amended. Amending is also the cheapest writing there is.
3. **Reading in.** Parsing, linking versions, indexing: no writing model, and it makes a source searchable by its own text within seconds to minutes. Downstream first, so that a file is linked and indexed before the next is parsed.
4. **Being read.** Work for sources people are reading (below).
5. **Overviews,** before 6. **outlines** of further sources, so that every source that has been planned has a page before the next is planned.
7. **Pages.** Topic and concept pages: the bulk.
8. **Upkeep.** Second reviews and rewriting under a newer recipe.

**Turns.** Inside a class, tasks are not taken in the order they arrived. Each carries a scope (a source for its pages, a collection for work on whole sources) and takes the turn after the last one queued for that scope, starting from the turn now being served. A source with 300 pages and one with 5 are served a page each, round and round: the small one is complete after five rounds instead of waiting behind 300. A source that arrives later joins at the current round, not at the end. Topic and concept pages share a class for this reason: in a class of their own, concept pages would wait for every topic page of the whole load.

**Nothing waits for ever.** The classes are strict, and on a large load strict means days: no page while a plan waits, no upkeep while a page does. So every 30 seconds the tasks at the head of a class that have been ready longer than its patience move up one step (`promoteAged`): a page after an hour goes ahead of the plans of further sources; upkeep after six hours goes ahead of the pages, and after six more with the pages that have waited. One task a round at the default limits, a tenth of what the writing lane finishes (`AGED_SHARE`): the lower classes are sure of a small share whatever is ahead of them, and the order above still holds for the other nine tenths. Orders and corrections are not on the ladder and nothing is promoted past them. The patrol does not need it: it has its own lane and runs on time.

**Demand.** Every 30 seconds one worker asks which sources with work waiting are being read (`popularity.ts`, readers counted once a day each and halved every 14 days) and moves their plan, their overview and their next 5 pages ahead of the bulk, most read first. Nothing is created and nothing jumps ahead of corrections; a source read by one person does not reorder a collection; the rest of its pages follow 5 at a time as these are written. The question starts from what is read, a hundred sources at most, not from what is queued. Recipe refresh and the search for conflicting sources go by the same signal.

**Budget.** *Admin → Runners → Daily budget* sets how many tokens may be spent in a day (0: no limit) and what share of it is kept for corrections and orders (default 20%). Past the kept share, bulk writing waits; past the whole budget only orders start. It closes the writing lane only: reading in is never held, and files stay searchable. The console says how many tasks wait for the budget and when it opens again (midnight, server time). A task that has started finishes; the budget is checked when a task is taken, so a day can end a few pages over. What was spent is kept by the hour, written with each call, so the check does not read the day's calls.

**Pages across sources.** A concept page draws on every source that mentions the concept. Left alone, each new mention would rewrite it, from more evidence each time. Three rules (`conceptCall`, `chooseConceptDocuments`):

- *Written from twelve sources at most* (`CONCEPT_MAX_DOCUMENTS`): those where the planner found the concept defined before those that only mention it, the ones with more passages first. Twelve is where a source's share of the evidence budget (20,000 tokens) reaches the 1,500 it is never cut below; past it the prompt used to grow without limit. The other sources are listed under the page when it is shown (`compile/mentions.ts`, `otherMentions`), with no model called, so a new mention is on the page the moment it is found. On the corpus here no concept has more than seven sources, so no page changes; what the cap costs a page that does exceed it is that passages from the thirteenth source on are linked, not summarised.
- *Rewritten when there is something to add.* Up to twelve sources every new one changes what the page can say, so it is rewritten, once the load has gone quiet (no file being read, no plan waiting): while files are still coming another mention is on its way. A concept that waits for the quiet has no task in the queue and is written within a day even if the load never pauses.
- *Past twelve, at every doubling*: 24, 48, 96 sources. In between nothing is owed.

A concept that n sources mention is rewritten at most 11 + log2(n ÷ 12) times: 14 at a hundred sources, 20 at ten thousand, where it was once per mention. Corrections (a source revised or removed), orders and pages readers searched for are not subject to this. A page that is queued still waits 2 minutes after the last mention and at most 30 after the first, so a burst of mentions is one rewrite; and it waits only for the reading and planning of its own sources, not for their pages.

**Recipe changes.** When the instructions or the writing model change, pages written under the old recipe are rewritten a few per round (default 4 every 10 minutes, set beside the budget; 0 pauses), most read first, only while nothing else is waiting. At the default a hundred thousand pages take months. That is deliberate: raise the number, with a budget, when the change is worth what the first load cost. Pages people edited are not rewritten.

**Runners and workers.** The number of runners is set in the console. Worker processes share them evenly (8 runners and 2 workers: 4 each) and take over each other's share when one stops; `WORKER_MAX_SEATS` is only a cap for a small machine. The lanes' limits hold over all processes together. *Admin → Runners → At work now* shows each lane (running, limit, ready, set aside for later) and what its ready work is waiting on: room in the lane, a free runner, or the budget.

**Models per stage.** `LLM_MODEL_WRITE`, `LLM_MODEL_VERIFY`, `LLM_MODEL_PLAN`, `LLM_MODEL_ANSWER` choose a model for each stage. Verifying is half the input, writing most of the output; a cheaper verifier or a cheaper writer moves the bill accordingly, and the audit below says what it did to the pages. Changing the writing model is a recipe change.

**One task, one topic.** A task writes all the pages of one topic (its variants for different readers) and publishes them together. Smaller tasks (draft, verify, publish) would let a verifier run while another page drafts, but a draft would then have to be stored between them, a half-written page could be seen, and both steps wait on the same model, which the lane already keeps full. Larger tasks (a whole source) would end turn-taking between sources and repeat every page when one fails.

### What the model has already read

Whether the provider charges less for a prompt it has just seen was measured on 7 December 2026 with synthetic text against the hosted model in use (through a router that spreads one model over several upstream providers) and against our own vLLM server.

- It works: a second call that begins with the same 6,000 tokens was charged 77% less at one upstream (5,888 tokens reported as cached; cached input costs a fifth) and cached input cost about half at another. Two more upstreams reused a prefix sometimes or not at all. Reuse is counted in blocks of 256 tokens from 512 up, per upstream.
- The router sent consecutive calls to different upstreams, so a repeated prefix was often new to whoever received it. Asking for one upstream first (`LLM_EXTRA_BODY`: `"provider": {"order": ["<name>"], "allow_fallbacks": true}`) made every repeat a hit, eight calls at once included.
- `llm_calls.cached_tokens` read zero for the load measured above because the column did not exist yet when it ran. Since then calls came in bursts ten minutes apart (the patrol), started together, and found nothing kept.
- On vLLM the same prefix cut a 6,500-token call from 0.6 s to 0.06 s. Nothing is billed there; it is half a second of GPU per call.
- The writer and the verifier of one page now begin alike, to the letter: one system prompt for both, then the page's sources, then what the call is to do (`compile/prompts.ts`, `sourcesFirst`; recipe `2026-12-07.7`). A test checks that the two messages are the same up to the end of the sources (`test/shape.test.ts`).
- On vLLM that is enough. A prompt that shared only its first 3,000 tokens (of 3,940) with the one before it was answered in 115 ms instead of 315 ms, three rounds out of three, on our A100 server: vLLM reuses whatever two prompts have in common at their start. Nothing has to be set.
- At a hosted upstream it is not. Models that attend to part of a long text at a time (DeepSeek V4) keep what they have read as whole units, one at the end of each request, and a later prompt finds a unit only when it begins with all of it. Two prompts sharing their first 2,900 tokens and ending differently: nothing reused. The shared part sent alone first, then the two: 2,816 tokens reused by each. Over nine days in December, 5 to 10% of what the hosted model was sent was found kept, though every page's calls began with the same sources.
- So the shared part is now read ahead (`llm/ahead.ts`): sent by itself, for one token of reply, before the first of the calls that begin with it. On 23 December 2026 five providers of the model were each asked this way: all five then found the whole of it kept, and none to all of them without it; it was still kept after 280 seconds at all five and after 540 at three. What a provider does is learned from what it reports, prompts for JSON and for plain text are read ahead apart where a provider keeps them apart, and reading ahead stops for half an hour after six calls in a row that found nothing. Our own vLLM server is never asked to.
- With the sources kept, a check no longer has to carry as many lines as a prompt of its own is worth: 8 lines a call instead of 20, all calls at once instead of the first alone. The same 12 pages, written both ways: $0.0496 → $0.0439, the middle page 66 s → 42 s, 49% of the input found kept. Over 24 pages, four at once: $0.0895 → $0.0839 with 13% more written; lines with a citation up on 13 pages and down on 11, sources covered 0.89 → 0.90.
- How many calls and pages go on at once now follows the provider: 24 calls and 12 tasks where many upstreams serve the model (OpenRouter), 8 and 6 on a server of one's own (`LLM_CONCURRENCY`, `AGENTS`; docs/DEPLOY.md).
- Rewriting 35 pages under the new recipe (34 written by the model; one is a page people edited and was left alone) cost $0.0552, $0.00162 a page, against $0.0724 ($0.00207 a page) for the same pages' last writing: 599,000 tokens in instead of 637,000, 95,000 out instead of 117,000.
- A verifying reply that runs to its length limit is checked again in halves, and a single line is asked once more; a line that still has no verdict fails the check and holds the page for review. Of 1,246 verifying calls, 20 ran to the 6,000-token limit, all of them a model repeating itself: the same lines checked in halves needed 300 to 3,800 tokens in all. Those calls took 39 seconds each against 5, and were 7% of what verifying cost. A reply is now allowed only what its lines could need if every one were corrected in full (`verifyReplyCap`), so such a call stops sooner.

### What was considered and not done

| Idea | Why not |
| --- | --- |
| Let a cheap word-overlap check excuse lines from verification | Measured: 40% of the lines the verifier corrected, and 44% of those it removed, had 95% of their words in the cited source. The lines a lexical check would wave through are where the verifier earns its cost |
| Keep the verdict on a line that stands word for word over unchanged sources, and verify only the new lines of a rewrite | An amendment already verifies only the lines it touched (19 of 255 on concept pages, 85 of 325 on topic pages), and a rewrite skips the sections it carried over. Of the lines a rewrite does check again, about a fifth stand word for word. But a verifying call is its sources (85%), not its lines: a line left out saves forty tokens, and a call is saved only when every line stands, which the unchanged-inputs check already catches |
| Show the verifier only the passages a line cites | The lines of a page cite 95% of its sources by tokens (topic pages; 98% overviews, 86% concept pages), so there is little to leave out; a wrong citation is corrected by pointing at another passage, which must then be in view; and it would give every call different sources, where the same sources first is what a provider reuses |
| Keep the draft when a task is tried again | 7 of 1,065 writing tasks ran twice; everything they spent was 2.1% of the tokens, the repeated part about half of that |
| An hourly budget as well as a daily one | The lanes already bound the rate; one number an administrator can reason about is worth more than two |
| Seats set aside per lane | A lane with no work would hold runners idle. The limits bound each lane from above and the runners go where there is work |
| Promote by age into the order itself (priority minus waiting time) | The claim could no longer read the head of an index. Moving a bounded number of tasks up a class every round keeps it one |
| Order the first load by how often a source is referred to | Before pages exist there is nothing to count. Reading is the signal that exists from the first hour |
| Demand by passage | Clicks are recorded by page and source, not by passage |
| New wording for the writer against one-sentence sections and repeated statements | Tried on 12 topics, old against new: 8 → 5 thin sections, 2 → 2 repeats. Not enough to rewrite every page for. Repeats that are exact are now removed in code instead |

## Keeping it up at this size

The recurring jobs were measured on a database filled to ten thousand sources (`server/bench`: 136,000 pages, 369,000 revisions, 582,000 tasks; PostgreSQL 17 with shared_buffers 128 MB and work_mem 4 MB, so buffers say more than milliseconds). Each read the whole wiki every round; each now reads what changed.

| Job | Before, per round | After |
| --- | --- | --- |
| Patrol: pages under an older recipe | 1,169,570 buffers, 7.3 s | about 1,300 buffers per 100 pages looked at, 500 pages a round at most, nothing once the walk is done |
| Patrol: where links point, and how many point at each page | 15.5 million buffers, 51 s | 82,000 buffers for 600 changed pages, 3 when nothing changed; every link once a day (about 490,000) |
| Finding concept names in a source | 2,105 buffers, 532 ms a source | 53 buffers: the names are kept in memory and only new ones are read |
| The day's spending, read at every claim | 2,717 buffers | 2 |
| Removing a source: which revisions saw it | 79,610 buffers | 36 |
| Finished tasks | kept for ever: 582,000 rows | patrol rounds 7 days, other work 35 days, failures and plans kept; counted into `task_totals` before they go. 115,000 rows remain |

## Is it written well?

`pnpm cli audit` (in `server/`) reads every published page and counts what a reader would trip over, with no model: a lead that repeats the body, statements with no source, citations outside the page's sources, empty and one-sentence sections, tables that will not render, statements said twice, sources embedded mid-sentence, links to nothing and to the page itself, pictures cited and not shown, amendment marks without a record, pages that are another page again, and what the writing step itself removed. `--out file` saves the counts, `--baseline file` compares with a saved run and exits 1 if any check found more pages, `--pages file` writes every finding. Run it before and after changing a model or the instructions.

Under the pages it audits the queue (`eval/audit-queue.ts`): what is ready to start in each lane and class; any class that has had work ready for a day and started none of it (`starved`); whether the patrol is running on time; and how often each concept page was rewritten against what the rule allows for its sources, naming the pages over it.

On the corpus above (364 pages when the audit ran):

| Check | Pages | What it was |
| --- | ---: | --- |
| One-sentence section | 145 | The writer gives short passages their own heading. Low harm; not fixed (see the table above) |
| Lead repeats the body | 59 | 58 of them under the older recipe (18% of its pages), 1 of 37 under the current one, which writes such a lead again |
| Same statement twice | 42 | Half are exact repeats: a line added to cover a source was added again beside a carried copy at every rewrite. Now kept once (`tidy`); 23 pages remain, where a table cell is said again in prose |
| Statements removed when written | 22 | Lines with no source or a figure no source has. On one page a whole table went because its citation was in the sentence under it; rows now take that citation |
| Link back to the same page | 8 | A concept with no page of its own resolves to the section that covers it; that section is no longer offered the link |
| Source embedded in a sentence | 4 | Now moved under the sentence, or replaced by the name of the passage |
| Table that will not render | 3 | Written before tables were mended; a table missing only the rule under its header is now kept as a table instead of becoming a list |
| Longer than one sitting | 3 | Pages of forms and annexes, and one amendment page |
| Everything else (missing source, citation outside the sources, broken headings, raw markup, orphan marks) | 0–3 | |

Reading pages by hand found what counting cannot: decks with stock photographs get sentences describing the photographs, because the picture reader calls them photographs and not decoration and every passage must be covered; coverage patches sometimes land under the wrong heading; a concept page's lead can describe the page instead of defining the concept.

## What happens when

| | Today |
| --- | --- |
| The same file is uploaded again to its collection | Recognised by its hash; nothing is queued, nothing is spent |
| The same text in a new file (re-saved, another format) | A new version. Passages are matched by content, none differ, no page is marked for writing. Cost: parsing and linking, and an overview task that ends at "inputs unchanged". The same version in another format is filed under the existing one |
| A concept that hundreds of sources mention | Its page is written from the twelve that say most, and rewritten when the number of sources doubles. Every other source is listed under the page as soon as its mention is found |
| The same file in two collections | Two sources and two sets of pages, each with its collection's readers. That is what keeps access rules simple; it costs twice, and the audit lists the pairs (`title.shared`, `page.duplicate`) |
| A new version of a source | Only pages whose passages changed are amended, in the corrections class, at under half the cost of writing them |
| A source shrinks | Passages that are gone are struck from the pages that cited them, with an amendment mark; a topic left with no source is retired with its page |
| A source is removed | Its pages go; pages that also drew on other sources lose the revisions that saw it and are rewritten from what remains, as corrections |
| A page people edited, and its source changes | Amended around their lines; if that cannot be done the page is left alone and listed under *Admin → Edited pages* |

## What is not known

- **Concept pages at scale.** Here one in six concepts had a second source and so a page, and none had more than seven. The rules for concepts that many sources mention are tested as rules and against a database; no page here has yet been written from a choice of twelve among more, so how well such a page reads is not known.
- **Prefix reuse under load on vLLM.** The 115 ms against 315 ms above is from probes on an idle server. How much stays cached when many pages are written at once depends on the GPU memory left for it.
- **The model endpoint.** The days above assume it serves `LLM_CONCURRENCY` calls at once at the speed measured. A rate limit or one GPU changes days, not tokens.
- **Search and the database at a hundred thousand pages** are another matter (see the benchmark in `server/bench`).
- **The lanes, promotion, the demand pull, the budget and turn-taking** are tested against a database (`test/lanes.test.ts`, `test/schedule.test.ts`), the claim was measured with 176,000 tasks waiting, and the pipeline runs end to end with a stub model; they have not run under a real load of thousands of sources.
- **The audit's "after" figures** for the repairs above are from applying the repairs to the stored pages, not from rewriting them; pages take the repairs when they are next written.
