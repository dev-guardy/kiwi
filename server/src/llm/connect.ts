/**
 * Connecting a model from the console: finding the server an address means, the models it holds, and whether a model
 * does what it is chosen for, before it is used. Nothing here reads or changes the models in use.
 */
import { createCanvas } from '@napi-rs/canvas';
import { config } from '../config.ts';
import { errorMessage } from '../util/log.ts';
import type { Choice, ModelKind } from './chosen.ts';
import { embeddingBody, serversOf } from './client.ts';
import { bearer, HttpError, post } from './http.ts';
import { requestExtras } from './provider.ts';
import { sendAdapted } from './quirks.ts';
import { LEAST_WINDOW, type Window, windowOf } from './window.ts';

/** Why a model could not be connected: a code the console has words for, and what the server itself said. */
export type Trouble =
  | 'address' // not an http(s) address
  | 'unreachable' // nothing answers there
  | 'key' // the key is refused
  | 'model' // the server does not know the model
  | 'credit' // the account has no credit left, or asks for less
  | 'dimensions' // vectors of another length than the index holds
  | 'window' // it takes in less at once than the agents need
  | 'refused' // anything else it answered
  | 'wrong'; // it answered, and not as such a model does

export class CannotConnect extends Error {
  constructor(
    public readonly why: Trouble,
    public readonly said = '',
    public readonly given: Record<string, string | number> = {},
  ) {
    super(said || why);
  }
}

const FIND_MS = 8_000;
const TEST_MS = 60_000;

const LOCAL = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/**
 * The addresses a person may have meant, most literal first: as typed; with the `/v1` that is easily left out; and, for
 * this machine, as a container sees it (compose.yaml maps the name), since "localhost" there is the container itself.
 */
