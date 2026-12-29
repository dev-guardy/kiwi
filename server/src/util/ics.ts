/**
 * Days as a file a calendar program opens (RFC 5545). An hour is written without a time zone, as a source says it: three
 * in the afternoon is three in the afternoon wherever it is read. Pure.
 */
export interface IcsEvent {
  /** The same thing on the same day has the same id each time, so that opening the file again adds nothing twice. */
  id: string;
  on: string;
  from?: string | undefined;
  /** "15:00", of an event of one day. */
  time: string | null;
  /** The days of the week it comes back on from then, Monday 1; until a day, where it is not for good. */
  weekly?: { on: readonly number[]; until?: string | undefined };
  title: string;
  place: string | null;
  about: string;
  url: string | null;
}

const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const text = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
const date = (day: string) => day.replaceAll('-', '');
const after = (day: string) => date(new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10));

/** The last day is written the way the first is: with an hour, where that has one. */
const everyWeek = ({ on, until }: NonNullable<IcsEvent['weekly']>, timed: boolean) =>
  [
    'FREQ=WEEKLY',
    `BYDAY=${on.map((d) => WEEKDAYS[d - 1]).join(',')}`,
    ...(until ? [`UNTIL=${date(until)}${timed ? 'T235959' : ''}`] : []),
  ].join(';');

/** A line holds 75 bytes, and goes on after a line break and a space, never in the middle of a letter. */
function folded(line: string): string {
  const out: string[] = [];
  let now = '';
  let size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (size + n > (out.length ? 74 : 75)) {
      out.push(now);
      now = '';
      size = 0;
    }
    now += ch;
    size += n;
  }
  return [...out, now].join('\r\n ');
}

export function icsOf(name: string, events: readonly IcsEvent[], at = new Date()): string {
  const stamp = `${at.toISOString().replace(/\.\d+/, '').replace(/[-:]/g, '')}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//KiWi//Calendar//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${text(name)}`,
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.id}@kiwi`,
      `DTSTAMP:${stamp}`,
      ...(e.time && !e.from
        ? [`DTSTART:${date(e.on)}T${e.time.replace(':', '')}00`]
        : // The end of whole days is the day after the last.
          [`DTSTART;VALUE=DATE:${date(e.from ?? e.on)}`, `DTEND;VALUE=DATE:${after(e.on)}`]),
      ...(e.weekly ? [`RRULE:${everyWeek(e.weekly, !!e.time)}`] : []),
      `SUMMARY:${text(e.title)}`,
      ...(e.place ? [`LOCATION:${text(e.place)}`] : []),
      ...(e.about ? [`DESCRIPTION:${text(e.about)}`] : []),
      ...(e.url ? [`URL:${e.url}`] : []),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ];
  return `${lines.map(folded).join('\r\n')}\r\n`;
}
