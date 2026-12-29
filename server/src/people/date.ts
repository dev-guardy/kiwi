/** When a source of people is from: what days without a year are counted from, and which of two lists is the newer (people/). */
import { contentDate, type DocumentProfile } from '../ingest/profile.ts';

/** As its profile tells. A plan of a week or of a year is from when that begins. */
export const dateOf = (profile: DocumentProfile | null | undefined): string | null =>
  contentDate(profile ?? undefined)?.date ?? profile?.dates.period_covered?.value.from ?? null;

/** Of the days a source is said to be of where it is read, the one most say; of as many each, the latest. */
export function asOf(told: readonly string[]): string | null {
  const n = new Map<string, number>();
  for (const day of told) n.set(day, (n.get(day) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? null;
}

/** Whether some words tell a year: "2027", "'27", "27년", "FY27". A year a model gives that nothing tells is a guess. */
export function saysYear(words: string, year: number | string): boolean {
  const short = String(year).slice(2);
  return (
    words.includes(String(year)) || new RegExp(`(?:['’]|FY\\s?)${short}(?!\\d)|(?<!\\d)${short}\\s?년`, 'i').test(words)
  );
}
