/**
 * Which network addresses a fetch may connect to.
 *
 * A web source names hosts, but a host name is only a pointer: its DNS answer can say
 * 127.0.0.1, 10.0.0.5 or 169.254.169.254 (the cloud metadata service), and a fetcher that
 * follows it reaches the inside of the network it runs in (SSRF). So the fetcher resolves
 * the name itself, refuses every answer outside the public internet, and connects to the
 * address it checked (fetch.ts pins it; nothing looks the name up a second time).
 *
 * Refused unless an intranet install lists the network (WEB_ALLOW_PRIVATE_NETWORKS):
 * private (10/8, 172.16/12, 192.168/16), shared (100.64/10, carrier-grade NAT), loopback
 * (127/8, ::1), unique local IPv6 (fc00::/7). Refused always, listed or not: unspecified
 * (0/8, ::), link-local (169.254/16 with the metadata service, fe80::/10), multicast,
 * broadcast, reserved and documentation ranges, and IPv6 that carries an IPv4 address
 * (::ffff:0:0/96 mapped, ::/96 compatible, 64:ff9b::/96 NAT64, 2002::/16 6to4, Teredo).
 *
 * Addresses are also refused when written in a way people do not read as an address:
 * 2130706433, 0x7f.1, 0177.0.0.1, 127.1. WHATWG URL parsing turns these into 127.0.0.1
 * (so the rules above still apply), but they never belong in an allow-list or a link.
 */

import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export type AddressVerdict =
  | { ok: true }
  | { ok: false; why: 'private' | 'loopback' | 'link_local' | 'reserved' | 'mapped' | 'multicast' | 'unspecified' };

type Why = Exclude<AddressVerdict, { ok: true }>['why'];
type Rule = [BlockList, Why];

/**
 * One list per family, and an address is only checked against its own family's lists:
 * BlockList reads ::ffff:0:0/96 as holding every IPv4 address, so mixing the families
 * would refuse the whole IPv4 internet as "mapped".
 */
function rule(why: Why, type: 'ipv4' | 'ipv6', nets: Array<[string, number]>): Rule {
  const b = new BlockList();
  for (const [net, prefix] of nets) b.addSubnet(net, prefix, type);
  return [b, why];
}

/**
 * The rules of each family in the order they are tried; the first that holds decides.
 * `openable`: refused unless an intranet install lists the network. ::1 is looked at before
 * ::/96 (IPv4-compatible), which contains it.
 */
const RULES: Record<'ipv4' | 'ipv6', Array<[BlockList, Why, boolean]>> = {
  ipv4: [
    [...rule('unspecified', 'ipv4', [['0.0.0.0', 8]]), false],
    [...rule('link_local', 'ipv4', [['169.254.0.0', 16]]), false],
    [...rule('multicast', 'ipv4', [['224.0.0.0', 4]]), false],
    [
      ...rule('reserved', 'ipv4', [
        ['192.0.0.0', 24],
        ['192.0.2.0', 24],
        ['198.18.0.0', 15],
        ['198.51.100.0', 24],
        ['203.0.113.0', 24],
        ['240.0.0.0', 4],
      ]),
      false,
    ],
    [...rule('loopback', 'ipv4', [['127.0.0.0', 8]]), true],
    [
      ...rule('private', 'ipv4', [
        ['10.0.0.0', 8],
        ['172.16.0.0', 12],
        ['192.168.0.0', 16],
        ['100.64.0.0', 10],
      ]),
      true,
    ],
  ],
  ipv6: [
    [...rule('unspecified', 'ipv6', [['::', 128]]), false],
    [...rule('loopback', 'ipv6', [['::1', 128]]), true],
    [...rule('link_local', 'ipv6', [['fe80::', 10]]), false],
    [...rule('multicast', 'ipv6', [['ff00::', 8]]), false],
    [
      ...rule('mapped', 'ipv6', [
        ['::ffff:0:0', 96],
        ['::', 96],
        ['64:ff9b::', 96],
        ['64:ff9b:1::', 48],
        ['2002::', 16],
        ['2001::', 32],
      ]),
      false,
    ],
    [
      ...rule('reserved', 'ipv6', [
        ['100::', 64],
        ['2001:db8::', 32],
        ['2001:10::', 28],
        ['2001:20::', 28],
        ['fec0::', 10],
      ]),
      false,
    ],
    [...rule('private', 'ipv6', [['fc00::', 7]]), true],
  ],
};

