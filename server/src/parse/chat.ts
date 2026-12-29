/**
 * A conversation, as messengers hand it out: a text with a line for each message ("12/1/26, 9:02 AM - Mara: …",
 * "[Mara] [오전 9:02] …", "09:02 <mara> …"), or data with a record for each.
 *
 * Read as prose its lines were run together, since none ends in an empty one, and nobody could tell who said what. Here
 * each message is a paragraph under the day it was sent, opened by the time and by who sent it, as what is said in a
 * recording is (parse/captions.ts); what a message says on further lines follows it.
 */
import type { Line } from './types.ts';

export interface Message {
  /** The day, as 2026-12-01 or as the file writes it. */
  day?: string;
  /** The time of the day, as the file writes it. */
  time: string;
  /** Who sent it; none for what the messenger says itself ("Teo joined"). */
  name?: string;
  text: string[];
  /** An answer to the message before it, or to one that others answer too. */
  reply?: boolean;
}

const TIME = String.raw`(?:(?:오전|오후|上午|下午|午前|午後)\s?)?\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:[.,]\d{3})?(?:\s?[ap]\.?\s?m\b\.?)?`;
const DAY = String.raw`(?:\d{1,4}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{1,4}\.?|\d{4}\s?[년年]\s?\d{1,2}\s?[월月]\s?\d{1,2}\s?[일日]|\d{1,2}\.?\s\p{L}{3,9}\.?,?\s\d{4}|\p{L}{3,9}\.?\s\d{1,2},?\s\d{4})`;
const WHEN = String.raw`(?:(?<day>${DAY})(?:,|\s|T)\s?(?:(?:at|um|à)\s)?)?(?<time>${TIME})Z?`;
const NAME = String.raw`(?<name>[^:：<>[\]\t]{1,60}?)`;
/** How a message begins, by who writes it so. */
const HEADS = [
  // [서누리] [오전 9:02] …
  String.raw`^\[(?<name>[^\]]{1,60})\]\s\[(?<time>${TIME})\]\s?(?<text>.*)$`,
  // [2026-12-01 09:02] <mara> …
  String.raw`^\[?${WHEN}\]?\s*<[ @+]?(?<name>[^>]{1,40})>\s?(?<text>.*)$`,
  // 09:02	Mara Quill	…
  String.raw`^(?<time>${TIME})\t(?<name>[^\t]{1,60})\t(?<text>.*)$`,
  // [12/1/26, 9:02:11 AM] Mara Quill: …   12/1/26, 9:02 - Mara Quill: …   2026년 12월 1일 오전 9:02, 서누리 : …
  String.raw`^\[?${WHEN}\]?\s?(?:[-–,]\s?)?${NAME}\s?[:：](?:\s+(?<text>.*))?$`,
  // Mara Quill, [12/1/26 9:02 AM]
  String.raw`^${NAME},\s\[${WHEN}\]:?\s?(?<text>.*)$`,
].map((s) => new RegExp(s, 'iu'));
/** A message's beginning with no name and a colon: what the messenger says itself, or, where nearly all are so, a name on a line of its own. */
const BARE = new RegExp(
  String.raw`^(?:\[${WHEN}\]\s?|(?<day2>${DAY}),?\s(?<time2>${TIME})\s[-–]\s)(?<text>\S.*)$`,
  'iu',
);
/** A day alone on its line, between dashes or not, with its weekday or not. */
const DAY_LINE = new RegExp(String.raw`^[-—─=\s]*(?<day>${DAY})\s*(?:[,(]?\s?\p{L}{1,12}\.?\s?\)?)?[-—─=\s]*$`, 'iu');
/** A line that opens with a day and a time, or with a time in brackets: an entry of its own, whatever stands before it. */
export const STAMPED = new RegExp(String.raw`^(?:\[(?:${DAY}[,T\s]\s?)?${TIME}|${DAY}[,T\s]\s?${TIME})`, 'iu');

