/**
 * Whether the figures an answer states are its sources' own.
 *
 * An answer is read at once and by somebody who will not open the sources. A small model asked how many people were
 * selected in a year, by a rule that says who may be selected, answered "1,200, of whom 85% [1]": neither number was
 * anywhere. A page's lines are checked for that against the passages they cite, copied as printed (numbers.ts,
 * missingFigures); an answer says a source's numbers in its own way more often, and none of these is an invention:
 *
 *   - **written another way**: 3.5% for 3.50%, 30 days for "thirty days" (spelled.ts), 오후 10시 for 22:00, 3월 5일 for 03-05;
 *   - **in another unit**: 702,835 in a table of billions as 702.8조 원, 1,500,000원 as 150만 원, 25bp as 0.25%p;
 *   - **rounded**: 약 30% for 29.7%;
 *   - **worked out** from numbers the same answer gives: a difference or a sum of two of a kind, a share, a rate of
 *     change, the sum or the mean of a run of them. Of a kind: an article's number and a count of days make no
 *     percentage;
 *   - **counted**: "모두 11명" for eleven rows of a table, eleven names in a sentence, eleven items of the answer's own.
 *
 * What is left is nowhere. Pure.
 */

import { yearsElsewhere } from '../util/months.ts';
import { type Noted, SCALES_ELSEWHERE, scaleElsewhere, withPoints } from '../util/notation.ts';
import { numberHaystack, spreadDates } from './markup.ts';
import { spelledNumbers } from './spelled.ts';

/** What a unit written after a number multiplies it by. */
const SCALES: Array<[unit: string, by: number]> = [
  ['조', 1e12],
  ['천억', 1e11],
  ['백억', 1e10],
  ['십억', 1e9],
  ['억', 1e8],
  ['천만', 1e7],
  ['백만', 1e6],
  ['십만', 1e5],
  ['만', 1e4],
  ['천', 1e3],
  ['trillion', 1e12],
  ['tn', 1e12],
  ['billion', 1e9],
  ['bn', 1e9],
  ['million', 1e6],
  ['mn', 1e6],
  ['thousand', 1e3],
];
const ours = new Map(SCALES);
const scaleOf = (said: string): number => scaleElsewhere(said) ?? ours.get(said.toLowerCase()) ?? 1;
const UNIT = `${SCALES_ELSEWHERE}|${SCALES.map(([u]) => u).join('|')}`;
/** A number with the units it is written with, in one or more steps: "337조 4,100억", "702.8조", "3.5 million". An article ("제21조") is none. */
const AMOUNT = new RegExp(
  `(?<![\\d.,제])\\d[\\d,]*(?:\\.\\d+)?\\s?(?:${UNIT})(?![a-z])(?:\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:${UNIT})(?![a-z]))*(?:\\s?\\d{1,3}(?:,?\\d{3})?(?=\\s?(?![년월일年月日])[가-힣\\u4e00-\\u9fffa-z]))?`,
  'gi',
);
/** The word for a scale in a text of another language, over a column or after a number: "in Mio. EUR". */
const ELSEWHERE = new RegExp(`(?<!\\p{L})${SCALES_ELSEWHERE}`, 'giu');
const STEP = new RegExp(`(\\d[\\d,]*)(\\.\\d+)?\\s?(${UNIT})?`, 'gi');
/** "$3.5M", "120K": one capital set against the number. */
const SHORT = /(?<![\w.,])(\d[\d,]*)(\.\d+)?([KMBk]|(?<=[$€£¥₩]\s?[\d.,]+)[mb])(?![\w])/g;
const SHORT_BY: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };
const PLAIN = /(?<![\d.,])\d[\d,]*(?:\.\d+)?/g;
const YEAR = /^(?:19|20)\d{2}$/;

/** A number as a text states it. */
interface Stated {
  /** The numbers it is written with, without thousands separators ("337", "4100"). */
  parts: string[];
  value: number;
  /** How far a value may be from it and still be it, written to that many digits. */
  within: number;
  /** The same, taken as a round number: "약 700" for 702.8. */
  roughly: number;
  /** What it is a number of: '%', or how the word after it begins ("원", "명", "crates"); nothing where nothing follows. */
  of: string;
  /** Said to be about right ("약", "여", "about"). */
  about: boolean;
  /** A place in a text or a date and no quantity: nothing is worked out from it. */
  place: boolean;
  /** Written with a unit that scales it, or with a fraction: as a rule already rounded. */
  rounded: boolean;
}

