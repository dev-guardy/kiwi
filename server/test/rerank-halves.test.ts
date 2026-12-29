/** Passages judged by a cross-encoder with little room (llm/client.ts, rerank): asked again by halves, in their order. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { NO_DATABASE_URL } from './helpers/testdb.ts';

let room = 8;
const asked: number[] = [];
const server = createServer(async (req, res) => {
  let said = '';
  for await (const chunk of req) said += chunk;
  const { texts } = JSON.parse(said) as { texts: string[] };
  asked.push(texts.length);
  const full = texts.length > room;
  res.writeHead(full ? 424 : 200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify(
      full
        ? { message: 'Backend error: out of memory' }
        : texts.map((t, index) => ({ index, score: t.length / 100 })).reverse(),
    ),
  );
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
Object.assign(process.env, {
  DATABASE_URL: NO_DATABASE_URL,
  RERANK_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  RERANK_BATCH: '32',
  LOG_LEVEL: 'error',
});
afterAll(() => new Promise((ok) => server.close(ok)));

describe('passages judged where thirty-two at once are too many', () => {
  const texts = Array.from({ length: 20 }, (_, i) => 'x'.repeat(i + 1));

  it('are judged by halves, each score with its own passage', async () => {
    const { rerank } = await import('../src/llm/client.ts');
    expect(await rerank('which', texts)).toEqual(texts.map((t) => t.length / 100));
    expect(asked).toEqual([20, 10, 5, 5, 10, 5, 5]);
  });

  it('are left unjudged at once where there is no room for a few', async () => {
    const { rerank } = await import('../src/llm/client.ts');
    room = 0;
    asked.length = 0;
    await expect(rerank('what', texts)).rejects.toThrow('out of memory');
    expect(asked).toEqual([20, 10, 5, 3]);
  });
});
