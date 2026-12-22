/** A server that answers as an OpenAI-compatible one, for tests of what is asked of it. It runs in the test's process. */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

type Body = Record<string, unknown>;
export interface ModelServer {
  /** Without the /v1 its models are under. */
  url: string;
  /** Every request with a body, in order. */
  asked: Array<{ path: string; body: Body; key: string | undefined }>;
  close: () => Promise<void>;
}

/** One answer: its words, and how a streamed one ends ("stop", "length", an error said in the stream, or cut off). */
export interface Reply {
  text: string;
  ends?: 'stop' | 'length' | 'error' | 'cut';
}

export interface Behaviour {
  models?: unknown[];
  key?: string;
  /** What a chat request is refused with (a 400), or null to answer it. */
  refuse?: (body: Body) => string | null;
  /** What a chat request is answered with, given how many came before it: "OK" where not given. */
  reply?: (body: Body, before: number) => Reply;
  /** How many numbers a vector has. */
  dimensions?: number;
  /** What else it answers to a GET, by path: where servers of different kinds say how a model is run. */
  pages?: Record<string, unknown>;
}

const read = async (req: IncomingMessage): Promise<Body> => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? (JSON.parse(text) as Body) : {};
};

export async function modelServer(how: Behaviour = {}): Promise<ModelServer> {
  const asked: ModelServer['asked'] = [];
  let chats = 0;
  const server = createServer(async (req, res) => {
    const say = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const fail = (status: number, message: string) => say(status, { error: { message } });
    const key = req.headers.authorization?.replace('Bearer ', '');
    const path = req.url ?? '';
    const body = await read(req);
    if (req.method === 'POST') asked.push({ path, body, key });
    if (how.pages && path in how.pages) return say(200, how.pages[path]);
    if (!path.startsWith('/v1/')) return fail(404, 'no such page');
    if (how.key && key !== how.key) return fail(401, 'Incorrect API key provided');
    if (path === '/v1/models') return say(200, { data: how.models ?? [{ id: 'small' }, { id: 'large' }] });
    if (path === '/v1/embeddings')
      return say(200, {
        data: (body.input as string[]).map((_, index) => ({
          index,
          embedding: Array.from({ length: how.dimensions ?? 1024 }, (_v, i) => (i === 0 ? 1 : 0)),
        })),
      });
    if (body.model === 'gone') return fail(404, 'The model `gone` does not exist');
    const refused = how.refuse?.(body);
    if (refused) return fail(400, refused);
    const { text, ends = 'stop' } = how.reply?.(body, chats++) ?? { text: 'OK' };
    const usage = { prompt_tokens: 3, completion_tokens: 1 };
    if (!body.stream) return say(200, { choices: [{ message: { content: text }, finish_reason: ends }], usage });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    for (let i = 0; i < text.length; i += 100) event({ choices: [{ delta: { content: text.slice(i, i + 100) } }] });
    if (ends === 'cut') return res.end();
    if (ends === 'error')
      event({ error: { code: 502, message: 'gone' }, choices: [{ delta: {}, finish_reason: 'error' }] });
    else event({ choices: [{ delta: {}, finish_reason: ends }], usage });
    return res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}
