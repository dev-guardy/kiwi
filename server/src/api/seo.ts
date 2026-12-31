/**
 * Pages as real HTML: what a search engine, a link preview or a reader without scripts gets.
 *
 * The web app is a single page that draws itself in the browser. For the addresses people
 * share and engines index (the home page, an article, a document, the document list) this
 * module answers with the same app shell, filled in: a title, a description, a canonical
 * address, Open Graph and schema.org data in the head, and the page's own text in the body.
 * The app starts on top of it and takes over (web/src/handover.ts). Everyone gets the same
 * HTML; nothing depends on who is asking or on what browser they claim to be.
 *
 * Only what a guest may read is ever written into a page, a sitemap or a title, whoever
 * asks: a signed-in reader gets the rest from the app, through the API, as before. A page a
 * guest may not read answers exactly like one that does not exist.
 *
 * The shell is the web server's index.html, fetched from WEB_SHELL_URL and kept for a
 * minute, so the API never needs the web build on its own disk and a new web release is
 * picked up without restarting anything. The web server sends page addresses here and falls
 * back to the bare app if this does not answer (docker/web/default.conf.template).
 */

import { createHash } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { fullest, guestViewer, SHOWN, type Viewer } from '../auth/acl.ts';
import { SESSION_COOKIE, viewerFromToken } from '../auth/session.ts';
import { stripMarks } from '../compile/markup.ts';
import { headingText, sectionKey } from '../compile/section-locks.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { defaultLocale, type Translate, translator } from '../i18n/index.ts';
import { statusOf } from '../knowledge/status.ts';
import { articleImage, type CardWords, siteImage, threadImage } from '../og/pages.ts';
import { CARD } from '../og/size.ts';
import { PICTURE, picturesIn } from '../parse/cell-pictures.ts';
import { HOT_SQL } from '../social/votes.ts';
import { type Aside, aside, codeOf } from '../util/code.ts';
import { esc } from '../util/html.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import {
  type ArticleHeadView,
  articleHeadHtml,
  articleKindWord,
  documentHtml,
  FORM_WORD,
  headerHtml,
  homeHtml,
  infoboxHtml,
  localDay,
  notFoundHtml,
  pageKindWord,
  postHeadHtml,
  sourceHtml,
  sourceKindWord,
  wikiFrontHtml,
} from './app-markup.ts';
import { requestBase } from './client.ts';
import { popularPages } from './popular.ts';
import { quotedHtml } from './quoted.ts';
import { codeHtml, keepTogether } from './typeset.ts';
import {
  homeEvents,
  latestChanges,
  loadArticle,
  loadDocument,
  readableCollections,
  resolveNames,
  shortTitle,
  successorOf,
  visible,
  wikiOverview,
} from './views.ts';
import { wikiFront } from './wiki.ts';

export const SITE_NAME = 'KiWi';
/** The sitemap protocol's limit for one file. */
export const SITEMAP_URLS = 50_000;
/** Search engines cut a description at about this many characters. */
const DESCRIPTION_CHARS = 160;
const SHELL_TTL_MS = 60_000;
/** After the web server failed to give the shell, how long the old one serves before asking again. */
const SHELL_RETRY_MS = 5_000;
/** What the app's home page asks for: this many of the most read pages (web/src/pages/Home.tsx; its changes are views.ts homeEvents). */
const HOME_POPULAR = 8;
const SITEMAP_TTL_MS = 600_000;

/** Whether engines may index anything: guests must be able to read, and the operator must not have said no. */
export const indexable = (): boolean => config.guestAccess && config.indexing !== 'off';

/* ───────────────────────── addresses ───────────────────────── */

import { served } from './kept.ts';
import { articlePath, idOfRef, postPath, slugOf, threadPath } from './paths.ts';

export { articlePath, idOfRef, postPath, slugOf, threadPath };

/** The address this server is reached at, without a trailing slash: PUBLIC_URL, or what the request came to. */
export const baseUrl = (c: Context): string => requestBase(c);

/* ───────────────────────── text to HTML ───────────────────────── */

export { esc };

/** A page's markup as plain words: no citation marks, no embeds, links as their text. */
export function plain(markup: string): string {
  const code = aside(markup);
  const words = stripMarks(code.text)
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_m, target: string, display?: string) =>
      (display ?? target).trim(),
    )
    .replace(/\*\*([^*]+)\*\*/g, '$1');
  return code.back(words, (c) => codeOf(c).code);
}

/** One or two sentences for a description or a preview card. */
export function describe(text: string, max = DESCRIPTION_CHARS): string {
  const flat = plain(text)
    .replace(/^#+\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if ([...flat].length <= max) return flat;
  const cut = [...flat].slice(0, max - 1).join('');
  // Whole sentences where they fill most of it: a snippet that ends at a stop reads as written, not as cut off.
  const stop = Math.max(...['. ', '? ', '! ', '다. ', '요. '].map((s) => cut.lastIndexOf(s)));
  if (stop > max * 0.5) return cut.slice(0, cut.indexOf(' ', stop)).trim();
  // Else at a word where there is one near the end; Korean without spaces is cut where it is.
  const space = cut.lastIndexOf(' ');
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

/** How the server page draws citation marks: each passage's number, and where it is read. */
export interface CiteMarks {
  number: (id: string) => number | undefined;
  href: (id: string) => string | undefined;
  label: (n: number) => string;
  /** A passage no longer in its source's current version: drawn apart, as the app draws it. */
  old?: (id: string) => boolean;
  /** The cited passage that holds a picture a table cell shows (parse/cell-pictures.ts). */
  picture?: (digits: string) => string | undefined;
  /** A passage shown whole, drawn (quoted.ts); without it the passage is left out. */
  quote?: (id: string) => string;
}

/** A line that is a passage shown whole, and the mark it goes through the page's markup as. */
const QUOTE_LINE = /^[ \t]*(?:[-*+][ \t]+)?\{\{원문:([a-z0-9_]+)\}\}[ \t]*$/gm;
const QUOTE_AT = /^\uE002([a-z0-9_]+)$/;

/**
 * The columns of a table that held nothing but marks ("근거"), once the marks went up to its head: an empty column under
 * a heading reads as something missing. Lines are the head, the rule and the rows.
 */
function withoutMarkColumns(table: string[], rows: readonly string[]): string[] {
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|');
  const before = rows.map(cells);
  const width = cells(table[1]!).length;
  if (![table[0]!, ...rows].every((r) => cells(r).length === width)) return table;
  const only = (c: string) => c.includes('[@') && !c.replace(/\[@[a-z0-9_]+\]/g, '').trim();
  const gone = Array.from({ length: width }, (_, c) => before.every((r) => only(r[c]!)));
  if (!gone.includes(true) || !gone.includes(false)) return table;
  return table.map(
    (row) =>
      `|${cells(row)
        .filter((_, c) => !gone[c])
        .join('|')}|`,
  );
}

/**
 * A table whose rows all rest on exactly the same sources, and each on them alone, carries the marks once, at the end
 * of its head (web ArticleBody.tsx, collapseTableCitations; keep the two in step).
 */
export function collapseTableCitations(text: string): string {
  if (!text.includes('|')) return text;
  const lines = text.split('\n');
  const idsOf = (row: string) => [...row.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => m[1]!);
  const rule = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i]!.trimStart().startsWith('|') || !rule.test(lines[i + 1]!) || !lines[i + 1]!.includes('|')) continue;
    let end = i + 2;
    while (end < lines.length && lines[end]!.trimStart().startsWith('|')) end++;
    const body = lines.slice(i + 2, end);
    const keys = body.map((r) => [...new Set(idsOf(r))].sort().join(' '));
    if (body.length >= 2 && keys[0] && keys.every((k) => k === keys[0]) && idsOf(lines[i]!).length === 0) {
      const run = [...new Set(body.flatMap(idsOf))].map((id) => `[@${id}]`).join('');
      const kept = withoutMarkColumns(lines.slice(i, end), body);
      for (const [k, row] of kept.entries()) lines[i + k] = k < 2 ? row : row.replace(/[ \t]*\[@[a-z0-9_]+\]/g, '');
      lines[i] = lines[i]!.replace(/\s*\|\s*$/, () => ` ${run} |`);
    }
    i = end - 1;
  }
  return lines.join('\n');
}

/**
 * Marks placed as the app places them (web ArticleBody.tsx, toMarkdown and
 * collapseRepeatedCitations; keep the two in step): a mark written before a full stop or comma
 * goes behind it, sentences in a row that rest on the same sources carry it once, after the last,
 * marks side by side go in the order of their numbers, and a mark hugs the word before it.
 * Table rows are left alone.
 */
