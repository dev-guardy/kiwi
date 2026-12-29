/**
 * The unit a list stands under, where only its heading says so.
 *
 * "People Operations", then "Chief People Officer: Amara Ito", then a table with a column of teams: the teams are of
 * People Operations. Asked whose the table is, a model named the office the whole list is of in two such tables of three,
 * three times over, and the teams lost the department between. That the heading is a unit it had said itself, reading the
 * line on the head beside the table; the two are put together here.
 */
import { PART } from '../tables/whole.ts';
import { normForHash } from '../util/text.ts';
import type { Said } from './said.ts';

interface Headed {
  segment_id: string;
  label: string;
  path: string[];
}

/**
 * Puts the unit in a heading between the one it lies in and the teams of the rows under it. `lists` is what the tables
 * say, `text` what the rest of the same source does: a heading is a unit only where the text has it for one, with the
 * unit it lies in; and rows that name another in the same larger one say where they are themselves. Pure.
 */
export function underHeadings(lists: Said, text: Said, passages: readonly Headed[]): Said {
  /** A unit the text names, by its name: how it is written and what it lies in. */
  const known = new Map<string, { name: string; under: string | null }>();
  const learn = (name: string, under: string | null | undefined) => {
    const had = known.get(normForHash(name));
    if (!had?.under) known.set(normForHash(name), { name, under: under ?? null });
  };
  for (const s of text.seats) for (const [i, u] of s.units.entries()) learn(u, s.units[i - 1]);
  for (const u of text.units) learn(u.name, u.under);
  const over = new Map(passages.map((p) => [p.segment_id, [...p.path, p.label.replace(PART, '')].map(normForHash)]));
  const same = (a: string, b: string) => normForHash(a) === normForHash(b);
  /** What a path has in its place for a heading: nothing where it is no unit, or the rows say otherwise. */
  const between = (units: readonly string[], heading: string): { at: number; name: string } | null => {
    const unit = known.get(heading);
    if (!unit?.under || units.some((u) => same(u, unit.name))) return null;
    const at = units.findIndex((u) => same(u, unit.under!)) + 1;
    const next = units[at];
    if (!at || (next && same(known.get(normForHash(next))?.under ?? '', unit.under))) return null;
    return { at, name: unit.name };
  };
  /** Of a unit of the rows and what it was under, what it is under now. */
  const moved = new Map<string, string>();
  const seats = lists.seats.map((s) => {
    let units = s.units;
    for (const heading of over.get(s.segment_id) ?? []) {
      const put = s.listed ? between(units, heading) : null;
      if (!put) continue;
      const [under, next] = [units[put.at - 1]!, units[put.at]];
      if (next) moved.set(`${s.segment_id}|${normForHash(next)}|${normForHash(under)}`, put.name);
      units = [...units.slice(0, put.at), put.name, ...units.slice(put.at)];
    }
    return units === s.units ? s : { ...s, units };
  });
  if (seats.every((s, i) => s === lists.seats[i])) return lists;
  return {
    ...lists,
    seats,
    units: lists.units.map((u) => {
      const to = moved.get(`${u.segment_id}|${normForHash(u.name)}|${normForHash(u.under ?? '')}`);
      return to ? { ...u, under: to } : u;
    }),
  };
}
