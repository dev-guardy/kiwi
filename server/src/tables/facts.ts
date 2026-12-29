/**
 * What a table shown whole comes to: how many rows it has, how many of each kind, and whose value is the largest and the
 * least of each column, counted by code and told beside the passage to whoever writes from it and whoever checks the page.
 *
 * A model reads twenty rows of figures and names the wrong one. Of a table of twenty branches a page said that the change
 * on the year before was lowest at -14.5%, where another branch has -17.4%, and the checker, which reads the same rows the
 * same way, let it stand; the right sentence that there are twenty branches was held, for no passage says "20". A register
 * too long to be read is told by a tally of its own (tally.ts). Told only of a table that is read beyond doubt: of one
 * whose rows add up others without saying so, or whose head is no head, a wrong figure would be told for sure. Pure.
 */

import { normName } from '../util/text.ts';
import { near, toAddUp, wayColumn } from './ledger.ts';
import { addsUp, asWritten, cellOf, figure, hasHeads, type Read, readColumns, said } from './tally.ts';
import { GAP, isTime, numberOf, PART, type WholeTable, wholeTables } from './whole.ts';

/** Fewer rows than this a reader sees at a glance. */
const ROWS_LEAST = 5;
/** Columns told: of a table of forty, the first ones. */
const COLUMNS_MOST = 14;
/** Amounts added up by kind. */
const SUMS_MOST = 6;
/** Kinds counted, and how many entries share one on average at least. */
const KINDS_MOST = 8;
const KINDS_SHARE = 0.5;
/** Rows from which on kinds are counted where there are no amounts: of nine dates with an office each, a page said how many each office has. */
const KINDS_ROWS = 12;
/** The values of figures that say which, or that many rows share: told by how many rows have each. */
const VALUES_MOST = 12;
/** Rows named for one value; where more have it, how many. */
const TIES_MOST = 3;
/** Columns of times from which on the largest and the least of a row are told. */
const TIMES_LEAST = 4;
const TIMED_MOST = 16;
/** Of a table a question was asked of: the rows it names, of a table of this many; and where it names none, no more than these. */
const TIMED_ASKED = 80;
const UNNAMED_TOLD = 6;
/** A name that is a figure names nothing. */
const FIGURE = /^[-+△▲▼(]?[\d.,%\s/~:-]+[a-z%]?\)?$/i;
/** What a column nobody named is called (whole.ts), and one of a name that says nothing of what is in it. */
const UNNAMED = /^(?:열|column) \d+$/;
const ANYTHING = /^(?:값|내용|수치|비고|values?|figures?|contents?|notes?|remarks?)$/i;
/** A column that says what each row is counted in. */
const UNITS = /^(?:단위|units?)$/i;
/** What a row's name says it is counted in: "매출액(십억원)", "PER (배)", "배당성향 %". */
export const ROW_UNIT = /(?:\(([^()\d]{1,12})\)|\s(%|원|배|주|명|십억원|억원|백만원))$/;
/** "96,514E", "2,025A": an estimate or an actual of an account, not an amount in a unit. */
const ESTIMATE = /^[aefp]$/i;

/** The words they are told in (content, parse.facts). */
export interface FactWords {
  opens: string;
  rows: (n: number, totals: number) => string;
  kinds: (n: number) => string;
  least: string;
  most: string;
  rowsOf: (n: number) => string;
  /** How many are less than nothing, in a column of gains and losses. */
  below: (n: number) => string;
  /** What a column of amounts comes to. */
  sum: string;
  /** The amounts of a column added up for each value of another. */
  sumOf: (amount: string, by: string) => string;
  /** Before the largest and the least of each row, at which time. */
  across: (first: string, last: string) => string;
}

/**
 * Whether the rows of a table hold the same kind of amount, so that one of them can be the largest: an account has its
 * sales, its margin and its price to earnings under each other, and "the largest is the sales" says nothing.
 */
function comparable(t: WholeTable, columns: Read[], call: (row: number) => string): boolean {
  if (columns.some((c) => UNITS.test(c.name) && c.counts.length > 1)) return false;
  if (columns.some((c) => ESTIMATE.test(c.column.unit ?? '') || (c.column.bare ?? 0) * 5 > t.rows.length)) return false;
  const names = t.rows.map((_, r) => call(r));
  const units = new Set(names.map((n) => ROW_UNIT.exec(n)).map((m) => m?.[1] ?? m?.[2] ?? ''));
  if ([...units].filter(Boolean).length > 1) return false;
  return names.filter((n) => FIGURE.test(n) && !/^\d{4}(?:-\d{2}){0,2}$/.test(n)).length * 2 < names.length;
}