function placeMarks(text: string, number: CiteMarks['number']): string {
  return text
    .replace(
      /((?:[ \t]*\[@[a-z0-9_]+\])+)[ \t]*([.,])(?=\s|$|\|)/gm,
      (_m, cites: string, stop: string) => `${stop}${cites.replace(/[ \t]+/g, '')}`,
    )
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('|')) return line;
      const parts = line.split(/((?:\[@[a-z0-9_]+\])+)/);
      const key = (run: string) =>
        [...run.matchAll(/\[@([a-z0-9_]+)\]/g)]
          .map((m) => m[1])
          .sort()
          .join(' ');
      for (let i = 1; i + 2 < parts.length; i += 2) if (key(parts[i]!) === key(parts[i + 2]!)) parts[i] = '';
      return parts.join('');
    })
    .join('\n')
    .replace(/(?:\[@[a-z0-9_]+\]){2,}/g, (run) => {
      const n = (mark: string) => number(mark.slice(2, -1)) ?? Infinity;
      return run
        .match(/\[@[a-z0-9_]+\]/g)!
        .sort((a, b) => n(a) - n(b))
        .join('');
    })
    .replace(/([^\s|])(?<!^[ \t]*(?:\d{1,3}[.)]|[-*+>#]+))[ \t]+(?=\[@[a-z0-9_]+\])/gm, '$1');
}

/** A run of marks as raised numerals, a comma between two (¹,²), tied to the word before by a word joiner. */
function citeRun(run: string, cites: CiteMarks): string {
  const drawn = [...run.matchAll(/\[@([a-z0-9_]+)\]/g)].flatMap((m) => {
    const n = cites.number(m[1]!);
    if (!n) return [];
    const href = cites.href(m[1]!);
    const cls = cites.old?.(m[1]!) ? 'cite old' : 'cite';
    return [
      href
        ? `<a class="${cls}" href="${esc(href)}" aria-label="${esc(cites.label(n))}">${n}</a>`
        : `<span class="${cls}">${n}</span>`,
    ];
  });
  return drawn.length ? `\u2060${drawn.join('<span class="cite-sep" aria-hidden="true">,</span>\u2060')}` : '';
}

/** Marks that close or open words around an address and are in none. */
const BESIDE = /[“”‘’「」『』《》〈〉【】、。]/;
/** A host with a word of another script straight after it: "example.org에서". */
const HOST = /^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?=[^\x00-\x7F])/i;
/** An address typed in a line, up to the next space or what no address holds. */
const ADDRESS = /(?<![\w./@:-])(?:https?:\/\/[^\s<>|\uE000-\uF8FF]+|www\.(?=[a-z0-9])[^\s<>|\uE000-\uF8FF]+)/gi;

/** How much of a run without a space is the address it begins with, as the app cuts it (web/src/as-meant.ts, addressIn). Pure. */
export function addressIn(run: string): string {
  let end = run.length;
  let open = 0;
  for (let i = 0; i < run.length; i++) {
    const c = run[i]!;
    if (c === '(') open++;
    else if (c === ')' && --open < 0) end = i;
    else if (BESIDE.test(c)) end = i;
    if (end < run.length) break;
  }
  const host = HOST.exec(run.slice(0, end))?.[0];
  return run.slice(0, host ? host.length : end).replace(/[?!.,:;*_~'"]+$/, '');
}

/** A line of markup as HTML. With `cites`, citation marks are drawn; without, they are left out. */
const inline = (text: string, cites?: CiteMarks, code?: Aside): string => {
  // Runs of marks are held aside while the words are escaped, then drawn in their place.
  const runs: string[] = [];
  const held = (cites ? placeMarks(text, cites.number) : text).replace(/(?:\[@[a-z0-9_]+\])+/g, (run) =>
    cites ? `\uE000${runs.push(run) - 1}\uE001` : '',
  );
  // A picture of a table cell, from the cited passage that holds it, drawn as the app draws it (SegText.tsx, CellPicture).
  const pictures: string[] = [];
  const shown = held.replace(PICTURE, (_m, digits: string) => {
    const segment = cites?.picture?.(digits.toLowerCase());
    if (!segment) return '';
    const src = `/api/media/${segment}/${digits.toLowerCase()}`;
    return `\uE002${pictures.push(`<img class="cell-picture" src="${src}" alt="" loading="lazy" decoding="async">`) - 1}\uE003`;
  });
  // An address in the words is a link, as the app makes it.
  const links: string[] = [];
  const linked = shown.replace(/\{\{[^{}]*\}\}/g, '').replace(ADDRESS, (run) => {
    const url = addressIn(run);
    const [host = ''] = url.replace(/^https?:\/\//i, '').split(/[/?#]/);
    if (!/[^.]\.[^.]/.test(host)) return run;
    const href = /^www\./i.test(url) ? `http://${url}` : url;
    const link = `<a href="${esc(href)}" target="_blank" rel="noreferrer noopener">${esc(url)}</a>`;
    return `\uE004${links.push(link) - 1}\uE005${run.slice(url.length)}`;
  });
  const html = esc(linked)
    .replace(
      /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g,
      (_m, target: string, display?: string) =>
        `<a href="/w/${encodeURIComponent(target.trim().replace(/&amp;/g, '&'))}">${(display ?? target).trim()}</a>`,
    )
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    // A line break in a table's cell (web/src/as-meant.ts).
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
    .replace(/\uE000(\d+)\uE001/g, (_m, i: string) => citeRun(runs[Number(i)]!, cites!))
    .replace(/\uE002(\d+)\uE003/g, (_m, i: string) => pictures[Number(i)]!)
    .replace(/\uE004(\d+)\uE005/g, (_m, i: string) => links[Number(i)]!)
    // A mark written as itself ("\\*"), as Markdown reads it.
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '')
    .trim();
  const set = keepTogether(html);
  return code ? code.back(set, codeHtml) : set;
};

/**
 * A page body as plain HTML: headings, paragraphs, lists and tables, in reading order. The
 * app draws the real thing (citations, figures, amendment marks); this is the text of it.
 * Body headings start at h2, under the page's own h1; a body that opens by repeating that
 * title (`under`) does not say it twice.
 */
export interface OutlineItem {
  id: string;
  text: string;
  depth: number;
  number: string;
}

/**
 * A page's headings as the app finds and numbers them (web: components/Outline.tsx, outlineOf): the shallowest level
 * first, never a level skipped, each with the anchor its section has. Pure.
 */
export function outlineItems(markup: string): OutlineItem[] {
  const found: Array<{ level: number; text: string }> = [];
  let fence = '';
  for (const line of markup.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) {
      if (!fence) fence = f;
      else if (f[0] === fence[0] && f.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    const m = /^ {0,3}(#{2,4})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    const text = m ? headingText(m[2]!) : '';
    if (m && text) found.push({ level: m[1]!.length, text });
  }
  if (found.length === 0) return [];
  const top = Math.min(...found.map((h) => h.level));
  const counters: number[] = [];
  const used = new Set<string>();
  return found.map((h, i) => {
    const depth = Math.min(h.level - top + 1, counters.length + 1);
    counters.length = depth;
    counters[depth - 1] = (counters[depth - 1] ?? 0) + 1;
    const named = sectionKey(h.text);
    const base = named === 'h-' ? `h-${i + 1}` : named;
    let id = base;
    for (let k = 2; used.has(id); k++) id = `${base}-${k}`;
    used.add(id);
    return { id, text: h.text, depth, number: counters.join('.') };
  });
}

/**
 * "목차" at the start of a page of the wiki, as the app draws it (web: components/Outline.tsx, ContentsBox): every
 * section numbered and nested. A reader who folded it away has it folded before the first paint (public/boot.js sets
 * data-toc on the root; styles.css folds the server's box by it), so it does not open and then close.
 */
export function contentsBoxHtml(t: Translate, items: readonly OutlineItem[]): string {
  type Node = { item: OutlineItem; children: Node[] };
  const roots: Node[] = [];
  const open: Node[] = [];
  for (const item of items) {
    const node: Node = { item, children: [] };
    open.length = item.depth - 1;
    (open.at(-1)?.children ?? roots).push(node);
    open.push(node);
  }
  const list = (nodes: Node[]): string =>
    `<ol>${nodes
      .map(
        (n) =>
          `<li><a href="#${esc(n.item.id)}"><span class="toc-num">${esc(n.item.number)}.</span><span class="toc-text">${keepTogether(esc(n.item.text))}</span></a>${n.children.length ? list(n.children) : ''}</li>`,
      )
      .join('')}</ol>`;
  return `<nav class="toc-box" id="toc" aria-labelledby="toc-title"><div class="toc-box-head"><h2 id="toc-title">${esc(t('page.article.toc'))}</h2><button type="button" class="toc-box-toggle" aria-expanded="true" aria-controls="toc-list"><span data-when="open">${esc(t('page.article.toc.fold'))}</span><span data-when="closed">${esc(t('page.article.toc.unfold'))}</span>${CHEVRON_13}</button></div><div class="toc-box-body" id="toc-list"><div class="toc-box-in">${list(roots)}</div></div></nav>`;
}

/** The page's contents in the rail beside it, as the app draws them (web: components/Outline.tsx, OutlineLinks). */
export function railContentsHtml(t: Translate, items: readonly OutlineItem[]): string {
  return `<div class="rail-contents"><h2>${esc(t('page.article.toc'))}</h2><ul class="outline-links">${items
    .map(
      (h) =>
        `<li class="d${Math.min(h.depth, 3)}"><a href="#${esc(h.id)}"><span class="toc-num">${esc(h.number)}.</span><span class="toc-text">${keepTogether(esc(h.text))}</span></a></li>`,
    )
    .join('')}</ul></div>`;
}

/** The small chevron of a fold, as the app draws it (web: components/icons.tsx, Chevron at 13). */
const CHEVRON_13 =
  '<svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"></path></svg>';

export function bodyHtml(written: string, under = '', cites?: CiteMarks, numbered = false): string {
  const code = aside(written);
  const markup = code.text;
  const out: string[] = [];
  // A page of the wiki numbers its sections as an encyclopedia does ("2.1. 제목"), the way the app sets them
  // (web: components/Outline.tsx numberHeadings, ArticleBody.tsx Section), so nothing moves when the app takes over.
  const levels = numbered
    ? stripMarks(markup)
        .split('\n')
        .map((l) => /^(#{2,5})\s+\S/.exec(l.trim())?.[1]?.length)
        .filter((n): n is number => !!n)
    : [];
  const top = levels.length ? Math.min(...levels) : 0;
  const counters: number[] = [];
  const used = new Set<string>();
  let headings = 0;
  let list: 'ul' | 'ol' | null = null;
  let table: Array<Array<{ html: string; cite: boolean }>> | null = null;
  /** Whether the line of dashes of the table being read has passed. */
  let ruled = false;
  let para: string[] = [];
  let quote: string[] = [];
  const closePara = () => {
    if (para.length) out.push(`<p>${para.join(' ')}</p>`);
    para = [];
  };
  const closeQuote = () => {
    if (quote.length) out.push(`<blockquote><p>${quote.join(' ')}</p></blockquote>`);
    quote = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const closeTable = () => {
    ruled = false;
    if (!table) return;
    // A column that held only citation marks has no words left in it when marks are not drawn.
    const kept = table[0]!
      .map((_h, col) => col)
      .filter((col) => cites || table!.slice(1).some((row) => row[col]?.html));
    if (!kept.length) {
      table = null;
      return;
    }
    const [head, ...rows] = table.map((row) => kept.map((col) => row[col] ?? { html: '', cite: false }));
    // A cell of marks alone is set as the app sets it (cite-cell).
    const td = (c: { html: string; cite: boolean }) =>
      c.cite ? `<td class="cite-cell">${c.html}</td>` : `<td>${c.html}</td>`;
    out.push(
      `<table><thead><tr>${head!.map((c) => `<th>${c.html}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(td).join('')}</tr>`).join('')}</tbody></table>`,
    );
    table = null;
  };
  const close = () => {
    closePara();
    closeList();
    closeTable();
    closeQuote();
  };
  const quoting = cites?.quote ? markup.replace(QUOTE_LINE, '\uE002$1') : markup;
  for (const raw of collapseTableCitations(stripMarks(quoting)).split('\n')) {
    const line = raw.trim();
    const whole = QUOTE_AT.exec(line)?.[1];
    if (whole) {
      close();
      out.push(cites!.quote!(whole));
      continue;
    }
    const heading = /^(#{2,5})\s+(.*)$/.exec(line);
    const item = /^(?:([-*+])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    const quoted = /^>\s?(.*)$/.exec(line);
    if (!quoted) closeQuote();
    if (!line) close();
    else if (code.block(line)) {
      close();
      out.push(code.back(line, codeHtml));
    } else if (quoted) {
      closePara();
      closeList();
      closeTable();
      const text = inline(quoted[1]!, cites, code);
      if (text) quote.push(text);
    } else if (heading) {
      close();
      const text = inline(heading[2]!, undefined, code);
      const level = heading[1]!.length;
      if (text && !(out.length === 0 && normName(heading[2]!) === normName(under))) {
        if (numbered && top) {
          const depth = Math.min(level - top + 1, counters.length + 1);
          counters.length = depth;
          counters[depth - 1] = (counters[depth - 1] ?? 0) + 1;
          // The anchor as the app and the box of contents give it: from the heading's words as a reader sees them.
          const words = headingText(code.back(heading[2]!));
          const base = sectionKey(words);
          headings++;
          let id = base === 'h-' ? `h-${headings}` : base;
          for (let k = 2; used.has(id); k++) id = `${base}-${k}`;
          used.add(id);
          out.push(
            `<h${level} id="${esc(id)}" class="sect-head"><span class="sect-title"><span class="sect-num">${counters.join('.')}.</span> <span class="sect-text">${esc(words)}</span></span></h${level}>`,
          );
        } else out.push(`<h${level}>${text}</h${level}>`);
      }
    } else if (line.startsWith('|') && line.endsWith('|')) {
      closePara();
      closeList();
      // The line of dashes under a table's head row carries no words. A head of blank cells has no dash in it, and a row
      // of dashes further down is a row.
      if ((table?.length ?? 0) <= 1 && !ruled && /^\|[\s:|-]*-[\s:|-]*\|$/.test(line)) {
        ruled = true;
        continue;
      }
      table ??= [];
      table.push(
        line
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((cell) => ({
            html: inline(cell, cites, code),
            cite: !!cites && /^\s*(?:\[@[a-z0-9_]+\]\s*)+$/.test(cell),
          })),
      );
    } else if (item) {
      closePara();
      closeTable();
      const kind = item[1] ? 'ul' : 'ol';
      // Something to be ticked off: "- [ ] 별지 서식을 붙였다".
      const task = /^\[([ xX])\]\s+(.*)$/.exec(item[3]!);
      if (list !== kind) {
        closeList();
        out.push(task ? `<${kind} class="contains-task-list">` : `<${kind}>`);
        list = kind;
      }
      const text = inline(task ? task[2]! : item[3]!, cites, code);
      const box = task ? `<input type="checkbox" disabled=""${task[1] === ' ' ? '' : ' checked=""'}> ` : '';
      if (text) out.push(task ? `<li class="task-list-item">${box}${text}</li>` : `<li>${text}</li>`);
    } else {
      closeList();
      closeTable();
      const text = inline(line, cites, code);
      if (text) para.push(text);
    }
  }
  close();
  return out.join('\n');
}

/* ───────────────────────── the shell ───────────────────────── */

export interface PageModel {
  status: 200 | 404;
  /** The whole <title>. */
  title: string;
  description?: string;
  /** Path of the address engines should keep for this page. */
  canonical?: string;
  /** false: this page is not for a search engine (a history, a search result, a console). */
  index: boolean;
  /** 'article' for a page of the wiki; a list or the home page is a 'website'. */
  kind?: 'article' | 'website';
  modified?: Date;
  published?: Date;
  /** schema.org objects, written as JSON-LD. */
  data?: Array<Record<string, unknown>>;
  /** Its card where a link to it is shared (og/pages.ts): a path; the site's card when it has none of its own. */
  image?: string;
  /** The same page in other forms (its Markdown, its data), as <link rel="alternate">. Paths. */
  alternates?: Array<{ type: string; path: string }>;
  /** The address also answers in another form when asked by its Accept header (page-formats.ts). */
  negotiated?: boolean;
  /** The page's own text, as HTML. Shown until the app has drawn the same page. */
  body?: string;
  /**
   * 'app': the body is written in the app's own elements and class names (api/app-markup.ts)
   * and laid out by the app's style sheet. Otherwise it is running text, set as an article is.
   */
  shape?: 'text' | 'app';
  /** What the app reads first on this page (readsFor), asked for with the page: <link rel="preload" as="fetch">. */
  reads?: string[];
  /** The app's page that draws it (pageModuleFor): its style sheets and code are named in the page's head. */
  module?: string | null;
  /** Whether the reader came signed in (a session cookie): the bar's own controls are then left to the app. */
  signedIn?: boolean;
}

/** The threads a board asks for at an address, in its order (web/src/routes.tsx, threadsRead): the same spelling. */
function threadsRead(board: string, params: URLSearchParams): string {
  const sort = params.get('sort') === 'new' || params.get('sort') === 'top' ? params.get('sort')! : 'hot';
  const ask = new URLSearchParams({ sort });
  if (board) ask.set('board', board);
  if (params.get('sort') === 'top' && params.get('t')) ask.set('t', params.get('t')!);
  return `/api/community/threads?${ask}`;
}

/** A blog's list as the app asks for it (web/src/routes.tsx, blogRead). */
function blogRead(params: URLSearchParams): string {
  const ask = new URLSearchParams();
  for (const k of ['by', 'tag', 'form'] as const) if (params.get(k)) ask.set(k, params.get(k)!);
  ask.set('size', '48');
  return `/api/blog?${ask}`;
}

/** The wiki's front as the app asks for it (web/src/routes.tsx, wikiRead). */
const wikiRead = (params: URLSearchParams): string =>
  `/api/wiki/front${params.get('kind') ? `?${new URLSearchParams({ kind: params.get('kind')! })}` : ''}`;

/** The directory and one person of it, as the app asks for them (web/src/routes.tsx, peopleRead and personRead). */
function peopleRead(params: URLSearchParams): string {
  const ask = new URLSearchParams();
  for (const k of ['q', 'unit'] as const) if (params.get(k)) ask.set(k, params.get(k)!);
  return `/api/people${ask.size ? `?${ask}` : ''}`;
}
const personRead = (name: string, params: URLSearchParams): string =>
  `/api/people/${encodeURIComponent(name)}${params.get('id') ? `?${new URLSearchParams({ id: params.get('id')! })}` : ''}`;

/**
 * Which of the app's pages draws an address (web/src/routes.tsx): the name of its file under web/src/pages, as the
 * shell's table of pages names it (web/vite.config.ts, pagesAhead).
 */
export function pageModuleFor(pathname: string): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (path === '/') return 'Home';
  if (path === '/wiki') return 'WikiHome';
  if (/^\/a\/[^/]+$/.test(path) || /^\/blog\/[^/]+$/.test(path)) return 'Article';
  if (path === '/blog') return 'Blog';
  if (/^\/community(?:\/[^/]+)?$/.test(path)) return 'Community';
  if (/^\/community\/[^/]+\/[^/]+$/.test(path)) return 'Thread';
  if (/^\/d\/[^/]+$/.test(path)) return 'Document';
  if (path === '/cases') return 'Cases';
  if (path === '/people') return 'People';
  if (/^\/people\/[^/]+$/.test(path)) return 'Person';
  if (path === '/calendar') return 'Calendar';
  if (path === '/recent') return 'Recent';
  if (path === '/office') return 'Office';
  if (path === '/search') return 'Search';
  if (path === '/docs') return 'Drive';
  return null;
}

/**
 * What the app's page at an address reads first (web/src/routes.tsx, AHEAD, and who is signed in, app.tsx), spelled
 * as the app spells it. The page names them in its head, so that they are asked for with the HTML instead of after the
 * scripts have arrived and run (a second and more on a slow line); the app's own requests for the same addresses take
 * the answers already on their way. Only what any reader may ask for: nothing of the administrators'.
 */
export function readsFor(pathname: string, params: URLSearchParams): string[] {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const reads = (() => {
    if (path === '/') return ['/api/home', '/api/agents', '/api/knowledge/feed?limit=8'];
    let m = /^\/a\/([^/]+)$/.exec(path);
    if (m) return [`/api/articles/${idOfRef(decode(m[1]!))}${params.get('seq') ? `?seq=${params.get('seq')}` : ''}`];
    if (path === '/wiki')
      return [wikiRead(params), '/api/events?show=changes&limit=8&distinct=1', '/api/popular?limit=8&of=wiki'];
    if (path === '/people') return [peopleRead(params), '/api/units'];
    // Its days begin at the reader's own today, which only their browser knows.
    if (path === '/calendar') return [];
    m = /^\/people\/([^/]+)$/.exec(path);
    if (m) return [personRead(decode(m[1]!), params)];
    m = /^\/blog\/([^/]+)$/.exec(path);
    if (m) return [`/api/articles/${idOfRef(decode(m[1]!))}`];
    if (path === '/blog') return [blogRead(params), '/api/blog/authors'];
    m = /^\/community(?:\/([^/]+))?$/.exec(path);
    if (m) return ['/api/community/boards', threadsRead(m[1] ? decode(m[1]) : '', params), '/api/community/members'];
    m = /^\/community\/([^/]+)\/([^/]+)$/.exec(path);
    if (m)
      return [
        `/api/community/threads/${idOfRef(decode(m[2]!))}`,
        '/api/community/boards',
        '/api/community/members',
        threadsRead(decode(m[1]!), new URLSearchParams()),
      ];
    m = /^\/d\/([^/]+)$/.exec(path);
    if (m) return [`/api/documents/${m[1]}${params.get('version') ? `?version=${params.get('version')}` : ''}`];
    return null;
  })();
  return reads ? ['/api/me', ...reads] : [];
}

let shell: { at: number; html: string } | undefined;
/** A fetch of the shell under way, shared by every request that finds the one kept too old. */
let refreshing: Promise<string | undefined> | undefined;

async function fetchShell(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    if (!html.includes('<div id="root"></div>') || !html.includes('</head>')) throw new Error('not the app shell');
    shell = { at: Date.now(), html };
    return html;
  } catch (e) {
    log.warn('page shell not available', { url, error: errorMessage(e) });
    // An old shell is better than none: its script names may be stale, but the text is there. It is
    // asked for again in a few seconds, not by every request until then.
    if (shell) shell = { ...shell, at: Date.now() - SHELL_TTL_MS + SHELL_RETRY_MS };
    return shell?.html;
  } finally {
    refreshing = undefined;
  }
}

/**
 * The shell, as fresh as a minute. One older than that still goes out while a new one is fetched
 * for the next request: a reader never waits on the web server (up to the fetch's three seconds)
 * for what is almost always the same file. Only the very first request waits, having nothing yet.
 */
async function loadShell(): Promise<string | undefined> {
  if (shell && Date.now() - shell.at < SHELL_TTL_MS) return shell.html;
  if (!config.webShellUrl) return shell?.html;
  refreshing ??= fetchShell(config.webShellUrl);
  return shell ? shell.html : refreshing;
}

const OG_LOCALE = { en: 'en_US', ko: 'ko_KR' } as const;
// "<" inside JSON would end the script element early.
const jsonLd = (data: Record<string, unknown>) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

/** The shell with a page written into it. */
export function fillShell(html: string, page: PageModel, base: string): string {
  const url = page.canonical ? base + encodeURI(page.canonical) : undefined;
  const robots = page.index && indexable() ? undefined : 'noindex';
  const head = [
    page.description && `<meta name="description" content="${esc(page.description)}" />`,
    robots && `<meta name="robots" content="${robots}" />`,
    url && `<link rel="canonical" href="${esc(url)}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:type" content="${page.kind ?? 'website'}" />`,
    `<meta property="og:title" content="${esc(page.title)}" />`,
    page.description && `<meta property="og:description" content="${esc(page.description)}" />`,
    url && `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:locale" content="${OG_LOCALE[config.contentLang]}" />`,
    page.kind === 'article' &&
      page.published &&
      `<meta property="article:published_time" content="${page.published.toISOString()}" />`,
    page.modified && `<meta property="article:modified_time" content="${page.modified.toISOString()}" />`,
    ...(page.alternates ?? []).map(
      (a) => `<link rel="alternate" type="${esc(a.type)}" href="${esc(base + a.path)}" />`,
    ),
    // The card a shared link shows: the page's own, or the site's (og/card.ts), large on X as everywhere else.
    `<meta property="og:image" content="${esc(base + (page.image ?? SITE_CARD))}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${CARD.width}" />`,
    `<meta property="og:image:height" content="${CARD.height}" />`,
    `<meta property="og:image:alt" content="${esc(page.title)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:image" content="${esc(base + (page.image ?? SITE_CARD))}" />`,
    ...(page.data ?? []).map(jsonLd),
  ].filter(Boolean);
  // The app's page that draws this address, from the shell's table (web/vite.config.ts, pagesAhead): its style sheets,
  // so that the page as written is laid out as the app lays it out from the first paint, and its code, fetched with
  // the page rather than after the entry has run. The table itself is not sent on.
  const table = /\s*<script type="application\/json" id="kiwi-pages">([\s\S]*?)<\/script>/.exec(html);
  let files: { js: string[]; css: string[] } | undefined;
  try {
    files = table && page.module ? (JSON.parse(table[1]!) as Record<string, typeof files>)[page.module] : undefined;
  } catch {
    files = undefined;
  }
  // Its style sheets go with the entry's, before anything else is asked for: they hold back the first paint, and on a
  // line that takes six requests at a time nothing may queue in front of them.
  const sheets = (files?.css ?? []).map((href) => `<link rel="stylesheet" crossorigin href="${esc(href)}" />`);
  // What the app needs to take the page over (its code, its first reads, readsFor), last and asked for at low priority:
  // the page as written is already there to read, and these must not hold back its style sheets or pictures.
  const later = [
    ...(files?.js ?? []).map((href) => `<link rel="modulepreload" crossorigin href="${esc(href)}" />`),
    ...(page.reads ?? []).map(
      (path) => `<link rel="preload" as="fetch" crossorigin fetchpriority="low" href="${esc(path)}" />`,
    ),
  ];
  // The frame's words are in the interface language, like the app's own.
  const ssr = page.body
    ? `<div id="ssr"${page.shape === 'app' ? '' : ' class="text"'} lang="${config.contentLang}">${headerHtml(translator(defaultLocale()), page.canonical ?? '', { guest: !page.signedIn })}<main>${page.body}</main></div>\n    `
    : '';
  // The interface language is chosen in the browser and changes no address, so there is one
  // language to declare, and no alternates: the one the pages are written in.
  const locale = defaultLocale();
  return (
    html
      // The built shell names the interface's words of every language (web/vite.config.ts, wordsAhead):
      // the page fetches only those of the language it is shown in.
      .replace(/\s*<link rel="modulepreload"[^>]*\bdata-words="(\w+)"[^>]*>/g, (link, words: string) =>
        words === locale ? link : '',
      )
      // data-guest: no session came with the request and guests may read, so the app knows from its first frame
      // that this is a guest (the bar's tools, the frame on a first visit) instead of waiting to be told.
      .replace(
        /<html lang="[^"]*"/,
        () =>
          `<html lang="${config.contentLang}" data-locale="${defaultLocale()}"${ssr ? ' class="ssr-first"' : ''}${page.signedIn === false && config.guestAccess ? ' data-guest' : ''}`,
      )
      // Every value is put in by a function: a string replacement reads "$&" or "$'" in a page's words as the matched
      // template (a comment of "$&" would print the app's mount point twice and blank the page).
      .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(page.title)}</title>`)
      .replace(table?.[0] ?? '\u0000', '')
      // The entry's own style sheet is the first; the page's follow it, in the order the app would add them.
      .replace(/(<link rel="stylesheet"[^>]*>)/, (entry) =>
        sheets.length ? `${entry}\n    ${sheets.join('\n    ')}` : entry,
      )
      .replace('</head>', () => `  ${[...head, ...later].join('\n    ')}\n  </head>`)
      .replace('<div id="root"></div>', () => `${ssr}<div id="root"></div>`)
  );
}

/** Marks an answer as coming from here, for a server in front that falls back to the bare app otherwise. */
const FROM_HERE = { 'x-kiwi-page': '1' };

/** Permanently at another address: an old title, a bare id, a lesser variant of a page. */
const moved = (c: Context, path: string): Response => c.body(null, 301, { ...FROM_HERE, location: encodeURI(path) });

/** For now at another address: a list's order or page put into its usual spelling. */
const _seeOther = (c: Context, path: string): Response => c.body(null, 302, { ...FROM_HERE, location: path });

async function send(c: Context, asked: PageModel): Promise<Response> {
  const signedIn = !!getCookie(c, SESSION_COOKIE);
  const page = saidTo(asked, signedIn);
  const html = await loadShell();
  // No shell: the web server answers with the bare app instead (its fallback for 503).
  if (!html) return c.text('The page shell is not configured (WEB_SHELL_URL).', 503);
  const url = new URL(c.req.url);
  const body = fillShell(
    html,
    {
      ...page,
      reads: page.reads ?? (page.status === 200 ? readsFor(url.pathname, url.searchParams) : []),
      module: page.module !== undefined ? page.module : page.status === 200 ? pageModuleFor(url.pathname) : null,
      signedIn,
    },
    baseUrl(c),
  );
  const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`;
  const headers: Record<string, string> = {
    // Kept by browsers and proxies, but asked about every time: a page that became restricted
    // must stop being served from a cache at once.
    'cache-control': 'no-cache',
    etag,
    ...FROM_HERE,
    ...(page.index && indexable() ? {} : { 'x-robots-tag': 'noindex' }),
    ...(page.negotiated ? { vary: 'Accept' } : {}),
  };
  if (page.status === 200 && c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
  return c.html(body, page.status, headers);
}

/* ───────────────────────── what each page says ───────────────────────── */

const title = (text: string) => `${text} · ${SITE_NAME}`;
/** The site as the publisher of what it shows, with its logo (web/public/icon-512.png). */
const publisherOf = (base: string) => ({
  '@type': 'Organization',
  name: SITE_NAME,
  url: `${base}/`,
  logo: { '@type': 'ImageObject', url: `${base}/icon-512.png`, width: 512, height: 512 },
});
const bare = (t: Translate, key: Parameters<Translate>[0], index = false): PageModel => ({
  status: 200,
  title: title(t(key)),
  index,
});
/** No page at this address: says so in its status and in a body that offers a search and the ways on. */
const missing = (t: Translate, path: string): PageModel => ({
  status: 404,
  title: title(t('page.notFound.title')),
  index: false,
  body: notFoundHtml(t, path),
  shape: 'app',
});
/** The app with nothing written into it: where signing in comes first, the app does the telling. */
const APP_ONLY: PageModel = { status: 200, title: SITE_NAME, index: false };

/**
 * What may be said before the app has asked as the reader. The pages written here are a guest's: an address with
 * nothing on it for a guest may have a page for who is signed in, so they are told nothing until the app knows.
 */
export const saidTo = (page: PageModel, signedIn: boolean): PageModel =>
  page.status === 404 && signedIn ? { ...APP_ONLY, status: 404 } : page;

const crumbs = (base: string, items: Array<{ name: string; path: string }>) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: items.map((item, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: item.name,
    item: base + encodeURI(item.path),
  })),
});

const dateText = localDay;

/** Rows of `articles` a guest may read, as the page a guest would get (the fullest variant). */
const readable = (guest: Viewer, alias: string) =>
  sql`${sql(alias)}.status <> 'retired' and ${sql(alias)}.current_revision_id is not null and ${visible(guest, alias)} and ${fullest(guest, alias)}`;

/** Of those, the ones offered to search engines and language models (sitemaps, llms.txt): a page
 *  whose checks are still open (`needs_review`) can be read, but is not put forward until they close. */
const offered = (guest: Viewer, alias: string) => sql`${readable(guest, alias)} and ${sql(alias)}.status = 'published'`;

interface ArticleRow {
  id: string;
  title: string;
  kind: string;
  /** 'published', or 'needs_review' while its checks are open (then readable but not indexed). */
  status: string;
  summary: string;
  body: string;
  updated_at: Date;
  created_at: Date;
  document_id: string | null;
  doc_title: string | null;
  doc_page_id: string | null;
  /** The topic's name: a section's short title (views.ts shortTitle). */
  topic_name: string | null;
  /** The sources the page was written from that a guest may read. */
  sources?: Array<{ id: string; title: string }>;
  /** As of when its content is (as-of.ts): a day, a month or a year, as the sources give it. */
  as_of?: string | null;
  /** When what it says last changed: its latest revision that was not the system's bookkeeping. */
  content_changed?: Date | null;
}

/** Google shows at most this much of an article's headline. */
const HEADLINE_CHARS = 110;

function articlePage(t: Translate, base: string, a: ArticleRow, head?: ArticleHeadView): PageModel {
  const path = articlePath(a.id, a.title);
  const name = shortTitle(a.title, a.kind, a.topic_name, a.doc_title);
  const description = describe(a.summary || a.body);
  const parent =
    a.doc_title && a.kind !== 'doc' && (a.doc_page_id || a.document_id)
      ? { name: a.doc_title, path: a.doc_page_id ? articlePath(a.doc_page_id, a.doc_title) : `/d/${a.document_id}` }
      : undefined;
  const trail = [{ name: t('page.crumb.home'), path: '/' }, ...(parent ? [parent] : []), { name, path }];
  // A page rewritten only for its links or reprocessed has not changed for its reader.
  const changed = a.content_changed ?? a.updated_at;
  // Citations numbered as the app numbers them (ArticleBody.tsx, citationOrder), each a link to its
  // passage in its source, for the passages this reader may follow.
  const order = [
    ...new Set(
      [...`${a.summary}\n${a.body}`.matchAll(/\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g)].map(
        (m) => (m[1] ?? m[2])!,
      ),
    ),
  ];
  const numbers = new Map(order.map((id, i) => [id, i + 1]));
  // The sections of a page of the wiki, for its box of contents (a post has none).
  const toc = a.kind !== 'post' ? outlineItems(a.body) : [];
  const sourceOf = new Map(
    (head?.segments ?? []).flatMap((s) => (s.document_id ? [[s.id, s.document_id] as const] : [])),
  );
  const old = new Set((head?.segments ?? []).filter((s) => s.current === false).map((s) => s.id));
  const quotable = new Map((head?.segments ?? []).map((s) => [s.id, s] as const));
  const pictureAt = new Map<string, string>();
  for (const s of head?.segments ?? [])
    for (const p of picturesIn(s.text ?? '')) if (!pictureAt.has(p)) pictureAt.set(p, s.id);
  const cites: CiteMarks | undefined = head
    ? {
        number: (id) => numbers.get(id),
        href: (id) => (sourceOf.has(id) ? `/d/${sourceOf.get(id)}#${id}` : undefined),
        label: (n) => t('page.article.cite', { n }),
        old: (id) => old.has(id),
        picture: (digits) => pictureAt.get(digits),
        quote: (id) => {
          const s = quotable.get(id);
          return s && cites ? quotedHtml(t, s, citeRun(`[@${id}]`, cites)) : '';
        },
      }
    : undefined;
  return {
    status: 200,
    title: title(parent ? `${name} · ${parent.name}` : name),
    description,
    canonical: path,
    image: `/og/a/${a.id}.png`,
    index: a.status === 'published',
    kind: 'article',
    modified: changed,
    published: a.created_at,
    // The same page as Markdown and as data (page-formats.ts); the address itself answers Markdown when asked.
    alternates: [
      { type: 'text/markdown', path: `/a/${a.id}.md` },
      { type: 'application/json', path: `/a/${a.id}.json` },
    ],
    negotiated: true,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: name.length > HEADLINE_CHARS ? `${name.slice(0, HEADLINE_CHARS - 1).trimEnd()}…` : name,
        description,
        inLanguage: config.contentLang,
        datePublished: a.created_at.toISOString(),
        dateModified: changed.toISOString(),
        mainEntityOfPage: base + encodeURI(path),
        // The wiki wrote it, from its sources; no person is named as the author of a page written by agents.
        author: { '@type': 'Organization', name: SITE_NAME, url: `${base}/` },
        publisher: publisherOf(base),
        image: `${base}/og/a/${a.id}.png`,
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: `${base}/` },
        ...((a.sources ?? []).length
          ? {
              isBasedOn: a.sources!.map((d) => ({
                '@type': 'DigitalDocument',
                name: d.title,
                url: `${base}/d/${d.id}`,
              })),
            }
          : a.document_id && a.doc_title
            ? { isBasedOn: { '@type': 'DigitalDocument', name: a.doc_title, url: `${base}/d/${a.document_id}` } }
            : {}),
      },
      crumbs(base, trail),
    ],
    // The article as the app lays it out (its head, the lead, the text in the app's measure and type),
    // so nothing moves when the app takes the page over.
    shape: 'app',
    body: [
      // In the app's own frame (pages/Article.tsx): the reader's grid in the style of the page, the contents' rail a
      // place held empty beside a page of the wiki, so the text stands where the app will draw it.
      `<div class="reader" data-style="${a.kind === 'post' ? 'blog' : 'wiki'}">`,
      // A page of the wiki has its contents in the rail from the first moment, as the app draws them (pages/Article.tsx,
      // OutlineLinks); the source's other pages come under them with the app.
      a.kind === 'post'
        ? ''
        : `<aside class="rail" aria-label="${esc(t('page.article.toc'))}">${toc.length > 1 ? railContentsHtml(t, toc) : ''}</aside>`,
      `<article>`,
      // A post has the blog's head, its line under the title in it; a page of the wiki has the wiki's, then its lead.
      head && a.kind === 'post'
        ? postHeadHtml(t, head, a.summary ? inline(a.summary, cites) : '')
        : head
          ? articleHeadHtml(t, head, articlePath)
          : `<header class="article-head"><h1>${esc(name)}</h1><p>${a.as_of ? `${esc(t('page.asOf', { date: a.as_of }))} · ` : ''}<time datetime="${changed.toISOString()}">${esc(t('page.updated', { date: dateText(changed) }))}</time></p></header>`,
      a.summary && !(head && a.kind === 'post') ? `<p class="lead">${inline(a.summary, cites)}</p>` : '',
      // The box of contents where the app puts it, under the lead of a page of the wiki with more than one section, and
      // beside a source's overview the box of its facts (pages/Article.tsx, wiki-top).
      a.kind !== 'post' && (toc.length > 1 || (a.kind === 'doc' && head?.document))
        ? `<div class="wiki-top">${a.kind === 'doc' && head?.document ? infoboxHtml(t, head.document, a.as_of) : ''}${toc.length > 1 ? contentsBoxHtml(t, toc) : ''}</div>`
        : '',
      // A table stands in the app's frame, which scrolls it sideways on a narrow screen.
      `<div class="prose${a.kind !== 'post' ? ' numbered' : ''}">${bodyHtml(a.body, name, cites, a.kind !== 'post')
        .replace(/<table>/g, '<div class="table-wrap"><table>')
        .replace(/<\/table>/g, '</table></div>')}</div>`,
      `</article>`,
      `</div>`,
    ].join('\n'),
  };
}

/* ───────────────────────── sitemaps ───────────────────────── */

const xml = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!);

