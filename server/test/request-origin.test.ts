/**
 * Who sent a request and where it was sent, as the API believes it (api/client.ts), over real
 * connections: X-Forwarded-For, -Host and -Proto count only on a connection from a proxy in
 * API_TRUSTED_PROXIES. And the table the sign-in and guest-answer limits keep (util/attempts.ts):
 * it counts per key, forgets a key once its window has passed, and never grows past its bound.
 */

import { type ServerType, serve } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Attempts } from '../src/util/attempts.ts';

interface Seen {
  client: string;
  host: string | null;
  proto: string;
  base: string;
}

let server: ServerType | undefined;

/** A server on this machine that answers with what client.ts makes of each request, under these trusted proxies. */
async function echo(trusted: string): Promise<(headers?: Record<string, string>) => Promise<Seen>> {
  process.env.API_TRUSTED_PROXIES = trusted;
  delete process.env.PUBLIC_URL;
  vi.resetModules();
  const { Hono } = await import('hono');
  const client = await import('../src/api/client.ts');
  const app = new Hono();
  app.get('/', (c) =>
    c.json({
      client: client.clientAddress(c),
      host: client.requestHost(c) ?? null,
      proto: client.requestProto(c),
      base: client.requestBase(c),
    }),
  );
  const port = await new Promise<number>((done) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => done(info.port));
  });
  return async (headers = {}) => (await (await fetch(`http://127.0.0.1:${port}/`, { headers })).json()) as Seen;
}

afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
  delete process.env.API_TRUSTED_PROXIES;
});

const FORGED = { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' };

describe('a request as the API believes it', () => {
  it('ignores forwarded headers from a connection that is not a trusted proxy', async () => {
    // This machine is not trusted here: the connection speaks for itself.
    const ask = await echo('10.99.0.0/16');
    const seen = await ask(FORGED);
    expect(seen.client).toBe('127.0.0.1');
    expect(seen.host).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(seen.proto).toBe('http');
    expect(seen.base).toBe(`http://${seen.host}`);
    // Varying the header does not make another client.
    expect((await ask({ 'x-forwarded-for': '198.51.100.1' })).client).toBe('127.0.0.1');
  });

  it('believes a trusted proxy, and takes the nearest address it does not trust as the client', async () => {
    // By default the API trusts this machine only (127.0.0.1, ::1).
    const ask = await echo('127.0.0.1/32,::1/128,10.0.0.0/8');
    const seen = await ask(FORGED);
    expect(seen).toEqual({ client: '203.0.113.7', host: 'evil.example', proto: 'https', base: 'https://evil.example' });
    // Each proxy appends the address it was reached from; one the client wrote itself further left is passed over.
    expect((await ask({ 'x-forwarded-for': '198.51.100.9, 203.0.113.7, 10.1.2.3' })).client).toBe('203.0.113.7');
    // Nothing forwarded: the connection, the request's own Host.
    expect(await ask()).toMatchObject({ client: '127.0.0.1', proto: 'http' });
  });

  it('refuses a malformed list of trusted proxies instead of trusting something else', async () => {
    process.env.API_TRUSTED_PROXIES = '10.0.0.0/';
    vi.resetModules();
    await expect(import('../src/config.ts')).rejects.toThrow(/API_TRUSTED_PROXIES/);
  });
});

describe('attempts counted per key', () => {
  const WINDOW = 60_000;

  it('counts within a window and forgets a key once it has passed', () => {
    const a = new Attempts(WINDOW, 100);
    expect([a.add('k', 0), a.add('k', 10), a.add('k', 20)]).toEqual([1, 2, 3]);
    expect(a.count('k', WINDOW - 1)).toBe(3);
    expect(a.count('k', WINDOW)).toBe(0);
    expect(a.add('k', WINDOW)).toBe(1);
    a.forget('k');
    expect(a.count('k', WINDOW)).toBe(0);
  });

  it('drops keys whose window has passed as new ones arrive, and never holds more than its bound', () => {
    const a = new Attempts(WINDOW, 50);
    for (let i = 0; i < 40; i++) a.add(`old${i}`, 0);
    a.add('new', WINDOW + 1);
    expect(a.size).toBe(1);
    // A flood of keys inside one window: the oldest go first, and the table stays bounded.
    for (let i = 0; i < 10_000; i++) a.add(`flood${i}`, WINDOW + 2);
    expect(a.size).toBeLessThanOrEqual(50);
    expect(a.count('flood9999', WINDOW + 2)).toBe(1);
  });
});
