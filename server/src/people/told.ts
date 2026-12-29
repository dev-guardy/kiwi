/**
 * What the directory says to a question, for whoever answers it (tables/catalogue.ts, api/agent.ts).
 *
 * "정보보안팀장 연락처", "who runs Logistics?": the names in the question say by themselves whom it is about, and what is known of
 * them is given at once, with no model asked. What has to be picked out and counted is another matter (asked.ts).
 */
import { prompts } from '../content/index.ts';
import type { Falls } from './due.ts';
import type { Card } from './find.ts';
import { asksField, onlyInCharge, unmet } from './meaning.ts';
import { dayOf } from './now.ts';
import { asksHead } from './parts.ts';
import { shownSource } from './resolve.ts';
import { plain, wordsOf } from './short.ts';
import { askedOf, type Known } from './store.ts';
import type { Unit } from './units.ts';
import {
  type Asked,
  answered,
  entriesOf,
  entryRow,
  headOf,
  type PersonRow,
  pathOf,
  peopleNamed,
  personView,
  phonesOf,
  rowOf,
  standing,
  unitAt,
  unitView,
} from './view.ts';

const t = prompts.people.told;

/** People listed by their line, and those told of with everything known. */
const LISTED_MOST = 40;
const WHOLE_MOST = 3;
/** Units told of where a name is that of several, and the units under one that are named. */
const UNITS_MOST = 6;
const UNDER_MOST = 40;
const DUTIES_MOST = 12;
const NAMESAKES_MOST = 5;
/** Of more people than this, one is told from the others by a unit or a whole name, not by reading them all. */
export const ONE_OF_MOST = 10;
/** Units a long list is told apart by. */
const SPREAD_MOST = 12;
/** People looked for by the names of a question: past that they are counted no further. */
export const FOUND_MOST = 2000;

export interface PeopleTold {
  text: string;
  /** The sources it is from, each with the lines that are from it. */
  sources: Array<{ id: string; record: string }>;
  /** Told by what somebody looks after, and not by anybody's name. */
  loose?: boolean;
}

/**
 * Whether a question says more than names and what a directory is asked for: "법무팀장이 답한 질의는 몇 건?" names a post, and its
 * holder's telephone number is no answer to it.
 */
export function saysMore(known: Known, question: string): boolean {
  const heard = known.directory.heard.get(question)?.values() ?? [];
  return [...heard].some((h) => h.asking && h.tells);
}

/** The source whose title has the words of a question that say something, standing together: "임원 명단". */
export function titled(known: Known, question: string): string | null {
  const heard = known.directory.heard.get(question);
  const said = plain(
    wordsOf(question)
      .filter((w) => !heard?.get(w)?.asking)
      .join(''),
  );
  if (said.length < 3) return null;
  return [...known.sources.values()].find((s) => s.shown && plain(s.title).includes(said))?.title ?? null;
}

/**
 * The days of something as they are told: "2026-12" of what is known by its month alone. Given its last day, whoever answers
 * says that the December meeting is on the 31st.
 */
export function daysTold({ on, from, only }: Falls, named: (day: string) => string = (day) => day): string {
  if (only === 'month') return t.dates.someDay(on.slice(0, 7));
  const days = from && from !== on ? `${named(from)}~${named(on)}` : named(on);
  return only ? t.dates.someDay(days) : days;
}

const c = t.columns;
export const phones = (list: PersonRow['phones']): string =>
  list.map((p) => [p.name, [p.number, ...(p.full ?? [])].join(' = ')].filter(Boolean).join(' ')).join(', ');
export const pathText = (path: ReadonlyArray<{ name: string }>) => path.map((u) => u.name).join(' > ');
export const unitPath = (u: Unit | null) => pathText(pathOf(u));

// ───────────────────────── by the names alone ─────────────────────────

/**
 * Whom or which units a question names, where it names nothing else; nothing where it says a word more. Of a post alone
 * ("CFO") those who hold it are what a search is after (`calledSo`), and no whole answer to "who are the managers".
 */
