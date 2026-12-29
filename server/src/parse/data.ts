/**
 * Files of data: JSON, lines of JSON, and XML that holds data rather than writing.
 *
 * What such a file says is a list of like things, or a thing with its fields, and it is read as that: a list of records
 * is a table with a column for each field, by the reader sheets are read by (parse/sheet.ts), so that a long one is
 * found row by row; a record whose fields are long texts is a part of its own under its name; and what stands alone is a
 * line, "name: value". The brackets, quotes and tags are the file's and not what it says.
 */
import { words } from '../content/index.ts';
import { conversation, messagesOf } from './chat.ts';
import { decodeText, looksBinary, splitLines } from './encoding.ts';
import { htmlLines } from './html.ts';
import { rowsAsTable, type SheetLimits, sheetLimits } from './sheet.ts';
import { plainLines } from './text.ts';
import { damagedFile, type Line, type ParsedFile, type ParseStats, type Records, UnsupportedFormat } from './types.ts';
import { parseXml, type XmlElement } from './xml.ts';

type Value = null | string | number | boolean | Value[] | Fields;
type Fields = { [name: string]: Value };

const isFields = (v: Value | undefined): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAlone = (v: Value | undefined): boolean => typeof v !== 'object' || v === null;
/** A list of numbers this long is a measurement, a picture or a vector: how many there are is said, and not each. */
const NUMBERS_SAID = 40;
/** A value longer than this is a text to read, and no cell of a table. */
const LONG = 280;
/** Parts within parts this deep head a part of their own; what is deeper is said in lines. */
const HEADINGS = 5;
/** The deepest a file may go: beyond this it is no data anyone wrote. */
const MAX_DEPTH = 100;

const text = (v: Value | undefined): string =>
  v === null || v === undefined
    ? ''
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : typeof v === 'string'
        ? v
        : brief(v);

/** A value within a cell or a line: "a, b", "name: Ann, age: 30". */
function brief(v: Value): string {
  if (Array.isArray(v)) {
    if (v.length > NUMBERS_SAID && v.every((x) => typeof x === 'number')) return `[${v.length}]`;
    return v
      .map(text)
      .filter(Boolean)
      .join(v.some(isFields) ? '; ' : ', ');
  }
  if (!isFields(v)) return text(v);
  return Object.entries(v)
    .map(([k, x]) => [k, text(x)])
    .filter(([, x]) => x)
    .map(([k, x]) => `${k}: ${x}`)
    .join(', ');
}

/**
 * The columns of a list of records, and the rows under them. The fields of a record in a record are columns of their own
 * where most of the records have them ("address.city"); where each has others ("translations", by language), the whole is
 * one cell. A column goes by its own name, and by the names it stands under only where another has the same.
 */
function columnsOf(records: Fields[]): { columns: string[]; rows: string[][] } {
  const paths = new Map<string, Array<Value | undefined>>();
  const spread = (values: Array<Value | undefined>, path: string, depth: number) => {
    const inside = values.filter(isFields);
    const held = new Map<string, number>();
    for (const x of inside) for (const k of Object.keys(x)) held.set(k, (held.get(k) ?? 0) + 1);
    const shared = [...held.values()].filter((n) => n * 2 >= inside.length).length;
    const alike =
      inside.length === values.filter((v) => v !== undefined && v !== null).length && shared * 2 >= held.size;
    if (path && (!inside.length || !alike || depth > 3)) {
      paths.set(path, values);
      return;
    }
    for (const k of held.keys())
      spread(
        values.map((v) => (isFields(v) ? v[k] : undefined)),
        path ? `${path}.${k}` : k,
        depth + 1,
      );
  };
  spread(records, '', 0);
  const own = (path: string) => path.slice(path.lastIndexOf('.') + 1);
  const count = new Map<string, number>();
  for (const p of paths.keys()) count.set(own(p), (count.get(own(p)) ?? 0) + 1);
  const cells = [...paths.values()];
  return {
    columns: [...paths.keys()].map((p) => (count.get(own(p)) === 1 ? own(p) : p)),
    rows: records.map((_, i) => cells.map((c) => text(c[i]))),
  };
}

const MARKUP = /<\/?(?:p|br|div|ul|ol|li|table|h[1-6]|a|span|strong|em|b|i|img)\b[^>]*>/i;

