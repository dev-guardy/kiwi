/** What a model takes in at once: read from each kind of server, and what the agents ask made to fit it. */
import { afterEach, describe, expect, it } from 'vitest';
import { CannotConnect, testModel } from '../src/llm/connect.ts';
import { type Budgets, fitted, replyRoom, windowOf } from '../src/llm/window.ts';
import { type Behaviour, type ModelServer, modelServer } from './helpers/model-server.ts';

const open: ModelServer[] = [];
const serve = async (how?: Behaviour) => {
  const s = await modelServer(how);
  open.push(s);
  return { base_url: `${s.url}/v1`, model: 'small' };
};
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});

describe('the window of a model', () => {
  it.each<[string, Behaviour, unknown]>([
    [
      'OpenRouter, by the smaller of what the model has and what it is served with',
      {
        models: [
          {
            id: 'small',
            context_length: 200_000,
            top_provider: { context_length: 128_000, max_completion_tokens: 4096 },
          },
        ],
      },
      { tokens: 128_000, reply: 4096 },
    ],
    ['vLLM', { models: [{ id: 'small', max_model_len: 32_768 }] }, { tokens: 32_768 }],
    [
      'Ollama, under the name with its tag',
      {
        pages: {
          '/api/ps': {
            models: [
              { name: 'other:latest', context_length: 9 },
              { name: 'small:latest', context_length: 4096 },
            ],
          },
        },
      },
      { tokens: 4096 },
    ],
    [
      'LM Studio, as the model is loaded and not as long as it could be',
      {
        pages: {
          '/api/v1/models': {
            models: [
              {
                key: 'small',
                max_context_length: 262_144,
                loaded_instances: [{ id: 'small', config: { context_length: 8192 } }],
              },
            ],
          },
        },
      },
      { tokens: 8192 },
    ],
    ['llama.cpp', { pages: { '/props': { default_generation_settings: { n_ctx: 16_384 } } } }, { tokens: 16_384 }],
    ['nobody, where the server does not say', {}, undefined],
  ])('is told by %s', async (_who, how, window) => {
    expect(await windowOf(await serve(how))).toEqual(window);
  });

  it('is no reason to fail when the server answers nonsense or not at all', async () => {
    expect(
      await windowOf(await serve({ pages: { '/api/ps': 'busy', '/props': [1], '/v1/models': null } })),
    ).toBeUndefined();
    expect(await windowOf({ base_url: 'http://127.0.0.1:1/v1', model: 'small' })).toBeUndefined();
  });

  it('is too short to write with when Ollama runs the model as it does on a small graphics card', async () => {
    const at = await serve({ pages: { '/api/ps': { models: [{ name: 'small:latest', context_length: 4096 }] } } });
    const e = await testModel('chat', at).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CannotConnect);
    expect(e).toMatchObject({ why: 'window', given: { got: '4,096', want: '16,000' } });
  });

  it('is kept with the model where it is long enough', async () => {
    const at = await serve({ pages: { '/api/ps': { models: [{ name: 'small', context_length: 32_768 }] } } });
    expect(await testModel('chat', at)).toEqual({ tokens: 32_768 });
  });
});

describe('what the agents ask of it', () => {
  const usual: Budgets = {
    contextTokens: 96_000,
    maxOutputTokens: 16_000,
    articleEvidenceTokens: 14_000,
    conceptEvidenceTokens: 20_000,
    pageCarryTokens: 4000,
  };
  it('stays as it is where the window is long, or not known', () => {
    expect(fitted(usual, undefined)).toEqual(usual);
    expect(fitted(usual, { tokens: 1_000_000 })).toEqual(usual);
    expect(fitted(usual, { tokens: 128_000 })).toEqual(usual);
  });
  it.each([16_384, 32_768, 65_536])('fits a window of %i with its reply', (tokens) => {
    const b = fitted(usual, { tokens });
    expect(b.contextTokens + b.maxOutputTokens).toBeLessThanOrEqual(tokens);
    // Beside the evidence, room for the instructions and for what else a page is written from.
    expect(Math.max(b.articleEvidenceTokens, b.conceptEvidenceTokens)).toBeLessThanOrEqual(b.contextTokens * 0.4);
    expect(b.pageCarryTokens).toBeGreaterThan(1500);
  });
  it('is answered at most as long as the server lets a reply be', () => {
    expect(fitted(usual, { tokens: 128_000, reply: 4096 }).maxOutputTokens).toBe(4096);
    expect(replyRoom(1000, 16_000, { tokens: 128_000, reply: 4096 })).toBe(4096);
  });
  it('leaves the reply what the text leaves, and is not sent where that is nothing', () => {
    expect(replyRoom(90_000, 16_000, undefined)).toBe(16_000);
    expect(replyRoom(14_000, 4096, { tokens: 16_384 })).toBe(2384);
    expect(() => replyRoom(16_200, 4096, { tokens: 16_384 })).toThrow('needs a longer context window');
    // A question answered with one word needs no more than it asks for.
    expect(replyRoom(16_300, 16, { tokens: 16_384 })).toBe(16);
  });
});
