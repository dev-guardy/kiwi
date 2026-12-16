/**
 * Web addresses: what one is allowed to be, its canonical form, and whether a web source's
 * allow-list covers it. Pure: no network, no database.
 *
 * The canonical form is a page's identity (web_pages.url): the same page reached as
 * `HTTPS://Example.org:443/a?utm_source=x#top` and `https://example.org/a` is one page.
 */
import { oddIPv4, rawHost } from './address.ts';

/** Parameters that only say where a visitor came from; they never change what a page says. */
const TRACKING =
  /^(?:utm_[a-z_]+|gclid|gclsrc|dclid|fbclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|wickedid)$/i;

const DEFAULT_PORT: Record<string, string> = { 'http:': '80', 'https:': '443' };

export type UrlProblem = 'invalid' | 'scheme' | 'credentials' | 'odd_address' | 'port';

/** Parse an address that may be fetched at all, whatever any allow-list says. */
export function parseWebUrl(input: string, base?: string): { ok: true; url: URL } | { ok: false; why: UrlProblem } {
  const text = input.trim();
  if (!text || text.length > 4096 || /[\u0000-\u001f\u007f]/.test(text)) return { ok: false, why: 'invalid' };
  let url: URL;
  try {
    url = new URL(text, base);
  } catch {
    return { ok: false, why: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, why: 'scheme' };
  if (url.username || url.password) return { ok: false, why: 'credentials' };
  // The host as written: a resolved relative link has the base's host, which was checked when the base was.
  const written = /^[a-z][a-z0-9+.-]*:/i.test(text) ? rawHost(text) : undefined;
  if ((written !== undefined && oddIPv4(written)) || oddIPv4(url.hostname)) return { ok: false, why: 'odd_address' };
  return { ok: true, url };
}

/** The canonical form: lower-case scheme and host, no default port, no fragment, no tracking parameters. */
export function canonicalUrl(url: URL): string {
  const u = new URL(url.href);
  u.hash = '';
  u.hostname = u.hostname.replace(/\.$/, '');
  if (DEFAULT_PORT[u.protocol] === u.port) u.port = '';
  const kept = [...u.searchParams].filter(([k]) => !TRACKING.test(k));
  if (kept.length !== [...u.searchParams].length)
    u.search = kept.length ? `?${new URLSearchParams(kept).toString()}` : '';
  if (u.search === '?') u.search = '';
  return u.href;
}

/** An origin as an allow-list holds it: scheme, host, and a port only when it is not the scheme's own. */
export function originOf(url: URL): string {
  const port = url.port && url.port !== DEFAULT_PORT[url.protocol] ? `:${url.port}` : '';
  return `${url.protocol}//${url.hostname.replace(/\.$/, '').toLowerCase()}${port}`;
}

/** The host a politeness limit is kept for: the name, whatever the scheme or port. */
export const hostKey = (url: URL): string => url.hostname.replace(/\.$/, '').toLowerCase();

export interface AllowRules {
  origins: string[];
  path_prefixes: string[];
}

/**
 * Whether an address is inside an allow-list: its origin is listed exactly (a port only when
 * the list names it), and its path starts with one of the prefixes. The path is compared
 * after URL parsing, so `/docs/../admin` is `/admin`.
 */
export function allowedBy(rules: AllowRules, url: URL): boolean {
  if (!rules.origins.includes(originOf(url))) return false;
  const path = url.pathname;
  return rules.path_prefixes.some((p) => path.startsWith(p));
}

export type RuleProblem =
  | {
      field: 'origins';
      why: 'empty' | 'invalid' | 'scheme' | 'credentials' | 'odd_address' | 'path' | 'too_many';
      value?: string;
    }
  | { field: 'path_prefixes'; why: 'invalid' | 'too_many'; value?: string }
  | { field: 'start_urls'; why: 'empty' | UrlProblem | 'outside' | 'too_many'; value?: string };

/** An origin as typed by an administrator, in the form the allow-list keeps. */
export function normaliseOrigin(
  input: string,
): { ok: true; origin: string } | { ok: false; why: Extract<RuleProblem, { field: 'origins' }>['why'] } {
  const p = parseWebUrl(input);
  if (!p.ok) return { ok: false, why: p.why === 'port' ? 'invalid' : p.why };
  // An origin is a scheme and a host: a path, a query or a fragment here is a mistake to point out, not to drop.
  if ((p.url.pathname !== '/' && p.url.pathname !== '') || p.url.search || p.url.hash)
    return { ok: false, why: 'path' };
  return { ok: true, origin: originOf(p.url) };
}

/** A path prefix as typed: begins with "/", no query, no fragment, no "..". */
export function normalisePrefix(input: string): string | undefined {
  const v = input.trim();
  if (!v.startsWith('/') || v.length > 500 || /[?#\s\\]|(?:^|\/)\.\.?(?:\/|$)/.test(v)) return undefined;
  // As URL parsing would write it, so that "/규정/" compares with the encoded path of a link.
  try {
    return new URL(v, 'https://x.invalid').pathname;
  } catch {
    return undefined;
  }
}