/** A long text as lines: a web page's part where it is marked up as one, else as a text file's. */
async function textLines(v: string): Promise<Line[]> {
  if (MARKUP.test(v)) return (await htmlLines(v)).lines;
  return plainLines(v);
}

/** The field a record is called by: the first that is a few words, or else a word, and no address. */
function namedBy(record: Fields): string | undefined {
  const short = Object.entries(record).filter(
    (f): f is [string, string] =>
      typeof f[1] === 'string' &&
      f[1].trim().length > 1 &&
      f[1].length <= 120 &&
      /\p{L}/u.test(f[1]) &&
      !/^\S+:\/\//.test(f[1]),
  );
  return (short.find(([, v]) => /\S\s+\S/.test(v)) ?? short[0])?.[0];
}

interface Reading {
  lines: Line[];
  stats: ParseStats;
  warnings: string[];
  records: Records[];
  limits: SheetLimits;
  untitled?: true;
}

async function say(v: Value, r: Reading, level: number, name = ''): Promise<void> {
  if (level > MAX_DEPTH) throw damagedFile(words.parse.xmlTooDeep);
  const head = (title: string, at = level) => {
    if (title) r.lines.push(at <= HEADINGS ? { text: title, heading: at } : { text: title });
  };
  if (isAlone(v)) {
    const said = text(v).trim();
    if (!said) return;
    if (said.length > LONG || said.includes('\n') || MARKUP.test(said)) {
      head(name);
      r.lines.push(...(await textLines(said)));
    } else r.lines.push({ text: name ? `${name}: ${said}` : said });
    return;
  }
  if (Array.isArray(v)) {
    if (!v.length) return;
    // One record is a thing with its fields, and no table.
    if (v.length === 1) return say(v[0]!, r, level, name);
    if (v.every(isFields)) {
      const messages = messagesOf(v);
      if (messages) {
        r.lines.push(...conversation(messages, Math.min(HEADINGS, level)));
        r.untitled = true;
        return;
      }
      head(name);
      const { columns, rows } = columnsOf(v);
      const long = rows.filter((row) => row.some((c) => c.length > LONG)).length;
      if (long * 10 > rows.length) {
        for (const [i, x] of v.entries()) await sayRecord(x, r, level + (name ? 1 : 0), i + 1);
        return;
      }
      r.lines.push(...rowsAsTable([columns, ...rows], name || 'JSON', r.limits, r.stats, r.warnings, r.records));
      return;
    }
    if (v.every(isAlone) || v.every((x) => Array.isArray(x) && x.every(isAlone))) {
      // Rows of values with no names: a table as a sheet is, or a list on one line.
      if (
        Array.isArray(v[0]) &&
        v.length > 1 &&
        !(v.length > NUMBERS_SAID && v.flat().every((x) => typeof x === 'number'))
      ) {
        head(name);
        const rows = (v as Value[][]).map((x) => x.map(text));
        r.lines.push(...rowsAsTable(rows, name || 'JSON', r.limits, r.stats, r.warnings, r.records));
        return;
      }
      const said = v.map(text);
      if (said.some((x) => x.length > LONG)) {
        head(name);
        for (const x of said) r.lines.push(...(await textLines(x)));
      } else await say(brief(v), r, level, name);
      return;
    }
    head(name);
    for (const x of v) await say(x, r, level + (name ? 1 : 0));
    return;
  }
  const parts = Object.entries(v as Fields);
  // A few fields within a thing are said on its line.
  const few = name && level > 1 && parts.length <= 4 && parts.every(([, x]) => isAlone(x)) ? brief(v) : '';
  if (few && few.length <= LONG / 2 && !few.includes('\n')) {
    r.lines.push({ text: `${name}: ${few}` });
    return;
  }
  head(name);
  // What stands alone comes first, whatever its order among the parts: it is about the whole.
  const inside = level + (name ? 1 : 0);
  for (const [k, x] of parts) if (isAlone(x)) await say(x, r, inside, k);
  for (const [k, x] of parts) if (!isAlone(x)) await say(x, r, inside, k);
}

