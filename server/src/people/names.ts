/**
 * Which names can be one person's (people/).
 *
 * "Yuki F. Patel" of the staff records is "Yuki Patel" on the phone list, Katherine is Kate, and a rota has "R. Smith". So
 * names are compared part by part, as the parts of a name are laid down in Unicode's CLDR (given, second given, surname),
 * and by levels, as record linkage does: written the same, a second name left out, another form of the same name, a mere
 * initial, the family's name alone. How much each level is worth against the chance of another person is counted elsewhere
 * (identity.ts). That Bill is William is in no rule: a list of people that says so is believed for its own, and for the
 * rest a model was asked once for each name (forms.ts). Pure.
 */

import { HANGUL } from '../util/text.ts';
import { plain } from './short.ts';

export type Alike = 'same' | 'middle' | 'form' | 'initial' | 'family';
/** Other forms each given name has, by the name as `folded` has it. */
export type Forms = ReadonlyMap<string, readonly string[]>;

const LATIN_MARKS = /(?<=\p{Script=Latin})\p{M}+/gu;
/** A name as it is compared: José as Jose, and nothing between the letters. */
export const folded = (name: string): string => plain(name.normalize('NFD').replace(LATIN_MARKS, '').normalize('NFC'));

interface Name {
  whole: string;
  family: string;
  /** One's own names in their order, each a word or an initial; none where the family's name stands alone. */
  given: string[];
}
/** The words of a name; one in Hangul or Chinese characters is one word, however it is spaced. */
const wordsIn = (written: string): string[] =>
  /^[\p{Script=Hangul}\p{Script=Han}\s]+$/u.test(written)
    ? [written.replace(/\s+/g, '')]
    : written
        .trim()
        .split(/(?<=\.)(?=\p{L})|\s+/u)
        .filter((w) => /\p{L}/u.test(w));
/** A name spread letter by letter over its line ("홍 길 동") as it is written anywhere else; one in words ("마이클 잭슨") stays. */
export function unspread(name: string): string {
  const words = name.trim().split(/\s+/);
  return words.every((w) => /^[\p{Script=Hangul}\p{Script=Han}]$/u.test(w)) ? words.join('') : name;
}
const spaced = (written: string) => wordsIn(written).length > 1;
/**
 * Where the family's name begins among the words: at the last, or at the small ones before it ("Saar van der Berg"); at
 * the first where all before the last are small ("van der Berg"), and not only typed so ("kate weir").
 */
function familyAt(words: readonly string[]): number {
  let from = words.length - 1;
  while (from > 0 && /^\p{Ll}/u.test(words[from - 1]!)) from--;
  return from || (/^\p{Ll}/u.test(words.at(-1)!) ? 1 : 0);
}
const SYLLABLES = /^[\p{Script=Hangul}\p{Script=Han}]/u;
/** A name taken apart. One in syllables has the family's first; elsewhere a word by itself is the family's: "Weir" in the minutes. */
function read(written: string): Name {
  const words = wordsIn(written);
  const whole = folded(written);
  if (words.length < 2)
    return SYLLABLES.test(whole)
      ? { whole, family: whole.slice(0, 1), given: [whole.slice(1)] }
      : { whole, family: whole, given: [] };
  const from = familyAt(words);
  return { whole, family: folded(words.slice(from).join('')), given: words.slice(0, from).map(folded) };
}

export interface Like {
  name: string;
  as: Alike;
}
export interface Names {
  /** Those of the names given that can be one person's, however far round about: one mark for all of them. */
  group(written: string): string;
  /** How two names are alike; null where they are two people's. */
  alike(a: string, b: string): Alike | null;
  /** The names given that can be this one's, the most alike first. */
  like(written: string): Like[];
  /**
   * Those somebody may mean who types so: two words and more as `like` has them, the family's name first or last, and none
   * of them left over; one word, whoever goes by a form of it ("Kate" of Katherine).
   */
  meant(typed: string): Like[];
  /** Of everybody, how many have the family's name, and one's own in any form that would do as well. */
  family(written: string): number;
  given(written: string, as: Alike): number;
}

/** One person as a source writes them, with the other names it says they go by, and how many times. */
export interface Called {
  name: string;
  also: readonly string[];
  /** One the same text has named before: nobody new. */
  again?: boolean;
}

/** The levels, the surest first. */
export const LEVELS: readonly Alike[] = ['same', 'middle', 'form', 'initial', 'family'];
/** Whether a name tells one's own: "Katherine Weir" does, "K. Weir" and "Weir" do not. */
export function inFull(name: string): boolean {
  const { whole, given } = read(name);
  return SYLLABLES.test(whole) || given.some((g) => g.length > 1);
}

