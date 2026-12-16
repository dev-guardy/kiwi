/**
 * One fetch from the web, and nothing it was not allowed to do.
 *
 *   - http and https only; no user name or password in the address; no odd IPv4 notation
 *   - every hop inside the web source's allow-list: origin (scheme, host, a port only when
 *     the list names it) and path prefix; redirects are followed by hand, at most
 *     WEB_MAX_REDIRECTS (5), and each new address is checked again from the start
 *   - the host is resolved here, every answer is checked (address.ts), and the connection
 *     goes to the address that was checked: the socket's lookup is answered with it, so no
 *     second DNS answer can lead somewhere else (DNS rebinding)
 *   - time to connect and time in all are capped; the body is read as a stream and the
 *     reading stops at the byte cap, counted after decompression (a gzip bomb stops there)
 *   - no cookies, no credentials, no Authorization or Referer header, ever; a fresh
 *     connection for every request
 *
 * Nothing here decides what to fetch: callers pass an address their configuration chose
 * (intake.ts), never one a model or a page's text proposed.
 */
import http from 'node:http';
import https from 'node:https';
import type { BlockList } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { type Resolved, type Resolver, resolveHost } from './address.ts';
import { type AllowRules, allowedBy, originOf, parseWebUrl } from './url.ts';

/** Why a fetch was not made, or stopped. Stable machine words; the interface translates them. */
export type FetchReason =
  | 'invalid'
  | 'scheme'
  | 'credentials'
  | 'odd_address'
  | 'port'
  | 'not_allowed'
  | 'redirect_not_allowed'
  | 'redirects'
  | 'dns'
  | 'private'
  | 'loopback'
  | 'link_local'
  | 'reserved'
  | 'mapped'
  | 'multicast'
  | 'unspecified'
  | 'too_large'
  | 'connect_timeout'
  | 'timeout'
  | 'network'
  | 'encoding';

export class FetchRefused extends Error {
  constructor(
    public readonly reason: FetchReason,
    public readonly detail?: string,
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
  }
}

export interface FetchPolicy {
  /** The allow-list every hop has to stay in. */
  rules: AllowRules;
  resolver: Resolver;
  /** Private networks an intranet install opened (WEB_ALLOW_PRIVATE_NETWORKS). */
  opened?: BlockList;
  maxBytes: number;
  maxRedirects: number;
  connectMs: number;
  totalMs: number;
  userAgent: string;
  accept?: string;
  /** Validators from the last fetch, sent only to the address they came from. */
  conditional?: { url: string; etag?: string | null; lastModified?: string | null };
}

export interface Fetched {
  url: string;
  finalUrl: string;
  status: number;
  /** Each address a redirect led to, in order. */
  redirects: string[];
  /** The address connected to for the last hop. */
  address: string;
  headers: {
    etag?: string;
    lastModified?: string;
    contentType?: string;
    contentDisposition?: string;
    retryAfter?: string;
    robotsTag?: string;
  };
  body: Uint8Array;
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);

/** Why an address is outside the allow-list: a port that is not listed is worth saying. */
function outside(rules: AllowRules, url: URL): 'port' | 'not_allowed' {
  const bare = `${url.protocol}//${url.hostname.replace(/\.$/, '').toLowerCase()}`;
  return url.port && rules.origins.includes(bare) && !rules.origins.includes(originOf(url)) ? 'port' : 'not_allowed';
}

export async function safeFetch(input: string, policy: FetchPolicy): Promise<Fetched> {
  const deadline = Date.now() + policy.totalMs;
  const redirects: string[] = [];
  // A redirect's Location is checked as the server wrote it (an odd IPv4 form would be rewritten by parsing), against the address it came from.
  let target = input;
  let base: string | undefined;
  for (let hop = 0; ; hop++) {
    const parsed = parseWebUrl(target, base);
    if (!parsed.ok) throw new FetchRefused(parsed.why, target.slice(0, 300));
    const url = parsed.url;
    url.hash = '';
    if (!allowedBy(policy.rules, url))
      throw new FetchRefused(hop === 0 ? outside(policy.rules, url) : 'redirect_not_allowed', url.href);
    const resolved = await resolveHost(url.hostname, policy.resolver, policy.opened);
    if (!resolved.ok)
      throw new FetchRefused(resolved.why, resolved.address ? `${url.hostname} → ${resolved.address}` : url.hostname);
    const headers: Record<string, string> = {
      'user-agent': policy.userAgent,
      accept: policy.accept ?? 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8',
      'accept-encoding': 'gzip, deflate, br',
    };
    const c = policy.conditional;
    if (c && c.url === url.href) {
      if (c.etag) headers['if-none-match'] = c.etag;
      if (c.lastModified) headers['if-modified-since'] = c.lastModified;
    }
    const res = await requestPinned(url, resolved.address, headers, policy, deadline);
    if (REDIRECT.has(res.status) && res.location !== undefined) {
      res.stream.destroy();
      if (hop >= policy.maxRedirects) throw new FetchRefused('redirects', url.href);
      target = res.location;
      base = url.href;
      redirects.push(URL.canParse(target, base) ? new URL(target, base).href : target.slice(0, 300));
      continue;
    }
    // An answer of 304 or 204 has no body: its stream is closed unread.
    const empty = res.status === 304 || res.status === 204;
    if (empty) res.stream.destroy();
    const body = empty ? new Uint8Array() : await readCapped(res, policy.maxBytes, deadline);
    return {
      url: input,
      finalUrl: url.href,
      status: res.status,
      redirects,
      address: resolved.address.address,
      headers: res.headers,
      body,
    };
  }
}