/** A record with a long text in it, as a part of its own: its name, its fields on a line each, and then the text. */
async function sayRecord(record: Fields, r: Reading, level: number, n: number): Promise<void> {
  const by = namedBy(record);
  const title = by ? String(record[by]).replace(/\s+/g, ' ').trim() : String(n);
  r.lines.push(level <= HEADINGS ? { text: title, heading: level } : { text: title });
  const parts = Object.entries(record).filter(([k]) => k !== by);
  const isLong = (x: Value) => typeof x === 'string' && (x.length > LONG || x.trim().includes('\n') || MARKUP.test(x));
  const long = parts.filter(([, x]) => isLong(x));
  for (const [k, x] of parts) if (!isLong(x)) await say(x, r, level + 1, k);
  // One text is what the record is; of several, each is under its name.
  for (const [k, x] of long) await say(x, r, level + 1, long.length > 1 ? k : '');
}

async function read(v: Value, format: 'json' | 'xml'): Promise<ParsedFile> {
  const r: Reading = { lines: [], stats: {}, warnings: [], records: [], limits: sheetLimits() };
  await say(v, r, 1);
  const { lines, stats, warnings, records, untitled } = r;
  return { format, lines, stats, warnings, ...(records.length ? { records } : {}), ...(untitled ? { untitled } : {}) };
}

export async function parseJson(data: Uint8Array): Promise<ParsedFile> {
  if (looksBinary(data)) throw new UnsupportedFormat('notText', words.parse.notText);
  const said = decodeText(data).replace(/^\uFEFF/, '');
  let v: Value | undefined;
  try {
    v = JSON.parse(said) as Value;
  } catch {
    // Lines of JSON, one record each, as logs and exports are written; the last may be cut off, and is kept as it is.
    const lines = splitLines(said).filter((l) => l.trim());
    const each: Value[] = [];
    for (const l of lines) {
      try {
        each.push(JSON.parse(l) as Value);
      } catch {
        break;
      }
    }
    const cut = lines.slice(each.length);
    if (each.length && (!cut.length || (cut.length === 1 && each.length > 1))) {
      const parsed = await read(each, 'json');
      return { ...parsed, lines: [...parsed.lines, ...plainLines(cut.join('\n'))] };
    }
  }
  // One with comments, or broken: what is written in it is still there to be read.
  if (v === undefined) return { format: 'json', lines: plainLines(said), warnings: [] };
  return read(v, 'json');
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);

function fieldsOf(el: XmlElement): Value {
  const attrs = Object.entries(el.attrs).filter(([k]) => !/^(?:xmlns|xsi:|xml:)/.test(k));
  const own = el.text.trim();
  if (!el.children.length && !attrs.length) return own;
  const out: Fields = Object.fromEntries(attrs.map(([k, v]) => [local(k), v]));
  const names = new Set(el.children.map((c) => c.name));
  // A list by its wrapper: "<rooms><room/><room/></rooms>" is rooms, each a room.
  if (names.size === 1 && el.children.length > 1 && !attrs.length) return el.children.map(fieldsOf);
  for (const name of names) {
    const same = el.children.filter((c) => c.name === name).map(fieldsOf);
    out[local(name)] = same.length === 1 ? same[0]! : same;
  }
  if (own) out[el.children.length ? 'text' : local(el.name)] = own;
  return out;
}

/** Whether an element holds words with other elements among them, as writing does and data does not. */
function mixed(el: XmlElement): boolean {
  return (!!el.children.length && !!el.text.trim()) || el.children.some(mixed);
}

export async function parseXmlData(data: Uint8Array): Promise<ParsedFile> {
  if (looksBinary(data)) throw new UnsupportedFormat('notText', words.parse.notText);
  const declared = /<\?xml[^>]*encoding=["']([\w-]+)["']/.exec(
    Buffer.from(data.subarray(0, 200)).toString('latin1'),
  )?.[1];
  const said = decodeText(data, declared).replace(/^\uFEFF/, '');
  const root = parseXml(said).children[0];
  if (!root) throw damagedFile(words.parse.noBody);
  if (mixed(root)) {
    // Writing: each element that stands on its own is a line, and a mark among the words goes.
    const lines = said
      .replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^[>]*(?:\[[\s\S]*?\]\s*)?>/g, '')
      .replace(/>\s*</g, '>\n<')
      .replace(/[^\S\n]*\n[^\S\n]*(?=[^<\s])/g, ' ');
    return {
      format: 'xml',
      lines: plainLines(parseXml(`<x>${lines.replace(/<[^>]*>/g, '')}</x>`).children[0]!.text),
      warnings: [],
    };
  }
  const v = fieldsOf(root);
  return read(v, 'xml');
}