export async function named(known: Known, question: string, limit: number, calledSo = false): Promise<Asked | null> {
  if (!known.directory.cards.length) return null;
  await askedOf(known, question);
  let found = answered(known, question, limit);
  if (!found.whole || found.broad.length || found.tasks.length) {
    // "예산 담당" is whoever looks after the budget, though there are people whose post is called "담당", or whose work is; and
    // "Moreno office" asks for hers, though somebody else is "Office Manager".
    const only = await onlyInCharge([...found.broad.map((b) => b.word), ...found.tasks]);
    const fields = found.whole ? [] : wordsOf(question).filter(asksField);
    const wider = only.size || fields.length ? answered(known, question, limit, new Set([...only, ...fields])) : found;
    if (wider.tasked || (wider.whole && !found.whole) || (only.size && [...only].every((w) => found.tasks.includes(w))))
      found = wider;
  }
  if (!found.whole || !(found.units.length || found.people.length)) return null;
  // "급여" by itself is a subject; with "담당자", "팀장" or "연락처" behind it, it is whoever looks after it.
  const matter = found.tasked && found.rest.length + found.asked.length + found.broad.length > 0;
  const called = calledSo && found.called;
  if (!found.sure && !matter && !called) return null;
  // "임원 명단" is a source's name as well: it is not to be told from what the words name one by one.
  if (found.rest.length && titled(known, question)) return null;
  // Whom "managers" takes in is not to be told by its letters; "team lead" is whoever heads the team.
  if (
    found.broad.length &&
    !matter &&
    !called &&
    !found.units.length &&
    !found.people.slice(0, found.now).every((p) => isHead(known, p))
  )
    return null;
  // "who manages invoices": whoever looks after them, where that is no unit with a head.
  // As they are said: "번호야" and "연락처는" ask for a number too.
  const heard = known.directory.heard.get(question);
  const left = found.rest.filter((w) => !asksHead(w) && !heard?.get(w)?.stems.some(asksField));
  return (await unmet(left)).length ? null : found;
}
const cardOf = (k: Known, p: PersonRow): Card => peopleNamed(k, p.name, p.id)[0]!;
function isHead(k: Known, p: PersonRow): boolean {
  const card = cardOf(k, p);
  const { unit } = standing(card).place;
  return !!unit && headOf(k, unit) === card;
}

export const line = (pairs: ReadonlyArray<readonly [string, string | number | null | undefined]>, between = '\n') =>
  pairs.flatMap(([name, value]) => (value ? [`${name}: ${value}`] : [])).join(between);

/** A person as one line of a list. */
export const rowLine = (p: PersonRow): string =>
  [
    p.name,
    pathText(p.path),
    [p.post, p.rank].filter(Boolean).join(', '),
    phones(p.phones),
    p.email,
    p.about,
    ...(p.by ?? []).map((x) => (x.name ? `${x.name}: ${x.value}` : x.value)),
    p.when === 'now' ? p.as_of && t.asOf(p.as_of) : t.when[p.when],
  ]
    .filter(Boolean)
    .join(' | ');

/** All that is known of somebody. */
function wholePerson(k: Known, card: Card): string {
  const v = personView(k, card);
  const place = (p: (typeof v.places)[number]) =>
    [
      pathText(p.path),
      [p.post, p.rank].filter(Boolean).join(', '),
      p.about && `${c.people.about}: ${p.about}`,
      p.from && `${c.people.from}: ${p.from}`,
      p.until && `${c.people.until}: ${p.until}`,
    ]
      .filter(Boolean)
      .join(' | ');
  const at = (when: PersonRow['when']) => v.places.filter((p) => p.when === when).map(place);
  return line([
    [c.people.name, [v.name, ...v.names].join(' / ')],
    ...at('now').map((x) => [t.when.now, x] as const),
    [t.found.asOf, v.as_of],
    ...at('next').map((x) => [t.when.next, x] as const),
    ...at('past').map((x) => [t.found.before, x] as const),
    [c.people.phone, phones(v.phones)],
    [t.found.former, phones(v.former)],
    [c.people.email, v.email],
    [c.people.room, v.room],
    ...v.traits.map((x) => [x.name, x.value] as const),
    [t.found.boss, v.reports_to?.name],
    [t.found.roles, v.roles.map((r) => r.name).join(', ')],
    [t.found.duties, dutyLines(v.duties)],
  ]);
}
const dutyLines = (list: ReturnType<typeof personView>['duties']) =>
  list
    .slice(0, DUTIES_MOST)
    .map((d) => [d.what, d.when, d.next && t.nextOn(daysTold(d.next))].filter(Boolean).join(', '))
    .join('; ');

