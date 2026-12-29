/**
 * The directory (people/): who works where, how they are reached and what they look after, as the reader's own sources
 * tell it. Everybody, or the people of a unit, in the order their lists have them; whoever a question is about; one
 * person or one unit with everything known. A reader whose sources name nobody is told that there is nobody.
 */
import { Hono } from 'hono';
import type { Viewer } from '../auth/acl.ts';
import { otherwise } from '../people/otherwise.ts';
import { mayBeOne, pairsOf, settle, unsettle } from '../people/settle.ts';
import { plain } from '../people/short.ts';
import { askedOf, directoryFor, type Known } from '../people/store.ts';
import { named } from '../people/told.ts';
import {
  type Around,
  type Asked,
  answered,
  aroundOf,
  entriesOf,
  entryRow,
  type NameSuggested,
  type PersonRow,
  type PersonView,
  peopleNamed,
  personView,
  rowOf,
  standing,
  suggested,
  treeOf,
  type UnitView,
  unitAt,
  unitListedIn,
  unitNamed,
  unitView,
} from '../people/view.ts';
import { casesFor } from '../records/store.ts';
import { mayEdit } from '../settings.ts';
import { csvOf } from '../util/csv.ts';
import { normName } from '../util/text.ts';
import { mayAsk } from './asks.ts';
import { datesIn } from './calendar.ts';
import { clientAddress } from './client.ts';
import { type Env, Refuse } from './context.ts';
import { bool, readBody, text } from './input.ts';

const PAGE = 60;
const FOUND_MOST = 200;
const CSV_MOST = 50_000;
const QUERY_CHARS = 120;
/** Others shown beside a person: of the same name, of the same unit. */
const BESIDE_MOST = 12;

export const people = new Hono<Env>();

const queryOf = (q: string | undefined) => (q ?? '').replace(/\s+/g, ' ').trim().slice(0, QUERY_CHARS);

export interface PeopleListed {
  /** Everybody there is, whatever the list is narrowed to. */
  all: number;
  total: number;
  people: PersonRow[];
  next: number | null;
}
export interface PeoplePage extends PeopleListed {
  /** The unit the list is of. */
  unit: (UnitView & { dates: number }) | null;
  /** What was typed: the units it names, the words nothing answers to, and whether everybody shown fits all of it. */
  asked: Pick<Asked, 'units' | 'rest' | 'whole' | 'now' | 'persons'> | null;
}

people.get('/people', async (c) => {
  const known = await directoryFor(c.get('viewer'));
  const q = queryOf(c.req.query('q'));
  const unit = c.req.query('unit') ? unitAt(known, c.req.query('unit')!) : null;
  const from = Math.max(0, Math.trunc(Number(c.req.query('offset'))) || 0);
  const all = known.resolved.people.filter((p) =>
    known.directory.byPerson.get(p)!.stands.some((s) => s.when !== 'past'),
  );
  let found: PersonRow[];
  let total: number;
  let asked: PeoplePage['asked'] = null;
  if (q) {
    await askedOf(known, q);
    const { people: rows, units, rest, whole, now, persons } = answered(known, q, FOUND_MOST);
    total = rows.length;
    found = rows.slice(from, from + PAGE);
    asked = { units: units.slice(0, BESIDE_MOST), rest, whole, now, persons };
  } else {
    const entries = entriesOf(known, unit);
    total = entries.length;
    found = entries.slice(from, from + PAGE).map((e) => entryRow(known, e));
  }
  const listed: PeopleListed = {
    all: all.length,
    total,
    people: found,
    next: from + PAGE < total ? from + PAGE : null,
  };
  if (from) return c.json(listed);
  return c.json({
    ...listed,
    unit: unit && { ...unitView(known, unit), dates: datesIn(known, unit) },
    asked,
  } satisfies PeoplePage);
});

export interface PeopleOtherwise {
  /** What the words ask for by the name it has here, or only what comes nearest to it; null where there is nothing. */
  same: boolean | null;
  units: Array<Asked['units'][number]>;
  people: PersonRow[];
}

/** What words nobody answers to go by here: a "CFO" where there are finance directors. It takes a model a moment, and is asked for by itself. */
people.get('/otherwise', async (c) => {
  const viewer = c.get('viewer');
  const known = await directoryFor(viewer);
  const q = queryOf(c.req.query('q'));
  if (!q) throw new Refuse(400, 'error.badRequest');
  await askedOf(known, q);
  const { rest, whole } = answered(known, q, 1);
  const nothing: PeopleOtherwise = { same: null, units: [], people: [] };
  if (whole && !rest.length) return c.json(nothing);
  const other = await otherwise(known, q, rest, () => mayAsk(viewer, clientAddress(c)));
  if (!other || other.missing) return c.json(nothing);
  const cards = [...new Set(other.matters.flatMap((m) => m.cards))];
  return c.json({
    same: other.same,
    units: other.matters.flatMap((m) => m.units.map((u) => unitNamed(known, u))).slice(0, BESIDE_MOST),
    people: cards.slice(0, BESIDE_MOST).map((card) => rowOf(known, card)),
  } satisfies PeopleOtherwise);
});