/** Messages a conversation has at the least, and their share of the lines that say something. */
const LEAST = 3;
const SHARE = 0.2;
/** Marks for the direction of writing, and spaces that do not break, which messengers put before a name or a time. */
const UNSEEN = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const spaced = (s: string) => s.replace(UNSEEN, '').replace(/[\u00a0\u202f]/g, ' ');

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number): string | undefined => {
  const year = y < 100 ? 2000 + y : y;
  const day = new Date(Date.UTC(year, m - 1, d));
  return year > 1980 && year < 2200 && day.getUTCMonth() === m - 1 && day.getUTCDate() === d
    ? `${year}-${pad(m)}-${pad(d)}`
    : undefined;
};

/**
 * The days of a conversation as year, month and day. "4/5/26" is one day here and another there: which, the days of the
 * whole conversation say, since only one way of reading them may give days there are, one after the other. Where both
 * do, or neither, they stay as they are written.
 */
function daysRead(written: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const open: Array<[string, number, number, number]> = [];
  for (const w of new Set(written)) {
    const n = (w.match(/\d+/g) ?? []).map(Number);
    if (n.length === 3) {
      if (n[0]! > 31 || /[년年]/.test(w)) out.set(w, iso(n[0]!, n[1]!, n[2]!) ?? w);
      else if (/^\d+\s?\./.test(w)) out.set(w, iso(n[2]!, n[1]!, n[0]!) ?? w);
      else open.push([w, n[0]!, n[1]!, n[2]!]);
      continue;
    }
    const named = Date.parse(`${w.replace(/(\d)\.(?=\s)/, '$1')} UTC`);
    out.set(w, Number.isNaN(named) ? w : new Date(named).toISOString().slice(0, 10));
  }
  const ways = [
    open.map(([w, a, b, y]) => [w, iso(y, b, a)] as const),
    open.map(([w, a, b, y]) => [w, iso(y, a, b)] as const),
  ].filter((days) => days.every(([, d], i) => d && (i === 0 || days[i - 1]![1]! <= d)));
  // A day and a month of the same number are the same day either way.
  const sure = ways.length === 1 || (ways.length === 2 && ways[0]!.every(([, d], i) => d === ways[1]![i]![1]));
  for (const [i, [w]] of open.entries()) out.set(w, sure ? ways[0]![i]![1]! : w);
  return out;
}

/** The messages of a conversation as lines: each under its day, one after the other. */
export function conversation(messages: readonly Message[], level = 1): Line[] {
  const lines: Line[] = [];
  let day: string | undefined;
  for (const m of messages) {
    if (m.day && m.day !== day) lines.push({ text: m.day, heading: level });
    day = m.day ?? day;
    const [first = '', ...more] = m.text.filter((t) => t.trim());
    if (!first && !m.name) continue;
    lines.push({
      text: `${m.reply ? '↳ ' : ''}[${m.time}] ${m.name ? `${m.name}: ` : ''}${first}`.trimEnd(),
      quality: ['from_conversation'],
    });
    for (const t of more) lines.push({ text: t.trim(), quality: ['from_conversation'] });
  }
  return lines;
}

