/**
 * The headings of a file of paragraphs (HWP, Word) by how they are printed.
 *
 * Hardly any Korean document marks its headings, and many a Word file does not: a writer sets them larger, in bold or in a
 * headline face, and goes on. Read without that, a dictionary of two hundred idioms was sixty passages named "3쪽", and the title of a plan, set in
 * large print inside a box, was no title. The file says how every letter is printed; from there the headings are found
 * as they are in a PDF (pdf-outline.ts).
 */
import { type PrintedLine, printedOutline } from './pdf-outline.ts';
import type { Line } from './types.ts';

/** How most of a paragraph is printed. */
export interface Print {
  /** In points. */
  size: number;
  /** The face, its weight said in its name as the fonts of a PDF say it. */
  font: string;
  /** The share of its letters printed so. */
  share: number;
  /** Set at the right margin: who signs, and when. */
  signed?: boolean;
  /** In a ruled box of its own beside its number: a heading. */
  boxed?: boolean;
}

/** One look of letters: a shape of the file's, or a style of the engine's HTML. */
export interface Look {
  size: number;
  font: string;
}

export const lookOf = (family: string, size: number, bold: boolean): Look => ({
  size,
  font: bold ? `${family}-Bold` : family,
});

/** What is said of a heading in brackets at its end, often in smaller print: "□ 등대 보수(3,180백만원)". */
const ASIDE_AT_END = /^(.*\S)\s*[(（][^()（）]*[)）]\s*$/su;

/** The look most of a paragraph is printed in, by the letters of each stretch of it. */
export function printOf(stretches: ReadonlyArray<readonly [text: string, look: Look | undefined]>): Print | undefined {
  const by = new Map<string, { look: Look; letters: number }>();
  let all = 0;
  // Judged without the brackets at its end.
  let room = ASIDE_AT_END.exec(stretches.map(([text]) => text).join(''))?.[1]?.length ?? Number.POSITIVE_INFINITY;
  for (const [text, look] of stretches) {
    const letters = text.slice(0, Math.max(0, room)).match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    room -= text.length;
    if (!letters || !look || !(look.size > 0)) continue;
    all += letters;
    const key = `${look.size} ${look.font}`;
    const seen = by.get(key);
    if (seen) seen.letters += letters;
    else by.set(key, { look, letters });
  }
  const most = [...by.values()].sort((a, b) => b.letters - a.letters)[0];
  return most ? { ...most.look, share: most.letters / all } : undefined;
}

/** A line this much larger than the text is known by its size (`Line.scale`). */
const LARGE = 1.2;

/** Mark what of a file's lines is a heading by its print, and how much larger than the text the large ones are. */
export function markPrinted(lines: Line[], prints: ReadonlyMap<Line, Print>): void {
  if (!prints.size) return;
  const letters = new Map<number, number>();
  for (const l of lines) {
    const p = prints.get(l);
    if (p) letters.set(p.size, (letters.get(p.size) ?? 0) + (l.text.match(/\p{L}/gu)?.length ?? 0));
  }
  const body = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  if (!body) return;
  for (const l of lines) {
    const p = prints.get(l);
    const scale = p ? Math.round((p.size / body) * 10) / 10 : 0;
    if (scale >= LARGE) l.scale = scale;
  }
  const outline = printedOutline(
    lines.map((l): PrintedLine => {
      const p = prints.get(l);
      return {
        text: l.text,
        page: l.page ?? 1,
        rel: 0,
        ...(p ? { size: p.size || body, font: p.font, share: p.share } : {}),
        ...(l.table || l.figure ? { aside: true } : {}),
        ...(p?.signed ? { echo: true } : {}),
        ...(p?.boxed ? { boxed: true } : {}),
      };
    }),
    { paragraphs: true },
  );
  for (const h of outline.headings) lines[h.from]!.printed = h.level;
}