export function sitemapIndexXml(base: string, files: Array<{ path: string; lastmod?: Date | null }>): string {
  const items = files.map(
    (f) =>
      `  <sitemap><loc>${xml(base + f.path)}</loc>${f.lastmod ? `<lastmod>${f.lastmod.toISOString()}</lastmod>` : ''}</sitemap>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join('\n')}\n</sitemapindex>\n`;
}

export function sitemapXml(base: string, pages: Array<{ path: string; lastmod?: Date | null }>): string {
  const items = pages.map(
    (p) =>
      `  <url><loc>${xml(base + encodeURI(p.path))}</loc>${p.lastmod ? `<lastmod>${p.lastmod.toISOString()}</lastmod>` : ''}</url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join('\n')}\n</urlset>\n`;
}

/**
 * Sitemaps and llms.txt as built, by file and by the address they were built for. Without
 * PUBLIC_URL the address is the request's (client.ts), so only so many are kept.
 */
const SITEMAPS_KEPT = 200;
const sitemapCache = new TtlCache<string>(SITEMAP_TTL_MS, SITEMAPS_KEPT);
async function cached(key: string, make: () => Promise<string | undefined>): Promise<string | undefined> {
  const hit = sitemapCache.get(key);
  if (hit !== undefined) return hit;
  const body = await make();
  if (body !== undefined) sitemapCache.set(key, body);
  return body;
}

/** Who may read what changed: what guests are offered is worked out again (api/read-rights.ts). */
export function forgetSitemaps(): void {
  sitemapCache.clear();
}

/**
 * The first id of every file of 50,000, and when the latest page in it changed, in one pass over
 * the ids. Each file is then a range scan from its first id, so the hundredth file costs what the
 * first does; its lastmod tells a crawler which files to fetch again.
 */
async function articleFiles(guest: Viewer): Promise<Array<{ path: string; lastmod: Date | null }>> {
  const rows = await sql<{ id: string; lastmod: Date }[]>`
    select min(id) as id, max(updated_at) as lastmod
    from (select a.id, a.updated_at, (row_number() over (order by a.id) - 1) / ${SITEMAP_URLS} as file from articles a where ${offered(guest, 'a')}) numbered
    group by file order by min(id)`;
  return rows.map((r) => ({ path: `/sitemaps/articles-${r.id}.xml`, lastmod: r.lastmod }));
}

/* ───────────────────────── routes ───────────────────────── */

export const pages = new Hono();

/**
 * How a text that names this server's address may be kept for `seconds`. Without PUBLIC_URL the address is the one the
 * request named (client.ts, requestBase), and what was made for one request's Host must not be handed by a shared cache
 * to the next request: then only the browser keeps it.
 */
const keptFor = (seconds: number) => `${config.publicUrl ? 'public' : 'private'}, max-age=${seconds}`;

const xmlHeaders = {
  ...FROM_HERE,
  'content-type': 'application/xml; charset=utf-8',
  'cache-control': keptFor(600),
};

/** The site's card, for a page with none of its own. */
const SITE_CARD = '/og/site.png';
/** The words on the cards, in the language the pages are framed in. */
const cardWords = (t: Translate): CardWords => ({
  tagline: t('page.og.tagline'),
  wiki: t('page.wiki.title'),
  blog: t('page.blog.title'),
  community: t('page.community.title'),
  kind: (k) => articleKindWord(t, k),
  sourceKind: (k) => sourceKindWord(t, k),
  pageKind: (k) => pageKindWord(t, k),
  form: (f) => (f && FORM_WORD[f] ? t(FORM_WORD[f]!) : ''),
});
/** A card as a picture: kept by those between for a day, and a week more while a new one is fetched. */
const png = (body: Buffer) =>
  new Response(new Uint8Array(body), {
    headers: {
      ...FROM_HERE,
      'content-type': 'image/png',
      'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
      'x-content-type-options': 'nosniff',
    },
  });
pages.get('/og/site.png', async () => png(await siteImage(cardWords(translator(defaultLocale())))));
pages.get('/og/a/:file{art_[a-z0-9]+\\.png}', async (c) => {
  const words = cardWords(translator(defaultLocale()));
  if (!config.guestAccess) return png(await siteImage(words));
  return png(await articleImage(await guestViewer(), words, c.req.param('file').slice(0, -4)));
});
pages.get('/og/t/:file{thr_[a-z0-9]+\\.png}', async (c) => {
  const words = cardWords(translator(defaultLocale()));
  if (!config.guestAccess) return png(await siteImage(words));
  return png(await threadImage(await guestViewer(), words, c.req.param('file').slice(0, -4)));
});

pages.get('/robots.txt', (c) => {
  const lines = indexable()
    ? [
        'User-agent: *',
        'Disallow: /api/',
        'Disallow: /account',
        'Disallow: /admin',
        'Disallow: /files',
        'Disallow: /login',
        'Disallow: /s/',
        'Disallow: /spaces',
        'Disallow: /search',
        'Allow: /',
        '',
        `Sitemap: ${baseUrl(c)}/sitemap.xml`,
      ]
    : ['User-agent: *', 'Disallow: /'];
  return c.text(`${lines.join('\n')}\n`, 200, { ...FROM_HERE, 'cache-control': keptFor(600) });
});

/** Pages listed in llms.txt to start from: the ones other pages link to most. */
const LLMS_PAGES = 50;
const linkText = (s: string) => s.replace(/[[\]]/g, (ch) => `\\${ch}`);

// An index for language models and the tools that read one (llmstxt.org): what the site is, how
// to get any page as Markdown, and a short list to start from, all as a guest sees it. It is an
// aid for whoever reads it and promises nothing about how the site is found, ranked or cited.
pages.get('/llms.txt', async (c) => {
  if (!indexable()) return c.notFound();
  const base = baseUrl(c);
  const body = await cached(`llms|${base}`, async () => {
    const guest = await guestViewer();
    const t = translator(defaultLocale());
    const rows = await sql<
      { id: string; title: string; kind: string; topic_name: string; doc_title: string | null; summary: string }[]
    >`
      select a.id, a.title, t.kind, t.name as topic_name, d.title as doc_title, a.summary
      from articles a join topics t on t.id = a.topic_id left join documents d on d.id = t.document_id
      where ${offered(guest, 'a')} and t.kind in ('concept', 'doc')
      order by a.inlinks desc, a.id limit ${LLMS_PAGES}`;
    return [
      `# ${SITE_NAME}`,
      '',
      `> ${t('page.home.description')}`,
      '',
      t('llms.lead'),
      '',
      `## ${t('llms.reading')}`,
      '',
      `- ${t('llms.markdown', { url: `${base}/a/<id>.md` })}`,
      `- ${t('llms.json', { url: `${base}/a/<id>.json` })}`,
      `- ${t('llms.byName', { url: `${base}/w/<name>.md` })}`,
      `- ${t('llms.accept')}`,
      '',
      `## ${t('llms.start')}`,
      '',
      `- [${t('llms.sources')}](${base}/docs): ${t('llms.sources.note')}`,
      `- [${t('llms.sitemap')}](${base}/sitemap.xml): ${t('llms.sitemap.note')}`,
      ...rows.map(
        (r) =>
          `- [${linkText(shortTitle(r.title, r.kind, r.topic_name, r.doc_title))}](${base}/a/${r.id}.md)${r.summary ? `: ${describe(r.summary, 140)}` : ''}`,
      ),
      '',
    ].join('\n');
  });
  return c.text(body!, 200, {
    ...FROM_HERE,
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': keptFor(600),
  });
});

pages.get('/sitemap.xml', async (c) => {
  if (!indexable()) return c.notFound();
  const base = baseUrl(c);
  const body = await cached(`index|${base}`, async () => {
    const guest = await guestViewer();
    const files = await articleFiles(guest);
    const [site] = await sql<{ lastmod: Date | null }[]>`
      select max(d.updated_at) as lastmod from documents d where d.audience_id = any(${guest.audiences}) and d.level <= ${guest.clearance}`;
    // The site file lists the home page (which changes with any page) and the sources.
    const latest =
      [site?.lastmod, ...files.map((f) => f.lastmod)]
        .filter((d): d is Date => !!d)
        .sort((x, y) => y.getTime() - x.getTime())[0] ?? null;
    const [talk] = await sql<{ lastmod: Date | null }[]>`
      select max(t.last_activity_at) as lastmod from community_threads t where t.status <> 'closed' and ${visible(guest, 't')}`;
    return sitemapIndexXml(base, [
      { path: '/sitemaps/site.xml', lastmod: latest },
      ...files,
      ...(talk?.lastmod ? [{ path: '/sitemaps/community.xml', lastmod: talk.lastmod }] : []),
    ]);
  });
  return c.body(body!, 200, xmlHeaders);
});

// The home page, the document list and every document. Documents are few next to pages.
pages.get('/sitemaps/site.xml', async (c) => {
  if (!indexable()) return c.notFound();
  const base = baseUrl(c);
  const body = await cached(`site|${base}`, async () => {
    const guest = await guestViewer();
    const docs = await sql<{ id: string; updated_at: Date }[]>`
      select d.id, d.updated_at from documents d
      where d.audience_id = any(${guest.audiences}) and d.level <= ${guest.clearance} order by d.id limit ${SITEMAP_URLS - 2}`;
    const [pagesChanged] = await sql<
      { lastmod: Date | null }[]
    >`select max(a.updated_at) as lastmod from articles a where ${offered(guest, 'a')}`;
    const docsChanged = docs.reduce<Date | null>((m, d) => (!m || d.updated_at > m ? d.updated_at : m), null);
    const home =
      [pagesChanged?.lastmod, docsChanged].filter((d): d is Date => !!d).sort((x, y) => y.getTime() - x.getTime())[0] ??
      null;
    const boards = await sql<{ slug: string; lastmod: Date | null }[]>`
      select b.slug, max(t.last_activity_at) as lastmod from community_boards b
      left join community_threads t on t.board_id = b.id and t.status <> 'closed' and ${visible(guest, 't')}
      group by b.slug order by b.slug`;
    const [posted] = await sql<{ lastmod: Date | null }[]>`
      select max(a.created_at) as lastmod from articles a join topics t on t.id = a.topic_id where t.kind = 'post' and ${offered(guest, 'a')}`;
    const talked = boards.reduce<Date | null>((m, b) => (b.lastmod && (!m || b.lastmod > m) ? b.lastmod : m), null);
    return sitemapXml(base, [
      { path: '/', lastmod: home },
      { path: '/wiki', lastmod: pagesChanged?.lastmod ?? null },
      { path: '/blog', lastmod: posted?.lastmod ?? null },
      { path: '/community', lastmod: talked },
      // Paths as they read: sitemapXml encodes them (a slug has no "/", "?", "#", "%", "&" or "+": social/boards.ts).
      ...boards.map((b) => ({ path: `/community/${b.slug}`, lastmod: b.lastmod })),
      ...docs.map((d) => ({ path: `/d/${d.id}`, lastmod: d.updated_at })),
    ]);
  });
  return c.body(body!, 200, xmlHeaders);
});

pages.get('/sitemaps/:file{articles-[a-z0-9_]+\\.xml}', async (c) => {
  if (!indexable()) return c.notFound();
  const from = c.req.param('file').slice('articles-'.length, -'.xml'.length);
  const base = baseUrl(c);
  const body = await cached(`articles|${from}|${base}`, async () => {
    const guest = await guestViewer();
    const rows = await sql<{ id: string; title: string; updated_at: Date; kind: string }[]>`
      select a.id, a.title, a.updated_at, t.kind from articles a join topics t on t.id = a.topic_id
      where a.id >= ${from} and ${offered(guest, 'a')} order by a.id limit ${SITEMAP_URLS}`;
    return rows.length
      ? sitemapXml(
          base,
          rows.map((r) => ({
            path: r.kind === 'post' ? postPath(r.id, r.title) : articlePath(r.id, r.title),
            lastmod: r.updated_at,
          })),
        )
      : undefined;
  });
  return body ? c.body(body, 200, xmlHeaders) : c.notFound();
});

pages.get('/', async (c) => {
  const t = translator(defaultLocale());
  const model: PageModel = {
    status: 200,
    title: t('page.home.title', { site: SITE_NAME }),
    description: t('page.home.description'),
    canonical: '/',
    index: true,
  };
  if (!config.guestAccess) return send(c, model);
  const guest = await guestViewer();
  const base = baseUrl(c);
  // What the app's home page asks for, for a guest: the same reads, so the same page.
  const [overview, popular, events, collections, posts, threads] = await Promise.all([
    wikiOverview(guest),
    popularPages(guest, HOME_POPULAR),
    homeEvents(guest),
    readableCollections(guest),
    sql<{ id: string; title: string; summary: string; form: string | null; author: string | null; created_at: Date }[]>`
      select a.id, a.title, a.summary, a.form, p.name as author, a.created_at
      from (
        select a.id, a.title, a.summary, tp.page_kind as form, a.current_revision_id, a.created_at
        from articles a join topics tp on tp.id = a.topic_id
        where tp.kind = 'post' and ${offered(guest, 'a')} order by a.created_at desc limit 6
      ) a join revisions r on r.id = a.current_revision_id
      left join editor_profiles p on p.id = r.meta->'post'->>'by'
      order by a.created_at desc`,
    sql<{ id: string; title: string; slug: string; board: string; comment_count: number; last_activity_at: Date }[]>`
      select t.id, t.title, b.slug, b.name as board, t.comment_count, t.last_activity_at
      from community_threads t join community_boards b on b.id = t.board_id
      where t.status <> 'closed' and ${visible(guest, 't')}
      order by ${HOT_SQL} desc limit 6`,
  ]);
  return send(c, {
    ...model,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: SITE_NAME,
        url: `${base}/`,
        potentialAction: {
          '@type': 'SearchAction',
          target: `${base}/search?q={query}`,
          'query-input': 'required name=query',
        },
      },
      // Who publishes the site, with its logo: what a search engine shows beside its name.
      { '@context': 'https://schema.org', ...publisherOf(base) },
    ],
    shape: 'app',
    body: homeHtml(t, {
      site: SITE_NAME,
      overview,
      popular,
      events,
      collections,
      articlePath,
      posts: posts.map((p) => ({
        path: postPath(p.id, p.title),
        title: p.title,
        meta: p.form && FORM_WORD[p.form] ? t(FORM_WORD[p.form]!) : describe(p.summary, 60),
        author: p.author,
        at: p.created_at,
      })),
      threads: threads.map((x) => ({
        path: threadPath(x.slug, x.id, x.title),
        title: x.title,
        meta: x.board,
        comments: x.comment_count,
        at: x.last_activity_at,
      })),
    }),
  });
});

