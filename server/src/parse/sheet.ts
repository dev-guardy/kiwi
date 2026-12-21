/**
 * Spreadsheets: XLSX read natively; CSV and TSV read as text. XLS, XLSB and ODS reach
 * this reader after LibreOffice has converted them to XLSX.
 *
 * A sheet becomes the same lines the other formats give for tables: its name as a
 * heading, each block of rows as table rows ("| a | b |") whose first row is the
 * header, and the rows of a block that hold one value only (a title above the table,
 * a note below it) as ordinary lines. Values are shown as the spreadsheet shows them:
 * dates as dates, percentages as percentages, thousands separated, formulas by their
 * stored results. Merged cells are filled in the way table.ts fills them.
 *
 * A sheet is read from the top up to a row limit, and its last rows are kept too (a
 * total is usually there); the rows between are replaced by one line that says how
 * many were left out, and the header row is repeated before the last rows. The
 * sheet XML is scanned, not built into a tree: a sheet can hold millions of cells.
 */
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { decodeText, looksBinary } from './encoding.ts';
import { FigureSink } from './figures.ts';
import { relationships } from './package.ts';
import { type SheetExtras, sheetExtras } from './sheet-extras.ts';
import { rowLine } from './table.ts';
import { type Line, markAt, type ParsedFile, type ParseStats, UnsupportedFormat } from './types.ts';
import { decodeBytes, decodeEntities, parseXml, type XmlElement } from './xml.ts';
import { openZip, type Zip } from './zip.ts';

export interface SheetLimits {
  /** Rows read from the top of a sheet. */
  rows: number;
  /** Rows kept from the bottom of a sheet that is cut. */
  tail: number;
  /** Columns of a table. */
  columns: number;
  /** Cells read in the whole workbook. */
  cells: number;
}

const limitsFromConfig = (): SheetLimits => ({
  rows: config.parse.sheetRows,
  tail: config.parse.sheetTailRows,
  columns: config.parse.sheetColumns,
  cells: config.parse.sheetCells,
});

/** Columns looked at in any row; cells further right than this are counted as left out. */
const COLUMN_SCAN = 1024;
/** Characters kept of one cell. */
const CELL_CHARS = 2000;
/** A merged range repeats its value in this many cells at most. */
const MERGES = 10_000;

interface Row {
  /** Row number in the sheet, 1-based. */
  r: number;
  cells: string[];
  /** A cell of the row has a formula without a stored value: it reads as empty. */
  missing?: boolean;
}
interface Omitted {
  omitted: number;
}
type Entry = Row | Omitted;
const isRow = (e: Entry): e is Row => 'cells' in e;

interface Sheet {
  name: string;
  rows: Entry[];
}

const tidy = (v: string) =>
  v
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CELL_CHARS);

const filled = (row: Row) => row.cells.reduce((n, c) => n + (c ? 1 : 0), 0);
/** Different values in a row: a title merged across the columns is one value however many cells it fills. */
const distinct = (row: Row) => new Set(row.cells.filter((c) => c && c !== '〃')).size;

/**
 * The lines of one sheet. Blocks are runs of rows between empty rows; in a block, the
 * leading and trailing rows that hold a single value are lines of their own, the rest
 * is a table whose empty columns are dropped.
 */
export function sheetLines(
  sheet: Sheet,
  opts: { heading?: number; limits: SheetLimits },
  stats: ParseStats,
  warnings: string[],
): Line[] {
  const out: Line[] = [];
  if (opts.heading) out.push({ text: sheet.name, heading: opts.heading, part: true });
  const blocks: Entry[][] = [];
  let block: Entry[] = [];
  let last = 0;
  for (const e of sheet.rows) {
    if (!isRow(e)) {
      block.push(e);
      continue;
    }
    if (filled(e) === 0) {
      if (block.length) blocks.push(block);
      block = [];
      last = e.r;
      continue;
    }
    // Rows that are not there are empty rows: they separate blocks, except across the rows left out.
    const prev = block[block.length - 1];
    if (prev && isRow(prev) && e.r > last + 1) {
      blocks.push(block);
      block = [];
    }
    block.push(e);
    last = e.r;
  }
  if (block.length) blocks.push(block);

  let widest = 0;
  for (const rows of blocks) {
    let i = 0;
    while (i < rows.length && isRow(rows[i]!) && distinct(rows[i] as Row) <= 1) i++;
    let j = rows.length;
    while (j > i && isRow(rows[j - 1]!) && distinct(rows[j - 1] as Row) <= 1) j--;
    const single = (e: Entry) =>
      isRow(e) ? { text: e.cells.find(Boolean)! } : { text: words.parse.sheetRowsOmitted(e.omitted) };
    for (const e of rows.slice(0, i)) out.push(single(e));
    const body = rows.slice(i, j);
    if (body.length) {
      const used = new Set<number>();
      for (const e of body) {
        if (!isRow(e)) continue;
        for (const [k, c] of e.cells.entries()) if (c) used.add(k);
      }
      let cols = [...used].sort((a, b) => a - b);
      widest = Math.max(widest, cols.length);
      if (cols.length > opts.limits.columns) {
        stats.columnsOmitted = (stats.columnsOmitted ?? 0) + (cols.length - opts.limits.columns);
        cols = cols.slice(0, opts.limits.columns);
      }
      const header = body.find(isRow);
      const line = (row: Row): Line => ({
        text: rowLine(cols.map((k) => row.cells[k] ?? '')),
        table: true,
        ...(row.missing ? { quality: ['value_missing' as const] } : {}),
      });
      for (const e of body) {
        if (!isRow(e)) {
          out.push({ text: words.parse.sheetRowsOmitted(e.omitted) });
          // The rows after the gap are read under the same header.
          if (header) out.push(line(header));
          continue;
        }
        if (cols.some((k) => e.cells[k])) out.push(line(e));
      }
    }
    for (const e of rows.slice(j)) out.push(single(e));
  }
  if (widest > opts.limits.columns)
    warnings.push(words.parse.sheetColumnsCut(sheet.name || '1', widest, opts.limits.columns));
  return out;
}

