/**
 * The names of a query as its sources write them, where that is in the letters of another script.
 *
 * "헬리오스의 작년 매출은?" asks about a company the one report on it calls "Helios", and "지알엑스" is "GRX" there. A passage is
 * indexed with the names it writes, each under how it sounds (search/sounds.ts), and a query looks its own words up by
 * theirs: what it finds is another name of the same thing, and the query is searched under that as well.
 *
 * A name is a word its source writes with a capital letter and nowhere without one; and of the words in Hangul, those that
 * are a foreign word written by its sound, and abbreviations spelled out ("지알엑스상사").
 */
import type { Viewer } from '../auth/acl.ts';
import { normName } from '../util/text.ts';
import { aclFilters } from './acl-filter.ts';
import { os } from './os.ts';
import { INDEX } from './schema.ts';
import {
  lettersFirst,
  lettersOf,
  type Sound,
  soundAlike,
  soundOfHangul,
  soundsOfLatin,
  spelledAlike,
  tellsEnough,
  writtenBySound,
} from './sounds.ts';

/** Names kept of one passage, at the most. */
const MOST = 200;
const LATIN = /(?<![\p{L}\p{N}])[A-Za-z]*[A-Z][A-Za-z]*(?:[ -][A-Z][A-Za-z]+)?(?![\p{L}])/gu;
const LOWER = /(?<![\p{L}\p{N}])[a-z]{3,}(?![\p{L}\p{N}])/gu;
const HANGUL = /\p{Script=Hangul}{2,}/gu;
/** A word of capitals only that is said letter by letter. */
const ABBREVIATION = /^[A-Z]{2,6}$/;
const PARTICLE =
  /(?:에서는|에서의|에서|에게|에는|에도|으로|이랑|하고|까지|부터|보다|처럼|이나|의|에|은|는|이|가|을|를|과|와|랑|도|로|만)$/;

/** The words a source writes in small letters: what it also writes with a capital is a word at the head of a line, and no name. */
export function ordinaryWords(texts: string[]): Set<string> {
  const out = new Set<string>();
  for (const text of texts) for (const [w] of text.matchAll(LOWER)) out.add(w);
  return out;
}

/** The names a passage writes, each after how it sounds: "LS|Helios", "=GRX|GRX". Pure. */
export function heardIn(text: string, ordinary: Set<string>): string[] {
  const out = new Set<string>();
  for (const [found] of text.matchAll(LATIN)) {
    const words = found.split(/[ -]/);
    if (words.length > 1 && words.some((w) => !ordinary.has(w.toLowerCase())))
      for (const s of soundsOfLatin(found)) if (tellsEnough(s)) out.add(`${s.key}|${found}`);
    for (const w of words) {
      if (w.length < 2 || ordinary.has(w.toLowerCase())) continue;
      if (ABBREVIATION.test(w)) out.add(`=${w}|${w}`);
      for (const s of soundsOfLatin(w)) if (tellsEnough(s)) out.add(`${s.key}|${w}`);
    }
  }
  for (const [found] of text.matchAll(HANGUL)) {
    const word = found.length > 3 ? found.replace(PARTICLE, '') : found;
    for (const { letters, said } of lettersFirst(word)) out.add(`=${letters}|${said}`);
    const sound = soundOfHangul(word);
    if (sound && tellsEnough(sound) && writtenBySound(word, sound)) out.add(`${sound.key}|${word}`);
  }
  return [...out].slice(0, MOST);
}

/** A word of a query that may be a name, and how it sounds. */
interface Asked {
  /** As it stands in the query, its particle aside. */
  said: string;
  keys: string[];
  /** How alike a name of the wiki sounds; 0 where it is another. */
  like: (name: string) => number;
}

/** The words of a query looked up, at the most. */
const ASKED_MOST = 12;