pages.get('/a/:ref', async (c) => {
  const t = translator(defaultLocale());
  if (!config.guestAccess) return send(c, APP_ONLY);
  const guest = await guestViewer();
  const id = idOfRef(c.req.param('ref'));
  const [a] = await sql<(ArticleRow & { topic_id: string; is_fullest: boolean })[]>`
    select a.id, a.topic_id, a.title, a.status, t.kind, t.name as topic_name, r.summary, r.body, a.updated_at, a.created_at, t.document_id, d.title as doc_title, ${fullest(guest, 'a')} as is_fullest,
           (select p.id from articles p join topics pt on pt.id = p.topic_id where pt.document_id = t.document_id and pt.kind = 'doc' and ${readable(guest, 'p')} limit 1) as doc_page_id
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id left join documents d on d.id = t.document_id
    where a.id = ${id} and a.status <> 'retired' and ${visible(guest, 'a')}`;
  if (!a) {
    // A concept joined to another: its address leads to the page it went into, for good.
    const [m] = await sql<{ topic_id: string }[]>`
      select x.topic_id from articles x join topics mt on mt.id = x.topic_id where x.id = ${id} and x.status = 'retired' and mt.status = 'merged'`;
    const next = m ? await successorOf(guest, m.topic_id) : undefined;
    const [to] = next
      ? await sql<{ id: string; title: string }[]>`select id, title from articles where id = ${next}`
      : [];
    if (to) return moved(c, articlePath(to.id, to.title));
    // Restricted and absent look the same from outside. The app still starts, and shows a
    // signed-in reader what they may read.
    return send(c, missing(t, c.req.path));
  }
  if (!a.is_fullest) {
    // A fuller version of the same page is readable: that is the page.
    const [full] = await sql<
      { id: string; title: string }[]
    >`select x.id, x.title from articles x where x.topic_id = ${a.topic_id} and ${readable(guest, 'x')} limit 1`;
    if (full) return moved(c, articlePath(full.id, full.title));
  }
  // A post lives at the blog's address.
  if (a.kind === 'post') return moved(c, postPath(a.id, a.title));
  const path = articlePath(a.id, a.title);
  // An old title in the address, or none: one address per page.
  if (decodeURIComponent(c.req.path) !== path) return moved(c, path);
  const sources = await sql<{ id: string; title: string }[]>`
    select d.id, d.title from articles x join revisions r on r.id = x.current_revision_id join documents d on d.id = any(r.evidence_document_ids)
    where x.id = ${a.id} and d.audience_id = any(${guest.audiences}) and d.level <= ${guest.clearance} and ${SHOWN} order by d.title, d.id`;
  // The page as the app will draw it for a guest: the same read, so the same head (with how it stands, as the app's has).
  const read = await loadArticle(guest, a.id);
  if (!read) return send(c, missing(t, c.req.path));
  const head = { ...read, knowledge: (await statusOf(guest, 'page', [read.id])).get(read.id) ?? null };
  return send(
    c,
    articlePage(
      t,
      baseUrl(c),
      // The text as the app reads it: a table's pictures put back (compile/table-pictures.ts), nothing of a source that
      // is not shown (kept.ts).
      {
        ...a,
        summary: head.summary,
        body: head.body,
        document_id: head.document?.id ?? null,
        sources,
        as_of: head.as_of,
        content_changed: head.content_revision?.created_at ?? null,
      },
      head,
    ),
  );
});