/** Keeps the first `rows` rows, then a ring of the last `tail`; says how many were between. */
class RowKeeper {
  readonly head: Row[] = [];
  private readonly ring: Row[] = [];
  total = 0;
  constructor(private readonly limits: SheetLimits) {}
  /** Whether a row arriving now would be kept in the head. */
  get inHead(): boolean {
    return this.head.length < this.limits.rows;
  }
  add(row: Row): void {
    this.total++;
    if (this.inHead) this.head.push(row);
    else {
      this.ring.push(row);
      if (this.ring.length > this.limits.tail) this.ring.shift();
    }
  }
  entries(): { rows: Entry[]; omitted: number } {
    const omitted = this.total - this.head.length - this.ring.length;
    return { rows: [...this.head, ...(omitted > 0 ? [{ omitted }] : []), ...this.ring], omitted };
  }
}

// ───────────────────────── number formats ─────────────────────────

/** The formats Excel numbers instead of writing out. 14 and 22 are shown as ISO dates, which read the same everywhere. 27–36 and 50–58 are the Korean locale's. */
const BUILTIN: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '#,##0;-#,##0',
  6: '#,##0;-#,##0',
  7: '#,##0.00;-#,##0.00',
  8: '#,##0.00;-#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'yyyy-mm-dd',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'yyyy-mm-dd h:mm',
  27: 'yyyy"년" mm"월" dd"일"',
  28: 'mm-dd',
  29: 'mm-dd',
  30: 'mm-dd-yy',
  31: 'yyyy"년" mm"월" dd"일"',
  32: 'h"시" mm"분"',
  33: 'h"시" mm"분" ss"초"',
  34: 'yyyy-mm-dd',
  35: 'yyyy-mm-dd',
  36: 'yyyy"년" mm"월" dd"일"',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;(#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;(#,##0.00)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
  48: '##0.0E+0',
  49: '@',
  50: 'yyyy"년" mm"월" dd"일"',
  51: 'mm-dd',
  52: 'yyyy-mm-dd',
  53: 'yyyy-mm-dd',
  54: 'mm-dd',
  55: 'yyyy-mm-dd',
  56: 'yyyy-mm-dd',
  57: 'yyyy"년" mm"월" dd"일"',
  58: 'mm-dd',
};

/** A number with the binary noise of floating point taken off: 0.1+0.2 is 0.3, as a spreadsheet shows it. */
export function general(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  return String(Number(v.toPrecision(15)));
}

/** Split a format code into its sections at semicolons outside quotes and brackets. */
function sections(code: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '"') {
      const end = code.indexOf('"', i + 1);
      const to = end < 0 ? code.length : end + 1;
      cur += code.slice(i, to);
      i = to - 1;
    } else if (ch === '\\' || ch === '_' || ch === '*') {
      cur += code.slice(i, i + 2);
      i++;
    } else if (ch === '[') {
      const end = code.indexOf(']', i);
      const to = end < 0 ? code.length : end + 1;
      cur += code.slice(i, to);
      i = to - 1;
    } else if (ch === ';') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

interface Section {
  body: string;
  korean: boolean;
  condition?: (v: number) => boolean;
}

/** Take the bracketed parts out of a section: colours go, a currency symbol stays as text, a locale is noted, a condition is kept. */
function section(raw: string): Section {
  let korean = false;
  let condition: Section['condition'];
  const body = raw.replace(/\[([^\]]*)\]/g, (m, inner: string) => {
    if (/^(?:h+|m+|s+)$/i.test(inner)) return m;
    const currency = /^\$([^-]*)(?:-([0-9A-Fa-f]+))?$/.exec(inner);
    if (currency) {
      if (currency[2] && /^(?:0*412|[0-9a-f]*0412)$/i.test(currency[2])) korean = true;
      return currency[1] ? `"${currency[1]}"` : '';
    }
    const cond = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(inner);
    if (cond) {
      const n = Number(cond[2]);
      const op = cond[1]!;
      condition = (v) =>
        op === '<'
          ? v < n
          : op === '<='
            ? v <= n
            : op === '>'
              ? v > n
              : op === '>='
                ? v >= n
                : op === '='
                  ? v === n
                  : v !== n;
    }
    return '';
  });
  return { body, korean, condition };
}

/** The format code with literals taken out, to tell a date format from a number format. */
const bare = (body: string) =>
  body
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/[_*]./g, '');

