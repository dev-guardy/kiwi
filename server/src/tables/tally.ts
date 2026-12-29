/**
 * What a long register comes to, counted from all its rows, as a passage of the source.
 *
 * A model asked to write about a register of three thousand rows wrote out the first four hundred of them, one by one, until its
 * reply was cut off, and under "발전기" listed cameras; the page said nothing of what the register adds up to. The rows of a register
 * are looked up, not told. What can be told is how many entries it has and of what kinds, from when to when, and what its amounts come
 * to, and that no model counts right: it is reckoned here, once, when the file is read, and stands before the rows as a passage like any
 * other. A page is written from it, a line cites it, a search for "지역별 민원 건수" finds it, and with next month's file it changes, and
 * the pages that rest on it with it.
 *
 * Pure: the tables are put together from the passages (whole.ts), and the words come from the content.
 */
import { runsOn, wayColumn } from './ledger.ts';
import { type Cell, type Column, spelledAlike, type WholeTable } from './whole.ts';

/** A table is a register from so many rows on, where they do not stand in one passage: a shorter one is written out as it is. */
const ROWS_LEAST = 30;
/** A column of text holds sentences where its cells are this long on average, and half of them are filled: such rows have something to say. */
const SENTENCE_CHARS = 40;
/** Rows that are heads themselves are so many of a table that has others inside it. */
const HEADS_SHARE = 0.03;
/** A column of words says of what kind an entry is where it has no more values than this, and each stands for a few entries at least. */
const KINDS_MOST = 40;
const KINDS_SHARE = 0.34;
/** Kinds counted in a table of their own, with what their amounts come to; of a longer list, the first ones in a line. */
const KINDS_TABLED = 15;
const KINDS_TOLD = 12;
/** Columns told, breakdowns, and amounts in each: a sheet of a hundred columns is not told whole. */
const COLUMNS_MOST = 24;
const BREAKDOWNS_MOST = 5;
const AMOUNTS_MOST = 3;
/** Rows named for the largest and the least amount; where more have it, it says nothing of any. */
const TIES_MOST = 3;
const VALUE_CHARS = 60;
/** What stands around the table (its title, its unit, a note under it), as much of it. */
export const AROUND_CHARS = 1200;
const EXAMPLES = 3;
/** Months told one by one; a longer time is told by its years. */
const MONTHS_MOST = 24;

/** The words a tally is written in (content, parse.tally). */
export interface TallyWords {
  label: (sheet: string) => string;
  rows: (n: number, missing: number) => string;
  columns: (names: string[]) => string;
  around: string;
  kinds: (n: number) => string;
  distinct: (n: number) => string;
  others: (kinds: number, entries: number) => string;
  empty: (n: number) => string;
  alike: (groups: string[][]) => string;
  rowsOf: (n: number) => string;
  values: string;
  range: (from: string, to: string) => string;
  months: string;
  years: string;
  month: (year: string, month: number, oneYear: boolean) => string;
  year: (year: string) => string;
  sum: string;
  average: string;
  least: string;
  most: string;
  count: string;
  share: string;
  by: (column: string) => string;
  totals: string;
  examples: string;
}

/** How a tally opens, in either language of the content: what a passage is known by where its text is all there is of it. */
const MARK = /^\[(?:집계|Tally)\]/;
export const isTallyText = (text: string): boolean => MARK.test(text);
/** What a tally says before it goes through its columns: what stands around the table, and what the columns are. */
export const columnsOfTally = (text: string): string => text.split('\n\n', 1)[0]!.split('\n').slice(1).join('\n');

const lengthOf = (c: Cell) => (typeof c === 'string' ? [...c].length : 0);

/** Whether rows of a table are sentences to be read rather than entries to be looked up. */
function hasSentences(t: WholeTable): boolean {
  return t.columns.some((c, k) => {
    if (c.type !== 'text') return false;
    const held = t.rows.map((r) => lengthOf(r[k] ?? null)).filter(Boolean);
    return held.length * 2 >= t.rows.length && held.reduce((n, l) => n + l, 0) / held.length >= SENTENCE_CHARS;
  });
}

/** Whether rows name columns, as the head does: a report with tables inside its table, and what is counted of it is nothing. */
export function hasHeads(t: WholeTable): boolean {
  const names = new Set(t.columns.map((c) => c.name.toLowerCase()));
  const heads = t.rows.filter((r) => r.filter((c) => typeof c === 'string' && names.has(c.toLowerCase())).length > 1);
  return heads.length > t.rows.length * HEADS_SHARE;
}

