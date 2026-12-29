/**
 * Which cases are about what a question asks after.
 *
 * "How many of the questions are about discipline?" was looked up as a word: every case whose field was called "Service
 * and discipline" counted, a sports meeting and a clerk's leave among them, and the suspended cashier whose question
 * never says the word did not. The year with the most came out wrong, with a figure nobody could check.
 *
 * So a word a query looks for is weighed: a case whose title or theme says it is one of them, and of the rest a model
 * says which are. One that has the word inside a longer one, or only in what was asked, is asked about by itself; of those
 * that do not say it, a model picks from their titles the ones that say it in other words. (A letter's number says
 * nothing: "Welfare office-2231".) What comes of it is written into the cell the query looks into, so that the query stands
 * as it was written, and is kept, that the same question has the same count whenever it is asked. Where no answer comes,
 * the words decide.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import type { KnownCase } from '../records/store.ts';
import { shortHash } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { soonest } from '../util/soonest.ts';
import { normName } from '../util/text.ts';
import { withinTime } from '../util/within-time.ts';

/** Subjects one question is weighed for: a query of more is a list of words, and is left to them. */
const SUBJECTS_MOST = 4;
/** Cases that do not say the word shown to a model at once, and how many are shown at all. */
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
/** For each line what it asks or means, what that is to the word, and whether it is about it. */
const EachReply = z.object({
  cases: z.array(z.tuple([z.coerce.number(), z.string(), z.string(), z.boolean()])),
});
/** Cases that say the word only in what was asked, asked about at once, and how many times over. Of the rest the letters decide. */
const ASKED_AT_ONCE = 30;
const ASKED_ASKS = 12;
/** How much of what was asked is shown of such a case. */
const ASKED_SHOWN = 260;
/** The instructions a verdict was given under (content, catalogue.cases.about). Raised when they come to judge otherwise. */
const JUDGED_BY = 'about-1';
/** How long a verdict stands before the case is looked at again. */
const KEPT_DAYS = 90;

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

/** Whether a case has the word in what was asked or in a box. */
const isAsked = (c: KnownCase, subject: string): boolean =>
  placesOf(c).some((p) => holds(p, subject) && !isLettersOnly(p, subject));

function sentenceWith(text: string, subject: string): string {
  const [word = ''] = subject.split('%');
  const at = text.toLowerCase().indexOf(word.toLowerCase());
  if (at < 0) return '';
  const [from, to] = [Math.max(0, at - BESIDE), Math.min(text.length, at + word.length + BESIDE)];
  return `${from ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ')}${to < text.length ? '…' : ''}`;
}

const squeezed = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** What a case says, as it is judged: a case that is written otherwise is another to be looked at. */
const saysAll = (c: KnownCase): string =>
  shortHash(JSON.stringify([plainOf(c), c.area, c.asked, c.fields.map((f) => [f.name, f.value])]));

/** What is known of each case (by what it says) for a subject: whether it is about it. */
type Verdicts = Record<string, boolean>;

/** The subject as its verdicts are kept under: what was judged by other instructions is not taken for these. */
const keptAs = (subject: string): string => `${JUDGED_BY}:${subject.toLowerCase()}`;

async function verdictsHeld(subjects: readonly string[]): Promise<Verdicts[]> {
  const rows = await sql<{ subject: string; verdicts: Verdicts }[]>`
    select subject, verdicts from case_subjects where subject = any(${subjects.map(keptAs)})`;
  const by = new Map(rows.map((r) => [r.subject, r.verdicts]));
  return subjects.map((s) => by.get(keptAs(s)) ?? {});
}

/** Kept, and what stands after: of two who asked at once the first is taken, and both are told the same. */
async function verdictsKept(subject: string, found: Verdicts): Promise<Verdicts> {
  if (!Object.keys(found).length) return {};
  await sql`delete from case_subjects where judged_at < now() - make_interval(days => ${KEPT_DAYS})`;
  const [row] = await sql<{ verdicts: Verdicts }[]>`
    insert into case_subjects (subject, verdicts) values (${keptAs(subject)}, ${sql.json(found)})
    on conflict (subject) do update set verdicts = excluded.verdicts || case_subjects.verdicts
    returning verdicts`;
  return row?.verdicts ?? {};
}

/**
 * The ids of the cases about each subject that do not say so plainly. What was judged once stands: asked the same twice, a
 * model draws the line elsewhere by a case or two, and "three cases" today must not be two tomorrow. Only a case that came
 * since, or that no answer came for, is looked at.
 */
