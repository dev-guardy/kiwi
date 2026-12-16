/**
 * The fetcher against a server in this process (web/fetch.ts): what it refuses before it
 * connects, what it refuses on a redirect, the address it connects to, and the limits it
 * stops at. Host names are answered by a stand-in resolver; nothing reaches the internet,
 * and a refused address is never connected to (the stand-in server counts its requests).
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { networkList, type Resolver } from '../src/web/address.ts';
import { type FetchPolicy, FetchRefused, safeFetch } from '../src/web/fetch.ts';

const hits: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
let port = 0;

const server: Server = createServer((req, res) => {
  const path = req.url ?? '/';
  hits.push({ path, headers: req.headers });
  const at = `http://${req.headers.host}`;
  if (path === '/docs/a.html') {
    res.setHeader('set-cookie', 'session=secret');
    return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>A</h1>');
  }
  if (path === '/docs/etag') {
    if (req.headers['if-none-match'] === '"v1"') return void res.writeHead(304).end();
    return void res
      .writeHead(200, { etag: '"v1"', 'last-modified': 'Mon, 01 Dec 2025 00:00:00 GMT', 'content-type': 'text/plain' })
      .end('one');
  }
  if (path.startsWith('/docs/hop/')) {
    const n = Number(path.split('/').pop());
    return void res.writeHead(302, { location: `/docs/hop/${n + 1}` }).end();
  }
  if (path === '/docs/to-private')
    return void res.writeHead(302, { location: `http://evil.test:${port}/docs/a.html` }).end();
  if (path === '/docs/to-metadata')
    return void res.writeHead(301, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
  if (path === '/docs/to-outside') return void res.writeHead(307, { location: `${at}/admin/` }).end();
  if (path === '/docs/to-odd')
    return void res.writeHead(302, { location: `http://2130706433:${port}/docs/a.html` }).end();
  if (path === '/docs/to-file') return void res.writeHead(302, { location: 'file:///etc/passwd' }).end();
  if (path === '/docs/to-self')
    return void res.writeHead(302, { location: `http://rebind.test:${port}/docs/a.html` }).end();
  if (path === '/docs/big')
    return void res
      .writeHead(200, { 'content-type': 'text/plain', 'content-length': String(300_000) })
      .end('x'.repeat(300_000));
  if (path === '/docs/big-chunked') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    let sent = 0;
    const more = () => {
      while (sent < 2_000_000) {
        sent += 16_384;
        if (!res.write('y'.repeat(16_384))) return void res.once('drain', more);
      }
      res.end();
    };
    return void more();
  }
  if (path === '/docs/bomb')
    return void res
      .writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
      .end(gzipSync(Buffer.alloc(20_000_000)));
  if (path === '/docs/gzip')
    return void res
      .writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
      .end(gzipSync(Buffer.from('small and compressed')));
  if (path === '/docs/odd-encoding') return void res.writeHead(200, { 'content-encoding': 'compress' }).end('x');
  if (path === '/docs/slow') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('first');
    return void setTimeout(() => res.end('late'), 3000).unref();
  }
  res.writeHead(404).end('no');
});

/** The stand-in resolver: what each host name answers, and how often it was asked. */
const asked: string[] = [];
let answers: Record<string, string[] | (() => string[])> = {};
const resolver: Resolver = async (host) => {
  asked.push(host);
  const a = answers[host];
  const list = typeof a === 'function' ? a() : (a ?? []);
  if (!list.length) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  return list.map((address) => ({ address, family: address.includes(':') ? (6 as const) : (4 as const) }));
};

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(() => {
  hits.length = 0;
  asked.length = 0;
  answers = { 'docs.test': ['127.0.0.1'], 'evil.test': ['10.0.0.5'], 'meta.test': ['169.254.169.254'] };
});

/** An intranet install that opened this machine's loopback address, and nothing else. */
const intranet = (over: Partial<FetchPolicy> = {}): FetchPolicy => ({
  rules: {
    origins: [
      `http://docs.test:${port}`,
      `http://evil.test:${port}`,
      `http://rebind.test:${port}`,
      `http://127.0.0.1:${port}`,
    ],
    path_prefixes: ['/docs/'],
  },
  resolver,
  opened: networkList(['127.0.0.1/32']),
  maxBytes: 100_000,
  maxRedirects: 5,
  connectMs: 2000,
  totalMs: 2000,
  userAgent: 'KiWiBot/0.1.0',
  ...over,
});
/** The default: nothing private is open. */
const internet = (over: Partial<FetchPolicy> = {}): FetchPolicy => intranet({ opened: undefined, ...over });

