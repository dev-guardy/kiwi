/** A reply that goes round in circles: stopped early, what it said before is kept where that is whole, else asked for again. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { config } from '../src/config.ts';
import { chat, chatJson, closedJson, TruncatedError } from '../src/llm/client.ts';
import { beforeLoop, repeating } from '../src/llm/repeat.ts';
import { withLineBreaks, wordsInPicture } from '../src/llm/vision.ts';
import { modelServer, type Reply } from './helpers/model-server.ts';

const Reading = z.object({ kind: z.string(), text: z.string() });
const whole = '{"kind":"diagram","text":"Access Request\\nTrust Algorithm"}';
/** A picture read, and then its last string never closed. */
const runaway = whole.slice(0, -2) + '\\n'.repeat(4000);

const was = { ...config.llm };
let server: Awaited<ReturnType<typeof modelServer>>;
const answering = async (reply: (before: number) => Reply) => {
  server = await modelServer({ reply: (_, before) => reply(before) });
  Object.assign(config.llm, { baseUrl: `${server.url}/v1`, model: 'small', apiKey: undefined });
};
const ask = { purpose: 'test', system: 's', user: 'u', maxTokens: 4000, probe: true };

beforeEach(() => void vi.spyOn(process.stdout, 'write').mockReturnValue(true));
afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(config.llm, was);
  await server?.close();
});

describe('what was said before a loop', () => {
  it('is the reply up to the first time round', () => {
    expect(beforeLoop(`The start.${' 5.7 and not 6.4,'.repeat(60)}`)).toBe('The start. 5.7 and not 6.4,');
    expect(beforeLoop(`${whole.slice(0, -2)}${'\\n'.repeat(900)}`)).toBe(whole.slice(0, -2));
    // Cut in the middle of what it repeats.
    expect(beforeLoop(`words${'\\\\n'.repeat(300)}\\`)).toBe('words');
    expect(beforeLoop('A reply that ends as replies do.\n')).toBe('A reply that ends as replies do.');
  });
  it('is told when it is a loop of nothing', () => {
    expect(repeating(`{"a":"b"${'\t\n    '.repeat(200)}`)).toBe(true);
    expect(repeating(`{"text":"b${'\\n'.repeat(400)}`)).toBe(true);
    // As a model writes them: what comes last is a line break half written.
    expect(repeating(`{"text":"b${'\\\\n'.repeat(400)}\\\\`)).toBe(true);
    expect(repeating(`{"a": "b",\n${' '.repeat(120)}"c": 1`)).toBe(false);
  });
  it('is closed where it stands', () => {
    expect(JSON.parse(closedJson('```json\n{"a":[1,{"b":"say \\"yes\\"'))).toEqual({ a: [1, { b: 'say "yes"' }] });
    expect(JSON.parse(closedJson('{"a":"x\\'))).toEqual({ a: 'x' });
    expect(() => JSON.parse(closedJson('{"a":'))).toThrow();
  });
});

describe('a reply that goes round in circles', () => {
  it('is stopped, and what it said is taken where that is whole', async () => {
    await answering(() => ({ text: runaway, ends: 'length' }));
    const read = await chatJson({ ...ask, keepBeforeLoop: true }, Reading);
    expect(read).toEqual({ kind: 'diagram', text: 'Access Request\nTrust Algorithm' });
    expect(server.asked).toHaveLength(1);
  });
  it('is asked for once more, less predictably, where it is not', async () => {
    await answering((before) => (before ? { text: whole } : { text: runaway, ends: 'length' }));
    expect(await chatJson(ask, Reading)).toMatchObject({ kind: 'diagram' });
    expect(server.asked.map((a) => a.body.temperature)).toEqual([0.2, 0.6]);
  });
  it('is given up as cut short when it does so again', async () => {
    await answering(() => ({ text: runaway, ends: 'length' }));
    await expect(chatJson(ask, Reading)).rejects.toThrow(TruncatedError);
    expect(server.asked).toHaveLength(2);
  });
  it('is not one that ran out of room: that is not asked for again', async () => {
    await answering(() => ({ text: whole.slice(0, -10), ends: 'length' }));
    await expect(chatJson(ask, Reading)).rejects.toThrow(TruncatedError);
    expect(server.asked).toHaveLength(1);
  });
});

describe('the words of a picture', () => {
  it('takes the tags off the words of a picture written as a page of HTML, and leaves a picture of code alone', () => {
    expect(wordsInPicture('<html><body><div>출장 번호: 00</div><div>기간 &amp; 인원</div></body></html>')).toBe(
      '출장 번호: 00\n기간 & 인원',
    );
    expect(wordsInPicture('<html><body><table><tr><td>가람</td><td>3</td></tr></table></body></html>')).toBe(
      '가람 | 3',
    );
    const code = '<div class="lamp">\n  <p>등대</p>\n</div>';
    expect(wordsInPicture(code)).toBe(code);
  });

  it('stand on their own lines, also where the breaks were written as letters', () => {
    expect(withLineBreaks('Access Request\\nAsset Database\\nTrust Algorithm')).toBe(
      'Access Request\nAsset Database\nTrust Algorithm',
    );
    for (const own of ['one\ntwo\\nthree\\n', 'C:\\new\\notes\\temp', '\\nabla f = \\nu', 'C:\\new'])
      expect(withLineBreaks(own)).toBe(own);
  });
});

describe('a streamed reply that broke off', () => {
  it('is no reply, whether the server says so or is gone', async () => {
    await answering((before) => (before ? { text: whole } : { text: whole.slice(0, 20), ends: 'error' }));
    expect((await chat({ ...ask, json: true })).text).toBe(whole);
    expect(server.asked).toHaveLength(2);
    await server.close();
    await answering((before) => (before ? { text: whole } : { text: whole.slice(0, 20), ends: 'cut' }));
    expect((await chat({ ...ask, json: true })).text).toBe(whole);
    expect(server.asked).toHaveLength(2);
  });
});
