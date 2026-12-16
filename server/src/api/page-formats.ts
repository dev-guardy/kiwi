/**
 * A page as Markdown or as JSON, at an address of its own:
 *
 *   /a/<id>.md        the page as one Markdown file (page-record.ts, pageMarkdown)
 *   /a/<id>.json      the same page as data (PageRecord)
 *   /w/<name>.md      the page of that name: sent on to /a/<id>.md
 *   /a/<id>-<title>   the page's own address, asked for with `Accept: text/markdown`
 *
 * The id is the page's identity; the title is left out of these addresses because a page can
 * be renamed and its id cannot. Who asks decides what they get, exactly as for the API: a
 * guest gets a page open to everyone, a signed-in reader (session cookie or bearer token) a
 * page written only from documents they may read, and a page they may not read is answered
 * exactly like one that does not exist.
 */
import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { used } from '../usage.ts';
import { normName } from '../util/text.ts';
import type { Env } from './context.ts';
import { pageFor, pageMarkdown, pageRecord } from './page-record.ts';
import { baseUrl, idOfRef } from './seo.ts';
import { resolveNames } from './views.ts';

/** What was asked for at a page address: a file format named by the address, or Markdown asked for by the Accept header. */
export function formatWanted(path: string, accept: string | undefined): 'md' | 'json' | undefined {
  if (/^\/[aw]\/[^/]+\.md$/.test(path)) return 'md';
  if (/^\/a\/[^/]+\.json$/.test(path)) return 'json';
  if (/^\/a\/[^/.]+$/.test(path) && prefersMarkdown(accept)) return 'md';
  return undefined;
}

/** Whether an Accept header ranks text/markdown above HTML (a browser's never does). */
export function prefersMarkdown(accept: string | undefined): boolean {
  if (!accept) return false;
  const q = (type: string) => {
    for (const part of accept.split(',')) {
      const [name, ...params] = part.trim().split(';');
      if (name?.trim().toLowerCase() !== type) continue;
      const weight = params.map((p) => /^\s*q\s*=\s*([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return weight === undefined ? 1 : Number(weight);
    }
    return 0;
  };
  const markdown = q('text/markdown');
  return markdown > 0 && markdown > q('text/html');
}

const notThere = (c: Context) => c.text('Not found\n', 404, { 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' });

/** Answers a page address with Markdown or JSON; the caller has made sure one was asked for. */
export async function pageData(c: Context<Env>): Promise<Response> {
  const viewer = c.get('viewer');
  const path = decodeURIComponent(c.req.path);
  const format = formatWanted(path, c.req.header('accept'))!;
  const base = baseUrl(c);
  // Cached by the browser but asked about every time, like the page itself; never shared between readers who are not guests.
  const caching = viewer.guest ? 'no-cache' : 'private, no-cache';

  if (path.startsWith('/w/')) {
    const name = path.slice('/w/'.length, -'.md'.length);
    const hit = (await resolveNames(viewer, [name])).get(normName(name));
    // A name may come to mean another page: sent on for now, not for good.
    return hit ? c.body(null, 302, { location: `/a/${hit.id}.md`, 'cache-control': caching }) : notThere(c);
  }

  const id = idOfRef(path.slice('/a/'.length).replace(/\.(?:md|json)$/, ''));
  const page = await pageFor(viewer, id);
  if (!page) return notThere(c);
  const named = /\.(md|json)$/.exec(path)?.[1];
  // The address of the file is /a/<id>.<format>: a title in it, a lesser version of the page or a merged one is sent on.
  if (named && path !== `/a/${page.id}.${named}`)
    return c.body(null, page.id === id ? 301 : 302, { location: `/a/${page.id}.${named}`, 'cache-control': caching });
  if (!named && page.id !== id)
    return c.body(null, 302, { location: `/a/${page.id}.md`, 'cache-control': caching, vary: 'Accept' });
  const record = await pageRecord(viewer, page.id, base);
  if (!record) return notThere(c);
  used('article', record.id, 'agent');

  const body = format === 'md' ? pageMarkdown(record) : `${JSON.stringify(record, null, 2)}\n`;
  const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`;
  const headers: Record<string, string> = {
    'content-type': format === 'md' ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': caching,
    etag,
    // The HTML page is the one search engines should keep; this is the same page in another form.
    link: `<${record.url}>; rel="canonical"`,
    ...(named ? {} : { vary: 'Accept' }),
    'x-content-type-options': 'nosniff',
  };
  if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
  return c.body(body, 200, headers);
}
