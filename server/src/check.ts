/**
 * `cli check`: whether everything this installation is configured to use is there and answers.
 *
 * Each service gets the smallest real request the wiki itself would make, through the same code
 * the wiki uses: the database a query, the search engine its version and plugins, each chat model
 * a one-word reply, the vision model a small picture, the embedding model one text (and the length
 * of the vector it returns), the reranker two texts. So a check that passes means the wiki's own
 * calls will reach the service, not only that a port is open. Model calls are not recorded (llm/client.ts, `probe`):
 * the check is how an operator finds out that the database cannot take records.
 *
 * What is not configured is reported as missing, with what the wiki does without it; that is not
 * a failure. A failure is something configured that does not work. The exit status is 1 when
 * anything failed.
 *
 * Nothing secret is printed. Keys and passwords are never shown; what the services say in reply is
 * shown, scrubbed of every configured secret and of credentials in addresses, because a
 * provider's error message may repeat what it was sent.
 */

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { discover } from './auth/oidc.ts';
import { config } from './config.ts';
import { sql } from './db.ts';
import { chat, embed, modelFor, providers, rerank, type Stage, serversOf } from './llm/client.ts';
import { windowOf } from './llm/window.ts';
import { askPages, engineOf } from './parse/layout.ts';
import { listen, transcribeEnabled } from './parse/transcribe.ts';
import { os } from './search/os.ts';
import { INDEX } from './search/schema.ts';
import { errorMessage } from './util/log.ts';

export type Outcome = 'ok' | 'missing' | 'failed';

export interface Check {
  name: string;
  outcome: Outcome;
  detail: string;
}

/** A check that has not answered by then is reported as failed rather than waited for. */
const PATIENCE_MS = { service: 20_000, model: 90_000 };

// ───────────────────────── keeping secrets out of the output ─────────────────────────

/** Every value configured as a secret, longest first so that one containing another is replaced whole. */
function secretValues(): string[] {
  const values = [
    config.llm.apiKey,
    config.vision.apiKey,
    config.embedding.apiKey,
    config.rerank.apiKey,
    config.layout.apiKey,
    config.transcribe.apiKey,
    config.oidc.clientSecret,
    config.serviceToken,
    process.env.KIWI_ADMIN_PASSWORD,
    process.env.POSTGRES_PASSWORD,
    passwordIn(config.databaseUrl),
    passwordIn(config.opensearchUrl),
  ];
  return [...new Set(values.filter((v): v is string => !!v && v.length >= 4))].sort((a, b) => b.length - a.length);
}

function passwordIn(url: string): string | undefined {
  try {
    const p = new URL(url).password;
    return p ? decodeURIComponent(p) : undefined;
  } catch {
    return undefined;
  }
}

/** The text with every configured secret, every credential in an address and every bearer token replaced. */
export function scrub(text: string, secrets: string[] = secretValues()): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join('[secret]');
  return out
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]*@/gi, '$1[secret]@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, '$1 [secret]');
}

/** Where a service is, for the reader: scheme, host and path, without credentials or query. */
export function place(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')}`;
  } catch {
    return '(not a valid address)';
  }
}