async function judged(cases: readonly KnownCase[], subjects: readonly string[]): Promise<Array<ReadonlySet<string>>> {
  const said = new Map(cases.map((c) => [c.id, saysAll(c)]));
  const of = (verdicts: Verdicts, c: KnownCase): boolean | undefined => verdicts[said.get(c.id)!];
  const held = await verdictsHeld(subjects);
  const open = cases.filter((c) => subjects.some((s, k) => !isPlainly(c, s) && of(held[k]!, c) === undefined));
  const found = open.length ? await weighed(open, subjects) : [];
  return Promise.all(
    subjects.map(async (s, k) => {
      const now = found[k];
      const sure = Object.fromEntries(
        open.flatMap((c) => (now?.sure.has(c.id) ? [[said.get(c.id)!, now.about.has(c.id)]] : [])),
      );
      const after = { ...sure, ...held[k]!, ...(await verdictsKept(s, sure)) };
      return new Set(cases.filter((c) => of(after, c) ?? now?.about.has(c.id)).map((c) => c.id));
    }),
  );
}

/** Of the cases about a subject by what was asked just now: which are, and of which an answer came at all. */
interface Weighed {
  about: Set<string>;
  sure: Set<string>;
}

async function weighed(cases: readonly KnownCase[], subjects: readonly string[]): Promise<Weighed[]> {
  // Those that have the word are asked about by themselves: in a list with such a line a model picks the lines that have
  // the letters, and passes over the ten that say the same in other words.
  const isSilent = (c: KnownCase, s: string) => !isPlainly(c, s) && !isWithin(c, s) && !isAsked(c, s);
  const silent = cases.filter((c) => subjects.some((s) => isSilent(c, s)));
  const parts: KnownCase[][] = [];
  for (let at = 0; at < Math.min(silent.length, CASES_MOST); at += CASES_AT_ONCE)
    parts.push(silent.slice(at, at + CASES_AT_ONCE));
  const [looks, ...answers] = await Promise.all([
    // A list no answer comes for is left out this once: what was said of the others stands.
    Promise.all(parts.map((shown) => pickedTwice(shown, subjects))),
    ...subjects.map((s) => Promise.all([ofLongerWords(cases, s), ofWordsAsked(cases, s)])),
  ]);
  return Promise.all(
    subjects.map(async (s, k) => {
      const [longer, asked] = answers[k]!;
      const about = new Set<string>();
      const sure = new Set<string>();
      const put = (id: string, isAbout: boolean | undefined) => {
        // Where no answer came the letters decide, for this once.
        if (isAbout ?? true) about.add(id);
        if (isAbout !== undefined) sure.add(id);
      };
      for (const c of cases) {
        if (isPlainly(c, s)) continue;
        if (isWithin(c, s)) put(c.id, longer.get(c.id));
        else if (isAsked(c, s)) put(c.id, asked.get(c.id));
      }
      const named = new Map(looks.flatMap((look) => [...look.picked[k]!]));
      const isKind = await ofOtherWords([...new Set(named.values())], s);
      parts.forEach((shown, n) => {
        for (const c of shown.filter((x) => isSilent(x, s))) {
          const words = named.get(c.id);
          if (words === undefined) {
            if (looks[n]!.isSure) sure.add(c.id);
          } else put(c.id, isKind.get(words));
        }
      });
      return { about, sure };
    }),
  );
}

const nameOf = (c: KnownCase): string => (c.theme && !holds(c.title, c.theme) ? `${c.title} (${c.theme})` : c.title);

/**
 * The cases that have the word in their title only inside a longer one, by whether they are about it: "swimming lessons"
 * is about swimming and "the swimmingpool roof" about a roof. Asked to pick from a list, a model takes all that have the
 * letters; asked to say first what the longer word is and what is the matter, it tells them apart. A procedure or a rule
 * named for the word is about it whatever comes of it: "the training fee is late" is about training. Where no answer
 * comes the letters decide.
 */
async function ofLongerWords(cases: readonly KnownCase[], subject: string): Promise<Map<string, boolean>> {
  const within = cases.filter((c) => isWithin(c, subject));
  const names = [...new Set(within.map(nameOf).filter((name) => !isLettersOnly(name, subject)))];
  const told = await inAsks(names, LONGER_AT_ONCE, LONGER_ASKS, (shown) => mattersOf(shown, subject));
  return new Map(
    within.flatMap((c): Array<[string, boolean]> => {
      const is = isLettersOnly(nameOf(c), subject) ? false : told.get(nameOf(c));
      return is === undefined ? [] : [[c.id, is]];
    }),
  );
}

/** A long list asked about a part at a time, and no more than so many parts: what was told of each, together. */
async function inAsks<T>(
  all: readonly T[],
  atOnce: number,
  asks: number,
  ask: (shown: readonly T[]) => Promise<Array<[string, boolean]>>,
): Promise<Map<string, boolean>> {
  const parts: T[][] = [];
  for (let at = 0; at < all.length && parts.length < asks; at += atOnce) parts.push(all.slice(at, at + atOnce));
  return new Map((await Promise.all(parts.map(ask))).flat());
}

/**
 * The cases that say the word in what was asked or in a box and not in their title, by whether they are about it: "is a
 * day missed under the leave rules made up?" is about leave, whatever its title, and "the chair by the leave desk" is not.
 * Picked from a list of hundreds, three such cases were one in one look, two in the next and three in another. Asked of
 * each what it asks and what the word is in it, a model says the same each time. Where no answer comes the look at the
 * whole list decides.
 */
