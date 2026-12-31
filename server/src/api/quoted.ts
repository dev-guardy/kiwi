/**
 * A passage a page shows whole ("{{원문:…}}"), in the page as the server sends it: the box with its name and its text, or
 * the picture, where the app will draw them (web: components/ArticleBody.tsx, Verbatim and Figure). Left out, a section
 * that is nothing but such a passage was a heading over nothing until the app had loaded, and what stood under it then
 * jumped down (2026-12-28).
 *
 * The app reads a passage's lines much more closely (charts, notes, lists by their marks); here a line is a line and a
 * row is a row.
 */

import type { Translate } from '../i18n/index.ts';
import { PICTURE } from '../parse/cell-pictures.ts';
import { fencesOf } from '../util/code.ts';
import { esc } from '../util/html.ts';
import { rowCells } from '../util/table.ts';
import { listingLike, shownDots } from '../util/text.ts';
import { codeHtml, keepTogether } from './typeset.ts';

export interface Quoted {
  id: string;
  label?: string | null;
  text?: string;
  page?: number | null;
  page_end?: number | null;
  doc_format?: string | null;
  media?: { width: number; height: number } | null;
}

/** A longer passage starts closed, as in the app; the text of a very long one comes with the app. */
const OPEN_CHARS = 900;
const SENT_CHARS = 6000;
const ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|[\s:|-]*-[\s:|-]*\|\s*$/;
/** The place at the end of a label ("(3–5쪽)", "(p. 3)"): said from the passage's own page instead. */
const PLACE = /\s*\((?:\d+(?:[–-]\d+)?쪽|pp?\. ?\d+(?:[–-]\d+)?)\)\s*$/;
const CHEVRON_14 =
  '<svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"></path></svg>';

const squash = (s: string) => s.replace(/\s+/g, '');

/** The passage's lines, without the name it opens with: the box says it. */
function linesOf(q: Quoted): string[] {
  const lines = (q.text ?? '').replace(PICTURE, '').split('\n');
  const name = squash((q.label ?? '').replace(PLACE, ''));
  const first = lines[0] ?? '';
  if (!name || !squash(first).startsWith(name)) return lines;
  let seen = 0;
  let at = 0;
  for (; at < first.length && seen < name.length; at++) if (!/\s/.test(first[at]!)) seen++;
  const rest = first.slice(at).trim();
  return rest ? [rest, ...lines.slice(1)] : lines.slice(1);
}

const classOf = (line: string): string =>
  /^\s*(?:제\d+조|[①-⑳])/.test(line)
    ? 'clause'
    : /^\s*\d{1,2}\.\s/.test(line)
      ? 'item'
      : /^\s*[가-하]\.\s/.test(line)
        ? 'subitem'
        : '';

function textHtml(lines: string[]): string {
  const out: string[] = [];
  const code = fencesOf(lines);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.trim()) continue;
    const block = code[i];
    if (block) {
      out.push(codeHtml(lines.slice(block.from, block.to + 1).join('\n')));
      i = block.to;
      continue;
    }
    if (!ROW.test(lines[i]!)) {
      const cls = classOf(lines[i]!);
      out.push(`<p${cls ? ` class="${cls}"` : ''}>${keepTogether(esc(lines[i]!.trim()))}</p>`);
      continue;
    }
    const rows: string[] = [];
    for (; i < lines.length && ROW.test(lines[i]!); i++)
      if (!RULE.test(lines[i]!))
        rows.push(
          `<tr>${rowCells(lines[i]!)
            .map((c) => `<td>${keepTogether(esc(c))}</td>`)
            .join('')}</tr>`,
        );
    i--;
    // The frame that scrolls it sideways is put round every table of the page at once (seo.ts, articlePage).
    out.push(`<table><tbody>${rows.join('')}</tbody></table>`);
  }
  return out.join('');
}

/** Where it is in its file, as the app says it: "12쪽", "슬라이드 3". */
function placeOf(t: Translate, q: Quoted): string {
  if (!q.page) return '';
  const f = (q.doc_format ?? '').toLowerCase();
  if (/^(xlsx?|ods)$/.test(f)) return '';
  const to = q.page_end && q.page_end > q.page ? q.page_end : undefined;
  const unit = /^(pptx?|odp|key)$/.test(f) ? 'slide' : 'page';
  return to
    ? t(unit === 'slide' ? 'page.place.slides' : 'page.place.pages', { from: q.page, to })
    : t(unit === 'slide' ? 'page.place.slide' : 'page.place.page', { n: q.page });
}

/** The passage as the page shows it; '' where it has nothing to show. `cite`: its mark, a link to it in its source. */
export function quotedHtml(t: Translate, q: Quoted, cite: string): string {
  if (q.media) {
    const src = `/api/media/${esc(q.id)}`;
    const caption = (q.text ?? '')
      .split('\n')[0]!
      .replace(/^\[그림\]\s*/, '')
      .trim();
    return `<div class="article-figure"><figure class="seg-figure compact"><a href="${src}"><img src="${src}?w=760" width="${q.media.width}" height="${q.media.height}" loading="lazy" decoding="async" alt="${esc(caption)}"></a>${caption ? `<figcaption>${esc(caption)}</figcaption>` : ''}</figure><div class="figure-source">${cite}</div></div>`;
  }
  const lines = linesOf(q);
  if (!lines.some((l) => l.trim())) return '';
  const place = placeOf(t, q);
  const label = shownDots((q.label ?? '').replace(PLACE, '')).trim();
  const name = label && place ? `${label} (${place})` : label || place;
  const listing = listingLike(q.text ?? '');
  const open = !listing && (q.text ?? '').length < OPEN_CHARS;
  return (
    `<div class="verbatim${open ? ' open' : ''}"><div class="verbatim-head">${cite}` +
    `<button type="button" class="verbatim-toggle" aria-expanded="${open}"><span class="verbatim-what">` +
    `<span class="verbatim-name">${esc(name)}</span><span class="tag">${esc(t(listing ? 'page.article.listing' : 'page.article.verbatim'))}</span></span>${CHEVRON_14}</button></div>` +
    `<div class="verbatim-body"${open ? '' : ' hidden="until-found"'}>${(q.text ?? '').length <= SENT_CHARS ? `<div class="seg-text">${textHtml(lines)}</div>` : ''}</div></div>`
  );
}