/** Whether the head is a head: every column has a name of its own, but the one that names the rows may have none. */
export function headed(t: WholeTable, columns: Read[]): boolean {
  if (columns.length < 2) return false;
  const own = columns.map((c) => c.name.replace(/\s\d+$/, ''));
  if (new Set(own).size < own.length - columns.filter((c) => isTime(c.name)).length) return false;
  // A value that is its column's name: the head is an entry like the others.
  if (columns.some((c) => t.rows.some((r) => r[c.at] === c.name))) return false;
  // Nor may its last words be: a page's lines put together have the first entry in the cells of the head ("상태 고체").
  const swallowed = (c: Read) =>
    c.counts.some(([v]) => c.name.endsWith(` ${v}`)) || (c.is === 'amount' && /[^\d\s]\s[\d.,]+$/.test(c.name));
  if (columns.some((c) => !isTime(c.name) && swallowed(c))) return false;
  return columns.every((c, k) => (UNNAMED.test(c.name) ? k === 0 : /\p{L}/u.test(c.name) || isTime(c.name)));
}

/** Small counts add up to one another by chance. */
const TOTAL_LEAST = 10;

/** The rows whose value is what the rows over or under them add up to. */
function sumsOf(v: number[]): Set<number> {
  const out = new Set<number>();
  const all = v.reduce((n, x) => n + x, 0);
  for (const i of [0, v.length - 1]) if (v[i]! >= TOTAL_LEAST && near(v[i]! * 2, all)) out.add(i);
  for (let i = 0; i < v.length; i++) {
    if (Math.abs(v[i]!) < TOTAL_LEAST) continue;
    for (const way of [1, -1]) {
      let run = 0;
      for (let k = i + way, n = 1; k >= 0 && k < v.length; k += way, n++) {
        run += v[k]!;
        if (n > 1 && v[k] !== 0 && near(run, v[i]!)) out.add(i);
      }
    }
  }
  return out;
}

/** Whether a row adds up others and is not called a total: in every column, or, of a single one, more than once. */
function hidesTotal(t: WholeTable, amounts: Read[]): boolean {
  const sums = amounts
    .filter(addsUp)
    .map((c) => sumsOf(t.rows.map((r) => (typeof r[c.at] === 'number' ? (r[c.at] as number) : 0))));
  if (!sums.length) return false;
  if (sums.length === 1) return sums[0]!.size > 1 || sums[0]!.has(0) || sums[0]!.has(t.rows.length - 1);
  const held = new Map<number, number>();
  for (const rows of sums) for (const r of rows) held.set(r, (held.get(r) ?? 0) + 1);
  return [...held.values()].some((n) => n >= Math.max(2, sums.length / 2));
}

/** What the amounts of each kind add up to, the largest first. */
function byKind(t: WholeTable, columns: Read[], adding: Read[], w: FactWords): string[] {
  const kind =
    wayColumn(columns) ??
    columns.find(
      (c) =>
        (c.is === 'kind' || c.column.type === 'text') &&
        c.counts.length > 2 &&
        c.counts.length <= Math.min(KINDS_MOST, t.rows.length * KINDS_SHARE) &&
        !c.empty,
    );
  if (!kind) return [];
  return adding.slice(0, SUMS_MOST).map((c) => {
    const sums = new Map<string, number>();
    for (const r of t.rows)
      if (typeof r[c.at] === 'number') {
        const k = said(r[kind.at] ?? null)!;
        sums.set(k, (sums.get(k) ?? 0) + (r[c.at] as number));
      }
    const order = [...sums].sort((a, b) => b[1] - a[1]);
    return `${w.sumOf(c.name, kind.name)}: ${order.map(([k, n]) => `${cellOf(k)} ${figure(n, c.column.unit ?? '', c.column)}`).join(' > ')}`;
  });
}

/** How a row is called: by the column that tells the rows apart, with those before it that say which group it is of. */
function calls(t: WholeTable, columns: Read[]): ((row: number) => string) | undefined {
  const words = columns.filter((c) => c.column.type === 'text' || c.is === 'kind' || c.is === 'day').slice(0, 4);
  for (let n = 1; n <= words.length; n++) {
    const used = words.slice(0, n);
    const name = (r: number) =>
      [...new Set(used.map((c) => said(t.rows[r]![c.at] ?? null)).filter((x): x is string => !!x))]
        .map(cellOf)
        .join(' ');
    const names = t.rows.map((_, r) => name(r));
    if (names.every(Boolean) && new Set(names).size === names.length) {
      // One of them alone may be enough ("지점", and not "지점 지역").
      const alone = used.at(-1)!;
      const own = t.rows.map((r) => said(r[alone.at] ?? null));
      return own.every(Boolean) && new Set(own).size === own.length ? (r) => cellOf(own[r]!) : name;
    }
  }
  return undefined;
}

