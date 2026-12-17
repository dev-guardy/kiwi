/**
 * No model is shown a picture's token (llm/client.ts, parse/cell-pictures.ts forModel): a model reads its hex digits
 * as figures and drops or misplaces it. Whatever asks, the cell reaches the model empty.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db.ts', () => ({ sql: () => Promise.resolve([]), withLock: vi.fn() }));

const asked: Array<{ messages: Array<{ role: string; content: string }> }> = [];
const model = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => {
    body += c;
  });
  req.on('end', () => {
    asked.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    );
  });
});
await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
Object.assign(process.env, {
  LLM_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
  LLM_MODEL: 'test-model',
  LOG_LEVEL: 'error',
});
const { chat } = await import('../src/llm/client.ts');

describe('a model call', () => {
  afterAll(() => model.close());

  it('reaches the model without picture tokens, the table’s cells kept', async () => {
    await chat({
      purpose: 'compile.write',
      system: '표를 옮긴다.',
      user: '| 합동참모의장 | {{그림:501d87e9f959c8e1}} | 공군 대장 진영승 |',
    });
    const [sent] = asked;
    expect(sent!.messages.map((m) => m.content)).toEqual(['표를 옮긴다.', '| 합동참모의장 |  | 공군 대장 진영승 |']);
  });
});