// "/w/<title>": the page of that name, wherever it lives now.
pages.get('/w/:title', async (c) => {
  const t = translator(defaultLocale());
  if (!config.guestAccess) return send(c, APP_ONLY);
  const name = c.req.param('title');
  const hit = (await resolveNames(await guestViewer(), [name])).get(normName(name));
  return hit ? moved(c, articlePath(hit.id, hit.title)) : send(c, missing(t, c.req.path));
});

pages.get('/d/:id', async (c) => {
  const t = translator(defaultLocale());
  if (!config.guestAccess) return send(c, APP_ONLY);
  const guest = await guestViewer();
  // What the app's page reads, for a guest: restricted and absent both come back as nothing.
  const d = await loadDocument(guest, c.req.param('id'), c.req.query('version') || undefined);
  if (!d) return send(c, missing(t, c.req.path));
  const [dates] = await sql<{ updated_at: Date; issued: string | null }[]>`
    select d.updated_at, v.issued_date::text as issued from documents d left join document_versions v on v.id = d.current_version_id where d.id = ${d.id}`;
  const description = t('page.document.description', { title: d.title });
  const base = baseUrl(c);
  return send(c, {
    status: 200,
    title: title(d.title),
    description,
    canonical: `/d/${d.id}`,
    // An earlier edition is the same document: engines keep the one address.
    index: d.shown_version_id === d.current_version_id,
    modified: dates?.updated_at,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'DigitalDocument',
        name: d.title,
        url: `${base}/d/${d.id}`,
        inLanguage: config.contentLang,
        // Published is the date the source gives as its issue; the date it was taken in is not it.
        ...(dates?.issued ? { datePublished: dates.issued } : {}),
        ...(dates ? { dateModified: dates.updated_at.toISOString() } : {}),
        ...(d.issuer ? { publisher: { '@type': 'Organization', name: d.issuer } } : {}),
      },
      crumbs(base, [
        { name: t('page.crumb.home'), path: '/' },
        { name: t('page.docs.title'), path: '/docs' },
        { name: d.title, path: `/d/${d.id}` },
      ]),
    ],
    shape: 'app',
    // The page of who keeps the sources, or the file as a reader meets it, as the app will draw it.
    body: (await viewerFromToken(getCookie(c, SESSION_COOKIE)))?.isAdmin
      ? documentHtml(t, { ...d, articlePath, view: c.req.query('view') })
      : sourceHtml(t, { ...d, articlePath }),
  });
});

