/**
 * Whether one name is short for another (people/).
 *
 * Nobody in a company says "People Operations" or "인사총무팀" where "POps" and "인총팀" will do. No list of such names is
 * complete, and every organisation has its own; but they are made in one way, in Korean and in English: the beginnings of
 * the words a name is made of, in their order, some of them left out. 인|총|팀 of 인사·총무·팀, 정|처|기 of 정보·처리·기사,
 * P|Ops of People·Operations. The words inside a Korean name are the analyzer's to tell (parts.ts). Pure.
 */
import { MIDDLE_DOTS } from '../util/text.ts';

/**
 * A name as it is compared: letters and figures in small letters, nothing between them. The same few thousand names are
 * held against each other a million times over while a directory is put together, so what each comes to is kept.
 */
export function plain(s: string): string {
  const had = known.get(s);
  if (had !== undefined) return had;
  const made = s
    .normalize('NFKC')
    .replace(MIDDLE_DOTS, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();
  if (s.length > KEPT_CHARS) return made;
  if (known.size >= KEPT_MOST) known.clear();
  known.set(s, made);
  return made;
}
const known = new Map<string, string>();
const KEPT_MOST = 100_000;
/** More than this is a sentence, and no name. */
const KEPT_CHARS = 100;

/** The parts of a name as they are compared, all of them together, and the letters they begin with. */
interface Taken {
  parts: readonly string[];
  whole: string;
  begin: string;
}
const taken = new WeakMap<readonly string[], Taken>();
/** Every word of a question is held against every name there is: what its parts come to is kept with them. */
function take(parts: readonly string[]): Taken {
  const had = taken.get(parts);
  if (had) return had;
  const all = parts.map(plain).filter(Boolean);
  const made = { parts: all, whole: all.join(''), begin: all.map((p) => p[0]).join('') };
  taken.set(parts, made);
  return made;
}
/** The letters the parts of a name begin with: what is short for it, or a piece of it, begins with one of them. */
export const beginnings = (parts: readonly string[]): string => take(parts).begin;

const NUMBER = /^\d+$/;
const LATIN = /^[a-z]+$/;
/** A name before a number that says only that it is a number: "제1공장", "No. 1". */
const ORDINAL = /^(?:제|no)$/i;

/** What leaving a part out costs: the first most, the last least (팀, 부, 학교 are mostly dropped). */
const FIRST = 0.2;
const MIDDLE = 0.1;
const LAST = 0.05;
const OTHER_NUMBER = 0.45;
/** Under this a short form says too little of the name. */
const LEAST = 0.5;

/**
 * How well `said` is a short form of a name made of `parts`: from 0 (it is none) to just under 1. Every letter of it
 * begins a part or goes on from there; a number is said whole; at least two parts are touched.
 */
export function shortOf(said: string, parts: readonly string[]): number {
  const a = plain(said);
  const { parts: p, whole, begin } = take(parts);
  if (a.length < 2 || p.length < 2 || a.length >= whole.length || !begin.includes(a[0]!)) return 0;
  let best = 0;
  const walk = (i: number, j: number, cost: number, used: number) => {
    if (1 - cost <= best) return;
    if (j === a.length) {
      // What is left of the name is left out.
      const rest = p.length - i;
      const all = cost + (rest > 0 ? LAST + (rest - 1) * MIDDLE : 0);
      if (used >= 2 && 1 - all > best) best = 1 - all;
      return;
    }
    if (i === p.length) return;
    const part = p[i]!;
    if (NUMBER.test(part)) {
      if (a.startsWith(part, j) && !/\d/.test(a[j + part.length] ?? '')) walk(i + 1, j + part.length, cost, used + 1);
      // Another number is another unit: one that is left out is no small matter.
      walk(i + 1, j, cost + OTHER_NUMBER, used);
      return;
    }
    let n = 0;
    while (n < part.length && a[j + n] === part[n]) n++;
    for (let k = n; k >= 1; k--) {
      walk(i + 1, j + k, cost, used + 1);
      // "Ops" of Operations, "Comms" of Communications.
      if (k > 1 && a[j + k] === 's' && LATIN.test(part)) walk(i + 1, j + k + 1, cost, used + 1);
    }
    walk(i + 1, j, cost + (ORDINAL.test(part) ? 0 : i === 0 ? FIRST : i === p.length - 1 ? LAST : MIDDLE), used);
  };
  walk(0, 0, 0, 0);
  // One letter of a long name could be the beginning of anything.
  return best >= LEAST ? Math.min(0.95, best) : 0;
}

/** Whether what is said is the first letters of all the words of a name: "IT" of Information Technology, "R&D" of Research and Development. */
export function initials(said: string, parts: readonly string[]): boolean {
  const a = plain(said);
  if (a.length < 2 || !LATIN.test(a)) return false;
  const p = parts.filter((x) => !joins(x)).map(plain);
  return p.length === a.length && p.every((x, i) => x.length > 1 && x[0] === a[i]);
}

/** Whether a name begins with what is said, up to the end of one of its parts ("정보보안" of 정보보안팀, "Platform" of Platform Engineering). */
export function begins(said: string, parts: readonly string[]): boolean {
  const a = plain(said);
  const { parts: all, whole } = take(parts);
  if (a.length < 2 || !whole.startsWith(a)) return false;
  let sum = 0;
  for (const p of all) {
    sum += p.length;
    if (sum >= a.length) break;
  }
  return sum === a.length;
}

/** Whether a name has what is said among its parts, in one piece ("서비스" of 현장서비스팀, "16기" of 공채 16기). */
export function holds(said: string, parts: readonly string[]): boolean {
  const a = plain(said);
  const { parts: p, whole } = take(parts);
  if (a.length < 2 || !whole.includes(a)) return false;
  for (let i = 0; i < p.length; i++) {
    let sum = '';
    for (let k = i; k < p.length && sum.length < a.length; k++) {
      sum += p[k]!;
      if (sum === a) return true;
    }
  }
  return false;
}

/**
 * Whether a short form is made by cutting words short ("품관팀" of 품질관리팀), and not by leaving whole ones out ("정보팀" of
 * 정보보안팀): the one is a name of nothing else, the other may well be. A number tells one from the others all the same.
 */
export function cut(said: string, parts: readonly string[]): boolean {
  let rest = plain(said);
  if (/\d/.test(rest)) return true;
  for (const part of take(parts).parts) if (rest.startsWith(part)) rest = rest.slice(part.length);
  return rest.length > 0;
}

/** The words an English sentence is held together with. */
const ENGLISH = new Set(
  (
    'a an and any are as at be been by can could did do does every find for from get give has have he her him his how i in is it ' +
    'its let list look many may me much my need of on or our please she should show tell that the their them there they this ' +
    'to us was we were what when where which who whom whose why will with would you your'
  ).split(' '),
);
/** Whether a word only holds others together: the "of" of "Head of Sales", the "및" of "본사 및 지사". */
export const joins = (word: string): boolean => ENGLISH.has(word.toLowerCase()) || KOREAN.has(word);
const KOREAN = new Set(['및', '또는', '혹은', '겸']);

/** What is typed, word by word, without what stands around the words. */
export const wordsOf = (query: string): string[] =>
  query
    .normalize('NFKC')
    // An apostrophe between letters is of the word: "O'Brien", "who's".
    .split(/[\s,;:?!()[\]{}"“”‘<>|]+|(?<![a-z])['’]|['’](?![a-z])/i)
    .map((w) => w.replace(/^[-./·]+|[-./·]+$/g, ''))
    .filter(Boolean);
