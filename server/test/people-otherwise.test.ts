import { beforeEach, describe, expect, it, vi } from 'vitest';
import { peopleAsked } from '../src/people/asked.ts';
import type { Matter } from '../src/people/meaning.ts';
import { agreed, otherwise } from '../src/people/otherwise.ts';
import { partsPlain } from '../src/people/parts.ts';
import { heardOf, knownOf } from './helpers/people.ts';

/** What the model says of the names on the list it is given, and what it was given. */
const model = vi.hoisted(() => ({
  says: (_: string): Record<string, string> => ({}),
  of: '',
  asked: [] as string[],
}));
vi.mock('../src/config.ts', async (own) => {
  const { config } = await own<typeof import('../src/config.ts')>();
  return { config: { ...config, llm: { ...config.llm, baseUrl: 'http://model', model: 'one' } } };
});
vi.mock('../src/llm/client.ts', async (own) => ({
  ...(await own<typeof import('../src/llm/client.ts')>()),
  chatJson: async ({ user }: { user: string }) => {
    model.asked.push(user);
    const says = model.says(user);
    return {
      of: model.of,
      names: [...user.matchAll(/^(\d+)\. (.+?) \(/gm)].flatMap(([, n, name]) =>
        says[name!] ? [{ n: Number(n), is: says[name!]! }] : [],
      ),
    };
  },
}));
// Near is whatever there is: what is meant is told by the model.
vi.mock('../src/people/meaning.ts', async (own) => {
  const real = await own<typeof import('../src/people/meaning.ts')>();
  return {
    ...real,
    closest: async (k: never, what: never) => (what === 'names' ? real.namesOf(k) : []).map((x) => x.of),
  };
});

const at = (person: string, units: string[], post: string) => ({ person, units: ['Larkfield', ...units], post });
const known = knownOf({
  staff: {
    title: 'Larkfield staff list',
    seats: [
      at('Ada Bloom', ['Energy', 'Finance'], 'Finance Director'),
      at('Seth Rowe', ['Logistics', 'Finance'], 'Finance Director'),
      at('Tim Cole', ['Energy', 'Finance'], 'Accountant'),
      at('Jo Lind', ['People Operations'], 'Director'),
    ],
  },
});
for (const n of known.parts.keys()) known.parts.set(n, partsPlain(n));

const NAMES = { people: 't6', units: 't7', duties: 't8', desks: 't9' };
/** What is told where the query for it came to nothing. */
async function toldOf(question: string): Promise<string> {
  known.directory.heard.set(question, heardOf(question));
  const asked = await peopleAsked(known, question, NAMES);
  return (await asked!.answer([], NAMES, false)).text;
}

beforeEach(() => {
  model.asked = [];
  model.says = () => ({});
  model.of = '';
});

describe('what the answers have in common', () => {
  const names = [
    { text: 'Finance Director', cards: [], units: [] },
    { text: 'Finance', cards: [], units: [{}] },
    { text: 'Accountant', cards: [], units: [] },
  ] as unknown as Matter[];
  const said = (...of: Array<Record<number, string>>) =>
    of.map((x) => new Map(Object.entries(x).map(([n, is]) => [Number(n), is])));
  const found = (...of: Array<Record<number, string>>) => {
    const o = agreed(names, said(...of));
    return o && [o.same, ...o.matters.map((m) => m.text)];
  };

  it('is the same where all of them say so', () => {
    expect(found({ 1: 'same', 2: 'whole' }, { 1: 'same' }, { 1: 'same', 3: 'part' })).toEqual([
      true,
      'Finance Director',
    ]);
  });

  it('is only near where most of them do, and so is the unit that has the work with more', () => {
    expect(found({ 1: 'same' }, { 1: 'same' }, { 1: 'other' })).toEqual([false, 'Finance Director']);
    expect(found({ 2: 'whole' }, { 2: 'whole' }, {})).toEqual([false, 'Finance']);
    // A post that does more is another post.
    expect(found({ 1: 'whole' }, { 1: 'whole' }, { 1: 'whole' })).toBeNull();
  });

  it('is nothing where one says it alone', () => {
    expect(found({ 1: 'same' }, {}, { 1: 'part' })).toBeNull();
  });
});

describe('something that goes by another name here', () => {
  it('is told with what it is called and who that is', async () => {
    model.says = () => ({ 'Finance Director': 'same', Finance: 'whole' });
    const told = await toldOf('CFO');
    expect(told).toContain('Finance Director (Ada Bloom');
    expect(told).toContain('Seth Rowe');
  });

  it('is who it is in the unit that was asked for', async () => {
    model.says = () => ({ 'Finance Director': 'same' });
    const told = await toldOf('Logistics CFO');
    expect(told).toContain('Seth Rowe');
    expect(told).not.toContain('Ada Bloom');
  });

  it('is not who holds the post here where it is asked for in a company nothing here is called by', async () => {
    model.says = () => ({ 'Finance Director': 'same' });
    model.of = 'Birch Trading';
    const told = await toldOf('CFO of Birch Trading');
    expect(told).toMatch(/^[^\n]*Birch Trading/);
    expect(told).not.toContain('Ada Bloom');
    // A name the question does not have, or one that is known here, is no such company.
    model.of = 'Cedar Bank';
    expect(await toldOf('the CFO, please')).toContain('Ada Bloom');
    model.of = 'Logistics';
    expect(await toldOf('CFO at Logistics')).toContain('Seth Rowe');
  });

  it('is no name the question says itself', async () => {
    await otherwise(known, 'HR Director', ['HR']);
    expect(model.asked[0]).toContain('People Operations');
    expect(model.asked[0]).not.toMatch(/^\d+\. Director \(/m);
  });

  it('is asked of the model once for all who ask the same, and not where the reader may not ask', async () => {
    model.says = () => ({ 'Finance Director': 'same' });
    expect(await otherwise(known, 'purse holder', ['purse', 'holder'], () => false)).toBeNull();
    expect(model.asked).toHaveLength(0);
    await otherwise(known, 'purse holder', ['purse', 'holder']);
    const times = model.asked.length;
    expect((await otherwise(known, 'purse holder', ['purse', 'holder'], () => false))?.same).toBe(true);
    expect(model.asked).toHaveLength(times);
  });
});