/** Whether what a column holds is numbers that call somebody, by those read from the source: an extension is no amount. */
const callsSomebody = (c: Read, calls: ReadonlySet<string>): boolean => {
  const held = c.counts.map(([v]) => v.replace(/\D/g, '')).filter(Boolean);
  return held.length > 0 && held.filter((v) => calls.has(v)).length * 2 > held.length;
};

function factsOf(t: WholeTable, w: FactWords, numbers?: ReadonlySet<string>): string[] {
  if (t.rows.length < ROWS_LEAST || t.missing || hasHeads(t)) return [];
  const read = readColumns(t);
  const columns = numbers?.size ? read.filter((c) => !callsSomebody(c, numbers)) : read;
  if (!headed(t, columns)) return [];
  const call = calls(t, columns);
  const filled = columns.filter((c) => c.is === 'amount' && c.empty * 5 <= t.rows.length);
  if (hidesTotal(t, filled)) return [];
  // Under names of times, the rows are often accounts, each of its own kind; where they add up, they are not.
  const times = filled.filter((c) => isTime(c.name)).length > 1;
  const amounts =
    call && comparable(t, columns, call) && (!times || t.totals.length > 0)
      ? filled.filter((c) => !ANYTHING.test(c.name) && !c.column.odd)
      : [];
  const adding = toAddUp(t, columns, amounts);
  const out: string[] = [w.rows(t.rows.length, t.totals.length)];
  // "The largest: 106" says nothing where eleven rows have it, and is read as the one there are most of.
  const byValue = (c: Read): string | undefined => {
    if (c.column.type !== 'number' || isTime(c.name)) return;
    if (c.counts.length < 2 || c.counts.length > VALUES_MOST || c.counts.length > t.rows.length * KINDS_SHARE) return;
    if (c.empty * 5 > t.rows.length || !c.counts.every(([v]) => Number.isInteger(Number(v)))) return;
    const counts = [...c.counts].sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]));
    return `${c.name}: ${w.kinds(counts.length)} — ${counts.map(([v, n]) => `${asWritten(c, v)} (${w.rowsOf(n)})`).join(', ')}`;
  };
  const few = !amounts.length && t.rows.length < KINDS_ROWS;
  for (const c of columns.slice(0, COLUMNS_MOST * 2)) {
    if (out.length > COLUMNS_MOST) break;
    const unit = c.column.unit ?? '';
    if (call && amounts.includes(c)) {
      const held = t.rows.flatMap((r, i) => (typeof r[c.at] === 'number' ? [{ v: r[c.at] as number, i }] : []));
      const values = held.map((x) => x.v);
      const [least, most] = [Math.min(...values), Math.max(...values)];
      if (least === most) continue;
      const shared = (v: number) => held.filter((x) => x.v === v).length > TIES_MOST;
      const told = shared(least) && shared(most) ? byValue(c) : undefined;
      if (told) {
        out.push(told);
        continue;
      }
      const whose = (v: number) => {
        const rows = held.filter((x) => x.v === v);
        return rows.length > TIES_MOST ? w.rowsOf(rows.length) : rows.map((x) => call(x.i)).join(', ');
      };
      out.push(
        `${c.name}: ${w.most} ${figure(most, unit, c.column)} (${whose(most)}), ${w.least} ${figure(least, unit, c.column)} (${whose(least)})${
          least < 0 && most > 0 ? `, ${w.below(values.filter((v) => v < 0).length)}` : ''
        }${
          // Where its author added it up, the total stands in the table.
          !t.totals.length && adding.includes(c) && !(wayColumn(columns) && least >= 0)
            ? `, ${w.sum} ${figure(
                values.reduce((n, v) => n + v, 0),
                unit,
                c.column,
              )}`
            : ''
        }`,
      );
      continue;
    }
    const told = c.is !== 'amount' ? byValue(c) : undefined;
    if (told) {
      out.push(told);
      continue;
    }
    if (few || (c.column.type !== 'text' && c.is !== 'kind') || UNNAMED.test(c.name) || ANYTHING.test(c.name)) continue;
    if (c.empty * 5 > t.rows.length || UNITS.test(c.name)) continue;
    if (c.counts.length < 2 || c.counts.length > KINDS_MOST || c.counts.length > t.rows.length * KINDS_SHARE) continue;
    if (c.counts.some(([v]) => FIGURE.test(v) || [...v].length > 40)) continue;
    out.push(`${c.name}: ${w.kinds(c.counts.length)} — ${c.counts.map(([v, n]) => `${cellOf(v)} ${n}`).join(', ')}`);
  }
  if (few && out.length === 1) return [];
  return [...out, ...(call ? byKind(t, columns, adding, w) : [])];
}

