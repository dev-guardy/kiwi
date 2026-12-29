/**
 * Where somebody sits today, of all the places the sources have had them in (people/).
 *
 * A list of last June and one of this December are both true of their day. The newest that speaks of somebody has their
 * place; what an older one says otherwise is where they were. An order that takes effect next month is where they will be.
 * Pure.
 */
import type { Person, Place, Source } from './resolve.ts';
import { over, type Unit } from './units.ts';

export type When = 'now' | 'past' | 'next';
export interface Stand {
  place: Place;
  when: When;
}

/** Two sources this many days apart are of one time. */
const SAME_TIME = 45;
const DAY = 86_400_000;
const time = (date: string | null | undefined): number | null => {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(date ?? '');
  // A month or a year is as of its end: "2026-12" is no older than the 1st of it.
  return m ? Date.UTC(Number(m[1]), m[2] ? Number(m[2]) - (m[3] ? 1 : 0) : 12, m[3] ? Number(m[3]) : 0) : null;
};
/** Whether two sources speak of different times. */
export function apart(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [time(a), time(b)];
  return x !== null && y !== null && Math.abs(x - y) > SAME_TIME * DAY;
}
/** A staff list is made anew once a year: what an older source says of who is where may be so no longer. */
const GOOD_DAYS = 366;
export const isOld = (date: string, today: string): boolean => time(date)! < time(today)! - GOOD_DAYS * DAY;
/** The day a source is of, its own or the one it is taken to be of. */
export const dayOf = (s: Source | undefined): string | null => s?.date ?? s?.taken ?? null;
export const near = (a: Unit | null, b: Unit | null) =>
  !a || !b || [...over(a)].includes(b) || [...over(b)].includes(a);

/**
 * A person's places with when each is held. `covers` tells whether a source lists a unit's people: one that does and does
 * not have them, says that they left it. `beside`, whether people sit in a unit next to their own: another place, however
 * new, says nothing of that one.
 */
export function stands(
  person: Person,
  sources: ReadonlyMap<string, Source>,
  today: string,
  covers: (unit: Unit) => ReadonlyArray<{ document_id: string; date: string }>,
  beside: (unit: Unit) => boolean = () => false,
): Stand[] {
  const now = time(today)!;
  const dated = person.places.map((place) => ({ place, at: time(dayOf(sources.get(place.row.document_id))) }));
  // Whom an order of next month moves is where it says they were until then.
  const ordered = new Set(
    person.places.flatMap(({ row }) => (row.said.from && time(row.said.from)! > now ? [row.document_id] : [])),
  );
  const left = ({ row: { document_id, said } }: Place) => said.state === 'past' && !ordered.has(document_id);
  // An order counts from its day; a list, as of its own.
  const held = dated.filter(({ place }) => {
    const { from, until } = place.row.said;
    return !left(place) && !(from && time(from)! > now) && !(until && time(until)! <= now);
  });
  const newest = Math.max(
    ...held.map((h) => (h.place.row.said.from ? Math.max(h.at ?? 0, time(h.place.row.said.from)!) : (h.at ?? 0))),
    0,
  );
  const latest = held.filter(
    (h) =>
      (h.at ?? newest) >= newest - SAME_TIME * DAY ||
      (h.place.row.said.from && time(h.place.row.said.from)! >= newest - SAME_TIME * DAY),
  );
  const mine = new Set(person.places.map((p) => p.row.document_id));
  return dated.map(({ place, at }): Stand => {
    const { from, until } = place.row.said;
    if (from && time(from)! > now) return { place, when: 'next' };
    if (left(place) || (until && time(until)! <= now)) return { place, when: 'past' };
    const older = at !== null && at < newest - SAME_TIME * DAY;
    if (older && !(place.unit && beside(place.unit)) && !latest.some((l) => near(l.place.unit, place.unit)))
      return { place, when: 'past' };
    // A newer list of the very unit that does not have them.
    const missing =
      place.unit &&
      at !== null &&
      covers(place.unit).some(
        (c) => !mine.has(c.document_id) && time(c.date)! > Math.max(at, newest) + SAME_TIME * DAY,
      );
    return { place, when: missing ? 'past' : 'now' };
  });
}

/** People two lists have to share for one to say when the other is of. */
const SHARED_LEAST = 5;
/** Agreeing with the newest list this nearly as well as with the one it agrees with best, a list is no older than that. */
const AS_WELL = 0.05;
/**
 * The day a list with no date is of, by where it has the people that dated lists have too. People move all the time, so
 * a list agrees best with those made near it: one that agrees with the newest as well as with any is as of the day it was
 * brought in, and any other is of the time of the one it is most like. Where no dated list shares its people, nothing is said.
 */
export function daysTaken(
  people: readonly Person[],
  sources: ReadonlyMap<string, Source>,
  brought: ReadonlyMap<string, string>,
): Map<string, string> {
  const like = new Map<string, Map<string, { shared: number; same: number }>>();
  for (const p of people) {
    const at = new Map<string, Array<Unit | null>>();
    for (const { row, unit } of p.places)
      if (row.said.listed) at.set(row.document_id, [...(at.get(row.document_id) ?? []), unit]);
    for (const [list, units] of at) {
      if (sources.get(list)?.date) continue;
      for (const [other, theirs] of at) {
        if (!sources.get(other)?.date) continue;
        const by = like.get(list) ?? new Map<string, { shared: number; same: number }>();
        const had = by.get(other) ?? { shared: 0, same: 0 };
        const same = units.some((u) => theirs.some((v) => near(u, v)));
        by.set(other, { shared: had.shared + 1, same: had.same + Number(same) });
        like.set(list, by);
      }
    }
  }
  const out = new Map<string, string>();
  for (const [list, by] of like) {
    const lists = [...by]
      .filter(([, x]) => x.shared >= SHARED_LEAST)
      .map(([id, x]) => ({ date: sources.get(id)!.date!, same: x.same / x.shared }))
      .sort((a, b) => time(b.date)! - time(a.date)!);
    const newest = lists[0];
    if (!newest) continue;
    const best = lists.reduce((a, b) => (b.same > a.same ? b : a));
    const day = newest.same >= best.same - AS_WELL ? brought.get(list) : best.date;
    if (day) out.set(list, time(day)! > time(newest.date)! || best !== newest ? day : newest.date);
  }
  return out;
}