/** A text as its numbers are read from it: full-width and circled digits as digits, small raised ones (a note, a square) gone. */
const plain = (text: string): string =>
  text
    .replace(/[\u00b2\u00b3\u00b9\u2070-\u2079]+/g, ' ')
    .normalize('NFKC')
    .replace(/(?<=[a-z])[23](?!\d)/g, ' ');

/** What is set against a number and names nothing: a particle, the copula. */
const PARTICLE = /^(?:에서|에게|에|으로|로|은|는|이|가(?![지구])|을|를|와|과|의|도(?!씨)|까지|부터|보다|인|였)/;

const zeros = (n: string) => /0*$/.exec(n)![0].length;

function statedIn(text: string): Stated[] {
  const out: Array<Stated & { at: number }> = [];
  let rest = text;
  const take = (at: number, whole: string, parts: string[], value: number, unit: number, decimals: number) => {
    const after = text.slice(at + whole.length, at + whole.length + 14);
    const before = text.slice(Math.max(0, at - 16), at);
    const next = after.replace(/^여\s?/, '');
    const of = /^\s?(?:%|퍼센트|프로(?![가-힣])|percent)/i.test(after)
      ? '%'
      : PARTICLE.test(next)
        ? ''
        : (/^\s?([가-힣\u4e00-\u9fff]|[a-z]+)/i.exec(next)?.[1]?.toLowerCase() ?? '');
    const last = parts.at(-1)!;
    out.push({
      at,
      parts,
      value,
      within: 0.5 * unit * 10 ** -decimals,
      roughly: 0.5 * unit * 10 ** (decimals ? -decimals : zeros(last)),
      of,
      about:
        /(?:약|대략|거의|근|about|around|nearly|roughly|approximately|some|over|~|≈|約|约|およそ|大约|\bca\.?|circa|etwa|rund|environ|près de|cerca de|alrededor de|aproximadamente|около|примерно|yaklaşık)\s?[$€£₩¥]?$/i.test(
          before,
        ) || /^\s?(?:여(?![가-힣]{2})|[가-힣]{0,3}\s?(?:가량|정도|안팎|내외|쯤)|[余多]|ほど|左右)/.test(after),
      place:
        /(?:제|第|article|section|chapter|page|no\.?|p\.|artikel|artículo|articolo|artigo|статья|§)\s?$/i.test(
          before,
        ) ||
        /^\s?(?:조(?!\s?[\d원달])|항|호(?!실|봉)|쪽|페이지|번째|월(?!급)|[条條項项款号號月頁页])/.test(after) ||
        (parts.length === 1 && YEAR.test(last)),
      rounded: unit > 1 || decimals > 0,
    });
    rest = rest.slice(0, at) + ' '.repeat(whole.length) + rest.slice(at + whole.length);
  };
  for (const m of text.matchAll(AMOUNT)) {
    let value = 0;
    let unit = 1;
    let decimals = 0;
    const parts: string[] = [];
    for (const s of m[0].matchAll(STEP)) {
      unit = s[3] ? scaleOf(s[3]) : 1;
      decimals = s[2] ? s[2].length - 1 : 0;
      parts.push(`${s[1]!.replace(/,/g, '')}${s[2] ?? ''}`);
      value += Number(parts.at(-1)) * unit;
    }
    take(m.index, m[0], parts, value, unit, decimals);
  }
  for (const m of rest.matchAll(SHORT)) {
    const n = `${m[1]!.replace(/,/g, '')}${m[2] ?? ''}`;
    take(
      m.index,
      m[0],
      [n],
      Number(n) * SHORT_BY[m[3]!.toLowerCase()]!,
      SHORT_BY[m[3]!.toLowerCase()]!,
      m[2] ? m[2].length - 1 : 0,
    );
  }
  for (const m of rest.matchAll(PLAIN)) {
    const n = m[0].replace(/,/g, '');
    take(m.index, m[0], [n], Number(n), 1, n.split('.')[1]?.length ?? 0);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** What a text gives of a number without its digits, or on another clock: an answer writes them in its own way. */
function otherwise(text: string): number[] {
  const out = spelledNumbers(text);
  // The hours of the afternoon, by either clock.
  for (const m of text.matchAll(/(?<!\d)(1[3-9]|2[0-4]):[0-5]\d/g)) out.push(Number(m[1]) - 12);
  for (const m of text.matchAll(/오후\s?(\d{1,2})시|(?<![\d:])(\d{1,2})(?::\d{2})?\s?p\.?m\b/gi))
    out.push(Number(m[1] ?? m[2]) + 12);
  // A hundredth of a percentage point.
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s?bps?\b/gi)) out.push(Number(m[1]) / 100);
  return out;
}