async function refusal(url: string, policy: FetchPolicy): Promise<string> {
  try {
    await safeFetch(url, policy);
    return 'fetched';
  } catch (e) {
    if (e instanceof FetchRefused) return e.reason;
    throw e;
  }
}

describe('before connecting', () => {
  it('refuses loopback, private, link-local, shared, multicast and unspecified addresses, and connects to none of them', async () => {
    const rules = (host: string) => ({ origins: [`http://${host}:${port}`, `http://${host}`], path_prefixes: ['/'] });
    const cases: Array<[string, string]> = [
      [`http://127.0.0.1:${port}/docs/a.html`, 'loopback'],
      [`http://[::1]:${port}/docs/a.html`, 'loopback'],
      ['http://10.0.0.5/', 'private'],
      ['http://172.16.3.4/', 'private'],
      ['http://192.168.0.1/', 'private'],
      ['http://100.64.0.1/', 'private'],
      ['http://169.254.169.254/latest/meta-data/', 'link_local'],
      ['http://[fe80::1]/', 'link_local'],
      ['http://[fd00::1]/', 'private'],
      ['http://[::ffff:127.0.0.1]/', 'mapped'],
      ['http://[::ffff:10.0.0.1]/', 'mapped'],
      ['http://224.0.0.1/', 'multicast'],
      ['http://0.0.0.0/', 'unspecified'],
    ];
    for (const [url, reason] of cases) {
      const host = new URL(url).hostname;
      expect(await refusal(url, internet({ rules: rules(host) })), url).toBe(reason);
    }
    expect(hits).toHaveLength(0);
  });

  it('refuses a host name whose DNS answer is private, and one whose answers mix public and private', async () => {
    expect(await refusal(`http://evil.test:${port}/docs/a.html`, internet())).toBe('private');
    expect(
      await refusal(
        `http://meta.test:${port}/docs/a.html`,
        internet({ rules: { origins: [`http://meta.test:${port}`], path_prefixes: ['/'] } }),
      ),
    ).toBe('link_local');
    answers['mixed.test'] = ['93.184.216.34', '127.0.0.1'];
    expect(
      await refusal(
        `http://mixed.test:${port}/docs/a.html`,
        internet({ rules: { origins: [`http://mixed.test:${port}`], path_prefixes: ['/'] } }),
      ),
    ).toBe('loopback');
    expect(
      await refusal(
        `http://nowhere.test:${port}/docs/a.html`,
        internet({ rules: { origins: [`http://nowhere.test:${port}`], path_prefixes: ['/'] } }),
      ),
    ).toBe('dns');
    expect(hits).toHaveLength(0);
  });

  it('refuses odd IPv4 notation, other schemes, credentials, unlisted ports and paths outside the prefixes', async () => {
    const any = { origins: [`http://127.0.0.1:${port}`, 'http://127.0.0.1'], path_prefixes: ['/'] };
    for (const url of [
      `http://2130706433:${port}/`,
      `http://0x7f.0.0.1:${port}/`,
      `http://0177.0.0.1:${port}/`,
      `http://127.1:${port}/`,
    ])
      expect(await refusal(url, intranet({ rules: any })), url).toBe('odd_address');
    expect(await refusal('file:///etc/passwd', intranet())).toBe('scheme');
    expect(await refusal(`ftp://docs.test:${port}/docs/a.html`, intranet())).toBe('scheme');
    expect(await refusal(`http://user:pw@docs.test:${port}/docs/a.html`, intranet())).toBe('credentials');
    expect(
      await refusal(
        'http://docs.test:8081/docs/a.html',
        intranet({ rules: { origins: ['http://docs.test'], path_prefixes: ['/'] } }),
      ),
    ).toBe('port');
    expect(await refusal(`http://docs.test:${port}/admin/`, intranet())).toBe('not_allowed');
    expect(await refusal(`http://other.test:${port}/docs/a.html`, intranet())).toBe('not_allowed');
    expect(hits).toHaveLength(0);
  });
});

