/**
 * What a model read of who works where and who does what, held against the source (people/read.ts).
 *
 * A telephone number with one figure wrong rings at somebody else's desk, and a name read with a letter wrong is another
 * person. So a name, a unit, a number, a rank and a time are kept only as the passage prints them; what somebody does is
 * told in the model's words and must share enough of them with the passage. Pure.
 */
import { z } from 'zod';
import { LANGUAGES } from '../content/index.ts';
import { daySaid, nameSaid } from '../records/check.ts';
import { bigrams, normForHash } from '../util/text.ts';
import { type Due, isDay } from './due.ts';
import { spoken } from './names.ts';

export type SeatState = 'now' | 'past' | 'acting';
export interface Phone {
  /** What the source calls the line ("내선", "휴대전화", "Office"). */
  name: string | null;
  number: string;
  /** The whole of an extension, where the source says how it is dialled from elsewhere. */
  full?: string[];
}
export interface Contact {
  phones: Phone[];
  email?: string;
  room?: string;
}
export interface Trait {
  name: string;
  value: string;
}
/** A place somebody holds, as one source has it. Without a name it is a place nobody holds. */
export interface Seat {
  segment_id: string;
  person: string | null;
  /** The units it lies in, the largest first, as written. */
  units: string[];
  post: string | null;
  rank: string | null;
  contact: Contact;
  about: string | null;
  traits: Trait[];
  also: string[];
  /** A number of the person's own, only to tell two of one name apart: kept as a digest, never shown. */
  key: string | null;
  reports_to: string | null;
  state: SeatState;
  /** The day it is taken up and the day it is left, where the source gives them. */
  from: string | null;
  until: string | null;
  /** Seats told in one row or of one name are one person's: which of the source's. */
  row: number | null;
  /** A row of a list of people: a source that has everybody, as against one that mentions somebody. */
  listed: boolean;
}
export interface UnitSaid {
  segment_id: string;
  name: string;
  under: string | null;
  short: string[];
  /** What it was called before. */
  was: string[];
}
export interface RoleSaid {
  segment_id: string;
  name: string;
  is: string;
}
export interface Duty {
  segment_id: string;
  who: string | null;
  what: string;
  /** When it is to be done, as written. */
  when: string | null;
  /** The same as rules days are counted from, once they are made out (when.ts): none for what names no day. */
  due: Due[];
  /** The last day it can be done, and not the day it is held. */
  deadline: boolean;
  /** The heading its day stood under in a table ("Due", "Date"), until it is told whether that is the last day (when.ts). */
  head?: string;
  /** Whose turn it is on a day, by a roster. */
  turn?: true;
  time: string | null;
  place: string | null;
  to: string | null;
  form: string | null;
}
export interface Said {
  seats: Seat[];
  units: UnitSaid[];
  roles: RoleSaid[];
  duties: Duty[];
  /** The day, month or year it is as of, by its title, its file's name or what stands over a list; as often as it is said. */
  as_of: string[];
}
export const blankSeat = (segment_id: string): Seat => ({
  segment_id,
  person: null,
  units: [],
  post: null,
  rank: null,
  contact: { phones: [] },
  about: null,
  traits: [],
  also: [],
  key: null,
  reports_to: null,
  state: 'now',
  from: null,
  until: null,
  row: null,
  listed: false,
});
export const nothing = (): Said => ({ seats: [], units: [], roles: [], duties: [], as_of: [] });

export interface SaidPassage {
  segment_id: string;
  /** The number the model was shown it under. */
  n: number;
  text: string;
  /** What stands over it: its label and the headings it lies under. */
  over: string;
}

/** A mark that points to a note: "Team lead[12]", "[A] Payroll". It is no part of what it stands beside. */
const NOTE_MARK = /\s*\[(?:\d{1,3}|[A-Za-z])\]\s*/g;
export const unmarked = (s: string): string => s.replace(NOTE_MARK, ' ').replace(/\s+/g, ' ').trim();
/** The number of a heading, that a unit named by it does not have: "3.2. 총무팀", "4.1 Payroll". */
const HEADING_NUMBER = /^(?:\d{1,2}(?:\.\d{1,2})*\.|\d{1,2}(?:\.\d{1,2})+)\s*(?=\p{L})/u;
export const unnumbered = (unit: string): string => unit.trim().replace(HEADING_NUMBER, '');

