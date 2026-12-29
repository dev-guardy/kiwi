import { describe, expect, it, vi } from 'vitest';
import { Together } from '../src/util/together.ts';

describe('work done once for all who ask for it', () => {
  it('is under way once, and still there for whoever comes shortly after', async () => {
    const work = vi.fn(async () => 'fourteen');
    const kept = new Together<string>(60_000, 10);
    expect(await Promise.all([kept.get('open?', work), kept.get('open?', work)])).toEqual(['fourteen', 'fourteen']);
    expect(await kept.get('open?', work)).toBe('fourteen');
    expect(work).toHaveBeenCalledTimes(1);
    await kept.get('closed?', work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('is done again where it failed, and once what it rests on has changed', async () => {
    const work = vi.fn(async () => 'fourteen').mockRejectedValueOnce(new Error('busy'));
    const kept = new Together<string>(60_000, 10);
    await expect(kept.get('open?', work)).rejects.toThrow('busy');
    expect(await kept.get('open?', work)).toBe('fourteen');
    kept.clear();
    await kept.get('open?', work);
    expect(work).toHaveBeenCalledTimes(3);
  });
});
