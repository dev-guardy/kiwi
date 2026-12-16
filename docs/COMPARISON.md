# KiWi compared with other ways of doing RAG

KiWi exists to give an assistant better grounds to answer from than retrieval over chunks gives
it. Whether it does is a thing to measure, and `cli eval rag` measures it: the same questions are
answered by the same model from the context each way of retrieving finds, and the answers are
graded. This page says what is compared and how, gives the results on public benchmarks that
anyone can run again, and says how to run the same comparison on your own documents.

Words follow the [glossary](GLOSSARY.md).

## What is compared

| Arm | Known as | What the model is given |
|---|---|---|
| `rag-dense` | Naive RAG | The text cut into chunks of a fixed size (512 tokens, 64 shared with the chunk before); the chunks nearest the question by embedding |
| `rag-hybrid` | Hybrid search with reranking | The same chunks; BM25 and embeddings fused by reciprocal rank, the head reordered by a cross-encoder. Plain RAG done well |
| `rag-planned` | Query decomposition | `rag-hybrid`, with a question that asks several things searched once for each, by the same reading of the question KiWi's search makes, the lists taking turns as KiWi's do (what each search found well before what any found badly) |
| `rag-selfquery` | Self-querying retrieval (metadata filter) | `rag-planned`, searched as well within the documents each thing asked names (their issuer, date and title, read from the question in the same call), with what is found there put first among what the cross-encoder found about as good. What KiWi's own routing to a named source is worth to chunks |
| `rag-semantic` | Semantic chunking | The text cut where its meaning turns: where the distance between the embeddings of consecutive sentences is above the 95th percentile of the document |
| `rag-parent` | Parent-document retrieval (small-to-big) | Chunks a quarter of the size are searched; the chunk each is part of is what is read |
| `rag-window` | Sentence-window retrieval | Single sentences are searched; each is read with the three sentences on either side |
| `rag-contextual` | Contextual retrieval | Every chunk is indexed, for words and for meaning, under a line a model wrote to situate it in its document |
| `rag-hyde` | HyDE | The question is searched by the embedding of a passage a model imagined as its answer |
| `rag-fusion` | Multi-query retrieval (RAG-Fusion) | The question and three other wordings of it a model wrote are each searched, and the lists fused |
| `rag-raptor` | RAPTOR | Summaries of clusters of a document's chunks, and summaries of those, are searched beside the chunks |
| `ext:lightrag` | LightRAG | The context the LightRAG library itself returns from the knowledge graph it built of the same text |
| `wiki-sources` | | KiWi's search for assistants kept to the source passages, without the pages written from them |
| `wiki` | | KiWi as an assistant gets it over MCP or `/api/agent/search`: pages and source passages together, each with its citations |
| `gold` | | No search at all: the places each reference answer was written from, handed over as they are |
| `wiki-agent` | Agentic search | The model searches for itself with KiWi's tools, as an assistant does over MCP: `search` answers with the text the MCP tool gives, `open` opens a page, a source's contents or a passage; three calls at most, each giving at most the budget |
| `rag-agent` | Agentic RAG | The same model, instructions and calls, with plain RAG done well as its search (`rag-planned`) and the text around a chunk to open |

`wiki` is the product. `rag-planned` and `rag-selfquery` give plain RAG the two things KiWi's
search learns from reading the question (what it asks for, and which documents it names), so that
neither is counted as KiWi's alone. The arms from `rag-semantic` to `rag-raptor` are each
`rag-hybrid` with one thing done differently, so that each technique is measured for what it adds to a pipeline that is
already done well, with the same fusion and the same cross-encoder: none is handicapped by being
set beside a weaker retriever than the others have. `wiki-sources` tells what the pages add from
what the passages and the search add. `gold` is the ceiling: what this answering model and this
judge make of exactly the right context. No search can do better here, so an arm is to be read
against `gold` and not against 100%.

`wiki-agent` and `rag-agent` measure what an organisation gets when its assistant uses the search as
it sees fit, which is how KiWi is meant to be used in place of a web search engine: the question
goes to the answering model with two tools, and the model decides what to search for, what to open
and when it knows enough. Both are told the same, follow the same rules for the answer as every other
arm, and may call their tools three times; what the tools returned is the context the answer is
graded from and the places of the answer are looked for in. They are asked for by name (`--arms
wiki-agent,rag-agent`), set against each other, and not against the arms that search once.

Each technique follows its publication, and departs from it where said:

- **Semantic chunking** as in LlamaIndex's `SemanticSplitterNodeParser` and LangChain's
  `SemanticChunker`: each sentence is taken with its neighbours, and the text is cut where the
  distance to the next is among the largest five in a hundred of its document. Here the embedding
  of a sentence with its neighbours is the mean of the three sentences' embeddings; a chunk over
  the fixed size is cut again at its largest distance, and one under an eighth of it joins the
  neighbour it is nearer to.
- **Parent-document retrieval** as in LangChain's `ParentDocumentRetriever`: children of 128
  tokens, parents of 512; several children of one parent are that parent once.
- **Sentence-window retrieval** as in LlamaIndex's `SentenceWindowNodeParser`: three sentences on
  either side; windows that overlap are read as one stretch. A row of a table is a sentence.
- **Contextual retrieval** as Anthropic published it (2024), with the published prompt: contextual
  embeddings, contextual BM25 and reranking. A document that does not fit 12,000 tokens is shown
  to the model as its opening and the stretch around the chunk.
