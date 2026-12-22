import { describe, expect, it } from 'vitest';
import { ATTACH_AT_ONCE, attachPassages, attachWindows } from '../src/compile/attach.ts';
import { TruncatedError } from '../src/llm/client.ts';
import { askHalving } from '../src/review/task.ts';

const passages = (n: number, tokens = 100) => Array.from({ length: n }, (_, i) => ({ id: i + 1, tokens }));

describe('where the passages of a new edition go', () => {
  it('asks a window at a time, by passages and by tokens', () => {
    expect(attachWindows(passages(ATTACH_AT_ONCE * 2 + 1), 1e9).map((w) => w.length)).toEqual([
      ATTACH_AT_ONCE,
      ATTACH_AT_ONCE,
      1,
    ]);
    expect(attachWindows(passages(5, 400), 1000).map((w) => w.length)).toEqual([2, 2, 1]);
    expect(attachWindows(passages(2, 5000), 1000)).toHaveLength(2);
  });

  it('tells the next window of the pages the last one proposed, and what each carries', async () => {
    const lists: string[][] = [];
    const out = await attachPassages({
      passages: passages(ATTACH_AT_ONCE + 2),
      numberOf: (s) => s.id,
      pages: [{ name: '휴가', descriptor: '', tokens: 50 }],
      windowTokens: 1e9,
      ask: async (win, pages) => {
        lists.push(pages.map((p) => `${p.name} ${p.tokens}`));
        const first = lists.length === 1;
        return {
          assign: win.map((s, i) =>
            first && i > 0
              ? { segment: s.id, new: { title: '당직', summary: '당직 근무' } }
              : { segment: s.id, topic: first ? 1 : 2 },
          ),
          concepts: [{ name: '숙직', aliases: [first ? '야간 당직' : '밤 당직'], segments: [win[0]!.id] }],
          skip: [],
        };
      },
    });
    expect(lists).toEqual([['휴가 50'], ['휴가 150', `당직 ${(ATTACH_AT_ONCE - 1) * 100}`]]);
    // What the second window put on the proposed page comes back as that page, whose number nobody else knows.
    expect(out.assign.at(-1)).toEqual({ segment: ATTACH_AT_ONCE + 2, new: { title: '당직', summary: '당직 근무' } });
    expect(out.assign).toHaveLength(ATTACH_AT_ONCE + 2);
    expect(out.concepts).toEqual([
      { name: '숙직', aliases: ['야간 당직', '밤 당직'], segments: [1, ATTACH_AT_ONCE + 1] },
    ]);
  });

  it('asks a window whose answer was cut in halves, and places every passage once', async () => {
    const sizes: number[] = [];
    const out = await attachPassages({
      passages: passages(10),
      numberOf: (s) => s.id,
      pages: [{ name: '휴가', descriptor: '', tokens: 0 }],
      windowTokens: 1e9,
      ask: async (win) => {
        sizes.push(win.length);
        if (win.length > 5) throw new TruncatedError('compile.attach');
        return { assign: win.map((s) => ({ segment: s.id, topic: 1 })), concepts: [], skip: [] };
      },
    });
    expect(sizes).toEqual([10, 5, 5]);
    expect(out.assign.map((a) => a.segment)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('leaves aside a passage it was not asked about, and a page there is not', async () => {
    const out = await attachPassages({
      passages: passages(1),
      numberOf: (s) => s.id,
      pages: [],
      windowTokens: 1e9,
      ask: async () => ({
        assign: [
          { segment: 9, topic: 1 },
          { segment: 1, topic: 3 },
        ],
        concepts: [],
        skip: [],
      }),
    });
    expect(out.assign).toEqual([]);
  });
});

describe('a review whose answer does not fit one reply', () => {
  it('is asked in halves, the sentences in their order', async () => {
    const asked: string[] = [];
    const answers = await askHalving(['C1', 'C2', 'C3', 'C4', 'R1'], async (lines, calls) => {
      asked.push(`${lines.join(' ')} (${calls})`);
      if (lines.length > 3) throw new TruncatedError('review.check');
      return lines;
    });
    expect(asked).toEqual(['C1 C2 C3 C4 R1 (1)', 'C1 C2 C3 (2)', 'C4 R1 (2)']);
    expect(answers).toEqual(['C1', 'C2', 'C3', 'C4', 'R1']);
  });

  it('fails where one sentence alone is too much, or for any other reason', async () => {
    const cut = async () => {
      throw new TruncatedError('review.check');
    };
    await expect(askHalving(['C1', 'C2'], cut)).rejects.toBeInstanceOf(TruncatedError);
    let calls = 0;
    const down = async () => {
      calls++;
      throw new Error('no server');
    };
    await expect(askHalving(['C1', 'C2'], down)).rejects.toThrow('no server');
    expect(calls).toBe(1);
  });
});
