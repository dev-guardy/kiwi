/** Text helpers shared by parsing, matching and search. */

/**
 * The letters an equation editor sets its variables in ("𝑡", "𝐇", "ℎ"): letters of their own to Unicode, which nobody can
 * type and no word is found by. They are the plain letters in another typeface, and are kept as those.
 */
const MATH_LETTERS = /[\u{1d400}-\u{1d7ff}\u210e]+/gu;
export const plainLetters = (s: string): string => s.replace(MATH_LETTERS, (run) => run.normalize('NFKC'));

/** Letters whose mark is a part of them to Unicode, as they are typed without a key for them. */
const BARE: Readonly<Record<string, string>> = {
  ...{ ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ħ: 'h', ŧ: 't', ı: 'i', ё: 'е' },
  ...{ ẞ: 'SS', Æ: 'AE', Œ: 'OE', Ø: 'O', Đ: 'D', Ð: 'D', Þ: 'TH', Ł: 'L', Ħ: 'H', Ŧ: 'T', Ё: 'Е' },
};
const BARED = new RegExp(`[${Object.keys(BARE).join('')}]`, 'gu');
/**
 * Latin and Greek letters without their marks, as a person types them on a keyboard that has none: "Müller" as "Muller",
 * "Đà Nẵng" as "Da Nang". For comparing what was typed with what is written, never for showing.
 */
export const unmarked = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/(?<=[\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu, '')
    .normalize('NFC')
    .replace(BARED, (c) => BARE[c]!);

/** Unicode-normalise and collapse whitespace; keeps line breaks. */
export function cleanText(s: string): string {
  return plainLetters(s.normalize('NFC'))
    .replace(/ | | | |　/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '') // zero-width space, non-joiner and joiner; byte order mark
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Whether a text has Korean letters in it. */
export const HANGUL = /\p{Script=Hangul}/u;
export const LATIN = /\p{Script=Latin}/u;

/**
 * Every mark Korean documents use as a middle dot. Two of them are not punctuation
 * to Unicode: "ㆍ" (U+318D) and its conjoining form "ᆞ" (U+119E) are the old vowel
 * letter araea, which word processors offer as the middle dot, and "․" (U+2024)
 * normalises to a full stop. Left alone, "접수ㆍ처리" and "접수·처리" compare as
 * different words, and "1․2급" reads as the decimal 1.2.
 */
export const MIDDLE_DOTS = /[\u318d\u119e\u00b7\u2027\uff65\u2024\u30fb\u2219\u2022\u22c5]/g;

/**
 * A name (a title, a passage's label) as it is shown: the marks Korean documents type for a middle
 * dot that are no middle dot to a typeface, "․" (U+2024, a dot leader on the baseline) and "ㆍ"/"ᆞ"
 * (the letter araea), become "·". On screen "주차․견인" reads as "주차.견인". The passages
 * themselves are quoted as printed.
 */
export const shownDots = (name: string): string => name.replace(/[\u2024\u318d\u119e]/g, '\u00b7');

/**
 * Normal form used to decide whether two pieces of source text are "the same".
 *
 * Only what carries meaning survives: letters and digits, plus the few marks that
 * change a number (decimal point, thousands comma, range, percent). Spacing,
 * quotation styles, middle-dot variants and paragraph markers (①, ②) differ
 * between a HWP file and its PDF export, and between two typesettings of an
 * unchanged clause; none of them is an amendment.
 */
export function normForHash(s: string): string {
  const t = s
    .replace(/[\u2460-\u2473\u3251-\u325f\u32b1-\u32bf]/g, '') // circled numbers
    .replace(MIDDLE_DOTS, '')
    .normalize('NFKC')
    .toLowerCase();
  let out = '';
  // The last sign kept, beside the text itself: asking a text being built for its last sign copies it whole each time,
  // and a wide table took seconds.
  let prev: string | undefined;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (isLetter(ch) || ('.,-~%'.includes(ch) && isDigit(prev) && (ch === '%' || isDigit(t[i + 1])))) {
      out += ch;
      prev = ch;
    }
  }
  return out;
}

const isDigit = (c: string | undefined): boolean => !!c && c >= '0' && c <= '9';
/** A letter or a figure of any script; the Latin and Hangul ones without asking the pattern. */
const isLetter = (c: string): boolean =>
  (c >= 'a' && c <= 'z') ||
  (c >= '가' && c <= '힣') ||
  isDigit(c) ||
  (c > '\x7f' && /[\p{L}\p{N}]/u.test(c)) ||
  (c >= 'A' && c <= 'Z');

/**
 * A name set as a page's title: one that opens with a plain lower-case word, as a source writes a term in running text
 * ("risk tolerance"), takes a capital, as a wiki's title does ("Risk tolerance"). A word cased on purpose ("iPhone",
 * "pH", "mRNA", "x86") and a name in another script are left as they are.
 */
export function asPageTitle(name: string): string {
  const word = /^\S+/u.exec(name)?.[0] ?? '';
  if (!/^\p{Script=Latin}/u.test(word) || !/^\p{Ll}/u.test(word) || /[\p{Lu}\p{Lt}\p{N}]/u.test(word)) return name;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Normal form for names: titles, aliases, slugs. */
export function normName(s: string): string {
  return s
    .replace(MIDDLE_DOTS, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_]+/g, '')
    .replace(/[“”"'‘’`「」『』《》〈〉<>()[\]{}.,:;!?·ㆍ・\-–—~]/g, '');
}

/** A source and a passage of it, named together. Where the passage's name is the title over again ("The report (p. 1)") or a part of it, it is said once. */
export function sourceAndPassage(title: string, label: string, between = ' '): string {
  if (!title || normName(label).startsWith(normName(title))) return label;
  return normName(title).includes(normName(label)) ? title : `${title}${between}${label}`;
}

/**
 * Cheap token estimate that is safe for Korean. Real tokenizers differ by model;
 * budgets built on this leave headroom rather than aim for exactness.
 */
export function estimateTokens(s: string): number {
  let hangul = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0x3040 && c <= 0x318f) ||
      (c >= 0x4e00 && c <= 0x9fff) ||
      (c >= 0x0e00 && c <= 0x0e7f)
    )
      hangul++;
    else other++;
  }
  return Math.ceil(hangul * 0.75 + other / 3.6);
}

