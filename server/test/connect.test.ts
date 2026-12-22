/** Connecting a model from the console: the address meant, the models there, the trial, and models that take requests differently. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { minCosineOf } from '../src/config.ts';
import { addressesOf, CannotConnect, findModels, testModel } from '../src/llm/connect.ts';
import { HttpError } from '../src/llm/http.ts';
import { adapted, forgetQuirks, refusedFor, sendAdapted } from '../src/llm/quirks.ts';
import { type Behaviour, type ModelServer, modelServer } from './helpers/model-server.ts';

const open: ModelServer[] = [];
const serve = async (how?: Behaviour) => {
  const s = await modelServer(how);
  open.push(s);
  return s;
};
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(open.splice(0).map((s) => s.close()));
  forgetQuirks();
});
const why = (p: Promise<unknown>) =>
  p.then(
    () => 'no trouble',
    (e: unknown) => (e instanceof CannotConnect ? e.why : `not said: ${e}`),
  );

describe('the address a person typed', () => {
  it('is tried with the /v1 that is easily left out', () => {
    expect(addressesOf('https://api.example.com')).toEqual(['https://api.example.com/v1', 'https://api.example.com']);
    expect(addressesOf(' https://api.example.com/api/v1/ ')).toEqual(['https://api.example.com/api/v1']);
    expect(addressesOf('https://api.example.com/v1/chat/completions')).toEqual(['https://api.example.com/v1']);
  });
  it('is this machine also as a container sees it', () => {
    expect(addressesOf('localhost:11434')).toEqual([
      'http://localhost:11434/v1',
      'http://localhost:11434',
      'http://host.docker.internal:11434/v1',
      'http://host.docker.internal:11434',
    ]);
  });
  it('is no address when it is not one of a web server', () => {
    expect(addressesOf('ftp://files.example.com')).toEqual([]);
    expect(addressesOf('http://')).toEqual([]);
  });
});

describe('finding the models of a server', () => {
  it('lists them by name under the address that answered', async () => {
    const s = await serve({
      models: [{ id: 'b' }, { id: 'a', architecture: { input_modalities: ['text', 'image'] } }],
    });
    expect(await findModels(s.url)).toEqual({
      base_url: `${s.url}/v1`,
      models: [{ id: 'a', sees: true }, { id: 'b' }],
    });
  });
  it('brings what OpenRouter lists apart: models that make vectors, and those that order texts', async () => {
    const lists: Record<string, unknown> = {
      '/api/v1/models': [{ id: 'talker' }],
      '/api/v1/embeddings/models': [{ id: 'maker' }],
      '/api/v1/rerank/models': [{ id: 'orderer' }],
    };
    vi.stubGlobal('fetch', async (url: string) => Response.json({ data: lists[new URL(url).pathname] }));
    const { models } = await findModels('https://openrouter.ai/api/v1');
    expect(models).toEqual([{ id: 'maker', does: 'embedding' }, { id: 'orderer', does: 'rerank' }, { id: 'talker' }]);
  });
  it('says what is wrong', async () => {
    const s = await serve({ key: 'right' });
    expect(await why(findModels(s.url, 'wrong'))).toBe('key');
    expect(await why(findModels('ftp://x'))).toBe('address');
    expect(await why(findModels('http://127.0.0.1:1/v1'))).toBe('unreachable');
  });
});

describe('trying a model before it is used', () => {
  it('asks it a question, and takes any answer', async () => {
    const s = await serve({ key: 'right' });
    await testModel('chat', { base_url: `${s.url}/v1`, model: 'small', api_key: 'right' });
    expect(s.asked).toMatchObject([{ path: '/v1/chat/completions', key: 'right', body: { model: 'small' } }]);
    expect(await why(testModel('chat', { base_url: `${s.url}/v1`, model: 'gone', api_key: 'right' }))).toBe('model');
  });
  it('wants vectors as long as the index holds', async () => {
    const [fits, not] = [await serve(), await serve({ dimensions: 768 })];
    expect(await why(testModel('embedding', { base_url: `${fits.url}/v1`, model: 'm' }))).toBe('no trouble');
    expect(await why(testModel('embedding', { base_url: `${not.url}/v1`, model: 'm' }))).toBe('dimensions');
  });
});

describe('a model that takes requests differently', () => {
  /** As OpenAI's reasoning models are. */
  const picky = (b: Record<string, unknown>) =>
    'max_tokens' in b
      ? "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
      : 'temperature' in b
        ? "Unsupported value: 'temperature' does not support 0 with this model."
        : null;

  it('is asked again as it wants, and from then on at once', async () => {
    const s = await serve({ refuse: picky });
    const at = { base_url: `${s.url}/v1`, model: 'thinker' };
    await testModel('chat', at);
    expect(s.asked).toHaveLength(3);
    expect(s.asked.at(-1)!.body).toMatchObject({ max_completion_tokens: 1024 });
    expect(s.asked.at(-1)!.body).not.toHaveProperty('temperature');
    await testModel('chat', at);
    expect(s.asked).toHaveLength(4);
  });
  it('is not asked for ever when it refuses what is not in the request', async () => {
    let n = 0;
    const always = async () => {
      n++;
      throw new HttpError(400, '400 temperature is out of range');
    };
    await expect(sendAdapted({ baseUrl: 'a', model: 'b' }, { temperature: 3 }, always)).rejects.toThrow('temperature');
    expect(n).toBe(2);
  });
  it('is told apart from one that refuses for another reason', () => {
    const body = { max_tokens: 5, reasoning: { enabled: false }, response_format: { type: 'json_object' } };
    expect(refusedFor(new HttpError(400, 'thinking cannot be disabled'), body)).toBe('always_thinks');
    expect(refusedFor(new HttpError(400, "'response_format.type' must be 'json_schema'"), body)).toBe('no_json_mode');
    expect(refusedFor(new HttpError(400, 'prompt is too long'), body)).toBeNull();
    expect(refusedFor(new HttpError(429, 'max_completion_tokens per minute'), body)).toBeNull();
    // A level of thinking somebody asked for is not taken out in silence.
    expect(
      refusedFor(new HttpError(400, 'reasoning.effort is not known'), { reasoning: { effort: 'low' } }),
    ).toBeNull();
    expect(adapted(body, ['always_thinks', 'no_json_mode'])).toEqual({ max_tokens: 5 });
  });
});

it('knows how near is near for each model of meaning', () => {
  expect(minCosineOf('BAAI/bge-m3')).toBe(minCosineOf('bge-m3:latest'));
  expect(minCosineOf('text-embedding-3-small')).toBeLessThan(minCosineOf('bge-m3'));
  expect(minCosineOf('something-new')).toBe(0.3);
});
