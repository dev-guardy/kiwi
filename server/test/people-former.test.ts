/** Who on a list is there no longer (people/former.ts): what a model says of the list and its cells, held against them. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = (system: string, user: string) => object;
let answer: Answer;
const asked: string[] = [];
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<object>()),
  chatJson: async (x: { system: string; user: string }, schema: { parse: (v: unknown) => unknown }) => {
    asked.push(x.system);
    return schema.parse(answer(x.system, x.user));
  },
}));
const { prompts } = await import('../src/content/index.ts');
const { formerIn } = await import('../src/people/former.ts');

const table = (names: string[], rows: string[][]) => ({
  columns: names.map((name) => ({ name, type: 'text' })) as never,
  rows: rows as never,
  written: (r: number, k: number) => rows[r]![k] ?? '',
});
const ofLists = (system: string) => system === prompts.people.former.system;
const chiefs = table(
  ['Name', 'Term'],
  [
    ['Mara Lund', '1998–2007'],
    ['Owen Cole', '2007–2016'],
    ['Bo Lind', '2016–present'],
  ],
);

beforeEach(() => {
  asked.length = 0;
});

describe('who on a list is there no longer', () => {
  it('is told by the days of their time, and the last of them has none that ends', async () => {
    answer = (system) =>
      ofLists(system)
        ? { lists: [{ n: 1, now: false, was: [], ends: ['Term'] }] }
        : {
            cells: [
              { n: 1, from: '1998', until: '2007' },
              // The day is not in the cell: only its year is.
              { n: 2, from: '2007-01-01', until: '2016-12-31' },
              { n: 3, from: '2016', until: null, there: true },
            ],
          };
    const [found] = await formerIn('Larkfield', [{ t: chiefs, over: 'Chief executives' }]);
    expect(found!.now).toBe(false);
    expect(found!.times).toEqual([
      { from: '1998', until: '2007', past: false },
      { from: '2007', until: '2016', past: false },
      { from: '2016', until: null, past: false },
    ]);
    expect(asked).toHaveLength(4);
  });

  it('is everybody on a list of former ones that gives no days', async () => {
    answer = () => ({ lists: [{ n: 1, now: false, was: ['Post on leaving'], ends: [] }] });
    const t = table(['Name', 'Post on leaving'], [['Mara Lund', 'Clerk']]);
    const [found] = await formerIn('Larkfield', [{ t, over: 'Former staff' }]);
    expect([found!.was, found!.times]).toEqual([new Set([1]), [{ from: null, until: null, past: true }]]);
  });

  it('held the post the heading has, and none that nothing on the list says', async () => {
    const said = (office: string) => () => ({ lists: [{ n: 1, now: false, was: [], ends: [], office }] });
    const lists = [{ t: chiefs, over: 'Chief executives' }];
    answer = said('Chief executive');
    expect((await formerIn('Larkfield', lists))[0]!.office).toBe('Chief executive');
    answer = said('Chairman');
    expect((await formerIn('Larkfield', lists))[0]!.office).toBeNull();
  });

  it('is asked a third time where two answers differ, and nobody where nothing is said of a list', async () => {
    const said = [false, true, true];
    answer = () => ({ lists: [{ n: 1, now: said.shift(), was: [], ends: [] }] });
    const [first, second] = await formerIn('Larkfield', [
      { t: chiefs, over: '' },
      { t: chiefs, over: '' },
    ]);
    expect([first!.now, second!.now]).toEqual([true, true]);
    expect(asked).toHaveLength(3);
  });

  it('is not asked where there are no lists', async () => {
    expect(await formerIn('Larkfield', [])).toEqual([]);
    expect(asked).toEqual([]);
  });
});
