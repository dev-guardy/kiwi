/** What a source says of people in its text (people/read.ts), with a model that has room for so many of them in one answer. */
import { describe, expect, it, vi } from 'vitest';

const ROOM = 4;
let asked = 0;
vi.mock('../src/llm/client.ts', async (original) => {
  const client = await original<typeof import('../src/llm/client.ts')>();
  const { ReadReply } = await import('../src/people/said.ts');
  return {
    ...client,
    chatJson: async (x: { purpose: string; user: string }, schema: { parse: (v: unknown) => unknown }) => {
      if (schema !== ReadReply) return schema.parse({});
      asked++;
      const people = [...x.user.matchAll(/^(Person \w+), clerk$/gm)].map((m) => m[1]!);
      if (people.length > ROOM) throw new client.TruncatedError(x.purpose);
      return schema.parse({ people: people.map((name) => ({ n: 1, name, post: 'clerk' })) });
    },
  };
});
const { readPeople } = await import('../src/people/read.ts');

const NAMES = [...'ABCDEFGHIJKLMNOPQRST'].map((x) => `Person ${x}`);
const passage = (names: readonly string[], tokens: number, n = 1) => ({
  ...{ segment_id: `s${n}`, ordinal: n, kind: 'text', label: 'Staff', path: [], tokens },
  text: ['Who is at the head office', ...names.map((x) => `${x}, clerk`)].join('\n'),
});
const read = async (...passages: Array<ReturnType<typeof passage>>) =>
  (await readPeople({ title: 'Larkfield' }, passages)).said.seats.map((s) => [s.person, s.segment_id]);

describe('people named in a text', () => {
  it('are all read where one answer has no room for them, though they stand in a single passage', async () => {
    expect(await read(passage(NAMES, 4000))).toEqual(NAMES.map((x) => [x, 's1']));
  });

  it('are read passage by passage before a passage is taken apart', async () => {
    const [one, two] = [NAMES.slice(0, 4), NAMES.slice(4, 8)];
    asked = 0;
    expect(await read(passage(one, 400), passage(two, 400, 2))).toHaveLength(8);
    expect(asked).toBe(6);
  });

  it('are not asked for line by line where a short passage has no answer that ends', async () => {
    asked = 0;
    expect(await read(passage(NAMES, 200))).toEqual([]);
    expect(asked).toBe(2);
  });
});
