/**
 * The directory a reader may see (people/): everybody, every unit and every post their own sources tell of, put together
 * for them and kept while nothing changes. A source that is worked from and not shown tells of them like any other, and
 * is named nowhere (shownSource). Two readers who may read different sources see different people, or the same
 * one with different numbers, and neither is told that there is more.
 */
import { SHOWN, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import type { DocumentProfile } from '../ingest/profile.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { mayKnow } from '../search/linked.ts';
import { localDay } from '../util/day.ts';
import { inTurns } from '../util/in-turns.ts';
import { keptByScope } from '../util/scoped.ts';
import { columnsAlike } from './columns.ts';
import { dateOf } from './date.ts';
import { compiling, type Directory } from './find.ts';
import { formsKnown } from './forms.ts';
import { learnGrades } from './grades.ts';
import type { Decided } from './identity.ts';
import { linesNamed } from './labels.ts';
import { daysTaken } from './now.ts';
import { hear, partsOf } from './parts.ts';
import { type Resolved, type Row, resolving, type Source } from './resolve.ts';
import type { RoleSaid, Seat, UnitSaid } from './said.ts';
import { plain, wordsOf } from './short.ts';

const FRESH_MS = 60_000;
const STALE_MS = 10 * 60_000;
/** Rows a directory is made from, at the most, the newest sources first. */
const ROWS_MOST = 200_000;

export interface Known {
  directory: Directory;
  resolved: Resolved;
  sources: ReadonlyMap<string, Source>;
  /** All that is said, and where each stands in it. */
  rows: readonly Row[];
  order: ReadonlyMap<string, number>;
  parts: Map<string, string[]>;
  /** What people settled, of all there is: only what names rows of these sources concerns this reader. */
  settled: readonly Settled[];
  today: string;
}

const kept = keptByScope<Known>(FRESH_MS, STALE_MS, 50);

export const directoryFor = (viewer: Viewer): Promise<Known> =>
  kept.get(viewerScope(viewer), async () => {
    const scope = viewerScope(viewer);
    const state = await stateOf(viewer);
    const had = same.get(scope);
    const fits = had?.state === state && had.known.today === localDay() && Date.now() - had.at < SAME_MS;
    const known = fits ? had.known : await put(await said(sql`${mayKnow(viewer)}`));
    if (!fits) {
      same.delete(scope);
      if (same.size >= SCOPES_MOST) same.delete(same.keys().next().value!);
      same.set(scope, { state, known, at: Date.now() });
    }
    void learnGrades(known);
    return known;
  });

/**
 * The directory of each set of rights as it was last put together, and what it was made from. What is reckoned from one
 * (its calendar, its tables, what its names mean) goes with it: so it is made again when something it is made from has
 * changed, and once an hour for what a service that was down has left out.
 */
const same = new Map<string, { state: string; known: Known; at: number }>();
const SAME_MS = 60 * 60_000;
const SCOPES_MOST = 50;
async function stateOf(viewer: Viewer): Promise<string> {
  const [row] = await sql<{ state: string }[]>`
    select concat_ws('/',
      (select md5(string_agg(x.one, '|' order by x.one)) from (
         select concat_ws('~', d.id, v.id, d.title, d.audience_id, d.level, g.read_at, v.effective_date, v.issued_date,
                          f.profile -> 'dates', f.profile -> 'issuer') as one
         from people_readings g join document_versions v on v.id = g.version_id
         join documents d on d.id = v.document_id and d.current_version_id = v.id
         left join document_profiles f on f.version_id = v.id where g.found > 0 and ${mayKnow(viewer)}) x),
      (select md5(string_agg(concat_ws('~', id, same), '|' order by id)) from people_settled),
      (select concat(count(*), '~', max(asked_at)) from people_name_forms)) as state`;
  return row!.state;
}

/** Questions whose words are kept with a directory. */
const HEARD_MOST = 500;
/** The names a question is made of, taken apart as the directory's own were (find.ts asks for them). */
export async function askedOf(known: Known, query: string): Promise<void> {
  const { heard } = known.directory;
  if (heard.has(query)) return;
  const words = await hear(query);
  const names = [...wordsOf(query), ...[...words.values()].flatMap((h) => h.stems), query];
  const missing = names.filter((w) => !known.parts.has(w));
  if (missing.length) for (const [k, v] of await partsOf(missing)) known.parts.set(k, v);
  if (heard.size >= HEARD_MOST) heard.delete(heard.keys().next().value!);
  heard.set(query, words);
}

interface SaidRow {
  id: string;
  document_id: string;
  kind: Row['kind'];
  said: Row['said'];
  over: string[] | null;
  title: string;
  profile: DocumentProfile | null;
  issued: string | null;
  as_of: string | null;
  pictured: boolean;
  shown: boolean;
  brought: string;
}
type Condition = ReturnType<typeof sql>;

const said = (which: Condition) => sql<SaidRow[]>`
  select p.document_id || ':' || p.id as id, p.document_id, p.kind, p.said, s.path || s.label as over, d.title, f.profile,
         coalesce(v.effective_date, v.issued_date)::text as issued, g.as_of,
         v.created_at::date::text as brought,
         s.kind = 'figure' or exists (
           select 1 from version_segments vs join passage_quality q on q.version_id = vs.version_id and q.ordinal = vs.ordinal
           where vs.version_id = p.version_id and vs.segment_id = p.segment_id and 'from_picture' = any(q.flags)) as pictured,
         ${SHOWN} as shown
  from people_said p join documents d on d.id = p.document_id and d.current_version_id = p.version_id
  join document_versions v on v.id = p.version_id left join segments s on s.id = p.segment_id
  left join document_profiles f on f.version_id = p.version_id left join people_readings g on g.version_id = p.version_id
  where ${which} order by d.created_at desc, p.document_id, p.ordinal limit ${ROWS_MOST}`;

async function put(rows: readonly SaidRow[]): Promise<Known> {
  oneNameEach(rows);
  linesNamed(rows.flatMap((r) => (r.kind === 'seat' ? [r.said as Seat] : [])));
  const sources = new Map<string, Source>();
  for (const r of rows) {
    const had = sources.get(r.document_id);
    if (had) had.pictured &&= r.pictured;
    else
      sources.set(r.document_id, {
        id: r.document_id,
        title: r.title,
        date: dateOf(r.profile) ?? r.issued ?? r.as_of,
        issuer: r.profile?.issuer?.value ?? null,
        shown: r.shown,
        pictured: r.pictured,
        brought: r.brought,
      });
  }
  const names = new Set<string>();
  const name = (n: string | null | undefined) => {
    if (n) for (const x of [n.trim(), ...n.split(/\s+/)]) if (x) names.add(x);
  };
  for (const r of rows) {
    if (r.kind === 'seat') {
      const s = r.said as Extract<Row, { kind: 'seat' }>['said'];
      s.units.forEach(name);
      if (!s.person) name(s.post);
      for (const x of [s.post, s.rank]) if (x) names.add(x);
      for (const t of s.traits) names.add(t.value);
    }
    if (r.kind === 'unit') {
      const u = r.said as UnitSaid;
      [u.name, u.under, ...u.short, ...u.was].forEach(name);
    }
    if (r.kind === 'role') names.add((r.said as RoleSaid).name);
  }
  const [parts, settled, forms] = await Promise.all([
    partsOf(names),
    sql<Settled[]>`select id, kind, a, b, same from people_settled`,
    formsKnown(),
  ]);
  const today = localDay();
  const all = rows.map(({ id, document_id, kind, said, over }) => ({ id, document_id, kind, said, over }) as Row);
  const resolved = await inTurns(
    resolving([...all, ...namesSettled(settled, names)], sources, parts, { decided: settledOf(settled), forms }),
  );
  const taken = daysTaken(resolved.people, sources, new Map(rows.map((r) => [r.document_id, r.brought])));
  for (const [id, day] of taken) sources.get(id)!.taken = day;
  const order = new Map(all.map((r, i) => [r.id, i]));
  return {
    directory: await inTurns(compiling(resolved, sources, parts, today)),
    resolved,
    sources,
    rows: all,
    order,
    parts,
    settled,
    today,
  };
}

/** What people are told by, under one name in all the lists that tell it (columns.ts). */
function oneNameEach(rows: readonly SaidRow[]): void {
  const seats = rows.flatMap((r) => (r.kind === 'seat' ? [{ list: r.document_id, said: r.said as Seat }] : []));
  const alike = columnsAlike(seats.flatMap(({ list, said }) => said.traits.map((t) => ({ list, ...t }))));
  if (alike.size)
    for (const { said } of seats) for (const t of said.traits) t.name = alike.get(plain(t.name)) ?? t.name;
}

export interface Settled {
  id: string;
  kind: 'person' | 'unit';
  a: string;
  b: string;
  same: boolean;
}
const settledOf = (all: readonly Settled[]): Decided => {
  const by = new Map(all.filter((s) => s.kind === 'person').map((s) => [`${s.a}\n${s.b}`, s.same]));
  if (!by.size) return () => undefined;
  return (a, b) => {
    const same = by.get(a.id < b.id ? `${a.id}\n${b.id}` : `${b.id}\n${a.id}`);
    return same === undefined ? undefined : same ? 'same' : 'other';
  };
};
/** A short name that was settled, as if a source had said it; only where the reader's own sources have both names. */
function namesSettled(all: readonly Settled[], names: ReadonlySet<string>): Row[] {
  const known = new Set([...names].map(plain));
  return all.flatMap((s, i): Row[] => {
    const path = s.b.split('>');
    const name = path.at(-1)!;
    if (s.kind !== 'unit' || !s.same || !known.has(plain(name)) || !known.has(plain(s.a))) return [];
    return [
      {
        id: `settled:${i}`,
        document_id: 'settled',
        kind: 'unit',
        said: { segment_id: '', name, under: path.at(-2) ?? null, short: [s.a], was: [] },
      },
    ];
  });
}

/** Whether a reader's sources name a day for anything. */
export async function hasDates(viewer: Viewer): Promise<boolean> {
  const [any] = await sql`
    select 1 from people_said p join documents d on d.id = p.document_id and d.current_version_id = p.version_id
    where p.kind = 'duty' and jsonb_array_length(p.said -> 'due') > 0 and ${mayKnow(viewer)} limit 1`;
  return !!any;
}

/** Whether a reader's sources tell of anybody. */
export async function hasPeople(viewer: Viewer): Promise<boolean> {
  const [any] = await sql`
    select 1 from people_said p join documents d on d.id = p.document_id and d.current_version_id = p.version_id
    where p.kind = 'seat' and p.said ->> 'person' is not null and ${mayKnow(viewer)} limit 1`;
  return !!any;
}
