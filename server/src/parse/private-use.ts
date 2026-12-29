/**
 * Characters only one maker's fonts can show, read as the ones they are drawn as.
 *
 * The Korean word processor keeps its own signs and the letters of old Korean at private-use code points: the brackets
 * of a book's name, a numeral in a box, the seal beside a signature, the "한" of its own name. Anywhere else they are an
 * empty box to a reader, a word nobody can find ("글 2010" for "한글 2010"), and a title without its brackets. The
 * engine that draws such a file knows most of them; the rest it leaves are given here.
 */
import { codePoint } from 'dingbat-to-unicode';
import { log } from '../util/log.ts';
import { loadRhwp } from './rhwp.ts';
import type { Line } from './types.ts';

const PRIVATE = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const EACH_PRIVATE = new RegExp(PRIVATE.source, 'gu');

/** A numeral in a box ("󰊱 추진 배경") as one in a ring: no numeral in a box is written anywhere else. */
const BOXED_ONE = 0xf02b1;
const RINGED = '①②③④⑤⑥⑦⑧⑨⑩';
const KNOWN = new Map<string, string>([
  // The old "한" the word processor writes its own name with.
  ['\uf53a', '한'],
  // The bullet of the Symbol font.
  ['\uf0b7', '•'],
  // The seal beside a name.
  ['\u{f012b}', '㊞'],
  // The box before a choice.
  ['\u{f02ea}', '□'],
  ['\u{f0850}', '‘'],
  ['\u{f0851}', '’'],
  ...[...RINGED].map((ring, i): [string, string] => [String.fromCodePoint(BOXED_ONE + i), ring]),
]);
/** The same name, its "한" typed as one sign or in the letters of old Korean, in a file of any kind. */
const OWN_NAME = /(?:\uf53a|\u1112\u119e\u11ab)(?=\s?(?:글|컴|소프트|오피스))/gu;
/** What a PDF gives for a glyph its map leaves out: the word processor's own bullets, boxed numerals and seals. */
const LOST = '\uf000';
/** At the head of a line or of a table's cell, or before a word in a line, it is a mark; anywhere else nothing can tell. */
const LOST_MARK = new RegExp(`(^|\\| )${LOST}+[ \\t]*(?=[^\\s|])|${LOST}+(?=\\s+[^\\s|])`, 'gmu');

/** Where symbol fonts keep their marks, and the word processor its signs: read in a file of any kind. The rest is old Korean. */
const isSign = (ch: string): boolean => {
  const code = ch.codePointAt(0)!;
  return (code >= 0xf020 && code <= 0xf0ff) || code >= 0xf0000;
};

/** A mark the engine has no table for, as the commonest of the symbol fonts draws it. */
const inWingdings = (c: string): string => {
  const place = c.codePointAt(0)! - 0xf000;
  return (place >= 0x20 && place <= 0xff && codePoint('Wingdings', place)?.string) || c;
};

/** What each character is drawn as, by the engine: itself where it knows none. */
async function drawn(chars: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const { HwpDocument } = await loadRhwp();
  const doc = HwpDocument.createEmpty();
  try {
    doc.createBlankDocument();
    // A few at a time, on one line of a page: what is drawn stands between the same marks.
    for (let i = 0; i < chars.length; i += AT_ONCE) {
      const some = chars.slice(i, i + AT_ONCE);
      const text = some.map((c) => `${c}|`).join('');
      doc.insertText(0, 0, 0, text);
      const shown = doc
        .renderPageHtml(0)
        .replace(/<style[\s\S]*?<\/style>/g, '')
        .replace(/<[^>]+>|\s+/g, '')
        .split('|');
      doc.deleteText(0, 0, 0, [...text].length);
      if (shown.length === some.length + 1) for (const [k, c] of some.entries()) out.set(c, shown[k] || c);
    }
  } finally {
    doc.free();
  }
  return out;
}
const AT_ONCE = 16;

/** Read before, by any file of this process. */
const seen = new Map<string, string>();

/**
 * Put what they are drawn as in place of the private-use characters of these lines. `old` reads the letters of old Korean
 * too, as only a file of the word processor has them there.
 */
export async function readPrivate(lines: readonly Line[], { old = false }: { old?: boolean } = {}): Promise<void> {
  for (const l of lines) if (/[\u119e\uf53a]/.test(l.text)) l.text = l.text.replace(OWN_NAME, '한');
  for (const l of lines)
    if (l.text.includes(LOST))
      l.text = l.text
        .replace(LOST_MARK, (_m, before?: string) => (before === undefined ? '•' : `${before}• `))
        .replaceAll(LOST, '');
  const own = lines.filter((l) => PRIVATE.test(l.text));
  if (!own.length) return;
  const known = (c: string) => KNOWN.get(c) ?? seen.get(c);
  const asked = [...new Set(own.flatMap((l) => l.text.match(EACH_PRIVATE) ?? []))].filter(
    (c) => (old || isSign(c)) && known(c) === undefined,
  );
  if (asked.length)
    try {
      for (const [c, as] of await drawn(asked)) seen.set(c, as === c ? inWingdings(c) : as);
    } catch (e) {
      log.debug('private-use characters could not be drawn', { error: String(e) });
    }
  for (const l of own)
    l.text = l.text.replace(EACH_PRIVATE, (c, at: number) => {
      const as = old || isSign(c) ? known(c) : undefined;
      if (as !== undefined && as !== c) return as;
      // A sign nobody has a table for that opens a line is its bullet, whatever it looks like.
      return at === 0 && isSign(c) && /^.{1,2}\s/su.test(l.text) ? '•' : c;
    });
}
