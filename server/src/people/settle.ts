/**
 * What the sources leave open, settled by a person (people/).
 *
 * Whether two entries of one name are one person is reckoned from what is alike in them and how rare that is
 * (identity.ts). Where the reckoning is sure nobody is asked. Between, nothing in the sources decides it: a model shown
 * both was wrong in three of the ten it called one, and two people taken for one have their numbers mixed up. So they
 * stay two, each says that the other may be the same, and whoever knows says so once. It is kept by what was said
 * (task.ts, rowsOf) and so outlives a new edition of the same list; what is known of those who are one then tells how
 * people change here, and settles others by itself.
 */
import { sql } from '../db.ts';
import { randomId } from '../util/ids.ts';
import { forgetKept } from '../util/scoped.ts';
import type { Person, Resolved } from './resolve.ts';
import { plain } from './short.ts';

export interface Likeness {
  person: Person;
  p: number;
}
/** Everybody who may be somebody else on the list, with whom, the likeliest first. Pure. */
export function mayBeOne(resolved: Pick<Resolved, 'people' | 'open'>): Map<Person, Likeness[]> {
  const of = new Map(resolved.people.flatMap((p) => p.places.map((x) => [x.row.id, p] as const)));
  const out = new Map<Person, Likeness[]>();
  const put = (x: Person, y: Person, p: number) => {
    const all = out.get(x) ?? [];
    if (!all.some((l) => l.person === y))
      out.set(
        x,
        [...all, { person: y, p }].sort((a, b) => b.p - a.p),
      );
  };
  for (const { a, b, p } of resolved.open) {
    const [x, y] = [of.get(a), of.get(b)];
    if (!x || !y || x === y) continue;
    put(x, y, p);
    put(y, x, p);
  }
  return out;
}

/** Every pair of what is said of the one and of the other: that two are not one person has to hold for all of it. */
export const pairsOf = (x: Person, y: Person): Array<[string, string]> =>
  x.places.flatMap((a) => y.places.map((b): [string, string] => [a.row.id, b.row.id]));

export async function settle(
  kind: 'person' | 'unit',
  pairs: ReadonlyArray<readonly [string, string]>,
  same: boolean,
  userId: string,
): Promise<void> {
  const rows = pairs.map(([x, y]) => {
    const [a, b] = kind === 'unit' ? [plain(x), y] : x < y ? [x, y] : [y, x];
    return { id: randomId('pst'), kind, a, b, same, user_id: userId };
  });
  if (!rows.length) return;
  await sql`
    insert into people_settled ${sql(rows)}
    on conflict (kind, a, b) do update set same = excluded.same, user_id = excluded.user_id, created_at = now()`;
  forgetKept();
}

/** What was settled of a person, to be taken back: they are reckoned anew from what the sources say. */
export async function unsettle(ids: readonly string[]): Promise<void> {
  await sql`delete from people_settled where id = any(${[...ids]})`;
  forgetKept();
}
