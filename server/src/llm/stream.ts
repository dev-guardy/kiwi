/**
 * A reply read as it is generated: the server-sent events of an OpenAI-compatible chat.
 *
 * The answer to such a request is 200 before a word of it exists, so what goes wrong later is said in the stream: an
 * event with an `error`, or a connection that closes before the reply gave a reason for ending. Neither is a reply. Taken
 * for one, half a page would be kept as the page.
 */
import { HttpError } from './http.ts';

/** What an OpenAI-compatible endpoint reports about a call; which fields are present varies by provider. */
export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  prompt_cache_hit_tokens?: number;
}

interface Event {
  choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: Usage;
  error?: { code?: number | string; message?: string };
}

export interface Streamed {
  text: string;
  usage: Usage | undefined;
  /** Why it ended, as the server says it; undefined when `each` had it stopped. */
  finish: string | undefined;
  stopped: boolean;
}

/** Read a streamed reply to its end, or until `each`, given what has just come and all there is, says to stop. */
export async function readStream(
  body: AsyncIterable<Uint8Array>,
  each: (delta: string, text: string) => 'stop' | undefined,
): Promise<Streamed> {
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let usage: Usage | undefined;
  let finish: string | undefined;
  let done = false;
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let delta = '';
    for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') done = true;
      if (!payload || payload === '[DONE]') continue;
      let event: Event;
      try {
        event = JSON.parse(payload) as Event;
      } catch {
        continue; // Comments that keep the connection alive.
      }
      if (event.error)
        throw new HttpError(Number(event.error.code) || 502, `the reply broke off: ${event.error.message ?? ''}`);
      delta += event.choices?.[0]?.delta?.content ?? '';
      finish = event.choices?.[0]?.finish_reason ?? finish;
      usage = event.usage ?? usage;
    }
    text += delta;
    if (delta && each(delta, text) === 'stop') return { text, usage, finish: undefined, stopped: true };
  }
  if (!finish && !done) throw new Error('the reply broke off: the connection closed before its end');
  return { text, usage, finish, stopped: false };
}
