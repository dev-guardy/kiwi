/**
 * The books of a work and their chapters, where the file marks both as headings of one kind. "Book II" and "Chapter I"
 * set in one style, or "제2편" and "제1장", say by their own words which holds the other. Taken as they are marked, the
 * chapter ended the book it opens: five passages were called "Chapter I" and none of them said of which book. Pure.
 */
import type { CutLine } from './turns.ts';

/** From what holds to what is held, in each language a part is named in. */
const RANKS = [
  /^(?:volume|vol\.)\s/i,
  /^book\s/i,
  /^제\s*[\dⅠ-Ⅻ]+\s*[편권]|^第\s*[\d一二三四五六七八九十]+\s*[編编篇卷巻]/,
  /^part\s/i,
  /^제\s*[\dⅠ-Ⅻ]+\s*부(?![가-힣])|^第\s*[\d一二三四五六七八九十]+\s*部/,
  /^chapter\s/i,
  /^제\s*[\dⅠ-Ⅻ]+\s*장|^第\s*[\d一二三四五六七八九十]+\s*章/,
  /^section\s/i,
  /^제\s*[\dⅠ-Ⅻ]+\s*절|^第\s*[\d一二三四五六七八九十]+\s*[節节]/,
];
const NUMBERED =
  /^(?:\p{L}+\.?\s+)(?:\d{1,3}|[IVXLC]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten)(?![\p{L}\p{N}])|^[제第]/iu;

/** Where the kind of part a line names comes among those that hold one another; -1 where it names none. */
export const rankOf = (text: string): number => {
  const t = text.trim();
  return NUMBERED.test(t) ? RANKS.findIndex((r) => r.test(t)) : -1;
};

/** The lines with each kind of part under the one that holds it; as they are where each has a level of its own. */
export function byRank(lines: CutLine[]): CutLine[] {
  const heads = lines.flatMap((l, at) => (l.heading ? [{ at, level: l.heading, rank: rankOf(l.text) }] : []));
  const down = new Map<number, number>();
  for (const level of [...new Set(heads.map((h) => h.level))].sort((a, b) => a - b)) {
    const own = heads.filter((h) => h.level === level && h.rank >= 0);
    const ranks = [...new Set(own.map((h) => h.rank))]
      .sort((a, b) => a - b)
      // One that comes before any it could be held by is not held: a preface called a chapter.
      .filter((r, _k, all) => r === all[0] || own.findIndex((h) => h.rank === r) > own.findIndex((h) => h.rank < r));
    if (ranks.length < 2 || own.filter((h) => h.rank !== ranks[0]).length < 2) continue;
    const steps = ranks.length - 1;
    for (const h of heads) {
      const more = h.level > level ? steps : h.level === level ? Math.max(0, ranks.indexOf(h.rank)) : 0;
      if (more) down.set(h.at, (down.get(h.at) ?? 0) + more);
    }
  }
  return down.size ? lines.map((l, i) => (down.has(i) ? { ...l, heading: l.heading! + down.get(i)! } : l)) : lines;
}
