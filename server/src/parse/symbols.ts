/**
 * Marks typed in a symbol font (Wingdings, Symbol, Webdings). The file keeps them as positions in the font, which mean
 * nothing anywhere else: a tick, an arrow or an "α" is a private-use character, or the letter that stands at that
 * position in a font of letters. They are read as the characters they are drawn as; one of a font nobody has a table
 * for is dropped, since nothing can show it.
 */
import { codePoint } from 'dingbat-to-unicode';

/** Where symbol fonts keep their characters: the last 256 private-use places before U+F100. */
const FONT_PAGE = 0xf000;

/** The symbol font a font's name means, as the table names it ("Wingdings-Regular", "SymbolMT"). */
export function symbolFont(font: string | undefined): string | undefined {
  const [, name, number = ''] =
    /^(symbol|wingdings|webdings)[ -]?([23])?(?:mt)?(?:[ ,-]?(?:regular|normal|bold|italic|oblique))*$/i.exec(
      font?.trim() ?? '',
    ) ?? [];
  if (!name) return undefined;
  return `${name[0]!.toUpperCase()}${name.slice(1).toLowerCase()}${number && ` ${number}`}`;
}

/** The table gives a mark by its exact drawing; these are the ones a document's text is written and searched with. */
const PLAIN = new Map<string, string>([
  ['⚫', '●'],
  ['⚪', '○'],
  ['◼', '■'],
  ['🞎', '□'],
  ['🞏', '□'],
  ['❑', '□'],
  ['❒', '□'],
  ['∙', '·'],
  ['⮚', '➢'],
  ['🗹', '☑'],
  ['🗷', '☒'],
  ...[...'🡨🡪🡩🡫'].map((c, i): [string, string] => [c, '←→↑↓'[i]!]),
  ...[...'🡸🡺🡹🡻'].map((c, i): [string, string] => [c, '←→↑↓'[i]!]),
  ['🄋', '⓪'],
  ...[...'➀➁➂➃➄➅➆➇➈➉'].map((c, i): [string, string] => [c, '①②③④⑤⑥⑦⑧⑨⑩'[i]!]),
  ['🄌', '⓿'],
  ...[...'➊➋➌➍➎➏➐➑➒➓'].map((c, i): [string, string] => [c, '❶❷❸❹❺❻❼❽❾❿'[i]!]),
]);
const drawnAs = (font: string, place: number): string | undefined => {
  const mark = codePoint(font, place)?.string;
  return mark && (PLAIN.get(mark) ?? mark);
};

export function symbolText(text: string, font: string | undefined): string {
  const known = symbolFont(font);
  if (!/[\uf000-\uf0ff]/.test(text) && !(known && text.length === 1)) return text;
  return [...text]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      const place = code >= FONT_PAGE && code <= FONT_PAGE + 0xff ? code - FONT_PAGE : code;
      if (place === code && !known) return ch;
      return drawnAs(known ?? '', place) ?? (place === code ? ch : '');
    })
    .join('');
}

/** What the Windows code page writes at 0x80–0x9F, in order: the letters a position there is taken for. */
const WINDOWS = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/**
 * The text a PDF gives for a run in a face of Wingdings: where its map takes the font's positions for those of the
 * Windows code page, a middle dot comes as "ž" ("수립ž운영") and the numerals in rings as "‚ ƒ „ …". A run of more than a
 * few is words, whatever the face is called; "•" is left, as most maps that give it mean it.
 */
export function wingdingsText(text: string, face: string | undefined): string {
  const font = symbolFont(face);
  if (!font || font === 'Symbol' || [...text.trim()].length > 3) return text;
  return [...text]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      const at = ch === '•' ? -1 : WINDOWS.indexOf(ch);
      const place = at >= 0 ? 0x80 + at : code >= FONT_PAGE && code <= FONT_PAGE + 0xff ? code - FONT_PAGE : code;
      return (place > 0x20 && place <= 0xff && drawnAs(font, place)) || ch;
    })
    .join('');
}
