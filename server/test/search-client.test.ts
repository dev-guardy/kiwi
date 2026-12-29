import { afterEach, describe, expect, it, vi } from 'vitest';
import { os } from '../src/search/os.ts';

const full = () => new Response('{"error":"rejected execution"}', { status: 429 });
/** An engine that answers with these one after another, the last of them from then on. */
const engine = (...answers: Array<() => Response>) => {
  const fetch = vi.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0]!)());
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
afterEach(() => vi.unstubAllGlobals());

describe('a search engine whose queue is full', () => {
  it('is asked again a moment later', async () => {
    const fetch = engine(full, full, () => new Response('{"tokens":[]}'));
    expect(await os('POST', '/_analyze', { text: 'a' })).toEqual({ tokens: [] });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('is left alone after a few times, and its refusal told', async () => {
    const fetch = engine(full);
    await expect(os('GET', '/')).rejects.toMatchObject({ status: 429, passing: true });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('is not asked again where the request itself is at fault', async () => {
    const fetch = engine(() => new Response('{}', { status: 400 }));
    await expect(os('GET', '/')).rejects.toMatchObject({ status: 400 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