/** A year, as a date in a note of amendments begins ("2026. 2. 4.", "2026-02-04"). */
const NOTE_DATE = String.raw`(?:19|20)\d{2}\s*[.\-/년]`;
/** Dates in angle brackets, with a word before them saying what was done: "<개정 2014. 3. 11., 2026. 2. 3.>", "<신설 2021. 4. 13.>". */
const DATED_NOTE = new RegExp(`[<〈]\\s*(?:\\p{L}+\\s*){0,3}${NOTE_DATE}[^<>〈〉\\p{L}]*[>〉]`, 'gu');
/** A line that is nothing but a note in square brackets: "[전문개정 2011. 5. 24.]", "[종전 제17조의2는 제17조의3으로 이동 <2023. 10. 31.>]". */
const NOTE_LINE = /^[ \t]*\[[^\]\n]*\][ \t]*$/gm;

/**
 * A line too long to keep whole, cut where a sentence ends (after its full stop, never the stop of a number
 * or a date: "3. 5.") and the marks of its notes ("있다.¹"), or, failing that, at a space.
 */
export function cutLine(line: string, limit: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > limit) {
    const head = rest.slice(0, limit);
    const stops = [...head.matchAll(/(?<!\d)[.!?。][⁰¹²³⁴-⁹⁺⁻⁽⁾,]*(?=\s)/g)];
    const stop = stops.length ? stops[stops.length - 1]!.index! + stops[stops.length - 1]![0].length : -1;
    const space = head.lastIndexOf(' ');
    const at = stop > limit / 2 ? stop : space > limit / 2 ? space : limit;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * A provision without the notes a statute book sets after it: when a paragraph was amended or added, and what number
 * the article had before. They are the history of the text and no part of what it says, so a page is not asked to
 * carry them: counted as figures a page left out, they had every page of a statute send for lines it already had, and
 * print the articles whole under itself besides. Pure.
 */
export const withoutHistory = (text: string): string =>
  text.replace(NOTE_LINE, (line) => (new RegExp(NOTE_DATE).test(line) ? '' : line)).replace(DATED_NOTE, '');

/** Character bigram set, for fuzzy similarity that works without a tokenizer. */
export function bigrams(s: string): Map<string, number> {
  const t = normForHash(s);
  const m = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Dice coefficient over character bigram multisets: 1 = identical, 0 = disjoint. */
export function diceSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let sizeA = 0;
  let sizeB = 0;
  let inter = 0;
  for (const v of a.values()) sizeA += v;
  for (const v of b.values()) sizeB += v;
  if (sizeA === 0 || sizeB === 0) return sizeA === sizeB ? 1 : 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const [g, n] of small) {
    const m = large.get(g);
    if (m) inter += Math.min(n, m);
  }
  return (2 * inter) / (sizeA + sizeB);
}

/**
 * Whether two strings are within `max` single-character edits of each other.
 * Stops as soon as the answer is known, so it is cheap for the short keys it is used on.
 */
export function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return false;
    prev = row;
  }
  return prev[b.length]! <= max;
}