const NAME = 40;
const UNIT = 100;
const TEXT = 200;
/** As much of a text as goes in, to the end of a word where it has any: "Under Secretary of Commerce for Standards and", not "… and Technol". */
export function cutAt(s: string, most: number): string {
  if (s.length <= most) return s;
  const word = s.slice(0, most + 1).lastIndexOf(' ');
  return s.slice(0, word > most / 2 ? word : most).trimEnd();
}
const words = (most: number) =>
  z
    .union([z.string(), z.number()])
    .nullish()
    .catch(null)
    .transform((v) => {
      const s = unmarked(String(v ?? ''));
      return s && !/^(?:null|none|n\/a|없음|[-–—.]+)$/i.test(s) ? cutAt(s, most) : null;
    });
const many = z
  .union([z.array(words(UNIT)), words(UNIT).transform((v) => [v])])
  .nullish()
  .catch([])
  .transform((v) => (v ?? []).filter((x): x is string => !!x));
const at = z.coerce.number().int().nullish().catch(null);

export const ReadReply = z.object({
  as_of: words(10),
  people: z
    .array(
      z.object({
        name: words(NAME),
        unit: many,
        post: words(UNIT),
        rank: words(NAME),
        phone: words(NAME),
        mobile: words(NAME),
        email: words(80),
        room: words(NAME),
        about: words(TEXT),
        state: words(10),
        from: words(10),
        until: words(10),
        p: at,
      }),
    )
    .catch([]),
  units: z.array(z.object({ name: words(UNIT), under: words(UNIT), short: many, was: many, p: at })).catch([]),
  roles: z.array(z.object({ name: words(UNIT), is: words(UNIT), p: at })).catch([]),
  duties: z
    .array(
      z.object({
        who: words(UNIT),
        what: words(TEXT),
        when: words(TEXT),
        time: words(20),
        place: words(UNIT),
        to: words(UNIT),
        form: words(80),
        p: at,
      }),
    )
    .catch([]),
});
export type ReadReply = z.infer<typeof ReadReply>;

const digits = (s: string) => s.replace(/\D/g, '');
/**
 * What a form leaves to be filled in: "○○○ 팀", "OOO", "000-0000-0000". A rule shows how a notice is to be worded, and its
 * sample is nobody's number and no team.
 */
const TO_FILL = /([○◯〇ㅇ●◎□×✕*＊])\1|([OX])\2\2/i;
export const isToFill = (name: string): boolean => TO_FILL.test(name.normalize('NFC'));
/** All of it to be filled in: of "김○○" the family is told, and they are somebody. */
export const isBlank = (name: string): boolean => isToFill(name) && !/\p{L}/u.test(name.replace(/[ㅇOX]/gi, ''));
const noNumber = (d: string): boolean => /^0+$/.test(d) || /0{7}$/.test(d) || /^(\d)\1{6,}$/.test(d);
/** Whether a number is one: a form's row of noughts is none. */
export const isNumber = (number: string): boolean => /\d{2}/.test(number) && !noNumber(digits(number));
/**
 * A number as printed, or nothing: its figures stand in the text in this order, whatever is between them. A few figures
 * hung on a word are no telephone: "총무팀-3288" is what a team numbers its letters by.
 */
export const numberSaid = (number: string | null, text: string): string | null => {
  const d = digits(number ?? '');
  if (d.length < 3 || noNumber(d)) return null;
  const before = d.length < DIALLED_LEAST ? '(?<!\\d|\\p{L}\\s?[-‐–]\\s?)' : '(?<!\\d)';
  return new RegExp(`${before}${[...d].join('[^\\p{L}\\d]{0,3}')}(?!\\d)`, 'u').test(text) ? number : null;
};
/** Shorter ones are dialled within a house alone. */
const DIALLED_LEAST = 7;
const emailSaid = (email: string | null, text: string): string | null =>
  email && /^[^\s@]+@[^\s@]+$/.test(email) && text.toLowerCase().includes(email.toLowerCase()) ? email : null;

/** How much of a telling's letter pairs the passage has, for it to be told of that passage. */
const TOLD = 0.5;
export function borneOut(telling: string, text: string): boolean {
  const own = [...bigrams(normForHash(telling)).keys()];
  if (!own.length) return false;
  const all = bigrams(normForHash(text));
  return own.filter((g) => all.has(g)).length / own.length >= TOLD;
}

/** A person is called by at least two letters, and by no figure. */
const isName = (name: string): boolean =>
  [...name.replace(/[\s.·]/g, '')].length >= 2 && /\p{L}/u.test(name) && !/\d{2}/.test(name) && !isBlank(name);