/** A register: more rows than are read in one go, each an entry of short values. */
export const isRegister = (t: WholeTable): boolean =>
  t.rows.length >= ROWS_LEAST && t.passages.size > 1 && !hasSentences(t) && !hasHeads(t);

const shortened = (v: string) => ([...v].length > VALUE_CHARS ? `${[...v].slice(0, VALUE_CHARS).join('')}…` : v);
export const cellOf = (v: string) => shortened(v).replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

/**
 * A number as people read it: thousands apart, and no more places than it needs. `of`: the column it is from, or adds
 * up; it has that column's decimals then, all of them: a bill of 52,891.80 is not 52,892.
 */
export function figure(n: number, unit = '', of?: Pick<Column, 'places' | 'cents'>): string {
  const size = Math.abs(n);
  const places = of?.places ?? (Number.isInteger(n) || size >= 1000 ? 0 : size >= 100 ? 1 : size >= 0.1 ? 2 : 4);
  const said = n
    .toLocaleString('en-US', {
      minimumFractionDigits: of?.cents && Math.abs(n - Math.round(n)) >= 0.005 ? 2 : 0,
      maximumFractionDigits: places,
    })
    .replace(/^-0$/, '0');
  return /^[₩$€£¥]$/.test(unit) ? `${unit}${said}` : `${said}${unit}`;
}
const shareOf = (n: number, all: number) => `${((n / all) * 100).toFixed(1)}%`;

const YEAR = (v: Cell) => typeof v === 'number' && Number.isInteger(v) && v >= 1900 && v <= 2100;
/** What a rate, a price or a mark is written with, or called: a column of these is averaged and never added up. */
const RATE = /^(?:%|℃|°c?|점|배|도)$/i;
const RATED =
  /(?:단가|비율|비중|[가-힣](?:율|률)|평균|점수|평점|나이|연령|온도|기온|[単单單][価价價]|[比率歳]率?|平均|得点|分数|分數|年[齢龄齡]|[温溫]度)$|(?<!\p{L})(?:price|rate|ratio|average|avg|mean|score|age|temperature|percent(?:age)?|(?:einzel|stück)?preis|\p{L}*quote|\p{L}*satz|anteil|durchschnitt|alter|temperatura?|prix(?:\sunitaire)?|taux|moyenne|âge|note|precio(?:\sunitario)?|tasa|promedio|edad|prezzo(?:\sunitario)?|tasso|età|preço(?:\sunitário)?|taxa|idade|цена|ставка|доля|среднее|возраст|температура|cena|wiek|fiyat|oran|yaş)$|%/iu;
export const addsUp = (c: Read) =>
  c.column.means
    ? c.column.means === 'total'
    : !RATE.test(c.column.unit ?? '') && !RATED.test(c.name.replace(/\s*\([^)%]*\)$/, ''));
/** A column of figures that say which and not how many, by its name ("사업 번호", "Project ID", "No."). */
const NUMBERED =
  /(?:번호|코드|순번|연번|식별자|등급|순위|차수|면수|페이지|番号|编号|編號|コード|代码|代碼|序号|序號|排名|順位|(?:^|[^a-z])(?:id|no\.?|nr\.?|number|code|zip|key|index|rank|level|page))$|^#$/i;
/** What says which one and not how many: the third month, the second round, the fifth floor. */
const IN_ORDER = /^(?:월|분기|차|호|위|번|등급|학년|층|쪽|月|季度?|四半期|号|號|位|番|階|楼|頁|页|年生)$/;
/** What things are counted and measured in, where a column is named by it alone. */
const COUNTED =
  /^(?:명|인|개|건|회|대|원|권|부|매|장|점|세|일|분|초|시간|년|[人名件個个回次台元円枚本冊册部歳岁日分秒年]|kg|km|cm|mm|m|g|t|l)$/i;
/** From here on up a few numbers that follow one another are no amounts: buildings 101 to 106, rooms 301 to 304. */
const BAND_FROM = 100;
/**
 * Whether the figures of a column say which and not how many, though its name does not tell: a column named by what stands
 * behind its figures ("동": 101동, "반": 3반), a few numbers from a hundred up that follow one another, or numbers given out one
 * to an entry. Taken for an amount, the building of a complaint had a sum, and its "largest, 106" was told as where most
 * complaints came from.
 */
