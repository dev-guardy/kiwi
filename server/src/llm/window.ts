/**
 * How much a model takes in and writes at once, as its server runs it.
 *
 * Every request holds instructions, what is to be read and room for the reply, and all of it has to fit the model's
 * window. A hosted model's is far larger than anything the agents send. One on a computer of one's own often is not: a
 * server there may run a model with a window of a few thousand tokens to save memory, and some cut the front off a
 * longer request without a word, so that pages are written from half a source. The window is therefore asked for when
 * the model is connected, and what the agents read at a time is made to fit it.
 */
import { bearer } from './http.ts';

export interface Window {
  /** What a request and its reply may hold together, in tokens. */
  tokens: number;
  /** The longest reply, where the server limits it apart. */
  reply?: number;
}

const ASK_MS = 5_000;

/** The least a model has to take in at once: below this a page's passages and its instructions do not fit together. */
export const LEAST_WINDOW = { chat: 16_000, vision: 8_000 } as const;

const positive = (n: unknown): number | undefined =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
const listOf = (x: unknown): Array<Record<string, unknown>> =>
  Array.isArray(x) ? x.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : [];
/** Ollama lists `gemma4` as `gemma4:latest`. */
const isCalled = (name: unknown, model: string) => name === model || name === `${model}:latest`;

/** Where each kind of server says it: a path from the server's root, and the reading of what stands there. */
const SAID_AT: Array<[path: string, read: (body: Record<string, unknown>, model: string) => Window | undefined]> = [
  // Ollama: the models in memory, with the window each was loaded with.
  [
    '/api/ps',
    (b, model) => {
      const m = listOf(b.models).find((x) => isCalled(x.name, model) || isCalled(x.model, model));
      const tokens = positive(m?.context_length);
      return tokens ? { tokens } : undefined;
    },
  ],
  // LM Studio: every model, with those loaded and how.
  [
    '/api/v1/models',
    (b, model) => {
      const loaded = listOf(b.models).flatMap((m) =>
        listOf(m.loaded_instances).filter((i) => m.key === model || i.id === model),
      );
      const tokens = positive((loaded[0]?.config as { context_length?: unknown } | undefined)?.context_length);
      return tokens ? { tokens } : undefined;
    },
  ],
  // llama.cpp's server: the window of one of its slots.
  [
    '/props',
    (b) => {
      const tokens = positive((b.default_generation_settings as { n_ctx?: unknown } | undefined)?.n_ctx);
      return tokens ? { tokens } : undefined;
    },
  ],
];

/** The list of models says it at OpenRouter (`context_length`) and vLLM (`max_model_len`). */
function inTheList(body: Record<string, unknown>, model: string): Window | undefined {
  const m = listOf(body.data).find((x) => x.id === model);
  if (!m) return undefined;
  const served = m.top_provider as { context_length?: unknown; max_completion_tokens?: unknown } | undefined;
  const sizes = [m.context_length, m.max_model_len, served?.context_length].flatMap((n) => positive(n) ?? []);
  if (!sizes.length) return undefined;
  const reply = positive(served?.max_completion_tokens);
  return { tokens: Math.min(...sizes), ...(reply ? { reply } : {}) };
}

/**
 * The window a model runs with, or undefined where its server does not say. Asked after the model has answered once:
 * a server that loads models when they are called for knows no window before.
 */
export async function windowOf(at: {
  base_url: string;
  model: string;
  api_key?: string | undefined;
}): Promise<Window | undefined> {
  // Where one address stands for several servers, they run the same model.
  const base = at.base_url.split(',')[0]!.trim().replace(/\/+$/, '');
  const look = async (url: string): Promise<Record<string, unknown>> => {
    const res = await fetch(url, { headers: bearer(at.api_key), signal: AbortSignal.timeout(ASK_MS) });
    const body: unknown = res.ok ? await res.json() : null;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  };
  const listed = inTheList(await look(`${base}/models`).catch(() => ({})), at.model);
  if (listed) return listed;
  if (!/^https?:\/\/[^/]+\/v1$/.test(base)) return undefined;
  const root = base.slice(0, -'/v1'.length);
  const said = await Promise.all(
    SAID_AT.map(([path, read]) =>
      look(`${root}${path}`)
        .then((body) => read(body, at.model))
        .catch(() => undefined),
    ),
  );
  return said.find((w) => w !== undefined);
}

/** How long the texts of a request are made, in tokens. */
export interface Budgets {
  /** All that is read in one call, its instructions included. */
  contextTokens: number;
  maxOutputTokens: number;
  articleEvidenceTokens: number;
  conceptEvidenceTokens: number;
  pageCarryTokens: number;
}

/** The budgets as they fit a window: a quarter of it at most for the reply, and of the rest, room beside the evidence. */
export function fitted(usual: Budgets, window: Window | undefined): Budgets {
  if (!window) return usual;
  const reply = Math.min(usual.maxOutputTokens, window.reply ?? Infinity, Math.floor(window.tokens / 4));
  const read = Math.min(usual.contextTokens, window.tokens - reply);
  const share = (most: number, of: number) => Math.min(most, Math.floor(read * of));
  return {
    contextTokens: read,
    maxOutputTokens: reply,
    articleEvidenceTokens: share(usual.articleEvidenceTokens, 0.4),
    conceptEvidenceTokens: share(usual.conceptEvidenceTokens, 0.4),
    pageCarryTokens: share(usual.pageCarryTokens, 0.15),
  };
}

/** Fewer than this left for a reply is no room for one. */
const LEAST_REPLY = 400;

/** The length a reply may have beside a text of `asked` tokens; throws where the two do not fit the window. */
export function replyRoom(asked: number, wanted: number, window: Window | undefined): number {
  if (!window) return wanted;
  const left = window.tokens - asked;
  if (left < Math.min(LEAST_REPLY, wanted))
    throw new Error(
      `the request is about ${asked.toLocaleString('en-US')} tokens long and the model takes ${window.tokens.toLocaleString('en-US')} at once: it needs a longer context window`,
    );
  return Math.min(wanted, left, window.reply ?? Infinity);
}