export function addressesOf(typed: string): string[] {
  const given = typed
    .trim()
    .replace(/\/(?:chat\/completions|embeddings|rerank|models)\/?$/, '')
    .replace(/\/+$/, '');
  if (/^[a-z]+:$/i.test(given)) return [];
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`);
  } catch {
    return [];
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) return [];
  const whole = (u: URL) => u.toString().replace(/\/+$/, '');
  const hosts = [url];
  if (LOCAL.test(url.hostname)) {
    const outside = new URL(url);
    outside.hostname = 'host.docker.internal';
    hosts.push(outside);
  }
  return hosts.flatMap((u) => (u.pathname === '/' ? [`${whole(u)}/v1`, whole(u)] : [whole(u)]));
}

/** What went wrong in words of ours, with what the server said for whoever knows it better. */
function troubleOf(e: unknown): CannotConnect {
  if (e instanceof CannotConnect) return e;
  if (e instanceof HttpError) {
    const said = saidOf(e.message);
    if (e.status === 401 || e.status === 403) return new CannotConnect('key', said);
    if (e.status === 402) return new CannotConnect('credit', said);
    if (e.status === 404 || /model.*(?:not found|not exist|not a valid|unknown)|no such model/i.test(e.message))
      return new CannotConnect('model', said);
    return new CannotConnect('refused', said);
  }
  const cause = e instanceof Error ? (e.cause as { code?: string; message?: string } | undefined) : undefined;
  return new CannotConnect('unreachable', cause?.code ?? cause?.message ?? errorMessage(e));
}

/** The sentence in an error answer, out of the JSON most servers wrap it in. */
function saidOf(message: string): string {
  const body = message.replace(/^\d{3} /, '');
  const inJson = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(body)?.[1];
  return (inJson ?? body).replace(/\s+/g, ' ').trim().slice(0, 240);
}

export interface FoundModel {
  id: string;
  /** Whether it takes pictures, where the server says. */
  sees?: boolean;
  /** What it does other than talk, where the server lists it for that. */
  does?: 'embedding' | 'rerank';
}

/** OpenRouter lists the models that make vectors, and those that order texts, apart from those that talk. */
const LISTED_APART = [
  ['embedding', '/embeddings/models'],
  ['rerank', '/rerank/models'],
] as const;
async function listedApart(at: string, apiKey: string | undefined): Promise<FoundModel[]> {
  if (new URL(at).hostname !== 'openrouter.ai') return [];
  const lists = await Promise.all(
    LISTED_APART.map(async ([does, path]) => {
      const res = await fetch(`${at}${path}`, { headers: bearer(apiKey), signal: AbortSignal.timeout(FIND_MS) });
      const { data } = (await res.json()) as { data?: Array<{ id?: unknown }> };
      return (data ?? []).flatMap((m) => (typeof m.id === 'string' ? [{ id: m.id, does }] : []));
    }),
    // What is missing from the list can still be typed.
  ).catch(() => []);
  return lists.flat();
}

/** The first address that answers with a list of models. A server without a list (some hold one model) answers with none. */
export async function findModels(typed: string, apiKey?: string): Promise<{ base_url: string; models: FoundModel[] }> {
  const addresses = addressesOf(typed);
  if (!addresses.length) throw new CannotConnect('address');
  let refused: CannotConnect | undefined;
  let bare: string | undefined;
  for (const at of addresses) {
    try {
      const res = await fetch(`${at}/models`, { headers: bearer(apiKey), signal: AbortSignal.timeout(FIND_MS) });
      const text = await res.text();
      if (!res.ok) throw new HttpError(res.status, `${res.status} ${text.slice(0, 400)}`);
      const list = (JSON.parse(text) as { data?: unknown }).data;
      if (!Array.isArray(list)) throw new HttpError(404, '404');
      const models = list.flatMap((m: { id?: unknown; architecture?: { input_modalities?: unknown } }) => {
        if (typeof m?.id !== 'string') return [];
        const takes = m.architecture?.input_modalities;
        return [{ id: m.id, ...(Array.isArray(takes) ? { sees: takes.includes('image') } : {}) }];
      });
      const all = new Map([...models, ...(await listedApart(at, apiKey))].map((m) => [m.id, m]));
      return { base_url: at, models: [...all.values()].sort((a, b) => a.id.localeCompare(b.id)) };
    } catch (e) {
      const t = e instanceof SyntaxError ? new CannotConnect('model') : troubleOf(e);
      // Something answers and wants another key: no other address is meant.
      if (t.why === 'key' || t.why === 'credit') throw t;
      if (t.why === 'unreachable') refused ??= t;
      else bare ??= at;
    }
  }
  if (bare) return { base_url: bare, models: [] };
  throw refused ?? new CannotConnect('unreachable');
}

const SQUARE = () => {
  const canvas = createCanvas(64, 64);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#000000';
  g.fillRect(16, 16, 32, 32);
  return canvas.toBuffer('image/png').toString('base64');
};

/** One short question to a chat or a vision model, asked as the wiki asks (llm/client.ts). */
async function asks(c: Choice, content: unknown): Promise<void> {
  const reply = (await sendAdapted(
    { baseUrl: c.base_url, model: c.model },
    {
      model: c.model,
      messages: [
        { role: 'system', content: 'Answer with one word.' },
        { role: 'user', content },
      ],
      temperature: 0,
      // Enough that a model which thinks before it answers still reaches its answer.
      max_tokens: 1024,
      ...requestExtras({
        provider: undefined,
        baseUrl: c.base_url,
        reasoning: 'off',
        extraBody: undefined,
        extraBodyName: '',
      }).body,
    },
    (body) => post(`${c.base_url}/chat/completions`, c.api_key, body, TEST_MS),
  )) as { choices?: Array<{ message?: { content?: unknown } }>; error?: { message?: string } };
  const text = reply.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new CannotConnect('wrong', reply.error?.message ?? '');
}

const TESTS: Record<ModelKind, (c: Choice) => Promise<void>> = {
  chat: (c) => asks(c, 'Reply with the word OK.'),
  vision: (c) =>
    asks(c, [
      { type: 'text', text: 'What colour is the square?' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${SQUARE()}` } },
    ]),
  embedding: async (c) => {
    for (const server of serversOf(c.base_url)) {
      const r = (await post(
        `${server}/embeddings`,
        c.api_key,
        embeddingBody(c.model, ['connection check']),
        TEST_MS,
      )) as {
        data?: Array<{ embedding?: unknown }>;
      };
      const vector = r.data?.[0]?.embedding;
      if (!Array.isArray(vector)) throw new CannotConnect('wrong');
      if (vector.length !== config.embedding.dims)
        throw new CannotConnect('dimensions', '', { got: vector.length, want: config.embedding.dims });
    }
  },
  rerank: async (c) => {
    const documents = ['Cats sleep in warm, quiet places.', 'The train leaves at nine.'];
    for (const server of serversOf(c.base_url)) {
      const r = (await post(
        `${server}/rerank`,
        c.api_key,
        { model: c.model, query: 'Where do cats sleep?', documents, texts: documents, top_n: 2 },
        TEST_MS,
      )) as unknown;
      const rows = (Array.isArray(r) ? r : ((r as { results?: unknown[] }).results ?? [])) as Array<{
        index?: number;
        score?: number;
        relevance_score?: number;
      }>;
      const score = (i: number) => {
        const row = rows.find((x) => x.index === i);
        return row?.score ?? row?.relevance_score ?? 0;
      };
      // One that scores the unrelated text higher is not ranking: another kind of model.
      if (score(0) <= score(1)) throw new CannotConnect('wrong');
    }
  },
};

/**
 * Ask the model for the smallest thing it is chosen for. Throws CannotConnect with why it could not; else gives what it
 * takes in at once, where its server says.
 */
export async function testModel(kind: ModelKind, c: Choice): Promise<Window | undefined> {
  try {
    await TESTS[kind](c);
  } catch (e) {
    throw troubleOf(e);
  }
  if (kind !== 'chat' && kind !== 'vision') return undefined;
  const window = await windowOf(c);
  const want = LEAST_WINDOW[kind];
  if (window && window.tokens < want)
    throw new CannotConnect('window', '', {
      got: window.tokens.toLocaleString('en-US'),
      want: want.toLocaleString('en-US'),
    });
  return window;
}