function isDate(body: string): boolean {
  const t = bare(body)
    .replace(/General/gi, '')
    .replace(/(s+)\.0+/gi, '$1');
  return /[ydhms]|aaa|AM\/PM|A\/P/i.test(t) && !/[0#?]/.test(t);
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];

/** Day and time of a serial number in the workbook's date system. */
function fromSerial(serial: number, date1904: boolean, fraction: number) {
  let days = Math.floor(serial);
  const unit = 10 ** (3 - fraction);
  let ms = Math.round(((serial - days) * 86_400_000) / (fraction ? unit : 1000)) * (fraction ? unit : 1000);
  if (ms >= 86_400_000) {
    days += 1;
    ms -= 86_400_000;
  }
  let y: number, mo: number, d: number, wd: number;
  if (!date1904 && days === 60) [y, mo, d, wd] = [1900, 2, 29, 3];
  else if (!date1904 && days === 0) [y, mo, d, wd] = [1900, 1, 0, 6];
  else {
    const base = date1904 ? Date.UTC(1904, 0, 1) : days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
    const at = new Date(base + days * 86_400_000);
    [y, mo, d, wd] = [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), at.getUTCDay()];
  }
  return {
    y,
    mo,
    d,
    wd,
    H: Math.floor(ms / 3_600_000),
    M: Math.floor(ms / 60_000) % 60,
    S: Math.floor(ms / 1000) % 60,
    f: ms % 1000,
    days,
    ms,
  };
}

type DateToken = { k: 'lit'; s: string } | { k: string; n: number; frac?: number };

/**
 * The code at the start of `rest` in a date format, added to `toks`: a part of the date, nothing for
 * the era (g), or else the character itself. Returns how many characters of the format it took.
 */
function readDateCode(rest: string, toks: DateToken[]): number {
  const elapsed = /^\[(h+|m+|s+)\]/i.exec(rest);
  if (elapsed) {
    toks.push({ k: `[${elapsed[1]![0]!.toLowerCase()}]`, n: elapsed[1]!.length });
    return elapsed[0].length;
  }
  const ampm = /^(AM\/PM|am\/pm|A\/P|a\/p|오전\/오후)/.exec(rest);
  if (ampm) {
    toks.push({ k: ampm[1]!.startsWith('오') ? 'ampm-ko' : 'ampm', n: ampm[1]!.length });
    return ampm[0].length;
  }
  const year = /^(y+|e+)/i.exec(rest);
  if (year) {
    toks.push({ k: 'y', n: year[1]!.length });
    return year[0].length;
  }
  const part = /^(m+|d+|h+|a{3,4})/i.exec(rest);
  if (part) {
    toks.push({ k: part[1]![0]!.toLowerCase(), n: part[1]!.length });
    return part[0].length;
  }
  const seconds = /^(s+)(?:\.(0+))?/i.exec(rest);
  if (seconds) {
    toks.push({ k: 's', n: seconds[1]!.length, frac: seconds[2]?.length ?? 0 });
    return seconds[0].length;
  }
  const era = /^g+/i.exec(rest);
  if (era) return era[0].length;
  toks.push({ k: 'lit', s: rest[0]! });
  return 1;
}

function formatDate(serial: number, s: Section, date1904: boolean): string {
  const body = s.body;
  const fraction = Math.min(3, /s+\.(0+)/i.exec(bare(body))?.[1]?.length ?? 0);
  const t = fromSerial(serial, date1904, fraction);
  const toks: DateToken[] = [];
  for (let i = 0; i < body.length; ) {
    const ch = body[i]!;
    if (ch === '"') {
      const end = body.indexOf('"', i + 1);
      toks.push({ k: 'lit', s: body.slice(i + 1, end < 0 ? body.length : end) });
      i = end < 0 ? body.length : end + 1;
    } else if (ch === '\\') {
      toks.push({ k: 'lit', s: body[i + 1] ?? '' });
      i += 2;
    } else if (ch === '_') {
      toks.push({ k: 'lit', s: ' ' });
      i += 2;
    } else if (ch === '*') i += 2;
    else i += readDateCode(body.slice(i), toks);
  }
  const twelve = toks.some((x) => x.k.startsWith('ampm'));
  const pad = (n: number, w: number) => String(n).padStart(w, '0');
  const named = toks.filter((x) => x.k !== 'lit');
  let out = '';
  toks.forEach((tok) => {
    if (tok.k === 'lit') {
      out += (tok as { s: string }).s;
      return;
    }
    const { k, n } = tok as { k: string; n: number; frac?: number };
    const idx = named.indexOf(tok);
    const before = named[idx - 1]?.k;
    const after = named[idx + 1]?.k;
    switch (k) {
      case 'y':
        out += n <= 2 ? pad(t.y % 100, 2) : String(t.y);
        break;
      case 'm':
        if (n <= 2 && (before === 'h' || before === '[h]' || after === 's')) out += pad(t.M, n);
        else if (n <= 2) out += pad(t.mo, n);
        else if (s.korean) out += `${t.mo}월`;
        else out += n === 3 ? MONTHS[t.mo - 1]!.slice(0, 3) : n === 4 ? MONTHS[t.mo - 1]! : MONTHS[t.mo - 1]![0]!;
        break;
      case 'd':
        if (n <= 2) out += pad(t.d, n);
        else if (s.korean) out += n === 3 ? DAYS_KO[t.wd]! : `${DAYS_KO[t.wd]}요일`;
        else out += n === 3 ? DAYS[t.wd]!.slice(0, 3) : DAYS[t.wd]!;
        break;
      case 'a':
        out += n === 3 ? DAYS_KO[t.wd]! : `${DAYS_KO[t.wd]}요일`;
        break;
      case 'h':
        out += pad(twelve ? t.H % 12 || 12 : t.H, n);
        break;
      case 's': {
        out += pad(t.S, n);
        const frac = (tok as { frac?: number }).frac ?? 0;
        if (frac) out += `.${pad(t.f, 3).slice(0, frac)}`;
        break;
      }
      case '[h]':
        out += pad(t.days * 24 + t.H, n);
        break;
      case '[m]':
        out += pad(t.days * 1440 + t.H * 60 + t.M, n);
        break;
      case '[s]':
        out += pad(Math.floor(t.days * 86400 + t.ms / 1000), n);
        break;
      case 'ampm':
      case 'ampm-ko': {
        const am = t.H < 12;
        out += s.korean || k === 'ampm-ko' ? (am ? '오전' : '오후') : n === 3 ? (am ? 'A' : 'P') : am ? 'AM' : 'PM';
        break;
      }
    }
  });
  return out.trim();
}

