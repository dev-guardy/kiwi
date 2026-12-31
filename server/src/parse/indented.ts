/**
 * Program text set in by four spaces, as Markdown was written before it had fences: "Install it:", an empty line and
 * "    make lamps". The parser of Markdown is told to take no such block for code, since people set in the items of an item
 * the same way, and an address, and the first line of a paragraph. So the ones that are code are given their fences here.
 * Without them "    # light the lamps" was a heading of the page, and the lines under it its text.
 */

/** A mark that opens an item, and what stands under it is set in as far as its words. */
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(?=\S)/;
/** The marks people set before the points of a text, which open no program. */
const POINT = /^\s*(?:[-*+•◦○●▪■□·※]|\d{1,9}[.)]|[①-⑳]|\(?[가-힣a-z]\)|[가-힣]\.)\s/u;
/** A block between fences, which an item may open with its first words; a line that ends its own ticks opens none. */
const FENCE_OPENS = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSES = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/;
const HEADING = /^ {0,3}#{1,6}\s/;
/** Markup that goes on over empty lines until it is closed, by what closes it. */
const MARKUP: Array<[RegExp, RegExp]> = [
  [/<!--(?!.*-->)/, /-->/],
  [/^ {0,3}<(?:pre|script|style|textarea)\b(?!.*<\/)/i, /<\/(?:pre|script|style|textarea)>/i],
];
/** Signs a program or a command is written with, and a sentence hardly. */
const SIGNS =
  /[{}<>$|\\=;_├└│┌[\]]|[-+]{3}|^\s*(?:[#%>/.@]|\/\/|--)|\s(?:--?\w|#\s)|["'\s]\/\w|\w\(|\w[/:.]\w|\w\)$|^\s*[)]/;
const EASTERN = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** A line of this many words and none of those signs is of a sentence. */
const SENTENCE_WORDS = 6;
/** The line a command is typed on. */
const TYPED = /^\s*[$#%>]\s/;
/** Text set in further than this past where code begins is centred, as the title of a licence is; a drawing is not. */
const CENTRED = 8;

const widthOf = (line: string): number => {
  let n = 0;
  for (const c of line) {
    if (c === ' ') n++;
    else if (c === '\t') n += 4 - (n % 4);
    else break;
  }
  return n;
};
/** The line without so much of its indent. */
const dedent = (line: string, by: number): string => {
  const width = widthOf(line);
  return width <= by ? line.trimStart() : ' '.repeat(width - by) + line.trimStart();
};

const isProse = (line: string): boolean =>
  !SIGNS.test(line) && (EASTERN.test(line) || line.trim().split(/\s+/).length >= SENTENCE_WORDS);

/** Whether lines set in so far are a program and not text somebody set in. */
function isProgram(block: readonly string[], from: number): boolean {
  const said = block.filter((l) => l.trim());
  if (POINT.test(said[0]!) || isProse(said[0]!)) return false;
  if (Math.min(...said.map(widthOf)) > from + CENTRED && said.filter((l) => SIGNS.test(l)).length * 2 <= said.length)
    return false;
  return TYPED.test(said[0]!) || said.filter(isProse).length * 2 < said.length;
}

/** The text with fences round the programs that are only set in. */
export function withFences(text: string): string {
  if (!/^(?: {4}| {0,3}\t)[ \t]*\S/m.test(text)) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let fence: string | undefined;
  let closes: RegExp | undefined;
  /** Where the words of the items begin that what follows may belong to, one in another. */
  const items: number[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (fence) {
      const mark = FENCE_CLOSES.exec(line)?.[1];
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
      out.push(line);
      i++;
      continue;
    }
    if (closes) {
      if (closes.test(line)) closes = undefined;
      out.push(line);
      i++;
      continue;
    }
    fence = FENCE_OPENS.exec(line)?.[1];
    closes = fence ? undefined : MARKUP.find(([opens]) => opens.test(line))?.[1];
    const above = lines[i - 1] ?? '';
    const width = widthOf(line);
    const item = ITEM.exec(line);
    // What stands less far in than an item's words is not under it, once a line was left empty; another item never is.
    if (line.trim() && (item || !above.trim() || HEADING.test(line)))
      while (items.length && width < items.at(-1)!) items.pop();
    const under = items.at(-1) ?? 0;
    const from = under + 4;
    if (!fence && line.trim() && (!above.trim() || HEADING.test(above)) && width >= from) {
      let end = i + 1;
      while (end < lines.length && (!lines[end]!.trim() || widthOf(lines[end]!) >= from)) end++;
      while (!lines[end - 1]!.trim()) end--;
      const block = lines.slice(i, end);
      if (isProgram(block, from)) {
        const longest = Math.max(2, ...block.flatMap((l) => l.match(/`+/g)?.map((t) => t.length) ?? []));
        const pad = ' '.repeat(under);
        const ticks = pad + '`'.repeat(longest + 1);
        out.push(ticks, ...block.map((l) => (l.trim() ? pad + dedent(l, from) : '')), ticks);
        i = end;
        continue;
      }
    }
    if (item) items.push(width + item[2]!.length + (item[3]!.length > 4 ? 1 : item[3]!.length));
    out.push(line);
    i++;
  }
  return out.join('\n');
}