describe('connecting', () => {
  it('connects to the checked address, sends no cookie or credentials, and keeps no cookie it was given', async () => {
    const r = await safeFetch(`http://docs.test:${port}/docs/a.html#top`, intranet());
    expect(r).toMatchObject({ status: 200, address: '127.0.0.1', finalUrl: `http://docs.test:${port}/docs/a.html` });
    expect(Buffer.from(r.body).toString()).toBe('<h1>A</h1>');
    // docs.test exists in no real DNS: the request arrived because the socket used the address checked here.
    expect(hits[0]!.headers.host).toBe(`docs.test:${port}`);
    expect(hits[0]!.headers['user-agent']).toBe('KiWiBot/0.1.0');
    for (const h of ['cookie', 'authorization', 'proxy-authorization', 'referer'])
      expect(hits[0]!.headers[h], h).toBeUndefined();
    await safeFetch(`http://docs.test:${port}/docs/a.html`, intranet());
    expect(hits[1]!.headers.cookie).toBeUndefined();
  });

  it('looks a name up once per hop and connects to that answer, whatever a second lookup would say (DNS rebinding)', async () => {
    let calls = 0;
    answers['rebind.test'] = () => (++calls === 1 ? ['127.0.0.1'] : ['10.0.0.5']);
    const r = await safeFetch(`http://rebind.test:${port}/docs/a.html`, intranet());
    expect(r.status).toBe(200);
    expect(asked.filter((h) => h === 'rebind.test')).toHaveLength(1);
    // The next hop is a new address and is checked anew: the second answer is refused before connecting.
    calls = 0;
    hits.length = 0;
    expect(await refusal(`http://docs.test:${port}/docs/to-self`, intranet())).toBe('fetched');
    expect(await refusal(`http://rebind.test:${port}/docs/a.html`, intranet())).toBe('private');
    expect(hits.map((h) => h.path)).toEqual(['/docs/to-self', '/docs/a.html']);
    // A first answer that is refused is never connected to, even if a later one would be allowed.
    calls = 0;
    answers['rebind.test'] = () => (++calls === 1 ? ['10.0.0.5'] : ['127.0.0.1']);
    hits.length = 0;
    expect(await refusal(`http://rebind.test:${port}/docs/a.html`, intranet())).toBe('private');
    expect(hits).toHaveLength(0);
  });

  it('checks every redirect against the allow-list and the address rules, and stops at five', async () => {
    expect(await refusal(`http://docs.test:${port}/docs/to-private`, intranet())).toBe('private');
    expect(await refusal(`http://docs.test:${port}/docs/to-metadata`, intranet())).toBe('redirect_not_allowed');
    expect(
      await refusal(
        `http://docs.test:${port}/docs/to-metadata`,
        intranet({ rules: { origins: [`http://docs.test:${port}`, 'http://169.254.169.254'], path_prefixes: ['/'] } }),
      ),
    ).toBe('link_local');
    expect(await refusal(`http://docs.test:${port}/docs/to-outside`, intranet())).toBe('redirect_not_allowed');
    expect(await refusal(`http://docs.test:${port}/docs/to-odd`, intranet())).toBe('odd_address');
    expect(await refusal(`http://docs.test:${port}/docs/to-file`, intranet())).toBe('scheme');
    expect(hits.every((h) => h.path.startsWith('/docs/to-'))).toBe(true);
    hits.length = 0;
    expect(await refusal(`http://docs.test:${port}/docs/hop/0`, intranet())).toBe('redirects');
    // The first request and five redirects followed; the sixth is not.
    expect(hits).toHaveLength(6);
  });
});

describe('limits', () => {
  it('stops at the byte cap, by Content-Length, while streaming, and after decompression', async () => {
    expect(await refusal(`http://docs.test:${port}/docs/big`, intranet())).toBe('too_large');
    expect(await refusal(`http://docs.test:${port}/docs/big-chunked`, intranet())).toBe('too_large');
    expect(await refusal(`http://docs.test:${port}/docs/bomb`, intranet())).toBe('too_large');
    const small = await safeFetch(`http://docs.test:${port}/docs/gzip`, intranet());
    expect(Buffer.from(small.body).toString()).toBe('small and compressed');
    expect(await refusal(`http://docs.test:${port}/docs/odd-encoding`, intranet())).toBe('encoding');
  });

  it('stops at the time limit', async () => {
    const started = Date.now();
    expect(await refusal(`http://docs.test:${port}/docs/slow`, intranet({ totalMs: 400 }))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('asks again with the validators it was given, and only at the address they came from', async () => {
    const first = await safeFetch(`http://docs.test:${port}/docs/etag`, intranet());
    expect(first).toMatchObject({
      status: 200,
      headers: { etag: '"v1"', lastModified: 'Mon, 01 Dec 2025 00:00:00 GMT' },
    });
    const url = `http://docs.test:${port}/docs/etag`;
    const again = await safeFetch(
      url,
      intranet({ conditional: { url, etag: '"v1"', lastModified: first.headers.lastModified } }),
    );
    expect(again.status).toBe(304);
    expect(again.body.byteLength).toBe(0);
    expect(hits[1]!.headers['if-none-match']).toBe('"v1"');
    expect(hits[1]!.headers['if-modified-since']).toBe('Mon, 01 Dec 2025 00:00:00 GMT');
    await safeFetch(`http://docs.test:${port}/docs/a.html`, intranet({ conditional: { url, etag: '"v1"' } }));
    expect(hits[2]!.headers['if-none-match']).toBeUndefined();
  });
});
