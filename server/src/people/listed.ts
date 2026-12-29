/**
 * The sources that list people: phone books, rosters, lists of who does what.
 *
 * Asked to carry every line of what it is written from, the overview of a phone book wrote out its people one after
 * another, forty-eight names in five paragraphs or fifty-two rows with the numbers struck out, and was held for the gaps.
 * Nobody reads such a list: its people are looked up, and are found one by one in the directory. So the page of such a
 * source says what the list is and how the body it lists is divided, owes nothing of its rows, and stands beside the way
 * to its people (api/people.ts).
 */
import { sql } from '../db.ts';
import { isTallyText } from '../tables/tally.ts';
import { normName } from '../util/text.ts';

/** A source that names fewer in its lists is written out as it is: the five of a team with what each looks after. */
export const LISTED_LEAST = 12;

/** Units counted under one passage: of a longer list the larger ones, whose numbers hold the rest. */
const UNITS_MOST = 60;

/** Whom a passage of such a source lists, as it writes them, and what the list comes to. */
export interface Listing {
  /** Those with a row. None for what a long list comes to (tables/tally.ts), which is a passage of its own and holds no row of it. */
  people: string[];
  /** How many of them this passage lists. */
  here: number;
  /** How many the whole source lists, and how many of them are in each unit this passage names, those of the units below it included. */
  total: number;
  /** How many units the whole list has that are under no other; where there is but one, a company over all of them, how many are right under it. */
  tops: number;
  /** Whether any lie under those. */
  under: boolean;
  /** Each larger unit before those below it, and how deep it lies. Where none is under another, the largest first. */
  units: Array<{ name: string; depth: number; people: number }>;
}

interface ListedSeat {
  document_id: string;
  segment_id: string;
  person: string;
  units: string[];
  /** Named in words beside the rows and not in one of them: "Chief People Officer: Amara Ito" over the table of the staff. */
  beside?: boolean;
}

const pathOf = (units: readonly string[]): string => units.map(normName).join('\n');

/**
 * A list with those who head its units and are named over its rows instead of in them. Whoever else has a number there,
 * for questions about the list, is not of it: only somebody of a unit that the rows of that passage lie in is, and who has
 * no row of their own.
 */
function withHeads(list: readonly ListedSeat[]): ListedSeat[] {
  const rows = list.filter((s) => !s.beside);
  const named = new Set(rows.map((s) => normName(s.person)));
  const heads = list.flatMap((s) => {
    if (!s.beside || !s.units.length || named.has(normName(s.person))) return [];
    // Words name a unit by what is right over it, where the rows have the company as well.
    const own = pathOf(s.units);
    for (const row of rows) {
      if (row.segment_id !== s.segment_id) continue;
      const at = row.units.findIndex((_, i) => pathOf(row.units.slice(i, i + s.units.length)) === own);
      if (at < 0) continue;
      named.add(normName(s.person));
      return [{ ...s, units: row.units.slice(0, at + s.units.length) }];
    }
    return [];
  });
  return [...rows, ...heads];
}

/** How many units there are at the top of a list, below whatever all of it lies in, and whether any lie under those. */
function topsOf(list: readonly ListedSeat[], depth = 0): { tops: number; under: boolean } {
  const at = new Set(list.flatMap((s) => (s.units.length > depth ? [normName(s.units[depth]!)] : [])));
  const under = list.some((s) => s.units.length > depth + 1);
  return at.size === 1 && under ? topsOf(list, depth + 1) : { tops: at.size, under };
}

/**
 * What the passages of lists come to. A model that is to say how many a department has counts the rows before it, and is
 * out by one or two where there are fifty: it is told, from the whole list, which may run over several passages. Pure.
 */
