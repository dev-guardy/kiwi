/**
 * The tables of a source as wholes, put together again from its passages.
 *
 * A register of three thousand rows is passages of twenty, and whoever answers a question is given two or three of them.
 * Asked how many entries are of one kind, a model counted those it had before it and said "three in all" where the sheet
 * has eight, "30" where it has 46. No passage holds such an answer: the whole table does. All its rows are in the wiki,
 * the ones kept only to be found too (parse/sheet.ts), each passage of them under the rows that name the columns; put
 * together, they are what a question is reckoned from (reckon.ts).
 *
 * A cell is read as what its column holds: a number as a number, with its unit told once for the column, a date as
 * YYYY-MM-DD, everything else as it is written. The rows that add up the others ("합계") are set apart, or every sum
 * would count each entry twice. Pure.
 */
import { inCommonYears, MONTH_OF } from '../util/months.ts';
import { decimalComma, withPoints } from '../util/notation.ts';
import { headRows, rowCells, rowsOverHead } from '../util/table.ts';

/** The formats whose sources are tables: what LibreOffice turns into sheets among them. */
export const SHEETS = ['xlsx', 'xls', 'xlsb', 'ods', 'csv', 'tsv'];

/** A passage of the source, in the order of the source. */
export interface TablePassage {
  segment_id: string;
  label: string;
  /** The sheet it is of, by its place among the tabs; nothing in a file without sheets. */
  page: number | null;
  text: string;
}

export type Cell = string | number | null;
/** What the figures of a column are (meant.ts): added up they mean something; only their average does; they say which one. */
export type Means = 'total' | 'level' | 'which';

export interface Column {
  name: string;
  type: 'text' | 'number' | 'date';
  /** What its numbers are written with, where every one is ("원", "%"). */
  unit?: string;
  /** How many of them are written without it, where some are. */
  bare?: number;
  /** The decimals its numbers are written with, three at the most: what they come to is given with as many. */
  places?: number;
  /** Those are the hundredths of a sum of money: "86.40" and never "86.4". */
  cents?: boolean;
  /** Cells of a column of numbers or dates that hold neither, as written, each once. */
  odd?: string[];
  /** What the sources call it, where that is another word: asked for by it, it is this column that is meant. */
  called?: string[];
  /** What its figures are, where a model has said (meant.ts). */
  means?: Means;
}
export interface WholeTable {
  /** The name of its sheet; nothing where it has none. */
  sheet: string;
  /** The line right over it, where the source has more than one table under the same names. */
  title: string;
  columns: Column[];
  rows: Cell[][];
  /** A cell of a row as the source writes it. */
  written: (row: number, column: number) => string;
  /** Its decimals are written with a comma ("1.234,50"). */
  comma?: boolean;
  /** The rows that add up others, as written: not among `rows`. */
  totals: string[];
  /** Rows the file has here and the wiki does not. */
  missing: number;
  /** The passages it stands in. */
  passages: Set<string>;
}