/** Whether some stretch of `text` is `a` but for at most `max` letters put in, left out or changed. */
export function withinEditsInside(a: string, text: string, max: number): boolean {
  let prev = new Array<number>(text.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= text.length; j++) {
      const v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === text[j - 1] ? 0 : 1));
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return false;
    prev = row;
  }
  return Math.min(...prev) <= max;
}

/** The part of a text between two places, without half of a character (an emoji, a rare syllable) at either end. */
export function between(s: string, from: number, to: number): string {
  const inside = (at: number) =>
    at > 0 && at < s.length && /[\udc00-\udfff]/.test(s[at]!) && /[\ud800-\udbff]/.test(s[at - 1]!);
  const start = Math.max(0, from);
  const end = Math.max(start, Math.min(s.length, to));
  return s.slice(inside(start) ? start + 1 : start, inside(end) ? end - 1 : end);
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${between(s, 0, max - 1)}…`;
}

/**
 * The opening of a text as one run of words, at most `max` characters: cut at the end of a word
 * (unless the last word is most of what is left), with an ellipsis when anything was cut.
 */
export function openingWords(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, Math.max(0, max - 1));
  const end = cut.lastIndexOf(' ');
  return `${(end > max * 0.6 ? cut.slice(0, end) : cut).replace(/[\s,.;:·]+$/, '')}…`;
}

/** A writing system, as far as telling whether two texts can be compared letter by letter needs it. */
export type Script = 'hangul' | 'han' | 'latin' | 'cyrillic' | 'arabic' | 'other';

const SCRIPTS: Array<[Script, RegExp]> = [
  ['hangul', /\p{Script=Hangul}/gu],
  // Japanese is written in both, Chinese in the first alone: one family for this purpose.
  ['han', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['latin', /\p{Script=Latin}/gu],
  ['cyrillic', /\p{Script=Cyrillic}/gu],
  ['arabic', /\p{Script=Arabic}/gu],
];

/**
 * The script most of a text's letters are written in; undefined for a text with no letters. A Korean
 * sentence with a few English names in it is Korean, and a table of figures under English labels is not.
 */
export function scriptOf(text: string): Script | undefined {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return undefined;
  let best: Script = 'other';
  let most = 0;
  let counted = 0;
  for (const [script, re] of SCRIPTS) {
    const n = text.match(re)?.length ?? 0;
    counted += n;
    if (n > most) [best, most] = [script, n];
  }
  return letters - counted > most ? 'other' : best;
}

/**
 * A highlight as a line to read: the markdown a post is written in taken off (a list's dashes, a heading's hashes,
 * emphasis; an item's number is kept, it may be what a rule's clause is called by), its lines run together, and words
 * the highlighter marked piece by piece marked once.
 */
export function plainSnippet(html: string): string {
  return html
    .replace(/^[ \t]*(?:[-*+]|#{1,6}|>)[ \t]+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/<\/mark>(\s?)<mark>/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** References to where entries are, at the least, for a text to be an index. */
const INDEX_REFERENCES = 8;
/** An index has a reference to every this many letters, or more often. */
const INDEX_LETTERS = 40;

/**
 * Whether a passage is an index: entries each followed by where they are, as a volume and a page ("… 대출 대상인지
 * 23-41"), one reference to every forty letters or so. Prose cites a page now and then; an index does after every entry.
 * A phone book has as many numbers with a dash in them ("02-555-0142"), and so has a rota that writes its days so ("12-29"):
 * neither is an index.
 */
export function indexLike(text: string): boolean {
  const references = [...text.matchAll(/(?<![\d.,-])(\d{1,2})-(\d{1,3})(?![\d.,-])/g)];
  if (references.every(([, month, day]) => Number(month) <= 12 && Number(day) <= 31)) return false;
  return references.length >= INDEX_REFERENCES && references.length * INDEX_LETTERS >= text.replace(/\s+/g, '').length;
}

/**
 * Whether a passage is a listing (an index, a table of contents) rather than text: runs of dot leaders between its
 * entries and the pages they are on make up much of it ("건축물에 ········ 33-197"), or an entry and its pages stand
 * among words scattered one or two to a line, an index read out of its columns. The web reader folds one it shows
 * (web: components/ArticleBody.tsx, listingLike).
 */
export function listingLike(text: string): boolean {
  if (indexLike(text)) return true;
  const leaders = text.match(/[·.…‥ㆍ]{6,}/g) ?? [];
  if (leaders.length === 0) return false;
  // Leaders make up much of it: a fifth with two or more entries, a third with one.
  const dots = leaders.reduce((n, l) => n + l.length, 0);
  if (dots >= text.replace(/\s+/g, '').length * (leaders.length >= 2 ? 0.2 : 0.3)) return true;
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length >= 6 && lines.filter((l) => [...l].length <= 6).length >= lines.length * 0.5;
}