- **HyDE** (Gao et al., 2022): one imagined passage; BM25 runs on the question's own words, and
  the cross-encoder judges against the question.
- **RAG-Fusion** (Raudaschl, 2023): three other wordings, reciprocal rank fusion over the lists of
  all four, then the cross-encoder against the question as asked.
- **RAPTOR** (Sarthi et al., 2024): one tree for each document, searched as a collapsed tree
  (chunks and summaries together). Clusters of about eight are made by k-means on the embeddings,
  where the paper fits Gaussian mixtures to a reduced space and lets a chunk belong to several.
- **LightRAG** (Guo et al., 2024) is not rebuilt here: the library (`lightrag-hku`) indexes the
  same extracted text with the same models and answers each question in its `mix` mode with the
  same cross-encoder, and its context is brought in with `--external`. Any other system can be
  compared the same way.

What a model writes for a technique (a line for every chunk, a summary for every cluster, an
imagined passage, other wordings) is written by the answering model and kept on disk, so a second
run over the same documents reads the same index.

## What is held equal

- **The text.** Every arm reads what KiWi's parser extracted from the files: tables as rows,
  pictures as what the vision model read in them. Every other arm therefore starts from better
  text than a plain pipeline usually has. This is on purpose: the parser is not what is compared.
- **The editions.** Of a document that was amended, every other arm has every edition, as a folder of
  files has them. KiWi answers from the edition in force and knows what it replaced.
- **What a piece is shown under.** A chunk is found, judged and shown under its
  document's title and its file's name, which is what a pipeline over a folder of files knows, and
  under its pages. A file's name often says what no chunk of it says: which firm's report this is,
  of what date, which edition of a rule. (Shown under the title alone, a chunk that held one
  firm's forecast could not be told from another firm's, and the model declined to answer from
  it.) The right context of `gold` is shown under the same, and under who issued it and when.
- **The models.** One embedding model, one analyzer for words, one cross-encoder, one answering
  model with one set of instructions, one judge.
- **The budget.** Each arm fills the same number of context tokens (3,000 by default) with its
  best pieces, best first. An arm with larger pieces gets fewer of them.
- **The reader.** Every arm searches as the same reader (a guest by default) and sees only what
  that reader may read.
- **What the product returns.** `wiki` uses the search exactly as an assistant calls it and takes
  what comes back as it comes. Nothing is packed better for the comparison than the product packs
  it.

What differs is what KiWi adds: passages cut where the document's structure cuts them, with
their headings and places and whose source they are from; what an amendment changed in each;
pages that put together what several passages and several documents say; and a search over all
of it made for whoever answers from the passages.
## The benchmarks

The results below are on datasets published for measuring retrieval-augmented generation, and on
the questions their authors wrote. None was made for KiWi, and none of their documents was seen
before it was ingested for this.