/** The lines of a text that is a conversation; undefined for any other. */
export function chatLines(rows: readonly string[]): Line[] | undefined {
  const said = rows.map((r) => spaced(r).trimEnd());
  const filled = said.filter((r) => r.trim()).length;
  const heads = said.map((r) => {
    for (const h of HEADS) {
      const g = h.exec(r)?.groups;
      if (g) return g;
    }
    return undefined;
  });
  const bare = said.map((r, i) => (heads[i] ? undefined : BARE.exec(r)?.groups));
  const named = heads.filter(Boolean).length;
  // "[12/1/2026 9:02 AM] mara" and the message under it: the names stand alone on their lines.
  const alone = bare.filter(Boolean).length;
  const byLine = alone > named * 2;
  const names = new Map<string, number>();
  for (const [i, r] of heads.entries()) {
    const name = r?.name ?? (byLine ? bare[i]?.text : undefined);
    if (name) names.set(name, (names.get(name) ?? 0) + 1);
  }
  const count = byLine ? named + alone : named;
  // People come again; what stands before a colon in notes with times ("09:00 Opening: …") does not.
  if (count < LEAST || count < filled * SHARE || names.size > count * 0.7) return undefined;

  const before: Line[] = [];
  const messages: Message[] = [];
  let day: string | undefined;
  for (const [i, r] of said.entries()) {
    const g = heads[i];
    const b = bare[i];
    const alone = !g && !b ? DAY_LINE.exec(r)?.groups?.day : undefined;
    if (alone) {
      day = alone;
      continue;
    }
    if (g || b) {
      day = g?.day ?? b?.day ?? b?.day2 ?? day;
      const text = (g ?? b)!.text ?? '';
      const time = (g?.time ?? b?.time ?? b?.time2)!;
      const name = g ? g.name!.trim() : byLine ? text.trim() : undefined;
      messages.push({ ...(day ? { day } : {}), time, ...(name ? { name } : {}), text: b && byLine ? [] : [text] });
    } else if (messages.length) messages.at(-1)!.text.push(r);
    else if (r.trim()) before.push({ text: r.trim() });
  }
  const days = daysRead(messages.flatMap((m) => (m.day ? [m.day] : [])));
  return [...before, ...conversation(messages.map((m) => (m.day ? { ...m, day: days.get(m.day) ?? m.day } : m)))];
}

type Fields = { [name: string]: unknown };
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
/** What the records of a messenger's export call when a message was sent, who sent it, and what it says. */
const SENT = ['ts', 'timestamp', 'date', 'time', 'datetime', 'sent_at', 'sentAt', 'created_at', 'createdAt'];
const SENDER = ['from', 'author', 'sender', 'user', 'username', 'user_name', 'name'];
const CALLED = ['nickname', 'displayName', 'display_name', 'real_name', 'name', 'username'];
const SAYS = ['text', 'content', 'message', 'body'];

/** What a message says: a text, or a text in pieces, those with a link or a name in it apart ({"type": "link", "text": …}). */
const wordsOf = (v: unknown): string | undefined =>
  typeof v === 'string'
    ? v
    : Array.isArray(v) && v.every((x) => typeof x === 'string' || (isFields(x) && typeof x.text === 'string'))
      ? v.map((x) => (typeof x === 'string' ? x : ((x as Fields).text as string))).join('')
      : undefined;
const nameOf = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() && v.length <= 80
    ? v.trim()
    : isFields(v)
      ? CALLED.map((k) => v[k]).find((x): x is string => typeof x === 'string' && !!x.trim())
      : undefined;

/** The day and the time of a moment: as written with its own clock, or, counted in seconds, by the clock of the installation. */
function momentOf(v: unknown): { day: string; time: string } | undefined {
  const written = typeof v === 'string' ? /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(v) : null;
  if (written) return { day: written[1]!, time: written[2]! };
  const n = typeof v === 'number' || (typeof v === 'string' && /^\d{9,13}(?:\.\d+)?$/.test(v)) ? Number(v) : Number.NaN;
  const at = new Date(n > 1e11 ? n : n * 1000);
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1990 || at.getUTCFullYear() > 2100) return undefined;
  return {
    day: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
  };
}

/** The messages of a list of records that is a conversation; undefined for any other list. */
export function messagesOf(records: readonly unknown[]): Message[] | undefined {
  if (records.length < LEAST || !records.every(isFields)) return undefined;
  const messages: Message[] = [];
  for (const r of records) {
    const when = SENT.map((k) => momentOf(r[k])).find(Boolean);
    const name = SENDER.map((k) => nameOf(r[k])).find(Boolean);
    const text = SAYS.map((k) => wordsOf(r[k])).find((t) => t !== undefined);
    if (!when || !name || text === undefined) continue;
    messages.push({ ...when, name, text: text.split('\n'), ...(r.reply === true ? { reply: true } : {}) });
  }
  // The rest are what the messenger tells of itself: who joined, what was pinned.
  const people = new Set(messages.map((m) => m.name)).size;
  return messages.length >= Math.max(LEAST, records.length * 0.5) && people < messages.length * 0.7
    ? messages.filter((m) => m.text.some((t) => t.trim()))
    : undefined;
}