export function namesOf(called: readonly Called[], forms: Forms = new Map()): Names {
  const cache = new Map<string, Name>();
  const of = (written: string): Name => {
    const had = cache.get(written) ?? read(written);
    cache.set(written, had);
    return had;
  };
  // What a source says somebody is called besides: another whole name ("Eugene Kim" of 김유진), or one's own ("Hal" of
  // Haruka Ito, which makes no Hal of the other Harukas).
  const said = new Set<string>();
  const say = (a: string, b: string) => {
    said.add(`${a} ${b}`);
    said.add(`${b} ${a}`);
  };
  const written = new Map<string, string>();
  const know = (name: string) => {
    if (!written.has(folded(name))) written.set(folded(name), name);
  };
  for (const { name, also } of called) {
    know(name);
    const { whole, family, given } = of(name);
    for (const a of also)
      if (!spaced(name) || (spaced(a) && of(a).family !== family)) say(whole, folded(a));
      else say(`${family}/${given[0]}`, `${family}/${spaced(a) ? of(a).given[0] : folded(a)}`);
  }

  const isForm = (a: string, b: string) => !!forms.get(a)?.includes(b) || !!forms.get(b)?.includes(a);
  // What each name can begin with: "R." is Robert's, and so it is Bob's.
  const begins = new Map<string, Set<string>>();
  const begin = (name: string, form: string) =>
    begins.set(name, (begins.get(name) ?? new Set([name[0]!])).add(form[0]!));
  for (const [name, all] of forms)
    for (const f of all) {
      begin(name, f);
      begin(f, name);
    }
  const initialOf = (a: string, b: string) => a[0] === b[0] || !!begins.get(b)?.has(a[0]!);
  const word = (a: string, b: string, family: string): Alike | null =>
    a === b
      ? 'same'
      : a.length === 1 || b.length === 1
        ? (a.length === 1 ? initialOf(a, b) : initialOf(b, a))
          ? 'initial'
          : null
        : isForm(a, b) || said.has(`${family}/${a} ${family}/${b}`)
          ? 'form'
          : null;
  /** One's own names: each of the fewer has its like among the more, in their order. */
  const own = (a: readonly string[], b: readonly string[], family: string): Alike | null => {
    const [few, many] = a.length <= b.length ? [a, b] : [b, a];
    const met: Alike[] = [];
    let at = 0;
    for (const x of few) {
      while (at < many.length && !word(x, many[at]!, family)) at++;
      if (at === many.length) return null;
      met.push(word(x, many[at++]!, family)!);
    }
    // "R. Smith" is anybody whose name begins so, and "Mara R. Smith" is not; beside a name in full an initial says no less
    // than it could.
    if (met.every((m) => m === 'initial')) return word(a[0]!, b[0]!, family) ? 'initial' : null;
    return met.includes('form') ? 'form' : few.length < many.length || met.includes('initial') ? 'middle' : 'same';
  };
  const known = new Map<string, Alike | null>();
  const alike = (x: string, y: string): Alike | null => {
    const [a, b] = [of(x), of(y)];
    if (a.whole === b.whole) return 'same';
    const key = a.whole < b.whole ? `${a.whole} ${b.whole}` : `${b.whole} ${a.whole}`;
    const had = known.get(key);
    if (had !== undefined) return had;
    const made = said.has(`${a.whole} ${b.whole}`)
      ? 'form'
      : a.family === b.family && !(a.given.length && b.given.length)
        ? 'family'
        : spaced(x) && spaced(y)
          ? told(a, b)
          : null;
    known.set(key, made);
    return made;
  };
  const told = (a: Name, b: Name): Alike | null => {
    if (a.family === b.family) return own(a.given, b.given, a.family);
    // The family's name first in one of them: "Kim Minjun", "Minjun Kim".
    const [x, y] = [[...a.given, a.family].sort(), [...b.given, b.family].sort()];
    return x.length === y.length && x.every((w, i) => w === y[i]) ? 'same' : null;
  };

  // Names that can be one person's lie in one group: compared only with those that have a word in common, as a family's
  // name or one's own, or that a source calls the same.
  const up = new Map<string, string>();
  const top = (k: string): string => {
    let x = k;
    while (up.has(x)) x = up.get(x)!;
    return x;
  };
  const join = (a: string, b: string) => {
    const [x, y] = [top(a), top(b)];
    if (x < y) up.set(y, x);
    else if (y < x) up.set(x, y);
  };
  const byFamily = new Map<string, string[]>();
  const orders = new Map<string, string>();
  for (const [whole, name] of written) {
    const { family, given } = of(name);
    if (!spaced(name) && given.length) continue;
    byFamily.set(family, [...(byFamily.get(family) ?? []), name]);
    const order = [...given, family].sort().join(' ');
    if (orders.has(order)) join(whole, orders.get(order)!);
    else orders.set(order, whole);
  }
  for (const all of byFamily.values())
    all.forEach((a, i) => {
      for (const b of all.slice(i + 1)) if (alike(a, b)) join(folded(a), folded(b));
    });
  for (const { name, also } of called)
    for (const a of also) if (!spaced(name) || spaced(a)) join(folded(name), folded(a));

  // How common the halves of a name are, over everybody named.
  const everybody = called.filter((c) => !c.again);
  const tally = (keyOf: (n: Name) => string) => {
    const n = new Map<string, number>();
    for (const { name } of everybody) n.set(keyOf(of(name)), (n.get(keyOf(of(name))) ?? 0) + 1);
    return n;
  };
  const [families, givens] = [tally((n) => n.family), tally((n) => n.given[0] ?? '')];
  const share = (n: number) => (n + 0.5) / (everybody.length + 1);
  const shares = new Map<string, number>();
  const like = (name: string): Like[] => {
    const { family, whole } = of(name);
    const all = new Set(byFamily.get(family));
    if (written.has(whole)) all.add(written.get(whole)!);
    return [...all]
      .flatMap((n) => {
        const as = alike(name, n);
        return as ? [{ name: n, as }] : [];
      })
      .sort((a, b) => LEVELS.indexOf(a.as) - LEVELS.indexOf(b.as));
  };
  const byOwn = new Map<string, string[]>();
  for (const all of byFamily.values())
    for (const name of all) for (const g of new Set(of(name).given)) byOwn.set(g, [...(byOwn.get(g) ?? []), name]);
  return {
    group: (name) => top(folded(name)),
    alike,
    like,
    meant(typed) {
      const words = wordsIn(typed);
      if (words.length < 2) {
        const w = folded(typed);
        if (w.length < 2) return [];
        return [...byOwn].flatMap(([own, all]) =>
          isForm(w, own) ? all.map((name) => ({ name, as: 'form' as const })) : [],
        );
      }
      const full = (name: string) => of(name).given.filter((g) => g.length > 1).length;
      const as = (name: string) => like(name).filter((l) => full(name) <= full(l.name));
      // "de Souza Maya": the family's name first, of one word or several.
      for (let from = 0; from < words.length; from++) {
        const all = as([...words.slice(from), ...words.slice(0, from)].join(' '));
        if (all.length) return all;
      }
      return [];
    },
    family: (name) => share(families.get(of(name).family) ?? 0),
    given(name, as) {
      const own = of(name).given[0];
      if (own === undefined || as === 'family') return 1;
      if (as === 'same' || as === 'middle') return share(givens.get(own) ?? 0);
      const key = `${as} ${own}`;
      const had = shares.get(key);
      if (had !== undefined) return had;
      const all = [...givens].reduce((n, [g, k]) => (g === own || word(g, own, '') === as ? n + k : n), 0);
      shares.set(key, share(all));
      return share(all);
    },
  };
}

/** One's own names of those written in words, as they are to be asked about: "Katherine" of "Katherine F. Weir". */
export function givenNames(names: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const name of names) if (spaced(name)) for (const g of read(name).given) if (/^\p{L}{2,}$/u.test(g)) out.add(g);
  return [...out];
}

/**
 * The people one cell names: "Kate Weir / Rob Smith" and "김하늘, 이바다" are two, and "Smith, Robert" is one. Several only
 * where each piece is a whole name by itself.
 */
export function namesIn(cell: string): string[] {
  const all = cell
    .split(/\s*(?:[,，;/·&\n]|\sand\s|\s및\s)\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  const whole = (x: string) => (HANGUL.test(x) ? /^\p{Script=Hangul}{3,4}$/u.test(x) : spaced(x) && !/\d/.test(x));
  return all.length > 1 && all.every(whole) ? all : [spoken(cell)];
}

/** "Smith, Robert" as it is said. */
export function spoken(name: string): string {
  const m = /^([^,，]+)[,，]\s*([^,，]+)$/.exec(name.trim());
  return m ? `${m[2]!.trim()} ${m[1]!.trim()}` : name;
}