/** What length of time a column is of: a quarter is not less than the year it is in. */
const LENGTHS = [/^(?:19|20)\d{2}\s?(?:년도?|[aefp])?$/i, /분기|q/i, /./];
const lengthOf = (name: string) => LENGTHS.findIndex((r) => r.test(name));

/** The same amount at several times, a row to each thing: when it was largest and least. */
function acrossTimes(t: WholeTable, w: FactWords, asked?: string): string[] {
  const columns = readColumns(t);
  if (!headed(t, columns) || t.rows.length > (asked ? TIMED_ASKED : TIMED_MOST)) return [];
  const all = columns.filter((c) => isTime(c.name) && c.column.type === 'number');
  const words = columns.filter((c) => !all.includes(c));
  // Under a question a row may be called as another is: "서비스" once with its amounts and once with its growth.
  const first = asked ? words.find((c) => c.column.type === 'text') : undefined;
  const call = calls(t, words) ?? (first && ((r: number) => cellOf(said(t.rows[r]![first.at] ?? null) ?? '')));
  if (!call) return [];
  return LENGTHS.flatMap((_, l) =>
    acrossThese(
      t,
      all.filter((c) => lengthOf(c.name) === l),
      call,
      w,
      asked,
    ),
  );
}

function acrossThese(
  t: WholeTable,
  times: Read[],
  call: (row: number) => string,
  w: FactWords,
  asked?: string,
): string[] {
  if (times.length < TIMES_LEAST) return [];
  const all = t.rows.flatMap((_, i) => {
    const cells = times.map((c) => ({ c, written: t.written(i, c.at) }));
    const read = numberOf(
      cells.some((x) => x.written.startsWith('▼')),
      t.comma,
    );
    const held = cells.flatMap(({ c, written }) => {
      const n = read(written);
      return n ? [{ ...n, c, written }] : [];
    });
    // Amounts stand under rates in an account: each row has a unit of its own, and one written with two is no row of a kind.
    if (held.length < TIMES_LEAST || new Set(held.map((x) => x.unit)).size > 1) return [];
    if (ESTIMATE.test(held[0]!.unit)) return [];
    const most = Math.max(...held.map((x) => x.value));
    const least = Math.min(...held.map((x) => x.value));
    const name = call(i);
    if (!name || most === least) return [];
    const at = (v: number) => {
      const those = held.filter((x) => x.value === v);
      return `${those
        .slice(0, TIES_MOST)
        .map((x) => x.c.name)
        .join(', ')} ${those[0]!.written}`;
    };
    return [{ name, line: `${name} ${at(most)} / ${at(least)}` }];
  });
  const named = asked ? all.filter((x) => names(asked, x.name)) : [];
  const lines = (named.length ? named : asked && all.length > UNNAMED_TOLD ? [] : all).map((x) => x.line);
  return lines.length ? [`${w.across(times[0]!.name, times.at(-1)!.name)}: ${lines.join(' · ')}`] : [];
}

/** Whether a question says what a row is called, its unit aside. */
const names = (asked: string, name: string): boolean => {
  const bare = normName(name.replace(ROW_UNIT, ''));
  return bare.length > 1 && normName(asked).includes(bare);
};

/**
 * What the tables of a passage come to, a line to each fact, for a passage that has them whole. `asked`: the question they
 * are told for, which of a table of many rows over the years is told the rows it names. `numbers`: the telephone numbers
 * its source gives (people/listed.ts), of which none is the largest.
 */
export function factLines(
  p: { label: string; text: string },
  w: FactWords,
  asked?: string,
  numbers?: ReadonlySet<string>,
): string[] {
  if (!p.text.includes('\n|') || PART.test(p.label) || p.text.split('\n').some((l) => GAP.test(l.trim()))) return [];
  const tables = wholeTables([{ segment_id: '', label: p.label, page: null, text: p.text }]);
  return tables.flatMap((t) => {
    const facts = factsOf(t, w, numbers);
    const across = acrossTimes(t, w, asked);
    // How many rows there are is not worth a line alone.
    if (!across.length && facts.length < 2) return [];
    return [...(tables.length > 1 && t.title ? [cellOf(t.title)] : []), ...facts, ...across];
  });
}

/** The same for whoever writes a page from the passage and whoever checks it; undefined where nothing is to be told. */
export function tableFacts(
  p: { label: string; text: string },
  w: FactWords,
  numbers?: ReadonlySet<string>,
): string | undefined {
  const told = factLines(p, w, undefined, numbers);
  return told.length ? [w.opens, ...told].join('\n- ') : undefined;
}
