import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { opensFile, rangeOf, sendStored } from '../src/api/stored.ts';
import { config } from '../src/config.ts';
import { putFile } from '../src/storage.ts';

describe('the part of a file a browser asks for', () => {
  it('reads a range from a byte, to a byte, and of the last bytes', () => {
    expect(rangeOf('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(rangeOf('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(rangeOf('bytes=-10', 1000)).toEqual({ start: 990, end: 999 });
    expect(rangeOf('bytes=990-5000', 1000)).toEqual({ start: 990, end: 999 });
    expect(rangeOf('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
  });

  it('sends the whole file for a header it does not read, and refuses a range outside the file', () => {
    for (const header of [undefined, '', 'bytes=-', 'bytes=0-1,5-9', 'items=0-1'])
      expect(rangeOf(header, 1000)).toBeNull();
    for (const header of ['bytes=1000-', 'bytes=9-3']) expect(rangeOf(header, 1000)).toBeUndefined();
    expect(rangeOf('bytes=0-', 0)).toBeUndefined();
  });
});

describe('a stored file sent to a browser', () => {
  const key = 'files/ab/abcdef.pdf';
  const settings = config as { dataDir: string };
  const kept = settings.dataDir;
  const app = new Hono().get('/f', async (c) => {
    const sent = await sendStored(c, c.req.query('key') ?? key, { 'content-type': 'application/pdf' });
    return sent ?? c.notFound();
  });
  app.get('/opens', (c) => c.text(String(opensFile(c))));
  const ask = (headers: Record<string, string> = {}, query = '', method = 'GET') =>
    app.request(`/f${query}`, { headers, method });

  beforeAll(async () => {
    settings.dataDir = await mkdtemp(join(tmpdir(), 'kiwi-stored-'));
    await putFile(key, new TextEncoder().encode('0123456789'));
  });
  afterAll(async () => {
    await rm(config.dataDir, { recursive: true });
    settings.dataDir = kept;
  });

  it('is whole by default, with its size, its tag, and word that parts may be asked for', async () => {
    const res = await ask();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('0123456789');
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'application/pdf',
      'content-length': '10',
      'accept-ranges': 'bytes',
      etag: '"abcdef.pdf"',
    });
  });

  it('is sent in part', async () => {
    const res = await ask({ range: 'bytes=2-4' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(await res.text()).toBe('234');
    expect((await ask({ range: 'bytes=10-' })).status).toBe(416);
  });

  it('is not sent again to a browser that has it, and is sent whole to one that had another', async () => {
    const same = await ask({ 'if-none-match': 'W/"abcdef.pdf"' });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe('');
    const other = await ask({ range: 'bytes=2-4', 'if-range': '"another.pdf"' });
    expect([other.status, await other.text()]).toEqual([200, '0123456789']);
  });

  it('says how large it is without its bytes, and has nothing for a key nothing is stored under', async () => {
    const head = await ask({}, '', 'HEAD');
    expect([head.headers.get('content-length'), await head.text()]).toEqual(['10', '']);
    expect((await ask({}, '?key=files/none')).status).toBe(404);
  });

  it('counts a reading once: the parts a viewer asks for as it goes are not new ones', async () => {
    const opens = async (range?: string) => (await app.request('/opens', { headers: range ? { range } : {} })).text();
    expect([await opens(), await opens('bytes=0-3'), await opens('bytes=4-9')]).toEqual(['true', 'true', 'false']);
  });
});
