/**
 * How a chat endpoint is told what the OpenAI request does not say (llm/provider.ts): which provider it is, how much its
 * model thinks, and what else every request carries. No model is called.
 */
import { describe, expect, it } from 'vitest';
import { extraBodyOf, providerOf, reasoningBody, reasoningOf, requestExtras } from '../src/llm/provider.ts';

describe('the provider of an endpoint', () => {
  it('is the one set, whatever the address', () => {
    expect(providerOf('vllm', 'https://openrouter.ai/api/v1')).toBe('vllm');
    expect(providerOf(' OpenRouter ', 'http://gpu:8000/v1')).toBe('openrouter');
  });

  it('is told by the address where none is set: OpenRouter on openrouter.ai, a plain OpenAI-compatible server elsewhere', () => {
    expect(providerOf(undefined, 'https://openrouter.ai/api/v1')).toBe('openrouter');
    expect(providerOf('', 'http://10.0.0.5:8000/v1')).toBe('openai');
    expect(providerOf(undefined, undefined)).toBe('openai');
  });

  it('refuses a provider it does not know, naming the ones it does', () => {
    expect(() => providerOf('ollama', 'http://localhost:11434/v1')).toThrow(/openrouter, vllm, openai/);
  });
});

describe('how much a model thinks', () => {
  it('is off unless set, and refuses a level it does not know', () => {
    expect(reasoningOf(undefined)).toBe('off');
    expect(reasoningOf('HIGH')).toBe('high');
    expect(() => reasoningOf('max')).toThrow(/off, low, medium, high/);
  });

  it('is said as each provider takes it', () => {
    expect(reasoningBody('openrouter', 'off')).toEqual({ reasoning: { enabled: false } });
    expect(reasoningBody('openrouter', 'medium')).toEqual({ reasoning: { effort: 'medium' } });
    expect(reasoningBody('vllm', 'off')).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(reasoningBody('vllm', 'low')).toEqual({ chat_template_kwargs: { enable_thinking: true } });
    expect(reasoningBody('openai', 'off')).toEqual({});
    expect(reasoningBody('openai', 'high')).toEqual({ reasoning_effort: 'high' });
  });
});

describe('what every request carries', () => {
  it('is the reasoning setting and then the extra body, which may say otherwise', () => {
    const { provider, body } = requestExtras({
      provider: undefined,
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: 'off',
      extraBody: '{"provider":{"order":["deepinfra/fp8"]},"reasoning":{"exclude":true}}',
      extraBodyName: 'LLM_EXTRA_BODY',
    });
    expect(provider).toBe('openrouter');
    expect(body).toEqual({ reasoning: { exclude: true }, provider: { order: ['deepinfra/fp8'] } });
  });

  it('refuses an extra body that is not a JSON object, naming its setting', () => {
    expect(extraBodyOf('', 'LLM_EXTRA_BODY')).toEqual({});
    expect(() => extraBodyOf('[1,2]', 'VISION_EXTRA_BODY')).toThrow('VISION_EXTRA_BODY must be a JSON object');
    expect(() => extraBodyOf('{not json', 'LLM_EXTRA_BODY')).toThrow('LLM_EXTRA_BODY must be a JSON object');
  });
});
