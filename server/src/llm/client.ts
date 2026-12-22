import { z } from 'zod';
import { currentProfile } from '../agents/activity.ts';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { forModel } from '../parse/cell-pictures.ts';
import { Semaphore, sleep } from '../util/concurrency.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { estimateTokens } from '../util/text.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { requestExtras } from './provider.ts';
import { repeating } from './repeat.ts';

/**
 * Model access. Everything goes through OpenAI-compatible HTTP endpoints so the
 * same code runs against a hosted API during development and against vLLM / TEI
 * on a GPU server inside a closed network.
 */

const gate = new Semaphore(config.llm.concurrency);

/**
 * What requests to the chat model's endpoint carry besides the request itself, and what requests to the vision model's
 * own endpoint carry (llm/provider.ts). Both are checked when the process starts: a wrong setting stops it there, not
 * on the first call. A vision model reached at the chat model's endpoint is told what the chat model is; one on an
 * endpoint of its own thinks not at all (it is asked to read a picture, not to reason about it).
 */
const forChat = requestExtras({
  provider: config.llm.provider,
  baseUrl: config.llm.baseUrl,
  reasoning: config.llm.reasoning,
  extraBody: config.llm.extraBody,
  extraBodyName: 'LLM_EXTRA_BODY',
});
const forVision = config.vision.baseUrl
  ? requestExtras({
      provider: config.vision.provider,
      baseUrl: config.vision.baseUrl,
      reasoning: 'off',
      extraBody: config.vision.extraBody,
      extraBodyName: 'VISION_EXTRA_BODY',
    })
  : forChat;

/** The provider of the chat model's endpoint and of the vision model's, as they are told what the request does not say. */
export const providers = { chat: forChat.provider, vision: forVision.provider };

/** The stages of the work a model can be chosen for (LLM_MODEL_WRITE, _VERIFY, _PLAN, _ANSWER). */
export type Stage = keyof typeof config.llm.stage;

/** The stage a call belongs to, from what it says it is for. */
export function stageOf(purpose: string): Stage {
  if (purpose === 'compile.verify') return 'verify';
  if (
    purpose === 'compile.outline' ||
    purpose === 'compile.attach' ||
    purpose === 'compile.resolve' ||
    purpose === 'compile.memo' ||
    purpose === 'compile.mention' ||
    purpose === 'ingest.profile' ||
    purpose === 'ingest.relate' ||
    purpose === 'drive.file' ||
    purpose === 'drive.arrange'
  )
    return 'plan';
  if (purpose === 'answer' || purpose === 'search.plan') return 'answer';
  return 'write';
}

/** The model a stage runs on. */
export function modelFor(stage: Stage): string {
  const strong = stage === 'verify' || stage === 'plan' ? config.llm.strongModel : undefined;
  return config.llm.stage[stage] ?? strong ?? config.llm.model;
}

/** The model pages are written with: part of the recipe a page is remembered by. */
export const writerModel = (): string => modelFor('write');

export interface ChatOptions {
  /** What the call is for; recorded for cost and latency accounting. */
  purpose: string;
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
  taskId?: string | number;
  /** Pictures shown with the user message. The call then goes to the vision model and its endpoint. */
  images?: Array<{ mime: string; data: Uint8Array }>;
  /**
   * Receive the reply as it is generated and stop it once it goes round in circles (llm/repeat.ts).
   * A reply stopped so is reported as cut at the token limit: its callers already split the work then.
   */
  stopWhenRepeating?: boolean;
  /**
   * A connection check (`cli check`): a few tokens to see that a model answers at all. It is not
   * recorded and is not stopped while other calls are (mayCall): the check is how an operator finds
   * out that the database is unreachable or not migrated, which is exactly when records fail.
   */
  probe?: boolean;
}

export interface ChatResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  model: string;
  ms: number;
  /** The reply stopped at the token limit, not at its end. */
  truncated: boolean;
  /** Tokens of the prompt the provider had seen before and did not process again (0 when it does not say). */
  cachedTokens: number;
  /** What the provider charged for the call, in US dollars (0 when it does not say). */
  cost: number;
}

/** What an OpenAI-compatible endpoint reports about a call; which fields are present varies by provider. */
interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  prompt_cache_hit_tokens?: number;
}

const cachedOf = (u: Usage | undefined): number =>
  u?.prompt_tokens_details?.cached_tokens ?? u?.prompt_cache_hit_tokens ?? 0;

