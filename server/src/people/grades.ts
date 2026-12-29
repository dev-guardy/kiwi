/**
 * Which grade is above which, for "부장급 이상" and "anybody senior to a manager": no list says it in so many words.
 *
 * The lists show it. A unit's people are written from the top down, and whoever heads a unit is seldom above whoever heads
 * the one over it (strength.ts). A wiki whose lists are sorted by name shows little that way, so a model that knows what grades are called puts them right, once for
 * each set of grades, with that order before it. It says besides what several of them are called together ("임원", "junior
 * staff"), which no list does either.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { asked, prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { readAnew } from './find.ts';
import { plain } from './short.ts';
import type { Known } from './store.ts';
import { inOrder, matches, strongest } from './strength.ts';
import type { Unit } from './units.ts';
import { headOf, rowOf } from './view.ts';

/** Grades put in order by a model: a wiki of more has something else in that column. */
const GRADES_MOST = 120;
const HELD_MS = 24 * 60 * 60_000;
const settled = new TtlCache<Promise<Ladder>>(HELD_MS, 200);

/** The order the lists themselves show. */
function shown(k: Known): string[] {
  const name = new Map<string, string>();
  const { won, over: beats } = matches();
  const over = (a: string | null | undefined, b: string | null | undefined, much: number) => {
    if (a && b) beats(name.get(plain(a)) ?? a, name.get(plain(b)) ?? b, much);
  };
  const lists = new Map<string, string[]>();
  for (const { kind, document_id, said } of k.rows) {
    if (kind !== 'seat' || !('rank' in said) || !said.person || !said.rank) continue;
    if (!name.has(plain(said.rank))) name.set(plain(said.rank), said.rank);
    if (!said.listed) continue;
    const at = `${document_id}\n${said.units.join('>')}`;
    lists.set(at, [...(lists.get(at) ?? []), said.rank]);
  }
  for (const list of lists.values()) inOrder(list, over);
  const rankIn = (u: Unit) => {
    const head = headOf(k, u);
    return head && rowOf(k, head, u).rank;
  };
  for (const u of k.directory.members.keys())
    for (let up = u.parent; up; up = up.parent) {
      const above = rankIn(up);
      if (above) {
        over(above, rankIn(u), 1);
        break;
      }
    }
  return strongest([...name.values()], won);
}

/** The grades as a model has them: in order, and what several of them are called together. */
interface Ladder {
  order: string[];
  classes: Class[];
}
export interface Class {
  words: string[];
  grades: string[];
}
const Reply = z.object({
  ladders: z
    .array(z.object({ name: z.string(), grades: z.array(z.string()) }))
    .nullish()
    .transform((l) => l ?? []),
  order: z.array(z.string()),
  classes: z
    .array(z.object({ words: z.array(z.string()), grades: z.array(z.string()) }))
    .nullish()
    .transform((l) => l ?? []),
});

/** The grades of a directory, the highest first; as its lists show them until a model has put them right. */
export const gradesOf = (k: Known): string[] => ladders.get(k)?.order ?? [];
export const classesOf = (k: Known): Class[] => ladders.get(k)?.classes ?? [];
const ladders = new WeakMap<Known, Ladder>();
/** Those whose grades a model has put right. */
const learnt = new WeakSet<Known>();

/** Learns the grades of a directory. What only the model knows comes a moment later, and nobody is kept waiting for it. */
export async function learnGrades(k: Known): Promise<void> {
  if (learnt.has(k)) return;
  const order = shown(k);
  ladders.set(k, { order, classes: [] });
  if (order.length < 2 || order.length > GRADES_MOST || !config.llm.baseUrl || !config.llm.model) return;
  const key = [...order].sort().join('\n');
  let asking = settled.get(key);
  if (!asking) {
    asking = putRight(order);
    settled.set(key, asking);
  }
  try {
    const ladder = await asking;
    ladders.set(k, ladder);
    learnt.add(k);
    const { classes } = k.directory.words;
    const calls = (word: string, grades: readonly string[]) => {
      const taken = { grades: new Set(grades.map(plain)), wide: grades.length * 2 > ladder.order.length };
      for (const w of [word, ...asked.level(word)]) classes.set(plain(w), taken);
    };
    for (const g of ladder.order) calls(g, [g]);
    for (const { words, grades } of ladder.classes) for (const w of words) calls(w, grades);
    readAnew(k.directory);
  } catch (e) {
    settled.delete(key);
    log.warn('the grades of the directory could not be put in order', { error: errorMessage(e) });
  }
}