/** What of a reading the passages bear out, and the words it gave as theirs that they do not have. */
export interface Checked {
  said: Said;
  unsaid: string[];
}

/** The reply of one reading, as far as the passages bear it out. */
export function checkSaid(reply: ReadReply, shown: SaidPassage[], title: string): Checked {
  const by = new Map(shown.map((p) => [p.n, p]));
  const over = `${title}\n${shown.map((p) => p.over).join('\n')}`;
  const all = `${over}\n${shown.map((p) => p.text).join('\n')}`;
  /** The passage a thing is said in: the one named where it holds the words, else the first that does. */
  const place = (n: number | null | undefined, ...told: Array<string | null>): SaidPassage | undefined => {
    const holds = (p: SaidPassage) => told.every((t) => !t || nameSaid(t, `${p.over}\n${p.text}`));
    const own = n ? by.get(n) : undefined;
    return own && holds(own) ? own : shown.find(holds);
  };
  const out = nothing();
  const unsaid = new Set<string>();
  const held = (words: string | null, text: string): string | null => {
    if (!words || nameSaid(words, text)) return words;
    unsaid.add(words);
    return null;
  };
  for (const r of reply.people) {
    const written = r.name && isName(r.name) ? r.name : null;
    const name = written && spoken(written);
    // Without a name it is a place, or a unit itself, and told only where the source says how to reach it.
    if (!name && !((r.post || r.unit.length) && (r.phone || r.mobile || r.email))) continue;
    const p = place(r.p, written ?? r.post);
    if (!p) continue;
    const post = r.post && written && headingHas(r.post, r.unit, written, p) ? r.post : held(r.post, all);
    const rank = held(r.rank, all);
    const contact: Contact = { phones: [] };
    for (const number of new Set([numberSaid(r.phone, p.text), numberSaid(r.mobile, p.text)]))
      if (number) contact.phones.push({ name: null, number });
    const email = emailSaid(r.email, p.text);
    if (email) contact.email = email;
    const room = held(r.room, p.text);
    if (room) contact.room = room;
    const units = r.unit.map(unnumbered).filter((u) => !isToFill(u) && held(u, all));
    const reached = contact.phones.length > 0 || !!contact.email;
    if (!name && !reached) continue;
    // Neither a unit, a post nor a way to reach them: a name in passing.
    if (!units.length && !post && !rank && !reached) continue;
    out.seats.push({
      ...blankSeat(p.segment_id),
      person: name,
      units,
      post,
      rank,
      contact,
      about: r.about && borneOut(r.about, p.text) ? r.about : null,
      state: r.state === 'past' || r.state === 'acting' ? r.state : 'now',
      from: dayIn(r.from, p.text, all) ?? null,
      until: dayIn(r.until, p.text, all) ?? null,
    });
  }
  for (const u of reply.units) {
    const r = { ...u, name: u.name && unnumbered(u.name), under: u.under && unnumbered(u.under) };
    const p = r.name && !isToFill(r.name) ? place(r.p, r.name) : undefined;
    if (!p || !r.name) continue;
    const text = `${over}\n${p.text}`;
    const lies = r.under && !isToFill(r.under) && normForHash(r.under) !== normForHash(r.name);
    const under = lies && nameSaid(r.under!, text) ? r.under : null;
    const other = (names: string[]) =>
      names.filter((s) => normForHash(s) !== normForHash(r.name!) && nameSaid(s, p.text));
    const [short, was] = [other(r.short), other(r.was)];
    if (under || short.length || was.length)
      out.units.push({ segment_id: p.segment_id, name: r.name, under, short, was });
  }
  for (const r of reply.roles) {
    const p = r.name && r.is ? place(r.p, r.is) : undefined;
    if (p && normForHash(r.name!) !== normForHash(r.is!) && nameSaid(r.name!, all))
      out.roles.push({ segment_id: p.segment_id, name: r.name!, is: r.is! });
  }
  for (const r of reply.duties) {
    if (!r.what) continue;
    const own = r.p ? by.get(r.p) : undefined;
    const p = own && borneOut(r.what, own.text) ? own : shown.find((x) => borneOut(r.what!, x.text));
    if (!p) continue;
    const text = `${p.over}\n${p.text}`;
    const when = held(r.when, text);
    const who = held(r.who, all);
    // Said of nobody and of no time, it is neither anybody's work nor a date.
    if (!who && !when) continue;
    out.duties.push({
      segment_id: p.segment_id,
      who,
      what: r.what,
      when,
      due: [],
      deadline: false,
      time: hourSaid(r.time, p.text),
      place: held(r.place, p.text),
      to: held(r.to, text),
      form: held(r.form, text),
    });
  }
  const on = daySaid(reply.as_of, all);
  if (on) out.as_of.push(on);
  out.seats = desksApart(out.seats);
  return { said: out, unsaid: [...unsaid] };
}

