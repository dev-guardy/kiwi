import { isIP } from 'node:net';
import { resolve } from 'node:path';
import type { Window } from './llm/window.ts';

function str(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable ${name}`);
}
function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number`);
  return n;
}
function opt(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
}
/**
 * Networks in CIDR form, comma-separated (10.20.0.0/16, fd00::/8; a bare address is one host).
 * A malformed entry stops start-up: silently dropping it would leave a network shut that an
 * operator meant to open, or, worse, read "10.0.0.0/" as the whole address space.
 */
function networks(name: string, fallback = ''): string[] {
  return (opt(name) ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(raw);
      const family = m ? isIP(m[1]!) : 0;
      const bits = family === 6 ? 128 : 32;
      const prefix = m?.[2] === undefined ? bits : Number(m[2]);
      if (!m || !family || prefix > bits)
        throw new Error(
          `Environment variable ${name}: "${raw}" is not a network. Write CIDRs such as 10.20.0.0/16, separated by commas.`,
        );
      return `${m[1]}/${prefix}`;
    });
}

/**
 * The least cosine similarity that is a match, by embedding model: between what a model gives a question and the
 * passages that answer it, and what it gives a question and passages about something else. Measured over the English
 * sample wiki with twelve questions of each kind (highest unrelated / lowest tenth-best related): bge-m3 0.47 / 0.52,
 * text-embedding-3 0.21 / 0.36, multilingual-e5-large 0.78 / 0.78. Another model: scripts/score-probe.ts.
 */
const MIN_COSINE: Array<[model: RegExp, floor: number]> = [
  [/bge-m3/i, 0.48],
  [/text-embedding-3-/i, 0.27],
  [/multilingual-e5-large/i, 0.79],
];
export const minCosineOf = (model: string): number => MIN_COSINE.find(([m]) => m.test(model))?.[1] ?? 0.3;

/**
 * The least score of a reranker that is a match, by model, so that a query about nothing in the wiki finds nothing.
 * Measured the same way with eight questions of each kind (best passage for an unrelated one / tenth best for a related
 * one): cohere/rerank-5-fast 0.005 / 0.012, mongodb/rerank-3-lite 0.289 / 0.294; bge-reranker-v2-m3 in docs/DEPLOY.md.
 * Nothing is dropped by a model that is not here.
 */
const MIN_SCORE: Array<[model: RegExp, floor: number]> = [
  [/bge-reranker/i, 0.01],
  [/cohere\/rerank-/i, 0.01],
  [/mongodb\/rerank-3-lite/i, 0.29],
];
export const minScoreOf = (model: string): number => MIN_SCORE.find(([m]) => m.test(model))?.[1] ?? 0;