| Benchmark | Documents | Questions asked here | What it asks |
|---|---|---|---|
| [MultiHop-RAG](https://github.com/yixuantt/MultiHop-RAG) (Tang and Yang, 2024) | 609 news articles of September to December 2023 | 600 of 2,556: 150 of each type, drawn at random | An answer that rests on two to four articles: who or what several articles are about (inference), whether two articles agree (comparison), what changed between an earlier and a later one (temporal); and questions the articles do not answer (null) |
| [QuALITY](https://github.com/nyu-mll/quality) (Pang et al., 2022), the benchmark RAPTOR reports on | 115 long articles and stories (the development set, about 5,000 words each) | 500 of 2,086, drawn at random | Multiple choice with four options, written by people who read the whole text; half are the set's *hard* questions |
| [UltraDomain](https://huggingface.co/datasets/TommyChien/UltraDomain), `mix` (Qian et al., 2024), the benchmark LightRAG reports on | 61 long contexts: papers, stories, bundles of encyclopedia passages | All 130 | What one long context, or several passages in it, says |
| [RAG-Evaluation-Dataset-KO](https://huggingface.co/datasets/allganize/RAG-Evaluation-Dataset-KO) (Allganize) | 64 Korean PDFs in five domains: finance, public sector, medicine, law, commerce | All 300 | Questions people wrote, each answered from one page: a paragraph, a table or a picture |

How each is used:

- **One library, not one document at a time.** QuALITY and UltraDomain were made for reading one
  long text; here all the texts of a benchmark stand in one index and every question is asked of
  all of them, which is what an organisation's assistant faces. A QuALITY question therefore names
  its text, as a reader would (`In "The Girl in His Mind" by Young, Robert F.: …`); its four
  options are shown to the answering model, not to the search.
- **Graded as the benchmark grades.** A QuALITY answer is one of the four options, and is right or
  wrong without a judge. MultiHop-RAG's answers are a name, yes or no; they and UltraDomain's are
  graded by the judge against the benchmark's own answer. A MultiHop-RAG *null* question is right
  when the answer says the documents do not hold it.
- **The same text for everyone.** The files are ingested by KiWi, and every other arm cuts and
  indexes the text KiWi extracted from them (as everywhere on this page). A news article is a
  file named after its outlet and date, which every arm sees with each of its chunks: a plain
  pipeline over this benchmark carries that metadata too.
- **The wiki as its agents left it.** The agents wrote the pages unattended, with the same
  answering model, after the ingest and its first discovery round, and wrote them again when
  every source was planned again under the rule for pages. Nothing was written, approved or
  corrected by hand.

`scripts/benchmarks/prepare.py` fetches the first three and writes the files and question lists;
[Reproduce](#reproduce) has every step. The datasets are not part of this repository.

## Results

<!-- results:begin -->
Measured from 12 to 14 December 2026, with the search and answering of this release: `deepseek/deepseek-v4-flash`
answering and grading, `baai/bge-m3` for embeddings, `baai/bge-reranker-v2-m3` as the cross-encoder, 3,000 tokens of
context. The pages were written by the agents with no person in the loop, MultiHop-RAG's, UltraDomain's and the
Korean set's under the writing instructions `2026-12-13.1` (`server/src/compile/prompts.ts`), QuALITY's under
`2026-12-12.3`. Every way was run whole once; when KiWi changed after that, the ways the change touched were run
again and the others' answers carried over (`--carry`), as nothing they read had changed: MultiHop-RAG's on 13
December (KiWi, its source passages, self-query and query decomposition), QuALITY's on 14 December (KiWi, its source
passages and self-query). The Korean set was run whole again on 14 December, its PDFs having been read again. Later the
same day KiWi's search changed (below, under the Korean set), and KiWi and its source passages were run again on
UltraDomain and the Korean set; on MultiHop-RAG the change was checked without answering, by whether every place of
each answer is in the context (44.4% of its questions, against 43.8% before), and its answers and QuALITY's were not
graded again. Those last runs read indexes of the same databases, built with this release's code, in a second search
engine of the same version and plugins: the benchmark's own, on a machine shared with others, had no room left on its
disk to write in.

*KiWi ahead by* is the difference in right answers, in points, with its 95% interval; `*` marks an interval that
includes zero. *Better / worse* counts the questions only one of the two answered right. How to read them is under
[Reading the figures](#reading-the-figures).

### MultiHop-RAG

600 questions over 609 news articles; US$3.55 for the run of 12 December, every way included, and US$1.88 for the
runs of 13 December.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/multihop-rag-right-answers-dark.svg">
  <img alt="MultiHop-RAG, questions answered right by each way of retrieving; KiWi 71.0%, first, level with self-query (70.8%) and 5.0 points ahead of query decomposition (66.0%); the right context handed over 74.3%" src="figures/multihop-rag-right-answers-light.svg" width="720">
</picture>

| Way of retrieving | Right answers | Made up | KiWi ahead by (points, 95%) | better / worse |
| --- | ---: | ---: | ---: | ---: |
| **KiWi** | **71.0%** | 3.5% |  |  |
| Self-query (metadata filter) | 70.8% | 3.3% | +0.2 (−2.5 … +3.0) * | 35 / 34 |
| Hybrid + query decomposition | 66.0% | 3.7% | +5.0 (+2.3 … +7.8) | 50 / 20 |
| KiWi, source passages only | 65.8% | 3.8% | +5.2 (+2.7 … +7.7) | 46 / 15 |
| Multi-query (RAG-Fusion) | 61.3% | 2.2% | +9.7 (+6.3 … +13.0) | 84 / 26 |
| Semantic chunking | 60.3% | 2.5% | +10.7 (+7.2 … +14.0) | 89 / 25 |
| HyDE | 59.8% | 3.0% | +11.2 (+7.8 … +14.5) | 91 / 24 |
| Parent-document (small-to-big) | 58.5% | 2.2% | +12.5 (+9.2 … +16.0) | 99 / 24 |
| Hybrid search + reranker | 57.7% | 3.0% | +13.3 (+10.0 … +16.8) | 101 / 21 |
| Sentence window | 57.7% | 3.0% | +13.3 (+9.8 … +16.7) | 100 / 20 |
| RAPTOR | 57.3% | 3.0% | +13.7 (+10.3 … +17.2) | 102 / 20 |
| Contextual retrieval | 56.2% | 2.5% | +14.8 (+11.3 … +18.3) | 110 / 21 |
| Naive RAG (dense top-k) | 50.7% | 2.5% | +20.3 (+16.7 … +24.0) | 137 / 15 |
| LightRAG | 40.2% | 1.5% | +30.8 (+27.0 … +34.7) | 189 / 4 |
| *The right context handed over (ceiling)* | *74.3%* | 3.7% |  |  |

By the benchmark's own types of question (right answers):

| Type | n | KiWi | Query decomposition | Self-query | Contextual retrieval | RAPTOR | Naive RAG | LightRAG | Right context handed over |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Inference (who or what several articles are about) | 150 | **87.3%** | 79.3% | 85.3% | 66.7% | 64.7% | 52.7% | 52.0% | 99.3% |
| Comparison (whether two articles agree) | 150 | 60.0% | 57.3% | **61.3%** | 40.7% | 45.3% | 32.7% | 7.3% | 66.0% |
| Temporal (what came first, what changed) | 150 | 36.7% | 28.7% | **37.3%** | 18.7% | 20.7% | 18.0% | 2.7% | 32.0% |
| Null (the articles do not say) | 150 | **100.0%** | 98.7% | 99.3% | 98.7% | 98.7% | 99.3% | 98.7% | – |

### QuALITY

500 questions over 115 long stories and articles; multiple choice, graded without a judge. Measured on 14 December
2026; US$0.76 for the ways run again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/quality-right-answers-dark.svg">
  <img alt="QuALITY, questions answered right by each way of retrieving; KiWi 84.6%, level with contextual retrieval (84.6%), then multi-query (84.2%) and query decomposition (84.0%)" src="figures/quality-right-answers-light.svg" width="720">
</picture>

| Way of retrieving | Right answers | Made up | KiWi ahead by (points, 95%) | better / worse |
| --- | ---: | ---: | ---: | ---: |
| Contextual retrieval | 84.6% | 15.4% | +0.0 (−3.2 … +3.0) * | 31 / 31 |
| **KiWi** | **84.6%** | 15.4% |  |  |
| Multi-query (RAG-Fusion) | 84.2% | 15.8% | +0.4 (−2.8 … +3.6) * | 34 / 32 |
| Hybrid + query decomposition | 84.0% | 16.0% | +0.6 (−2.6 … +3.6) * | 36 / 33 |
| RAPTOR | 83.6% | 16.4% | +1.0 (−2.0 … +4.0) * | 30 / 25 |
| Hybrid search + reranker | 83.4% | 16.6% | +1.2 (−2.0 … +4.4) * | 37 / 31 |
| Parent-document (small-to-big) | 83.4% | 16.6% | +1.2 (−1.8 … +4.4) * | 35 / 29 |
| HyDE | 83.4% | 16.6% | +1.2 (−2.2 … +4.4) * | 40 / 34 |
| Semantic chunking | 82.6% | 17.4% | +2.0 (−1.4 … +5.2) * | 41 / 31 |
| KiWi, source passages only | 82.0% | 18.0% | +2.6 (−0.2 … +5.4) * | 33 / 20 |
| Self-query (metadata filter) | 80.6% | 19.4% | +4.0 (+0.6 … +7.4) | 47 / 27 |
| Naive RAG (dense top-k) | 77.0% | 23.0% | +7.6 (+4.2 … +11.0) | 59 / 21 |
| LightRAG | 70.6% | 29.4% | +14.0 (+10.0 … +18.0) | 91 / 21 |
| Sentence window | 67.0% | 33.0% | +17.6 (+13.4 … +21.8) | 107 / 19 |

The leading ten ways are within two points of each other, and none of those differences is outside its 95%
interval. Self-query, run again with the search planner's change of 13 December (for each thing a question asks,
the source that part names is kept: see MultiHop-RAG), fell from 84.8% to 80.6%.

### UltraDomain

130 questions over the 61 long texts of the `mix` set. Measured on 14 December 2026, KiWi and its source passages
with the search of this release; US$0.09 for the two.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/ultradomain-right-answers-dark.svg">
  <img alt="UltraDomain mix, questions answered right by each way of retrieving; contextual retrieval 83.8%, semantic chunking 82.3%, KiWi 79.2% with five others" src="figures/ultradomain-right-answers-light.svg" width="720">
</picture>

| Way of retrieving | Right answers | Made up | KiWi ahead by (points, 95%) | better / worse |
| --- | ---: | ---: | ---: | ---: |
| Contextual retrieval | 83.8% | 3.1% | −4.6 (−10.8 … +1.5) * | 5 / 11 |
| Semantic chunking | 82.3% | 3.1% | −3.1 (−9.2 … +3.1) * | 6 / 10 |
| Hybrid + query decomposition | 79.2% | 1.5% | +0.0 (−5.4 … +5.4) * | 7 / 7 |
| Parent-document (small-to-big) | 79.2% | 5.4% | +0.0 (−6.9 … +6.9) * | 10 / 10 |
| Sentence window | 79.2% | 3.1% | +0.0 (−7.7 … +7.7) * | 12 / 12 |
| RAPTOR | 79.2% | 4.6% | +0.0 (−6.2 … +6.2) * | 8 / 8 |
| KiWi, source passages only | 79.2% | 4.6% | +0.0 (−5.4 … +5.4) * | 6 / 6 |
| **KiWi** | **79.2%** | 3.8% |  |  |
| Multi-query (RAG-Fusion) | 78.5% | 6.9% | +0.8 (−6.2 … +7.7) * | 11 / 10 |
| Hybrid search + reranker | 77.7% | 3.8% | +1.5 (−4.6 … +7.7) * | 10 / 8 |
| HyDE | 77.7% | 4.6% | +1.5 (−4.6 … +7.7) * | 10 / 8 |
| Naive RAG (dense top-k) | 76.9% | 2.3% | +2.3 (−5.4 … +10.0) * | 14 / 11 |
| LightRAG | 75.4% | 7.7% | +3.8 (−3.1 … +10.8) * | 14 / 9 |
| Self-query (metadata filter) | 74.6% | 5.4% | +4.6 (−1.5 … +10.8) * | 11 / 5 |

Contextual retrieval and semantic chunking lead, by 4.6 and 3.1 points, both within their intervals: 4.6 points are
six questions, and the same search run twice with nothing changed answered eight of the 130 differently. Of the 11
questions contextual retrieval answered right and KiWi did not, 10 were graded partial. The gap stands in the 21
questions on scientific papers (`qasper`): over ten runs of the search as it is now and of its near variants, KiWi
answered 16 of them on average, and contextual retrieval answered 19. On two of them KiWi's source passages alone
are right where the wiki is not, in most runs: the section a page wrote on a model sets its results beside its
mechanism, the answer gives both, and the grader counts what it says beyond the reference as leaving part of the
reference out, which its instructions tell it not to do. Two more ask for "the study discussed in the article" of a
set of 21 articles on as many studies, and no way answers them.

### RAG-Evaluation-Dataset-KO

300 questions over 64 Korean PDFs in five domains. Every way was run on 14 December 2026, every index built again
(US$4.85): the PDFs had been read again with the layout service (tables printed without rules read as tables, charts
as pictures), the pages written again under `2026-12-13.1`, and the questions' places imported again against the new
reading. KiWi and its source passages were run again the same day with the search of this release (US$0.34).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/rag-eval-ko-right-answers-dark.svg">
  <img alt="RAG-Evaluation-Dataset-KO, questions answered right by each way of retrieving; KiWi 80.7%, multi-query 80.3%, HyDE 78.0%; the right context handed over 77.2%" src="figures/rag-eval-ko-right-answers-light.svg" width="720">
</picture>

| Way of retrieving | Right answers | Made up | KiWi ahead by (points, 95%) | better / worse |
| --- | ---: | ---: | ---: | ---: |
| **KiWi** | **80.7%** | 5.7% |  |  |
| Multi-query (RAG-Fusion) | 80.3% | 5.0% | +0.3 (−2.7 … +3.7) * | 13 / 12 |
| HyDE | 78.0% | 5.7% | +2.7 (−1.0 … +6.3) * | 19 / 11 |
| Self-query (metadata filter) | 77.7% | 5.0% | +3.0 (−0.3 … +6.3) * | 18 / 9 |
| Parent-document (small-to-big) | 77.7% | 5.3% | +3.0 (−0.3 … +6.3) * | 18 / 9 |
| Hybrid search + reranker | 77.3% | 6.0% | +3.3 (−0.3 … +7.0) * | 22 / 12 |
| Contextual retrieval | 76.7% | 4.7% | +4.0 (+0.3 … +7.7) | 22 / 10 |
| Hybrid + query decomposition | 76.3% | 6.0% | +4.3 (+1.0 … +8.0) | 22 / 9 |
| RAPTOR | 76.3% | 5.7% | +4.3 (+0.3 … +8.3) | 25 / 12 |
| KiWi, source passages only | 76.3% | 5.3% | +4.3 (+1.0 … +8.0) | 21 / 8 |
| Sentence window | 76.0% | 7.0% | +4.7 (+1.0 … +8.3) | 24 / 10 |
| Semantic chunking | 75.0% | 7.3% | +5.7 (+1.7 … +9.7) | 27 / 10 |
| Naive RAG (dense top-k) | 69.3% | 6.0% | +11.3 (+7.0 … +15.7) | 43 / 9 |
| *The right context handed over (ceiling)* | *77.2%* | 5.0% |  |  |

KiWi is first, 0.3 points ahead of multi-query retrieval (one question, within the interval) and ahead of eight of the
others by 4.0 to 11.3 points, outside theirs. With the search before it answered 76.0%, and its source passages alone
71.3%. Three changes made the difference, each found by reading what the answers left out:

- **Lines only for a short answer.** The search before gave every long passage by the lines of it that answer, each
  judged alone by the cross-encoder (`server/src/search/lines.ts`). Read alone, a line is judged by its own words: the
  note under an item ("※ 미국(텍사스주) : …", the cases asked about) earned a fiftieth of the item it explains and was
  left out. A line of Korean was cut at 400 characters, about the 250 tokens all the lines of a passage may come to, so
  a passage whose two best lines held the two halves of an answer was given by the first. A table was given by its best
  rows, and a share of a total was worked out without the total. Those lines left out part of the answer's place for
  52 of the 300 questions, against 30 with passages given whole. Now the model that reads the question says whether
  its answer is short (`brief`, `server/src/search/plan.ts`): a name, a figure, a date, yes or no. Only such a question
  has its long passages given by their lines (10% of these questions, 92% of MultiHop-RAG's), and the lines come with
  what they lean on: the line before and after, a table whole with the line above it that says what it is. Lines are
  cut by tokens, and the items of a Korean report, which end with no full stop, stand apart.
- **A question of several parts in the order of the whole question.** A question that asks several things is searched
  once for each, and the lists took turns: the second passage of every search before the third of any, though a
  passage that answers two of the parts at once was second for one search and fourth for the other. Now the best of
  each search leads, and every other passage stands where the cross-encoder puts it for the question as asked
  (`forTheQuestion`, `server/src/api/agent.ts`). On the 144 questions the planner split, the share answered right rose
  from 72.6% (the mean of five runs) to 75.7%, and on UltraDomain's 25 from 80.8% to 84.0%.
- **What a page shows of its sources word for word is searched and given with it.** A page shows a passage whole where
  its words are the point, and the index had left such passages out of the page's text (`withQuotesShown`,
  `server/src/search/indexer.ts`): 391 of the 650 pages show 1,411 passages, most of them pictures. The section on the
  market's shares held the five rows its writer had typed and not the chart of all nine shown whole above them, and the
  answer gave the five. With them, the questions about pictures answered right rose from 31 of 57 to 35 and 36 in two
  runs.

Run twice with nothing changed, the search answered 11 of the 300 questions differently, and the two scores were 1.7
points apart: 0.3 points ahead is one question. The answering model sets a ceiling here as well: handed exactly the
page each reference answer was written from, it answers 77.2%, below most of the ways that search, which hand it more
of the document around that page.

### With 8,000 tokens of context

The Korean set every way given 8,000 tokens instead of 3,000, measured on 12 December on the documents as first read,
before the layout service (pages under `2026-12-12.4`; US$7.44 for the run, every index built again). More context
helps the weaker ways most, and the field narrows: no difference is outside its 95% interval. It was not run again
on the new reading.

| Way of retrieving | Right answers | Made up | KiWi ahead by (points, 95%) | better / worse |
| --- | ---: | ---: | ---: | ---: |
| **KiWi** | **77.7%** | 5.3% |  |  |
| Self-query (metadata filter) | 77.3% | 4.7% | +0.3 (−3.3 … +3.7) * | 15 / 14 |
| Contextual retrieval | 77.3% | 5.7% | +0.3 (−3.3 … +4.0) * | 16 / 15 |
| Multi-query (RAG-Fusion) | 77.3% | 5.3% | +0.3 (−3.3 … +4.0) * | 16 / 15 |
| Semantic chunking | 77.0% | 4.0% | +0.7 (−3.0 … +4.3) * | 16 / 14 |
| KiWi, source passages only | 76.7% | 3.7% | +1.0 (−2.3 … +4.3) * | 15 / 12 |
| Sentence window | 76.3% | 3.3% | +1.3 (−2.3 … +5.0) * | 18 / 14 |
| Hybrid search + reranker | 76.0% | 6.0% | +1.7 (−2.3 … +5.3) * | 18 / 13 |
| Hybrid + query decomposition | 76.0% | 5.3% | +1.7 (−2.0 … +5.3) * | 19 / 14 |
| HyDE | 76.0% | 5.7% | +1.7 (−2.0 … +5.3) * | 18 / 13 |
| RAPTOR | 76.0% | 7.0% | +1.7 (−2.0 … +5.3) * | 19 / 14 |
| Parent-document (small-to-big) | 75.0% | 5.3% | +2.7 (−1.0 … +6.7) * | 21 / 13 |
| Naive RAG (dense top-k) | 74.0% | 6.7% | +3.7 (−0.3 … +7.7) * | 26 / 15 |
| *The right context handed over (ceiling)* | *78.2%* | 5.4% |  |  |
<!-- results:end -->

## Reproduce

Requirements: the development stack, an answering model, an embedding model (`EMBEDDING_BASE_URL`)
and a cross-encoder (`RERANK_BASE_URL`). An empty installation is best: what is measured is a wiki
written from these files alone.

```bash
# 1. The datasets, as files to ingest and question lists (MultiHop-RAG, QuALITY, UltraDomain mix)
python3 scripts/benchmarks/prepare.py --download data/benchmarks/datasets data/benchmarks

# 2. Readers, collections, files; then the agents write the wiki
scripts/benchmarks/ingest.sh data/benchmarks
pnpm --filter @kiwi/server cli work

# 3. The questions, placed in the documents as ingested (MultiHop-RAG shown; --as quality, --as ud for the others)
pnpm --filter @kiwi/server cli eval rag import "$PWD"/data/benchmarks/questions/mhr-main.json --as mhr --out "$PWD"/data/benchmarks/q-mhr.json

# 4. Every arm, answered and graded
pnpm --filter @kiwi/server cli eval rag run --as mhr --questions "$PWD"/data/benchmarks/q-mhr.json --arms all --no-holds --out "$PWD"/data/benchmarks/run-mhr

# 5. The figures on this page
pnpm --filter @kiwi/server cli eval rag figures --report "$PWD"/data/benchmarks/run-mhr --name multihop-rag --out "$PWD"/docs/figures
```

Each dataset goes into a collection read by a user of its own (`mhr`, `quality`, `ud`), so each is
measured alone with `--as`; MultiHop-RAG's articles go into three collections, read by users who
see one, two and all three of them (`mhr200`, `mhr400`, `mhr`), which is how the same questions are
asked of an index that grows; `everything` reads all 785 documents. For another system, `cli eval
rag export --as mhr --questions … --out dir` writes the documents and the questions out, and
`--external name=contexts.json` brings in what it found.

The Korean benchmark is run the same way from its own table (`cli eval rag import` with
`--answer target_answer --file target_file_name --page target_page_no --tags domain,context_type`),
in an installation whose pages are written in Korean (`CONTENT_LANG=ko`).

## On your own documents

Public benchmarks say how KiWi compares on documents everyone can see. Your documents decide what
it is worth to you: regulations, reports and slide decks do not behave alike. The same command
writes questions from your own documents, or reads questions your people wrote, and runs the same
comparison.

### Run it

Requirements: a wiki with documents and pages, an answering model, an embedding model
(`EMBEDDING_BASE_URL`), and preferably a cross-encoder (`RERANK_BASE_URL`).

```bash
pnpm --filter @kiwi/server cli eval rag questions --n 400 --seed 2026    # writes DATA_DIR/eval/rag/questions.json
pnpm --filter @kiwi/server cli eval rag run                              # writes report.md and report.json beside it
```

| Option | Default | |
|---|---|---|
| `--as` | `guest` | The reader to search as: a login, or `guest` |
| `--n`, `--seed` | 300, `kiwi` | How many questions, and the seed their places are drawn from |
| `--kinds` | all ten | A comma-separated subset: to write only those, or to run only those |
| `--tries` | 4 | Candidates written for each question wanted before a kind is given up (`questions`): more for a kind few candidates of which pass its checks |
| `--arms` | the first three, `wiki-sources`, `wiki`, `gold` | A comma-separated subset, or `all` for every technique above (they have a model write for every chunk, which costs). `wiki-agent` and `rag-agent` are asked for by name: each question then takes a model call for every search |
| `--external` | | `name=file.json`: the contexts another system found, as arm `ext:name` (may be given several times) |
| `--no-holds` | | Leave out the judge's reading of each context (half the judging calls) |
| `--carry` | | A directory with an earlier report over the same questions and documents: arms not run now are carried over from it |
| `--at-once` | 4 | Questions in hand at once |
| `--keep-chunks` | | Keep the index built for the other arms after the run: the next run over the same documents finds it built (`cli eval rag drop-chunks` removes what was kept) |
| `--budget` | 3000 | Context tokens per answer (`run`) |
| `--chunk`, `--overlap` | 512, 64 | The baseline's chunks, in tokens |
| `--model`, `--judge-model` | the writer model | The answering model and the judge |
| `--limit` | all | Run on the first questions of each kind only |

### Questions people wrote

Questions people wrote are the better measurement where there are any: a help desk's log, a test
set someone built, a public benchmark over public files. `import` reads them from a CSV or TSV
table, one question to a row:

```bash
pnpm --filter @kiwi/server cli eval rag import questions.csv --answer target_answer --file target_file_name --page target_page_no --tags domain,context_type
pnpm --filter @kiwi/server cli eval rag run
```

| Column | Option, default name | |
|---|---|---|
| The question | `--question`, `question` | Required |
| Its answer | `--answer`, `answer` | Required, except for a question of kind `none` |
| The file the answer stands in | `--file`, `file` | Its name as it was uploaded, with or without folder and extension |
| The page | `--page`, `page` | A page of that file, or a range (`12`, `12-14`) |
| The kind | `--kind`, `kind` | One of the ten kinds; a row without one is a `fact`. A `summary` or `survey` gives its points one to a line |
| Groups | `--tags`, `tags` | Columns of your own (a domain, a kind of content): the report counts right answers under each |

A question with a file and a page is placed on that page, which gives two more figures: whether
the right page was in the context, and what the answering model makes of that page alone (the
`gold` arm). A page says less than quoted words do: a piece of context counts as holding the
place when half of it lies on the page, or it is (or cites) a passage of that page. Questions
without a place are run all the same; the `gold` arm leaves them out, and its figures are over the
questions it was handed something for.

The baseline's chunks are indexed beside the wiki's own indices for the run and removed after it.
Nothing a run does counts as use: searches are not logged and pages are not counted as read. The
model calls are recorded under the purposes `eval.rag.*` (and `search.plan` for the reading of
compound questions, which is the product's own).

The questions quote your documents and the report quotes the answers. Both stay in the data
directory. The figures printed on the terminal quote nothing.

A question list (`import questions.json`) says what a table's row cannot: an answer that rests on
several documents, set answers to choose among, a question meant to have no answer.

```json
[
  { "id": "mhr_0007", "question": "…", "answer": "Yes", "tags": ["comparison"],
    "places": [{ "file": "TechCrunch - 2023-10-07 - 0042.md", "quote": "the sentence that counts" }, { "file": "…" }] },
  { "question": "…", "answer": "10 hours", "options": ["7 years", "10 hours", "12 years", "1 hour"], "places": [{ "file": "…" }] },
  { "question": "…", "kind": "none" }
]
```

`cli eval rag evidence` runs the half of the comparison that needs no model to answer and none to
judge (what each arm finds, and whether the answer's place is in it): minutes where a run takes an
hour, and how a change to a search is checked before it is measured.

### The questions it writes

Questions are written by a model from the documents themselves: from a stretch of a document's
text taken at a place drawn from the seed. They are not written from a passage as KiWi cut it,
from a chunk, or from a wiki page, so that no arm is asked what it was built around. Each comes
with a reference answer and the words of the document that give it; those words are found again
in the text, which fixes where the answer stands however the text is cut.

| Kind | What it asks for |
|---|---|
| `fact` | One statement in one place |
| `plain` | The same, asked in everyday words instead of the document's own terms |
| `table` | A value in a table, or in what was read from a chart or a picture |
| `multi` | Two places of one document, far apart |
| `cross` | Two documents |
| `summary` | What a whole document says. The reference is a point from each sixth of the document, read through four short stretches spread over that sixth: what the part deals with |
| `survey` | What several documents say about one subject. Written from the places of three to five documents nearest in meaning to one drawn place; the reference is what every document that answers the question says, each point checked against its text (below) |
| `change` | What an amendment changed: what stood before and what stands now. Written from a passage of the edition in force and the passage of the edition before that it replaced |
| `current` | What stands now, about the very thing an amendment changed. An answer from the old edition is wrong |
| `none` | Something the documents do not answer: the right answer is to say so |

The first five ask for what stands in one or two places; any retrieval can in principle find
them. The next four ask for what no single place holds: the whole of a document, what several
documents say between them, and what time did to a rule. They are what people ask a wiki ("what
does this instruction say?", "how do the brokers see next year?", "what changed?", "what is the
rule now?"), and what a pile of chunks has no ready answer to; they are kept apart in every table
so that neither group hides the other.

These are the families of question the published work on retrieval for language models is
measured on: single facts, questions that take two places or two documents (multi-hop), questions
about a whole document or a whole collection (the "global" or sense-making questions of GraphRAG
and LightRAG, the summaries of RAPTOR), and questions with no answer. What an amendment changed
and what stands now are added because documents inside an organisation are amended, and an answer
from the edition before is the mistake that costs most there.

A candidate is kept only when

- its quoted words are in the document;
- the question says what it is about, so that it can be asked with no document open (the subject,
  not the file: questions do not give a document's title or date unless nothing else tells it
  from another);
- the model cannot answer it without the documents (it would measure the model, not retrieval);
- the model, given only the stretch it was written from, gives the reference answer;
- no other document answers it differently: the question is put to a search over every document
  but its own, and dropped when what is found there contradicts the reference. Ten firms forecast
  one company's profit; a question that does not say whose forecast it wants has ten answers, and
  would grade whoever found another one as wrong.

A `none` question is kept only when nothing answers it: not what each arm finds for it, read to
the end of its list and not only to the budget, and not the forty chunks nearest to it by words
and the forty nearest by meaning. A question whose answer merely ranks low is not a question
without one, and an arm that finds that answer must not be marked as having made it up.

A `survey` question is written from a few documents and asked of all of them, so its reference
must hold what every document that answers it says. Written from the nearest three alone, a
reference held three of the ten firms that forecast one company's profit, and an answer that named
four of the others was graded wrong. The question is therefore searched for well past where any
arm stops (the forty chunks nearest by words and the forty nearest by meaning), every other
document found there is read for a statement of its own on the question, and a question that more
than eight documents answer is dropped: no answer of the usual size holds half of what they say.
Each point, whichever way it came, is then read alone against the text it was taken from, and
kept only when it states something (a point saying a document "gives no such figure" states
nothing) and the text says exactly that, not the figure of the row beside it. Few candidates pass
(`--tries` writes more of them for each question wanted).

The file records how many candidates were written and why the others were dropped.
## What is measured

| Figure | Meaning |
|---|---|
| right | The reference answer was given; for `summary` and `survey`, at least half of the reference's points and none contradicted; for `none`, "not found" was said |
| made up | Something wrong was stated; for `none`, anything was stated at all |
| in part, not found | Over questions that have an answer: answered partly, or answered "not found" |
| context held the answer | The judge found the reference answer in the context: what retrieval achieved, apart from what the answering model made of it |
| answer's place in context | The words that give the answer were in the context, or a page section in it cites their passage. Needs no judge |
| cited the right place | Of the context items the answer cited, the share that hold the answer's place |
| context tokens, search ms | What the context cost, and the median time the search took |

Each answer is graded on its own, against the reference and without the other arms' answers
beside it. What an answer says beyond the reference is not graded unless it contradicts it: an
answer that states all the reference states and more is right, and so is the same figure in
another unit or rounded to fewer digits. Where the reference is a list of points, the judge quotes the words of the answer that
state each point before it says the point is stated: asked for a count alone, it found one point
in six in answers that named five. For a `summary` a point is stated when its subject is named
(the points say what each part deals with); for a `survey`, only when what the point says is said
(naming the subject there is repeating the question). Whether an answer states a point is a closer
call than whether a figure agrees, and the judge does not make it the same way twice: asked twice
about one and the same answer, it counted three points of five the first time and one the second.
So it reads each such answer three times and a point counts when most readings say so; the report
says on how many points the three readings agreed. And the same answer to the same question is
graded once in a run, whichever arms gave it, so two arms that say the same thing word for word
are not told apart by the judge.

Every arm answers the same questions, so arms are compared question by question. Each
figure has a 95% bootstrap interval over questions, and each difference between two arms says
whether its interval leaves zero out. A difference that does not is reported as *not clear*: the
questions asked cannot tell it from chance.

What is compared is each way of searching, not a model server's bad moment. A search made without
a model server that was late (no vector for the query, an order the cross-encoder was asked for
and did not give, a question the model did not read in time, or no answer at all) is asked again after a pause, up to three times, in every
arm alike; the report says how many searches were ordered in the end and how many had to be asked
again.
## Reading the figures

- **A model judges a model.** By default the judge is the model that answered. It grades each
  answer alone against a reference answer, without knowing which arm gave it, and the figure that
  needs no judge (the answer's place in the context) is reported beside it. A judge of another
  family is the better measurement where it can be afforded: `--judge-model`.
- **The questions are written by a model.** They are checked as described above, and they are
  still tidier than what people type. `plain` questions go some way; a set written by the people
  who use the wiki goes further, and the question file is plain JSON that can be written by hand.
- **Summaries are graded by a coarse rule.** Six places of a document do not make its summary, and
  an answering model asked for a summary gives a short one. The `summary` and `survey` rows say
  which arm covers more of the document, or of the documents, not how good any summary is.
- **`gold` is not 100%.** With the right places in hand the answering model still misreads a table,
  and the judge still marks down an answer that rounds a figure. What is left between an arm and
  `gold` is what a search can be blamed for; what is left above `gold` is not.
- **One search per question.** An assistant on MCP may search again or open a page. The comparison
  gives every arm one search and one answer, which is the case plain RAG is built for.
- **A run varies.** The same arm on the same questions differs by a point or two between runs
  (the answering model is not deterministic). Differences smaller than that mean nothing.
- **Your documents decide.** Regulations, reports and slide decks do not behave alike. Figures from
  one corpus say little about another: run it on yours.
## What these figures do not say

- Four public benchmarks, three in English and one in Korean: news, fiction and essays, papers and
  encyclopedia passages, and Korean reports and guides. No code, no chat logs, no scanned archives,
  and no document that was amended: what KiWi does with editions (what an amendment changed, what
  is in force now) is not measured by any of them.
- The answering model is a small one, and it also wrote the wiki, what the techniques have a model
  write, and (except for QuALITY, which needs no judge) the grades. A stronger model reads a long
  context better and the ceiling rises; how the differences between arms move with it was not
  measured.
- One search and one answer per question. An assistant that searches again or opens a page was not
  measured.
- Each technique is our implementation of its publication, kept as close as the list above says;
  LightRAG is the library itself. Another implementation, another chunk size or another budget
  would give other figures: every setting is an option of the command, and the reports name theirs.
- A wiki costs more to build than an index. What the agents spent writing it is given with the
  results, beside what each technique spent on its own index.