const isRow = (line: string) => line.startsWith('|');
/** "접수 대장 (3/13)": which part of a sheet a passage is. */
export const PART = /\s*\(\d+\/\d+\)$/;
/** The line that stands for rows not written out ("… 2191행 더 있음 …", "… 40 rows left out …"): it cuts no table in two. */
export const GAP = /^…\s.*\s…$/;
/** A column named by a time ("2024", "3월", "1분기", "3月"): several of these stand for the same thing, measured again. */
const TIME =
  /^(?:(?:fy\s?)?(?:19|20)\d{2}\s?(?:년도?|[aefp])?|fy\s?\d{2}[aefp]?|(?:[1-4]q|[12]h)\s?['’]?(?:20)?\d{2}\s?[aefp]?|\d{1,2}\s?(?:월|분기|차|주|주차|일)|(?:19|20)\d{2}\s?[./-]\s?\d{1,2}|(?:19|20)\d{2}\s?년\s?\d{1,2}\s?(?:월|분기)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}\.?|(?:19|20)\d{2}\s?年度?|(?:(?:19|20)\d{2}\s?年\s?)?(?:\d{1,2}\s?月|第?\s?[1-4一二三四]\s?(?:四半期|季度?)))$/i;
/** Whether a column is named by a time, a month in the language of its table among them ("März", "avril", "มีนาคม"). */
export const isTime = (name: string): boolean =>
  TIME.test(name) || MONTH_OF.has(name.normalize('NFKC').toLowerCase().replace(/\.$/, ''));
/** A row of times in the middle of a table heads another, that stands right under it on the page. */
const headsAnother = (row: string): boolean => {
  const cells = rowCells(row);
  return cells.length > 3 && cells.slice(1).every(isTime);
};
/** A cell a long text goes on in. */
const GOES_ON = '〃';
/** A column's name is this long at most: a survey's question names one as well. */
const NAME_CHARS = 60;

interface Raw {
  page: number | null;
  sheet: string;
  /** The heading it stands under. */
  part: string;
  title: string;
  head: string[];
  rows: string[];
  passages: Set<string>;
  missing: number;
}

/** The tables of a source, in order. `leftOut` reads how many rows a line says were left out, where it says so (content, parse.sheetRowsOmitted). */
export const wholeTables = (passages: TablePassage[], leftOut: (line: string) => number = () => 0): WholeTable[] => {
  const source = passages.map((p) => p.text).join('\n');
  return together(rawTables(passages, leftOut))
    .map((t) => tableOf(t, source))
    .filter((t) => t.rows.length > 0 && t.columns.length > 1);
};

/** The tables as they are written, each row in its table once, under the one head. */
export function rawTables(passages: TablePassage[], leftOut: (line: string) => number = () => 0): Raw[] {
  const raw: Raw[] = [];
  const sheets = new Map<number | null, string>();
  const parts = new Set<string>();
  const partOf = (p: TablePassage) => p.label.replace(PART, '');
  // A file without sheets is one where all of it goes by one name; else its passages have headings of their own.
  const isOne = new Set(passages.map(partOf)).size === 1;
  for (const p of passages) {
    const lines = p.text.split('\n').map((l) => l.trim());
    const named = lines[0] && !isRow(lines[0]) && !GAP.test(lines[0]) ? lines[0] : '';
    const part = partOf(p);
    if (!sheets.has(p.page)) sheets.set(p.page, (p.page !== null || isOne) && named === part ? named : '');
    const sheet = sheets.get(p.page)!;
    // A part of the sheet under a heading of its own names its tables, in each passage it is cut into.
    if (lines[0] === part && part !== sheet) parts.add(`${p.page}\n${part}`);
    // The name of a form is put together of its lines ("○○ 규정 [서식 3]", "물품 인수증").
    const headed = lines.some((l) => l.length > 2 && !isRow(l) && (l.includes(part) || part.includes(l)));
    for (let i = 0, over = parts.has(`${p.page}\n${part}`) ? part : ''; i < lines.length; ) {
      if (!isRow(lines[i]!)) {
        const line = lines[i++]!;
        const gone = leftOut(line);
        if (gone && raw.length) raw.at(-1)!.missing += gone;
        // The first line of a passage names its sheet, says that it goes on, or is over a table like any other.
        if (line && !GAP.test(line) && (i > 1 || !line.startsWith(part))) over = line;
        continue;
      }
      let end = i;
      // A row of times that is no part of this table's head heads the next one.
      while (end < lines.length && isRow(lines[end]!)) {
        if (headsAnother(lines[end]!) && headRows(lines.slice(i, end + 1)) <= end - i) break;
        end++;
      }
      const rows = lines.slice(i, end);
      const head = rows.slice(0, headRows(rows));
      // Two lists of a document with the same columns, each under a heading of its own, are two. Where a page of it only goes
      // on, no heading stands over the rows.
      const runsOn = (t: Raw) => p.page !== null || t.part === part || !headed;
      // A part of a table read before its head was told from the rows over it has only those.
      const same = raw.findLast(
        (t) =>
          t.page === p.page &&
          runsOn(t) &&
          (t.head.join('\n') === head.join('\n') ||
            (rowsOverHead(t.head) >= head.length && t.head.slice(0, head.length).join('\n') === head.join('\n'))),
      );
      const into =
        same && (!over || over === same.title)
          ? same
          : { page: p.page, sheet, part, title: over, head, rows: [], passages: new Set<string>(), missing: 0 };
      if (into !== same) raw.push(into);
      into.rows.push(...rows.slice(head.length));
      into.passages.add(p.segment_id);
      over = '';
      i = end;
    }
  }
  return raw;
}

/** The column that says which sheet a row is of, in a table that runs over several ("1월", "2월", …). */
const SHEET_COLUMN = { ko: '시트', en: 'sheet' };

/** The same table kept a sheet to each month is one table, whose rows say which sheet they are of. */
function together(raw: Raw[]): Array<Raw & { sheets?: string[] }> {
  const out = new Map<string, Raw & { sheets?: string[] }>();
  for (const t of raw) {
    const key = t.sheet ? t.head.join('\n') : `${t.page}\n${t.title}\n${t.head.join('\n')}`;
    const first = out.get(key);
    if (!first || first.page === t.page || !t.head.length) {
      out.set(first ? `${key}\n${out.size}` : key, t);
      continue;
    }
    first.sheets ??= first.rows.map(() => first.sheet);
    first.sheets.push(...t.rows.map(() => t.sheet));
    // What heads one sheet ("2025년 1월 …") is no title of them all.
    if (t.title !== first.title) first.title = '';
    first.rows = [...first.rows, ...t.rows];
    first.missing += t.missing;
    first.passages = new Set([...first.passages, ...t.passages]);
  }
  return [...out.values()];
}

/** What a row that adds up others is called in the languages a table may be in: added up with the rest it doubles the sum. */
const TOTALS_ELSEWHERE = [
  '(?:小|合|総|總|总|累|共)?[計计]|[総總总]?合[計计]|合算|[総總总]額',
  '(?:gesamt|zwischen|end|teil)?summen?|gesamt(?:betrag|kosten|ergebnis)?|insgesamt|zusammen',
  '(?:sous-?\\s?)?totaux|(?:sous-?\\s?)total(?:\\s(?:général|ht|ttc))?|total\\s(?:général|ht|ttc|general|geral|generale)|montant total',
  'sub-?\\s?total|suma(?:\\stotal)?|soma|totale|sub-?\\s?totale|somma|totaal|sub-?\\s?totaal|eindtotaal',
  'всего|итого|итог|сумма|общий итог|промежуточный итог|усього|разом',
  'razem|ogółem|łącznie|celkem|spolu|összesen|(?:rész|vég)?összeg|yhteensä|summa|totalt|delsumma|i alt|sammenlagt',
  '(?:ara\\s|genel\\s)?toplam|jumlah|tổng(?:\\scộng)?|cộng|σύνολο|(?:γενικό|μερικό)\\sσύνολο',
  'المجموع|الإجمالي|الاجمالي|إجمالي|مجموع|סה["״]כ|סך הכל|รวม(?:ทั้งสิ้น|ทั้งหมด|เงิน)?|ยอดรวม|कुल(?:\\sयोग)?|योग|جمع(?:\\sکل)?',
];
/** What a row that adds up others is called, alone in its cell. */
const TOTAL = new RegExp(
  `^(?:(?:총|누|소|중|합|월|연|부분|전체)\\s?[합계]?\\s?계|계|총합|합산|총\\s?합계|(?:grand\\s|sub[\\s-]?)?totals?|sum|Σ|${TOTALS_ELSEWHERE.join('|')})$`,
  'i',
);
/** What it is called with what it adds up, first in its row: "직위 소계", "경영본부 합계", "東京支店 小計". */
const TOTAL_OF = /(?:소계|합계|총계|누계|[小合総總总累][計计]|zwischensumme|sous-total|subtotale?)$/i;
/** The same where the row has no other words: these are also what an entry may say of itself. */
const TOTAL_ALONE =
  /^(?:전체|총|all|평균|average|avg\.?|mean|平均值?|全体|durchschnitt|mittelwert|moyennes?|promedio|gemiddelde|среднее|średnia|ortalama|المتوسط|เฉลี่ย|ค่าเฉลี่ย)$/i;

function addsUp(cells: string[]): boolean {
  const words = [
    ...new Set(cells.filter((c) => c && c !== GOES_ON && !isNumber(c)).map((c) => c.replace(/\s*[:：]$/, ''))),
  ];
  return (
    words.some((c) => TOTAL.test(c)) ||
    TOTAL_OF.test(words[0] ?? '') ||
    (words.length === 1 && TOTAL_ALONE.test(words[0]!))
  );
}

function tableOf(t: Raw & { sheets?: string[] }, source: string): WholeTable {
  const korean = /[가-힣]/.test(t.head.join(''));
  // Two columns of one name ("점수 | 점수") are taken for a group with its names in the row under it, and that row for one
  // of the head (util/table.ts). A row with an amount or a date in it is an entry.
  const names = t.head.findIndex((line, k) =>
    k > 0 ? !goesOn(t, k) && (isEntry(rowCells(line)) || likeThoseUnder(t, k)) : namesNothing(t),
  );
  const head = (names < 0 ? t.head : t.head.slice(0, names)).map(rowCells);
  const lines = names < 0 ? t.rows : [...t.head.slice(names), ...t.rows];
  const sheetOf = names < 0 ? t.sheets : t.sheets && [...t.head.slice(names).map(() => t.sheets![0]!), ...t.sheets];
  const width = Math.max(...head.map((r) => r.length), ...lines.slice(0, 200).map((r) => rowCells(r).length), 0);
  const totals: string[] = [];
  const cells: string[][] = [];
  const sheets: string[] = [];
  // A row of one cell in a table of several names the rows under it ("| 2. 시청각 기록물 |").
  const groups: string[] = [];
  let group = '';
  lines.forEach((line, k) => {
    const row = rowCells(line);
    if (row.length === 1 && width > 1) {
      group = row[0]!;
      return;
    }
    if (addsUp(row)) {
      totals.push(line);
      return;
    }
    cells.push(row);
    groups.push(group);
    sheets.push(sheetOf?.[k] ?? '');
  });
  const comma = decimalComma([...t.head, ...lines.slice(0, LOOKED_AT_ROWS)].join('\n'), source);
  const japanese = /[\u3040-\u30ff]/.test(source);
  const called = Array.from({ length: width }, (_, k) => nameOf(head, k));
  const columns: Column[] = [];
  const values: Cell[][] = [];
  const asHeld: string[][] = [];
  const taken = new Set<string>();
  const add = (name: string, held: string[], read = readColumn(held, comma, japanese)) => {
    let own = name;
    for (let n = 2; taken.has(own.toLowerCase()); n++) own = `${name} ${n}`;
    taken.add(own.toLowerCase());
    columns.push({ name: own, ...read.column });
    values.push(read.values);
    asHeld.push(held);
  };
  // "1월", "2월": the name of a sheet or of a group is a name, whatever it is written with.
  if (t.sheets) add(korean ? SHEET_COLUMN.ko : SHEET_COLUMN.en, sheets, asWords(sheets));
  if (groups.some(Boolean)) add(korean ? '구분' : 'group', groups, asWords(groups));
  called.forEach((name, k) => {
    const held = cells.map((r) => r[k] ?? '');
    if (name || held.some(Boolean)) add(name || `${korean ? NO_NAME.ko : NO_NAME.en} ${k + 1}`, held);
  });
  return {
    sheet: t.sheets ? '' : t.sheet,
    title: t.title,
    columns,
    rows: cells.map((_, r) => values.map((column) => column[r] ?? null)),
    written: (row, column) => asHeld[column]?.[row]?.replace(/\s+/g, ' ').trim() ?? '',
    ...(comma ? { comma } : {}),
    totals,
    missing: t.missing,
    passages: t.passages,
  };
}

const NO_NAME = { ko: '열', en: 'column' };
/** Whether a column goes by its place alone, for its table gives it no name. */
export const goesByPlace = (name: string): boolean =>
  Object.values(NO_NAME).some((n) => name.startsWith(`${n} `) && /^[\d ]+$/.test(name.slice(n.length)));

/** What a column is called: its cells in the rows of the head, from the top, each once ("1분기 매출"). */
function nameOf(all: string[][], k: number): string {
  const said: string[] = [];
  // What stands over the head tells of the table, and names no column of it.
  const head = all.slice(rowsOverHead(all.map((r) => `| ${r.join(' | ')} |`)));
  for (const row of head) {
    // A cell as wide as the table is its title and names no column.
    if (row.length === 1 && head.length > 1) continue;
    let at = k;
    while (at > 0 && row[at] === GOES_ON) at--;
    const cell = row[at];
    if (cell && !said.includes(cell)) said.push(cell);
  }
  return said
    .join(' ')
    .replace(/["\s]+/g, ' ')
    .trim()
    .slice(0, NAME_CHARS)
    .trim();
}

/** "1,200", "-3.5%", "△40", "(1,200)", "35 km": a sign, a currency, the figure, and what it counts. */
const NUMBER =
  /^([-+−–△▲▼])?\s?(\()?\s?((?:US|R|A|C|HK|NT|S)?[₩$€£¥₹₽₺₫฿]|(?:USD|EUR|KRW|JPY|GBP|CNY|CHF)(?=\s))?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:e([+-]?\d{1,3}))?\s?(\))?\s?(%|[₩$€£¥₹₽₺₫฿]|[a-zà-žа-я㎡㎥℃°/]{1,6}\d?|[가-힣]{1,3}|[\u4e00-\u9fff]{1,3}|[\u0e00-\u0e7f\u0600-\u06ff\u0900-\u097f]{1,8})?$/i;
/** "2025-10-03", "2025. 10. 3.", "2025년 10월 3일(금)", "'25.10.03", each with a time after it or not. */
const DATE =
  /^(\d{4}|'\d{2}|\d{2}(?=\.))\s?(?:[-./]|[년年])\s?(\d{1,2})\s?(?:[-./]|[월月])\s?(\d{1,2})\s?(?:[일日號号]|\.)?\s?(?:[(（][월화수목금토일月火水木金土日一二三四五六周週a-z]{1,3}[)）])?(?:[T,\s]\s?(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i;
/** Cells that say there is nothing to say. */
const NOTHING =
  /^(?:[-–—~.·―ー]|n\/?a|없음|해당\s?없음|미정|미상|〃|なし|無し|該当なし|未定|无|無|暂无|不详|keine?|k\.\s?a\.|entfällt|aucune?|néant|s\/o|ningun[oa]|nessun[oa]|nenhum[a]?|нет|н\/д|б\/д|brak|yok|ไม่มี|لا يوجد)$/i;
/** A column is of numbers, or of dates, where so many of its cells are: the others are remarks. */
const OF_A_KIND = 0.9;
/** A code and no quantity: it begins with a naught, or a column of them is as long as few amounts are and all of one length. */
const PADDED = /^0\d/;
const LONG = /^\d{13,}$/;
const areCodes = (cells: string[]): boolean => {
  if (cells.some((c) => PADDED.test(c))) return true;
  // The output of a country in its own money, or a budget in won, runs to fifteen digits, and to eleven a row below.
  const long = cells.filter((c) => LONG.test(c));
  return long.length > 0 && long.length >= cells.length * OF_A_KIND && new Set(long.map((c) => c.length)).size === 1;
};

/** A number that names a column: a year, a month, a quarter ("2024", "3월", "1분기", "2차"). */
const NAMING =
  /^(?:(?:19|20)\d{2}|\d{1,2}\s?(?:년도?|월|분기|차|주|일|회|학년|반|年度?|月|季度?|四半期|回|次|週|周|日))$/;
/** Whether a cell holds a figure, in whatever notation. */
const isNumber = (c: string) => NUMBER.test(c) || NUMBER.test(withPoints(c, true));
/** So many rows are looked at to tell how a table writes its numbers. */
const LOOKED_AT_ROWS = 200;
/** Whether a row under names holds an amount or a date. "1 | 2 | 3" counts the columns; "80 | 90" is somebody's marks. */
function isEntry(cells: string[]): boolean {
  const counted = cells.filter((c) => /^\d{1,2}$/.test(c));
  const inOrder = counted.every((c, i) => i === 0 || +c === +counted[i - 1]! + 1);
  return cells.some(
    (c) =>
      isDay(c) ||
      (isNumber(c) && !NAMING.test(c) && !isTime(c) && !(inOrder && counted.length > 1 && counted.includes(c))),
  );
}

/**
 * Whether what was taken for the head is an entry like those under it: a file of rows alone, as a system writes one out
 * ("20250103,1200,A17"). Its amounts and dates stand over amounts and dates, two of them at least, and that cannot be names.
 */
function namesNothing(t: Raw): boolean {
  if (!t.head.length || t.rows.length < 2) return false;
  const first = rowCells(t.head[0]!);
  const under = [...t.head.slice(1), ...t.rows.slice(0, 20)].map(rowCells);
  const isFigure = (c: string) => isDay(c) || (isNumber(c) && !NAMING.test(c) && !isTime(c));
  const figures = first.flatMap((c, k) => (isFigure(c) ? [k] : []));
  return (
    figures.length >= 2 &&
    figures.length * 2 >= first.filter(Boolean).length &&
    figures.every((k) => under.filter((r) => isFigure(r[k] ?? '')).length * 2 > under.length)
  );
}

/** Whether a second row of the head has a cell of the first over it again: one that is as high as the head ("Company" over "Company"). */
const goesOn = (t: Raw, k: number): boolean => {
  const over = rowCells(t.head[0]!);
  return rowCells(t.head[k]!).some((c, i) => !!c && c !== GOES_ON && c === over[i]);
};

/** So many rows are looked through for the like of one taken for a name. */
const LOOKED_THROUGH = 60;
/**
 * Whether a second row of the head is the first entry: a table whose first column runs over two ("구분 | 구분 | 인원")
 * has the row under it taken for names, and "동부 | 1지점 | 30" is counted by nobody. A name does not stand again in
 * the column it names, and what an entry says of its kind does, with other figures in it perhaps ("23년" over "24년").
 */
function likeThoseUnder(t: Raw, k: number): boolean {
  const shape = (c: string) => (/\p{L}/u.test(c) ? c.replace(/\d+/g, '0').replace(/\s+/g, '') : '');
  const over = t.head.slice(0, k).map(rowCells);
  const under = [...t.head.slice(k + 1), ...t.rows.slice(0, LOOKED_THROUGH)].map(rowCells);
  return rowCells(t.head[k]!).some(
    (c, i) => shape(c) && over.every((r) => r[i] !== c) && under.some((r) => shape(r[i] ?? '') === shape(c)),
  );
}

interface ReadColumn {
  column: Omit<Column, 'name'>;
  values: Cell[];
}

const asWords = (held: string[]): ReadColumn => ({ column: { type: 'text' }, values: held.map((c) => c || null) });

function readColumn(held: string[], comma = false, japanese = false): ReadColumn {
  const said = held.map((c) => c.replace(/\s+/g, ' ').trim());
  const filled = said.filter((c) => c && !NOTHING.test(c));
  const most = filled.length * OF_A_KIND;
  const kinds = [
    { type: 'date' as const, read: dateOf(filled, japanese) },
    {
      type: 'number' as const,
      read: numberOf(
        said.some((c) => c.startsWith('▼')),
        comma,
      ),
    },
  ];
  const codes = areCodes(filled);
  if (filled.length)
    for (const { type, read } of kinds) {
      if (type === 'number' && codes) continue;
      const units = new Map<string, number>();
      let n = 0;
      for (const c of filled) {
        const v = read(c);
        if (v === undefined) continue;
        n++;
        units.set(v.unit, (units.get(v.unit) ?? 0) + 1);
      }
      // Kilograms beside boxes are no column of amounts; a figure without its unit beside those with one is.
      if (n < most || [...units.keys()].filter(Boolean).length > 1) continue;
      const unit = [...units.keys()].find(Boolean);
      const odd = [...new Set(filled.filter((c) => read(c) === undefined))];
      return {
        column: {
          type,
          ...(unit ? { unit } : {}),
          ...(unit && units.has('') ? { bare: units.get('') } : {}),
          ...(type === 'number' ? placesOf(filled, comma) : {}),
          ...(odd.length ? { odd } : {}),
        },
        values: said.map((c) => read(c)?.value ?? null),
      };
    }
  return asWords(said);
}

/** So many decimals are what a figure is written with; more are what a program worked out. */
const PLACES_MOST = 3;
function placesOf(cells: string[], comma: boolean): Pick<Column, 'places' | 'cents'> {
  const each = cells.flatMap((c) => NUMBER.exec(withPoints(c, comma))?.[5]?.slice(1).length ?? []);
  const most = Math.max(0, ...each);
  if (!most || most > PLACES_MOST) return {};
  return { places: most, ...(each.every((n) => n === 2) ? { cents: true } : {}) };
}

/**
 * A figure and what it is written with, where a cell holds one. `rises`: ▲ stands beside ▼, and is no loss. `comma`: its
 * table writes decimals with a comma, and "1.250" is a thousand and more.
 */
export const numberOf =
  (rises: boolean, comma = false) =>
  (cell: string): { value: number; unit: string } | undefined => {
    const m = NUMBER.exec(withPoints(cell, comma));
    if (!m) return undefined;
    const [, sign, open, currency, whole, fraction = '', power, close, unit = ''] = m;
    if (!!open !== !!close) return undefined;
    const size = Number(`${whole!.replaceAll(',', '')}${fraction}${power ? `e${power}` : ''}`);
    // An accountant writes a loss as △ or ▲, or in brackets; beside a ▼, a ▲ is a rise.
    const below = (sign && '-−–△▼'.includes(sign)) || (sign === '▲' && !rises) || !!open;
    return { value: below ? -size : size, unit: unit || currency || '' };
  };

/** "02-Mar-2023", "2 March 2023", "15. März 2025", "15 de marzo de 2025", "20 กันยายน 2002"; "Mar 2, 2023". */
const NAMED_MONTH =
  /^(?:(\d{1,2})(?:\.|er|º)?[-\s](?:de\s)?([\p{L}\p{M}]{3,16})\.?[-,\s]+(?:de\s|del\s)?(\d{4})|([\p{L}\p{M}]{3,16})\.?\s(\d{1,2}),?\s(\d{4}))$/iu;
const monthOf = (word: string): number => {
  const said = word.normalize('NFKC').toLowerCase();
  return MONTH_OF.get(said) ?? MONTH_OF.get(said.slice(0, 3)) ?? 0;
};
/** Whether a cell is a day, however it is written. */
const isDay = (c: string): boolean => {
  const said = inCommonYears(c).trim();
  const m = NAMED_MONTH.exec(said);
  return m ? monthOf(m[2] ?? m[4]!) > 0 : DATE.test(said);
};
/** "12/20/2015", "20.12.2015": which of the first two is the day, the column says, or nobody does. */
const DAY_OR_MONTH = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;

const two = (n: string | number) => String(n).padStart(2, '0');
const dayOf = (y: string, m: number, d: number): string | undefined =>
  m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${two(m)}-${two(d)}` : undefined;

const dateOf = (column: string[], japanese = false) => {
  const pairs = column.flatMap((c) => {
    const m = DAY_OR_MONTH.exec(c);
    return m ? [[+m[1]!, +m[3]!] as const] : [];
  });
  const dayFirst = pairs.some(([a]) => a > 12);
  const monthFirst = pairs.some(([, b]) => b > 12);
  return (cell: string): { value: string; unit: string } | undefined => {
    const said = inCommonYears(cell, japanese).trim();
    const m = DATE.exec(said);
    if (m) {
      const [, y, mo, d, h, mi, s] = m;
      const day = dayOf(y!.length === 4 ? y! : `20${y!.replace("'", '')}`, +mo!, +d!);
      return day ? { value: h ? `${day} ${two(h)}:${mi}${s ? `:${s}` : ''}` : day, unit: '' } : undefined;
    }
    const n = NAMED_MONTH.exec(said);
    if (n) {
      const day = dayOf(n[3] ?? n[6]!, monthOf(n[2] ?? n[4]!), +(n[1] ?? n[5]!));
      return day ? { value: day, unit: '' } : undefined;
    }
    const x = DAY_OR_MONTH.exec(cell);
    if (!x || dayFirst === monthFirst) return undefined;
    const day = dayFirst ? dayOf(x[4]!, +x[3]!, +x[1]!) : dayOf(x[4]!, +x[1]!, +x[3]!);
    return day ? { value: day, unit: '' } : undefined;
  };
};

export const lettersOf = (s: string): string => s.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
const ALIKE_MOST = 5;
/** Values that are one but for a space or a letter's case ("진행 중", "진행중"): a condition on one of them leaves out the others. */
export function spelledAlike(values: string[]): string[][] {
  const by = new Map<string, string[]>();
  for (const v of values) {
    const key = lettersOf(v);
    if (key) by.set(key, [...(by.get(key) ?? []), v]);
  }
  return [...by.values()].filter((l) => l.length > 1).slice(0, ALIKE_MOST);
}