// ───────────────────────── the checks ─────────────────────────

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} s`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const ok = (name: string, detail: string): Check => ({ name, outcome: 'ok', detail });
const missing = (name: string, detail: string): Check => ({ name, outcome: 'missing', detail });
const failed = (name: string, detail: string): Check => ({ name, outcome: 'failed', detail });

/**
 * What went wrong, as the service or the library said it, scrubbed. The lines the checks write
 * themselves name places through place() and hold no secret; an error message is the one thing
 * that repeats what was sent.
 */
const said = (e: unknown): string => {
  // fetch() says only "fetch failed"; why (refused, unknown host, bad certificate) is in its cause.
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : undefined;
  const code = (cause as { code?: string } | undefined)?.code;
  return scrub(cause ? `${errorMessage(e)} (${code ? `${code}: ` : ''}${cause.message})` : errorMessage(e));
};

/** Run `work`; if it throws or takes too long, the check failed with what it said, and where. */
async function attempt(
  name: string,
  ms: number,
  work: () => Promise<Check | Check[]>,
  where?: () => string | undefined,
): Promise<Check[]> {
  try {
    const r = await within(ms, work());
    return Array.isArray(r) ? r : [r];
  } catch (e) {
    const at = where?.();
    return [failed(name, at ? `${at}: ${said(e)}` : said(e))];
  }
}

function databasePlace(): string {
  try {
    const u = new URL(config.databaseUrl);
    return `${u.host}${u.pathname}`;
  } catch {
    return '(DATABASE_URL is not a valid address)';
  }
}

async function database(): Promise<Check[]> {
  const [row] = await sql<{ version: string }[]>`select current_setting('server_version') as version`;
  const out = [ok('database', `PostgreSQL ${row?.version ?? '?'} at ${databasePlace()}`)];
  // Migrations: those in this release against those the database has.
  const files = (await readdir(resolve(import.meta.dirname, '../migrations'))).filter((f) => f.endsWith('.sql')).sort();
  const [has] = await sql<{ exists: boolean }[]>`select to_regclass('schema_migrations') is not null as exists`;
  const applied = has?.exists
    ? new Set((await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name))
    : new Set<string>();
  const pending = files.filter((f) => !applied.has(f));
  const unknown = [...applied].filter((f) => !files.includes(f));
  if (unknown.length) {
    out.push(
      failed(
        'migrations',
        `the database has ${unknown.length} migration(s) this release does not know (${unknown.slice(0, 3).join(', ')}): it was used by a newer release`,
      ),
    );
  } else if (pending.length) {
    out.push(
      missing(
        'migrations',
        `${pending.length} of ${files.length} not applied yet (from ${pending[0]}); the API and the workers apply them when they start, or run \`cli migrate\``,
      ),
    );
  } else {
    out.push(ok('migrations', `all ${files.length} applied`));
  }
  return out;
}

async function search(): Promise<Check[]> {
  const root = await os<{ version?: { number?: string; distribution?: string } }>('GET', '/');
  const out = [
    ok(
      'search',
      `${root.version?.distribution === 'opensearch' ? 'OpenSearch' : 'search engine'} ${root.version?.number ?? '?'} at ${place(config.opensearchUrl)}`,
    ),
  ];
  const plugins = await os<Array<{ component?: string }>>('GET', '/_cat/plugins?format=json');
  out.push(
    plugins.some((p) => p.component === 'analysis-nori')
      ? ok('korean analysis', 'analysis-nori is installed')
      : failed(
          'korean analysis',
          'analysis-nori is not installed; the index mapping needs it (docker/opensearch/Dockerfile installs it)',
        ),
  );
  const present: string[] = [];
  for (const alias of Object.values(INDEX)) {
    const exists = await os('HEAD', `/_alias/${alias}`).then(
      () => true,
      () => false,
    );
    if (exists) present.push(alias);
  }
  const all = Object.values(INDEX);
  out.push(
    present.length === all.length
      ? ok('indices', `${all.join(', ')}`)
      : missing(
          'indices',
          `${all.filter((a) => !present.includes(a)).join(', ')} not created yet; they are made when the first source is indexed, or with \`cli reindex\``,
        ),
  );
  return out;
}

/**
 * A note for an endpoint taken for a plain OpenAI-compatible server (llm/provider.ts) that says it is vLLM, as vLLM does
 * by owning the models it lists: so taken, it is not told how much to think, and a model that thinks does so every call.
 */