pages.get('/docs', async (c) => {
  const t = translator(defaultLocale());
  // The drive is the administrators' (api/drive.ts): the page is the app's alone, nothing of it is written for
  // whoever asks, and engines keep none of it.
  return send(c, {
    status: 200,
    title: title(t('page.docs.title')),
    description: t('page.docs.description'),
    canonical: '/docs',
    index: false,
  });
});

// "/documents" is the word people type when they guess the address; the app sends it on too.
pages.get('/documents', (c) => moved(c, '/docs'));

/**
 * The other addresses the app has a page for (the <Routes> of web/src/app.tsx), with the
 * title of the page where it has one of its own. The app draws these by itself and none is
 * for a search engine: a result list, a history, a comparison, an edit form, a console.
 * This is the one list of them on the server: a route added to the app is added here, or
 * its address answers "not found" before the app has had a say.
 */
const APP_PAGES: Array<[RegExp, Parameters<Translate>[0]?]> = [
  [/^\/search\/?$/, 'page.search.title'],
  [/^\/cases\/?$/, 'page.cases.title'],
  [/^\/people(?:\/[^/]+)?\/?$/, 'page.people.title'],
  [/^\/calendar\/?$/, 'page.calendar.title'],
  [/^\/recent\/?$/, 'page.recent.title'],
  [/^\/office\/?$/, 'page.office.title'],
  [/^\/a\/[^/]+\/history\/?$/, 'page.history.title'],
  [/^\/review\/[^/]+\/?$/, 'page.review.title'],
  [/^\/a\/[^/]+\/(?:edit|diff)\/?$/],
  [/^\/d\/[^/]+\/compare\/[^/]+\/?$/],
  [/^\/files\/?$/],
  [/^\/admin\/?$/],
  [/^\/account\/?$/, 'page.account.title'],
  [/^\/spaces\/?$/, 'page.spaces.title'],
  [/^\/login\/?$/, 'page.login.title'],
];

