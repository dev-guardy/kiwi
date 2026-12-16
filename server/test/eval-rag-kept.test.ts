/**
 * What a model wrote for the comparison's techniques, kept on disk (eval/rag/kept.ts): asked for once, read back
 * the next time, and shared between runs that write at the same time.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Kept } from '../src/eval/rag/kept.ts';

const dir = await mkdtemp(join(tmpdir(), 'kiwi-kept-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('what a model wrote, kept', () => {
  it('is written once for what it was written from, and read back by the next run', async () => {
    let calls = 0;
    const write = async () => `line ${++calls}`;
    const first = new Kept('lines', dir);
    expect(await first.once(['model', 'v1', 'chunk a'], write)).toBe('line 1');
    expect(await first.once(['model', 'v1', 'chunk a'], write)).toBe('line 1');
    expect(await first.once(['model', 'v1', 'chunk b'], write)).toBe('line 2');
    // Another instruction, or another model, is another writing.
    expect(await first.once(['model', 'v2', 'chunk a'], write)).toBe('line 3');
    await first.save();
    const next = new Kept('lines', dir);
    expect(await next.once(['model', 'v1', 'chunk b'], write)).toBe('line 2');
    expect(calls).toBe(3);
  });

  it('keeps what another run wrote into the file meanwhile', async () => {
    const [one, two] = [new Kept('shared', dir), new Kept('shared', dir)];
    // Both read the (empty) file before either writes.
    await one.once(['q1'], async () => 'by one');
    await two.once(['q2'], async () => 'by two');
    await one.save();
    await two.save();
    const after = new Kept('shared', dir);
    expect(await after.once(['q1'], async () => 'again')).toBe('by one');
    expect(await after.once(['q2'], async () => 'again')).toBe('by two');
    expect(Object.keys(JSON.parse(await readFile(join(dir, 'shared.json'), 'utf8')))).toHaveLength(2);
  });
});
