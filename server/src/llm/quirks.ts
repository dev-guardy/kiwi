/**
 * What a model takes differently from others behind the same API.
 *
 * "OpenAI-compatible" servers agree on the shape of a chat request and differ on its edges: OpenAI's reasoning models
 * take `max_completion_tokens` and no `temperature`, some local servers know no `json_object` replies, some models
 * cannot be told not to think. Each says so by refusing the request with a 400 that names the parameter. The request is
 * then sent again without what was refused, and the endpoint's model is asked that way from then on, so nobody has to
 * know, or set, which model is of which kind.
 */
import { log } from '../util/log.ts';
import { HttpError } from './http.ts';

type Body = Record<string, unknown>;

interface Quirk {
  /** What a refusal over it says. */
  said: RegExp;
  /** Whether the request holds what would be refused. */
  has: (b: Body) => boolean;
  without: (b: Body) => Body;
}

const drop =
  (...names: string[]) =>
  (b: Body): Body =>
    Object.fromEntries(Object.entries(b).filter(([k]) => !names.includes(k)));

/** Thinking turned off, in whichever words the provider takes it (llm/provider.ts). A level asked for is not this. */
const thinkingOff = (b: Body): boolean =>
  (b.reasoning as { enabled?: unknown } | undefined)?.enabled === false ||
  (b.chat_template_kwargs as { enable_thinking?: unknown } | undefined)?.enable_thinking === false;

export const QUIRKS = {
  max_completion_tokens: {
    said: /max_completion_tokens/i,
    has: (b) => 'max_tokens' in b,
    without: (b) => ({ ...drop('max_tokens')(b), max_completion_tokens: b.max_tokens }),
  },
  no_temperature: { said: /temperature/i, has: (b) => 'temperature' in b, without: drop('temperature') },
  // The prompt asks for JSON in words as well, and the reply is read wherever its JSON stands (client.ts, extractJson).
  no_json_mode: {
    said: /response_format|json_object/i,
    has: (b) => 'response_format' in b,
    without: drop('response_format'),
  },
  no_stream_options: { said: /stream_options/i, has: (b) => 'stream_options' in b, without: drop('stream_options') },
  always_thinks: {
    said: /reasoning|thinking|chat_template/i,
    has: thinkingOff,
    without: drop('reasoning', 'chat_template_kwargs'),
  },
} satisfies Record<string, Quirk>;
export type QuirkName = keyof typeof QUIRKS;

/** The request as this model takes it. */
export const adapted = (body: Body, quirks: Iterable<QuirkName>): Body => {
  let b = body;
  for (const q of quirks) if (QUIRKS[q].has(b)) b = QUIRKS[q].without(b);
  return b;
};

/** What a refusal says the model does not take, among what the request held; null when it is refused for something else. */
export function refusedFor(e: unknown, body: Body): QuirkName | null {
  if (!(e instanceof HttpError) || (e.status !== 400 && e.status !== 422)) return null;
  const names = Object.keys(QUIRKS) as QuirkName[];
  return names.find((q) => QUIRKS[q].has(body) && QUIRKS[q].said.test(e.message)) ?? null;
}

/** What each model behind each address was found to take differently, for as long as the process runs. */
const known = new Map<string, Set<QuirkName>>();

/** Send a request as the model takes it, finding out how where it is not yet known. */
export async function sendAdapted<T>(
  at: { baseUrl: string; model: string },
  body: Body,
  send: (body: Body) => Promise<T>,
): Promise<T> {
  const key = `${at.baseUrl}\n${at.model}`;
  for (;;) {
    const asked = adapted(body, known.get(key) ?? []);
    try {
      return await send(asked);
    } catch (e) {
      const quirk = refusedFor(e, asked);
      if (!quirk) throw e;
      const learned = known.get(key) ?? new Set<QuirkName>();
      learned.add(quirk);
      known.set(key, learned);
      log.info('the model takes its requests differently', { model: at.model, quirk });
    }
  }
}

/** Tests only: forget what was found. */
export const forgetQuirks = (): void => known.clear();