type NumToken =
  | { k: 'ph'; c: string }
  | { k: 'dot' }
  | { k: 'comma' }
  | { k: 'pct' }
  | { k: 'exp'; sign: string }
  | { k: 'slash' }
  | { k: 'lit'; s: string };

const round = (v: number, d: number) => {
  const f = 10 ** d;
  return Math.round((v + Number.EPSILON * Math.max(1, v)) * f) / f;
};

function formatNumeric(v: number, body: string, signed: boolean): string {
  const toks: NumToken[] = [];
  for (let i = 0; i < body.length; ) {
    const ch = body[i]!;
    if (ch === '"') {
      const end = body.indexOf('"', i + 1);
      toks.push({ k: 'lit', s: body.slice(i + 1, end < 0 ? body.length : end) });
      i = end < 0 ? body.length : end + 1;
    } else if (ch === '\\') {
      toks.push({ k: 'lit', s: body[i + 1] ?? '' });
      i += 2;
    } else if (ch === '_') {
      toks.push({ k: 'lit', s: ' ' });
      i += 2;
    } else if (ch === '*') i += 2;
    else if (ch === '0' || ch === '#' || ch === '?') {
      toks.push({ k: 'ph', c: ch });
      i++;
    } else if (ch === '.') {
      toks.push({ k: 'dot' });
      i++;
    } else if (ch === ',') {
      toks.push({ k: 'comma' });
      i++;
    } else if (ch === '%') {
      toks.push({ k: 'pct' });
      i++;
    } else if ((ch === 'E' || ch === 'e') && (body[i + 1] === '+' || body[i + 1] === '-')) {
      toks.push({ k: 'exp', sign: body[i + 1]! });
      i += 2;
    } else if (ch === '/') {
      toks.push({ k: 'slash' });
      i++;
    } else if (ch === '@') {
      toks.push({ k: 'lit', s: general(v) });
      i++;
    } else {
      toks.push({ k: 'lit', s: ch });
      i++;
    }
  }
  const negative = signed && v < 0;
  let x = Math.abs(v);
  for (const t of toks) if (t.k === 'pct') x *= 100;
  const first = toks.findIndex((t) => t.k === 'ph' || t.k === 'dot');
  // A fraction, or a format with no digits at all: the plain number keeps the value readable.
  if (toks.some((t) => t.k === 'slash') || first < 0) {
    const lits = toks.map((t) => (t.k === 'lit' ? t.s : t.k === 'pct' ? '%' : '')).join('');
    return (negative ? '-' : '') + (first < 0 && lits.trim() ? lits : general(x) + lits);
  }
  let lastPh = -1;
  toks.forEach((t, i) => {
    if (t.k === 'ph' || t.k === 'dot') lastPh = i;
  });
  const expAt = toks.findIndex((t) => t.k === 'exp');
  let end = lastPh;
  if (expAt > lastPh) end = expAt;
  // Exponent digits follow the E.
  if (expAt >= 0) for (let i = expAt + 1; i < toks.length && toks[i]!.k === 'ph'; i++) end = i;
  // Commas right after the last digit scale by thousands.
  let scale = 0;
  while (toks[end + 1]?.k === 'comma') {
    scale++;
    end++;
  }
  const region = toks.slice(first, end + 1);
  const literal = (ts: NumToken[]) =>
    ts.map((t) => (t.k === 'lit' ? t.s : t.k === 'pct' ? '%' : t.k === 'comma' ? ',' : '')).join('');
  const prefix = literal(toks.slice(0, first));
  const suffix = literal(toks.slice(end + 1));
  const dotAt = region.findIndex((t) => t.k === 'dot');
  const expIn = region.findIndex((t) => t.k === 'exp');
  const intToks = region.slice(0, dotAt >= 0 ? dotAt : expIn >= 0 ? expIn : region.length);
  const fracToks = dotAt >= 0 ? region.slice(dotAt + 1, expIn >= 0 ? expIn : region.length) : [];
  const intPh = intToks.filter((t) => t.k === 'ph') as Array<{ k: 'ph'; c: string }>;
  const fracPh = fracToks.filter((t) => t.k === 'ph') as Array<{ k: 'ph'; c: string }>;
  // Commas between digit places of the integer part separate thousands; trailing ones were scaling.
  const thousands = intToks.some((t, i) => t.k === 'comma' && intToks.slice(i + 1).some((u) => u.k === 'ph'));
  x /= 1000 ** scale;
  const decimals = fracPh.length;
  const required = fracPh.filter((t) => t.c === '0').length;
  const minInt = intPh.filter((t) => t.c === '0').length;
  let num: string;
  if (expIn >= 0) {
    const expTok = region[expIn] as { k: 'exp'; sign: string };
    const expDigits = Math.max(1, region.slice(expIn + 1).filter((t) => t.k === 'ph').length);
    const step = intPh.length > 1 && intPh[0]!.c === '#' ? intPh.length : 1;
    let e = x === 0 ? 0 : Math.floor(Math.log10(x));
    e = Math.floor(e / step) * step;
    let mant = round(x / 10 ** e, decimals);
    if (mant >= 10 ** step) {
      e += step;
      mant = round(x / 10 ** e, decimals);
    }
    num = `${mant.toFixed(decimals)}E${e < 0 ? '-' : expTok.sign === '+' ? '+' : ''}${String(Math.abs(e)).padStart(expDigits, '0')}`;
  } else {
    const fixed = round(x, decimals).toFixed(decimals);
    let [ip, fp = ''] = fixed.split('.') as [string, string?];
    while (fp.length > required && fp.endsWith('0')) fp = fp.slice(0, -1);
    if (ip === '0' && minInt === 0) ip = '';
    ip = ip.padStart(minInt, '0');
    if (thousands) ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    num = ip + (fp ? `.${fp}` : '') || '0';
  }
  return (negative ? '-' : '') + prefix + num + suffix;
}