const ofWordsAsked = (cases: readonly KnownCase[], subject: string): Promise<Map<string, boolean>> =>
  inAsks(
    cases.filter((c) => !isPlainly(c, subject) && !isWithin(c, subject) && isAsked(c, subject)),
    ASKED_AT_ONCE,
    ASKED_ASKS,
    (shown) => askedOf(shown, subject),
  );

/** Of the cases shown, by their ids, whether what is asked there is about the word. */
async function askedOf(shown: readonly KnownCase[], subject: string): Promise<Array<[string, boolean]>> {
  const lines = shown.map((c) => {
    const asked = (c.asked ?? '').replace(/\s+/g, ' ').slice(0, ASKED_SHOWN);
    // Where the word stands further on than is shown, or in a box, the place is shown too.
    const beside = holds(asked, subject)
      ? []
      : placesOf(c)
          .map((p) => (holds(p, subject) ? sentenceWith(p, subject) : ''))
          .filter(Boolean);
    return `${nameOf(c)} — ${[asked, ...beside.slice(0, PLACES_SHOWN)].filter(Boolean).join(' / ')}`;
  });
  const told = await toldOfEach(prompts.catalogue.cases.about.asked, lines, subject);
  return told.map(([k, is]) => [shown[k]!.id, is]);
}

/**
 * Of the words a model picked cases by that do not say the word asked after, whether they mean it or a kind of it: "money
 * back" is a refund, and "a fixed term" is not a contract, though in a list of hundreds it was picked for one.
 */
async function ofOtherWords(words: readonly string[], subject: string): Promise<Map<string, boolean>> {
  if (!words.length) return new Map();
  const told = await toldOfEach(prompts.catalogue.cases.about.kinds, words, subject);
  return new Map(told.map(([k, is]) => [words[k]!, is]));
}

/** What a model says of each line in turn, by its place: nothing of those it passed over, or where no answer came. */
async function toldOfEach(
  system: string,
  lines: readonly string[],
  subject: string,
): Promise<Array<[number, boolean]>> {
  const reply = await soonest(
    () =>
      chatJson(
        {
          purpose: 'search.table',
          system,
          user: prompts.catalogue.cases.about.user({
            subjects: subject.replaceAll('%', ' … '),
            cases: lines.map((line, k) => `${k + 1}. ${line}`).join('\n'),
          }),
          maxTokens: 2500,
          temperature: 0,
        },
        EachReply,
      ),
    LATE_MS,
  ).catch(() => undefined);
  return (reply?.cases ?? []).flatMap(([n, , , is]) => (lines[n - 1] === undefined ? [] : [[n - 1, is]]));
}

/** Of titles with the word inside a longer one, whether each is about it. */
async function mattersOf(names: readonly string[], subject: string): Promise<Array<[string, boolean]>> {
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
  return (reply?.cases ?? []).flatMap(([n, , is, , isMatter]) =>
    names[n - 1] ? [[names[n - 1]!, is === act || (is !== other && isMatter)]] : [],
  );
}

/** For each subject the cases picked, each with the words of its line that name the matter. */
type Picked = Array<Map<string, string>>;
/** What the looks at a list came to, and whether both were answered: only then is a case passed over known not to be one. */
interface Looks {
  picked: Picked;
  isSure: boolean;
}

/**
 * Of cases that do not say the word, picked twice, the second time from the list the other way round, and those picked both
 * times: of one word ("채용") a model picked five cases in one look and twenty in the next, the fifteen between them for
 * whatever came to mind. One look is better than the letters, which are what is left once the wait is over, and is not kept.
 */
async function pickedTwice(shown: readonly KnownCase[], subjects: readonly string[]): Promise<Looks> {
  const looks = [pickedOf(shown, subjects), pickedOf([...shown].reverse(), subjects)];
  const first = await Promise.any(looks).catch(() => undefined);
  if (!first) return { picked: subjects.map(() => new Map()), isSure: false };
  const came = await Promise.all(
    looks.map((look) =>
      withinTime(
        look.catch(() => undefined),
        OTHER_LOOK_MS,
      ),
    ),
  );
  const [one = first, other = first] = came;
  return {
    picked: subjects.map((_, k) => new Map([...one[k]!].filter(([id]) => other[k]!.has(id)))),
    isSure: came.every(Boolean),
  };
}

/** Of the cases shown, those a model takes to be about each subject. */
async function pickedOf(shown: readonly KnownCase[], subjects: readonly string[]): Promise<Picked> {
  const t = prompts.catalogue.cases.about;
  const lines = shown.map((c, k) => `${k + 1}. ${nameOf(c)}`);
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
  return subjects.map(
    (_, k) =>
      new Map(
        (by.get(k + 1) ?? []).flatMap(([n, words]): Array<[string, string]> => {
          const c = shown[n - 1];
          return c && words.trim() && squeezed(lines[n - 1]!).includes(squeezed(words)) ? [[c.id, words.trim()]] : [];
        }),
      ),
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
