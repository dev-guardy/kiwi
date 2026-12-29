/** What the figures of a register's columns are, told by a model once when the file is read (tables/meant.ts). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked: string[] = [];
let answer: unknown = { columns: [] };
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: async (o: { user: string }, schema: { parse: (v: unknown) => unknown }) => {
    asked.push(o.user);
    return schema.parse(answer);
  },
}));

const { parseCsv } = await import('../src/parse/sheet.ts');
const { segmentFile } = await import('../src/segment/segmenter.ts');
const { columnsMean } = await import('../src/tables/meant.ts');

// Three hundred lighthouses, each with its number at the registry, how high it stands and what it burned.
const lights = Array.from({ length: 300 }, (_, i) => [
  `Light ${i + 1}`,
  i % 2 ? 'North' : 'South',
  String(1000 + ((i * 7919) % 90_000)),
  String(20 + ((i * 13) % 61)),
  String(100 + (i % 50) * 3),
]);
const file = parseCsv(
  new Uint8Array(
    Buffer.from([['Light', 'Coast', 'LNR', 'Stands', 'Oil burned'], ...lights].map((r) => r.join(',')).join('\n')),
  ),
  'csv',
  { rows: 120, tail: 10, columns: 100, cells: 200_000, found: 1000 },
);
const tally = (means?: Parameters<typeof segmentFile>[1]) =>
  segmentFile(file, means).segments.find((s) => s.kind === 'tally')!.text;

describe('columns of figures', () => {
  beforeEach(() => asked.splice(0));

  it('are asked about once, with the head of the register and a few of its rows', async () => {
    answer = {
      columns: [
        { n: 1, is: 'which' },
        { n: 2, is: 'level' },
        { n: 3, is: 'total' },
        { n: 9, is: 'total' },
      ],
    };
    const { registers } = segmentFile(file);
    const means = await columnsMean([...registers, ...registers]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('| Light | Coast | LNR | Stands | Oil burned |');
    expect(asked[0]!.match(/^\| Light \d+ \|/gm)).toHaveLength(4);
    expect(asked[0]).toContain('1. LNR\n2. Stands\n3. Oil burned');
    expect([...means]).toEqual([
      ['LNR', 'which'],
      ['Stands', 'level'],
      ['Oil burned', 'total'],
    ]);
  });

  it('are added up, averaged or only counted, as was said', async () => {
    expect(tally()).toMatch(/- LNR: 합계/);
    const text = tally({
      means: new Map([
        ['LNR', 'which'],
        ['Stands', 'level'],
        ['Oil burned', 'total'],
      ]),
    });
    expect(text).toContain('- LNR: 서로 다른 값 300개');
    expect(text).toMatch(/- Stands: 평균 [\d.,]+ · 최소/);
    expect(text).toMatch(/- Oil burned: 합계 52,050 · 평균/);
    // Nor by kind: no coast has a sum of registry numbers.
    expect(text).not.toMatch(/LNR 합계|LNR 평균|Stands 합계/);
  });

  it('are left to their names and figures where no model answers, or there is nothing to ask', async () => {
    answer = 'no answer';
    expect((await columnsMean(segmentFile(file).registers)).size).toBe(0);
    asked.splice(0);
    expect((await columnsMean([])).size).toBe(0);
    expect(asked).toHaveLength(0);
  });
});