/** A number as a cell with this format code shows it. */
export function formatNumber(v: number, code: string | undefined, date1904 = false): string {
  if (!Number.isFinite(v)) return '';
  if (!code || /^\s*general\s*$/i.test(code)) return general(v);
  const parts = sections(code).map(section);
  let s = parts[0]!;
  let x = v;
  let signed = true;
  if (parts.some((p) => p.condition)) {
    const hit = parts.find((p) => p.condition?.(v)) ?? parts.find((p) => !p.condition) ?? parts[0]!;
    s = hit;
    if (hit !== parts[0] && v < 0) {
      x = -v;
      signed = false;
    }
  } else if (v < 0 && parts.length > 1) {
    s = parts[1]!;
    x = -v;
    signed = false;
  } else if (v === 0 && parts.length > 2) s = parts[2]!;
  const body = s.body.trim();
  if (!body) return '';
  if (/^general$/i.test(bare(body).trim())) return body.replace(/general/i, general(x)).replace(/"/g, '');
  if (isDate(body)) return x < 0 ? general(v) : formatDate(x, s, date1904);
  return formatNumeric(x, body, signed).trim();
}

// ───────────────────────── XLSX ─────────────────────────

/** Each element of this name (with the document's prefix) in [from, to): attributes and inner text. A linear scan; an unclosed element ends at `to`. */
function* elements(
  xml: string,
  prefix: string,
  name: string,
  from = 0,
  to = xml.length,
): Generator<{ attrs: string; inner: string }> {
  const open = `<${prefix}${name}`;
  const close = `</${prefix}${name}>`;
  let i = from;
  for (;;) {
    const s = xml.indexOf(open, i);
    if (s < 0 || s >= to) return;
    const next = xml.charCodeAt(s + open.length);
    // Exactly this name: "<c " and "<c>", not "<cols>".
    if (next !== 0x20 && next !== 0x3e && next !== 0x2f && next !== 0x09 && next !== 0x0a && next !== 0x0d) {
      i = s + open.length;
      continue;
    }
    const gt = xml.indexOf('>', s);
    if (gt < 0 || gt >= to) return;
    const attrs = xml.slice(s + open.length, gt);
    if (attrs.endsWith('/')) {
      yield { attrs: attrs.slice(0, -1), inner: '' };
      i = gt + 1;
      continue;
    }
    let e = xml.indexOf(close, gt + 1);
    if (e < 0 || e > to) e = to;
    yield { attrs, inner: xml.slice(gt + 1, e) };
    i = e + close.length;
  }
}

const attr = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : undefined;
};

const prefixOf = (xml: string, root: string) => new RegExp(`<(\\w+:)?${root}\\b`).exec(xml.slice(0, 4096))?.[1] ?? '';

/** Text escaped the OOXML way: "_x000D_" for a character XML cannot hold. */
const unescapeOoxml = (s: string) =>
  s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** The text of a rich or plain string: every <t>, without the phonetic guides (<rPh>) some Asian files carry. */
function stringText(inner: string, p: string): string {
  let s = inner;
  if (s.includes('rPh')) s = s.replace(new RegExp(`<${p}rPh\\b[\\s\\S]*?</${p}rPh>`, 'g'), '');
  let out = '';
  for (const t of elements(s, p, 't')) out += t.inner;
  return unescapeOoxml(decodeEntities(out));
}

const local = (el: XmlElement) => el.name.slice(el.name.indexOf(':') + 1);
const kids = (el: XmlElement | undefined, name: string) => el?.children.filter((c) => local(c) === name) ?? [];
const kid = (el: XmlElement | undefined, name: string) => kids(el, name)[0];
const rootOf = (doc: XmlElement, name: string) => doc.children.find((c) => local(c) === name);

const columnIndex = (ref: string): number => {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
  }
  return n - 1;
};

