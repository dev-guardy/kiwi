/**
 * Which cases are about what a question asks after.
 *
 * "How many of the questions are about discipline?" was looked up as a word: every case whose field was called "Service
 * and discipline" counted, a sports meeting and a clerk's leave among them, and the suspended cashier whose question
 * never says the word did not. The year with the most came out wrong, with a figure nobody could check.
 *
 * So a word a query looks for is weighed: a case whose title or theme says it is one of them, and of the rest a model
 * says which are, from their titles and the place the word stands in. (A box is such a place, and no more: "Welfare
 * office-2231" is the number of a letter.) What it says is written into the cell the query looks into, so that the query
 * stands as it was written; it is kept a while, that the count and the list by year asked for next come to the same.
 * Where no answer comes, the words decide as before.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import type { KnownCase } from '../records/store.ts';
import { shortHash } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { soonest } from '../util/soonest.ts';
import { normName } from '../util/text.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { withinTime } from '../util/within-time.ts';

/** Subjects one question is weighed for: a query of more is a list of words, and is left to them. */
const SUBJECTS_MOST = 4;
/** Cases shown to a model at once, and how many are shown so many. Of more, those are that say the word somewhere. */
const CASES_AT_ONCE = 400;
const CASES_MOST = 2000;
/** What is shown of the sentence a word stands in, to either side. */
const BESIDE = 45;
const PLACES_SHOWN = 3;
const LATE_MS = 2500;
/** Somebody waits for the count. What comes later is there for the next who asks. */
const WAIT_MS = 6500;
/** How long the second look may take after the first is there. */
const OTHER_LOOK_MS = 1500;
const KEPT_MS = 30 * 60_000;

const kept = new TtlCache<ReadonlySet<string>>(KEPT_MS, 500);
/** For each word, the cases picked, each with the words of its line that name the matter. */
const Reply = z.object({
  about: z.array(z.tuple([z.coerce.number(), z.array(z.tuple([z.coerce.number(), z.string()]))])),
});
/** For each case the longer word, what that is to the word, what is the matter, and whether that is what the word means. */
const LongerReply = z.object({
  cases: z.array(z.tuple([z.coerce.number(), z.string(), z.string(), z.string(), z.boolean()])),
});
/** Titles with the word inside a longer one asked about at once, and how many times over. Of the rest the letters decide. */
const LONGER_AT_ONCE = 80;
const LONGER_ASKS = 4;

/** What the queries look for in the column of what a case is about, each once: 'lift' of "About" like '%lift%'. Pure. */
export function subjectsOf(queries: readonly string[], column: string): string[] {
  const looked = new RegExp(`"${column}"\\s*\\)?\\s+(?:not\\s+)?like\\s+(?:lower\\(\\s*)?'((?:[^']|'')*)'`, 'gi');
  const of = (pattern: string) =>
    pattern
      .replace(/''/g, "'")
      .replace(/^%+|%+$/g, '')
      .trim();
  return [...new Set(queries.flatMap((q) => [...q.matchAll(looked)].map((m) => of(m[1]!))))].filter(Boolean);
}

/**
 * A query with the words it looks for in one column kept together: `"Kind" = 'complaint' and "About" like '%lift%' or
 * "About" like '%elevator%'` takes every elevator of any kind, and what was meant is a complaint about either. Pure.
 */
export function eitherWord(query: string): string {
  const one = String.raw`((?:\w+\.)?"[^"]+")\s+like\s+'(?:[^']|'')*'`;
  const more = String.raw`(?:\s+or\s+\1\s+like\s+'(?:[^']|'')*')+`;
  return query.replace(new RegExp(`(?<!\\bnot\\s+)${one}${more}`, 'gi'), (words) => `(${words})`);
}

/** The columns that name a matter in a word or two, whose letters are looked through for it as if they were all there is. */
type Matters = { about: string; theme: string; area: string; title: string };

/**
 * A query with a word looked for in all a case says of its matter, where the model wrote it for the theme or the title
 * alone. Themes are words of their own: of seventeen complaints about noise twelve had "noise" in the theme, and five were
 * "a dog that barks". A title the question itself speaks of is looked through as it asks. Pure.
 */
