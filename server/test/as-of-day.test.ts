/** The day a document's figures are of, told from that of an event it is about (ingest/as-of-day.ts). Invented papers. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ asked: [] as string[], says: [] as unknown[] }));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    const next = model.says.shift();
    if (next === undefined) throw new Error('no answer');
    return schema.parse(next);
  }),
}));
const { asOfAnEvent } = await import('../src/ingest/as-of-day.ts');

const at = (value: string, segments = [0]) => ({ value, segments, confidence: 0.9 });
const segments = [
  { ordinal: 0, text: 'No. 7. Argued March 3, 2025. Decided June 9, 2025.' },
  { ordinal: 1, text: 'The harbour master refused the berth.' },
];
const ask = (dates: object) => asOfAnEvent(dates as never, segments, { purpose: 'ingest.profile' });

beforeEach(() => Object.assign(model, { asked: [], says: [] }));

describe('the day a document is as of', () => {
  it('is none of its own where something took place on it', async () => {
    model.says = [{ words: 'Argued March 3, 2025', is: 'event' }];
    expect(await ask({ issued: at('2025-06-09'), as_of: at('2025-03-03') })).toBe(true);
    expect(model.asked[0]).toContain('Argued March 3, 2025');
    expect(model.asked[0]).not.toContain('refused the berth');
  });
  it('stays where its figures are of it, where no words are given for it, and where nobody answers', async () => {
    const dates = { issued: at('2025-06-09'), as_of: at('2025-03-03') };
    model.says = [
      { words: 'as of March 3', is: 'figures' },
      { words: '', is: 'event' },
    ];
    expect(await ask(dates)).toBe(false);
    expect(await ask(dates)).toBe(false);
    expect(await ask(dates)).toBe(false);
  });
  it('is not asked about where the document has one day only', async () => {
    expect(await ask({ as_of: at('2025-03-03') })).toBe(false);
    expect(await ask({ issued: at('2025-03-03'), as_of: at('2025-03-03') })).toBe(false);
    expect(await ask({ issued: at('2025-06-09') })).toBe(false);
    expect(model.asked).toHaveLength(0);
  });
});
