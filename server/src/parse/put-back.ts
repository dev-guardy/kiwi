/**
 * What a reader that keeps a file's structure missed, put back from a reading of the same file that keeps its text: the
 * HWP engine's text export (parse/hwp.ts), a Word document's paragraphs and text boxes in their order (docx-parts.ts).
 */
import type { Line } from './types.ts';

const lettersOf = (t: string) => t.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
const trigramsOf = (t: string): string[] => {
  const l = [...lettersOf(t)];
  const out: string[] = [];
  for (let i = 0; i + 3 <= l.length; i++) out.push(l[i]! + l[i + 1]! + l[i + 2]!);
  return out;
};
/** How far ahead of the last place found a line of the export is looked for in the reading. */
const LOOK_AHEAD = 400;

/**
 * Put back into `lines` the lines of the text export the reading lacks: those most of whose letters the reading does
 * not have anywhere. Each goes after the line of the reading that holds the last line of the export before it, so the
 * file's order is kept; a line the reading has elsewhere is not added twice. Returns how many were put back.
 */
export function putBack(lines: Line[], exported: readonly string[]): number {
  if (!exported.length) return 0;
  const have = new Set(lines.flatMap((l) => trigramsOf(l.text)));
  const keys = lines.map((l) => lettersOf(l.text));
  let place = -1;
  const after = new Map<number, string[]>();
  for (const e of exported) {
    const k = lettersOf(e);
    if (k.length < 2) continue;
    const grams = trigramsOf(e);
    const held = grams.length
      ? grams.filter((g) => have.has(g)).length / grams.length
      : keys.some((x) => x.includes(k))
        ? 1
        : 0;
    if (held >= 0.8) {
      for (let i = Math.max(0, place); i < Math.min(keys.length, Math.max(0, place) + LOOK_AHEAD); i++)
        if (keys[i]!.includes(k)) {
          place = i;
          break;
        }
      continue;
    }
    after.set(place, [...(after.get(place) ?? []), e]);
    for (const g of grams) have.add(g);
  }
  let added = 0;
  for (const [at, texts] of [...after].sort((a, b) => b[0] - a[0])) {
    const page = lines[Math.max(0, at)]?.page;
    lines.splice(at + 1, 0, ...texts.map((text) => ({ text, apart: true, ...(page ? { page } : {}) })));
    added += texts.length;
  }
  return added;
}