function parseRange(ref: string): { r1: number; c1: number; r2: number; c2: number } | undefined {
  const m = /^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/.exec(ref.trim());
  if (!m) return undefined;
  const c1 = columnIndex(m[1]!);
  const r1 = Number(m[2]);
  return { r1, c1, r2: m[4] ? Number(m[4]) : r1, c2: m[3] ? columnIndex(m[3]) : c1 };
}

interface Workbook {
  strings: string[];
  formats: Array<string | undefined>;
  date1904: boolean;
}

function readStyles(zip: Zip, path: string | undefined): Array<string | undefined> {
  const bytes = path ? zip.read(path) : undefined;
  if (!bytes) return [];
  const doc = rootOf(parseXml(bytes), 'styleSheet');
  const custom = new Map<number, string>();
  for (const f of kids(kid(doc, 'numFmts'), 'numFmt')) custom.set(Number(f.attrs.numFmtId), f.attrs.formatCode ?? '');
  return kids(kid(doc, 'cellXfs'), 'xf').map((xf) => {
    const id = Number(xf.attrs.numFmtId ?? 0);
    return custom.get(id) ?? BUILTIN[id];
  });
}

function readStrings(zip: Zip, path: string | undefined): string[] {
  const bytes = path ? zip.read(path) : undefined;
  if (!bytes) return [];
  const xml = decodeBytes(bytes);
  const p = prefixOf(xml, 'sst');
  const out: string[] = [];
  for (const si of elements(xml, p, 'si')) out.push(stringText(si.inner, p));
  return out;
}

function cellValue(attrs: string, inner: string, p: string, wb: Workbook, counts: { uncomputed: number }): string {
  const t = attr(attrs, 't') ?? 'n';
  if (t === 'inlineStr') {
    const is = elements(inner, p, 'is').next().value;
    return is ? stringText(is.inner, p) : '';
  }
  const vEl = elements(inner, p, 'v').next().value;
  if (!vEl) {
    if (inner.includes('<') && elements(inner, p, 'f').next().value) counts.uncomputed++;
    return '';
  }
  const v = unescapeOoxml(decodeEntities(vEl.inner));
  switch (t) {
    case 's':
      return wb.strings[Number(v)] ?? '';
    case 'str':
    case 'e':
      return v;
    case 'b':
      return v === '1' || v === 'true' ? 'TRUE' : 'FALSE';
    case 'd':
      return v.replace(/T00:00:00(?:\.0+)?Z?$/, '').replace('T', ' ');
    default: {
      const n = Number(v);
      if (v.trim() === '' || !Number.isFinite(n)) return v;
      const s = attr(attrs, 's');
      return formatNumber(n, s !== undefined ? wb.formats[Number(s)] : undefined, wb.date1904);
    }
  }
}

function readSheet(
  xml: string,
  wb: Workbook,
  limits: SheetLimits,
  stats: ParseStats,
  counts: { uncomputed: number; cells: number },
): { rows: Entry[]; total: number } {
  const p = prefixOf(xml, 'worksheet');
  const keeper = new RowKeeper(limits);
  const late: Array<{ r: number; inner: string }> = [];
  const dataAt = xml.indexOf(`<${p}sheetData`);
  const dataEnd = xml.indexOf(`</${p}sheetData>`);
  const from = Math.max(dataAt, 0);
  const to = dataEnd < 0 ? xml.length : dataEnd;
  let next = 1;
  const readRow = (r: number, inner: string): Row => {
    const cells: string[] = [];
    const before = counts.uncomputed;
    let col = 0;
    for (const c of elements(inner, p, 'c')) {
      const ref = attr(c.attrs, 'r');
      const k = ref ? columnIndex(ref) : col;
      col = k + 1;
      if (k < 0) continue;
      if (k >= COLUMN_SCAN) {
        stats.columnsOmitted = (stats.columnsOmitted ?? 0) + 1;
        continue;
      }
      const value = tidy(cellValue(c.attrs, c.inner, p, wb, counts));
      if (value) {
        while (cells.length < k) cells.push('');
        cells[k] = value;
        counts.cells++;
      }
    }
    return counts.uncomputed > before ? { r, cells, missing: true } : { r, cells };
  };
  for (const row of elements(xml, p, 'row', from, to)) {
    const r = Number(attr(row.attrs, 'r')) || next;
    next = r + 1;
    if (!row.inner.includes('<')) continue;
    if (keeper.inHead) {
      const read = readRow(r, row.inner);
      if (filled(read) > 0) keeper.add(read);
    } else if (/<(?:\w+:)?(?:v|is)\b/.test(row.inner)) {
      // Past the head only the last rows are read; the others are counted.
      keeper.add({ r, cells: [] });
      late.push({ r, inner: row.inner });
      if (late.length > limits.tail) late.shift();
    }
  }
  const { rows, omitted } = keeper.entries();
  // The last rows were only counted on the way: read them now.
  const tailRows = new Map(late.map((x) => [x.r, x.inner]));
  const out = rows.map((e) =>
    isRow(e) && e.cells.length === 0 && tailRows.has(e.r) ? readRow(e.r, tailRows.get(e.r)!) : e,
  );
  if (omitted > 0) stats.rowsOmitted = (stats.rowsOmitted ?? 0) + omitted;

  // Merged ranges: the top-left value fills the range, as in the other formats' tables.
  const byRow = new Map(out.filter(isRow).map((e) => [e.r, e]));
  let merges = 0;
  const mergeAt = xml.indexOf(`<${p}mergeCells`, to);
  if (mergeAt >= 0) {
    for (const m of elements(xml, p, 'mergeCell', mergeAt)) {
      if (++merges > MERGES) break;
      const range = parseRange(attr(m.attrs, 'ref') ?? '');
      if (!range || range.c1 >= COLUMN_SCAN) continue;
      const value = byRow.get(range.r1)?.cells[range.c1];
      if (!value) continue;
      for (let r = range.r1; r <= range.r2; r++) {
        const row = byRow.get(r);
        if (!row) continue;
        for (let c = range.c1; c <= Math.min(range.c2, COLUMN_SCAN - 1); c++) {
          if (r === range.r1 && c === range.c1) continue;
          while (row.cells.length < c) row.cells.push('');
          row.cells[c] = value.length <= 30 ? value : '〃';
        }
      }
    }
  }
  return { rows: out, total: keeper.total };
}

