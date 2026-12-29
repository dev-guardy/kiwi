/**
 * Where a request came from and where it was sent, as far as the request can be believed.
 *
 * A proxy in front of the API (the stack's web server) tells who the client is (X-Forwarded-For),
 * which host the browser asked for (X-Forwarded-Host) and whether it came over HTTPS
 * (X-Forwarded-Proto). Anyone can send those headers. They are believed only on a connection
 * from an address in API_TRUSTED_PROXIES (by default this machine); otherwise the connection
 * itself decides: its address, the request's own Host, its own scheme.
 *
 * What depends on it: the limits on sign-in attempts and on guests' AI answers (per client), the
 * origin check on requests that change something (api/app.ts), and the addresses written into
 * sitemaps, exports and the single sign-on return address when PUBLIC_URL is not set.
 */
import { type BlockList, isIP } from 'node:net';
import type { Context } from 'hono';
import { config } from '../config.ts';
import { networkList } from '../web/address.ts';
import { spaceOf, spacePath } from './space-path.ts';

// Built on first use, not when the module loads: config.ts has already refused a malformed list at
// start, and a configuration without the setting (a partial one in a test) trusts no proxy at all.
let trusted: BlockList | undefined;
const trustedProxies = (): BlockList => (trusted ??= networkList(config.trustedProxies ?? [], 'API_TRUSTED_PROXIES'));

/** An IPv4 address as Node gives it on a dual-stack socket (::ffff:10.0.0.1) is that IPv4 address. */
const plain = (address: string | undefined): string | undefined => {
  const a = address?.trim();
  return a?.startsWith('::ffff:') && isIP(a.slice(7)) === 4 ? a.slice(7) : a || undefined;
};

const isTrusted = (address: string | undefined): boolean => {
  const family = address ? isIP(address) : 0;
  return family !== 0 && trustedProxies().check(address!, family === 6 ? 'ipv6' : 'ipv4');
};

/** The address of the connection. None for a request that came over no socket (a test, a call inside the process). */
function peer(c: Context): string | undefined {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return plain(env?.incoming?.socket?.remoteAddress);
}

/** The connection comes from a proxy this API believes. */
export const fromTrustedProxy = (c: Context): boolean => isTrusted(peer(c));

/** The first value of a header a proxy may have written as a list. */
const first = (value: string | undefined): string | undefined => value?.split(',')[0]?.trim() || undefined;

/**
 * Who sent the request. From a trusted proxy: the nearest address in X-Forwarded-For that is not
 * itself a trusted proxy (each proxy appends the address it was reached from). Otherwise the
 * connection's own address. `local` for a request that came over no socket.
 */
export function clientAddress(c: Context): string {
  const direct = peer(c);
  if (!isTrusted(direct)) return direct ?? 'local';
  const chain = (c.req.header('x-forwarded-for') ?? '')
    .split(',')
    .map(plain)
    .filter((a): a is string => !!a && isIP(a) !== 0);
  for (let i = chain.length - 1; i >= 0; i--) if (!isTrusted(chain[i])) return chain[i]!;
  return chain[0] ?? direct!;
}

/** The host the browser asked for, port included. */
export const requestHost = (c: Context): string | undefined =>
  (fromTrustedProxy(c) ? first(c.req.header('x-forwarded-host')) : undefined) ?? first(c.req.header('host'));

/** Whether the browser came over HTTPS. */
export const requestProto = (c: Context): 'https' | 'http' =>
  (fromTrustedProxy(c) ? first(c.req.header('x-forwarded-proto')) : new URL(c.req.url).protocol.replace(':', '')) ===
  'https'
    ? 'https'
    : 'http';

/**
 * Where this server is reached, for the addresses it hands out: PUBLIC_URL when it is set, else the address this request
 * came to; and the space the request was made in, when it was made in one (space-path.ts).
 */
export function requestBase(c: Context): string {
  const space = spaceOf(c);
  const inside = space ? spacePath(space) : '';
  if (config.publicUrl) return `${config.publicUrl.replace(/\/+$/, '')}${inside}`;
  return `${requestProto(c)}://${requestHost(c) ?? `${config.host}:${config.port}`}${inside}`;
}
