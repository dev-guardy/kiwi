# Deployment

How to bring KiWi up on one server with Docker Compose and run it, on a network with internet access and on a closed one. Run every command from the folder that holds `compose.yaml`.

The commands for the KiWi stack were run and confirmed on Docker Engine 27.5.1 and Docker Compose 2.32.4. Building the images needs BuildKit (the default builder from Docker 23). The model stack (`compose.models.yaml`) was run on one NVIDIA GPU server with the vision model, embeddings and reranker; its optional writer profile is the least exercised part, because development ran the writer on a separate endpoint.

## What runs

| Service | Image | What it does | Storage (volume) |
| --- | --- | --- | --- |
| `web` | `kiwi-web` | nginx. Serves the app (static files) and passes `/api` and `/mcp` on to `api`. **The only published port** (8080 by default) | none |
| `api` | `kiwi-server` | HTTP API, MCP server | `data` |
| `worker` | `kiwi-server` | Reading files, writing, amending, indexing, the watched folder, the patrol | `data`, (watched folder) |
| `postgres` | `kiwi-postgres` | All primary data (sources, pages, permissions, the task queue) | `pg` |
| `opensearch` | `kiwi-opensearch` | The search index (with the Korean analyser nori). Can be rebuilt from the database | `os` |

- The images of a release are at `ghcr.io/dev-guardy/`, for x86-64 and arm64, and `compose.yaml` alone is enough to run them. Where they cannot be pulled, Compose builds them from the repository.
- `api` and `worker` are the same image with a different command.
- The `data` volume is shared by `api` and every `worker`. It holds the uploaded originals (`files/`) and the pictures taken out of sources (`media/`). It must be a persistent volume and it is part of the backup.
- PostgreSQL and OpenSearch publish no port. OpenSearch runs with its security plugin off, so its port must not be opened.
- The models are not part of this stack: the writer (chat model), embeddings, reranker and vision model. Choose them in the console (Admin → Models), or write the addresses of servers inside your network into `.env`. [`compose.models.yaml`](#models-on-your-own-gpu-server) runs them on a GPU server of yours.
- All settings and secrets come from `.env`, or are chosen in the console and kept in the database. The images contain no configuration.

## Requirements and sizing

- A Linux server (x86-64 or arm64) with Docker Engine and the Compose plugin.
- For OpenSearch, `vm.max_map_count` on the host must be at least 262144.

  ```bash
  sysctl vm.max_map_count                      # check
  sudo sysctl -w vm.max_map_count=262144       # apply now
  echo 'vm.max_map_count=262144' | sudo tee /etc/sysctl.d/99-opensearch.conf   # keep after a reboot
  ```

- Image sizes: server 556 MB, web 97 MB, postgres 415 MB, opensearch 2.25 GB (uncompressed).

Memory used by the containers when idle, as measured (2 sources, OpenSearch heap 2g; the default is 1g):

| Container | Memory |
| --- | --- |
| opensearch | about 2.7 GB (2g heap plus off-heap memory) |
| api | about 75 MB |
| one worker | about 65 MB |
| postgres | about 60 MB |
| web | about 11 MB |

The following are starting points, not figures from a load test. Adjust them to what you observe.

| Scale | CPU | Memory | What to adjust |
| --- | --- | --- | --- |
| Trial, small (hundreds of sources) | 4 cores | 8 GB | defaults |
| Department or organisation (thousands of sources and more) | 8 cores or more | 16 GB or more | `OPENSEARCH_HEAP=2g` to `4g` or more, `POSTGRES_SHARED_BUFFERS` up to a quarter of memory and `POSTGRES_EFFECTIVE_CACHE_SIZE` about half, more runners and `WORKER_REPLICAS` |

- **OpenSearch heap** (`OPENSEARCH_HEAP`): about half of the memory meant for OpenSearch. The container uses a few hundred MB more than the heap.
- **The API** receives uploads into memory. One file may be up to 100 MB and the app sends up to four at a time, so several large uploads at once need a few hundred MB more.
- **Workers** use the most memory while reading a large PDF. Across all workers, as many tasks run at once as there are runners ([Agents and runners](#agents-and-runners)).
- **Disk**: `data` is the sum of the uploaded originals plus the pictures (the same file and the same picture are stored once). `pg` grows with passages of source text, pages and their revisions, the embedding cache and the record of model calls. `os` can be rebuilt, but in operation allow about as much as for `pg`.
- What decides overall speed is not this server but **the throughput of the model servers**.

## Settings

The stack starts without any: whoever opens the site first makes the administrator's account and chooses the models there. To set something beforehand, copy `.env.example` to `.env` and edit it. Every variable has a comment. **On a server that others can reach, set the first two.**

| Variable | Meaning |
| --- | --- |
| `KIWI_ADMIN_PASSWORD` | Password of the administrator `admin` created on the first start, 12 characters or more (a production server refuses a shorter one). Left empty, the first person to open the site becomes the administrator. Not used once there is one |
| `POSTGRES_PASSWORD` | Password of the stack's PostgreSQL, whose port is not published. `kiwi` when left empty. It goes into a connection URL as it is, so use letters, digits, `-` and `_` only. It is fixed when the database volume is first created |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Address of the writer's model server (OpenAI-compatible, up to and including `/v1`), its model and its key. A model named here is the operator's: the console shows it and does not change it |

**Models chosen in the console** are tried before they are used, and take effect within seconds in every process. Their API keys are kept in the database (table `settings`) as they are: no page, log or history shows them again, but a backup of the database holds them. Where that is not acceptable, name the models in `.env`.

What differs in the Compose stack:

- `DATABASE_URL` and `OPENSEARCH_URL` in `.env` are not used. They are replaced by the addresses of the stack's own PostgreSQL and OpenSearch.
- `127.0.0.1` or `localhost` in a model address means the container itself. Use the model server's real address. For a model on the same machine use `host.docker.internal` (for example `http://host.docker.internal:8000/v1`); the model server must then listen on an address other than `127.0.0.1` (for example `0.0.0.0`).
- `WATCH_DIR` is **a folder on the host**, not a path inside a container ([Watched folder](#watched-folder)).

Values used by the deployment only:

| Variable | Default | Meaning |
| --- | --- | --- |
| `WEB_PORT`, `WEB_BIND` | `8080`, `0.0.0.0` | Host port and address the app is served on |
| `TRUSTED_PROXY` | `127.0.0.1` | Address or range of a TLS proxy in front ([HTTPS](#https-and-a-proxy-in-front)) |
| `API_TRUSTED_PROXIES` | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7` | Networks whose `X-Forwarded-For`, `-Host` and `-Proto` the API believes: the stack's `web`, which reaches it over the stack's own network. The API's port is not published, so nothing else can. Outside Compose the default is `127.0.0.1,::1` |
| `OPENSEARCH_HEAP` | `1g` | OpenSearch JVM heap |
| `OPENSEARCH_DISK_LOW`, `OPENSEARCH_DISK_HIGH`, `OPENSEARCH_DISK_FLOOD` | `4gb`, `3gb`, `2gb` | Free disk space at which OpenSearch gives new data no place, and at which it takes no more writes. Sizes and not percentages, so that a large disk is not refused with tens of gigabytes left |
| `WORKER_REPLICAS` | `1` | Number of worker containers |
| `AGENTS`, `AGENTS_MAX` | 12 with OpenRouter, else 6; `32` | Runners working at once on a new installation, and the most an administrator can switch on ([Agents and runners](#agents-and-runners)) |
| `WORKER_MAX_SEATS` | `32` | The most runners one worker process may run. Workers share the runners evenly, so lower it only to keep a small machine below its share |
| `LLM_CONCURRENCY` | 24 with OpenRouter, else 8 | Model calls one process makes at a time |
| `WORKER_LEASE_SECONDS` | `900` | A task that runs longer than this is taken to be abandoned and picked up by another worker |
| `WORKER_STOP_GRACE_SECONDS` | `50` | How long a stopping worker lets its running tasks finish before handing them back to the queue. Keep it under the container's stop grace (1 minute in `compose.yaml`) |
| `POSTGRES_MAX_CONNECTIONS`, `POSTGRES_SHARED_BUFFERS` | `200`, `256MB` | PostgreSQL limits |
| `POSTGRES_EFFECTIVE_CACHE_SIZE` | `1GB` | What the planner may assume the operating system caches as well: about half of the server's memory |
| `POSTGRES_WORK_MEM`, `POSTGRES_MAINTENANCE_WORK_MEM` | `16MB`, `256MB` | Memory one sort or hash may use before it spills to disk (several run at once), and memory for building indexes |
| `POSTGRES_RANDOM_PAGE_COST` | `1.1` | `1.1` for solid-state storage, `4` for spinning disks |
| `POSTGRES_SHM_SIZE` | `256m` | Shared memory of the database container; parallel queries use it |
| `KIWI_VERSION` | `latest` | Image tag to run |

The day turns over for `api` and `worker` in the time zone of `TZ` in `.env` (for example `TZ=Asia/Seoul`): "today" in the calendar, in the answers and in the counts of the admin console. Without `TZ` they take the zone of the first administrator's browser that opens KiWi, and keep it. Times in logs are always UTC.

After editing `.env`, run `docker compose up -d` again for it to take effect. Only containers whose configuration changed are recreated.

### Languages

| Variable | Default | Meaning |
| --- | --- | --- |
| `DEFAULT_LOCALE` | `en` | Site-wide interface language, `en` or `ko`. Recreate the API container after changing it. The web bundle works with either language. |
| `CONTENT_LANG` | same as `DEFAULT_LOCALE` | Language pages are written in: the prompts given to the models and the fixed words stored with pages (revision notes, labels) |

For a Korean deployment set both to `ko`. Changing `CONTENT_LANG` later affects what is written from then on; existing pages stay as written until they are next written again. What is tested in each language is in the README under "Status and limitations".

## First installation: a server with internet access

```bash
git clone https://github.com/dev-guardy/kiwi.git && cd kiwi
printf 'KIWI_ADMIN_PASSWORD=%s\n' "$(openssl rand -hex 12)" > .env    # on a server that others can reach
docker compose up -d
docker compose ps
```

When `docker compose ps` shows `postgres`, `opensearch`, `api` and `web` as `healthy`, open `http://<server address>:8080`. Sign in as `admin` with the password in `.env`; without one, the page asks for the administrator's name and password. **Admin → Overview** then has the first steps: a finished sample wiki to look at (it needs no model, and is cleared away with a click), the models, and the first sources.

To build the images yourself although they can be pulled, run `docker compose up -d --build`; the first build takes a few minutes while base images are downloaded.

Compose keeps the start order. `api` starts once the database and OpenSearch are ready, applies migrations and creates the default collection and the administrator. `worker` and `web` start after `api` is `healthy`.

## First installation: a closed network

### 1. Make the bundle on a machine with internet access

Run this on a machine that has Docker and this repository.

```bash
scripts/offline-bundle.sh
```

It writes `dist/kiwi-<version>-<platform>.tar` (about 1.1 GB) and a checksum file (`.sha256`). The bundle holds the four images (`images.tar.gz`), `compose.yaml`, `.env.example` and this guide (`DEPLOY.md`). Your `.env` and your data are not included. The model stack is not included either: its images and weights are carried in separately ([below](#on-a-network-without-internet)).

The images must match **the CPU of the server in the closed network**. By default the script follows the platform of the machine it runs on. To make a bundle for an x86-64 server on an Apple Silicon Mac, for example, name the platform:

```bash
PLATFORM=linux/amd64 scripts/offline-bundle.sh
```

A build for another platform runs under emulation and takes long. `OUT_DIR=/path` changes where the bundle is written, `VERSION=1.2.3` the image tag.

### 2. Install on the server in the closed network

Carry the bundle and the `.sha256` file to the server, then:

```bash
sha256sum -c kiwi-<version>-<platform>.tar.sha256
tar -xf kiwi-<version>-<platform>.tar
cd kiwi-<version>
docker load -i images.tar.gz
cp .env.example .env
# edit .env (see "Settings" above): KIWI_ADMIN_PASSWORD at least. KIWI_VERSION is already set to this bundle's version
docker compose up -d
docker compose ps
```

Do not add `--build` in the closed network. The bundle has no source, and the images are already there from `docker load`.

## Connecting model servers

All of them but the layout service are OpenAI-compatible HTTP endpoints. Point at servers inside your network: vLLM, TEI, Infinity, Ollama, Docling Serve. Source content goes only to the addresses written here.

| Purpose | Variables | When left empty |
| --- | --- | --- |
| Writer: the chat model that plans, writes, verifies and answers | `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Nothing is written until one is set here or chosen in the console |
| What kind of server the writer's is, and how much its model thinks | `LLM_PROVIDER`, `LLM_REASONING`, `LLM_EXTRA_BODY` | Told from the address (OpenRouter at openrouter.ai, a plain OpenAI-compatible server elsewhere); no thinking |
| Model for the steps where judgement matters most | `LLM_STRONG_MODEL` | `LLM_MODEL` is used |
| Embeddings | `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_DIMS`, `EMBEDDING_API_KEY` | Keyword search only |
| Reranker | `RERANK_BASE_URL`, `RERANK_MODEL`, `RERANK_API_KEY` | Results are returned without reranking |
| Vision model (describing figures, reading scanned pages, reading laid-out slides) | `VISION_MODEL`, `VISION_BASE_URL`, `VISION_API_KEY`, `VISION_CONCURRENCY` | Pictures are kept and shown but not read. Scanned pages yield no text |
| Layout of PDF pages: where each table is and where its cells are, ruled or not (Docling Serve) | `LAYOUT_BASE_URL`, `LAYOUT_API_KEY`, `LAYOUT_PAGES_PER_REQUEST`, `LAYOUT_CONCURRENCY`, `LAYOUT_TIMEOUT_MS` | A table is found from the lines drawn between its cells; one printed without them, as most tables of an analyst's report are, is read as rows of text |
| Transcription: what is said in a recording or a video | `TRANSCRIBE_BASE_URL`, `TRANSCRIBE_MODEL`, `TRANSCRIBE_API_KEY`, `TRANSCRIBE_LANGUAGE`, `TRANSCRIBE_MAX_MB`, `TRANSCRIBE_PART_MINUTES`, `TRANSCRIBE_CONCURRENCY`, `TRANSCRIBE_TIMEOUT_MS` | Recordings and videos cannot be read; the upload form says so before one is sent |

- There is no default writer. Where the text of your sources is sent is for you to say, in `.env` or in the console (**Admin → Models**, which can also find the models of an address and tries one before it is used). Until there is one, files are read, linked and searched, and the work that needs a writer waits in the queue.
- **A model has to take in 16,000 tokens at once, and writes better pages with 32,000 or more.** Many servers on a machine of one's own run a model with far less to save memory (Ollama gives 4,096 on a graphics card with under 24 GB), and some cut the front off a longer request without saying so. A model chosen in the console is asked for its window when it is connected (OpenRouter, vLLM, Ollama, LM Studio and llama.cpp say it): one too short is refused with what to do, and what the agents read at a time is made to fit the others. For a model named in `.env`, set `LLM_CONTEXT_TOKENS` (default 96000) and `LLM_MAX_OUTPUT_TOKENS` (default 16000) so that the two together fit its window; `cli check` says when they do not.
- **Ollama.** `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`, with `OLLAMA_HOST=0.0.0.0` on Linux so that the containers reach it (Docker Desktop reaches it as it is). In the console, choose Ollama and leave the address as it stands; in `.env` it is `http://host.docker.internal:11434/v1`. `ollama pull bge-m3` gives search by meaning.
- `LLM_TIMEOUT_MS` (default 300000) is how long one model call may take. A call that takes longer is abandoned and counts as a failed attempt.
- `LLM_PROVIDER` says what kind of server `LLM_BASE_URL` is: `openrouter`, `vllm`, or `openai` for any other OpenAI-compatible server (Ollama, LM Studio, llama.cpp, TGI). Every request has the OpenAI form; the provider decides only how the settings that form has no field for are sent. Left empty it is `openrouter` at openrouter.ai and `openai` anywhere else, so set `vllm` for a vLLM server. `cli check` names the provider beside each model it reaches. An unknown value stops the process at start.
- `LLM_REASONING` (`off`, `low`, `medium` or `high`; default `off`) is how much a model that can think does so before it answers. The pipeline reads only the answers, so thinking costs time and tokens and is off unless your model writes better with it. It is sent as OpenRouter's `reasoning` (`{"enabled":false}`, or `{"effort":"<level>"}`), as vLLM's `chat_template_kwargs.enable_thinking` (any level but `off` is on: the chat templates of Qwen3, DeepSeek and the like have no levels), or as OpenAI's `reasoning_effort` (`off` sends nothing, as a server that does not know the field may refuse it).
- `LLM_EXTRA_BODY` is a JSON object added last to the body of every chat request, for options only your model server understands; it may say otherwise than `LLM_REASONING`. vLLM needs nothing here: it reuses on its own whatever two prompts have in common at their start, and a page's verifier begins with the same instructions and sources as its writer. Through a router that spreads one model over several upstream providers (OpenRouter, for example), ask for one provider first, `{"provider":{"order":["<name>"],"allow_fallbacks":true}}`, so that consecutive calls land where the start of the prompt was just read. A value that is not a JSON object stops the process at start.
- `VISION_PROVIDER` and `VISION_EXTRA_BODY` are the same for `VISION_BASE_URL`. A vision model on an endpoint of its own is asked not to think: it reads a picture, it does not reason about it. One reached at the writer's endpoint is sent what the writer is.
- With `VISION_BASE_URL` and `VISION_API_KEY` empty, the writer's address and key are used. If the writer accepts pictures, writing the same name into `VISION_MODEL` is enough.
- **Laid-out slides of a deck** (stage-by-stage matrices, block diagrams: slides whose arrangement carries meaning) are drawn with the LibreOffice in the server image and read by the vision model, because text alone does not say which item belongs in which box. Without a vision model this step is skipped and only the text is read. `SLIDE_LOOK_MAX` (default 60) bounds how many slides of one deck are drawn, `VISION_MAX_PER_DOCUMENT` (default 300) how many pictures of one source are read, and `SOFFICE_TIMEOUT_SECONDS` (default 180) how long a conversion may take. To leave LibreOffice out and make the image smaller, build with `docker compose build --build-arg WITH_OFFICE=0` (about 400 MB less). When running outside a container, put the path of `soffice` into `SOFFICE_PATH`.
- `EMBEDDING_BASE_URL` and `RERANK_BASE_URL` may each name several servers of the same model, comma-separated (`http://gpu1:8002/v1,http://gpu2:8002/v1`): requests go to them in turn, and as many embedding requests run at once as four per server. `cli check` asks each one.
- **The layout service** is sent each PDF, in parts of `LAYOUT_PAGES_PER_REQUEST` pages (default 8, `LAYOUT_CONCURRENCY` at once, default 2, each within `LAYOUT_TIMEOUT_MS`, default 600000), and asked where the tables are and where their cells are. It reads no text: the cells are filled with the text of the PDF itself, every piece of it once, and a note under a table stays text ([ARCHITECTURE.md](ARCHITECTURE.md#tables)). What it said of a file is kept under `DATA_DIR/layout` by the file's checksum and the service's version, so that the readings of one file agree and the service is asked once; while it cannot be reached, a file read again uses the layout kept last for it, and a file it never saw is read without one. The extraction record names the service (`layout`) and counts the tables it found (`tables_by_layout`) and the pages it did not read (`pages_without_layout`). `cli check` sends it a page. After switching it on, read the PDFs already taken in again: `cli reparse --all`.
- **The transcription service** is any that takes OpenAI's `POST /audio/transcriptions`: OpenAI (`https://api.openai.com/v1`, `whisper-1`), Groq (`https://api.groq.com/openai/v1`, `whisper-large-v3-turbo`), or a Whisper model on your own server (the `transcribe` service of `compose.models.yaml`). It is sent the sound only, in stretches of `TRANSCRIBE_PART_MINUTES` (default 9; some servers refuse more than ten) under `TRANSCRIBE_MAX_MB` (default 24), `TRANSCRIBE_CONCURRENCY` at once (default 2), each within `TRANSCRIBE_TIMEOUT_MS` (default 900000). `TRANSCRIBE_LANGUAGE` (`en`, `ko`) says the language spoken where all recordings are in one; empty, the model tells it by listening. What it heard is kept under `DATA_DIR/transcripts` by the file's checksum and the model, so that a file is listened to once. A model that gives no times (`gpt-4o-transcribe`) is sent a minute at a time, so that a page still leads back to the minute. `cli check` sends it a second of silence. After switching it on, read again the recordings already taken in (**Read again** on the source's page).
- Which server runs the model matters as much as the model. On 21 minutes of Korean speech, an agenda of 130 items each with a date and a sum, `whisper-large-v3-turbo` run by faster-whisper (which Speaches uses) gave all 130 items and all 130 sums; the same weights run by vLLM, which cuts the sound every 30 seconds wherever that falls, gave 127 and 126.
- `EMBEDDING_DIMS` must equal the dimensions of the embedding model. After changing the embedding model or its dimensions the [index has to be rebuilt](#rebuilding-the-search-index).
- `EMBEDDING_MIN_COSINE` is specific to the model. The server knows that of `bge-m3`, `text-embedding-3` and `multilingual-e5-large`; for another, set it (`server/scripts/score-probe.ts` in the repository measures it).
- `RERANK_MIN_SCORE` is specific to the reranker ([below](#the-reranker-and-its-threshold)).
- If the model server is slow and one page takes more than 15 minutes to write, raise `WORKER_LEASE_SECONDS`. Left as it is, the same task can run twice.

Check that the API container reaches the model server:

```bash
docker compose exec api node -e "fetch(process.env.LLM_BASE_URL + '/models').then(async (r) => console.log(r.status, (await r.text()).slice(0, 200)), (e) => console.log('no connection:', e.cause?.code ?? e.message))"
```

`200` and a list of models means it is connected (a server that does not offer `/models` answers 404, which also means it was reached). On `no connection`, check the address, the firewall and the address the model server listens on.

Without any model, uploading, reading files, linking passages and searching source text still work. The stages that write (planning, writing) wait for a writer to be connected; if one is set and cannot be reached, those tasks are retried a few times and then stay failed.

### Models on your own GPU server

`compose.models.yaml` runs what the wiki needs a model for on one GPU server, with nothing calling out: a separate Compose project (`kiwi-models`), usually on a different machine from the KiWi stack.

| Service | Default model | Port | Fills in |
| --- | --- | --- | --- |
| `vision` (vLLM) | `Qwen/Qwen3-VL-8B-Instruct`, served under the name `vision` | 8001 | `VISION_BASE_URL`, `VISION_MODEL=vision` |
| `embed` (TEI) | `BAAI/bge-m3` | 8002 | `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL=BAAI/bge-m3`, `EMBEDDING_DIMS=1024` |
| `rerank` (TEI) | `BAAI/bge-reranker-v2-m3` | 8003 | `RERANK_BASE_URL`, `RERANK_MODEL=BAAI/bge-reranker-v2-m3` |
| `llm` (vLLM), profile `llm` only | none: you choose with `LLM_HF_MODEL`; served under the name `writer` | 8004 | `LLM_BASE_URL`, `LLM_MODEL=writer` |
| `layout` (Docling Serve) | Docling's layout model (`docling-layout-heron`) and TableFormer, inside the image | 8005 | `LAYOUT_BASE_URL` |
| `transcribe` (Speaches), profile `transcribe` only | `deepdml/faster-whisper-large-v3-turbo-ct2`, fetched once by hand (below) | 8006 | `TRANSCRIBE_BASE_URL`, `TRANSCRIBE_MODEL=deepdml/faster-whisper-large-v3-turbo-ct2` |

**The writer is not part of the default stack.** Which model writes your pages (its size, its licence, how well it writes your language) is your choice, and its weights are large. `docker compose -f compose.models.yaml up -d` starts vision, embeddings, the reranker and the layout service; the writer starts only with `--profile llm` after `LLM_HF_MODEL` is set, or runs wherever else you serve a chat model.

**What it needs.** An NVIDIA driver and the NVIDIA Container Toolkit. Without the writer: about 56 GB of disk (weights about 23 GB, container images about 30 to 40 GB, the layout service's about 11 GB of them with its models inside) and about 31 GB of GPU memory (vision about 22 GB for an 8B model in 16-bit with its cache, embeddings and the reranker about 2 GB each, the layout service about 3 GB). On a machine without a GPU the layout service runs on its CPU (`DOCLING_SERVE_IMAGE=quay.io/docling-project/docling-serve`, `DOCLING_SERVE_VERSION=v1.42.0`, the GPU reservation taken out of its service), several times slower. The writer needs what its weights need on top: a 30B-class model at 4 bits is about 20 GB of disk and of GPU memory. Check before starting; the script only reads:

```bash
sh scripts/check-model-host.sh                              # on the GPU server
ssh <gpu-server> 'sh -s' < scripts/check-model-host.sh      # or from elsewhere
```

It prints disk, memory and GPU use, what already holds the GPU, and a verdict against the needs above (`NEED_DISK_GB`, `NEED_VRAM_MB` and `MODEL_DIR` change what it checks).

**Start.** Copy `compose.models.yaml` to the GPU server and put a `.env` beside it:

```bash
# .env on the GPU server
MODELS_API_KEY=<a long random string>
MODEL_DIR=/data/huggingface        # where weights are kept; default ~/.cache/huggingface
```

```bash
docker compose -f compose.models.yaml up -d                   # vision, embed, rerank
docker compose -f compose.models.yaml --profile llm up -d     # and the writer (needs LLM_HF_MODEL)
docker compose -f compose.models.yaml ps
```

Recordings and videos need the `transcribe` service, which is started only when asked for. It does not fetch its model by itself; ask it to once:

```bash
docker compose -f compose.models.yaml --profile transcribe up -d
curl -X POST -H "Authorization: Bearer <MODELS_API_KEY>" \
  http://localhost:8006/v1/models/deepdml/faster-whisper-large-v3-turbo-ct2
```

The first start downloads the weights into `MODEL_DIR`, and loading the vision model takes minutes; `vision` stays `starting` until then. Then, in the `.env` of the KiWi stack (`GPU_HOST` is the GPU server's address):

```bash
VISION_BASE_URL=http://GPU_HOST:8001/v1
VISION_MODEL=vision
VISION_API_KEY=<MODELS_API_KEY>
VISION_PROVIDER=vllm
EMBEDDING_BASE_URL=http://GPU_HOST:8002/v1
EMBEDDING_MODEL=BAAI/bge-m3
EMBEDDING_DIMS=1024
EMBEDDING_API_KEY=<MODELS_API_KEY>
RERANK_BASE_URL=http://GPU_HOST:8003
RERANK_MODEL=BAAI/bge-reranker-v2-m3
RERANK_API_KEY=<MODELS_API_KEY>
RERANK_MIN_SCORE=0.01
LAYOUT_BASE_URL=http://GPU_HOST:8005
LAYOUT_API_KEY=<MODELS_API_KEY>
# only when recordings are transcribed there:
TRANSCRIBE_BASE_URL=http://GPU_HOST:8006/v1
TRANSCRIBE_MODEL=deepdml/faster-whisper-large-v3-turbo-ct2
TRANSCRIBE_API_KEY=<MODELS_API_KEY>
# only when the writer runs there too:
LLM_BASE_URL=http://GPU_HOST:8004/v1
LLM_MODEL=writer
LLM_API_KEY=<MODELS_API_KEY>
LLM_PROVIDER=vllm
```

Variables of the model stack (in the `.env` beside `compose.models.yaml`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `MODELS_BIND` | `0.0.0.0` | Address the model ports are bound to. `127.0.0.1` keeps them off the network (see the tunnel below) |
| `MODELS_API_KEY` | empty | Key every model server asks for. Empty: no key is asked |
| `MODEL_DIR` | `~/.cache/huggingface` | The Hugging Face cache. Weights already there are reused |
| `HF_OFFLINE`, `HF_TOKEN` | `0`, empty | `HF_OFFLINE=1`: never download. A token for models that need one |
| `VISION_GPU`, `SEARCH_GPU`, `LLM_GPU` | `0`, `1`, `1` | Which GPU each runs on. With one GPU set them all to `0` and they share it |
| `VISION_HF_MODEL`, `VISION_CONTEXT`, `VISION_GPU_FRACTION` | `Qwen/Qwen3-VL-8B-Instruct`, `16384`, `0.60` | The vision model, its context length, and the share of its GPU's memory vLLM reserves |
| `LLM_HF_MODEL`, `LLM_CONTEXT`, `LLM_GPU_FRACTION` | none, `32768`, `0.85` | The same for the writer |
| `EMBEDDING_HF_MODEL`, `RERANK_HF_MODEL` | `BAAI/bge-m3`, `BAAI/bge-reranker-v2-m3` | Models served by TEI |
| `VISION_PORT`, `EMBEDDING_PORT`, `RERANK_PORT`, `LLM_PORT` | `8001` to `8004` | Move a port that is taken on the server |
| `VLLM_VERSION`, `TEI_VERSION` | `latest`, `1.9` | Image tags. Pin `VLLM_VERSION` once it works |

Things to know:

- **Keep the vision context capped.** `VISION_CONTEXT` (16384) is far below the model's own window on purpose: one page with its text and a full transcription fits well inside it, and memory reserved for the full window would take the whole card. If you serve the vision model with Ollama instead of this stack, set the context length explicitly (`num_ctx` in the Modelfile, or `OLLAMA_CONTEXT_LENGTH`). Left to the default for the model, one 8B vision model reserved about 45 GB in development.
- `VISION_GPU_FRACTION` is a share of the card, so the right value depends on the card: the default model with its cache needs about 22 GB. If it does not fit, the script above says so; stop what holds the GPU, raise the fraction on a smaller card, or serve a quantized build.
- **With the writer here, match the windows.** `LLM_CONTEXT` (32768) is the window vLLM serves. In the KiWi stack `LLM_CONTEXT_TOKENS` plus `LLM_MAX_OUTPUT_TOKENS` must fit inside it; the defaults there (96000 and 16000) assume a larger window, so lower both (for example 22000 and 8000) or raise `LLM_CONTEXT` if the card allows.
- **Who can reach the ports.** The servers serve models, not your sources, but anyone who can reach them can spend your GPU. Set `MODELS_API_KEY` and keep the ports off public networks.
- **Limits of a model of this size**, seen in development with the default 8B vision model: a box that spans two stage columns of a drawn slide is read as belonging to one stage, and a scanned page occasionally comes back with a single wrong character. Pages written from such sources carry those errors with a citation to the figure, where a reader can compare. A larger vision model (`VISION_HF_MODEL`) is the remedy; it was not measured here.

#### Reaching the models through SSH

Where the network between the two machines lets SSH through but not the model ports, or for development, keep the servers bound to `127.0.0.1` on the GPU server (`MODELS_BIND=127.0.0.1`) and forward the four ports:

```bash
scripts/models-tunnel.sh <ssh-host> [ssh options…]
```

The models are then at `http://127.0.0.1:8001/v1` (vision), `:8002/v1` (embeddings), `:8003` (reranker) and `:8004/v1` (writer) on the machine that runs the script. Ports moved on the server are named with `REMOTE_VISION_PORT` and the like, local ones with `LOCAL_VISION_PORT` and the like. The tunnel listens on `127.0.0.1` only, which suits an API and worker running directly on that machine (development). Containers of the Compose stack on Linux cannot reach the host's `127.0.0.1`; for them, open the model ports to the KiWi server instead.

#### On a network without internet

Fill `MODEL_DIR` on a connected machine by starting the stack there once (or by downloading the models into the Hugging Face cache), copy the directory to the GPU server, and set `HF_OFFLINE=1`. The container images (`vllm/vllm-openai`, `ghcr.io/huggingface/text-embeddings-inference`) are carried with `docker save` and `docker load`; `scripts/offline-bundle.sh` does not include them.

### The reranker and its threshold

With a reranker, the first `RERANK_TOP_N` results (default 30) are judged against the query again, in requests of `RERANK_BATCH` (default 32) texts. If no answer comes within `RERANK_TIMEOUT_MS` (default 1500), the results are returned as they were, so a slow reranker costs quality, not availability. An assistant's search (MCP, `/api/agent/search`) waits longer, `RERANK_ASSISTANT_TIMEOUT_MS` (default 6000): an assistant takes seconds to answer anyway, and passages nobody judged cost it more than the wait does.

A search made without a model server that was late says so (`degraded`: `meaning` when the embedding server gave no vector for the query and it was searched by words alone, `index` when a part of the search index did not answer, `order` when the reranker gave no order, and for an assistant `reading` when the model did not read the question in time and `lists` when it did not say in time what the lists of sources and cases answer) and is not kept in the result cache. A server that fails twice in a row is left alone for two seconds, then twice as long each time it is found still down, up to half a minute, and is asked again at once when a call answers in time: a shared GPU's busy moment costs a few searches their ranking, not half a minute of them. A server that has no room for a whole request (413, 424, or "out of memory") is asked again by halves. Passages indexed while the embedding server is away are found by their words, and the patrol gives them their vectors once it is back.

`RERANK_MIN_SCORE` makes the reranker's score a threshold as well: a result scored below it is not a result. This is what makes a query about something your sources do not cover come back empty. It assumes scores between 0 and 1 (TEI, Cohere-style servers). The server knows the threshold of the rerankers it was measured with (`0.01` for `bge-reranker-v2-m3` and Cohere's); any other model keeps everything until you set one, and `0` keeps everything.

For an assistant (`/api/agent/search`, MCP) the search does more than for a results page: it reads further into its first results and has the reranker judge each passage, follows the citations of the best page sections to the passages they were written from, and has the answering model read the question first (`SEARCH_PLAN=on`, the default: one short call, at most `SEARCH_PLAN_TIMEOUT_MS`, default 4000, after which the question is searched as it stands). The reading says whether the question asks several things (each is then searched on its own), asks about one source as a whole (its overview, its table of contents and the lead of each of its pages are given), or asks what several sources say of one subject (the sources are given in turn); and which source the question says its answer is to come from, by issuer, date or title (that source is then searched on its own as well, and what is found there goes before what the reranker found about as good from elsewhere). The reading "a whole source" is checked against the reranker where there is one: the source is given part by part only when its overview is judged about as good an answer as the best passage, because the model says "whole" of questions about one matter in a source as well. With no model configured, or `SEARCH_PLAN=off`, every question is one search, and a source is given part by part only where its overview stands first. A long passage of a source that one of its lines answers is given by the lines that answer, as the reranker judges them; with no reranker, passages are given whole, and those the pages found cite stand before the pages. The MCP tools answer in text written for a model, passages in full up to `AGENT_TEXT_TOKENS` (default 8000) and the rest named in a line each; raise it where your assistant's model has the context to spare, lower it where tool results are cut short. What these are worth is measured in [COMPARISON.md](COMPARISON.md).

Measured on the development corpus (27 public Korean regulations and reports, 364 pages, 299 queries, as a guest):

| | R@1 | R@3 | R@10 | MRR | Unrelated queries correctly empty |
| --- | --- | --- | --- | --- | --- |
| Hybrid search, no reranker | 78.6% | 97.0% | 99.0% | 0.872 | 4 of 6 |
| With `bge-reranker-v2-m3`, `RERANK_MIN_SCORE=0.01` | 84.6% | 97.3% | 99.0% | 0.911 | 6 of 6 |

One small corpus in one language: take it as the direction of the effect, and check your own model and sources before trusting a threshold. Recall should not fall when the threshold is set, and queries about things your sources do not cover should come back empty.

```bash
docker compose exec api kiwi cli eval --queries none                          # automatic sample drawn from your own pages
docker compose cp my-queries.jsonl api:/tmp/my-queries.jsonl
docker compose exec api kiwi cli eval --queries /tmp/my-queries.jsonl        # plus queries you wrote, unrelated ones included
```

A hand-written file has one JSON object per line, described in `server/src/eval/queries.ts`. How the evaluation works is in [ARCHITECTURE.md](ARCHITECTURE.md#measuring-search-quality).

## Users, permissions, reading without signing in

- Users, groups, collections and their readers, agents, and the task queue are handled in the **Admin** console (`/admin`), shown to administrators. A collection's readers can be changed after it is made.
- `KIWI_ADMIN_PASSWORD` is used once, when there is no `admin` account. Later password changes are made in the console. Changing the value in `.env` does not change the password of an account that exists.
- Whether an administrator reads everything is a setting in the console (Operations): every source, which is what a new installation starts with, or only what they could read as anybody else.
- **Spaces** (Admin → Spaces) are small wikis of people's own files. Administrators alone make them until **everybody who can sign in** is chosen there; how many one person may own and how many files one holds are set beside it (20 and 500). The list there finds a space by its name or its owner's, tells apart those nobody has opened for 90 days and those without an owner, gives one another owner, takes one away and brings it back; the owners are told of what an administrator took away. The same spaces lie in the drive under **Spaces**, in one place apart from the collections. Reading the files and writing pages from them uses the same models and the same daily budget as the wiki.
- **Who adds files** and **who edits pages** are settings in the console (Operations), changed while the service runs. By default only administrators add files, and every signed-in member may edit the pages they can read. Every edit is kept as a revision with its author and can be reverted from the page's history; the console lists pages that hold lines written by people (Edited pages).
- The console's Usage tab shows, per file, how many pages are written from it and how often it was reached in the last 30 days; Disagreements lists places where two sources settle the same matter differently, with what was decided about each.
- Sessions last `SESSION_DAYS` (default 14).

### Reading without signing in (`GUEST_ACCESS`)

With the default `off`, every request needs a sign-in. With `on`:

- Material whose readers are `all`, and pages written from such material alone, are open **to anyone who can reach the server**: search, pages, source text and downloads of original files, recent changes, AI answers, the Office, MCP.
- Material whose readers are `members` (signed-in users), groups or individuals still needs a sign-in. Give a collection the readers `members` to keep it to signed-in people. The default collection created at first start ("Shared files"; "공용 자료" when `DEFAULT_LOCALE=ko`) has the readers `all`.
- Adding and removing files, processing status, notes, editing and administration need a sign-in even when it is on.
- A guest's AI answers are limited to `GUEST_ANSWERS_PER_MINUTE` (default 6) per address per minute, because every answer is a model call, and a signed-in person's to `MEMBER_ASKS_PER_MINUTE` (default 30). The same count covers an assistant's questions over MCP and `/api/agent/search`, which the model reads before they are searched: past it they are searched as asked.

Before switching it on, make sure you know who can reach the `web` port: that is who can read `all` material.

### Signing in with the organisation's accounts (SSO)

Sign-in can be left to a provider that speaks OpenID Connect (Keycloak, ADFS, Azure AD, Dex and others). Filling in `OIDC_ISSUER` switches it on, and the sign-in page gets a button for it.

With Keycloak, for example:

1. In the realm to use: **Clients → Create client**. Client type OpenID Connect, Client ID `kiwi`.
2. Switch **Client authentication** on (a confidential client) and leave only **Standard flow**.
3. Enter `https://wiki.example.mil/api/auth/oidc/callback` exactly under **Valid redirect URIs**. Do not use wildcards.
4. Copy the client secret from the **Credentials** tab.
5. To pass groups on: **Client scopes → kiwi-dedicated → Add mapper → Group Membership**. Token Claim Name `groups`, "Full group path" off, "Add to ID token" on.

```bash
# .env
PUBLIC_URL=https://wiki.example.mil
OIDC_ISSUER=https://sso.example.mil/realms/main
OIDC_CLIENT_ID=kiwi
OIDC_CLIENT_SECRET=<the value copied in step 4>
OIDC_ADMIN_GROUP=wiki-admins      # members of this group become administrators. Empty: administrators are set by hand
OIDC_ONLY=on                      # leaves the password form to local administrators
```

Other providers work the same way: make a confidential client with the authorization-code flow, register `<PUBLIC_URL>/api/auth/oidc/callback` as the return address, and give `OIDC_ISSUER` the address under which `<issuer>/.well-known/openid-configuration` opens. Where claim names differ, set `OIDC_LOGIN_CLAIM` (default `preferred_username`), `OIDC_NAME_CLAIM` (`name`) and `OIDC_GROUPS_CLAIM` (`groups`). ADFS and Azure AD usually use `upn` or `email` as the login.

Things to know:

- **Accounts.** A person who signs in for the first time gets an account automatically. If an account with the same login exists, it is joined to it, and from then on the person is recognised by the provider's identifier (`sub`). If the existing account is an **administrator**, it is not joined and the sign-in is refused, so that nobody takes over an administrator account by creating the same login at the provider. Accounts created through the provider have no password.
- **Groups.** Groups are created under the names in the groups claim, and at every sign-in the person's memberships are made equal to the claim: they leave the groups that are no longer listed. Groups made by hand in the console and their members are not touched. If the provider sends no groups claim at all, memberships are left as they are. Memberships are read at sign-in only, so a person removed from a group at the provider keeps their earlier permissions until their next sign-in (at most `SESSION_DAYS` later). To stop that at once, deactivate the account in the console.
- **Administrators.** With `OIDC_ADMIN_GROUP` set, only members of that group are administrators, and leaving the group removes the role at the next sign-in. The local `admin` account created at first start is not affected.
- **`OIDC_ONLY=on`.** Ordinary users cannot sign in with a password. The sign-in page's link for administrator accounts accepts local administrator accounts only. It is the way in while the provider is down, so keep the `admin` password.
- **Addresses.** The return address registered at the provider and `PUBLIC_URL` must be the same letter for letter. The `api` container connects to the `OIDC_ISSUER` address itself (configuration, token exchange, signing keys), so the provider must be reachable from the container; for a provider with a private certificate, mount its CA certificate file into the `api` container and name the path in `NODE_EXTRA_CA_CERTS`.
- When a sign-in fails, the sign-in page shows the reason in one line, and the detailed cause is in `docker compose logs api`. The ID token's signature (RS/PS/ES 256, 384, 512), issuer, audience (client id), nonce and expiry are all checked, and it is refused if any one is off.
- Signing out here ends the KiWi session only. The sign-in at the provider stays.

## Agents and runners

Two things do the work, and they are counted apart ([GLOSSARY.md](GLOSSARY.md)):

- **Agents** are editor profiles: roles (writing, reviewing, looking for new topics, organising concepts),
  leanings, a scope of sources, limits, working hours and memory. A new installation has one, “General editing”;
  administrators add more in **Admin → Agents**.
- **Runners** are the seats of the worker processes. Across all workers, as many tasks run at once as there are
  runners switched on, and a runner takes each task as one of the agents. More runners make the work faster;
  they never add an agent.

Everyone who can use the wiki can watch the work in the **Office** (`/office`); what is being worked on is named
only to people who may read it.

- **How many runners.** `AGENTS` is the number on a new installation (left empty: 12 where the writing model is
  reached through OpenRouter, 6 with a server of your own; the variable keeps the name it had before runners and
  agents were told apart). A model connected in the console later brings its number with it, as long as nobody set one. After the first start the
  number is kept in the database and changed in **Admin → Runners**, up to `AGENTS_MAX` (default 32), taking
  effect within seconds without a restart. Changing `AGENTS` in `.env` later does nothing.
- **Names.** A runner can be renamed in the console (up to 12 characters, no two alike).
- **Orders.** An administrator can have a patrol round run now, a page or every page of a source written again,
  or a file read again, by a chosen runner or by whichever is free first. Orders go ahead of ordinary work and
  can be taken back until they start. Rewriting a page that holds lines written by people asks for
  confirmation, because it gives those lines up.
- **What bounds them.** The work is model calls. One worker process makes at most `LLM_CONCURRENCY` calls (24 with
  OpenRouter, else 8) at a time whatever the number of runners, so more runners than the model server can serve only queue
  inside the worker.
- **With several worker containers** (`WORKER_REPLICAS`), the workers share the runners evenly among themselves
  (8 runners and 2 workers: 4 each). `WORKER_MAX_SEATS` is only a cap, for a machine that should run fewer than
  its share. When a worker stops, its runners are taken over by the others within about a minute, if they have
  room.

Without the console, the same over the API with an administrator's session: `PATCH /api/admin/agents {"count": 8}`,
`PATCH /api/admin/agents/<id> {"name": "…"}`, `POST /api/admin/orders` (the paths keep the old name for runners).

### What the agents may publish

By default the agents publish what passes their checks straight away, as before. Everything below is changed in **Admin → AI editing** while the wiki runs; nothing needs a restart, and nothing is set in `.env` except the patrol's starting pace (`PATROL_MINUTES`).

- **Publishing.** `Publish at once` or `Review first`, for the whole wiki (`ai.publish`). A collection can ask for review even when the wiki does not. On a page, an administrator can choose `Follow the wiki`, `Publish at once`, `Review first` or `Locked` (the agents write nothing for it until it is unlocked).
- **Who approves.** People decide on proposals at `/review/<id>`, linked from the page, its history and the console. Anyone who may edit pages by hand can decide. Two settings decide what the editor agents may let through: important changes (`ai.publish.important`) and what is held for review (`ai.approval`, people only by default).
- **Unsettled changes.** `Settle and publish` (the default) or `A person` (`ai.publish.unsettled`). By default a change whose review between agents did not pass is published without the statements still in dispute, which are kept with the revision; a wiki nobody reviews by hand otherwise fills with proposals that wait for ever. Choose `A person` when people do review. Pages, collections or a wiki set to `Review first` wait for a person either way.
- **Pause.** Stops all writing with a reason that everyone sees, in the Office, on the console and on pages that wait for an update. Work already running finishes the page it is on. Indexing, filing and readers' answers go on. **Resume** starts the agents again.
- **Pace and reach.** Minutes between patrol rounds (0 to 1440, or the default from `PATROL_MINUTES`), and the collections in which the patrol may raise pages from searches.

Over the API with an administrator's session: `GET`/`PATCH /api/admin/ai/settings` (`{"publish": "review"}`, `{"unsettled": "person"}`, `{"pause": {"paused": true, "reason": "…"}}`, `{"patrol_minutes": 30}`), `PUT /api/articles/<id>/ai-mode {"mode": "locked"}`.

**Upgrading to this version** applies migration `024_ai_controls.sql` when the API starts. Restart both the API and the workers: a worker that is still running the old code publishes as before and does not see the pause.

## Watched folder

Point it at the shared folder where regulations are kept, and files saved there are handled exactly like uploads. Files are only read, never moved or deleted.

Write **an absolute path on the host** into `.env` and bring the stack up again.

```bash
# .env
WATCH_DIR=/srv/regulations
```

```bash
docker compose up -d
docker compose logs worker | grep inbox
```

- The folder is mounted read-only into the worker containers (as `/inbox` inside). It must exist beforehand and be readable by the container user (uid 1000). If the path does not exist, Docker creates an empty folder owned by root.
- Mount network shares (NFS, SMB) on the host first and give that path.
- Files directly under `WATCH_DIR` go to the default collection; files under `WATCH_DIR/<collection name>/` go to that collection. A subfolder with no collection of the same name is ignored, and the log says `folder names no collection`. Make the collection in the console first.
- The folder is scanned every 5 seconds. A file still being copied is accepted once its size is the same twice in a row, so processing starts about 10 seconds after saving. A picture waits a minute when there are notes or web pages in the folder, for the one that shows it to come ([FORMATS.md](FORMATS.md#files-that-belong-together)).
- The file of a source removed in the app is remembered and does not come back in even if it is still in the folder. Uploading the same file by hand in the app takes it in again.
- With several workers the same file still comes in once.

## Connecting AI assistants and chat platforms

MCP (`/mcp`) and REST (`/api/agent/search`, `/api/agent/open`) come in through the `web` port.

**A person's own assistant** (Claude Code, Codex, Cursor, …) needs nothing from the operator: its owner makes a token under **My account** and pastes what the page gives. Such a token reads what its owner may read and changes nothing. Making and taking back tokens is recorded under **Admin → Access changes**. `PERSONAL_TOKENS=off` turns them off, the existing ones included.

**A chat platform** asks for all its users. Register `http://<KiWi server>:8080/mcp` at the platform's server. Put a random string of 24 characters or more into `KIWI_SERVICE_TOKEN` in `.env`, and have the platform's server send these headers with every request:

```
Authorization: Bearer <KIWI_SERVICE_TOKEN>
X-KiWi-User: <login of a user registered in KiWi>
```

Results are limited to what that user may read. A login KiWi does not know is refused: add the platform's users under **Admin → Users**, or set `PLATFORM_ACCOUNTS=make`, and the first request the platform makes for somebody makes their account. Such an account reads what every signed-in person reads until an administrator gives it more, and has no password. The platform may name the person with `X-KiWi-Name` (`b64:` and Base64 of the UTF-8 for anything but ASCII); an account made this way follows a new name, and any other account keeps its own. Whoever holds the token can ask as any user, so keep it on the platform's server only.

A person who follows a link from the platform to a page that is not for everybody would have to sign in here once more, which an account made by the platform cannot. With `PLATFORM_SIGN_IN=on` the platform asks for a way in first (`POST /api/handover`, [API.md](API.md#signing-in-from-a-platform)) and sends the browser there: it opens one session, within a minute. Turn it on only where the platform signs people in as strictly as this wiki does. Administrators are never let in this way, and a browser somebody signed in on stays theirs. Have the platform send `DELETE /api/handover` when somebody signs out there, so that the way in ends with it.

To check the connection:

```bash
curl -s http://localhost:8080/mcp \
  -H "Authorization: Bearer <token>" -H "X-KiWi-User: admin" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## HTTPS and a proxy in front

`web` listens on HTTP only. For HTTPS, put your organisation's TLS proxy (a reverse proxy, an L7 appliance) in front and pass requests on to the `web` port. What has to match:

- Write the proxy's address or range into `TRUSTED_PROXY` in `.env` (for example `10.0.0.5` or `10.0.0.0/24`). Only then are the client address, scheme and host the proxy passes (`X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`) believed; from anyone else `web` ignores them and passes on the connection's own. Without it, the limits on sign-in attempts and on guest answers see every user as the one proxy address and count them together. The default believes nobody.
- When the proxy at `TRUSTED_PROXY` sends `X-Forwarded-Proto: https`, the session cookie is marked `Secure`.
- The proxy must pass the original `Host` through, or send it in `X-Forwarded-Host` (believed from `TRUSTED_PROXY` only). Requests that change state are accepted only when their `Origin` equals the address the browser used. Setting `PUBLIC_URL` makes the addresses the server hands out (sitemaps, links, the sign-in return address) independent of either header.
- Running the API without Compose behind a proxy of your own: give that proxy's address in `API_TRUSTED_PROXIES`. Its default believes only this machine (`127.0.0.1`, `::1`).
- AI answers (`/api/answer`) and the Office (`/api/agents/stream`) are streamed responses (SSE). Switch response buffering off at the proxy in front as well and allow a generous read timeout. If the proxy is nginx, the `X-Accel-Buffering: no` that `web` sends switches buffering off.
- An upload request can be a little over 400 MB (four files of 100 MB). Set the body size limit in front at least that high. The limit of `web` itself is 512 MB.
- With the proxy on the same server, `WEB_BIND=127.0.0.1` closes the `web` port to the outside.
- The API itself limits only sign-in attempts and guests' AI answers ([API.md](API.md#limits)). Where the wiki can be reached from the internet, limit the request rate at the proxy as well (for example nginx `limit_req` on `/api/` and `/mcp`).
- Pages as Markdown and JSON (`/a/<id>.md`, `/a/<id>.json`), `/llms.txt`, `robots.txt` and the sitemaps are answered by the API through `web`; nothing has to be set for them. A proxy that caches must keep the `Vary: Accept` of page addresses, which answer Markdown to `Accept: text/markdown`.

## Backup and restore

Two things are backed up: **PostgreSQL** (all primary data) and **the `data` volume** (uploaded originals in `files/`, pictures in `media/`). The search index is not backed up; it is rebuilt. Keep `.env` somewhere too.

### Backup

```bash
docker compose exec -T postgres pg_dump -U kiwi -d kiwi -Fc > kiwi-db.dump
docker compose exec -T api tar -czf - -C /data . > kiwi-data.tar.gz
```

Both run without stopping the service. Take the database first and the files second. A file uploaded in between that is only in the file backup does no harm; the other way round, a source would be in the database without its file.

### Restore

The same procedure on a new server. Start from a finished installation with the empty stack running.

```bash
docker compose stop web worker api
docker compose exec -T postgres pg_restore -U kiwi -d kiwi --clean --if-exists < kiwi-db.dump
docker compose run --rm -T --no-deps --entrypoint tar api -xzf - -C /data < kiwi-data.tar.gz
docker compose run --rm -T api cli reindex --drop
docker compose up -d
```

After a restore, sign in with the accounts and passwords as they were at the time of the backup. Embeddings are cached in the database, so rebuilding the index does not call the embedding server again. The agents, the runners (how many and their names), and the settings for who adds files and who edits are in the database and come back with it.

### Rebuilding the search index

When the index is damaged, when the embedding model or its dimensions changed, or when the notes of an upgrade ask for it:

```bash
docker compose stop web worker
docker compose run --rm -T api cli reindex --drop
docker compose up -d
```

Why `web` and `worker` are stopped first: if another process writes to the index between dropping it and creating it, OpenSearch creates an index of the same name without settings and the rebuild fails. If that happened, stop the two and run the same command again.

## Upgrading

[Back up](#backup) first. Migrations are applied automatically when `api` starts, and there are no migrations that go back. Returning to an earlier version takes the earlier images together with the database backup from before the upgrade.

On a server with internet access:

```bash
git pull
docker compose up -d --build
```

In a closed network: carry in the new bundle and unpack it, load the images, replace `compose.yaml` with the new one, and bring the stack up. Keep `.env`, but compare it with the new `.env.example` for added variables.

```bash
docker load -i images.tar.gz
# replace compose.yaml in the folder you run from with the new one, and set KIWI_VERSION in .env to the new version
docker compose up -d
```

- `docker compose up -d` recreates only containers whose image or configuration changed. Data volumes stay.
- With `api` and several `worker`s starting together, each migration is still applied once (they take turns under a PostgreSQL advisory lock).
- A worker that is stopping takes no new tasks and lets those running finish for up to `WORKER_STOP_GRACE_SECONDS` (50 seconds by default). What is still running then goes back to the queue, the try not counted, and the next worker takes it at once. Only a worker killed outright (out of memory, or a stop grace shorter than this) leaves its tasks to wait for `WORKER_LEASE_SECONDS` (15 minutes by default).
- After an upgrade that reads files better (a new format, reading figures and so on), sources already taken in can be read again the new way. The command below queues a re-read of the current version of every source, and the workers carry on from there. Where the result of reading differs, the pages concerned may be written again, which means model calls.

  ```bash
  docker compose exec api kiwi cli reparse --all
  ```

  Pages that cited a passage whose text came out different are shown at the passage it went to, under its current name and pages, from the moment the file is read again. Sources read again before this was recorded (before migration 041) are placed once with `docker compose exec api kiwi cli successors`.

### Pages written under older instructions

A page records how it was written: the version of the writing instructions, of the rules for its kind of page, and the writer model. When an upgrade changes any of them, or you set another `LLM_MODEL`, the pages already written are not all rewritten at once. The patrol walks through them instead (the refresh walk): each round, if no file is being read and no page is waiting to be written, it sends up to `PATROL_REFRESH_PER_ROUND` (default 4) pages of the older kind to be written again, the most read first and then all the others, and remembers where it stopped. These go in the upkeep band, behind every new source and every correction.

- **What changes on a page.** The page is written again from its sources under the new instructions and verified like a new one. Corrections people made to earlier lines are carried over; pages that people edited are not touched. A page the walk sent once is not sent again for seven days, whatever came of it.
- **How long and how much.** At the defaults (a round every 10 minutes, 4 pages a round) a wiki of 3,000 pages is through in about five days and costs as much as writing 3,000 pages once (the token figures are in [SCALING.md](SCALING.md)). When the walk has been through every page it rests for seven days, then looks once more for pages it had to pass over.
- **Changing the pace.** After the first start the number is kept in the database and changed in the admin console (**Admin → Runners → Daily budget → Pages rewritten per round**, up to 50) without a restart; the variable in `.env` only sets what a new installation starts with. `0` stops the walk: old pages stay as they are until something else makes them be written. The day's token budget in the same place bounds the walk as it bounds all upkeep.
- **Watching it.** `docker compose exec api kiwi cli audit` counts, for the whole wiki, headings over a single sentence, leads that repeat the body and the other faults a reader would trip over; run it before an upgrade and again while the walk goes on. **Admin → Runners → Work waiting** shows the rewrites queued in the upkeep class.

### Coverage after an upgrade

How much of each source the pages carry is measured and kept up ([ARCHITECTURE.md](ARCHITECTURE.md#coverage)). After the upgrade that brings it (migration 042), the first patrol rounds measure every source, 500 a round, without a model; **Admin → Overview** then shows the share of the sources' lines the pages carry, and **Admin → Usage** a **Carried** column and the sources under the target. A wiki planned under the earlier rule for pages has overviews that hold up to 9,800 tokens of passages and topic pages planned from up to 14,000; the patrol plans those sources again as it repairs them, the least carried first, `PATROL_COVER_PER_ROUND` (default 3) a round in quiet time, within the day's budget. Pages of such sources are left out of the refresh walk meanwhile, so that they are not written twice.

- **All at once instead.** `docker compose exec api kiwi cli coverage --replan` queues every source whose plan cannot carry it to be planned again as an order, done before the queue's own work; `cli coverage --repair 50` repairs the fifty carried least now. Planning a source again costs a planning call and the writing of its pages: about as much as taking it in again.
- **What is kept.** A page keeps its address and history: each block of the new plan keeps the page it shares most with, and a page divided keeps its largest part under that part's name, answering to its old name too. Pages people wrote in or locked are not touched, and no page is withdrawn.
- **Watching it.** `cli coverage` prints the figures for each collection, the sources carried least and the trend by day. The same state of a source is repaired twice at most; a source still under the target after that is listed under **Admin → Overview → Needs attention**.

## More workers

Change `WORKER_REPLICAS` in `.env` and run `docker compose up -d`. To try it once, `docker compose up -d --scale worker=3` works too, but the next `up` without `--scale` returns to the value in `.env`.

Workers share one task queue in PostgreSQL, and a task about the same thing never runs twice at once, so adding workers is safe. Adding workers does not by itself add concurrency: that is the number of runners ([Agents and runners](#agents-and-runners)). More workers spread the runners over more processes, which matters when one process is short of memory or CPU, and keeps work going when a container is lost.

- **The model server is the limit.** Each worker makes up to `LLM_CONCURRENCY` calls at once (24 with OpenRouter, else 8), so the model server sees up to `WORKER_REPLICAS × LLM_CONCURRENCY` concurrent calls. Add only as much as it can serve.
- **Seats.** Workers share the runners evenly; `WORKER_MAX_SEATS` caps what one of them takes (see [Agents and runners](#agents-and-runners)).
- **Database connections**: `api` and each worker use up to 20 connections. The default `POSTGRES_MAX_CONNECTIONS=200` leaves room for up to 8 workers. Beyond that, raise it.
- **The watched folder** is scanned by every worker on its own. The same file does not come in twice (when two workers pick it up in the same moment, one logs a warning and steps back), but each worker reads every file in the folder once when it starts. Allow for that with a large folder on a slow network share.
- **The patrol** (`PATROL_MINUTES`) runs one round at a time whatever the number of workers.
- On a first run with no index yet, when several workers try to create the index at once, one side's task fails once and is retried automatically.

## Checking state

```bash
docker compose ps                                  # are postgres, opensearch, api, web healthy
curl -s http://localhost:8080/api/health           # {"ok":true,"db":"up",…} : checks web → api → database
curl -s http://localhost:8080/healthz              # ok : checks web (nginx) only
docker compose logs --tail 100 api worker          # logs (one JSON object per line)
docker compose exec api kiwi cli status          # sources with their versions and passages
docker compose exec -T postgres psql -U kiwi -d kiwi -c "select kind, status, count(*) from tasks group by 1, 2 order by 1, 2"
```

- `/api/health` can be called without signing in and makes one query to the database, waiting at most 3 seconds. It answers 200 with `"db":"up"`, or 503 with `"db":"down"` and `Retry-After` while the database cannot be reached. `ok` is also false while model calls are stopped because their cost could not be recorded (`spend_records`). It shows counts and times only, never content or settings. Use it for outside monitoring.
- `worker` has no health check (it does not listen on HTTP). If the process dies, Docker starts it again. Whether work is moving shows in the **Office** (what each agent is doing, which runners are at work, what is waiting), on **Sources** (the stage each source is at) and under **Admin → Tasks** (waiting and failed tasks, retry). A runner that says “No worker process holds this runner” means no worker is running, or none has a seat for it.
- For more detail in the logs, put `LOG_LEVEL=debug` into `.env`. Container logs are kept up to 20 MB per file, 5 files.

### When the database restarts

The wiki cannot be used while PostgreSQL is away (an upgrade, `docker compose restart postgres`, the host running out of memory), but nothing has to be restarted afterwards.

- **`api` stays up.** Requests that need the database are answered 503 with `Retry-After: 5`, and `/api/health` answers 503 with `"db":"down"`; after about a minute Docker shows `api` as `unhealthy`, which does not restart it. The connection pool tries again at most every 2 seconds, so requests succeed again within about 2 seconds of the database being back. Each refused request is logged once as `request failed: database unavailable`, with its path and no content.
- **Starting while the database is down.** `api` and `worker` wait for it instead of ending (`database not reachable; waiting` in the log, trying again at most every 15 seconds).
- **`worker` goes on.** It cannot take work (`claim failed`) until the database is back. A task that was running at the time either finishes, or fails and is retried like any failed task. If even its ending cannot be written (`task outcome not recorded`), it stays "running" until its lease runs out (`WORKER_LEASE_SECONDS`, 900 by default); the worker's housekeeping, every 30 seconds, then queues it again and it runs once more. Nothing has to be retried by hand, but such a task can be shown as running for up to the lease.
- **An error nobody caught**, which would otherwise end the Node process, is logged and ignored when it is the database being away (`database unavailable; going on`). Any other such error is logged with its stack (`process ending on an error nobody caught`), and the process ends so that Docker starts it again.

This was checked on a throwaway stack: PostgreSQL was stopped for 16 seconds under a running API and a worker with tasks in flight. Both stayed up. `/api/health` answered 503 while the database was away and 200 within a second of it accepting connections again. The four tasks whose ending could not be written were queued again after their lease ran out, and finished. `server/test/db-outage.test.ts` repeats this by cutting the connection inside the test process.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `docker compose` stops with `required variable ... is missing a value` | Fill in that variable in `.env` |
| `opensearch` does not become `healthy` or keeps restarting | `docker compose logs opensearch`. Mostly `vm.max_map_count` is too low or there is less memory than `OPENSEARCH_HEAP` |
| `api` does not start and the log says `password authentication failed` | `POSTGRES_PASSWORD` was changed after the database volume was created. Put the original value back into `.env`, or set the database's password to the new value: `docker compose exec postgres psql -U kiwi -d kiwi -c "alter user kiwi password 'newvalue'"` |
| The app loads but sign-in or search answers 502 | `api` is down. `docker compose ps`, `docker compose logs api`. When `api` comes back, `web` follows without a restart |
| Cannot sign in as `admin` | `KIWI_ADMIN_PASSWORD` is used at the first start only. Eight wrong attempts in a minute from one address are blocked for a while |
| A file stays at "reading", or no pages appear | Look for `model call retry` and `task failed` in `docker compose logs worker`. Usually the model server's address, name or key. Try the check under [Connecting model servers](#connecting-model-servers). After fixing it, retry the failed tasks under Admin → Tasks |
| Every runner in the Office says “No worker process holds this runner” | No worker is running (`docker compose ps`). When one of several workers stops, the others take its runners over within about a minute, if `WORKER_MAX_SEATS` leaves them room |
| The vision server does not start, or the GPU is out of memory | `sh scripts/check-model-host.sh` on the GPU server. Something else holds the GPU, or the context is not capped (`VISION_CONTEXT`; with Ollama set the context length explicitly) |
| Search finds results for queries that have nothing to do with your sources | No reranker, or `RERANK_MIN_SCORE=0` ([The reranker and its threshold](#the-reranker-and-its-threshold)) |
| The AI answer arrives all at once or breaks off, or the Office does not update | Response buffering and read timeout at the proxy in front ([HTTPS and a proxy in front](#https-and-a-proxy-in-front)) |
| A large upload answers 413 | The body size limit of the proxy in front. The limit for one file is 100 MB |
| Files in the watched folder do not come in | `docker compose logs worker \| grep inbox`. Folder permissions (readable by uid 1000), whether the subfolder's name equals a collection's name, whether the format is supported, whether the file was removed in the app before |
| Search returns nothing, or index errors | [Rebuilding the search index](#rebuilding-the-search-index) |
| A scanned PDF yields no text | With `VISION_MODEL` empty, scanned pages are not read |

On distributions that run SELinux in enforcing mode, containers may be unable to read the watched folder. The procedures in this guide were not checked in such an environment.

## Stopping and removing

```bash
docker compose down        # removes the containers only. Data (volumes) stays
docker compose down -v     # removes the volumes too. The database, the index and the uploaded files are all gone
```
