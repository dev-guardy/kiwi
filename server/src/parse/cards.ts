/**
 * What a calendar and an address book hand out (iCalendar, vCard): a line for each field under names of the program's
 * own. Read as a text they are codes ("DTSTART;TZID=Europe/Oslo:20260314T090000"); what they say is a table, a row for
 * each event or each person, and it is read as one (parse/sheet.ts), so that a long one is found row by row and its
 * days and its people are where the calendar and the directory of people look for them.
 */
import { words } from '../content/index.ts';
import { isZone } from '../util/day.ts';
import { decodeText, splitLines } from './encoding.ts';
import { rowsAsTable, sheetLimits } from './sheet.ts';
import { damagedFile, type ParsedFile, type ParseStats, type Records } from './types.ts';

interface Field {
  name: string;
  told: Record<string, string>;
  value: string;
}

/** A part of the file between its BEGIN and its END, with the fields that are its own. */
interface Part {
  kind: string;
  fields: Field[];
}

const plain = (v: string): string =>
  v
    .replace(/\\n/gi, '\n')
    .replace(/\\([,;:\\])/g, '$1')
    .trim();

/** Letters written as their bytes ("=EC=84=9C"), as address books of old phones write them. */
const unquoted = (v: string): string =>
  Buffer.from(
    v.replace(/=([\dA-F]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
    'latin1',
  ).toString('utf8');

function partsOf(text: string, kinds: ReadonlySet<string>): { parts: Part[]; outside: Field[] } {
  const lines: string[] = [];
  for (const l of splitLines(text)) {
    const last = lines.length - 1;
    // A long line goes on in the next, which a space opens; one of bytes, where an equals sign ends it.
    if (/^[ \t]/.test(l) && last >= 0) lines[last] += l.slice(1);
    else if (last >= 0 && /QUOTED-PRINTABLE/i.test(lines[last]!) && lines[last]!.endsWith('='))
      lines[last] = lines[last]!.slice(0, -1) + l;
    else lines.push(l);
  }
  const parts: Part[] = [];
  const outside: Field[] = [];
  const open: string[] = [];
  let part: Part | undefined;
  for (const l of lines) {
    const m = /^([\w.-]+)((?:;[^:;="]+(?:=(?:"[^"]*"|[^";:]*)(?:,(?:"[^"]*"|[^";:]*))*)?)*):(.*)$/.exec(l);
    if (!m) continue;
    const name = m[1]!.toUpperCase().replace(/^.*\./, '');
    if (name === 'BEGIN') {
      const kind = m[3]!.trim().toUpperCase();
      open.push(kind);
      if (kinds.has(kind)) part = { kind, fields: [] };
      continue;
    }
    if (name === 'END') {
      const kind = open.pop();
      if (part && kind === part.kind) {
        parts.push(part);
        part = undefined;
      }
      continue;
    }
    const told: Record<string, string> = {};
    for (const t of m[2]!.matchAll(/;([^=;:]+)(?:=((?:"[^"]*"|[^";:])*))?/g)) {
      const key = t[1]!.toUpperCase();
      // "TEL;WORK;VOICE:" is how it was written before it had a name.
      if (t[2] === undefined) told.TYPE = [told.TYPE, key].filter(Boolean).join(',');
      else told[key] = [told[key], t[2].replace(/"/g, '')].filter(Boolean).join(',');
    }
    const bytes = /QUOTED-PRINTABLE/i.test(told.ENCODING ?? told.TYPE ?? '');
    const field = { name, told, value: bytes ? unquoted(m[3]!) : m[3]! };
    // Within an event, what a reminder or a time zone says is not the event's.
    if (part && open.at(-1) === part.kind) part.fields.push(field);
    else if (!part && open.length <= 1) outside.push(field);
  }
  return { parts, outside };
}

interface Moment {
  day: string;
  time?: string;
  /** Milliseconds, for the order. */
  at: number;
}

const here = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A day, or a day and a time, on the clock the file names; one of the world's clock is told by `zone`'s. */
function momentOf(f: Field | undefined, zone: string): Moment | undefined {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(?:\d\d)?(Z)?)?/.exec(f?.value.trim() ?? '');
  if (!m) return undefined;
  const [, y, mo, d, h, mi, world] = m;
  const at = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0));
  if (!world) return { day: `${y}-${mo}-${d}`, ...(h ? { time: `${h}:${mi}` } : {}), at };
  // Sweden writes the day and the time the way they are written here.
  const [day, time] = new Date(at)
    .toLocaleString('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' })
    .split(' ');
  return { day: day!, time: time!, at };
}

const DAY = 24 * 60 * 60 * 1000;

function whenOf(part: Part, zone: string): { day: string; time: string; at: number } | undefined {
  const get = (name: string) => part.fields.find((f) => f.name === name);
  const start = get('DTSTART') ?? get('DUE');
  const from = momentOf(start, zone);
  if (!from) return undefined;
  const to = momentOf(get('DTEND'), zone);
  const days = (until: string) => (until > from.day ? `${from.day} – ${until}` : from.day);
  // The day a whole-day event ends on is the one after its last.
  if (!from.time)
    return { day: days(to ? new Date(to.at - DAY).toISOString().slice(0, 10) : ''), time: '', at: from.at };
  const clock = start?.told.TZID && isZone(start.told.TZID) ? start.told.TZID : zone;
  return {
    day: days(to?.day ?? ''),
    time: [to?.time && to.time !== from.time ? `${from.time}–${to.time}` : from.time, clock !== here() && `(${clock})`]
      .filter(Boolean)
      .join(' '),
    at: from.at,
  };
}

/** When one that comes again does: "every week on Tuesday, from 2026-01-06 until 2026-06-30". */
function againOf(rule: string, from: string): string {
  const r = Object.fromEntries(rule.split(';').map((p) => p.split('=') as [string, string]));
  const w = words.parse.cards;
  const until = /^(\d{4})(\d\d)(\d\d)/.exec(r.UNTIL ?? '');
  return w.again({
    every: w.every(r.FREQ ?? '', Number(r.INTERVAL ?? 1) || 1),
    on: (r.BYDAY ? r.BYDAY.split(',').map((d) => w.weekday(d)) : []).join(', '),
    from,
    ...(until ? { until: until.slice(1).join('-') } : {}),
    ...(r.COUNT ? { times: Number(r.COUNT) } : {}),
  });
}

/** The columns that say something, and the rows. */
const table = (columns: string[], rows: string[][]): string[][] => {
  const said = columns.map((_, k) => k === 0 || rows.some((r) => r[k]));
  return [columns, ...rows].map((r) => r.filter((_, k) => said[k]));
};

function read(format: 'ics' | 'vcf', rows: string[][], name: string): ParsedFile {
  const stats: ParseStats = {};
  const warnings: string[] = [];
  const records: Records[] = [];
  const lines = rowsAsTable(rows, name, sheetLimits(), stats, warnings, records);
  return { format, lines, stats, warnings, ...(records.length ? { records } : {}) };
}

export async function parseCalendar(data: Uint8Array): Promise<ParsedFile> {
  const { parts, outside } = partsOf(decodeText(data).replace(/^\uFEFF/, ''), new Set(['VEVENT', 'VTODO']));
  if (!parts.length && !outside.length) throw damagedFile(words.parse.noBody);
  const w = words.parse.cards;
  const person = (f: Field) => plain(f.told.CN ?? '') || f.value.replace(/^mailto:/i, '');
  const named = plain(outside.find((f) => f.name === 'X-WR-TIMEZONE')?.value ?? '');
  const zone = isZone(named) ? named : here();
  const events = parts
    .map((p) => {
      const all = (name: string) => p.fields.filter((f) => f.name === name);
      const said = (name: string) => plain(all(name)[0]?.value ?? '');
      const when = whenOf(p, zone);
      return {
        at: when?.at ?? Number.POSITIVE_INFINITY,
        cells: [
          // One called off is told so where its name is: a row is read by the name in it.
          `${said('SUMMARY') || w.untitled}${said('STATUS').toUpperCase() === 'CANCELLED' ? ` (${w.cancelled})` : ''}`,
          when && all('RRULE')[0] ? againOf(all('RRULE')[0]!.value, when.day) : (when?.day ?? ''),
          when?.time ?? '',
          said('LOCATION'),
          all('ORGANIZER').map(person).join(', '),
          all('ATTENDEE').map(person).join(', '),
          said('DESCRIPTION').replace(/<[^>]{1,200}>/g, ' '),
        ],
      };
    })
    .sort((a, b) => a.at - b.at);
  const title = plain(outside.find((f) => f.name === 'X-WR-CALNAME' || f.name === 'NAME')?.value ?? '');
  return {
    ...read(
      'ics',
      events.length
        ? table(
            w.event,
            events.map((e) => e.cells),
          )
        : [],
      title || w.calendar,
    ),
    ...(title ? { titleHint: title } : {}),
  };
}

export async function parseContacts(data: Uint8Array): Promise<ParsedFile> {
  const { parts } = partsOf(decodeText(data).replace(/^\uFEFF/, ''), new Set(['VCARD']));
  if (!parts.length) throw damagedFile(words.parse.noBody);
  const w = words.parse.cards;
  const people = parts.map((p) => {
    const all = (name: string) => p.fields.filter((f) => f.name === name && f.value.replace(/[;\s]/g, ''));
    const said = (name: string) => plain(all(name)[0]?.value ?? '');
    const pieces = (v: string) =>
      v
        .split(/(?<!\\);/)
        .map(plain)
        .filter(Boolean);
    const [family, given] = (all('N')[0]?.value ?? '').split(/(?<!\\);/).map(plain);
    return [
      said('FN') || [given, family].filter(Boolean).join(' ') || said('ORG'),
      pieces(all('ORG')[0]?.value ?? '').join(' '),
      said('TITLE') || said('ROLE'),
      all('TEL')
        .map((f) => f.value.replace(/^tel:/i, '').trim())
        .join(', '),
      all('EMAIL')
        .map((f) => f.value.trim())
        .join(', '),
      all('ADR')
        .map((f) => pieces(f.value).join(' '))
        .join(' / '),
      said('BDAY').replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'),
      said('NOTE'),
    ];
  });
  return read('vcf', table(w.person, people), w.contacts);
}