/**
 * A reply that hit the token limit before it finished. Asking again with the same
 * input gives the same cut, so callers split the work instead of retrying.
 */
export class TruncatedError extends Error {
  constructor(purpose: string) {
    super(`model reply was cut off at the token limit (${purpose})`);
  }
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function post(url: string, apiKey: string | undefined, body: unknown, timeoutMs: number): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new HttpError(res.status, `${res.status} ${text.slice(0, 400)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new HttpError(502, `non-JSON response: ${text.slice(0, 200)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `post` for a streamed reply, read as it comes and stopped when it starts repeating itself.
 * Returns what a whole reply returns, with the reason it finished: 'length' when it was stopped,
 * which the callers treat as a reply cut short, since a loop is the commonest way of reaching the limit.
 */
async function postWatching(
  url: string,
  apiKey: string | undefined,
  body: Record<string, unknown>,
  timeoutMs: number,
  purpose: string,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let text = '';
  let usage: Usage | undefined;
  let finish: string | undefined;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }),
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new HttpError(res.status, `${res.status} ${(await res.text()).slice(0, 400)}`);
    // A server that does not stream answers with the whole reply, which has nothing left to stop.
    if (!/event-stream/i.test(res.headers.get('content-type') ?? '')) {
      const whole = await res.text();
      try {
        return JSON.parse(whole);
      } catch {
        throw new HttpError(502, `non-JSON response: ${whole.slice(0, 200)}`);
      }
    }
    const decoder = new TextDecoder();
    let buffer = '';
    let checked = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
            usage?: Usage;
          };
          text += j.choices?.[0]?.delta?.content ?? '';
          finish = j.choices?.[0]?.finish_reason ?? finish;
          if (j.usage) usage = j.usage;
        } catch {
          /* keep-alive comments and partial frames */
        }
      }
      // Looked at every few hundred characters: the check reads back over the recent text.
      if (text.length - checked >= 200) {
        checked = text.length;
        if (repeating(text)) {
          log.warn('model output repeating; stopped', { purpose, characters: text.length, tail: text.slice(-80) });
          finish = 'length';
          ctrl.abort();
          break;
        }
      }
    }
  } catch (e) {
    if (finish !== 'length') throw e;
  } finally {
    clearTimeout(timer);
  }
  // A stopped stream reports no usage: what was generated is then estimated from the text (record() marks it so).
  return { choices: [{ message: { content: text }, finish_reason: finish }], usage };
}

const retryable = (e: unknown) =>
  !(e instanceof HttpError) || e.status === 408 || e.status === 409 || e.status === 429 || e.status >= 500;

async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!retryable(e) || i === attempts - 1) break;
      const wait = Math.min(30_000, 1000 * 2 ** i) + Math.random() * 500;
      log.warn('model call retry', { what, attempt: i + 1, error: errorMessage(e).slice(0, 200) });
      await sleep(wait);
    }
  }
  throw last;
}

/**
 * Keep what a call used, whether or not it succeeded. Exported for the tests of the budget.
 *
 * `cost` is what the provider said the call cost, or null when it said nothing: a cost nobody
 * reported is unknown, not zero, and is stored and shown as unknown. Token counts the provider
 * did not report are estimated from the text and marked so (`usage_reported`), because the
 * budgets are counted in tokens and an unreported call must still count.
 */