interface Answer {
  status: number;
  location?: string;
  headers: Fetched['headers'];
  encoding: string;
  length?: number;
  stream: Readable;
}

/** One request to the checked address, with the host's name kept for the Host header and for TLS. */
function requestPinned(
  url: URL,
  pinned: Resolved,
  headers: Record<string, string>,
  policy: FetchPolicy,
  deadline: number,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const client = url.protocol === 'https:' ? https : http;
    const lookup = (_host: string, opts: { all?: boolean } | number | undefined, cb: (...a: unknown[]) => void) => {
      const all = typeof opts === 'object' && opts?.all;
      if (all) cb(null, [{ address: pinned.address, family: pinned.family }]);
      else cb(null, pinned.address, pinned.family);
    };
    const req = client.request({
      protocol: url.protocol,
      hostname,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers,
      agent: false,
      lookup: lookup as never,
      // One address, the checked one: no racing other answers (there are none to race).
      ...({ autoSelectFamily: false } as object),
    });
    const left = deadline - Date.now();
    if (left <= 0) {
      req.destroy();
      return reject(new FetchRefused('timeout', url.href));
    }
    const total = setTimeout(() => req.destroy(new FetchRefused('timeout', url.href)), left);
    total.unref();
    req.on('socket', (socket) => {
      if (!socket.connecting) return;
      const connect = setTimeout(
        () => req.destroy(new FetchRefused('connect_timeout', url.href)),
        Math.min(policy.connectMs, left),
      );
      connect.unref();
      socket.once('connect', () => clearTimeout(connect));
      socket.once('close', () => clearTimeout(connect));
    });
    req.on('error', (e) => {
      clearTimeout(total);
      reject(
        e instanceof FetchRefused ? e : new FetchRefused('network', (e as NodeJS.ErrnoException).code ?? e.message),
      );
    });
    req.on('response', (res) => {
      // From here the body's reader keeps the deadline (readCapped): two timers on one deadline
      // race, and the request's, cutting the body under the reader, read as a broken connection.
      clearTimeout(total);
      res.on('error', () => {});
      const h = res.headers;
      const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.slice(0, 1000);
      const length = Number(h['content-length']);
      resolve({
        status: res.statusCode ?? 0,
        location: one(h.location),
        headers: {
          ...(one(h.etag) ? { etag: one(h.etag) } : {}),
          ...(one(h['last-modified']) ? { lastModified: one(h['last-modified']) } : {}),
          ...(one(h['content-type']) ? { contentType: one(h['content-type']) } : {}),
          ...(one(h['content-disposition']) ? { contentDisposition: one(h['content-disposition']) } : {}),
          ...(one(h['retry-after']) ? { retryAfter: one(h['retry-after']) } : {}),
          ...(one(h['x-robots-tag']) ? { robotsTag: one(h['x-robots-tag']) } : {}),
        },
        encoding: (one(h['content-encoding']) ?? '').trim().toLowerCase(),
        length: Number.isFinite(length) && h['content-length'] !== undefined ? length : undefined,
        stream: res,
      });
    });
    req.end();
  });
}

/** The body, decompressed, stopped the moment it passes the cap or the deadline. */
function readCapped(res: Answer, maxBytes: number, deadline: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const raw = res.stream;
    if (res.length !== undefined && res.length > maxBytes) {
      raw.destroy();
      return reject(new FetchRefused('too_large', `${res.length} > ${maxBytes}`));
    }
    let decoder: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | undefined;
    if (res.encoding === 'gzip' || res.encoding === 'x-gzip') decoder = zlib.createGunzip();
    else if (res.encoding === 'deflate') decoder = zlib.createInflate();
    else if (res.encoding === 'br') decoder = zlib.createBrotliDecompress();
    else if (res.encoding && res.encoding !== 'identity') {
      raw.destroy();
      return reject(new FetchRefused('encoding', res.encoding.slice(0, 40)));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const timer = setTimeout(() => fail(new FetchRefused('timeout')), Math.max(0, deadline - Date.now()));
    timer.unref();
    const fail = (e: FetchRefused) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      raw.destroy();
      decoder?.destroy();
      reject(e);
    };
    const take = (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) return fail(new FetchRefused('too_large', `> ${maxBytes}`));
      chunks.push(chunk);
    };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(new Uint8Array(Buffer.concat(chunks)));
    };
    let rawSize = 0;
    raw.on('data', (chunk: Buffer) => {
      rawSize += chunk.length;
      // Compressed bytes count too: a body that is large before it is unpacked is large.
      if (rawSize > maxBytes) return fail(new FetchRefused('too_large', `> ${maxBytes}`));
      if (decoder) decoder.write(chunk);
      else take(chunk);
    });
    // A body cut off once the time is up was cut off by the time limit, whoever cut it.
    const broken = (why: string) =>
      fail(Date.now() >= deadline ? new FetchRefused('timeout') : new FetchRefused('network', why));
    raw.on('error', () => broken('body'));
    raw.on('aborted', () => broken('aborted'));
    if (decoder) {
      decoder.on('data', take);
      decoder.on('error', () => fail(new FetchRefused('encoding', res.encoding)));
      decoder.on('end', finish);
      raw.on('end', () => decoder!.end());
    } else raw.on('end', finish);
  });
}