/** The app's page at this address, if it has one: `title` is the key of its title, where it has its own. */
export function appPageAt(path: string): { title?: Parameters<Translate>[0] } | undefined {
  const known = APP_PAGES.find(([pattern]) => pattern.test(path));
  return known && { title: known[1] };
}

// Any other address is no page at all. It says so in its status, for engines and for whoever
// follows a mistyped link, and still carries the app, which shows its own "not found".
/* ───────────────────────── the blog and the community ───────────────────────── */

// The community's threads a guest may read, newest activity first.
pages.get('/sitemaps/community.xml', async (c) => {
  if (!indexable()) return c.notFound();
  const base = baseUrl(c);
  const body = await cached(`community|${base}`, async () => {
    const guest = await guestViewer();
    const rows = await sql<{ id: string; title: string; slug: string; lastmod: Date }[]>`
      select t.id, t.title, b.slug, t.last_activity_at as lastmod from community_threads t join community_boards b on b.id = t.board_id
      where t.status <> 'closed' and ${visible(guest, 't')} order by t.last_activity_at desc limit ${SITEMAP_URLS}`;
    return rows.length
      ? sitemapXml(
          base,
          rows.map((r) => ({ path: threadPath(r.slug, r.id, r.title), lastmod: r.lastmod })),
        )
      : undefined;
  });
  return body ? c.body(body, 200, xmlHeaders) : c.notFound();
});

const POSTS_LISTED = 30;
const THREADS_LISTED = 30;

/** A person's or an agent's name as the structured data says who wrote a post or an answer: an agent is no person. */
const agentAuthor = (base: string, name: string | null, path: string) => ({
  '@type': 'Organization',
  name: name ? `${name} · ${SITE_NAME}` : SITE_NAME,
  url: base + encodeURI(path),
});

pages.get('/wiki', async (c) => {
  const t = translator(defaultLocale());
  const model: PageModel = {
    status: 200,
    title: title(t('page.wiki.title')),
    description: t('page.wiki.description'),
    canonical: '/wiki',
    index: true,
  };
  if (!config.guestAccess) return send(c, model);
  const guest = await guestViewer();
  const base = baseUrl(c);
  // What the app's wiki page reads, for a guest: the same reads, so the same page (pages/WikiHome.tsx).
  const [front, changes, popular] = await Promise.all([
    wikiFront(guest, c.req.query('kind')),
    latestChanges(guest, 8),
    popularPages(guest, 8, [], { wiki: true }),
  ]);
  return send(c, {
    ...model,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: t('page.wiki.title'),
        url: `${base}/wiki`,
        inLanguage: config.contentLang,
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: `${base}/` },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: front.total,
          itemListElement: front.sources.map((s, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            url: base + encodeURI(articlePath(s.id, s.title)),
            name: s.title,
          })),
        },
      },
      crumbs(base, [
        { name: t('page.crumb.home'), path: '/' },
        { name: t('page.wiki.title'), path: '/wiki' },
      ]),
    ],
    shape: 'app',
    body: wikiFrontHtml(t, {
      front,
      changes: changes.map((e) => ({
        subject_type: e.subject_type,
        subject_id: e.subject_id,
        title: e.title,
        name: e.name,
        post: e.data?.topic_kind === 'post',
        at: new Date(e.at),
      })),
      popular,
      articlePath,
      postPath,
    }),
  });
});

pages.get('/blog', async (c) => {
  const t = translator(defaultLocale());
  const model: PageModel = {
    status: 200,
    title: title(t('page.blog.title')),
    description: t('page.blog.description'),
    canonical: '/blog',
    index: true,
  };
  if (!config.guestAccess) return send(c, model);
  const guest = await guestViewer();
  const base = baseUrl(c);
  const posts = await sql<
    { id: string; title: string; summary: string; created_at: Date; author: string | null; by: string | null }[]
  >`
    select a.id, a.title, a.summary, a.created_at, p.name as author, p.id as by
    from articles a join topics tp on tp.id = a.topic_id join revisions r on r.id = a.current_revision_id
    left join editor_profiles p on p.id = r.meta->'post'->>'by'
    where tp.kind = 'post' and ${offered(guest, 'a')} order by a.created_at desc limit ${POSTS_LISTED}`;
  return send(c, {
    ...model,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'Blog',
        name: t('page.blog.title'),
        url: `${base}/blog`,
        inLanguage: config.contentLang,
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: `${base}/` },
        blogPost: posts.map((p) => ({
          '@type': 'BlogPosting',
          headline: p.title.slice(0, HEADLINE_CHARS),
          url: base + encodeURI(postPath(p.id, p.title)),
          datePublished: p.created_at.toISOString(),
          author: agentAuthor(base, p.author, `/blog?by=${p.by ?? ''}`),
        })),
      },
      crumbs(base, [
        { name: t('page.crumb.home'), path: '/' },
        { name: t('page.blog.title'), path: '/blog' },
      ]),
    ],
    body: [
      `<h1>${esc(t('page.blog.title'))}</h1>`,
      `<ul class="ssr-list">`,
      ...posts.map(
        (p) =>
          `<li><a href="${esc(postPath(p.id, p.title))}">${esc(p.title)}</a><p>${esc(describe(p.summary))}</p><p><time datetime="${p.created_at.toISOString()}">${esc(dateText(p.created_at))}</time>${p.author ? ` · ${esc(p.author)}` : ''}</p></li>`,
      ),
      `</ul>`,
    ].join('\n'),
  });
});

