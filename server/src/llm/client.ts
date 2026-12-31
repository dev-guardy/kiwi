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
import { type Ahead, ReadAhead, sessionOf } from './ahead.ts';
import { bearer, HttpError, post } from './http.ts';
import { atOnce, requestExtras } from './provider.ts';
import { sendAdapted } from './quirks.ts';
import { beforeLoop, repeating } from './repeat.ts';
import { readStream, type Usage } from './stream.ts';
import { replyRoom } from './window.ts';

/**
 * Model access. Everything goes through OpenAI-compatible HTTP endpoints so the
 * same code runs against a hosted API during development and against vLLM / TEI
 * on a GPU server inside a closed network.
 */

const gate = new Semaphore(() => callsAtOnce());

/** What requests to an endpoint carry, worked out again when what it is worked out from changes (llm/chosen.ts). */
function extrasOf(read: () => Parameters<typeof requestExtras>[0]): () => ReturnType<typeof requestExtras> {
  let from = '';
  let kept: ReturnType<typeof requestExtras> | undefined;
  return () => {
    const o = read();
    const now = JSON.stringify(o);
    if (!kept || now !== from) {
      kept = requestExtras(o);
      from = now;
    }
    return kept;
  };
}

/**
 * What requests to the chat model's endpoint carry besides the request itself, and what requests to the vision model's
 * own endpoint carry (llm/provider.ts). Both are checked when the process starts: a wrong setting stops it there, not
 * on the first call. A vision model reached at the chat model's endpoint is told what the chat model is; one on an
 * endpoint of its own thinks not at all (it is asked to read a picture, not to reason about it).
 */
const forChat = extrasOf(() => ({
  provider: config.llm.provider,
  baseUrl: config.llm.baseUrl,
  reasoning: config.llm.reasoning,
  extraBody: config.llm.extraBody,
  extraBodyName: 'LLM_EXTRA_BODY',
}));
const forOwnVision = extrasOf(() => ({
  provider: config.vision.provider,
  baseUrl: config.vision.baseUrl,
  reasoning: 'off',
  extraBody: config.vision.extraBody,
  extraBodyName: 'VISION_EXTRA_BODY',
}));
const forVision = () => (config.vision.baseUrl ? forOwnVision() : forChat());
forChat();
forVision();

/** The provider of the chat model's endpoint and of the vision model's, as they are told what the request does not say. */
export const providers = {
  get chat() {
    return forChat().provider;
  },
  get vision() {
    return forVision().provider;
  },
};

/** How many calls this process makes to the writing model at a time. */
export const callsAtOnce = (): number => atOnce(config.llm.concurrency, providers.chat);

/** Whether a model to write with is set at all (in the server's settings, or in the console: llm/chosen.ts). */
export const writerSet = (): boolean => !!config.llm.baseUrl && !!config.llm.model;
const NO_WRITER = 'no writing model is set: connect one in Admin → Models, or set LLM_BASE_URL and LLM_MODEL';

/** The stages of the work a model can be chosen for (LLM_MODEL_WRITE, _VERIFY, _PLAN, _ANSWER). */
export type Stage = keyof typeof config.llm.stage;

/** The stage a call belongs to, from what it says it is for. */
export function stageOf(purpose: string): Stage {
  if (purpose === 'compile.verify') return 'verify';
  if (
    purpose === 'compile.outline' ||
    purpose === 'compile.attach' ||
    purpose === 'compile.resolve' ||
    purpose === 'compile.own_name' ||
    purpose === 'compile.memo' ||
    purpose === 'compile.mention' ||
    purpose === 'ingest.profile' ||
    purpose === 'ingest.relate' ||
    purpose === 'ingest.records' ||
    purpose === 'ingest.columns' ||
    purpose === 'ingest.people' ||
    purpose === 'drive.file' ||
    purpose === 'drive.arrange'
  )
    return 'plan';
  if (purpose === 'answer' || purpose === 'search.plan' || purpose === 'search.table') return 'answer';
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
   * Receive the reply as it is generated and stop it once it goes round in circles (llm/repeat.ts). JSON is always
   * watched: a small model filling in a form is what most often ends in a loop. A reply stopped so is reported as cut
   * short (`truncated`): its callers already split the work then.
   */
  stopWhenRepeating?: boolean;
  /**
   * What the reply said before it went round in circles is taken when it holds what was asked for (JSON only). For a
   * reply whose last field is the only one that runs on: the words copied from a picture. Never for a list whose missing
   * entries would be read as answers not given.
   */
  keepBeforeLoop?: boolean;
  /** Called with the reply so far as it is generated, for a caller that can act on its first words. */
  onText?: (text: string) => void;
  /**
   * A connection check (`cli check`): a few tokens to see that a model answers at all. It is not
   * recorded and is not stopped while other calls are (mayCall): the check is how an operator finds
   * out that the database is unreachable or not migrated, which is exactly when records fail.
   */
  probe?: boolean;
  /** The part of the message other calls begin with too, and how many of them there will be (llm/ahead.ts). */
  ahead?: Ahead;
}