function saysWhich(column: Column, values: number[], rows: number): boolean {
  if (!values.every((v) => Number.isInteger(v) && v > 0)) return false;
  const unit = column.unit ?? '';
  if (unit) return !COUNTED.test(unit) && column.name.split(/\s+/).at(-1) === unit;
  const [least, most] = [Math.min(...values), Math.max(...values)];
  if (values.length < 3 || least < BAND_FROM || RATED.test(column.name)) return false;
  const band = most - least < values.length * 2 && values.length * 2 <= rows;
  return band || (values.length >= rows * ONE_EACH && handedOut(values));
}

/** Numbers given out one to an entry are hardly ever given twice: a desk that two people share has one extension. */
const ONE_EACH = 0.95;
/** So many of the numbers have the next one, or the one before, among them where they were given out in runs. */
const IN_RUNS = 0.8;
/** How much likelier an even spread has to be than a gathering before figures are taken for numbers given out (3 nats: twenty times). */
const EVEN_BY = 3;
/**
 * Whether different figures were given out rather than measured: telephone extensions, lockers, tickets. The extensions of a
 * company had a sum and an average in each division, and its page told of them.
 *
 * They were given out in runs (201 to 215, 301 to 320), or are spread evenly over all the numbers of their length, which a
 * quantity is not: it gathers about some value, and thins out away from it. So the figures are weighed as either, by how likely each
 * makes them: an even spread over the numbers of that many digits, against the normal and the lognormal that fit them best, and
 * against the spread of quantities over a power of ten, three in ten of which begin with a 1 (Benford 1938).
 */
function handedOut(values: number[]): boolean {
  const has = new Set(values);
  const beside = values.filter((v) => has.has(v - 1) || has.has(v + 1)).length;
  if (beside >= values.length * IN_RUNS) return true;
  const digits = String(values[0]).length;
  if (values.some((v) => String(v).length !== digits)) return false;
  const even = -values.length * Math.log(9 * 10 ** (digits - 1));
  const gathered = (of: number[]) => {
    const mean = of.reduce((n, v) => n + v, 0) / of.length;
    const variance = of.reduce((n, v) => n + (v - mean) ** 2, 0) / of.length;
    return (-of.length / 2) * (Math.log(2 * Math.PI * variance) + 1);
  };
  const logs = values.map((v) => Math.log(v));
  const logged = logs.reduce((n, v) => n + v, 0);
  const amount = Math.max(gathered(values), gathered(logs) - logged, -logged - values.length * Math.log(Math.log(10)));
  return even - amount > EVEN_BY;
}

/** An amount with no more values than this is told by them as well: a month, a grade, a floor is written as a number too. */
const VALUES_TOLD = 12;

/** A kind that has its place among the others: a month, a quarter, a school year. */
const IN_TURN = /^\d{1,4}\s?[^\d\s]{0,3}$/;

export interface Read {
  name: string;
  column: Column;
  at: number;
  /** `kind`: says of what kind an entry is. `amount`: how much. `day`: when. `name`: which one it is, or a remark. */
  is: 'kind' | 'amount' | 'day' | 'name';
  /** Its values and how many entries have each, the most frequent first. */
  counts: Array<[string, number]>;
  empty: number;
}

/** The value of a cell as a kind: years and numbers of a few values are kinds too. */
export const said = (c: Cell): string | undefined => (c === null ? undefined : typeof c === 'number' ? String(c) : c);

/** A kind as its cells write it: with what stands behind the figure, "101동". */
export const asWritten = (c: Read, v: string): string =>
  c.column.type === 'number' && c.column.unit ? `${v}${c.column.unit}` : v;

export function readColumns(t: WholeTable): Read[] {
  return t.columns.map((column, at) => {
    const counted = new Map<string, number>();
    let empty = 0;
    let years = column.type === 'number';
    let inOrder = 0;
    let last: Cell = null;
    for (const r of t.rows) {
      if (typeof r[at] === 'number' && typeof last === 'number' && r[at] === last + 1) inOrder++;
      last = r[at] ?? null;
      const v = said(r[at] ?? null);
      if (v === undefined) {
        empty++;
        continue;
      }
      if (years && !YEAR(r[at]!)) years = false;
      counted.set(v, (counted.get(v) ?? 0) + 1);
    }
    const filled = t.rows.length - empty;
    const few = counted.size > 0 && counted.size <= KINDS_MOST && counted.size <= filled * KINDS_SHARE;
    const is = !filled
      ? 'name'
      : column.type === 'date'
        ? 'day'
        : column.type === 'number' &&
            column.means !== 'which' &&
            !years &&
            !NUMBERED.test(column.name) &&
            !IN_ORDER.test(column.unit ?? '') &&
            inOrder < (filled - 1) * 0.9 &&
            !saysWhich(column, [...counted.keys()].map(Number), filled)
          ? 'amount'
          : few
            ? 'kind'
            : 'name';
    // "1월, 2월, …", "2023, 2024": in their own order. Everything else, the most frequent first.
    const inTurn = years || [...counted.keys()].every((v) => IN_TURN.test(v));
    const counts = [...counted].sort((a, b) =>
      inTurn ? Number.parseInt(a[0], 10) - Number.parseInt(b[0], 10) : b[1] - a[1],
    );
    return { name: column.name, column, at, is, counts, empty };
  });
}