export async function record(
  o: Pick<ChatOptions, 'taskId' | 'purpose' | 'probe'> & { estimate?: { prompt: string; reply: string } },
  model: string,
  r: Partial<ChatResult>,
  cost: number | null,
  error?: string,
) {
  if (o.probe) return;
  const reported = !o.estimate || (r.promptTokens ?? 0) + (r.completionTokens ?? 0) > 0;
  const promptTokens = reported ? (r.promptTokens ?? 0) : estimateTokens(o.estimate!.prompt);
  const completionTokens = reported ? (r.completionTokens ?? 0) : estimateTokens(o.estimate!.reply);
  // The agent the call was made as (agents/activity.ts): its own daily limits are read from its hourly totals.
  const profile = currentProfile()?.id ?? null;
  // The call and the hour's running totals in one statement: the day's budget is read from the
  // totals (tasks/schedule.ts), so a call that is recorded is a call that is counted.
  await sql`
    with call as (
      insert into llm_calls (task_id, purpose, model, prompt_tokens, completion_tokens, cached_tokens, cost_usd, latency_ms, ok, error, profile_id, usage_reported)
      values (${o.taskId ? String(o.taskId) : null}, ${o.purpose}, ${model}, ${promptTokens}, ${completionTokens}, ${r.cachedTokens ?? 0},
              ${cost}, ${r.ms ?? 0}, ${!error}, ${error ?? null}, ${profile}, ${reported})
      returning prompt_tokens + completion_tokens as tokens, profile_id
    ), agent as (
      insert into profile_spend_hourly (profile_id, hour, tokens, calls) select profile_id, date_trunc('hour', now()), tokens, 1 from call where profile_id is not null
      on conflict (profile_id, hour) do update set tokens = profile_spend_hourly.tokens + excluded.tokens, calls = profile_spend_hourly.calls + 1
    )
    insert into spend_hourly (hour, tokens) select date_trunc('hour', now()), tokens from call
    on conflict (hour) do update set tokens = spend_hourly.tokens + excluded.tokens`.then(
    () => recorded(),
    (e: unknown) =>
      notRecorded({ purpose: o.purpose, model, tokens: promptTokens + completionTokens, error: errorMessage(e) }),
  );
}

// ───────────────────────── calls that could not be recorded ─────────────────────────

/**
 * A call whose record failed spent tokens the budget does not know of: the day's total, the
 * agents' daily limits and the usage pages all read the records. So a failure is never quiet: it
 * is logged as an error and counted here (the health check shows the count, api/app.ts), and
 * after RECORD_FAILURES_TO_STOP failures in a row this process makes no model call at all,
 * except one trial call a minute: when that one is recorded again, calls resume by themselves.
 * Refusing is the safe side: an unrecorded call is spend nobody can see or stop.
 */
export const RECORD_FAILURES_TO_STOP = 3;
const RECORD_RETRY_MS = 60_000;
const recording = { failed: 0, inARow: 0, lastError: null as string | null, lastAt: null as string | null, retryAt: 0 };

/** For the health check and the tests: calls not recorded since this process started, and whether calls are stopped. */
export function recordingHealth(): {
  failed: number;
  inARow: number;
  stopped: boolean;
  lastError: string | null;
  lastAt: string | null;
} {
  const { failed, inARow, lastError, lastAt } = recording;
  return { failed, inARow, stopped: inARow >= RECORD_FAILURES_TO_STOP, lastError, lastAt };
}

function recorded(): void {
  if (recording.inARow >= RECORD_FAILURES_TO_STOP) log.info('model calls are recorded again: calls resume');
  recording.inARow = 0;
}

function notRecorded(what: { purpose: string; model: string; tokens: number; error: string }): void {
  recording.failed++;
  recording.inARow++;
  recording.lastError = what.error.slice(0, 300);
  recording.lastAt = new Date().toISOString();
  log.error('model call not recorded', { ...what, inARow: recording.inARow });
  if (recording.inARow >= RECORD_FAILURES_TO_STOP) {
    recording.retryAt = Date.now() + RECORD_RETRY_MS;
    log.error('model calls stopped: their spend cannot be recorded', {
      inARow: recording.inARow,
      retryInSeconds: RECORD_RETRY_MS / 1000,
    });
  }
}

/** Model calls are refused while their spend cannot be recorded. Not retried soon: the cause is the database, not the call. */
export class SpendNotRecorded extends Error {
  constructor() {
    super(
      `model calls are stopped: the last ${recording.inARow} calls could not be recorded, so their spend would not count against the budget (${recording.lastError ?? 'see the log'})`,
    );
  }
}

/** Throws while calls are stopped; lets one call through each minute to find out whether recording works again. */
export function mayCall(now = Date.now()): void {
  if (recording.inARow < RECORD_FAILURES_TO_STOP) return;
  if (now < recording.retryAt) throw new SpendNotRecorded();
  recording.retryAt = now + RECORD_RETRY_MS;
}

/** Tests only: forget what happened to earlier records. */
export function resetRecording(): void {
  Object.assign(recording, { failed: 0, inARow: 0, lastError: null, lastAt: null, retryAt: 0 });
}

/** What a provider said a call cost: a number it gave, or null. Never a 0 it did not give. */
const reportedCost = (u: Usage | undefined): number | null =>
  typeof u?.cost === 'number' && Number.isFinite(u.cost) ? u.cost : null;

