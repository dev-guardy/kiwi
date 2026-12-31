/**
 * Every space there is, for whoever runs the wiki. People make them as they need them, so there come to be many: they
 * are found by their name or their owner's, put in order by when they were last used or how much they hold, and told
 * apart by what wants doing (nobody has used one for a season, whoever owned one has left, one is in the trash).
 * Which there are and whose is an administrator's to know; what is in one is read inside it (spaces/store.ts).
 */
import { sql } from '../db.ts';

/** A space nobody in it has used for this many days is shown among the unused. */
export const IDLE_DAYS = 90;

export const LISTS = ['all', 'idle', 'ownerless', 'removed'] as const;
export type SpaceList = (typeof LISTS)[number];
export const ORDERS = ['used', 'name', 'size', 'made'] as const;
export type SpaceOrder = (typeof ORDERS)[number];

export interface ListedSpace {
  id: string;
  name: string;
  description: string;
  created_at: Date;
  removed_at: Date | null;
  /** When somebody in it last went into it or put a file in it. */
  used_at: Date;
  owners: { name: string; login: string }[];
  members: number;
  files: number;
  bytes: number;
}

export interface SpaceDirectory {
  spaces: ListedSpace[];
  /** How many this list has with what is looked for, and how many each list has without. */
  total: number;
  counts: Record<SpaceList, number>;
  bytes: number;
}

const ORDER_BY: Record<SpaceOrder, ReturnType<typeof sql>> = {
  used: sql`used_at desc, id`,
  name: sql`lower(name), id`,
  size: sql`bytes desc, files desc, id`,
  made: sql`created_at desc, id`,
};
const IN_LIST: Record<SpaceList, ReturnType<typeof sql>> = {
  all: sql`removed_at is null`,
  idle: sql`removed_at is null and used_at < now() - make_interval(days => ${IDLE_DAYS})`,
  ownerless: sql`removed_at is null and owners = '[]'::jsonb`,
  removed: sql`removed_at is not null`,
};

/** How many there are, those taken away left out. */
export async function countSpaces(): Promise<number> {
  const [c] = await sql<{ n: number }[]>`
    select count(*)::int as n from collections where kind = 'space' and removed_at is null`;
  return c!.n;
}

export async function spaceDirectory(o: {
  list: SpaceList;
  order: SpaceOrder;
  q: string;
  limit: number;
  offset: number;
}): Promise<SpaceDirectory> {
  const all = sql`
    select c.id, c.name, c.description, c.created_at, c.removed_at,
           greatest(c.used_at, c.created_at, f.added_at) as used_at,
           coalesce(m.owners, '[]'::jsonb) as owners, coalesce(m.n, 0) as members,
           coalesce(f.files, 0) as files, coalesce(f.bytes, 0) as bytes
    from collections c
    left join (select m.space_id, count(*)::int as n,
                      jsonb_agg(jsonb_build_object('name', u.name, 'login', u.login) order by m.added_at)
                        filter (where m.role = 'owner' and not u.disabled) as owners
               from space_members m left join users u on m.principal = 'user:' || u.id group by m.space_id) m on m.space_id = c.id
    left join (select coalesce(d.collection_id, v.collection_id) as space_id, count(distinct coalesce(v.document_id, v.id))::int as files,
                      sum(v.bytes) as bytes, max(v.created_at) as added_at
               from document_versions v left join documents d on d.id = v.document_id group by 1) f on f.space_id = c.id
    where c.kind = 'space'`;
  const like = `%${o.q
    .trim()
    .toLowerCase()
    .normalize('NFC')
    .replace(/[\\%_]/g, '\\$&')}%`;
  const found = o.q.trim()
    ? sql`(lower(name) like ${like} or lower(description) like ${like}
           or exists (select 1 from jsonb_array_elements(owners) w where lower(w->>'name') like ${like} or lower(w->>'login') like ${like}))`
    : sql`true`;
  const [rows, [sum]] = await Promise.all([
    sql<(Omit<ListedSpace, 'bytes'> & { bytes: string; total: number })[]>`
      with s as (${all})
      select *, count(*) over ()::int as total from s where ${IN_LIST[o.list]} and ${found}
      order by ${ORDER_BY[o.order]} limit ${o.limit} offset ${o.offset}`,
    sql<(Record<SpaceList, number> & { bytes: string })[]>`
      with s as (${all})
      select count(*) filter (where ${IN_LIST.all})::int as all, count(*) filter (where ${IN_LIST.idle})::int as idle,
             count(*) filter (where ${IN_LIST.ownerless})::int as ownerless,
             count(*) filter (where ${IN_LIST.removed})::int as removed, coalesce(sum(bytes), 0) as bytes from s`,
  ]);
  const { bytes, ...counts } = sum!;
  return {
    spaces: rows.map(({ total: _t, ...r }) => ({ ...r, bytes: Number(r.bytes) })),
    total: rows[0]?.total ?? 0,
    counts,
    bytes: Number(bytes),
  };
}