/** Which entry it is: the first column whose values tell most rows apart. */
const naming = (columns: Read[], rows: number): Read | undefined =>
  columns.find((c) => c.is === 'name' && c.counts.length * 2 > rows);

/** The columns without those that say again what an earlier one said. */
function eachOnce(t: WholeTable, columns: Read[]): Read[] {
  const same = (a: Read, b: Read) =>
    a.counts.length === b.counts.length && a.empty === b.empty && t.rows.every((r) => r[a.at] === r[b.at]);
  return columns.filter((c, i) => !c.counts.length || !columns.slice(0, i).some((b) => same(b, c)));
}

function amountLine(t: WholeTable, c: Read, w: TallyWords, by: Read | undefined, comesTo: boolean): string[] {
  const held = t.rows.flatMap((r, i) => (typeof r[c.at] === 'number' ? [{ v: r[c.at] as number, i }] : []));
  const unit = c.column.unit ?? '';
  if (c.counts.length === 1) return [`${figure(held[0]!.v, unit, c.column)} (${w.rowsOf(held.length)})`];
  const sum = held.reduce((n, x) => n + x.v, 0);
  let [least, most] = [held[0]!.v, held[0]!.v];
  for (const { v } of held) {
    if (v < least) least = v;
    if (v > most) most = v;
  }
  const whose = (v: number) => {
    const rows = held.filter((x) => x.v === v);
    if (!by || rows.length > TIES_MOST) return '';
    const names = rows.map((x) => said(t.rows[x.i]![by.at] ?? null)).filter((n): n is string => !!n);
    return names.length ? ` (${names.map(cellOf).join(', ')})` : '';
  };
  return [
    ...(comesTo ? [`${w.sum} ${figure(sum, unit, c.column)}`] : []),
    `${w.average} ${figure(sum / held.length, unit, c.column.cents ? c.column : undefined)}`,
    `${w.least} ${figure(least, unit, c.column)}${whose(least)}`,
    `${w.most} ${figure(most, unit, c.column)}${whose(most)}`,
    ...(c.counts.length <= VALUES_TOLD && c.counts.length * 4 <= held.length
      ? [
          `${w.values}: ${[...c.counts]
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([v, n]) => `${figure(Number(v), unit, c.column)} (${figure(n)})`)
            .join(', ')}`,
        ]
      : []),
  ];
}

function dayLine(t: WholeTable, c: Read, w: TallyWords): string[] {
  const days = t.rows
    .map((r) => r[c.at])
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.slice(0, 10))
    .sort();
  const [from, to] = [days[0]!, days.at(-1)!];
  if (from === to) return [from];
  const tally = (length: number) => {
    const n = new Map<string, number>();
    for (const d of days) n.set(d.slice(0, length), (n.get(d.slice(0, length)) ?? 0) + 1);
    return [...n];
  };
  const months = tally(7);
  const years = tally(4);
  const range = w.range(from, to);
  if (months.length < 2) return [range];
  if (months.length <= MONTHS_MOST)
    return [
      range,
      `${w.months}: ${months.map(([m, n]) => `${w.month(m.slice(0, 4), +m.slice(5), years.length === 1)} ${figure(n)}`).join(', ')}`,
    ];
  return years.length <= MONTHS_MOST
    ? [range, `${w.years}: ${years.map(([y, n]) => `${w.year(y)} ${figure(n)}`).join(', ')}`]
    : [range];
}

