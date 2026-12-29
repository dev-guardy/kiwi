/**
 * What a post is called in the unit it is held in (people/).
 *
 * "Payroll Manager" of Payroll, "Head of Sales" of Sales, "HR Director" of Human Resources, "영업팀장" of 영업팀: a list that has a
 * column for the unit names it in the post all the same. Whoever is asked for as "the manager of payroll" is then somebody
 * whose post is written nowhere as "manager". So a post is known by what is left of it too, once its unit's own name is
 * taken out; and posts that say one thing of many units are seen to be one post ("Manager"), as heads of units mostly are.
 */
import { begins, initials, joins, plain, shortOf, wordsOf } from './short.ts';
import { over, type Unit } from './units.ts';

/** From here on a short form is one of this very name. */
const SHORT = 0.9;

export interface Written {
  /** Every post there is, as it is written, by its plain name. */
  posts: ReadonlyMap<string, string>;
  /** The words a name is made of. */
  parts: ReadonlyMap<string, string[]>;
  /** Whether a word only holds others together: "of", "the". */
  joins: (word: string) => boolean;
}

interface Held {
  post: string | null;
  unit: Unit | null;
  document_id: string;
}
/** Written as nothing but first letters: "VP", "C. J."; one letter, only with its full stop. */
const LETTERS = /^(?:\p{Lu}\.|\p{Lu}(?:\.?\s?\p{Lu})+\.?)$/u;
/**
 * A post as most have it written who hold it in the same unit: "JUSTICE" and "J." of a court are its "Justice", and the
 * "VP" of a unit is its one "Vice President". Of a single letter no more is known than what its own source says beside it.
 */
export function asHeld(all: readonly Held[]): (one: Held) => string | null {
  const writings = new Map<string, Map<string, number>>();
  const kept = new Map<string, Set<string>>();
  for (const { post, unit, document_id } of all) {
    if (!post) continue;
    const at = unit?.key ?? '';
    const by = writings.get(`${at}|${plain(post)}`) ?? new Map<string, number>();
    writings.set(`${at}|${plain(post)}`, by.set(post, (by.get(post) ?? 0) + 1));
    for (const where of [at, `${at}|${document_id}`])
      kept.set(where, (kept.get(where) ?? new Set<string>()).add(plain(post)));
  }
  const usual = (at: string, post: string) =>
    [...writings.get(`${at}|${post}`)!].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  return ({ post, unit, document_id }) => {
    if (!post) return post;
    const at = unit?.key ?? '';
    if (!LETTERS.test(post)) return usual(at, plain(post));
    const letter = plain(post).length === 1;
    const full = [...(kept.get(letter ? `${at}|${document_id}` : at) ?? [])]
      .map((p) => usual(at, p))
      .filter((p) => {
        const words = wordsOf(p).filter((w) => !joins(w));
        return letter
          ? words.length === 1 && plain(p).length > 1 && plain(p)[0] === plain(post)
          : initials(post, words);
      });
    return full.length === 1 ? full[0]! : usual(at, plain(post));
  };
}

/** A post without the name of its unit, or of one that lies in; as it is where it names none. */
export function bareOf(post: string, unit: Unit | null, written: Written): string {
  const names = [...over(unit)].flatMap((u) => [...u.names.keys()]);
  const words = wordsOf(post);
  return (words.length > 1 ? without(words, names, written) : behind(post, names, written)) ?? post;
}

/** Whether a post tells of which unit it is: "Payroll Manager" of Payroll, "Secretary of Commerce" of the Department of Commerce. */
export function tellsOf(post: string, unit: Unit | null, written: Written): boolean {
  if (bareOf(post, unit, written) !== post) return true;
  const own = new Set([...over(unit)].flatMap((u) => [...u.names.keys()]).flatMap((n) => wordsOf(n).map(plain)));
  return wordsOf(post).some((w) => !joins(w) && own.has(plain(w)));
}

/** "Head of Sales", "Director, People Operations": the longest run of words that is a unit's name, with what ties it to the rest. */
function without(words: readonly string[], names: readonly string[], { parts, joins }: Written): string | null {
  const isName = (run: string) =>
    names.some((n) => {
      const own = parts.get(n) ?? [];
      return plain(n) === plain(run) || shortOf(run, own) >= SHORT || begins(run, own);
    });
  for (let n = words.length - 1; n > 0; n--)
    for (let from = 0; from + n <= words.length; from++) {
      if (!isName(words.slice(from, from + n).join(''))) continue;
      const before = words.slice(0, from);
      const after = words.slice(from + n);
      while (before.length && joins(before.at(-1)!)) before.pop();
      while (after.length && joins(after[0]!)) after.shift();
      const left = [...before, ...after];
      if (left.length) return left.join(' ');
    }
  return null;
}

/** "영업팀장" of 영업팀 is a 팀장: what stands behind the unit's name, with as much of its end as makes a post there is. */
function behind(post: string, names: readonly string[], { posts, parts }: Written): string | null {
  const whole = plain(post);
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const unit = plain(name);
    const rest = whole.slice(unit.length);
    if (!unit || !rest || !whole.startsWith(unit)) continue;
    for (let n = unit.length - 1; n >= 0; n--) {
      const known = posts.get(unit.slice(unit.length - n) + rest);
      if (known) return known;
    }
    // Written nowhere by itself: one syllable is no post, and what the unit is belongs to it (팀 + 장).
    const kind = parts.get(name)?.at(-1) ?? '';
    if (rest.length > 1) return rest;
    if (plain(kind) !== unit) return plain(kind) + rest;
  }
  return null;
}