/**
 * Asked this often, and what two of the answers have is taken: a slip is seldom made twice (Wang et al.,
 * "Self-consistency", 2022), and a word for a few grades out of many is in no more than half of them.
 */
const ASKED = 5;
const AGREED = 2;

async function putRight(grades: readonly string[]): Promise<Ladder> {
  const t = prompts.people.grades;
  const ask = () =>
    chatJson(
      { purpose: 'search.table', system: t.system, user: t.user(grades), maxTokens: 3000, temperature: 0.3 },
      Reply,
    );
  const asked = await Promise.allSettled(Array.from({ length: ASKED }, ask));
  const said = asked.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!said.length) throw (asked[0] as PromiseRejectedResult).reason;
  return agreed(grades, said);
}

/** What several answers have in common: each grade where it stands on the average, and each word with the grades most of those that have it give it. */
export function agreed(grades: readonly string[], said: ReadonlyArray<z.output<typeof Reply>>): Ladder {
  const known = new Map(grades.map((g) => [plain(g), g]));
  const written = (list: readonly string[]) => [...new Set(list.flatMap((g) => known.get(plain(g)) ?? []))];
  const orders = said.map((x) => {
    // Each as it is written, once; one it left out stays behind the one it stood behind.
    const order = written(x.order);
    for (const g of grades)
      if (!order.includes(g)) {
        const before = grades.slice(0, grades.indexOf(g)).findLast((y) => order.includes(y));
        order.splice(before ? order.indexOf(before) + 1 : 0, 0, g);
      }
    return order;
  });
  const place = (g: string) => orders.reduce((n, o) => n + o.indexOf(g), 0);
  const order = [...grades].sort((a, b) => place(a) - place(b));
  const votes = new Map<string, { word: string; held: string[][] }>();
  // One class goes by a word in one answer and by another in the next: the grades it takes in are what they agree on.
  const alike = new Map<string, number>();
  const setOf = (held: Iterable<string>) => [...held].sort().join('\n');
  for (const { ladders, classes } of said) {
    const mine = new Map<string, { word: string; grades: Set<string> }>();
    for (const { words, grades: held } of [...classes, ...ladders.map((l) => ({ words: [l.name], grades: l.grades }))])
      for (const word of words.map((w) => w.trim())) {
        const key = plain(word);
        // What is called by a grade is that grade, or what is said of it ("부장급 이상"): the finder reads it so.
        if (key.length < 2 || [...known.keys()].some((g) => key.startsWith(g))) continue;
        const had = mine.get(key) ?? { word, grades: new Set() };
        for (const g of written(held)) had.grades.add(g);
        mine.set(key, had);
      }
    for (const set of new Set([...mine.values()].map((x) => setOf(x.grades))))
      alike.set(set, (alike.get(set) ?? 0) + 1);
    for (const [key, { word, grades: held }] of mine) {
      const vote = votes.get(key) ?? { word, held: [] };
      vote.held.push(order.filter((g) => held.has(g)));
      votes.set(key, vote);
    }
  }
  const enough = Math.min(AGREED, said.length);
  const classes = new Map<string, Class>();
  for (const { word, held: said } of votes.values()) {
    const held = central(said);
    const n = said.length;
    // The word is one where enough of them have it, or have its grades by another.
    if (n < enough && (alike.get(setOf(held)) ?? 0) < enough) continue;
    // What takes in all of them picks nobody out.
    if (!held.length || held.length === order.length) continue;
    const at = held.join('\n');
    classes.set(at, { words: [...(classes.get(at)?.words ?? []), word], grades: held });
  }
  return { order, classes: [...classes.values()] };
}

/** Of the sets several answers give a word, the one the others are nearest to (by what two have in common of all in either); of two as near, the smaller. */
function central(sets: readonly string[][]): string[] {
  const near = (a: readonly string[], b: readonly string[]) => {
    const both = a.filter((g) => b.includes(g)).length;
    return both / Math.max(1, a.length + b.length - both);
  };
  const all = sets.map((s) => ({ s, n: sets.reduce((n, x) => n + near(s, x), 0) }));
  return all.sort((a, b) => b.n - a.n || a.s.length - b.s.length)[0]?.s ?? [];
}
