/**
 * The models chosen in the console (Admin → Models), beside those set on the server.
 *
 * A model named in the server's settings (.env) is the operator's choice and stays: the console shows it and does not
 * change it. Every other one is chosen by an administrator while the service runs, so that a new installation needs no
 * file edited before its first page is written. The choice is kept in the settings table (`models.<what>`, the key to
 * its service apart in `models.<what>.api_key`, whose value no answer, log or history repeats) and read by every
 * process every few seconds into the same `config` the model client reads.
 */
import { config, live, minCosineOf, minScoreOf } from '../config.ts';
import { sql } from '../db.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { setSettings } from '../settings.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Budgets, fitted, type Window } from './window.ts';

export const MODEL_KINDS = ['chat', 'embedding', 'vision', 'rerank'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

export interface Choice {
  /** Empty for a vision model reached where the writing model is. */
  base_url: string;
  model: string;
  api_key?: string | undefined;
  /** What it takes in at once, where its server said when it was connected. */
  window?: Window | undefined;
}
export type Choices = Partial<Record<ModelKind, Choice>>;

const SETTING = 'models.';
const settingOf = (kind: ModelKind) => `${SETTING}${kind}`;
const secretOf = (kind: ModelKind) => `${SETTING}${kind}.api_key`;

/** What the server's own settings say, as they stood when the process started. */
const SERVER: Choices = {
  chat: { base_url: config.llm.baseUrl, model: config.llm.model, api_key: config.llm.apiKey },
  embedding: {
    base_url: config.embedding.baseUrl ?? '',
    model: config.embedding.model,
    api_key: config.embedding.apiKey,
  },
  vision: { base_url: config.vision.baseUrl ?? '', model: config.vision.model ?? '', api_key: config.vision.apiKey },
  rerank: { base_url: config.rerank.baseUrl ?? '', model: config.rerank.model, api_key: config.rerank.apiKey },
};

/** How long the texts of a request are where nothing says how much the model takes in. */
const USUAL: Budgets = {
  contextTokens: config.llm.contextTokens,
  maxOutputTokens: config.llm.maxOutputTokens,
  articleEvidenceTokens: config.compile.articleEvidenceTokens,
  conceptEvidenceTokens: config.compile.conceptEvidenceTokens,
  pageCarryTokens: config.compile.pageCarryTokens,
};

/** Whether a kind is set in the server's settings: whole, as `.env.example` copied with half of it filled in is not. */
const isWhole = (kind: ModelKind, c: Choice | undefined): boolean => !!c?.model && (!!c.base_url || kind === 'vision');

export const setOnServer = (kind: ModelKind): boolean => isWhole(kind, SERVER[kind]);
export const serverModel = (kind: ModelKind): Choice | undefined => (setOnServer(kind) ? SERVER[kind] : undefined);

/** Put the console's choices where the server's settings leave room for them. */
function apply(chosen: Choices): void {
  const use = (kind: ModelKind) => (setOnServer(kind) ? SERVER[kind] : chosen[kind]);
  const chat = use('chat');
  live.llm.baseUrl = chat?.base_url ?? '';
  live.llm.model = chat?.model ?? '';
  live.llm.apiKey = chat?.api_key;
  live.llm.window = chat?.window;
  const { contextTokens, maxOutputTokens, ...evidence } = fitted(USUAL, chat?.window);
  Object.assign(live.llm, { contextTokens, maxOutputTokens });
  Object.assign(live.compile, evidence);
  const embedding = use('embedding');
  live.embedding.baseUrl = embedding?.base_url || undefined;
  live.embedding.model = embedding?.model || SERVER.embedding!.model;
  live.embedding.apiKey = embedding?.api_key;
  if (!process.env.EMBEDDING_MIN_COSINE) live.embedding.minCosine = minCosineOf(config.embedding.model);
  const vision = use('vision');
  live.vision.baseUrl = vision?.base_url || undefined;
  live.vision.model = vision?.model || undefined;
  live.vision.apiKey = vision?.api_key;
  const rerank = use('rerank');
  live.rerank.baseUrl = rerank?.base_url || undefined;
  live.rerank.model = rerank?.model || SERVER.rerank!.model;
  live.rerank.apiKey = rerank?.api_key;
  if (!process.env.RERANK_MIN_SCORE) live.rerank.minScore = minScoreOf(config.rerank.model);
}

/** The console's choices as stored, keys included. */
export async function chosenModels(): Promise<Choices> {
  const rows = await sql<{ key: string; value: unknown }[]>`
    select key, value from settings where key = any(${MODEL_KINDS.flatMap((k) => [settingOf(k), secretOf(k)])})`;
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const out: Choices = {};
  for (const kind of MODEL_KINDS) {
    const c = stored.get(settingOf(kind)) as Partial<Choice> | null | undefined;
    if (!c || typeof c !== 'object' || typeof c.model !== 'string' || !c.model) continue;
    const key = stored.get(secretOf(kind));
    const choice: Choice = {
      base_url: typeof c.base_url === 'string' ? c.base_url : '',
      model: c.model,
      ...(typeof key === 'string' && key ? { api_key: key } : {}),
      ...(typeof c.window?.tokens === 'number' ? { window: c.window } : {}),
    };
    if (isWhole(kind, choice)) out[kind] = choice;
  }
  return out;
}

let last = '';
/** Read the choices and use them. Says whether anything changed. */
export async function readModels(): Promise<boolean> {
  const chosen = await chosenModels();
  const now = JSON.stringify(chosen);
  if (now === last) return false;
  last = now;
  apply(chosen);
  // Found and ordered by other models from here on.
  forgetSearchResults();
  return true;
}

const EVERY_MS = 4000;
/** Use what is chosen, now and whenever it changes. */
export async function followModels(): Promise<void> {
  await readModels();
  setInterval(
    () => void readModels().catch((e) => log.warn('models not read again', { error: errorMessage(e) })),
    EVERY_MS,
  ).unref();
}

/**
 * Choose models, or leave a kind without one (`null`). The address and its key are stored together, so that no process
 * sends a new key to an old address. This process uses them at once, the others within seconds.
 */
export async function chooseModels(choices: Array<[ModelKind, Choice | null]>, by: string | null): Promise<void> {
  await setSettings(
    choices.flatMap(([kind, c]) => [
      [
        settingOf(kind),
        c ? { base_url: c.base_url, model: c.model, ...(c.window ? { window: c.window } : {}) } : undefined,
      ] as const,
      [secretOf(kind), c?.api_key || undefined] as const,
    ]),
    by,
  );
  await readModels();
}