export function lookedForAbout(query: string, question: string, { about, theme, area, title }: Matters): string {
  const names = [theme, area, ...(question.includes(title) ? [] : [title])];
  const looked = new RegExp(
    `"(?:${names.join('|')})"(\\s*\\))?(\\s+(?:not\\s+)?like\\s+(?:lower\\(\\s*)?'%(?:[^']|'')*%')`,
    'gi',
  );
  return query.replace(looked, (_, closed: string | undefined, like: string) => `"${about}"${closed ?? ''}${like}`);
}

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a text holds the words of a pattern, in their order, as the query would find them. */
const holds = (text: string | null | undefined, subject: string): boolean => {
  let at = 0;
  const hay = (text ?? '').toLowerCase();
  return subject
    .toLowerCase()
    .split('%')
    .every((part) => {
      const found = hay.indexOf(part, at);
      at = found + part.length;
      return found >= 0;
    });
};

/** What a case says of itself in so many words: a word that stands here is what it is about. */
const plainOf = (c: KnownCase): string[] =>
  [c.kind, ...c.also, c.title, c.theme, ...c.sources.flatMap((s) => [s.title, s.printed])].filter(
    (v): v is string => !!v,
  );

/** What may follow a word that is still that word: nothing, a particle or a plural and then nothing, or a verb made of it. */
const ENDS = /^(?:(?:[은는이가을를의에도로과와만]|에서|으로|e?s|['’]s)?(?![\p{L}\p{N}])|[하할한함해했되된될됨돼됐])/iu;

/**
 * Whether a text holds a word as a word. "Parking" is not what "a leak in the parkinglot" is about: a word inside a longer
 * one is asked about by itself, where the seventeen cases with 주차 in their title were ten about parking and six about
 * water in the 주차장. In Korean a longer word that ends in it is a kind of it (불법주차), but not after a number (2주차 is
 * the second week); in Latin letters it need not be ("rent" in "parent").
 */
function holdsWord(text: string, subject: string): boolean {
  if (subject.includes('%')) return holds(text, subject);
  const [hay, word] = [text.toLowerCase(), subject.toLowerCase()];
  const before = /^\p{Script=Latin}/u.test(word) ? /[\p{Script=Latin}\p{N}]$/u : /\p{N}$/u;
  for (let at = hay.indexOf(word); at >= 0; at = hay.indexOf(word, at + 1))
    if (ENDS.test(hay.slice(at + word.length)) && !before.test(hay.slice(0, at))) return true;
  return false;
}

/** Whether a word is only letters in the middle of others there: "ice" in "a noticed leak". Written in Latin letters. */
const isLettersOnly = (text: string, subject: string): boolean =>
  /^\p{Script=Latin}/u.test(subject) &&
  !new RegExp(`(?<!\\p{Script=Latin})${escaped(subject)}|${escaped(subject)}(?:e?s)?(?!\\p{Script=Latin})`, 'iu').test(
    text,
  );

/** An area named for two things: "Refunds and delivery" says of no case which of the two it is about. */
const OF_TWO = /[·ㆍ・,/&+]|[와과]\s|\s(?:및|and|or)\s/iu;

/** Whether an area is the word, or one thing that is a kind of it: "Staff parking" for "parking". */
const isKindOf = (area: string, subject: string): boolean =>
  normName(area) === normName(subject) ||
  (!OF_TWO.test(area) &&
    area.trim().toLowerCase().endsWith(subject.trim().toLowerCase()) &&
    holdsWord(area.trim(), subject.trim()));

const isPlainly = (c: KnownCase, subject: string): boolean =>
  plainOf(c).some((v) => holdsWord(v, subject)) ||
  (!!c.area && isKindOf(c.area, subject)) ||
  c.fields.some((f) => normName(f.value) === normName(subject));

/** Whether a case has the word in its title or theme only inside a longer one. */
const isWithin = (c: KnownCase, subject: string): boolean =>
  !subject.includes('%') && !isPlainly(c, subject) && [c.title, c.theme].some((v) => holds(v, subject));

/** The number of a letter: "Refunds-1234", "인사과-88(2024. 3. 2.)". The office named in it is not what the letter is about. */
const LETTER = /[\p{L}\p{N}·()]+\s?[-–]\s?\d{2,}/gu;

/** Where else a case says it: what was asked, and its boxes under their names. */
const placesOf = (c: KnownCase): string[] =>
  [...(c.asked ? [c.asked] : []), ...c.fields.map((f) => `${f.name}: ${f.value}`)].map((p) => p.replace(LETTER, ' '));

/** Whether a case has the word anywhere, if only within another. */
const says = (c: KnownCase, subject: string): boolean => [...plainOf(c), ...placesOf(c)].some((v) => holds(v, subject));

function sentenceWith(text: string, subject: string): string {
  const [word = ''] = subject.split('%');
  const at = text.toLowerCase().indexOf(word.toLowerCase());
  if (at < 0) return '';
  const [from, to] = [Math.max(0, at - BESIDE), Math.min(text.length, at + word.length + BESIDE)];
  return `${from ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ')}${to < text.length ? '…' : ''}`;
}

const squeezed = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const lineOf = (c: KnownCase, k: number, subjects: readonly string[]): string => {
  const said = [...new Set(subjects.flatMap((s) => placesOf(c).map((p) => sentenceWith(p, s))).filter(Boolean))].slice(
    0,
    PLACES_SHOWN,
  );
  return `${k + 1}. ${nameOf(c)}${said.map((s) => ` “${s}”`).join('')}`;
};

/** The ids of the cases about each subject that do not say so plainly. */
async function judged(cases: readonly KnownCase[], subjects: readonly string[]): Promise<Array<ReadonlySet<string>>> {
  const read = shortHash(JSON.stringify(cases.map((c) => [c.id, c.title, c.theme, c.asked])));
  const cacheKey = (s: string) => `${read}|${s}`;
  const known = subjects.map((s) => kept.get(cacheKey(s)));
  if (known.every((k) => k !== undefined)) return known as Array<ReadonlySet<string>>;
  // Those with the word inside a longer one are asked about by themselves: in a list with such a line a model picks the
  // lines that have the letters, and passes over the ten that say the same in other words.
  const open = cases.filter((c) => !subjects.every((s) => isPlainly(c, s) || isWithin(c, s)));
  const looked = open.length <= CASES_MOST ? open : open.filter((c) => subjects.some((s) => says(c, s)));
  // More than can be looked at are left to the words.
  const rest = looked.slice(CASES_MOST);
  const parts: KnownCase[][] = [];
  for (let at = 0; at < Math.min(looked.length, CASES_MOST); at += CASES_AT_ONCE)
    parts.push(looked.slice(at, at + CASES_AT_ONCE));
  const [found, longer] = await Promise.all([
    Promise.all(parts.map((shown) => pickedTwice(shown, subjects))),
    Promise.all(subjects.map((s) => ofLongerWords(cases, s))),
  ]);
  return subjects.map((s, k) => {
    const picked = [...found.flatMap((f) => f[k]!), ...rest.filter((c) => says(c, s)).map((c) => c.id)];
    const others = new Set(longer[k]!.not);
    const ids = new Set([...picked, ...longer[k]!.about].filter((id) => !others.has(id)));
    kept.set(cacheKey(s), ids);
    return ids;
  });
}

const nameOf = (c: KnownCase): string => (c.theme && !holds(c.title, c.theme) ? `${c.title} (${c.theme})` : c.title);

/**
 * The cases that have the word in their title only inside a longer one, by whether they are about it: "swimming lessons"
 * is about swimming and "the swimmingpool roof" about a roof. Asked to pick from a list, a model takes all that have the
 * letters; asked to say first what the longer word is and what is the matter, it tells them apart. A procedure or a rule
 * named for the word is about it whatever comes of it: "the training fee is late" is about training. Where no answer
 * comes the letters decide.
 */
async function ofLongerWords(
  cases: readonly KnownCase[],
  subject: string,
): Promise<{ about: readonly string[]; not: readonly string[] }> {
  const within = cases.filter((c) => isWithin(c, subject));
  const [names, letters] = [new Set<string>(), new Set<string>()];
  for (const name of within.map(nameOf)) (isLettersOnly(name, subject) ? letters : names).add(name);
  const shown = [...names];
  const asks: string[][] = [];
  for (let at = 0; at < shown.length && asks.length < LONGER_ASKS; at += LONGER_AT_ONCE)
    asks.push(shown.slice(at, at + LONGER_AT_ONCE));
  const others = new Set([...letters, ...(await Promise.all(asks.map((a) => ofOtherMatters(a, subject)))).flat()]);
  return {
    about: within.filter((c) => !others.has(nameOf(c))).map((c) => c.id),
    not: within.filter((c) => others.has(nameOf(c))).map((c) => c.id),
  };
}

/** Of titles with the word inside a longer one, those that are about something else. */
async function ofOtherMatters(names: readonly string[], subject: string): Promise<string[]> {
  const t = prompts.catalogue.cases.about;
  const reply = await soonest(
    () =>
      chatJson(
        {
          purpose: 'search.table',
          system: t.longer,
          user: t.user({ subjects: subject, cases: names.map((name, k) => `${k + 1}. ${name}`).join('\n') }),
          maxTokens: 2500,
          temperature: 0,
        },
        LongerReply,
      ),
    LATE_MS,
  ).catch(() => undefined);
  const { act, other } = t.is;
  return (reply?.cases ?? []).flatMap(([n, , is, , isMatter]) => {
    const isAbout = is === act || (is !== other && isMatter);
    return isAbout || !names[n - 1] ? [] : [names[n - 1]!];
  });
}

/**
 * Picked twice, the second time from the list the other way round. A case that says the word somewhere needs to be picked
 * once, and one that does not both times: of one word ("채용") a model picked five cases in one look and twenty in the
 * next, the fifteen between them for whatever came to mind.
 */
async function pickedTwice(shown: readonly KnownCase[], subjects: readonly string[]): Promise<string[][]> {
  const looks = [pickedOf(shown, subjects), pickedOf([...shown].reverse(), subjects)];
  const first = await Promise.any(looks);
  // One look is better than the letters, which are what is left once the wait is over.
  const [one = first, other = first] = await Promise.all(
    looks.map((look) =>
      withinTime(
        look.catch(() => undefined),
        OTHER_LOOK_MS,
      ),
    ),
  );
  return subjects.map((s, k) => {
    const [a, b] = [new Set(one[k]), new Set(other[k])];
    return shown.filter((c) => (says(c, s) ? a.has(c.id) || b.has(c.id) : a.has(c.id) && b.has(c.id))).map((c) => c.id);
  });
}

/** Of the cases shown, those a model takes to be about each subject. */
async function pickedOf(shown: readonly KnownCase[], subjects: readonly string[]): Promise<string[][]> {
  const t = prompts.catalogue.cases.about;
  const lines = shown.map((c, k) => lineOf(c, k, subjects));
  const reply = await soonest(
    () =>
      chatJson(
        {
          purpose: 'search.table',
          system: t.system,
          user: t.user({
            subjects: subjects.map((s, k) => `${k + 1}. ${s.replaceAll('%', ' … ')}`).join('\n'),
            cases: lines.join('\n'),
          }),
          maxTokens: 1500,
          temperature: 0,
        },
        Reply,
      ),
    LATE_MS,
  );
  const by = new Map(reply.about);
  // A case picked for words its line does not hold was picked for what the model thinks of it.
  return subjects.map((_, k) =>
    (by.get(k + 1) ?? []).flatMap(([n, for_]) => {
      const c = shown[n - 1];
      return c && for_.trim() && squeezed(lines[n - 1]!).includes(squeezed(for_)) ? [c.id] : [];
    }),
  );
}

const without = (text: string, word: string) => text.replace(new RegExp(escaped(word), 'gi'), '');

/**
 * The cell of what each case is about, for the queries that look into it. Without a subject to weigh, or an answer, it is
 * all the case says of itself and what was asked.
 */
export async function aboutCells(cases: readonly KnownCase[], queries: readonly string[]): Promise<string[]> {
  const subjects = subjectsOf(queries, prompts.catalogue.cases.columns.about);
  const told = (c: KnownCase) => [...plainOf(c), c.asked, ...c.fields.map((f) => f.value)].filter(Boolean).join(' · ');
  if (!subjects.length || subjects.length > SUBJECTS_MOST) return cases.map(told);
  try {
    const about = await withinTime(judged(cases, subjects), WAIT_MS);
    if (!about) return cases.map(told);
    return cases.map((c) => {
      const its = subjects.filter((s, k) => about[k]!.has(c.id) || isPlainly(c, s));
      // A word that stands there inside another, and is not what the case is about, is not found by the query either.
      const others = subjects.filter((s) => !its.includes(s) && !s.includes('%'));
      const plain = others.reduce((text, s) => without(text, s), plainOf(c).join(' · '));
      return [plain, ...its.map((s) => s.split('%').join(' '))].join(' · ');
    });
  } catch (e) {
    log.warn('which cases a question is about was left to its words', { error: errorMessage(e) });
    return cases.map(told);
  }
}
