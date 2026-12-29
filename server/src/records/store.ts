/**
 * The cases a reader may see (records, migration 061), put together from every source of theirs that tells them, with
 * what they come to: who raised most, what about, how many are still open.
 *
 * Everything is worked out from the sources this reader may read and from nothing else: two readers who see different
 * sources see different counts, and neither is told that there are others. A theme is a name made from the cases of one
 * set of readers and is given only with those.
 */
import { SHOWN, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { mayKnow } from '../search/linked.ts';
import { keptByScope } from '../util/scoped.ts';
import { normName } from '../util/text.ts';
import type { Field, Material } from './check.ts';
import { casesTold } from './same.ts';

const FRESH_MS = 60_000;
const STALE_MS = 10 * 60_000;
/** Cases a wiki's list is made from, at the most, the newest first. */
const RECORDS_MOST = 100_000;

export interface CaseSource {
  record_id: string;
  document_id: string;
  title: string;
  /** The heading of the form it is written on, where the source goes by the name of its case. */
  printed?: string | null;
  passages: number[];
}
/** A case, from all the sources of the reader's that tell it. */
export interface KnownCase {
  id: string;
  kind: string;
  /** What other sources that tell it call it: a "request" of the register is a "question" in the minutes of the meeting. */
  also: string[];
  title: string;
  raised_by: string | null;
  raised_norm: string | null;
  role: string | null;
  raised_on: string | null;
  asked: string | null;
  outcome: string | null;
  outcome_on: string | null;
  handled_by: string | null;
  state: 'open' | 'done' | null;
  theme: string | null;
  /** What its theme comes under, where the themes are too many to take in. */
  area: string | null;
  fields: Field[];
  materials: Array<Material & { document_id: string }>;
  sources: CaseSource[];
}

interface Row extends Omit<KnownCase, 'also' | 'materials' | 'sources'> {
  document_id: string;
  document_title: string;
  /** Whether its source is shown: one that is only worked from is told of by nothing here. */
  shown: boolean;
  printed: string | null;
  materials: Material[];
  passages: number[];
  listed: boolean;
  among: number;
}

const kept = keptByScope<KnownCase[]>(FRESH_MS, STALE_MS, 50);

/** Every case this reader may read of, the newest first. */
export const casesFor = (viewer: Viewer): Promise<KnownCase[]> =>
  kept.get(viewerScope(viewer), () => readCases(viewer));

/** Whether there is any case this reader may read of. */
export async function hasCases(viewer: Viewer): Promise<boolean> {
  const [any] = await sql`
    select 1 from records r join documents d on d.id = r.document_id and d.current_version_id = r.version_id
    where ${mayKnow(viewer)} limit 1`;
  return !!any;
}

async function readCases(viewer: Viewer): Promise<KnownCase[]> {
  const rows = await sql<Row[]>`
    select r.id, r.kind, r.title, r.raised_by, r.raised_norm, r.role, r.raised_on, r.asked, r.outcome, r.outcome_on, r.handled_by,
           r.state, t.name as theme, t.area, r.fields, r.materials, r.passages, r.listed, d.id as document_id, d.title as document_title, ${SHOWN} as shown,
           -- The heading printed on its form, where its case has given the source a name of its own (task.ts, titleByCase).
           v.meta -> 'titles' ->> 'was' as printed,
           count(*) over (partition by r.version_id)::int as among
    from records r join documents d on d.id = r.document_id and d.current_version_id = r.version_id
    join document_versions v on v.id = r.version_id
    left join record_themes t on t.id = r.theme_id and t.audience_id = readers_of(d.audience_id) and t.level = d.level
    where ${mayKnow(viewer)} order by r.raised_on desc nulls last, r.id limit ${RECORDS_MOST}`;
  const rank = (names: Array<string | null>) => new Map(tallied(names).map(({ name }, n) => [name, n]));
  const usual = {
    kind: rank(rows.map((r) => r.kind)),
    theme: rank(rows.map((r) => r.theme)),
    handler: new Map(tallied(rows.map((r) => r.handled_by)).map(({ name, count }) => [name, count])),
  };
  return withRoles(casesTold(rows).map((told) => oneOf(told, usual))).sort(
    (a, b) => (b.raised_on ?? '').localeCompare(a.raised_on ?? '') || a.id.localeCompare(b.id),
  );
}

/** The first that says anything, of the tellings of a case in order: its own paper before a register's row. */
const first = <K extends keyof Row>(rows: Row[], key: K): Row[K] =>
  rows.find((r) => r[key] !== null && r[key] !== '')?.[key] ?? rows[0]![key];

const compiled = (r: Pick<Row, 'listed' | 'among'>): boolean => !r.listed && r.among > 1;

/**
 * What the tellings of a case call it, the word most records go by first. Taken from the first of them, a case kept in the
 * register of requests and told again among the questions of a meeting was a request no more, and the requests counted
 * seven short of the register.
 */
export const kindsOf = (called: readonly string[], usual: ReadonlyMap<string, number>): string[] =>
  [...new Set(called.filter(Boolean))].sort((a, b) => (usual.get(a) ?? 0) - (usual.get(b) ?? 0));

/** Of the tellings of a case, the one whose theme most records have. */
const themedAsMost = (rows: Row[], usual: ReadonlyMap<string, number>): Row => {
  const rank = (r: Row) => usual.get(r.theme ?? '') ?? Number.POSITIVE_INFINITY;
  return rows.reduce((a, b) => (rank(b) < rank(a) ? b : a));
};

/**
 * Who dealt with a case, as most cases are told of it: a register says "Finance" for a matter whose own paper has only
 * the letterhead of the whole library, and counted by desk it was the library's one case beside Finance's two. Of names
 * as frequent as each other, the first; the office a compilation names once at its top put it together, and comes last.
 */
export function handlerOf(
  rows: ReadonlyArray<Pick<Row, 'handled_by' | 'listed' | 'among'>>,
  told: ReadonlyMap<string, number>,
): string | null {
  const own = rows.filter((r) => !compiled(r) && r.handled_by);
  return (own.length ? own : rows)
    .flatMap((r) => r.handled_by || [])
    .reduce<string | null>((a, b) => (a !== null && (told.get(a) ?? 0) >= (told.get(b) ?? 0) ? a : b), null);
}

/**
 * The boxes of one telling of a case, without the one that names another desk than the case is given to: the office that
 * put a compilation together stands in a box of each of its cases, and asked for the cases of that office a query went by it.
 */
export const boxesKept = (r: Pick<Row, 'fields' | 'handled_by'>, handler: string | null): Field[] =>
  !r.handled_by || r.handled_by === handler
    ? r.fields
    : r.fields.filter((f) => normName(f.value) !== normName(r.handled_by ?? ''));

/**
 * The office of whoever raised a case as the fullest of their cases writes it: "member" on one form, "member, Works
 * Committee" on the next and nothing in the register were three offices of one person, and a count by office gave each a
 * row. Somebody written with two that do not hold each other is left as each case has them. Pure.
 */
export function withRoles<T extends Pick<KnownCase, 'raised_norm' | 'role'>>(cases: readonly T[]): T[] {
  const roles = new Map<string, Set<string>>();
  for (const { raised_norm, role } of cases)
    if (raised_norm && role) roles.set(raised_norm, (roles.get(raised_norm) ?? new Set()).add(role));
  const full = new Map<string, string>();
  for (const [who, written] of roles) {
    const longest = [...written].reduce((a, b) => (normName(b).length > normName(a).length ? b : a));
    if ([...written].every((x) => normName(longest).includes(normName(x)))) full.set(who, longest);
  }
  return cases.map((c) => {
    const role = full.get(c.raised_norm ?? '');
    return role && role !== c.role ? { ...c, role } : c;
  });
}

function oneOf(rows: Row[], usual: Record<'kind' | 'theme' | 'handler', ReadonlyMap<string, number>>): KnownCase {
  const open = rows.filter((r) => r.shown);
  const [kind = '', ...also] = kindsOf(
    rows.map((r) => r.kind),
    usual.kind,
  );
  // The register's word for a matter and not the paper's own: seven cases of one were six of it and one of another.
  const about = themedAsMost(rows, usual.theme);
  const handler = handlerOf(rows, usual.handler);
  return {
    id: rows[0]!.id,
    kind,
    also,
    title: first(rows, 'title'),
    raised_by: first(rows, 'raised_by'),
    raised_norm: first(rows, 'raised_norm'),
    role: first(rows, 'role'),
    raised_on: first(rows, 'raised_on'),
    asked: first(rows, 'asked'),
    outcome: first(rows, 'outcome'),
    outcome_on: first(rows, 'outcome_on'),
    handled_by: handler,
    // A register not brought up to date still says "open" of a case whose answer lies beside it.
    state: rows.some((r) => r.state === 'done') ? 'done' : first(rows, 'state'),
    theme: about.theme,
    area: about.area,
    fields: rows
      .flatMap((r) => boxesKept(r, handler))
      .filter((f, i, all) => all.findIndex((x) => x.name === f.name && x.value === f.value) === i),
    materials: open.flatMap((r) => r.materials.map((m) => ({ ...m, document_id: r.document_id }))),
    sources: open.map((r) => ({
      record_id: r.id,
      document_id: r.document_id,
      title: r.document_title,
      printed: r.printed,
      passages: r.passages,
    })),
  };
}

/** Cases of one sort, as a platform that asks the wiki for somebody is told of them before it asks. */
export interface KindHeld {
  kind: string;
  count: number;
  open: number;
  /** The first and the last day any of them was raised, as far as it is known. */
  from: string | null;
  to: string | null;
  /** The sources that tell most of them. */
  sources: string[];
}
const KINDS_HELD = 12;
const SOURCES_HELD = 3;

/**
 * What sorts of cases there are to ask about, the most first. "How many are still open?" says of what neither in words nor
 * by what was said before it: whoever is to answer has to know that there is a register, or asks back. Pure.
 */
export function kindsHeld(cases: readonly KnownCase[]): KindHeld[] {
  return tallied(cases.map((c) => c.kind))
    .slice(0, KINDS_HELD)
    .map(({ name, count }) => {
      const of = cases.filter((c) => c.kind === name);
      const days = of.flatMap((c) => c.raised_on ?? []).sort();
      return {
        kind: name,
        count,
        open: of.filter((c) => c.state === 'open').length,
        from: days[0] ?? null,
        to: days.at(-1) ?? null,
        sources: tallied(of.flatMap((c) => [...new Set(c.sources.map((s) => s.title))]))
          .slice(0, SOURCES_HELD)
          .map((s) => s.name),
      };
    });
}

export interface Tally {
  name: string;
  count: number;
}
/** How many times each name stands in a list, the most first. Pure. */
export const tallied = (names: Array<string | null | undefined>): Tally[] => {
  const n = new Map<string, number>();
  for (const x of names) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
};
