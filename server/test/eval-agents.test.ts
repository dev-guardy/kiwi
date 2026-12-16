/**
 * The evaluation suite's checks of agents that need no run: the examples differ in work, not only
 * in voice; and a cost is unknown or a lower bound where calls reported none, never zero.
 * No database, no model.
 */
import { describe, expect, it } from 'vitest';
import type { Preset } from '../src/agents/profiles.ts';

const { settingsChangeWork } = await import('../src/eval/suite/diversity.ts');
const { usdText } = await import('../src/eval/suite/cost.ts');
const P = await import('../src/agents/profiles.ts');

describe('the example profiles', () => {
  it('each differ from the default and from one another in the work they take', () => {
    const r = settingsChangeWork();
    expect(r.status, JSON.stringify(r.evidence, null, 1)).toBe('pass');
    // One line per example besides the default, and one for the pairs.
    expect(r.evidence).toHaveLength(P.PRESETS.length);
  });

  it('would be caught if an example differed from the default only in voice', () => {
    const presets = P.PRESETS as Preset[];
    const voiceOnly: Preset = {
      key: 'voice',
      kind: 'wiki',
      icon: 'book',
      roles: ['write', 'discover', 'review', 'reply'],
      dispositions: { reader: 'expert', length: 'brief' },
    };
    presets.push(voiceOnly);
    try {
      const r = settingsChangeWork();
      expect(r.status).toBe('fail');
      expect(r.evidence.find((e) => e.label === 'voice')).toMatchObject({
        ok: false,
        detail: 'same work as the default (and the voice)',
      });
    } finally {
      presets.pop();
    }
  });
});

describe('a cost in the suite', () => {
  it('is unknown when no call reported one, and a lower bound when some did not', () => {
    expect(usdText({ usd: 0, calls: 3, unpriced: 3 })).toBe('cost unknown');
    expect(usdText({ usd: 0.012, calls: 3, unpriced: 1 })).toBe('at least US$0.0120');
    expect(usdText({ usd: 0.012, calls: 3, unpriced: 0 })).toBe('US$0.0120');
    expect(usdText({ usd: 0, calls: 0, unpriced: 0 })).toBe('US$0.0000');
  });
});
