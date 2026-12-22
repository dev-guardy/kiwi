/**
 * Reading ahead what several calls begin with (llm/ahead.ts): when it is worth a call of its own, and when it is
 * found not to help. No model is called.
 */
import { describe, expect, it } from 'vitest';
import { ACROSS_TO_PART, KEPT_MS, MISSES_TO_STOP, ReadAhead, STOPPED_MS, sessionOf } from '../src/llm/ahead.ts';

const M = 'https://models.example/v1\nwriter';
const SYSTEM = 'You write a page from its sources.';
const SOURCES = 'The passage of a source, as the page is written from it. '.repeat(400);

function reader() {
  const clock = { now: 1_000_000 };
  const ahead = new ReadAhead(() => clock.now);
  const sent: string[] = [];
  const call = (
    form: 'text' | 'json',
    calls: number,
    o: { opening?: string; otherForm?: number; system?: string } = {},
  ) => {
    const opening = o.opening ?? SOURCES;
    return ahead.before(
      M,
      o.system ?? SYSTEM,
      form === 'json',
      { opening, calls, otherForm: o.otherForm ?? 0 },
      async () => {
        sent.push(`${form} ${opening.slice(0, 8)}`);
      },
    );
  };
  return { clock, ahead, sent, call };
}

describe('what several calls begin with', () => {
  it('is read once, ahead of the writer and every check of the page', async () => {
    const { ahead, sent, call } = reader();
    const write = await call('text', 1, { otherForm: 1 });
    ahead.after(write, write!.tokens);
    const checks = await Promise.all([1, 2, 3].map(() => call('json', 3)));
    expect(sent).toHaveLength(1);
    expect(checks.map((c) => c!.readAs)).toEqual(['text', 'text', 'text']);
  });

  it('is waited for by calls that start together', async () => {
    const ahead = new ReadAhead();
    let read = false;
    const send = async () => {
      await new Promise((r) => setTimeout(r, 10));
      read = true;
    };
    const seen = await Promise.all(
      [1, 2, 3].map(async () => {
        await ahead.before(M, SYSTEM, true, { opening: SOURCES, calls: 3 }, send);
        return read;
      }),
    );
    expect(seen).toEqual([true, true, true]);
  });

  it('is not read ahead for one call, nor when it is short', async () => {
    const { sent, call } = reader();
    await call('json', 1);
    expect(await call('json', 5, { opening: 'One line.' })).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it('is read again once it can no longer be taken to be kept, and not while it is used', async () => {
    const { clock, sent, call } = reader();
    await call('json', 2);
    clock.now += KEPT_MS - 1;
    await call('json', 2);
    clock.now += KEPT_MS - 1;
    await call('json', 2);
    expect(sent).toHaveLength(1);
    clock.now += KEPT_MS + 1;
    await call('json', 2);
    expect(sent).toHaveLength(2);
  });

  it('is a system prompt by itself where calls that differ after it keep coming', async () => {
    const { clock, ahead, sent } = reader();
    const call = () =>
      ahead.before(M, SOURCES, false, undefined, async () => {
        sent.push('system');
      });
    await call();
    expect(sent).toEqual([]);
    clock.now += 1000;
    await call();
    await call();
    expect(sent).toEqual(['system']);
  });
});

describe('what a provider does with it', () => {
  it('stops the reading ahead for a while where nothing is found kept', async () => {
    const { clock, ahead, sent, call } = reader();
    for (let i = 0; i < MISSES_TO_STOP; i++) ahead.after(await call('json', 2, { opening: `${i} ${SOURCES}` }), 0);
    expect(sent).toHaveLength(MISSES_TO_STOP);
    await call('json', 2, { opening: `later ${SOURCES}` });
    expect(sent).toHaveLength(MISSES_TO_STOP);
    clock.now += STOPPED_MS + 1;
    await call('json', 2, { opening: `much later ${SOURCES}` });
    expect(sent).toHaveLength(MISSES_TO_STOP + 1);
  });

  it('reads the two forms of reply ahead apart where one does not find what was read for the other', async () => {
    const { ahead, sent, call } = reader();
    const write = await call('text', 1, { otherForm: 2 });
    ahead.after(write, write!.tokens);
    for (let i = 0; i < ACROSS_TO_PART; i++) ahead.after(await call('json', 2), 0);
    // The checks of the next page are read ahead for themselves, and its writer, alone in its form, is not.
    const next = { opening: `next ${SOURCES}` };
    await call('text', 1, { ...next, otherForm: 2 });
    await call('json', 2, next);
    expect(sent).toEqual(['text The pass', 'json next The']);
  });

  it('says whether a call that begins so would find it kept', async () => {
    const { clock, ahead, call } = reader();
    const keeps = () => ahead.keeps(M, SYSTEM, SOURCES, true);
    const first = await call('json', 2);
    // Read, but nothing is known yet of what this server does with it.
    expect(keeps()).toBe(false);
    ahead.after(first, first!.tokens);
    expect([keeps(), ahead.helps(M)]).toEqual([true, true]);
    clock.now += KEPT_MS + 1;
    expect([keeps(), ahead.helps(M)]).toEqual([false, true]);
  });

  it('does not hold a call back when the reading ahead fails', async () => {
    const ahead = new ReadAhead();
    const placed = await ahead.before(M, SYSTEM, true, { opening: SOURCES, calls: 2 }, async () => {
      throw new Error('the server is busy');
    });
    expect(placed!.readAs).toBe('json');
  });
});

it('names a session by what its calls begin with, and says nothing of it', () => {
  expect(sessionOf('m', SYSTEM, SOURCES)).toBe(sessionOf('m', SYSTEM, SOURCES));
  expect(sessionOf('m', SYSTEM, SOURCES)).not.toBe(sessionOf('m', SYSTEM, `${SOURCES}.`));
  expect(sessionOf('m', SYSTEM, SOURCES)).toMatch(/^[0-9a-f]{32}$/);
});