/** Names Excel and other programs give a sheet by default: no heading is made of them when the workbook has one sheet. */
const DEFAULT_SHEET = /^(?:sheet|시트|워크시트|tabelle|feuil|hoja|foglio|planilha|лист)\s*\d*$/i;

/** A workbook's text, without the pictures drawn over its sheets (parseWorkbook reads those as well). */
export const parseXlsx = (data: Uint8Array, limits: SheetLimits = limitsFromConfig()): ParsedFile =>
  readWorkbook(data, limits).parsed;

/** A workbook as an upload is read: its sheets, what is drawn over them and the notes on their cells, and its pictures. */
export async function parseWorkbook(data: Uint8Array, limits: SheetLimits = limitsFromConfig()): Promise<ParsedFile> {
  const { parsed, pictures } = readWorkbook(data, limits);
  if (!pictures.length) return parsed;
  const sink = new FigureSink();
  const lines = [...parsed.lines];
  // From the last, so that each picture goes in where its sheet's lines end.
  for (const p of [...pictures].reverse()) {
    const line = await sink.add(p.data, { page: p.page });
    if (line) lines.splice(p.at, 0, line);
  }
  return { ...parsed, lines, media: sink.media, warnings: [...parsed.warnings, ...sink.warnings()] };
}

function readWorkbook(
  data: Uint8Array,
  limits: SheetLimits,
): { parsed: ParsedFile; pictures: Array<{ at: number; page: number; data: Uint8Array }> } {
  const zip = openZip(data, { maxTotal: config.parse.maxUnpackedBytes });
  const top = relationships(zip, '');
  const wbPath = [...top.values()].find((r) => r.type.endsWith('/officeDocument'))?.target ?? 'xl/workbook.xml';
  const wbBytes = zip.read(wbPath);
  if (!wbBytes) throw new Error(words.parse.noBody);
  const wbDoc = rootOf(parseXml(wbBytes), 'workbook');
  const rels = relationships(zip, wbPath);
  const relOf = (suffix: string) => [...rels.values()].find((r) => r.type.endsWith(suffix))?.target;
  const pr = kid(wbDoc, 'workbookPr');
  const wb: Workbook = {
    strings: readStrings(
      zip,
      relOf('/sharedStrings') ?? (zip.read('xl/sharedStrings.xml') ? 'xl/sharedStrings.xml' : undefined),
    ),
    formats: readStyles(zip, relOf('/styles') ?? 'xl/styles.xml'),
    date1904: pr?.attrs.date1904 === '1' || pr?.attrs.date1904 === 'true',
  };
  const stats: ParseStats = {};
  const warnings: string[] = [];
  const counts = { uncomputed: 0, cells: 0 };
  // Each sheet's place among the tabs a reader sees (hidden ones are not tabs): its lines carry it as their page.
  const sheets: Array<{ name: string; rows: Entry[]; total: number; position: number; extras: SheetExtras }> = [];
  let position = 0;
  let hidden = 0;
  let notRead = 0;
  for (const s of kids(kid(wbDoc, 'sheets'), 'sheet')) {
    const name = tidy(s.attrs.name ?? '') || String(sheets.length + 1);
    if (s.attrs.state === 'hidden' || s.attrs.state === 'veryHidden') {
      hidden++;
      continue;
    }
    position++;
    const idKey = Object.keys(s.attrs).find((k) => /(?:^|:)id$/.test(k));
    const rel = idKey ? rels.get(s.attrs[idKey]!) : undefined;
    // Chart sheets and dialog sheets hold no cells.
    if (!rel?.type.endsWith('/worksheet')) continue;
    if (counts.cells >= limits.cells) {
      notRead++;
      markAt(stats, 'sheets_skipped', position);
      continue;
    }
    const bytes = zip.read(rel.target);
    if (!bytes) continue;
    const uncomputed = counts.uncomputed;
    const sheet = readSheet(decodeBytes(bytes), wb, limits, stats, counts);
    let extras: SheetExtras = { lines: [], pictures: [] };
    try {
      extras = sheetExtras(zip, rel.target);
    } catch {
      // What is drawn over a sheet whose drawing does not read is left out; its cells are read.
    }
    if (sheet.rows.some((e) => isRow(e) && filled(e) > 0) || extras.lines.length || extras.pictures.length)
      sheets.push({ name, ...sheet, position, extras });
    if (sheet.total > limits.rows + limits.tail) {
      warnings.push(words.parse.sheetCut(name, sheet.total, limits.rows, limits.tail));
      markAt(stats, 'rows_omitted', position);
    }
    if (counts.uncomputed > uncomputed) markAt(stats, 'formulas_uncomputed', position);
  }
  if (hidden) {
    stats.sheetsHidden = hidden;
    warnings.push(words.parse.sheetsHidden(hidden));
  }
  if (notRead) {
    stats.sheetsSkipped = notRead;
    warnings.push(words.parse.sheetsNotRead(notRead));
  }
  if (counts.uncomputed) {
    stats.formulasUncomputed = counts.uncomputed;
    warnings.push(words.parse.formulasUncomputed(counts.uncomputed));
  }
  const several = sheets.length > 1;
  const lines: Line[] = [];
  const pictures: Array<{ at: number; page: number; data: Uint8Array }> = [];
  for (const s of sheets) {
    const cut = stats.columnsOmitted ?? 0;
    for (const l of sheetLines(
      s,
      { heading: several || !DEFAULT_SHEET.test(s.name) ? 1 : undefined, limits },
      stats,
      warnings,
    ))
      lines.push({ ...l, page: s.position });
    for (const l of s.extras.lines) lines.push({ ...l, page: s.position });
    for (const data of s.extras.pictures) pictures.push({ at: lines.length, page: s.position, data });
    if ((stats.columnsOmitted ?? 0) > cut) markAt(stats, 'columns_omitted', s.position);
  }
  let titleHint: string | undefined;
  const core = zip.read('docProps/core.xml');
  if (core) {
    const title = parseXml(core)
      .children[0]?.children.find((c) => local(c) === 'title')
      ?.text.trim();
    if (title) titleHint = title;
  }
  return {
    parsed: { format: 'xlsx', pageCount: sheets.length || undefined, lines, titleHint, warnings, stats },
    pictures,
  };
}