/** Every unit there is, each after the one it lies in: a tree to open without asking again. */
people.get('/units', async (c) => c.json({ units: treeOf(await directoryFor(c.get('viewer'))) }));

/** The same list as a table for a spreadsheet, whole. */
people.get('/people.csv', async (c) => {
  const t = c.get('t');
  const known = await directoryFor(c.get('viewer'));
  const q = queryOf(c.req.query('q'));
  if (q) await askedOf(known, q);
  const unit = c.req.query('unit') ? unitAt(known, c.req.query('unit')!) : null;
  const rows = q
    ? answered(known, q, CSV_MOST).people
    : entriesOf(known, unit)
        .slice(0, CSV_MOST)
        .map((e) => entryRow(known, e));
  const head = (['name', 'unit', 'post', 'rank', 'phone', 'email', 'about'] as const).map((k) => t(`api.people.${k}`));
  const body = csvOf([
    head,
    ...rows.map((p) => [
      p.name,
      p.path.map((u) => u.name).join(' > '),
      p.post,
      p.rank,
      p.phones.flatMap((x) => [x.number, ...(x.full ?? [])]).join(', '),
      p.email,
      p.about,
    ]),
  ]);
  return c.body(body, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="people.csv"',
    'cache-control': 'private, no-store',
  });
});

export interface PersonPage {
  /** Nobody by the id, and several by the name: which of them is asked back. */
  several: PersonRow[] | null;
  person: PersonView | null;
  around: Around | null;
  /** Who may be the same person: the sources do not settle it. */
  maybe: PersonRow[];
  /** Others of that name, who are somebody else. */
  others: PersonRow[];
  /** Who works beside them. */
  beside: PersonRow[];
  /** Cases they raised (api/cases.ts), by the name to look for them. */
  cases: { who: string; count: number } | null;
  /** What a person settled about them, for whoever may take it back. */
  settled: Array<{ id: string; same: boolean; name: string }>;
  can_settle: boolean;
}

people.get('/people/:name', async (c) => {
  const viewer = c.get('viewer');
  const known = await directoryFor(viewer);
  const cards = peopleNamed(known, c.req.param('name'), c.req.query('id'));
  if (!cards.length) throw new Refuse(404, 'error.notFound');
  const nobody = { around: null, maybe: [], others: [], beside: [], cases: null, settled: [], can_settle: false };
  if (cards.length > 1)
    return c.json({ several: cards.map((x) => rowOf(known, x)), person: null, ...nobody } satisfies PersonPage);
  const card = cards[0]!;
  const maybe = (mayBeOne(known.resolved).get(card.person) ?? []).map((l) => known.directory.byPerson.get(l.person)!);
  const row = (x: typeof card) => rowOf(known, x);
  const { when, place } = standing(card);
  const unit = when === 'past' ? null : place.unit;
  return c.json({
    several: null,
    person: personView(known, card),
    around: aroundOf(known, card),
    maybe: maybe.map(row),
    others: peopleNamed(known, card.person.name)
      .filter((x) => x !== card && !maybe.includes(x))
      .slice(0, BESIDE_MOST)
      .map(row),
    beside: unit
      ? entriesOf(known, unit)
          .filter((e) => e.unit === unit && e.card !== card && !e.card.desk)
          .slice(0, BESIDE_MOST)
          .map((e) => entryRow(known, e))
      : [],
    cases: card.desk ? null : await raised(viewer, card.person.name),
    ...((await mayEdit(viewer))
      ? { settled: settledOf(known, card), can_settle: true }
      : { settled: [], can_settle: false }),
  } satisfies PersonPage);
});

async function raised(viewer: Viewer, name: string): Promise<PersonPage['cases']> {
  const who = normName(name);
  const count = (await casesFor(viewer)).filter((x) => x.raised_norm === who).length;
  return count ? { who, count } : null;
}

/** What was settled between this person and another the reader's sources have, each other person once. */
function settledOf(known: Known, card: ReturnType<typeof peopleNamed>[number]): PersonPage['settled'] {
  const mine = new Set(card.person.places.map((p) => p.row.id));
  const of = new Map(known.resolved.people.flatMap((p) => p.places.map((x) => [x.row.id, p] as const)));
  const out = new Map<string, PersonPage['settled'][number]>();
  for (const s of known.settled) {
    if (s.kind !== 'person' || !(mine.has(s.a) || mine.has(s.b))) continue;
    const other = of.get(mine.has(s.a) ? s.b : s.a);
    if (!other || !of.has(s.a) || !of.has(s.b)) continue;
    const key = `${s.same} ${other.key}`;
    if (!out.has(key)) out.set(key, { id: s.id, same: s.same, name: other.name });
  }
  return [...out.values()];
}