/** All that is known of a unit; its people too, where it is the only one asked for. */
function wholeUnit(k: Known, u: Unit, alone: boolean): string {
  const v = unitView(k, u);
  const entries = entriesOf(k, u);
  const desks = entries.filter((e) => e.card.desk && e.unit === u);
  const people = [...new Map(entries.filter((e) => !e.card.desk).map((e) => [e.card, e])).values()];
  return [
    t.found.unit(unitPath(u)),
    line([
      [t.found.also, v.names.join(', ')],
      [t.found.head, v.head && rowLine(v.head)],
    ]),
    v.n ? t.found.size(v.n) : '',
    line([
      [t.found.desks, desks.map((e) => `${e.card.person.name} ${phones(phonesOf(k, e.card).now)}`).join(', ')],
      [
        t.found.under,
        v.under
          .slice(0, UNDER_MOST)
          .map((x) => (x.head ? `${x.name} (${t.found.head} ${x.head.name})` : x.name))
          .join(', '),
      ],
      [t.found.duties, dutyLines(v.duties)],
    ]),
    ...(alone && people.length
      ? [`${t.found.members}:`, ...people.slice(0, LISTED_MOST).map((e) => `- ${rowLine(entryRow(k, e))}`)]
      : []),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Each source with the lines that are from it: somebody's stand under the newest that has them where they are now. */
export function bySource(k: Known, cards: Iterable<Card>, line: (c: Card) => string): PeopleTold['sources'] {
  const out = new Map<string, string[]>();
  for (const card of new Set(cards)) {
    const id = card.stands[0]!.place.row.document_id;
    if (shownSource(k, id)) out.set(id, [...(out.get(id) ?? []), line(card)]);
  }
  const dateOf = (id: string) => dayOf(k.sources.get(id)) ?? '';
  return [...out]
    .sort(([x, a], [y, b]) => b.length - a.length || dateOf(y).localeCompare(dateOf(x)))
    .map(([id, lines]) => ({ id, record: lines.slice(0, LISTED_MOST).join('\n') }));
}

/** Said where several of those told of go by one name: next to each other they read like the stations of one life. */
export function namesakes(people: Iterable<{ who: string | number; name: string }>): string[] {
  const by = new Map<string, { name: string; who: Set<string | number> }>();
  for (const { who, name } of people) {
    const of = by.get(plain(name)) ?? { name, who: new Set() };
    of.who.add(who);
    by.set(plain(name), of);
  }
  const several = [...by.values()].filter((x) => x.who.size > 1).slice(0, NAMESAKES_MOST);
  return several.length ? [t.result.namesakes(several.map((x) => t.result.times(x.name, x.who.size)).join(', '))] : [];
}

/** Many people by the unit that tells them apart: the first level at which there are several, and the next where those are few. */
export function spreadOf(paths: readonly string[]): string {
  const split = paths.map((p) => p.split(' > '));
  const by = (depth: number) => {
    const n = new Map<string, number>();
    for (const p of split) {
      const name = p.slice(0, depth).join(' > ');
      n.set(name, (n.get(name) ?? 0) + 1);
    }
    return n;
  };
  const deepest = Math.max(...split.map((p) => p.length));
  let depth = 1;
  while (depth < deepest && by(depth + 1).size <= SPREAD_MOST) depth++;
  const units = [...by(depth)].sort(([, a], [, b]) => b - a);
  const rest = units.slice(SPREAD_MOST).reduce((n, [, x]) => n + x, 0);
  return [
    ...units.slice(0, SPREAD_MOST).map(([name, n]) => t.result.in(name, n)),
    ...(rest ? [t.means.others(rest)] : []),
  ].join(', ');
}

/** What is known of whomever a question names, where that is all it says. */
export async function toldByName(known: Known, question: string): Promise<PeopleTold | null> {
  const found = await named(known, question, FOUND_MOST);
  // More than a few who look after it: which of them is told better of what else the question says (people/asked.ts).
  if (!found || (!found.sure && found.now > ONE_OF_MOST)) return null;
  if (found.units.length) {
    const units = found.units.slice(0, Math.min(found.alike, UNITS_MOST)).map((u) => unitAt(known, u.id)!);
    const cards = units.flatMap((u) => {
      const head = headOf(known, u);
      return [...(head ? [head] : []), ...entriesOf(known, u).map((e) => e.card)];
    });
    const desks = found.desks.filter((p) => !units.some((u) => p.path.at(-1)?.id === u.key));
    return {
      text: [
        ...units.map((u) => wholeUnit(known, u, units.length === 1)),
        ...(desks.length ? [`${t.found.desks}:\n${desks.map((p) => `- ${rowLine(p)}`).join('\n')}`] : []),
      ].join('\n\n'),
      sources: bySource(known, [...cards, ...desks.map((p) => cardOf(known, p))], (x) => rowLine(rowOf(known, x))),
    };
  }
  // Whoever was there, or is yet to come, is told of after those who are, and not counted with them.
  const all = found.people.slice(0, found.now);
  const here = all.filter((p) => p.when === 'now');
  const fit = here.length ? here : all;
  // Somebody by half a name, whom it might be any of these: which unit is worth more than forty lines.
  if (found.named && fit.length > ONE_OF_MOST)
    return {
      text: t.result.narrow(t.found.people(fit.length, fit.length), spreadOf(fit.map((p) => pathText(p.path)))),
      sources: bySource(
        known,
        fit.map((p) => cardOf(known, p)),
        (x) => rowLine(rowOf(known, x)),
      ),
    };
  const shown = fit.slice(0, fit.length > WHOLE_MOST ? LISTED_MOST : WHOLE_MOST);
  // Somebody of the name who was there once is nobody to leave out of "how many are there".
  const others = [
    ...all.filter((p) => !fit.includes(p)),
    ...found.people.slice(found.now, found.now + WHOLE_MOST),
  ].slice(0, ONE_OF_MOST);
  return {
    text: [
      t.found.people(fit.length, shown.length),
      ...shown.map((p) => (fit.length > WHOLE_MOST ? `- ${rowLine(p)}` : `\n${wholePerson(known, cardOf(known, p))}`)),
      ...(others.length ? [`\n${t.found.others}:`, ...others.map((p) => `- ${rowLine(p)}`)] : []),
      ...namesakes([...shown, ...others].map((p) => ({ who: p.id, name: p.name }))),
    ].join('\n'),
    loose: !found.sure,
    sources: bySource(
      known,
      [...shown, ...others].map((p) => cardOf(known, p)),
      (x) => rowLine(rowOf(known, x)),
    ),
  };
}