/**
 * Whether a post is put together of a unit and the heading its people stand under: "부산지사 | 박서준" under "지사장" is the
 * 부산지사장, a word the source has nowhere. The heading ends with what the post does, from inside the unit's own name on.
 */
function headingHas(post: string, units: readonly string[], person: string, { over, text }: SaidPassage): boolean {
  const word = normForHash(post);
  const at = text.indexOf(person);
  const above = text.slice(0, Math.max(at, 0)).split('\n').slice(0, -1);
  const alone = above.map((line) => line.split('|').filter((cell) => /[\p{L}\d]/u.test(cell)));
  const headings = [...over.split('\n'), ...alone.flatMap((cells) => (cells.length === 1 ? cells : []))].map(
    normForHash,
  );
  return units.map(normForHash).some((unit) => {
    if (!unit || !word.startsWith(unit) || word === unit) return false;
    for (let n = 1; n < unit.length; n++)
      if (headings.some((h) => h.endsWith(word.slice(unit.length - n)))) return true;
    return false;
  });
}

/**
 * "인사기획과-총괄" and "인사기획과-교육", each with a number and nobody's name, are desks of one unit: the one both begin with, or
 * one that is named by itself. A source that writes some of its desks so writes them all so. They were units with nobody in
 * them.
 */
function desksApart(seats: readonly Seat[]): Seat[] {
  const named = new Set(seats.flatMap((s) => s.units.map(normForHash)));
  const marked = seats.map((s) => {
    const own = s.person ? null : /^(.*\p{L}{2})\s*[-–]\s*(\p{L}.*)$/u.exec(s.units.at(-1) ?? '');
    return own && { unit: own[1]!, key: [...s.units.slice(0, -1), own[1]!].map(normForHash).join('>') };
  });
  const desks = new Map<string, Set<string>>();
  for (const [i, m] of marked.entries())
    if (m) desks.set(m.key, (desks.get(m.key) ?? new Set()).add(normForHash(seats[i]!.units.at(-1)!)));
  const so = marked.some((m) => m && (desks.get(m.key)!.size > 1 || named.has(normForHash(m.unit))));
  return seats.map((s, i) => {
    const m = marked[i];
    if (!m || !so) return s;
    return { ...s, units: [...s.units.slice(0, -1), m.unit], post: s.post ?? s.units.at(-1)! };
  });
}

const MONTH_NAMES = [
  ...new Set(
    LANGUAGES.flatMap((l) =>
      (['short', 'long'] as const).map((month) => new Intl.DateTimeFormat(l, { month, timeZone: 'UTC' })),
    ),
  ),
];
/** Whether a text has a number of its own, and not as part of a longer one. */
const saysNumber = (n: number, text: string) => new RegExp(`(?<!\\d)0?${n}(?!\\d)`).test(text);

/**
 * A day the words name: month and day at least, and the year where they give one. `around` is what the source says
 * beside it, its date among it.
 */
export function dayIn(day: string | null | undefined, text: string, around: string): string | undefined {
  const on = day?.trim().slice(0, 10) ?? '';
  if (!isDay(on)) return undefined;
  const [y, m, d] = on.split('-') as [string, string, string];
  const low = text.toLowerCase();
  const month =
    saysNumber(Number(m), text) || MONTH_NAMES.some((f) => low.includes(f.format(Date.parse(on)).toLowerCase()));
  if (!month || !saysNumber(Number(d), text)) return undefined;
  const short = y.slice(2);
  const year = new RegExp(`${y}|['’‘]\\s?${short}(?!\\d)|(?<!\\d)${short}\\s*[.\\-/년]`);
  return year.test(text) || year.test(around) ? on : undefined;
}

/** An hour as the words give it: "15:00" of "오후 3시" and of "15:00", and none of words with no such figure. */
export function hourSaid(time: string | null | undefined, words: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time?.trim() ?? '');
  const h = Number(m?.[1]);
  if (!m || h > 23 || Number(m[2]) > 59) return null;
  const said = words.match(/\d+/g)?.map(Number) ?? [];
  return said.includes(h) || said.includes(h % 12) ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null;
}