export interface ChatResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  model: string;
  ms: number;
  /** The reply stopped at the token limit, or was stopped going round in circles, not at its end. */
  truncated: boolean;
  /** It was stopped going round in circles. */
  looped: boolean;
  /** Tokens of the prompt the provider had seen before and did not process again (0 when it does not say). */
  cachedTokens: number;
  /** What the provider charged for the call, in US dollars (0 when it does not say). */
  cost: number;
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

/** The reason a reply ended that was stopped here, among those a server gives. */
const LOOPED = 'looped';
/** Replies with less room than this are not watched: a loop in them ends as soon as it could be told. */
const WATCHED_FROM = 1000;

/**
 * `post` for a streamed reply, read as it comes and stopped when it starts repeating itself. Returns what a whole reply
 * returns, with the reason it finished.
 */
async function postWatching(
  url: string,
  apiKey: string | undefined,
  body: Record<string, unknown>,
  timeoutMs: number,
  purpose: string,
  onText?: (text: string) => void,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(apiKey) },
      body: JSON.stringify(body),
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
    // Looked at every few hundred characters: the check reads back over the recent text.
    let checked = 0;
    const read = await readStream(res.body as unknown as AsyncIterable<Uint8Array>, (_, text) => {
      onText?.(text);
      if (text.length - checked < 200) return;
      checked = text.length;
      return repeating(text) ? 'stop' : undefined;
    });
    if (read.stopped) {
      ctrl.abort();
      log.warn('model output repeating; stopped', {
        purpose,
        characters: read.text.length,
        tail: read.text.slice(-80),
      });
    }
    // A stopped stream reports no usage: what was generated is then estimated from the text (record() marks it so).
    return {
      choices: [{ message: { content: read.text }, finish_reason: read.stopped ? LOOPED : read.finish }],
      usage: read.usage,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** What calls begin with alike is read once, ahead of them. */
export const readAhead = new ReadAhead();
/** The stage's model at its address, as what was learned of it is kept. */
const learnedAs = (stage: Stage): string => `${config.llm.baseUrl}\n${modelFor(stage)}`;
/** Whether calls of a stage that begin alike cost little more than one: its server keeps what it has read. */
export const readsOnce = (stage: Stage): boolean => providers.chat === 'vllm' || readAhead.helps(learnedAs(stage));
/** Whether a call of a stage that begins so would find its beginning kept. */
export const isKept = (stage: Stage, system: string, opening: string, json: boolean): boolean =>
  readAhead.keeps(learnedAs(stage), forModel(system), forModel(opening), json);
/** A beginning is read in a second or two; a call does not wait longer for it to be read ahead. */
const AHEAD_TIMEOUT_MS = 20_000;

const retryable = (e: unknown) =>
  !(e instanceof HttpError) || e.status === 408 || e.status === 409 || e.status === 429 || e.status >= 500;

async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 4, again = retryable): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!again(e) || i === attempts - 1) break;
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

/**
 * Sends what several calls begin with by itself, for one token of reply: the server has then read it, and charges and
 * takes a fraction for it in the calls that follow (llm/ahead.ts). Recorded as a call of its own.
 */