/** What names no count of things: money, time, measures, shares. */
export const MEASURE =
  /^(?:%|[원불엔년월일시분초배도]|달|유|위|k?m|cm|mm|kg|g|t|tons?|tonnes?|hours?|days?|weeks?|months?|years?|minutes?|dollars?|won|usd|krw|times|x)$/;

/** The items of a list, by the sign they begin with: those of one level are counted together, and each run of them by itself. */
const ITEM = /^(\s*)([-*•▪◦○ㅇ□∙·]|\d{1,2}[.)]|[가나다라마바사아자차카타파하][.)]|[①-⑳])\s*\S/;
const SIGN = /^\s*(?:\d|[가-하]|[①-⑳])/;
function itemsIn(lines: readonly string[]): number[] {
  const out: number[] = [];
  /** The runs that are open, the outer ones first. */
  let open: Array<{ level: string; n: number }> = [];
  const all = new Map<string, number>();
  for (const l of [...lines, '\u0000']) {
    const m = ITEM.exec(l);
    if (!m) {
      if (l.trim() && l !== '\u0000' && open.length && /^\s/.test(l)) continue;
      out.push(...open.map((x) => x.n));
      open = [];
      continue;
    }
    const level = `${m[1]!.length} ${
      SIGN.test(l)
        ? m[2]!
            .replace(/\d+/, '1')
            .replace(/[가-하]/, '가')
            .replace(/[①-⑳]/, '①')
        : m[2]
    }`;
    all.set(level, (all.get(level) ?? 0) + 1);
    const at = open.findIndex((x) => x.level === level);
    if (at < 0) open.push({ level, n: 1 });
    else {
      out.push(...open.slice(at + 1).map((x) => x.n));
      open = open.slice(0, at + 1);
      open[at]!.n++;
    }
  }
  return [...out, ...all.values()];
}

/**
 * How many there are of each thing a text sets one beside or under the other: rows, rows of one kind, items of a list,
 * names in a row. `headed`: the first row of a table is taken for its head, and not for one more of what it lists.
 */
export function countsIn(text: string, headed = false): Set<number> {
  const out = new Set<number>();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; ) {
    const from = i;
    while (i < lines.length && lines[i]!.startsWith('|')) i++;
    const rows = lines.slice(from, i).filter((l) => !/^[|\s:-]+$/.test(l));
    if (rows.length > 1) {
      // With its head or without, and without a line of the total.
      for (const less of headed ? [1, 2] : [0, 1, 2]) out.add(rows.length - less);
      const cells = rows.slice(headed ? 1 : 0).map((r) =>
        r
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim()),
      );
      for (let x = 0; x < Math.min(12, Math.max(...cells.map((c) => c.length))); x++) {
        const kinds = new Map<string, number>();
        for (const c of cells) if (c[x]) kinds.set(c[x]!, (kinds.get(c[x]!) ?? 0) + 1);
        for (const n of kinds.values()) out.add(n);
        out.add(kinds.size);
        if (!headed) out.add(kinds.size - 1);
      }
    }
    if (i === from) i++;
  }
  for (const list of [
    /^\s*(?:[-*•▪◦○□·]|\d{1,2}[.)]|[가나다라마바사아자차카타파하][.)]|[①-⑳])\s*\S/,
    /^\s*(?:\d{1,2}[.)]|[①-⑳])\s*\S/,
    // Entries of data pasted into a text: "Houston": [29.76, -95.37],
    /^\s*["'“][^"'“”]+["'”]\s*:\s*[[{].*[\]}],?\s*$/,
    /^\s*[가나다라마바사아자차카타파하][.)]\s*\S/,
  ])
    out.add(lines.filter((l) => list.test(l)).length);
  for (const n of itemsIn(lines)) out.add(n);
  for (const l of lines)
    for (const said of [l, ...l.split(/[.:;。](?=\s|$)|\s[-–]\s/)]) {
      const named = said.split(/\s*[,、·ㆍ]\s*|\s+(?:및|and)\s+|(?<=[가-힣])[와과]\s+/).filter(Boolean).length;
      if (named > 2) out.add(named);
    }
  return out;
}