export const config = {
  databaseUrl: str('DATABASE_URL', 'postgres://kiwi:kiwi@127.0.0.1:54329/kiwi'),
  /** How long one statement of the API may run (db.ts, limitStatements); 0 for no limit. The worker has none. */
  databaseStatementMs: num('DATABASE_STATEMENT_TIMEOUT_MS', 60_000),
  opensearchUrl: str('OPENSEARCH_URL', 'http://127.0.0.1:9209'),
  indexPrefix: str('INDEX_PREFIX', 'kiwi'),
  dataDir: resolve(str('DATA_DIR', resolve(import.meta.dirname, '../../data'))),
  port: num('PORT', 4100),
  host: str('HOST', '127.0.0.1'),
  sessionDays: num('SESSION_DAYS', 14),
  // Lets a trusted platform (the chat server) call on behalf of its users. At least 24 characters; unset disables it.
  serviceToken: opt('KIWI_SERVICE_TOKEN'),
  // Whether a user the platform names whom nobody here knows is refused, or given an account (auth/platform.ts).
  platformAccounts: (str('PLATFORM_ACCOUNTS', 'refuse') === 'make' ? 'make' : 'refuse') as 'refuse' | 'make',
  // Whether the platform may send the people it acts for on to a page here already signed in (auth/handover.ts).
  platformSignIn: str('PLATFORM_SIGN_IN', 'off') === 'on',
  // Reading without signing in. When on, the principal "all" means anyone who can reach
  // the server, and "members" means anyone signed in. Off: every request needs a login.
  guestAccess: str('GUEST_ACCESS', 'off') === 'on',
  // Whether people may make tokens for their own tools (auth/tokens.ts). Off, those there are do not work either.
  personalTokens: str('PERSONAL_TOKENS', 'on') !== 'off',
  // The address people reach this server at, e.g. https://wiki.example.com. Used for addresses
  // handed to other systems (the sign-in redirect).
  publicUrl: opt('PUBLIC_URL'),
  // Proxies in front of the API (the stack's web server), as networks: only a request from one of
  // them is believed when it says who the client is and which host and scheme the browser used
  // (X-Forwarded-For, -Host, -Proto; api/client.ts). Unset: this machine only.
  trustedProxies: networks('API_TRUSTED_PROXIES', '127.0.0.1/32,::1/128'),
  // Pages as HTML for search engines and link previews (api/seo.ts). The API fills the web
  // app's own index.html, which it reads from here: the web server's address inside the
  // deployment. Unset: the API serves no pages and the web server answers with the bare app.
  webShellUrl: opt('WEB_SHELL_URL'),
  // Whether search engines may index what guests can read. 'auto' follows GUEST_ACCESS:
  // a wiki nobody can read without signing in has nothing to index. 'off' forbids it.
  indexing: (str('SEO_INDEXING', 'auto') === 'off' ? 'off' : 'auto') as 'auto' | 'off',
  // Single sign-on through an OpenID Connect provider (Keycloak, ADFS, Azure AD, Dex, ...).
  // Without OIDC_ISSUER the feature does not exist: no routes answer, nothing changes.
  oidc: {
    issuer: opt('OIDC_ISSUER'),
    clientId: opt('OIDC_CLIENT_ID'),
    clientSecret: opt('OIDC_CLIENT_SECRET'),
    scopes: str('OIDC_SCOPES', 'openid profile email'),
    // Where the provider sends people back. Defaults to PUBLIC_URL + /api/auth/oidc/callback.
    redirectUrl: opt('OIDC_REDIRECT_URL'),
    // Claims read from the ID token: the login name (then email, then sub), the display name, the groups.
    loginClaim: str('OIDC_LOGIN_CLAIM', 'preferred_username'),
    nameClaim: str('OIDC_NAME_CLAIM', 'name'),
    groupsClaim: str('OIDC_GROUPS_CLAIM', 'groups'),
    // Members of this provider group are administrators here; set, it decides at every sign-in.
    adminGroup: opt('OIDC_ADMIN_GROUP'),
    // on: passwords are for local administrators only; everyone else signs in through the provider.
    only: str('OIDC_ONLY', 'off') === 'on',
  },
  // AI answers a guest address may ask for per minute (each one is a model call).
  guestAnswersPerMinute: num('GUEST_ANSWERS_PER_MINUTE', 6),
  // The same for a signed-in person, and for an assistant searching as them (api/asks.ts).
  memberAsksPerMinute: num('MEMBER_ASKS_PER_MINUTE', 30),
  // A folder watched for new files. Each subfolder name is a collection; files directly in it go to the default one.
  watchDir: opt('WATCH_DIR'),
  // Unattended upkeep of the wiki: minutes between rounds, 0 to turn it off.
  patrolMinutes: num('PATROL_MINUTES', 10),
  // Per round: pages written by an older model or older instructions that are written again (0: never),
  // and pages drawn from several documents that are checked for disagreement between them (0: never).
  patrolRefresh: num('PATROL_REFRESH_PER_ROUND', 4),
  patrolConflicts: num('PATROL_CONFLICTS_PER_ROUND', 2),

  // Chat model: any OpenAI-compatible /chat/completions endpoint (llm/provider.ts).
  llm: {
    // No default: where the text of your documents is sent is for you to say. Nothing is written until both are set.
    baseUrl: str('LLM_BASE_URL', ''),
    apiKey: opt('LLM_API_KEY'),
    model: str('LLM_MODEL', ''),
    // openrouter | vllm | openai: how the server is told what the OpenAI request does not say. Empty: from the address.
    provider: opt('LLM_PROVIDER'),
    // A JSON object added to every request, last: what only your server understands (routing, sampling).
    extraBody: opt('LLM_EXTRA_BODY'),
    // A stronger model for the steps where judgment matters most. Defaults to LLM_MODEL.
    strongModel: opt('LLM_STRONG_MODEL'),
    // A model per stage of the work, for running the bulk on a cheaper model than the part that
    // matters most (or the other way round). Each defaults to LLM_STRONG_MODEL where that applied
    // before (verify, plan), then to LLM_MODEL.
    stage: {
      write: opt('LLM_MODEL_WRITE'),
      verify: opt('LLM_MODEL_VERIFY'),
      plan: opt('LLM_MODEL_PLAN'),
      answer: opt('LLM_MODEL_ANSWER'),
    },
    // Input budget per call. Size this to the smallest model you will run, not the largest.
    contextTokens: num('LLM_CONTEXT_TOKENS', 96_000),
    maxOutputTokens: num('LLM_MAX_OUTPUT_TOKENS', 16_000),
    // What the model takes in at once, where it was chosen in the console and its server says (llm/window.ts).
    window: undefined as Window | undefined,
    // Calls at a time from one process. 0: by the provider (llm/provider.ts, atOnce).
    concurrency: num('LLM_CONCURRENCY', 0),
    timeoutMs: num('LLM_TIMEOUT_MS', 300_000),
    // off | low | medium | high: how much a model that can think does so before it answers. The pipeline asks for
    // JSON and plain answers and never reads the thinking, so it is off unless a model writes better with it.
    reasoning: str('LLM_REASONING', 'off'),
  },
  // Vision: a model that takes pictures, on an OpenAI-compatible /chat/completions endpoint.
  // It reads figures found in documents and the text of scanned pages. Without a model,
  // pictures are still kept and shown, with only the captions the files give them.
  vision: {
    model: opt('VISION_MODEL'),
    baseUrl: opt('VISION_BASE_URL'),
    apiKey: opt('VISION_API_KEY'),
    // As LLM_PROVIDER and LLM_EXTRA_BODY, for the vision model's own endpoint. Without VISION_BASE_URL the vision model
    // is reached at the chat model's endpoint, and is told what the chat model is.
    provider: opt('VISION_PROVIDER'),
    extraBody: opt('VISION_EXTRA_BODY'),
    concurrency: num('VISION_CONCURRENCY', 4),
    // Pictures read per document; beyond this they are kept unread.
    maxPerDocument: num('VISION_MAX_PER_DOCUMENT', 300),
  },
  // Layout: a document layout service (Docling Serve) that says where each table of a PDF page is and where its cells
  // are, ruled or not (parse/layout.ts). The text stays the PDF's own. Without it a table is found from the lines drawn
  // between its cells, and one printed without them is read as rows of text.
  layout: {
    baseUrl: opt('LAYOUT_BASE_URL'),
    apiKey: opt('LAYOUT_API_KEY'),
    // Pages sent in one request, and requests at once: a long report is read in parts, each within the time below and
    // within the service's own wait for a request (DOCLING_SERVE_MAX_SYNC_WAIT, set to 600 s in compose.models.yaml).
    // On a GPU a page takes one to three seconds, on a CPU several times that.
    pagesPerRequest: Math.max(1, num('LAYOUT_PAGES_PER_REQUEST', 8)),
    concurrency: Math.max(1, num('LAYOUT_CONCURRENCY', 2)),
    timeoutMs: num('LAYOUT_TIMEOUT_MS', 600_000),
  },
  // Transcription: what is said in a recording, from any service that takes OpenAI's POST /audio/transcriptions
  // (parse/transcribe.ts). Without it recordings are not taken in: there is nothing in them a wiki could read.
  transcribe: {
    baseUrl: opt('TRANSCRIBE_BASE_URL'),
    apiKey: opt('TRANSCRIBE_API_KEY'),
    model: opt('TRANSCRIBE_MODEL'),
    // The language spoken, as a two-letter code ("en"). Empty: the model tells it by listening, stretch by stretch.
    language: opt('TRANSCRIBE_LANGUAGE'),
    // The most the service takes in one request (OpenAI and Groq: 25 MB), and how long a stretch of a recording is.
    maxBytes: Math.max(1, num('TRANSCRIBE_MAX_MB', 24)) * 1024 * 1024,
    partMinutes: Math.max(1, num('TRANSCRIBE_PART_MINUTES', 9)),
    concurrency: Math.max(1, num('TRANSCRIBE_CONCURRENCY', 2)),
    timeoutMs: num('TRANSCRIBE_TIMEOUT_MS', 900_000),
  },
  // Slides are drawn with LibreOffice when it is there (the binary, or a wrapper taking the same
  // arguments). Without it a deck is read from its text alone.
  office: {
    soffice: opt('SOFFICE_PATH'),
    timeoutSeconds: num('SOFFICE_TIMEOUT_SECONDS', 180),
    // Slides drawn per deck; beyond this they are read from their text.
    maxSlides: num('SLIDE_LOOK_MAX', 60),
  },
  // Limits on reading one file, whatever its format. Every limit is a refusal or a cut that the
  // file's extraction status reports; none of them is silent. See docs/FORMATS.md.
  parse: {
    // libheif's heif-convert, which opens the photographs of phones (HEIC); without it they are refused.
    heifConvert: opt('HEIF_CONVERT_PATH'),
    // Largest file taken in from the watched folder, as an archive member or as a mail attachment.
    maxFileBytes: num('PARSE_MAX_FILE_MB', 100) * 1024 * 1024,
    // Wall-clock time and memory for reading one file, in a thread of its own that is stopped when either runs out.
    // The vision model's reading of pictures comes after this and is not counted.
    timeoutSeconds: num('PARSE_TIMEOUT_SECONDS', 600),
    memoryMb: num('PARSE_MEMORY_MB', 2048),
    // What all the parts of one ZIP-based file may inflate to together.
    maxUnpackedBytes: num('PARSE_MAX_UNPACKED_MB', 200) * 1024 * 1024,
    // Pages of a PDF read; the rest is reported as not read.
    maxPdfPages: num('PDF_MAX_PAGES', 3000),
    // Sheets and CSV: rows read from the top of each sheet, rows kept from its bottom when it is cut,
    // columns, and cells in the whole workbook.
    sheetRows: num('SHEET_MAX_ROWS', 1000),
    sheetTailRows: num('SHEET_TAIL_ROWS', 10),
    sheetColumns: num('SHEET_MAX_COLUMNS', 100),
    sheetCells: num('SHEET_MAX_CELLS', 200_000),
    // The rows between, up to this many in the whole workbook, are kept to be found: searched and read like any other
    // passage, and never written about row by row (parse/types.ts, Records).
    sheetFoundRows: num('SHEET_FOUND_ROWS', 50_000),
    // An archive of documents is unpacked into one upload per document: at most this many, counting those of the
    // archives in it, and no entry that inflates more than this many times its packed size.
    archiveFiles: num('ARCHIVE_MAX_FILES', 200),
    archiveRatio: num('ARCHIVE_MAX_RATIO', 200),
    // Attachments of a mail taken in as documents of their own.
    mailAttachments: num('MAIL_MAX_ATTACHMENTS', 20),
    // Parts of one mail or saved web page (MHT) read; elements of one HTML page read; chapters of one EPUB read.
    mailParts: num('MAIL_MAX_PARTS', 500),
    htmlNodes: num('HTML_MAX_NODES', 2_000_000),
    bookChapters: num('EPUB_MAX_CHAPTERS', 2000),
  },
  // Embeddings: OpenAI-compatible /embeddings (TEI, Infinity, vLLM, OpenRouter).
  embedding: {
    baseUrl: opt('EMBEDDING_BASE_URL'),
    apiKey: opt('EMBEDDING_API_KEY'),
    model: str('EMBEDDING_MODEL', 'baai/bge-m3'),
    dims: num('EMBEDDING_DIMS', 1024),
    batch: num('EMBEDDING_BATCH', 32),
    maxChars: num('EMBEDDING_MAX_CHARS', 6000),
    // Passages less similar to the query than this are not results. Each model has its own (minCosineOf).
    minCosine: num('EMBEDDING_MIN_COSINE', minCosineOf(str('EMBEDDING_MODEL', 'baai/bge-m3'))),
  },
  // An assistant's question is read by the answering model before it is searched (search/plan.ts): whether it asks
  // several things, about one source as a whole, or what several sources say. Off: every question is one search.
  // What the MCP tool `search` gives a model as text (api/agent.ts, searchText): passages up to about this many tokens
  // in full, the rest one line each, by title and ref, for the model to open.
  agentText: { tokens: Math.max(500, num('AGENT_TEXT_TOKENS', 8000)) },
  searchPlan: {
    on: str('SEARCH_PLAN', 'on') === 'on',
    // Past this the question is searched as it stands. An assistant takes seconds to answer anyway, and a question
    // searched as it stands for want of a second more is the costlier outcome: on a loaded machine one reading in
    // eleven came later than 2.5 seconds.
    timeoutMs: num('SEARCH_PLAN_TIMEOUT_MS', 4000),
  },
  // A question that a spreadsheet answers only as a whole (how many, how much in all, which most) is reckoned from all
  // its rows, by a query the chat model writes (tables/reckon.ts). Off: it is answered from the rows the search found.
  tables: { on: str('SEARCH_TABLES', 'on') === 'on' },
  // Reranker: a /rerank endpoint (TEI / Infinity / Cohere-compatible shape).
  rerank: {
    baseUrl: opt('RERANK_BASE_URL'),
    apiKey: opt('RERANK_API_KEY'),
    model: str('RERANK_MODEL', 'baai/bge-reranker-v2-m3'),
    topN: num('RERANK_TOP_N', 30),
    // Texts per request; keep at or below the server's own limit.
    batch: Math.max(1, num('RERANK_BATCH', 32)),
    timeoutMs: num('RERANK_TIMEOUT_MS', 1500),
    // How long an assistant's search waits for it: an assistant takes seconds to answer anyway, and passages nobody
    // judged cost it more than the wait does.
    assistantTimeoutMs: num('RERANK_ASSISTANT_TIMEOUT_MS', 6000),
    // Results the reranker scores below this are dropped (0 keeps everything). Each model has its own (minScoreOf).
    minScore: num('RERANK_MIN_SCORE', minScoreOf(str('RERANK_MODEL', 'baai/bge-reranker-v2-m3'))),
  },
  // The deployment-wide interface language ('en' or 'ko'), and the
  // language pages are written in. English is what the project ships with.
  defaultLocale: ((v) => (v === 'ko' ? 'ko' : 'en'))(str('DEFAULT_LOCALE', 'en')) as 'en' | 'ko',
  contentLang: ((v) => (v === 'ko' ? 'ko' : 'en'))(str('CONTENT_LANG', str('DEFAULT_LOCALE', 'en'))) as 'en' | 'ko',
  // Agents: the seats work is done at. The number of enabled seats is set in the admin console and
  // kept in the database; AGENTS is only what a new installation starts with.
  agents: {
    // Runners on a new installation. 0: by the writing model's provider (agents/roster.ts, startingRunners).
    initial: num('AGENTS', 0),
    max: num('AGENTS_MAX', 32),
    // The most seats one worker process may hold. Worker processes share the enabled seats evenly
    // among themselves; this only caps what a single one takes (a small machine among large ones).
    perWorker: num('WORKER_MAX_SEATS', 32),
  },
  worker: {
    concurrency: num('WORKER_CONCURRENCY', 6),
    pollMs: num('WORKER_POLL_MS', 500),
    leaseSeconds: num('WORKER_LEASE_SECONDS', 900),
    /** How long a stopping worker lets the tasks in hand finish before handing them back. Under Compose's stop_grace_period (1m). */
    stopGraceSeconds: num('WORKER_STOP_GRACE_SECONDS', 50),
  },
  compile: {
    // Evidence budget for one article, in tokens.
    articleEvidenceTokens: num('ARTICLE_EVIDENCE_TOKENS', 14_000),
    conceptEvidenceTokens: num('CONCEPT_EVIDENCE_TOKENS', 20_000),
    verify: str('COMPILE_VERIFY', 'on') !== 'off',
    maxVariantsPerTopic: num('MAX_VARIANTS_PER_TOPIC', 4),
    // Below this many tokens of its own, a block of a document is held by its overview rather than
    // made a page (compile/page-rule.ts): about two short paragraphs.
    minPageTokens: num('MIN_PAGE_TOKENS', 250),
    // What one page is planned to carry: the tokens of the passages written into it in full
    // (compile/page-rule.ts). A page keeps about four fifths of the length of what it carries, and
    // past 12,000 characters it is longer than one sitting (eval/audit.ts, page.long).
    pageCarryTokens: num('PAGE_CARRY_TOKENS', 4_000),
  },
  // Coverage (compile/coverage.ts): how much of each document the published pages carry.
  coverage: {
    // The share of a document's lines its pages must carry for the patrol to leave it alone.
    target: Number(process.env.COVERAGE_TARGET ?? 0.9),
    // Documents under the target the patrol repairs per round (an administrator's setting overrides it). 0: measure only.
    perRound: num('PATROL_COVER_PER_ROUND', 3),
  },
  // Export (api/export.ts): the largest archive one request may produce. An export that would be
  // larger is refused before it starts; one that grows past it while being written is cut there and
  // says so in its manifest.
  export: {
    maxBytes: num('EXPORT_MAX_MB', 2048) * 1024 * 1024,
  },
  // Web intake (web/, docs/WEB-INTAKE.md). Nothing is fetched unless an administrator has set
  // up a web source with an allow-list; these are the limits around every fetch.
  web: {
    // Fetches at once over all workers (the lane 'web'), and requests at once to one host.
    concurrency: num('WEB_CONCURRENCY', 4),
    hostConcurrency: num('WEB_HOST_CONCURRENCY', 1),
    // Time to connect, and for the whole answer including redirects.
    connectMs: num('WEB_CONNECT_TIMEOUT_MS', 10_000),
    totalMs: num('WEB_TIMEOUT_MS', 30_000),
    // No source may allow more than this per answer, after decompression.
    maxBytes: num('WEB_MAX_MB', 50) * 1024 * 1024,
    maxRedirects: Math.max(0, Math.min(5, num('WEB_MAX_REDIRECTS', 5))),
    // Answers of 404 or 410 in a row before a page is marked gone (never deleted).
    goneAfter: Math.max(1, num('WEB_GONE_AFTER', 3)),
    // Sent with every request. Default: KiWiBot/<version> (+PUBLIC_URL when set). Never a person's name or address.
    userAgent: opt('WEB_USER_AGENT'),
    // Off by default. For an intranet install only: networks (CIDR, e.g. 10.20.0.0/16) whose
    // private addresses may be fetched. Link-local (incl. 169.254.169.254), multicast and
    // unspecified addresses are refused even when listed.
    // Checked here, so a malformed entry stops start-up rather than the first fetch.
    privateNetworks: networks('WEB_ALLOW_PRIVATE_NETWORKS'),
  },
} as const;

export type Config = typeof config;

type Writable<T> = { -readonly [K in keyof T]: T[K] };
/**
 * The part of `config` that changes while the service runs: the models chosen in the console (llm/chosen.ts, which alone
 * writes here). Everything else reads `config`, when it needs a value and not once at start.
 */
export const live: {
  llm: Pick<
    Writable<typeof config.llm>,
    'baseUrl' | 'model' | 'apiKey' | 'contextTokens' | 'maxOutputTokens' | 'window'
  >;
  compile: Pick<Writable<typeof config.compile>, 'articleEvidenceTokens' | 'conceptEvidenceTokens' | 'pageCarryTokens'>;
  embedding: Pick<Writable<typeof config.embedding>, 'baseUrl' | 'model' | 'apiKey' | 'minCosine'>;
  vision: Pick<Writable<typeof config.vision>, 'baseUrl' | 'model' | 'apiKey'>;
  rerank: Pick<Writable<typeof config.rerank>, 'baseUrl' | 'model' | 'apiKey' | 'minScore'>;
} = {
  llm: config.llm,
  compile: config.compile,
  embedding: config.embedding,
  vision: config.vision,
  rerank: config.rerank,
};