/** The words of a query that may be written in other letters somewhere. Pure. */
export function askedNames(text: string): Asked[] {
  const out: Asked[] = [];
  for (const [found] of text.matchAll(HANGUL)) {
    const bare = found.replace(PARTICLE, '');
    for (const said of new Set([found, bare])) {
      if (said.length < 2) continue;
      for (const spelled of lettersFirst(said))
        out.push({
          said: spelled.said,
          keys: [`=${spelled.letters}`],
          like: (n) => Number(n === spelled.letters),
        });
      const sound = soundOfHangul(said);
      if (!sound || !tellsEnough(sound) || !writtenBySound(said, sound)) continue;
      out.push({ said, keys: [sound.key], like: (n) => likeHangul(sound, said, n) });
    }
  }
  for (const [found] of text.matchAll(/(?<![A-Za-z])[A-Za-z]{2,}(?![A-Za-z])/g)) {
    const letters = found.toUpperCase();
    if (found.length <= 6)
      out.push({ said: found, keys: [`=${letters}`], like: (n) => Number(lettersOf(n) === letters) });
    const sounds = soundsOfLatin(found).filter(tellsEnough);
    if (sounds.length)
      out.push({
        said: found,
        keys: sounds.map((s) => s.key),
        like: (n) => {
          const other = soundOfHangul(n);
          return other ? Math.max(...sounds.map((s) => soundAlike(other, s))) : 0;
        },
      });
  }
  return out.slice(0, ASKED_MOST);
}

function likeHangul(sound: Sound, said: string, name: string): number {
  const other = soundOfHangul(name);
  // The same script: another spelling of it, where it is one.
  if (other) return name !== said && spelledAlike(sound, other) ? 1 : 0;
  return Math.max(0, ...soundsOfLatin(name).map((s) => soundAlike(sound, s)));
}

/** A word that stands in the wiki this many times as often as its other name is what the wiki calls the thing. */
const MUCH_MORE = 5;
/** Names read back, and names of a query searched otherwise. */
const NAMES_READ = 300;
const OTHERS_MOST = 3;

/** What a query names, under the names the reader's sources write it by in other letters. */
export async function heardNames(text: string, viewer: Viewer): Promise<Array<{ said: string; as: string }>> {
  const asked = askedNames(text);
  if (asked.length === 0) return [];
  const keys = [...new Set(asked.flatMap((a) => a.keys))];
  const res = await os<{ aggregations?: { names?: { buckets: Array<{ key: string; doc_count: number }> } } }>(
    'POST',
    `/${INDEX.passages}/_search`,
    {
      size: 0,
      query: {
        bool: {
          filter: [...aclFilters(viewer), { bool: { should: keys.map((k) => ({ prefix: { heard: `${k}|` } })) } }],
        },
      },
      aggs: { names: { terms: { field: 'heard', include: `(${keys.join('|')})\\|.*`, size: NAMES_READ } } },
    },
  );
  return namesOf(
    asked,
    (res.aggregations?.names?.buckets ?? []).map((b) => ({
      name: b.key.slice(b.key.indexOf('|') + 1),
      count: b.doc_count,
    })),
  );
}

/**
 * The one other name of each word of a query, among the names that sound like any of them, with how many passages write
 * each. Of a word with its particle and without, and of an abbreviation and its beginning, the one with the nearest name
 * is taken, then the longest. Pure.
 */
export function namesOf(
  asked: Asked[],
  names: Array<{ name: string; count: number }>,
): Array<{ said: string; as: string }> {
  const found = asked.flatMap((a) => {
    const own = names.filter((n) => normName(n.name) === normName(a.said)).reduce((n, x) => n + x.count, 0);
    const best = names
      .map((n) => ({ ...n, like: normName(n.name) === normName(a.said) ? 0 : a.like(n.name) }))
      .filter((n) => n.like > 0 && n.count * MUCH_MORE >= own)
      .sort((x, y) => y.like - x.like || y.count - x.count)[0];
    return best ? [{ said: a.said, as: best.name, like: best.like }] : [];
  });
  const out: Array<{ said: string; as: string }> = [];
  for (const { said, as } of found.sort((x, y) => y.like - x.like || y.said.length - x.said.length))
    if (out.length < OTHERS_MOST && !out.some((o) => o.said.includes(said) || said.includes(o.said)))
      out.push({ said, as });
  return out;
}

/** The text with each of those words written as its other name. Pure. */
export const underOtherNames = (text: string, heard: Array<{ said: string; as: string }>): string =>
  heard.reduce((t, h) => t.replace(h.said, () => h.as), text);