/** Whoever knows says whether two entries are one person. Told by who they are in the reader's own directory. */
people.post('/people/settle', async (c) => {
  const viewer = c.get('viewer');
  if (!(await mayEdit(viewer))) throw new Refuse(403, 'auth.adminsOnly');
  const body = await readBody(c);
  const known = await directoryFor(viewer);
  const one = (value: unknown) => {
    const id = text(value, 'field.person', 1, 64);
    const card = known.directory.cards.find((x) => !x.desk && x.person.places.some((p) => p.row.id.endsWith(`:${id}`)));
    if (!card) throw new Refuse(404, 'error.notFound');
    return card.person;
  };
  const [a, b] = [one(body.a), one(body.b)];
  if (a === b) throw new Refuse(400, 'error.badRequest');
  await settle('person', pairsOf(a, b), bool(body.same, 'field.person'), viewer.userId!);
  return c.json({ ok: true });
});

/** Take back what was settled: both are reckoned from the sources again. */
people.delete('/people/settle/:id', async (c) => {
  const viewer = c.get('viewer');
  if (!(await mayEdit(viewer))) throw new Refuse(403, 'auth.adminsOnly');
  const known = await directoryFor(viewer);
  const of = new Map(known.resolved.people.flatMap((p) => p.places.map((x) => [x.row.id, p] as const)));
  const s = known.settled.find((x) => x.id === c.req.param('id'));
  if (!s || !of.has(s.a) || !of.has(s.b)) throw new Refuse(404, 'error.notFound');
  const [x, y] = [of.get(s.a)!, of.get(s.b)!];
  const ids = known.settled.filter((o) => {
    const [p, q] = [of.get(o.a), of.get(o.b)];
    return o.same === s.same && ((p === x && q === y) || (p === y && q === x));
  });
  await unsettle(ids.map((o) => o.id));
  return c.json({ ok: true });
});

/** Whom or what units a search is about, where all of it is told by the directory: shown over the results. */
export interface PeopleNamed {
  people: PersonRow[];
  total: number;
  units: Asked['units'];
  /** Beside the units, the numbers nobody is named for. */
  desks: PersonRow[];
}
const NAMED_MOST = 6;
const DESKS_MOST = 3;
/** More people than this, and the words name no one in particular. */
const NAMED_AT_ONCE = 60;

export async function peopleNamedIn(viewer: Viewer, query: string): Promise<PeopleNamed | null> {
  const q = queryOf(query);
  if (!q) return null;
  const known = await directoryFor(viewer);
  const found = await named(known, q, FOUND_MOST, true);
  if (!found) return null;
  const { units, alike } = found;
  const rows = found.people.slice(0, found.now);
  if (!units.length && rows.length > NAMED_AT_ONCE) return null;
  const fit = units.slice(0, alike);
  const total = fit.length ? fit.reduce((n, u) => n + u.n, 0) : rows.length;
  return {
    people: rows.slice(0, NAMED_MOST),
    total,
    units: fit.slice(0, NAMED_MOST),
    desks: found.desks.slice(0, DESKS_MOST),
  };
}

/** Whoever or whatever unit a page is about: its title is their name, as some source writes it. */
export async function peopleTitled(viewer: Viewer, title: string): Promise<PeopleNamed | null> {
  const found = await peopleNamedIn(viewer, title);
  if (!found) return null;
  const called = plain(title);
  const known = await directoryFor(viewer);
  const goesBy = (names: Iterable<string>) => [...names].some((n) => plain(n) === called);
  const units = found.units.filter((u) => goesBy([u.name, ...(unitAt(known, u.id)?.names.keys() ?? [])]));
  if (units.length) return { ...found, units };
  const people = found.units.length ? [] : found.people.filter((p) => goesBy([p.name]));
  return people.length ? { people, total: people.length, units: [], desks: [] } : null;
}

/** The way to the people of a source that lists them, beside its overview, which does not write them out (people/listed.ts). */
export async function peopleListedBy(viewer: Viewer, documentId: string): Promise<PeopleNamed | null> {
  const known = await directoryFor(viewer);
  const unit = unitListedIn(known, documentId);
  if (!unit) return null;
  const one = unitNamed(known, unit);
  return { people: [], total: one.n, units: [one], desks: [] };
}

/** Whom the letters typed so far may be about, for the search field. */
export async function peopleSuggested(viewer: Viewer, query: string): Promise<NameSuggested[]> {
  const q = queryOf(query);
  if (!q) return [];
  const known = await directoryFor(viewer);
  if (!known.directory.cards.length) return [];
  await askedOf(known, q);
  return suggested(known, q);
}
