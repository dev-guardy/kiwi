/**
 * Values of one thing at different times that a line gives as if they held side by side.
 *
 * "외국인 지분율은 53.0% 또는 53.47%이다": three reports of February, April and July each give the share of their day, and
 * the page across them gave all three as alternatives, or as the ends of a range, and none with its date. Nothing in the
 * line is untrue to its passages, so neither the figures' check nor the verifier found fault with it. Code can tell: the
 * two values stand in passages of different dates, and neither passage has the other's.
 */
import { numberHaystack } from '../markup.ts';
import { inText } from './lines.ts';

/** Two values joined as alternatives or as the ends of a range: "53.0% 또는 53.47%", "164,800원(또는 173,800원)", "2.1~2.4". */
const SIDE_BY_SIDE =
  /(?<![\d.,])(\d[\d,]*(?:\.\d+)?)\s?[%\p{L}]{0,8}\s?\(?\s?(?:또는|혹은|내지|or|~|∼|–)\s?(\d[\d,]*(?:\.\d+)?)/gu;

/** The values of a line that stand so, each with the date of the source it is from; none is the usual answer. Pure. */
export function valuesOfDates(
  text: string,
  cited: ReadonlyArray<{ text: string; issued: string | null }>,
): Array<{ value: string; issued: string }> {
  const dated = cited.filter((c): c is { text: string; issued: string } => !!c.issued);
  if (new Set(dated.map((c) => c.issued)).size < 2) return [];
  const passages = dated.map((c) => ({ issued: c.issued, text: numberHaystack([c.text]) }));
  const out = new Map<string, string>();
  for (const m of text.matchAll(SIDE_BY_SIDE)) {
    const [a, b] = [m[1]!, m[2]!].map((value) => ({
      value,
      from: passages.filter((p) => inText(value.replace(/,/g, ''), p.text)),
    }));
    if (!a?.from.length || !b?.from.length) continue;
    if (a.from.some((p) => b.from.includes(p)) || a.from.some((p) => b.from.some((q) => q.issued === p.issued)))
      continue;
    for (const v of [a, b]) out.set(v.value, v.from[0]!.issued);
  }
  return [...out].map(([value, issued]) => ({ value, issued }));
}