async function vllmUnnamed(provider: string, base: string, key: string | undefined, setting: string): Promise<string> {
  if (provider !== 'openai') return '';
  try {
    const res = await fetch(`${base}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(PATIENCE_MS.service),
    });
    const listed = res.ok ? ((await res.json()) as { data?: Array<{ owned_by?: unknown }> }).data : undefined;
    return Array.isArray(listed) && listed.some((m) => m?.owned_by === 'vllm')
      ? `; the server is vLLM: set ${setting}=vllm so that it is told how much to think`
      : '';
  } catch {
    return '';
  }
}

async function chatModels(): Promise<Check[]> {
  if (!config.llm.baseUrl || !config.llm.model) {
    return [
      missing(
        'chat model',
        'LLM_BASE_URL and LLM_MODEL are not set: sources are read and searched, but no page is written and search gives no answers',
      ),
    ];
  }
  // One request per distinct model, naming the stages it serves.
  const stages = new Map<string, Stage[]>();
  for (const stage of ['write', 'verify', 'plan', 'answer'] as const) {
    const model = modelFor(stage);
    stages.set(model, [...(stages.get(model) ?? []), stage]);
  }
  const note = vllmUnnamed(providers.chat, config.llm.baseUrl, config.llm.apiKey, 'LLM_PROVIDER');
  return Promise.all(
    [...stages].map(async ([model, used]) => {
      const name = `chat model (${used.join(', ')})`;
      const started = Date.now();
      try {
        // Enough tokens that a model which thinks before it answers still reaches its answer.
        await within(
          PATIENCE_MS.model,
          chat({
            purpose: 'check',
            model,
            system: 'Answer with one word.',
            user: 'Reply with the word OK.',
            maxTokens: 256,
            temperature: 0,
            probe: true,
          }),
        );
        const at = `${model} at ${place(config.llm.baseUrl)} (${providers.chat})`;
        const answered = `${at} answered in ${Date.now() - started} ms${await note}`;
        // Asked now that it has answered: a server that loads models when they are called for has it in memory.
        const window = await windowOf({ base_url: config.llm.baseUrl, model, api_key: config.llm.apiKey });
        const needed = config.llm.contextTokens + config.llm.maxOutputTokens;
        return window && window.tokens < needed
          ? failed(
              name,
              `${answered}, and takes ${window.tokens} tokens at once, fewer than LLM_CONTEXT_TOKENS and LLM_MAX_OUTPUT_TOKENS add up to (${needed}): lower them to fit, or run the model with a longer context`,
            )
          : ok(name, answered);
      } catch (e) {
        return failed(name, `${model} at ${place(config.llm.baseUrl)} (${providers.chat}): ${said(e)}`);
      }
    }),
  );
}

async function vision(): Promise<Check> {
  if (!config.vision.model) {
    return missing(
      'vision model',
      'VISION_MODEL is not set: pictures are kept with the captions their files give them, and a scanned page with no text layer cannot be read',
    );
  }
  const base = config.vision.baseUrl ?? config.llm.baseUrl;
  if (!base) return failed('vision model', 'VISION_MODEL is set but neither VISION_BASE_URL nor LLM_BASE_URL is');
  // A small picture with one shape on it: the request has the same form as the wiki's own readings.
  const canvas = createCanvas(64, 64);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#000000';
  g.fillRect(16, 16, 32, 32);
  const started = Date.now();
  await within(
    PATIENCE_MS.model,
    chat({
      purpose: 'check',
      probe: true,
      system: 'Answer with one word.',
      user: 'What colour is the square?',
      maxTokens: 256,
      temperature: 0,
      images: [{ mime: 'image/png', data: canvas.toBuffer('image/png') }],
    }),
  );
  // Reached at the writer's endpoint it is told what the writer is, and the writer's line says what to set.
  const note = config.vision.baseUrl
    ? await vllmUnnamed(
        providers.vision,
        config.vision.baseUrl,
        config.vision.apiKey ?? config.llm.apiKey,
        'VISION_PROVIDER',
      )
    : '';
  return ok(
    'vision model',
    `${config.vision.model} at ${place(base)} (${providers.vision}) read a picture in ${Date.now() - started} ms${note}`,
  );
}

async function embeddings(): Promise<Check> {
  if (!config.embedding.baseUrl) {
    return missing(
      'embeddings',
      'EMBEDDING_BASE_URL is not set: search finds words, not meanings (keyword search only)',
    );
  }
  // embed() refuses a vector of another length than EMBEDDING_DIMS, which the index is built for. Where several servers
  // hold the model, each is asked once: requests go to them in turn.
  const servers = serversOf(config.embedding.baseUrl);
  let vector: number[] | undefined;
  for (const _ of servers) [vector] = await embed(['connection check']);
  return ok(
    'embeddings',
    `${config.embedding.model} at ${servers.map(place).join(' and ')}: ${vector?.length ?? 0} dimensions, as EMBEDDING_DIMS says`,
  );
}

async function reranker(): Promise<Check> {
  if (!config.rerank.baseUrl)
    return missing('reranker', 'RERANK_BASE_URL is not set: results are ordered without a second look');
  // Each server that holds the model is asked once (requests go to them in turn); the slowest is the one reported.
  const servers = serversOf(config.rerank.baseUrl);
  const at = servers.map(place).join(' and ');
  let ms = 0;
  for (const _ of servers) {
    const started = Date.now();
    const [related, unrelated] = await rerank('Where do cats sleep?', [
      'Cats sleep in warm, quiet places.',
      'The train leaves at nine.',
    ]);
    ms = Math.max(ms, Date.now() - started);
    // A reranker that scores the unrelated text higher is not ranking: the wrong model, or not a reranker.
    if ((related ?? 0) <= (unrelated ?? 0))
      return failed(
        'reranker',
        `${config.rerank.model} at ${at} answered but scored an unrelated text higher; is RERANK_MODEL a reranker?`,
      );
  }
  const slow =
    ms > config.rerank.timeoutMs * 0.8
      ? ` (close to RERANK_TIMEOUT_MS, ${config.rerank.timeoutMs} ms, after which search goes on without it)`
      : '';
  return ok('reranker', `${config.rerank.model} at ${at} answered in ${ms} ms${slow}`);
}

/** A PDF of one page with one line of text, its cross-reference table measured: what the layout service is sent. */
function onePagePdf(): Uint8Array {
  const content = 'BT /F1 12 Tf 24 60 Td (A page to look at.) Tj ET';
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

async function layoutService(): Promise<Check> {
  if (!config.layout.baseUrl)
    return missing(
      'layout service',
      'LAYOUT_BASE_URL is not set: a PDF table is found from the lines drawn between its cells, and one printed without them is read as rows of text',
    );
  const engine = await engineOf();
  // A page sent as a file is: the key and the models are tried, not only that something answers.
  const started = Date.now();
  const pages = await askPages(onePagePdf(), 1, 1);
  if (!pages[1])
    return failed('layout service', `${place(config.layout.baseUrl)} answered without the page it was sent`);
  return ok('layout service', `${engine} at ${place(config.layout.baseUrl)} read a page in ${Date.now() - started} ms`);
}

/** A second of silence as a WAV file: what the transcription service is sent. */
function aSecondOfSilence(): Uint8Array {
  const rate = 16_000;
  const b = Buffer.alloc(44 + rate * 2);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(rate * 2, 40);
  return b;
}

async function transcription(): Promise<Check> {
  const name = 'transcription service';
  const { baseUrl, model } = config.transcribe;
  if (!baseUrl && !model)
    return missing(name, 'TRANSCRIBE_BASE_URL is not set: recordings and videos cannot be read, and are not taken in');
  if (!transcribeEnabled() || !baseUrl)
    return failed(
      name,
      `${baseUrl ? 'TRANSCRIBE_BASE_URL' : 'TRANSCRIBE_MODEL'} is set but ${baseUrl ? 'TRANSCRIBE_MODEL' : 'TRANSCRIBE_BASE_URL'} is not`,
    );
  const started = Date.now();
  await listen({ from: 0, to: 1, data: aSecondOfSilence(), name: 'silence.wav' });
  return ok(name, `${model} at ${place(baseUrl)} listened to a second of silence in ${Date.now() - started} ms`);
}

async function signIn(): Promise<Check> {
  if (!config.oidc.issuer) return missing('single sign-on', 'OIDC_ISSUER is not set: people sign in with passwords');
  if (!config.oidc.clientId) return failed('single sign-on', 'OIDC_ISSUER is set but OIDC_CLIENT_ID is not');
  // The same reading of the provider's configuration that sign-in does, with the same checks.
  await discover();
  return ok(
    'single sign-on',
    `${place(config.oidc.issuer)} publishes a usable configuration; client ${config.oidc.clientSecret ? 'with' : 'without'} a secret`,
  );
}

async function storage(): Promise<Check> {
  const dir = config.dataDir;
  const exists = await stat(dir).then(
    (s) => s.isDirectory(),
    () => false,
  );
  if (!exists) {
    // Made on the first upload, if its parent lets it be.
    await access(dirname(dir), constants.W_OK);
    return missing('file storage', `${dir} does not exist yet; it is made on the first upload`);
  }
  // A file written and removed again, where the originals go.
  const probe = join(dir, `.check-${randomBytes(6).toString('hex')}`);
  await writeFile(probe, 'check');
  await rm(probe);
  const fs = await statfs(dir);
  const freeGb = (fs.bavail * fs.bsize) / 1024 ** 3;
  return ok('file storage', `${dir} is writable; ${freeGb.toFixed(1)} GB free`);
}

async function office(): Promise<Check> {
  if (!config.office.soffice)
    return missing(
      'LibreOffice',
      'SOFFICE_PATH is not set: slides are read from their text; DOC, RTF, ODT, XLS and similar are reported as unsupported',
    );
  const there = await access(config.office.soffice, constants.X_OK).then(
    () => true,
    () => false,
  );
  return there
    ? ok('LibreOffice', `${config.office.soffice} is there`)
    : missing(
        'LibreOffice',
        `${config.office.soffice} is not there: slides are read from their text; DOC, RTF, ODT, XLS and similar are reported as unsupported`,
      );
}

async function watchedFolder(): Promise<Check> {
  if (!config.watchDir) return missing('watched folder', 'WATCH_DIR is not set: sources are added by upload');
  await access(config.watchDir, constants.R_OK);
  const s = await stat(config.watchDir);
  if (!s.isDirectory()) return failed('watched folder', `${config.watchDir} is not a folder`);
  return ok('watched folder', `${config.watchDir} is readable`);
}

/** Every check, in the order they are shown. They run at the same time. */
export async function runChecks(): Promise<Check[]> {
  const groups = await Promise.all([
    attempt('database', PATIENCE_MS.service, database, databasePlace),
    attempt('search', PATIENCE_MS.service, search, () => place(config.opensearchUrl)),
    chatModels(),
    attempt('vision model', PATIENCE_MS.model, vision, () => config.vision.model),
    attempt(
      'embeddings',
      PATIENCE_MS.model,
      embeddings,
      () =>
        config.embedding.baseUrl &&
        `${config.embedding.model} at ${serversOf(config.embedding.baseUrl).map(place).join(' and ')}`,
    ),
    attempt(
      'reranker',
      PATIENCE_MS.service,
      reranker,
      () =>
        config.rerank.baseUrl &&
        `${config.rerank.model} at ${serversOf(config.rerank.baseUrl).map(place).join(' and ')}`,
    ),
    attempt(
      'transcription service',
      PATIENCE_MS.model,
      transcription,
      () => config.transcribe.baseUrl && place(config.transcribe.baseUrl),
    ),
    attempt(
      'layout service',
      PATIENCE_MS.model,
      layoutService,
      () => config.layout.baseUrl && place(config.layout.baseUrl),
    ),
    attempt('single sign-on', PATIENCE_MS.service, signIn),
    attempt('file storage', PATIENCE_MS.service, storage),
    attempt('LibreOffice', PATIENCE_MS.service, office),
    attempt('watched folder', PATIENCE_MS.service, watchedFolder),
  ]);
  return groups.flat();
}

export function formatChecks(checks: Check[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map((c) => `${c.outcome.padEnd(7)}  ${c.name.padEnd(width)}  ${c.detail}`);
  const counts = (o: Outcome) => checks.filter((c) => c.outcome === o).length;
  lines.push(
    '',
    `${counts('ok')} ok, ${counts('missing')} not configured or not there yet, ${counts('failed')} failed`,
  );
  return lines.join('\n');
}

/** `cli check [--json]`. */
export async function checkCommand(args: string[]): Promise<number> {
  const checks = await runChecks();
  console.log(args.includes('--json') ? JSON.stringify(checks, null, 2) : formatChecks(checks));
  // A model call given up on above is still waiting for its reply (up to LLM_TIMEOUT_MS) and would
  // keep the process alive; the answer is already printed. The timer does not itself keep it alive.
  setTimeout(() => process.exit(), 2000).unref();
  return checks.some((c) => c.outcome === 'failed') ? 1 : 0;
}