export function listingsOf(seats: readonly ListedSeat[]): Map<string, Listing> {
  const lists = new Map<string, ListedSeat[]>();
  for (const s of seats) {
    const list = lists.get(s.document_id);
    if (list) list.push(s);
    else lists.set(s.document_id, [s]);
  }
  const out = new Map<string, Listing>();
  for (const said of lists.values()) {
    const list = withHeads(said);
    if (list.length < LISTED_LEAST) continue;
    const above = (s: ListedSeat) => s.units.map((_, i) => JSON.stringify(s.units.slice(0, i + 1)));
    const people = new Map<string, number>();
    for (const s of list) for (const u of above(s)) people.set(u, (people.get(u) ?? 0) + 1);
    for (const id of new Set(list.map((s) => s.segment_id))) {
      const here = list.filter((s) => s.segment_id === id);
      const named = [...new Set(here.flatMap(above))].map((key) => ({ key, path: JSON.parse(key) as string[] }));
      const told = [...named].sort((a, b) => a.path.length - b.path.length).slice(0, UNITS_MOST);
      const below = (path: string[]): typeof told =>
        told.flatMap((u) =>
          u.path.length === path.length + 1 && path.every((p, i) => u.path[i] === p) ? [u, ...below(u.path)] : [],
        );
      const units = below([]).map((u) => ({
        name: u.path.at(-1)!,
        depth: u.path.length - 1,
        people: people.get(u.key)!,
      }));
      out.set(id, {
        people: [...new Set(here.flatMap((s) => (s.beside ? [] : [s.person])))],
        here: here.length,
        total: list.length,
        ...topsOf(list),
        // In the order of a list that says nothing of what is under what, a division followed by its teams reads as if it did.
        units: units.some((u) => u.depth > 0) ? units : units.sort((a, b) => b.people - a.people),
      });
    }
  }
  return out;
}

/** Of these passages, those that list people of a source that lists many, and those that tell what such a list comes to. */
export async function listedIn(segmentIds: string[]): Promise<Map<string, Listing>> {
  if (!segmentIds.length) return new Map();
  const passages = await sql<{ id: string; document_id: string; opens: string }[]>`
    select id, document_id, left(text, 20) as opens from segments where id = any(${segmentIds})`;
  const seats = await sql<ListedSeat[]>`
    select document_id, segment_id, said->>'person' as person, array(select jsonb_array_elements_text(said->'units')) as units,
      not (said->>'listed')::boolean as beside
    from people_said
    where kind = 'seat' and said->>'person' is not null
      and ((said->>'listed')::boolean
        or said->>'state' = 'now' and (said->'contact' ? 'email' or jsonb_array_length(coalesce(said->'contact'->'phones', '[]')) > 0))
      and document_id = any(${[...new Set(passages.map((p) => p.document_id))]})
    order by document_id, ordinal`;
  const listed = listingsOf(seats);
  const out = new Map<string, Listing>();
  for (const p of passages) {
    const own = listed.get(p.id);
    if (own) out.set(p.id, own);
    else if (isTallyText(p.opens)) {
      const of = listingsOf(
        seats.flatMap((s) => (s.document_id === p.document_id ? [{ ...s, segment_id: p.id }] : [])),
      ).get(p.id);
      if (of) out.set(p.id, { ...of, people: [], here: of.total });
    }
  }
  return out;
}

/** The telephone numbers each of these sources gives for its people, by their digits. */
export async function numbersIn(documentIds: string[]): Promise<Map<string, Set<string>>> {
  if (!documentIds.length) return new Map();
  const rows = await sql<{ document_id: string; numbers: string[] }[]>`
    select document_id, array_agg(distinct regexp_replace(phone->>'number', '[^0-9]', '', 'g')) as numbers
    from people_said, jsonb_array_elements(said->'contact'->'phones') as phone
    where kind = 'seat' and document_id = any(${documentIds}) group by 1`;
  return new Map(rows.map((r) => [r.document_id, new Set(r.numbers.filter(Boolean))]));
}

/** A passage without the lines of the people it lists: what is left of it is told like any other. Pure. */
export function withoutListed(text: string, people: readonly string[] | undefined): string {
  if (!people?.length) return text;
  // A list may have the names of one person in cells of their own, the family name first.
  const named = people.map((p) => p.split(/\s+/).map(normName).filter(Boolean));
  return text
    .split('\n')
    .filter((line) => {
      const said = normName(line);
      return !named.some((words) => words.every((w) => said.includes(w)));
    })
    .join('\n');
}
