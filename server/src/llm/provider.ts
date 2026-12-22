/**
 * What kind of server a chat endpoint is, and what it is told beyond the OpenAI-compatible request itself.
 *
 * Every model call is a /chat/completions request in the OpenAI format. The servers that answer it differ only in
 * how they are told the rest:
 *
 *   openrouter  OpenRouter, a router to hosted models: `reasoning` turns a model's thinking on or off.
 *   vllm        vLLM on your own GPUs: `chat_template_kwargs` reach the model's chat template, where Qwen3 and models
 *               like it are told whether to think.
 *   openai      the OpenAI API, and any other OpenAI-compatible server: `reasoning_effort` where thinking is asked for,
 *               nothing otherwise.
 *
 * `LLM_PROVIDER` (and `VISION_PROVIDER` for the vision model's endpoint) says which. Left empty, an address on
 * openrouter.ai is OpenRouter and any other address is a plain OpenAI-compatible server. `LLM_EXTRA_BODY` (and
 * `VISION_EXTRA_BODY`) is added to every request last, for what only your server understands.
 */

export const PROVIDERS = ['openrouter', 'vllm', 'openai'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const REASONING = ['off', 'low', 'medium', 'high'] as const;
export type Reasoning = (typeof REASONING)[number];

/** The provider set for an endpoint, or the one its address says it is. */
export function providerOf(setting: string | undefined, baseUrl: string | undefined): Provider {
  const named = setting?.trim().toLowerCase();
  if (named) {
    if (!(PROVIDERS as readonly string[]).includes(named))
      throw new Error(`unknown model provider "${setting}": use one of ${PROVIDERS.join(', ')}`);
    return named as Provider;
  }
  try {
    const host = new URL(baseUrl ?? '').hostname;
    if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return 'openrouter';
  } catch {
    /* no address: nothing to tell from it */
  }
  return 'openai';
}

/** How much a model thinks before it answers, as set (`LLM_REASONING`). The pipeline never reads the thinking. */
export function reasoningOf(setting: string | undefined): Reasoning {
  const level = (setting?.trim().toLowerCase() || 'off') as Reasoning;
  if (!REASONING.includes(level))
    throw new Error(`unknown reasoning level "${setting}": use one of ${REASONING.join(', ')}`);
  return level;
}

/**
 * How many calls to make at a time where nobody set it (`LLM_CONCURRENCY`): a router to hosted models serves many at
 * once, and a page being checked asks for several; a server of one's own is given what one GPU answers well.
 */
export const atOnce = (setting: number, provider: Provider): number =>
  Math.max(1, setting > 0 ? setting : provider === 'openrouter' ? 24 : 8);

/** What a request to this provider carries to set how much its model thinks. */
export function reasoningBody(provider: Provider, reasoning: Reasoning): Record<string, unknown> {
  switch (provider) {
    case 'openrouter':
      return { reasoning: reasoning === 'off' ? { enabled: false } : { effort: reasoning } };
    case 'vllm':
      return { chat_template_kwargs: { enable_thinking: reasoning !== 'off' } };
    case 'openai':
      return reasoning === 'off' ? {} : { reasoning_effort: reasoning };
  }
}

/** A JSON object to add to every request body (`LLM_EXTRA_BODY`), checked when the server starts. */
export function extraBodyOf(raw: string | undefined, name: string): Record<string, unknown> {
  if (!raw?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  // Spread into every request body: a number, a list or null there would be silently lost or wrong.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${name} must be a JSON object`);
  return parsed as Record<string, unknown>;
}

/** Everything a request to one endpoint carries besides the request itself: what thinking is asked for, then the extra body. */
export function requestExtras(o: {
  provider: string | undefined;
  baseUrl: string | undefined;
  reasoning: string | undefined;
  extraBody: string | undefined;
  extraBodyName: string;
}): {
  provider: Provider;
  body: Record<string, unknown>;
} {
  const provider = providerOf(o.provider, o.baseUrl);
  return {
    provider,
    body: { ...reasoningBody(provider, reasoningOf(o.reasoning)), ...extraBodyOf(o.extraBody, o.extraBodyName) },
  };
}