export async function chat(given: ChatOptions): Promise<ChatResult> {
  // No model is shown a picture's token, whatever asks it: tokens are put back where pictures belong by code.
  const o = { ...given, system: forModel(given.system), user: forModel(given.user) };
  const seeing = !!o.images?.length;
  const model = o.model ?? (seeing ? config.vision.model : undefined) ?? modelFor(stageOf(o.purpose));
  const baseUrl = (seeing ? config.vision.baseUrl : undefined) ?? config.llm.baseUrl;
  const apiKey = (seeing ? config.vision.apiKey : undefined) ?? config.llm.apiKey;
  if (!baseUrl || !model)
    throw new Error('LLM_BASE_URL and LLM_MODEL are not set: no model has been chosen for this instance.');
  if (!o.probe) mayCall();
  const send = o.stopWhenRepeating
    ? (url: string, key: string | undefined, body: Record<string, unknown>, ms: number) =>
        postWatching(url, key, body, ms, o.purpose)
    : post;
  const started = Date.now();
  try {
    const data = (await gate.run(() =>
      withRetry(o.purpose, () =>
        send(
          `${baseUrl}/chat/completions`,
          apiKey,
          {
            model,
            messages: [
              { role: 'system', content: o.system },
              seeing
                ? {
                    role: 'user',
                    content: [
                      { type: 'text', text: o.user },
                      ...o.images!.map((im) => ({
                        type: 'image_url',
                        image_url: { url: `data:${im.mime};base64,${Buffer.from(im.data).toString('base64')}` },
                      })),
                    ],
                  }
                : { role: 'user', content: o.user },
            ],
            temperature: o.temperature ?? 0.2,
            max_tokens: o.maxTokens ?? config.llm.maxOutputTokens,
            ...(o.json ? { response_format: { type: 'json_object' } } : {}),
            ...(seeing && config.vision.baseUrl ? forVision.body : forChat.body),
          },
          config.llm.timeoutMs,
        ),
      ),
    )) as {
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
      usage?: Usage;
      error?: { message?: string };
    };
    const choice = data.choices?.[0];
    const text = choice?.message?.content ?? '';
    if (!text.trim())
      throw new Error(
        `empty model response${data.error?.message ? `: ${data.error.message}` : ''} (finish: ${choice?.finish_reason ?? '?'})`,
      );
    const result: ChatResult = {
      text,
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
      model,
      ms: Date.now() - started,
      truncated: choice?.finish_reason === 'length',
      cachedTokens: cachedOf(data.usage),
      cost: data.usage?.cost ?? 0,
    };
    // The end of a cut reply tells a long answer (a list stopped mid-item) from a model going round in circles.
    if (result.truncated)
      log.warn('model output truncated', {
        purpose: o.purpose,
        completion: result.completionTokens,
        tail: text.slice(-80),
      });
    await record(
      { ...o, estimate: { prompt: `${o.system}\n${o.user}`, reply: text } },
      model,
      result,
      reportedCost(data.usage),
    );
    return result;
  } catch (e) {
    await record(o, model, { ms: Date.now() - started }, null, errorMessage(e).slice(0, 500));
    throw e;
  }
}

/**
 * The same call, delivered as it is generated. Used where a person is waiting
 * (the answer above search results); background work uses `chat`.
 */