const near = (a: number, b: number, within: number) => Math.abs(a - b) <= within * 1.0001 + 1e-9 * Math.abs(b);
const digits = (n: string) => n.replace('.', '').replace(/^0+|0+$/g, '').length;
const alike = (a: string, b: string) => a === '' || b === '' || a === b;

/** Whether a figure follows from the others a text gives: of two of a kind, or of a run of them. */
function follows(n: Stated, given: Stated[]): boolean {
  const slack = (x: Stated) => (x.rounded ? x.within : 0);
  const isShare = n.of === '%';
  const isTimes = /^(?:배|x|times|fold)$/.test(n.of);
  for (const [i, a] of given.entries())
    for (const [k, b] of given.entries()) {
      if (i === k || !alike(a.of, b.of) || (a.of === '%') !== (b.of === '%')) continue;
      if (b.value !== 0 && (isShare || isTimes)) {
        const ratio = a.value / b.value;
        const by = isShare ? 100 : 1;
        const within = n.within + ratio * by * (slack(a) / (a.value || 1) + slack(b) / b.value);
        if (near(ratio * by, n.value, within) || (isShare && near(Math.abs(ratio - 1) * 100, n.value, within)))
          return true;
      }
      if (isShare !== (a.of === '%') || isTimes || !alike(a.of, n.of)) continue;
      const within = n.within + slack(a) + slack(b);
      if (near(Math.abs(a.value - b.value), n.value, within) || near(a.value + b.value, n.value, within)) return true;
    }
  for (const kind of new Set(given.map((x) => x.of))) {
    if (!alike(kind, n.of)) continue;
    const run = given.filter((x) => x.of === kind);
    for (let from = 0; from < run.length; from++) {
      let sum = run[from]!.value;
      let within = n.within + slack(run[from]!);
      for (let to = from + 1; to < run.length; to++) {
        sum += run[to]!.value;
        within += slack(run[to]!);
        if (near(sum, n.value, within) || near(sum / (to - from + 1), n.value, within)) return true;
      }
    }
  }
  return false;
}

/** The numbers of texts by what they are worth. */
function worthOf(sources: readonly Noted[]) {
  const texts = sources.map((s) => plain(s.text));
  const text = texts.join('\n');
  const hay = texts.map((t, i) => numberHaystack([t], sources[i]!.comma)).join('\n');
  const held = statedIn(spreadDates(texts.map((t, i) => withPoints(t, sources[i]!.comma)).join('\n')));
  const values = new Set([
    ...(hay.match(/\d+(?:\.\d+)?/g) ?? []).map(Number),
    ...otherwise(text),
    // "in 1998", of a source that says 平成十年.
    ...yearsElsewhere(text).map((y) => Number(y.split(' = ')[1])),
  ]);
  const list = [...values].filter((v) => v > 0);
  const small = hay.toLowerCase();
  const scales = [
    ...new Set([
      1,
      ...SCALES.flatMap(([u, by]) => (small.includes(u) ? [by] : [])),
      ...[...small.matchAll(ELSEWHERE)].flatMap(([said]) => scaleElsewhere(said) ?? []),
    ]),
  ];
  /** Whether a number is one of theirs in a unit they write in: 342,000십억 for the 342 of a table in 조. */
  const inAnyUnit = (n: Stated, within: number): boolean =>
    (n.parts.length > 1 || n.within >= 1 || n.parts.some((p) => digits(p) >= 3)) &&
    scales.some((by) => list.some((v) => near(v * by, n.value, within) || near(v / by, n.value, 0)));
  return { text, held, values, inAnyUnit };
}