/** The entries of each kind, with what their amounts come to, as a table. */
function breakdown(t: WholeTable, c: Read, amounts: Read[], adds: (c: Read) => boolean, w: TallyWords): string[] {
  const of = new Map<string, { n: number; sums: number[]; held: number[] }>();
  for (const r of t.rows) {
    const kind = said(r[c.at] ?? null);
    if (kind === undefined) continue;
    const x = of.get(kind) ?? { n: 0, sums: amounts.map(() => 0), held: amounts.map(() => 0) };
    x.n++;
    amounts.forEach((a, k) => {
      const v = r[a.at];
      if (typeof v !== 'number') return;
      x.sums[k]! += v;
      x.held[k]!++;
    });
    of.set(kind, x);
  }
  const cols = amounts.flatMap((a, k) => {
    const unit = a.column.unit ?? '';
    const average = {
      head: `${a.name} ${w.average}`,
      of: (x: { sums: number[]; held: number[] }) =>
        x.held[k] ? figure(x.sums[k]! / x.held[k]!, unit, a.column.cents ? a.column : undefined) : '',
    };
    return !adds(a)
      ? [average]
      : [
          {
            head: `${a.name} ${w.sum}`,
            of: (x: { sums: number[]; held: number[] }) => (x.held[k] ? figure(x.sums[k]!, unit, a.column) : ''),
          },
          average,
        ];
  });
  return [
    w.by(c.name),
    `| ${[c.name, w.count, w.share, ...cols.map((x) => x.head)].map(cellOf).join(' | ')} |`,
    ...c.counts.map(([kind]) => {
      const x = of.get(kind)!;
      return `| ${[cellOf(asWritten(c, kind)), figure(x.n), shareOf(x.n, t.rows.length), ...cols.map((col) => col.of(x))].join(' | ')} |`;
    }),
  ];
}

/** What a register comes to, in lines. `around` is what stands over and under its rows in the sheet. */
export function tallyOf(t: WholeTable, around: string[], w: TallyWords): string {
  const all = eachOnce(t, readColumns(t));
  const columns = all.slice(0, COLUMNS_MOST);
  // A column hardly anybody filled in says nothing of the kinds of entry there are.
  const filled = (c: Read) => (t.rows.length - c.empty) * 10 >= t.rows.length;
  const amounts = columns.filter((c) => c.is === 'amount' && c.counts.length > 1 && filled(c)).slice(0, AMOUNTS_MOST);
  const kinds = columns.filter((c) => c.is === 'kind');
  const tabled = new Set(
    kinds.filter((c) => c.counts.length > 1 && c.counts.length <= KINDS_TABLED && filled(c)).slice(0, BREAKDOWNS_MOST),
  );
  const by = naming(columns, t.rows.length);
  const adds = (c: Read) => addsUp(c) && !runsOn(t, c, amounts);
  const way = wayColumn(columns);
  const line = (c: Read): string => {
    const alike = c.is === 'kind' ? spelledAlike(c.counts.map(([v]) => v)) : [];
    const rest = [
      ...(c.empty ? [w.empty(c.empty)] : []),
      ...(alike.length ? [w.alike(alike.map((l) => l.map(cellOf)))] : []),
    ];
    const told = (() => {
      if (!c.counts.length) return [];
      // What came in and what went out are no sum of anything, unless one of them is written with a minus.
      if (c.is === 'amount')
        return amountLine(t, c, w, by, adds(c) && !(way && c.counts.every(([v]) => Number(v) >= 0)));
      if (c.is === 'day') return dayLine(t, c, w);
      if (c.is === 'name') return [w.distinct(c.counts.length)];
      if (tabled.has(c)) return [w.kinds(c.counts.length)];
      const first = c.counts.slice(0, KINDS_TOLD);
      const left = c.counts.slice(KINDS_TOLD);
      return [
        `${w.kinds(c.counts.length)}: ${first.map(([v, n]) => `${cellOf(asWritten(c, v))} (${figure(n)})`).join(', ')}${
          left.length
            ? `, ${w.others(
                left.length,
                left.reduce((n, [, m]) => n + m, 0),
              )}`
            : ''
        }`,
      ];
    })();
    return `- ${c.name}: ${[...told, ...rest].join(' · ')}`;
  };
  const noted = around.join('\n').slice(0, AROUND_CHARS);
  const example = (r: Cell[]) => `| ${columns.map((c) => cellOf(said(r[c.at] ?? null) ?? '')).join(' | ')} |`;
  return [
    w.rows(t.rows.length, t.missing),
    ...(noted ? [`${w.around} ${noted}`] : []),
    w.columns(all.map((c) => c.name)),
    '',
    ...columns.map(line),
    ...[...tabled].flatMap((c) => ['', ...breakdown(t, c, amounts, adds, w)]),
    ...(t.totals.length ? ['', w.totals, ...t.totals.slice(0, 6)] : []),
    '',
    w.examples,
    `| ${columns.map((c) => cellOf(c.name)).join(' | ')} |`,
    ...t.rows.slice(0, EXAMPLES).map(example),
  ].join('\n');
}
