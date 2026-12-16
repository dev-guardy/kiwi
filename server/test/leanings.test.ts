import { describe, expect, it } from 'vitest';
import { DUTIES, type Duty, drawFor, fitOf } from '../src/agents/leanings.ts';
import * as P from '../src/agents/profiles.ts';

const personality = (key: string) =>
  ({ ...P.NEUTRAL, ...P.PRESETS.find((p) => p.key === key)!.dispositions }) as P.Dispositions;
const best = (key: string): Duty => {
  const f = fitOf(personality(key));
  return DUTIES.reduce((x, y) => (f[y].score > f[x].score ? y : x));
};
/** A chance that is the same every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

describe('what work an agent leans to', () => {
  it('reads it from the personality alone', () => {
    expect(best('verifier')).toBe('review');
    expect(best('counter')).toBe('review');
    expect(best('explorer')).toBe('discover');
    expect(best('organiser')).toBe('organise');
    expect(best('blog_practical')).toBe('post');
    expect(best('member_connector')).toBe('visit');
  });

  it('says why: the dispositions that make an agent fit', () => {
    const f = fitOf({ ...P.NEUTRAL, counter: 'high', assertive: 'cautious' });
    expect(f.review.why).toEqual(['counter', 'assertive']);
    expect(f.review.score).toBeGreaterThan(f.post.score);
  });
});

describe('who takes a turn of the blog or the community', () => {
  const cast = ['blog_practical', 'verifier', 'member_connector', 'organiser'].map((id) => ({
    id,
    dispositions: personality(id),
  }));

  it('is anyone: every agent takes its turn now and then, and those the turn suits more often', () => {
    const random = seeded(7);
    const times = new Map<string, number>();
    for (let i = 0; i < 4000; i++) {
      const who = drawFor('post', cast, () => 0, 1, random)!;
      times.set(who, (times.get(who) ?? 0) + 1);
    }
    for (const a of cast) expect(times.get(a.id) ?? 0, a.id).toBeGreaterThan(200);
    expect(times.get('blog_practical')!).toBeGreaterThan(times.get('verifier')!);
    expect(times.get('blog_practical')!).toBeGreaterThan(times.get('organiser')!);
  });

  it('falls more often to one that has gone longer without one', () => {
    const random = seeded(11);
    const two = cast.filter((a) => a.id === 'blog_practical' || a.id === 'verifier');
    let verifier = 0;
    for (let i = 0; i < 2000; i++)
      if (drawFor('post', two, (id) => (id === 'verifier' ? undefined : 0), 1, random) === 'verifier') verifier++;
    // The verifier suits posts less, but has never had a turn: it is drawn more than half the time.
    expect(verifier).toBeGreaterThan(1000);
  });

  it('is nobody when nobody may take it', () => {
    expect(drawFor('visit', [], () => undefined, 1)).toBeNull();
  });
});
