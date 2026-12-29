import { type KnownCase, tallied } from '../records/store.ts';
import { inBox } from './boxes.ts';

/**
 * What a list of cases comes to when it is counted by what is written of each: how many of every subject, desk, year.
 *
 * A model given nine cases one by one, and asked for a page on them, wrote "six on repairs, two on fire safety, one on
 * contracts" where there were four, two and three. It is given the counts beside the rows, and need not count. Asked
 * for the days each desk took, it added up the dates of fifteen rows and was a day or two out: those are given too.
 * Given seventeen rows and asked for them month by month, or by the building a column of the register names, it counted
 * the rows again and came to fifteen: they are counted by month, and by the boxes the sources have for them. Asked how
 * many an audit had found, it was given what a meeting had raised under the same name as well: they are counted by source.
 */

export type Facet = 'kind' | 'source' | 'who' | 'theme' | 'area' | 'by' | 'year' | 'month' | 'state' | 'box';

/** Days from when a case was raised to when it was answered, over the cases with both days. */
export interface Took {
  cases: number;
  days: number;
  least: number;
  most: number;
  /** To one decimal. */
  mean: number;
}

export interface Breakdown {
  facets: Array<{
    of: Facet;
    /** What the sources call the box, of a count by one. */
    name?: string;
    values: Array<{ name: string; cases: number; took: Took | null }>;
    /** What is left out of a long list: how many more values, and how many cases have them. */
    rest?: { values: number; cases: number };
    /** Cases that say nothing of it. */
    unsaid: number;
  }>;
  first: string | null;
  last: string | null;
  took: Took | null;
  /** How many cases took how many days, the shortest first; none where nearly every case took a number of its own. */
  spread: Array<{ days: number; cases: number }>;
}

/** Fewer than so many are counted at a glance. */
const LEAST = 4;
const VALUES_MOST = 8;
const SPREAD_MOST = 14;
/** Months are told one by one over two years at the most; the years tell a longer time. */
const MONTHS_MOST = 24;
/** What a box says in more letters is said of its own case, and no group. */
const BOX_LETTERS = 40;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

type Told = Pick<
  KnownCase,
  | 'kind'
  | 'raised_by'
  | 'theme'
  | 'area'
  | 'handled_by'
  | 'raised_on'
  | 'outcome'
  | 'outcome_on'
  | 'state'
  | 'fields'
  | 'sources'
>;

const saidOf: Record<Exclude<Facet, 'state' | 'box'>, (c: Told) => string | null> = {
  kind: (c) => c.kind || null,
  source: (c) => c.sources.map((s) => s.title).join(' · ') || null,
  who: (c) => c.raised_by,
  theme: (c) => c.theme,
  area: (c) => c.area,
  by: (c) => c.handled_by,
  year: (c) => c.raised_on?.slice(0, 4) ?? null,
  month: (c) => (c.raised_on && c.raised_on.length >= 7 ? c.raised_on.slice(0, 7) : null),
};

/** The days each case took that has both dates whole. */
const daysOf = (cases: readonly Told[]): number[] =>
  cases
    .flatMap((c) =>
      c.raised_on && c.outcome_on && DAY.test(c.raised_on) && DAY.test(c.outcome_on)
        ? [Math.round((Date.parse(c.outcome_on) - Date.parse(c.raised_on)) / DAY_MS)]
        : [],
    )
    .filter((n) => n >= 0);

/** The days so many cases took; null for fewer than two of them, whose dates say it. */
function tookOver(cases: readonly Told[]): Took | null {
  const each = daysOf(cases);
  if (each.length < 2) return null;
  const days = each.reduce((n, x) => n + x, 0);
  return {
    cases: each.length,
    days,
    mean: Math.round((days / each.length) * 10) / 10,
    least: Math.min(...each),
    most: Math.max(...each),
  };
}

function spreadOver(cases: readonly Told[]): Breakdown['spread'] {
  const each = daysOf(cases);
  const days = [...new Set(each)].sort((a, b) => a - b);
  if (days.length < 2 || days.length > SPREAD_MOST || days.length * 2 > each.length) return [];
  return days.map((n) => ({ days: n, cases: each.filter((x) => x === n).length }));
}

/** Every month from the first of them to the last, those without a case as well; none where they are too many. */
function monthsOver(said: ReadonlyArray<{ name: string; count: number }>): Array<{ name: string; count: number }> {
  const nth = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
  const at = said.map((x) => nth(x.name));
  const first = Math.min(...at);
  const months = Math.max(...at) - first + 1;
  if (months < 2 || months > MONTHS_MOST) return [];
  return Array.from({ length: months }, (_, k) => {
    const name = `${Math.floor((first + k) / 12)}-${String(((first + k) % 12) + 1).padStart(2, '0')}`;
    return { name, count: said.find((x) => x.name === name)?.count ?? 0 };
  });
}

/**
 * Counts of so many cases by what is written of them; undefined for a few. `stateOf` names the state of a case; `boxes`
 * are those the sources have beside what every case is read for (boxes.ts). Pure.
 */
export function breakdown(
  cases: readonly Told[],
  stateOf: (c: Told) => string,
  boxes: readonly string[] = [],
): Breakdown | undefined {
  if (cases.length < LEAST) return undefined;
  const by: Array<{ of: Facet; name?: string; named: (c: Told) => string | null }> = [
    ...(['kind', 'source', 'who', 'theme', 'area', 'by', 'year', 'month'] as const).map((of) => ({
      of,
      named: saidOf[of],
    })),
    { of: 'state', named: stateOf },
    ...boxes.map((name) => ({ of: 'box' as const, name, named: (c: Told) => inBox(c, name) })),
  ];
  const facets = by.flatMap(({ of, name, named }): Breakdown['facets'] => {
    const all = tallied(cases.map(named));
    const said = all.reduce((n, x) => n + x.count, 0);
    // Every case with a value of its own is no grouping, and what few of them say is not what they come to.
    if (!all.length || all.length === said || said * 2 < cases.length) return [];
    if (of === 'box' && (all.length * 2 > said || all.some((x) => x.name.length > BOX_LETTERS))) return [];
    // A case without a source is told by one that is not shown: nothing is counted by source then, or the rest would tell of it.
    if (of === 'source' && (said < cases.length || all.length < 2 || all.length > VALUES_MOST)) return [];
    if (of === 'month') {
      const months = monthsOver(all);
      if (!months.length) return [];
      return [
        { of, values: months.map((x) => ({ name: x.name, cases: x.count, took: null })), unsaid: cases.length - said },
      ];
    }
    const values = of === 'year' ? [...all].sort((a, b) => a.name.localeCompare(b.name)) : all;
    // One more than fits is told as well: naming it is as short as saying that it was left out.
    const shown = values.length > VALUES_MOST + 1 ? values.slice(0, VALUES_MOST) : values;
    const left = values.slice(shown.length);
    return [
      {
        of,
        ...(name ? { name } : {}),
        values: shown.map((x) => ({
          name: x.name,
          cases: x.count,
          took: of === 'state' ? null : tookOver(cases.filter((c) => named(c) === x.name)),
        })),
        ...(left.length ? { rest: { values: left.length, cases: left.reduce((n, x) => n + x.count, 0) } } : {}),
        unsaid: cases.length - said,
      },
    ];
  });
  const days = cases.flatMap((c) => c.raised_on ?? []).sort();
  return {
    facets,
    first: days[0] ?? null,
    last: days.at(-1) ?? null,
    took: tookOver(cases),
    spread: spreadOver(cases),
  };
}