pages.get('/blog/:ref', async (c) => {
  const t = translator(defaultLocale());
  if (!config.guestAccess) return send(c, APP_ONLY);
  const guest = await guestViewer();
  const id = idOfRef(c.req.param('ref'));
  const [a] = await sql<
    (ArticleRow & {
      topic_id: string;
      meta: { post?: { by?: string; tags?: string[]; cover?: string | null; form?: string; minutes?: number } };
      author: string | null;
      likes: number;
      comments: number;
    })[]
  >`
    select a.id, a.topic_id, a.title, a.status, t.kind, t.name as topic_name, r.summary, r.body, r.meta, a.updated_at, a.created_at,
           null::text as document_id, null::text as doc_title, null::text as doc_page_id, p.name as author,
           (select count(*)::int from votes v where v.target_type = 'page' and v.target_id = a.topic_id and v.value > 0) as likes,
           (select count(*)::int from comments k where k.target_type = 'page' and k.target_id = a.topic_id and k.removed_at is null and ${visible(guest, 'k')}) as comments
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    left join editor_profiles p on p.id = r.meta->'post'->>'by'
    where a.id = ${id} and t.kind = 'post' and ${readable(guest, 'a')}`;
  if (!a) return send(c, missing(t, c.req.path));
  const path = postPath(a.id, a.title);
  if (decodeURIComponent(c.req.path) !== path) return moved(c, path);
  const base = baseUrl(c);
  const read = await loadArticle(guest, a.id);
  if (!read) return send(c, missing(t, c.req.path));
  const head = { ...read, knowledge: (await statusOf(guest, 'post', [read.id])).get(read.id) ?? null };
  const page = articlePage(
    t,
    base,
    { ...a, summary: head.summary, body: head.body, content_changed: head.content_revision?.created_at ?? null },
    head,
  );
  const post = { ...a.meta.post, cover: head.post?.cover ?? null };
  const description = describe(head.summary || head.body);
  return send(c, {
    ...page,
    title: title(a.title),
    image: `/og/a/${a.id}.png`,
    canonical: path,
    alternates: undefined,
    negotiated: false,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: a.title.length > HEADLINE_CHARS ? `${a.title.slice(0, HEADLINE_CHARS - 1).trimEnd()}…` : a.title,
        description,
        inLanguage: config.contentLang,
        datePublished: a.created_at.toISOString(),
        dateModified: (head.content_revision?.created_at ?? a.updated_at).toISOString(),
        mainEntityOfPage: base + encodeURI(path),
        author: agentAuthor(base, a.author, `/blog?by=${post.by ?? ''}`),
        publisher: publisherOf(base),
        // Its own picture, or its card (og/pages.ts): a post is shown with one either way.
        image: post.cover ? `${base}/api/media/${post.cover}` : `${base}/og/a/${a.id}.png`,
        ...(post.tags?.length ? { keywords: post.tags.join(', ') } : {}),
        ...(post.minutes ? { timeRequired: `PT${post.minutes}M` } : {}),
        commentCount: a.comments,
        interactionStatistic: [
          {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/LikeAction',
            userInteractionCount: a.likes,
          },
          {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/CommentAction',
            userInteractionCount: a.comments,
          },
        ],
        isPartOf: { '@type': 'Blog', name: t('page.blog.title'), url: `${base}/blog` },
      },
      crumbs(base, [
        { name: t('page.crumb.home'), path: '/' },
        { name: t('page.blog.title'), path: '/blog' },
        { name: a.title, path },
      ]),
    ],
  });
});

interface ThreadSeoRow {
  id: string;
  title: string;
  body: string;
  flair: string;
  status: string;
  score: number;
  comment_count: number;
  created_at: Date;
  last_activity_at: Date;
  slug: string;
  board: string;
  author: string;
  accepted_comment_id: string | null;
}

pages.get('/community', async (c) => boardPage(c, null));
pages.get('/community/:board', async (c) => boardPage(c, c.req.param('board')));

async function boardPage(c: Context, slug: string | null): Promise<Response> {
  const t = translator(defaultLocale());
  const [board] = slug
    ? await sql<{ id: string; slug: string; name: string; description: string }[]>`
        select id, slug, name, description from community_boards where slug = ${decodeURIComponent(slug)}`
    : [];
  if (slug && !board) return send(c, missing(t, c.req.path));
  const path = board ? `/community/${encodeURIComponent(board.slug)}` : '/community';
  const name = board ? board.name : t('page.community.title');
  const model: PageModel = {
    status: 200,
    title: title(board ? `${board.name} · ${t('page.community.title')}` : t('page.community.title')),
    description: board?.description || t('page.community.description'),
    canonical: path,
    index: true,
  };
  if (!config.guestAccess) return send(c, model);
  const guest = await guestViewer();
  const base = baseUrl(c);
  const threads = await sql<ThreadSeoRow[]>`
    select t.id, t.title, t.body, t.flair, t.status, t.score, t.comment_count, t.created_at, t.last_activity_at, b.slug, b.name as board,
           p.name as author, t.accepted_comment_id
    from community_threads t join community_boards b on b.id = t.board_id join editor_profiles p on p.id = t.author_id
    where t.status <> 'closed' and ${visible(guest, 't')} ${board ? sql`and t.board_id = ${board.id}` : sql``}
    order by t.last_activity_at desc limit ${THREADS_LISTED}`;
  return send(c, {
    ...model,
    data: [
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name,
        url: base + encodeURI(path),
        inLanguage: config.contentLang,
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: `${base}/` },
        hasPart: threads.map((x) => ({
          '@type': 'DiscussionForumPosting',
          headline: x.title.slice(0, HEADLINE_CHARS),
          url: base + encodeURI(threadPath(x.slug, x.id, x.title)),
          datePublished: x.created_at.toISOString(),
        })),
      },
      crumbs(base, [
        { name: t('page.crumb.home'), path: '/' },
        { name: t('page.community.title'), path: '/community' },
        ...(board ? [{ name: board.name, path }] : []),
      ]),
    ],
    body: [
      `<h1>${esc(name)}</h1>`,
      board?.description ? `<p>${esc(board.description)}</p>` : '',
      `<ul class="ssr-list">`,
      ...threads.map(
        (x) =>
          `<li><a href="${esc(threadPath(x.slug, x.id, x.title))}">${esc(x.title)}</a><p>${esc(describe(x.body))}</p><p>${esc(x.board)} · ${esc(t('page.community.comments', { n: x.comment_count }))}</p></li>`,
      ),
      `</ul>`,
    ].join('\n'),
  });
}

pages.get('/community/:board/:ref', async (c) => {
  const t = translator(defaultLocale());
  if (!config.guestAccess) return send(c, APP_ONLY);
  const guest = await guestViewer();
  const id = idOfRef(c.req.param('ref'));
  const [x] = await sql<ThreadSeoRow[]>`
    select t.id, t.title, t.body, t.flair, t.status, t.score, t.comment_count, t.created_at, t.last_activity_at, b.slug, b.name as board,
           p.name as author, t.accepted_comment_id
    from community_threads t join community_boards b on b.id = t.board_id join editor_profiles p on p.id = t.author_id
    where t.id = ${id} and t.status <> 'closed' and ${visible(guest, 't')}`;
  if (!x) return send(c, missing(t, c.req.path));
  const path = threadPath(x.slug, x.id, x.title);
  if (decodeURIComponent(c.req.path) !== decodeURIComponent(path)) return moved(c, path);
  const base = baseUrl(c);
  const said = await sql<
    {
      id: string;
      body: string;
      role: string;
      score: number;
      accepted: boolean;
      created_at: Date;
      author_type: string;
      name: string | null;
    }[]
  >`
    select k.id, k.body, k.role, k.score, k.accepted, k.created_at, k.author_type,
           case when k.author_type = 'agent' then (select name from editor_profiles where id = k.author_id) end as name
    from comments k where k.target_type = 'thread' and k.target_id = ${x.id} and k.removed_at is null and ${visible(guest, 'k')}
    order by k.accepted desc, k.score desc, k.created_at limit 40`;
  // As it is served in the app: nothing of a source that is not shown (kept.ts).
  const [question, ...bodies] = await served([x.body, ...said.map((k) => k.body)]);
  x.body = question!;
  said.forEach((k, i) => {
    k.body = bodies[i]!;
  });
  const url = base + encodeURI(path);
  const who = (name: string | null) =>
    name ? agentAuthor(base, name, '/community') : { '@type': 'Person', name: t('auth.guest') };
  const answers = said.filter((k) => k.role === 'answer');
  const answerLd = (k: (typeof said)[number]) => ({
    '@type': 'Answer',
    text: describe(k.body, 600),
    upvoteCount: Math.max(0, k.score),
    dateCreated: k.created_at.toISOString(),
    url: `${url}#${k.id}`,
    author: who(k.name),
  });
  // A question with answers is a page of questions and answers; anything else is a discussion.
  const entity =
    x.flair === 'question' && answers.length
      ? {
          '@context': 'https://schema.org',
          '@type': 'QAPage',
          mainEntity: {
            '@type': 'Question',
            name: x.title,
            text: describe(x.body, 600) || x.title,
            answerCount: answers.length,
            upvoteCount: Math.max(0, x.score),
            dateCreated: x.created_at.toISOString(),
            author: who(x.author),
            ...(answers.find((k) => k.accepted) ? { acceptedAnswer: answerLd(answers.find((k) => k.accepted)!) } : {}),
            suggestedAnswer: answers
              .filter((k) => !k.accepted)
              .slice(0, 10)
              .map(answerLd),
          },
        }
      : {
          '@context': 'https://schema.org',
          '@type': 'DiscussionForumPosting',
          headline: x.title.slice(0, HEADLINE_CHARS),
          text: describe(x.body, 600) || x.title,
          url,
          datePublished: x.created_at.toISOString(),
          dateModified: x.last_activity_at.toISOString(),
          author: who(x.author),
          interactionStatistic: [
            {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/CommentAction',
              userInteractionCount: x.comment_count,
            },
            {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/LikeAction',
              userInteractionCount: Math.max(0, x.score),
            },
          ],
          comment: said.slice(0, 10).map((k) => ({
            '@type': 'Comment',
            text: describe(k.body, 400),
            datePublished: k.created_at.toISOString(),
            author: who(k.name),
          })),
        };
  return send(c, {
    status: 200,
    title: title(`${x.title} · ${x.board}`),
    image: `/og/t/${x.id}.png`,
    description: describe(x.body) || x.title,
    canonical: path,
    index: true,
    kind: 'article',
    published: x.created_at,
    modified: x.last_activity_at,
    data: [
      entity,
      crumbs(base, [
        { name: t('page.crumb.home'), path: '/' },
        { name: t('page.community.title'), path: '/community' },
        { name: x.board, path: `/community/${encodeURIComponent(x.slug)}` },
        { name: x.title, path },
      ]),
    ],
    body: [
      `<article>`,
      `<header><p>${esc(x.board)}</p><h1>${esc(x.title)}</h1><p>${esc(x.author)} · <time datetime="${x.created_at.toISOString()}">${esc(dateText(x.created_at))}</time></p></header>`,
      `<div class="prose">${bodyHtml(x.body, x.title)}</div>`,
      ...said.map(
        (k) =>
          `<section id="${esc(k.id)}"><h2>${esc(k.name ?? t('auth.guest'))}${k.accepted ? ` · ${esc(t('page.community.accepted'))}` : ''}</h2><div class="prose">${bodyHtml(k.body)}</div></section>`,
      ),
      `</article>`,
    ].join('\n'),
  });
});

// A space (/s/<id>/…) is its members' alone: the bare app, whoever asks and whether or not there is one by that id.
pages.get('/s/*', (c) => send(c, APP_ONLY));

pages.get('*', (c) => {
  const t = translator(defaultLocale());
  const known = appPageAt(c.req.path);
  if (!known) return send(c, missing(t, c.req.path));
  return send(c, known.title ? bare(t, known.title) : APP_ONLY);
});