export async function chatStream(
  given: ChatOptions,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const o = { ...given, system: forModel(given.system), user: forModel(given.user) };
  const model = o.model ?? modelFor(stageOf(o.purpose));
  if (!config.llm.baseUrl || !model)
    throw new Error('LLM_BASE_URL and LLM_MODEL are not set: no model has been chosen for this instance.');
  if (!o.probe) mayCall();
  const started = Date.now();
  let text = '';
  let usage: Usage = {};
  try {
    const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.llm.apiKey ? { authorization: `Bearer ${config.llm.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: o.system },
          { role: 'user', content: o.user },
        ],
        temperature: o.temperature ?? 0.2,
        max_tokens: o.maxTokens ?? 1500,
        stream: true,
        stream_options: { include_usage: true },
        ...forChat.body,
      }),
      signal: signal ?? AbortSignal.timeout(config.llm.timeoutMs),
    });
    if (!res.ok || !res.body) throw new HttpError(res.status, `${res.status} ${(await res.text()).slice(0, 300)}`);
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string | null } }>;
            usage?: typeof usage;
          };
          const delta = j.choices?.[0]?.delta?.content;
          if (delta) {
            text += delta;
            onDelta(delta);
          }
          if (j.usage) usage = j.usage;
        } catch {
          /* keep-alive comments and partial frames */
        }
      }
    }
    const result: ChatResult = {
      text,
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      model,
      ms: Date.now() - started,
      truncated: false,
      cachedTokens: cachedOf(usage),
      cost: usage.cost ?? 0,
    };
    await record(
      { ...o, estimate: { prompt: `${o.system}\n${o.user}`, reply: text } },
      model,
      result,
      reportedCost(usage),
    );
    return result;
  } catch (e) {
    await record(o, model, { ms: Date.now() - started }, null, errorMessage(e).slice(0, 500));
    throw e;
  }
}

/** Pull the first JSON value out of a model reply that may wrap it in prose or fences. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.search(/[[{]/);
    if (start === -1) throw new Error('no JSON found in model reply');
    const open = body[start]!;
    const close = open === '{' ? '}' : ']';
    const end = body.lastIndexOf(close);
    if (end <= start) throw new Error('unterminated JSON in model reply');
    return JSON.parse(body.slice(start, end + 1));
  }
}

/**
 * Ask for JSON and validate it. A reply that does not parse or does not match the
 * schema is sent back once with the exact error; schema checks are the contract,
 * the prompt is only advice.
 */
export async function chatJson<T>(o: ChatOptions, schema: z.ZodType<T>): Promise<T> {
  let user = o.user;
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chat({ ...o, user, json: true });
    try {
      return schema.parse(extractJson(res.text));
    } catch (e) {
      if (res.truncated) throw new TruncatedError(o.purpose);
      lastError =
        e instanceof z.ZodError
          ? e.issues
              .slice(0, 8)
              .map((i) => `${i.path.join('.')}: ${i.message}`)
              .join('; ')
          : errorMessage(e);
      user = `${o.user}\n\n---\n${prompts.jsonRetry(lastError)}`;
    }
  }
  throw new Error(`model reply failed validation (${o.purpose}): ${lastError}`);
}

// ───────────────────────── embeddings and reranking ─────────────────────────

export const embeddingsEnabled = () => !!config.embedding.baseUrl;
export const rerankEnabled = () => !!config.rerank.baseUrl;

/**
 * The servers of one model. EMBEDDING_BASE_URL and RERANK_BASE_URL may each name several, separated by commas:
 * copies of the same model on several GPUs, which share its key and its name. Requests go to them in turn, so
 * two copies answer twice the requests. An embedding request that fails is tried again on the next; so is a
 * reranking that fails at once (a GPU another job has filled answers "out of memory" in milliseconds), while the
 * search waiting for it still has time (rerank).
 */
export const serversOf = (list: string | undefined): string[] =>
  (list ?? '')
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);
const turns = new Map<string, number>();
/** The server of `list` whose turn it is. */
export function nextServer(list: string): string {
  const all = serversOf(list);
  const n = turns.get(list) ?? 0;
  turns.set(list, n + 1);
  return all[n % all.length]!;
}

/** Four requests at once to each embedding server. */
const embedGate = new Semaphore(4 * Math.max(1, serversOf(config.embedding.baseUrl).length));

export async function embed(texts: string[]): Promise<number[][]> {
  if (!config.embedding.baseUrl) throw new Error('embeddings are not configured');
  const out: number[][] = new Array(texts.length);
  const batches: Array<{ start: number; inputs: string[] }> = [];
  for (let i = 0; i < texts.length; i += config.embedding.batch) {
    batches.push({
      start: i,
      inputs: texts.slice(i, i + config.embedding.batch).map((t) => t.slice(0, config.embedding.maxChars) || ' '),
    });
  }
  await Promise.all(
    batches.map((b) =>
      embedGate.run(async () => {
        const data = (await withRetry('embed', () =>
          post(
            `${nextServer(config.embedding.baseUrl!)}/embeddings`,
            config.embedding.apiKey,
            { model: config.embedding.model, input: b.inputs },
            120_000,
          ),
        )) as { data?: Array<{ index: number; embedding: number[] }> };
        if (!data.data || data.data.length !== b.inputs.length)
          throw new Error('embedding response has the wrong number of vectors');
        for (const d of data.data) {
          if (d.embedding.length !== config.embedding.dims) {
            throw new Error(
              `embedding has ${d.embedding.length} dimensions, expected ${config.embedding.dims} (set EMBEDDING_DIMS)`,
            );
          }
          out[b.start + d.index] = d.embedding;
        }
      }),
    ),
  );
  return out;
}

/** How each reranking server has been doing, for the health check: its last success and failure, and why. */
export interface RerankServerState {
  server: string;
  ok_at: number | null;
  failed_at: number | null;
  error: string | null;
}
const rerankState = new Map<string, RerankServerState>();
const stateOf = (server: string): RerankServerState => {
  const known = rerankState.get(server);
  if (known) return known;
  const fresh: RerankServerState = { server, ok_at: null, failed_at: null, error: null };
  rerankState.set(server, fresh);
  return fresh;
};
/** A server that failed lately is tried after the others, for this long. */
const RERANK_BENCH_MS = 60_000;
/** The reranking servers as last seen, the address without any credentials. */
export const rerankHealth = (): RerankServerState[] =>
  serversOf(config.rerank.baseUrl).map((server) => ({
    ...stateOf(server),
    server: server.replace(/\/\/[^@/]*@/, '//'),
  }));

/** Relevance scores for `documents` against `query`, in input order. Higher is better. */
export async function rerank(
  query: string,
  documents: string[],
  timeoutMs = config.rerank.timeoutMs,
): Promise<number[]> {
  // The same words against the same query are judged once: the next tab, filter or page of a search holds most of the
  // passages the last one did.
  const keys = documents.map((d) => sha256(`${config.rerank.model}\n${query}\n${d}`));
  const ask = [...new Map(keys.map((k, i) => [k, i])).entries()].filter(([k]) => judged.get(k) === undefined);
  const fresh = new Map<string, number>();
  if (ask.length) {
    const scores = await rerankAll(
      query,
      ask.map(([, i]) => documents[i]!),
      timeoutMs,
    );
    ask.forEach(([k], i) => {
      fresh.set(k, scores[i]!);
      judged.set(k, scores[i]!);
    });
  }
  return keys.map((k) => fresh.get(k) ?? judged.get(k) ?? 0);
}

/** Scores the cross-encoder gave lately, by what it read. */
const judged = new TtlCache<number>(10 * 60_000, 20_000);

async function rerankAll(query: string, documents: string[], timeoutMs: number): Promise<number[]> {
  if (!config.rerank.baseUrl) throw new Error('reranker is not configured');
  const servers = serversOf(config.rerank.baseUrl);
  const scores = new Array<number>(documents.length).fill(0);
  const deadline = Date.now() + timeoutMs;
  // Servers cap how many texts one request may carry (TEI: 64 unless told otherwise), so a long
  // list goes in several requests at once. One failing everywhere fails the lot: half a ranking is not one.
  const starts = Array.from(
    { length: Math.ceil(documents.length / config.rerank.batch) },
    (_, i) => i * config.rerank.batch,
  );
  await Promise.all(
    starts.map(async (start) => {
      const batch = documents.slice(start, start + config.rerank.batch);
      // The server whose turn it is first, unless it failed lately; then the others, while there is time.
      const first = nextServer(config.rerank.baseUrl!);
      const now = Date.now();
      const order = [first, ...servers.filter((x) => x !== first)].sort(
        (a, b) =>
          Number(now - (stateOf(a).failed_at ?? 0) < RERANK_BENCH_MS) -
          Number(now - (stateOf(b).failed_at ?? 0) < RERANK_BENCH_MS),
      );
      let last: unknown;
      for (const server of order) {
        const left = deadline - Date.now();
        if (left < 50) break;
        try {
          const data = (await post(
            `${server}/rerank`,
            config.rerank.apiKey,
            {
              model: config.rerank.model,
              query,
              documents: batch,
              texts: batch,
              top_n: batch.length,
              return_documents: false,
            },
            left,
          )) as unknown;
          // TEI returns [{index, score}]; vLLM / Cohere-style return {results: [{index, relevance_score}]}.
          const rows = (Array.isArray(data) ? data : ((data as { results?: unknown[] }).results ?? [])) as Array<{
            index: number;
            score?: number;
            relevance_score?: number;
          }>;
          for (const r of rows) scores[start + r.index] = r.score ?? r.relevance_score ?? 0;
          stateOf(server).ok_at = Date.now();
          return;
        } catch (e) {
          last = e;
          const st = stateOf(server);
          st.failed_at = Date.now();
          st.error = errorMessage(e).slice(0, 200);
        }
      }
      throw last ?? new Error('reranking ran out of time');
    }),
  );
  return scores;
}