// ───────────────────────── CSV and TSV ─────────────────────────

/** The records of delimited text: quoted fields may hold delimiters, quotes ("") and line breaks. */
export function* records(text: string, d: string): Generator<string[]> {
  const n = text.length;
  let i = 0;
  while (i < n) {
    const row: string[] = [];
    let field = '';
    let start = true;
    for (;;) {
      if (i >= n) break;
      const ch = text[i]!;
      if (start && ch === '"') {
        i++;
        for (;;) {
          const q = text.indexOf('"', i);
          if (q < 0) {
            field += text.slice(i);
            i = n;
            break;
          }
          field += text.slice(i, q);
          if (text[q + 1] === '"') {
            field += '"';
            i = q + 2;
          } else {
            i = q + 1;
            break;
          }
        }
        start = false;
        continue;
      }
      if (ch === d) {
        row.push(field);
        field = '';
        start = true;
        i++;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
        break;
      }
      field += ch;
      start = false;
      i++;
    }
    row.push(field);
    yield row;
  }
}

const DELIMITERS = [',', '\t', ';', '|'];

/** The delimiter that splits the first lines most consistently into the same number of fields. */
export function sniffDelimiter(text: string, preferred: string): string {
  const sample = text.slice(0, 64 * 1024);
  let best = preferred;
  let bestScore = -1;
  for (const d of DELIMITERS) {
    const counts: number[] = [];
    for (const row of records(sample, d)) {
      if (row.length === 1 && !row[0]) continue;
      counts.push(row.length - 1);
      if (counts.length >= 50) break;
    }
    if (counts.length === 0) continue;
    const freq = new Map<number, number>();
    for (const c of counts) if (c > 0) freq.set(c, (freq.get(c) ?? 0) + 1);
    if (freq.size === 0) continue;
    const [mode, hits] = [...freq].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]!;
    const score = hits / counts.length + (d === preferred ? 0.05 : 0) + Math.min(mode, 20) / 1000;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

export function parseCsv(
  data: Uint8Array,
  format: 'csv' | 'tsv',
  limits: SheetLimits = limitsFromConfig(),
): ParsedFile {
  if (looksBinary(data)) throw new UnsupportedFormat('notText', words.parse.notText);
  let text = decodeText(data).replace(/^﻿/, '');
  // Excel writes "sep=;" on the first line when it is told to.
  let d: string | undefined;
  const sep = /^sep=(.)\r?\n/.exec(text);
  if (sep) {
    d = sep[1];
    text = text.slice(sep[0].length);
  }
  d ??= sniffDelimiter(text, format === 'tsv' ? '\t' : ',');
  const stats: ParseStats = {};
  const warnings: string[] = [];
  const keeper = new RowKeeper(limits);
  let r = 0;
  for (const rec of records(text, d)) {
    r++;
    if (rec.length > COLUMN_SCAN) {
      stats.columnsOmitted = (stats.columnsOmitted ?? 0) + rec.length - COLUMN_SCAN;
      rec.length = COLUMN_SCAN;
    }
    const row = { r, cells: rec.map(tidy) };
    // An empty line is a gap in the record numbers, which separates blocks as an empty row does.
    if (filled(row) === 0) continue;
    keeper.add(row);
  }
  const { rows, omitted } = keeper.entries();
  if (omitted > 0) {
    stats.rowsOmitted = omitted;
    warnings.push(words.parse.sheetCut(format.toUpperCase(), keeper.total, limits.rows, limits.tail));
  }
  const lines = sheetLines({ name: '', rows }, { limits }, stats, warnings);
  return { format, lines, warnings, stats };
}