/** IPv6 outside global unicast (2000::/3) is not on the public internet. */
const GLOBAL6 = rule('reserved', 'ipv6', [['2000::', 3]])[0];

/** Networks a setting lists, as "10.20.0.0/16" or a single address. Malformed entries are an error at start. */
export function networkList(cidrs: readonly string[], setting = 'WEB_ALLOW_PRIVATE_NETWORKS'): BlockList {
  const b = new BlockList();
  for (const raw of cidrs) {
    const [net, bits] = raw.split('/');
    const type = isIP(net ?? '') === 6 ? 'ipv6' : isIP(net ?? '') === 4 ? 'ipv4' : null;
    const prefix = bits === undefined ? (type === 'ipv6' ? 128 : 32) : /^\d{1,3}$/.test(bits) ? Number(bits) : NaN;
    if (!type || !Number.isInteger(prefix) || prefix < 0 || prefix > (type === 'ipv6' ? 128 : 32))
      throw new Error(`${setting}: not a network: ${raw}`);
    b.addSubnet(net!, prefix, type);
  }
  return b;
}

/** Whether a fetch may connect to this address (an IP literal, as DNS or a URL gives it). */
export function checkAddress(address: string, opened?: BlockList): AddressVerdict {
  const family = isIP(address);
  if (!family) return { ok: false, why: 'reserved' };
  const type = family === 6 ? 'ipv6' : 'ipv4';
  for (const [b, why, openable] of RULES[type])
    if (b.check(address, type)) return openable && opened?.check(address, type) ? { ok: true } : { ok: false, why };
  if (type === 'ipv6' && !GLOBAL6.check(address, 'ipv6')) return { ok: false, why: 'reserved' };
  return { ok: true };
}

/**
 * Whether a host as written is an IPv4 address in a form other than four plain decimal
 * numbers: one number (2130706433), hexadecimal (0x7f.0.0.1), octal (0177.0.0.1), or fewer
 * than four parts (127.1). Such a host is refused before anything else.
 */
export function oddIPv4(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  const parts = h.split('.');
  if (!parts.every((p) => /^(?:0x[0-9a-f]*|\d+)$/.test(p))) return false;
  // Every part a number: a host name cannot be all numbers, so this is an address. Only the plain form passes.
  return !(parts.length === 4 && parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255));
}

/** The host exactly as written in an address, before any URL parser rewrote it. */
export function rawHost(url: string): string | undefined {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#\\]*@)?(\[[^\]]*\]|[^:/?#\\]*)/i.exec(url.trim());
  return m?.[1];
}

export interface Resolved {
  address: string;
  family: 4 | 6;
}
export type Resolver = (host: string) => Promise<Resolved[]>;

/** The system resolver, every answer, in its own order. */
export const systemResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => ({
    address: a.address,
    family: a.family === 6 ? 6 : 4,
  }));

export type ResolveResult = { ok: true; address: Resolved } | { ok: false; why: 'dns' | Why; address?: string };

/**
 * The address to connect to for a host: looked up once, and refused when any answer is not
 * allowed (a name that answers both a public and a private address is a trap, not a mirror).
 */
export async function resolveHost(host: string, resolver: Resolver, opened?: BlockList): Promise<ResolveResult> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) {
    const v = checkAddress(bare, opened);
    return v.ok
      ? { ok: true, address: { address: bare, family: isIP(bare) === 6 ? 6 : 4 } }
      : { ok: false, why: v.why, address: bare };
  }
  let answers: Resolved[];
  try {
    answers = await resolver(host);
  } catch {
    return { ok: false, why: 'dns' };
  }
  if (!answers.length) return { ok: false, why: 'dns' };
  for (const a of answers) {
    const v = checkAddress(a.address, opened);
    if (!v.ok) return { ok: false, why: v.why, address: a.address };
  }
  return { ok: true, address: answers[0]! };
}