/**
 * Whether a figure of a page's line, looked for as it is printed and not found, is one of these passages' written
 * another way: in words ("eighteen thousand four hundred" as 18,400, "December" as 12월), without its last zeros
 * ($300,000.00), in the units of another language ("$106.8 million" as 1억 680만 달러). Exactly the same number, or
 * what the line itself says is about it: a page rounds nothing without saying so.
 */
export function writtenOtherwise(passages: readonly Noted[]): (line: string, figure: string) => boolean {
  let known: ReturnType<typeof worthOf> | undefined;
  let last: { line: string; stated: Stated[] } | undefined;
  return (line, figure) => {
    // The minutes of a full hour, which nobody says.
    if (/^0+$/.test(figure)) return true;
    known ??= worthOf(passages);
    if (known.values.has(Number(figure))) return true;
    if (last?.line !== line) last = { line, stated: statedIn(spreadDates(plain(line.replace(/\{\{[^}]*\}\}/g, ' ')))) };
    const { held, inAnyUnit } = known;
    return last.stated.some(
      (n) =>
        n.parts.some((p) => Number(p) === Number(figure)) &&
        (inAnyUnit(n, 0) ||
          held.some(
            (h) => near(h.value, n.value, 0) || (n.about && alike(h.of, n.of) && near(h.value, n.value, n.roughly)),
          )),
    );
  };
}

/**
 * A check of answers written from these sources: gives the figures of an answer that are nowhere in them, as they are
 * written without their separators. `about`: what may be said besides the sources, the question and the day. Numbers
 * of one digit and years are not looked at, as on a page (numbers.ts, figures).
 */
export function figureCheck(sources: string[], about: string[] = []): (answer: string) => string[] {
  const { text, held, values, inAnyUnit } = worthOf([...sources, ...about].map((text) => ({ text })));
  const counts = countsIn(text);

  const known = (n: Stated): boolean => {
    const within = n.about ? n.roughly : n.within;
    // As a value, in every unit the sources write in; and rounded.
    if (held.some((h) => near(h.value, n.value, 0))) return true;
    if (
      held.some(
        (h) =>
          h.rounded &&
          (n.about || n.rounded || (h.of !== '' && h.of === n.of)) &&
          alike(h.of, n.of) &&
          near(h.value, n.value, within),
      )
    )
      return true;
    if (n.about && held.some((h) => alike(h.of, n.of) && near(h.value, n.value, within))) return true;
    if (inAnyUnit(n, n.rounded ? within : 0)) return true;
    return n.of === 'bp' || n.of === 'bps' ? values.has(n.value / 100) : false;
  };

  return (answer) => {
    // An answer to a question in German has its numbers as a German text has them.
    const said = withPoints(
      plain(answer.replace(/\{\{[^}]*\}\}|\[\d+\]/g, ' ').replace(/^\s*(?:\d{1,2}[.)]|[-*])\s+/gm, ' ')),
    );
    const all = statedIn(spreadDates(said));
    const missing = all.filter((n) => {
      const looked = n.parts.filter((p) => !YEAR.test(p) && Number(p) !== 0 && (p.length > 1 || n.within >= 1));
      if (looked.length === 0) return false;
      // Every number of it stands in the sources as it is, or it is a value of theirs.
      return !looked.every((p) => values.has(Number(p))) && !known(n);
    });
    if (missing.length === 0) return [];
    const given = all.filter((n) => !n.place && !missing.includes(n));
    const own = countsIn(said);
    const counted = (n: Stated) =>
      Number.isInteger(n.value) &&
      !MEASURE.test(n.of) &&
      !n.place &&
      n.value < 1000 &&
      (counts.has(n.value) || own.has(n.value));
    return [...new Set(missing.filter((n) => !counted(n) && (n.place || !follows(n, given))).flatMap((n) => n.parts))];
  };
}
