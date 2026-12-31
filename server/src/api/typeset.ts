import { codeOf } from '../util/code.ts';
import { esc } from '../util/html.ts';

/**
 * What must not be parted by the end of a line, kept on one, in the text of some HTML (never in its tags): a word and
 * the middle dot after it, a closing mark and the particle after it (20%면), a figure and its unit, a model's name. As
 * the app sets it (web/src/unparted.ts, which says why); nothing invisible is added.
 */
const CLOSING = '%‰％°℃℉′″)）\\]」』〉》】〕”’…㎀-㏟';
const UNIT = new RegExp(
  `[^\\s·・ㆍ<>]+ ?[·・ㆍ]|\\d?[${CLOSING}]+[가-힣]+|\\d ?[A-Za-zµμ㎀-㏟]{1,4}/[A-Za-z㎀-㏟]{1,4}|\\d[㎀-㏟]|[A-Za-z]-\\d|[가-힣][~∼～](?=[가-힣])`,
  'g',
);
/** Bold words or a link of at most 16 letters ending in a closing mark, and the particle after them. */
const CLOSED_WORDS = new RegExp(`<(strong|a)\\b[^>]*>[^<]{0,15}[${CLOSING}]</\\1>[가-힣]+`, 'g');
export const keepTogether = (html: string): string =>
  html
    .replace(
      /(^|>)([^<]+)/g,
      (_m, lead: string, text: string) => lead + text.replace(UNIT, (unit) => `<span class="nb">${unit}</span>`),
    )
    .replace(CLOSED_WORDS, (unit) => `<span class="nb">${unit}</span>`)
    // The dot between two links ("A · B") stays with the first.
    .replace(/(<\/(?:a|strong|span|code)>) (?=[·・ㆍ])/g, '$1\u00a0');

/** A piece of code as HTML, as Markdown sets it in the app: between lines of its own, or among the words of a line. */
export const codeHtml = (held: string): string => {
  const { code, block, lang } = codeOf(held);
  if (!block) return `<code>${esc(code.replaceAll('\\|', '|'))}</code>`;
  return `<div class="code-block"><pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${esc(code)}\n</code></pre></div>`;
};