async function readBeginning(
  o: ChatOptions,
  at: { baseUrl: string; apiKey: string | undefined; model: string },
  opening: string,
  extras: Record<string, unknown>,
): Promise<void> {
  const started = Date.now();
  const purpose = 'read.ahead';
  const data = (await gate.run(() =>
    sendAdapted(
      at,
      {
        model: at.model,
        messages: [{ role: 'system', content: o.system }, ...(opening ? [{ role: 'user', content: opening }] : [])],
        temperature: 0,
        max_tokens: 1,
        ...(o.json ? { response_format: { type: 'json_object' } } : {}),
        ...extras,
      },
      (body) => post(`${at.baseUrl}/chat/completions`, at.apiKey, body, AHEAD_TIMEOUT_MS),
    ),
  )) as { usage?: Usage };
  await record(
    { ...(o.taskId ? { taskId: o.taskId } : {}), purpose, estimate: { prompt: `${o.system}\n${opening}`, reply: '' } },
    at.model,
    {
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
      cachedTokens: cachedOf(data.usage),
      ms: Date.now() - started,
    },
    reportedCost(data.usage),
  );
}

export async function chat(given: ChatOptions): Promise<ChatResult> {
  // No model is shown a picture's token, whatever asks it: tokens are put back where pictures belong by code.
  const o = { ...given, system: forModel(given.system), user: forModel(given.user) };
  const seeing = !!o.images?.length;
  const model = o.model ?? (seeing ? config.vision.model : undefined) ?? modelFor(stageOf(o.purpose));
  const baseUrl = (seeing ? config.vision.baseUrl : undefined) ?? config.llm.baseUrl;
  const apiKey = (seeing ? config.vision.apiKey : undefined) ?? config.llm.apiKey;
  if (!baseUrl || !model) throw new Error(NO_WRITER);
  if (!o.probe) mayCall();
  // What was learned of the writing model says nothing of another one.
  const window = !seeing && model === config.llm.model ? config.llm.window : undefined;
  const maxTokens = replyRoom(
    window ? estimateTokens(`${o.system}\n${o.user}`) : 0,
    o.maxTokens ?? config.llm.maxOutputTokens,
    window,
  );
  const watched = !!o.onText || (!!(o.stopWhenRepeating ?? o.json) && maxTokens >= WATCHED_FROM);
  const send = watched
    ? (url: string, key: string | undefined, body: Record<string, unknown>, ms: number) =>
        postWatching(url, key, body, ms, o.purpose, o.onText)
    : post;
  const extras = (seeing ? forVision() : forChat()).body;
  const router = !seeing && providers.chat === 'openrouter';
  const opening = forModel(o.ahead?.opening ?? '');
  // One upstream for the calls that begin alike: what they share is kept there and nowhere else.
  const routed = { ...(router ? { session_id: sessionOf(model, o.system, opening) } : {}), ...extras };
  const placed =
    seeing || o.probe || providers.chat === 'vllm'
      ? undefined
      : await readAhead.before(`${baseUrl}\n${model}`, o.system, !!o.json, o.ahead && { ...o.ahead, opening }, () =>
          readBeginning(o, { baseUrl, apiKey, model }, opening, routed),
        );
  const started = Date.now();
  try {
    const data = (await gate.run(() =>
      withRetry(o.purpose, () =>
        sendAdapted(
          { baseUrl, model },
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
            max_tokens: maxTokens,
            ...(o.json ? { response_format: { type: 'json_object' } } : {}),
            ...(watched ? { stream: true, stream_options: { include_usage: true } } : {}),
            ...(placed ? routed : extras),
          },
          (body) => send(`${baseUrl}/chat/completions`, apiKey, body, config.llm.timeoutMs),
        ),
      ),
    )) as {
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
      usage?: Usage;
      error?: { message?: string };
    };
    readAhead.after(placed, cachedOf(data.usage));
    const choice = data.choices?.[0];
    const text = choice?.message?.content ?? '';
    if (!text.trim())
      throw new Error(
        `empty model response${data.error?.message ? `: ${data.error.message}` : ''} (finish: ${choice?.finish_reason ?? '?'})`,
      );
    const looped = choice?.finish_reason === LOOPED;
    const result: ChatResult = {
      text,
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
      model,
      ms: Date.now() - started,
      truncated: looped || choice?.finish_reason === 'length',
      looped,
      cachedTokens: cachedOf(data.usage),
      cost: data.usage?.cost ?? 0,
    };
    // The end of a cut reply tells a long answer (a list stopped mid-item) from a model going round in circles.
    if (result.truncated && !looped)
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
  if (!config.llm.baseUrl || !model) throw new Error(NO_WRITER);
  if (!o.probe) mayCall();
  const started = Date.now();
  try {
    const res = await sendAdapted(
      { baseUrl: config.llm.baseUrl, model },
      {
        model,
        messages: [
          { role: 'system', content: o.system },
          { role: 'user', content: o.user },
        ],
        temperature: o.temperature ?? 0.2,
        max_tokens: o.maxTokens ?? 1500,
        stream: true,
        stream_options: { include_usage: true },
        ...forChat().body,
      },
      async (body) => {
        const r = await fetch(`${config.llm.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...bearer(config.llm.apiKey) },
          body: JSON.stringify(body),
          signal: signal ?? AbortSignal.timeout(config.llm.timeoutMs),
        });
        if (!r.ok || !r.body) throw new HttpError(r.status, `${r.status} ${(await r.text()).slice(0, 300)}`);
        return r;
      },
    );
    const read = await readStream(res.body as unknown as AsyncIterable<Uint8Array>, (delta) => {
      onDelta(delta);
      return undefined;
    });
    const { text, usage = {} } = read;
    const result: ChatResult = {
      text,
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      model,
      ms: Date.now() - started,
      truncated: read.finish === 'length',
      looped: false,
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

/**
 * The JSON value of a model's reply, which may stand in prose or between fences. A fence is the reply's own only where
 * it opens before the JSON does: one further on is code that the text in the JSON shows, and taken for the reply's it
 * left nothing of an article about a shell command.
 */
export function extractJson(text: string): unknown {
  const body = text.trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.search(/[[{]/);
    if (start === -1) throw new Error('no JSON found in model reply');
    const fence = body.indexOf('```');
    const last = body.lastIndexOf('```');
    if (fence !== -1 && fence < start) {
      const inside = body.slice(fence, last > fence ? last : undefined).replace(/^```[a-z]*\s*/i, '');
      try {
        return JSON.parse(inside);
      } catch {
        // Something else stands between the fences too: looked for by its brackets below.
      }
    }
    const end = body.lastIndexOf(body[start] === '{' ? '}' : ']');
    if (end <= start) throw new Error('unterminated JSON in model reply');
    return JSON.parse(body.slice(start, end + 1));
  }
}

/** JSON cut off in the middle, closed where it stands: the string it was in, then every bracket still open. Pure. */
export function closedJson(text: string): string {
  const start = text.search(/[[{]/);
  if (start === -1) return text;
  let body = text.slice(start);
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const c of body) {
    if (escaped) escaped = false;
    else if (inString && c === '\\') escaped = true;
    else if (c === '"') inString = !inString;
    else if (inString) continue;
    else if (c === '{') open.push('}');
    else if (c === '[') open.push(']');
    else if (c === '}' || c === ']') open.pop();
  }
  if (escaped) body = body.slice(0, -1);
  return `${body}${inString ? '"' : ''}${open.reverse().join('')}`;
}

/** How freely a reply that went round in circles is asked for again: the same way, it would go round again. */
const AGAIN_TEMPERATURE = 0.6;

/**
 * Ask for JSON and validate it. A reply that does not parse or does not match the
 * schema is sent back once with the exact error; schema checks are the contract,
 * the prompt is only advice. One that went round in circles is asked for once more, less
 * predictably; one that ran out of room is not, since it would again.
 */
export async function chatJson<T>(o: ChatOptions, schema: z.ZodType<T>): Promise<T> {
  let { user, temperature } = o;
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chat({ ...o, user, temperature, json: true });
    try {
      const said = res.looped && o.keepBeforeLoop ? closedJson(beforeLoop(res.text)) : res.text;
      return schema.parse(extractJson(said));
    } catch (e) {
      if (res.looped && attempt === 0) {
        temperature = Math.max(AGAIN_TEMPERATURE, temperature ?? 0);
        continue;
      }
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
const embedGate = new Semaphore(() => 4 * Math.max(1, serversOf(config.embedding.baseUrl).length));
/**
 * What people search for goes by a gate of its own. A query is one line of text, and somebody waits for it a second and a
 * half: behind four requests of thirty-two passages each, or behind five other people's queries, its vector came late,
 * and the search went on by words alone.
 */
const queryGate = new Semaphore(() => 16 * Math.max(1, serversOf(config.embedding.baseUrl).length));

/** OpenAI's third embedding models give a vector of the length asked for, and one longer than the index holds unasked. */
export const embeddingBody = (model: string, input: string[]): Record<string, unknown> => ({
  model,
  input,
  ...(/(?:^|\/)text-embedding-3-/.test(model) ? { dimensions: config.embedding.dims } : {}),
});

/**
 * Refused for all that one request asks at once: more texts than the server takes, or more memory than others leave free
 * on its GPU (Text Embeddings Inference answers 424, "out of memory"). Half of it may well be answered.
 */
const tooMuchAtOnce = (e: unknown): boolean =>
  e instanceof HttpError && (e.status === 413 || e.status === 424 || /out of memory/i.test(e.message));

/** The vectors of one request's texts, asked again by halves where it was too much at once: a shared GPU that has no room for thirty-two passages has it for two. */
async function vectorsOf(inputs: string[], queries: boolean): Promise<number[][]> {
  const ask = () =>
    post(
      `${nextServer(config.embedding.baseUrl!)}/embeddings`,
      config.embedding.apiKey,
      embeddingBody(config.embedding.model, inputs),
      120_000,
    );
  // One text can only wait for room, unless somebody waits for it.
  const waits = inputs.length === 1 && !queries;
  try {
    const data = (await withRetry('embed', ask, 4, (e) => (tooMuchAtOnce(e) ? waits : retryable(e)))) as {
      data?: Array<{ index: number; embedding: number[] }>;
    };
    if (!data.data || data.data.length !== inputs.length)
      throw new Error('embedding response has the wrong number of vectors');
    const out: number[][] = new Array(inputs.length);
    for (const d of data.data) {
      if (d.embedding.length !== config.embedding.dims)
        throw new Error(
          `embedding has ${d.embedding.length} dimensions, expected ${config.embedding.dims} (set EMBEDDING_DIMS)`,
        );
      out[d.index] = d.embedding;
    }
    return out;
  } catch (e) {
    if (inputs.length === 1 || !tooMuchAtOnce(e)) throw e;
    const half = Math.ceil(inputs.length / 2);
    return [...(await vectorsOf(inputs.slice(0, half), queries)), ...(await vectorsOf(inputs.slice(half), queries))];
  }
}

/** Vectors of texts, in input order; `queries` says that they are what was searched for, which does not wait for indexing. */
export async function embed(texts: string[], queries = false): Promise<number[][]> {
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
      (queries ? queryGate : embedGate).run(async () => {
        (await vectorsOf(b.inputs, queries)).forEach((v, i) => {
          out[b.start + i] = v;
        });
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

/** Fewer than this are not asked for by halves: a server without room for them has none. */
const RERANK_LEAST = 4;

/** What one server makes of one request's texts, asked again by halves where they were too much at once and there is time. */
async function scoresOf(server: string, query: string, batch: string[], deadline: number): Promise<number[]> {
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
      Math.max(1, deadline - Date.now()),
    )) as unknown;
    // TEI returns [{index, score}]; vLLM / Cohere-style return {results: [{index, relevance_score}]}.
    const rows = (Array.isArray(data) ? data : ((data as { results?: unknown[] }).results ?? [])) as Array<{
      index: number;
      score?: number;
      relevance_score?: number;
    }>;
    const scores = new Array<number>(batch.length).fill(0);
    for (const r of rows) scores[r.index] = r.score ?? r.relevance_score ?? 0;
    return scores;
  } catch (e) {
    if (!tooMuchAtOnce(e) || batch.length < RERANK_LEAST || deadline - Date.now() < 50) throw e;
    const half = Math.ceil(batch.length / 2);
    return [
      ...(await scoresOf(server, query, batch.slice(0, half), deadline)),
      ...(await scoresOf(server, query, batch.slice(half), deadline)),
    ];
  }
}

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
          (await scoresOf(server, query, batch, deadline)).forEach((s, i) => {
            scores[start + i] = s;
          });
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
