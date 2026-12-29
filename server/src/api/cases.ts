/**
 * The cases a reader's sources report (records/), as a list that can be narrowed and as what they come to: who raised how
 * many, about what, when, and which are still open. Every figure is counted from this reader's own cases, so nothing
 * here says that others see more; a reader with none is told there are none, whatever the reason.
 */
import { Hono } from 'hono';
import type { Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import type { MaterialKind } from '../records/check.ts';
import { casesFor, type KnownCase, type Tally, tallied } from '../records/store.ts';
import { csvOf } from '../util/csv.ts';
import { normForHash } from '../util/text.ts';
import type { Env } from './context.ts';

/** What the list can be narrowed to; what is left out narrows nothing. */
export interface CasesAsked {
  /** The person or office that raised it, by the name they are compared by. */
  who?: string;
  theme?: string;
  /** What several themes come under. */
  area?: string;
  office?: string;
  kind?: string;
  state?: string;
  /** A year or a month: "2025", "2025-03". */
  on?: string;
  /** Words looked for in what was asked, answered and called. */
  q?: string;
}
const ASKED = ['who', 'area', 'theme', 'office', 'kind', 'state', 'on', 'q'] as const;

export interface Period {
  period: string;
  count: number;
}
export interface PersonTally extends Tally {
  /** What `?who=` takes for them. */
  who: string;
}

const PAGE = 30;
const FACET_MOST = 60;
const CSV_MOST = 50_000;
/** Years that a list may span and still be drawn month by month. */
const YEARS_BY_MONTH = 2;

export const cases = new Hono<Env>();

const askedOf = (query: (name: string) => string | undefined): CasesAsked =>
  Object.fromEntries(ASKED.flatMap((k) => (query(k)?.trim() ? [[k, query(k)!.trim().slice(0, 200)]] : [])));

/** The cases that fit, all of what is asked or all but one part of it. Pure. */
export function narrowed(all: readonly KnownCase[], asked: CasesAsked, but?: keyof CasesAsked): KnownCase[] {
  const want = { ...asked, ...(but ? { [but]: undefined } : {}) };
  const words = (want.q ?? '').split(/\s+/).map(normForHash).filter(Boolean);
  return all.filter((c) => {
    if (want.who && c.raised_norm !== want.who) return false;
    if (want.theme && c.theme !== want.theme) return false;
    if (want.area && c.area !== want.area) return false;
    if (want.office && c.handled_by !== want.office) return false;
    if (want.kind && c.kind !== want.kind && !c.also.includes(want.kind)) return false;
    if (want.state && c.state !== want.state) return false;
    if (want.on && !c.raised_on?.startsWith(want.on)) return false;
    if (!words.length) return true;
    const said = normForHash([c.title, c.raised_by, c.theme, c.area, c.asked, c.outcome].filter(Boolean).join(' '));
    return words.every((w) => said.includes(w));
  });
}

/**
 * How many there were in each month, or in each year where they span more than can be told by months; those with none
 * between the first and the last are there with none. Within a year asked for, its months. Pure.
 */
export function periodsOf(all: readonly KnownCase[], year?: string): Period[] {
  const days = all.flatMap((c) => (c.raised_on && (!year || c.raised_on.startsWith(year)) ? [c.raised_on] : []));
  if (!days.length) return [];
  const years = [...new Set(days.map((d) => Number(d.slice(0, 4))))].sort((a, b) => a - b);
  const byMonth = years.at(-1)! - years[0]! < YEARS_BY_MONTH && days.some((d) => d.length >= 7);
  const count = (p: string) => days.filter((d) => d.startsWith(p)).length;
  if (!byMonth)
    return Array.from({ length: years.at(-1)! - years[0]! + 1 }, (_, i) => String(years[0]! + i)).map((period) => ({
      period,
      count: count(period),
    }));
  const months = days
    .filter((d) => d.length >= 7)
    .map((d) => d.slice(0, 7))
    .sort();
  const place = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
  const [first, last] = [place(months[0]!), place(months.at(-1)!)];
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const period = `${Math.floor((first + i) / 12)}-${String(((first + i) % 12) + 1).padStart(2, '0')}`;
    return { period, count: count(period) };
  });
}

/** Those who raised cases, by the name each is written with most. Pure. */
export function peopleOf(all: readonly KnownCase[]): PersonTally[] {
  const names = new Map<string, Array<string | null>>();
  for (const c of all) if (c.raised_norm) names.set(c.raised_norm, [...(names.get(c.raised_norm) ?? []), c.raised_by]);
  return tallied(all.map((c) => c.raised_norm)).map((t) => ({
    who: t.name,
    name: tallied(names.get(t.name) ?? [])[0]?.name ?? t.name,
    count: t.count,
  }));
}

export interface CaseMaterialView {
  name: string;
  as: MaterialKind;
  document_id: string;
  /** The passage it stands in, where the source has it; `picture` where that passage is one. */
  segment_id: string | null;
  picture: boolean;
}
export interface CaseView extends Omit<KnownCase, 'materials' | 'sources' | 'raised_norm'> {
  who: string | null;
  materials: CaseMaterialView[];
  sources: Array<{ document_id: string; title: string; segment_id: string | null }>;
}

/** Cases with the passages they stand in, for links. The cases are the reader's own, and so are their sources. */
async function viewed(list: readonly KnownCase[]): Promise<CaseView[]> {
  const documents = [...new Set(list.flatMap((c) => c.sources.map((s) => s.document_id)))];
  const ordinals = [
    ...new Set(list.flatMap((c) => [...c.sources.flatMap((s) => s.passages), ...c.materials.map((m) => m.at ?? -1)])),
  ].filter((o) => o >= 0);
  const rows =
    documents.length && ordinals.length
      ? await sql<{ document_id: string; ordinal: number; segment_id: string; picture: boolean }[]>`
          select d.id as document_id, vs.ordinal, vs.segment_id, s.media_id is not null as picture
          from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
          where d.id = any(${documents}) and vs.ordinal = any(${ordinals})`
      : [];
  const at = new Map(rows.map((r) => [`${r.document_id} ${r.ordinal}`, r]));
  return list.map(({ materials, sources, raised_norm, ...c }) => ({
    ...c,
    who: raised_norm,
    materials: materials.map((m) => {
      const passage = m.at === null ? undefined : at.get(`${m.document_id} ${m.at}`);
      return {
        name: m.name,
        as: m.as,
        document_id: m.document_id,
        segment_id: passage?.segment_id ?? null,
        picture: passage?.picture ?? false,
      };
    }),
    sources: sources.map((s) => ({
      document_id: s.document_id,
      title: s.title,
      segment_id: at.get(`${s.document_id} ${s.passages[0]}`)?.segment_id ?? null,
    })),
  }));
}

/** What cases there are of a name: a person who raised some, or a matter that some were about. */
export interface CasesNamed {
  by: 'who' | 'theme';
  /** What `/cases?who=` or `/cases?theme=` takes. */
  key: string;
  name: string;
  total: number;
  open: number;
  last: string | null;
  /** What they were about most, or who raised them most, with what the list is narrowed to them by. */
  most: Array<Tally & { key: string; by: 'who' | 'theme' | 'area' }>;
}

/** A name is told of a page or a search where there are this many cases of it. */
const NAMED_FROM = 2;
const MOST = 4;

/** Whether a text says a name: anywhere in it, but in letters that words are set apart by, not inside another word. */
function saysName(text: string, name: string): boolean {
  const words = name
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const apart = (edge: string, side: string) =>
    /[\p{Script=Latin}\d]/u.test(edge) ? `(?${side}[\\p{Script=Latin}\\d])` : '';
  return new RegExp(
    `${apart(name.trim()[0]!, '<!')}${words.join('\\s*')}${apart(name.trim().at(-1)!, '!')}`,
    'iu',
  ).test(text);
}

/**
 * The person or the matter a text names, as far as this reader's cases know one: the title of a page (`whole`), or what
 * was typed into the search. The longest name said is the one meant. Pure.
 */
export function namedIn(all: readonly KnownCase[], text: string, whole = false): CasesNamed | null {
  const said = normForHash(text);
  const names = (name: string): boolean =>
    normForHash(name).length > 1 && (whole ? said === normForHash(name) : saysName(text, name));
  const longest = (a: { name: string }, b: { name: string }) => b.name.length - a.name.length;
  const person = peopleOf(all)
    .filter((p) => names(p.name))
    .sort(longest)[0];
  const theme = person
    ? undefined
    : tallied(all.map((c) => c.theme))
        .filter((t) => names(t.name))
        .sort(longest)[0];
  const found = person ?? theme;
  if (!found || found.count < NAMED_FROM) return null;
  const mine = all.filter((c) => (person ? c.raised_norm === person.who : c.theme === found.name));
  return {
    by: person ? 'who' : 'theme',
    key: person?.who ?? found.name,
    name: found.name,
    total: mine.length,
    open: mine.filter((c) => c.state === 'open').length,
    last: mine[0]?.raised_on ?? null,
    most: (person
      ? aboutMost(mine)
      : peopleOf(mine).map(({ who, ...x }) => ({ key: who, by: 'who' as const, ...x }))
    ).slice(0, MOST),
  };
}

/** What some cases are about: by theme where the same thing comes up again, by area where every one is of its own. */
function aboutMost(some: readonly KnownCase[]): CasesNamed['most'] {
  const [themes, areas] = [tallied(some.map((c) => c.theme)), tallied(some.map((c) => c.area))];
  const by = (themes[0]?.count ?? 0) < NAMED_FROM && (areas[0]?.count ?? 0) >= NAMED_FROM ? 'area' : 'theme';
  return (by === 'area' ? areas : themes).map((x) => ({ key: x.name, by, ...x }));
}

export const casesNamedIn = async (viewer: Viewer, text: string, whole = false): Promise<CasesNamed | null> =>
  namedIn(await casesFor(viewer), text, whole);

cases.get('/cases', async (c) => {
  const all = await casesFor(c.get('viewer'));
  const asked = askedOf((k) => c.req.query(k));
  const found = narrowed(all, asked);
  const from = Math.max(0, Math.trunc(Number(c.req.query('offset'))) || 0);
  const rows = found.slice(from, from + PAGE);
  const next = from + PAGE < found.length ? from + PAGE : null;
  if (from) return c.json({ cases: await viewed(rows), next });
  const facet = (key: 'area' | 'theme' | 'office' | 'kind', of: (k: KnownCase) => string | null | string[]) =>
    tallied(narrowed(all, asked, key).flatMap(of)).slice(0, FACET_MOST);
  return c.json({
    all: all.length,
    total: found.length,
    open: found.filter((k) => k.state === 'open').length,
    asked,
    // The name of the person the list is narrowed to, as it is written.
    who: asked.who ? (peopleOf(all).find((p) => p.who === asked.who)?.name ?? null) : null,
    facets: {
      people: peopleOf(narrowed(all, asked, 'who')).slice(0, FACET_MOST),
      areas: facet('area', (k) => k.area),
      themes: facet('theme', (k) => k.theme),
      offices: facet('office', (k) => k.handled_by),
      kinds: facet('kind', (k) => [k.kind, ...k.also]),
    },
    periods: periodsOf(narrowed(all, asked, 'on'), asked.on?.slice(0, 4)),
    cases: await viewed(rows),
    next,
  });
});

/** The same list as a table for a spreadsheet, whole. */
cases.get('/cases.csv', async (c) => {
  const t = c.get('t');
  const found = narrowed(
    await casesFor(c.get('viewer')),
    askedOf((k) => c.req.query(k)),
  ).slice(0, CSV_MOST);
  const head = (
    [
      'on',
      'who',
      'role',
      'kind',
      'title',
      'area',
      'theme',
      'asked',
      'outcome',
      'settled',
      'by',
      'state',
      'came',
      'source',
    ] as const
  ).map((k) => t(`api.cases.${k}`));
  const body = csvOf([
    head,
    ...found.map((k) => [
      k.raised_on,
      k.raised_by,
      k.role,
      [k.kind, ...k.also].join(', '),
      k.title,
      k.area,
      k.theme,
      k.asked,
      k.outcome,
      k.outcome_on,
      k.handled_by,
      k.state && t(k.state === 'open' ? 'api.cases.open' : 'api.cases.done'),
      k.materials.map((m) => m.name).join(', '),
      k.sources.map((s) => s.title).join(', '),
    ]),
  ]);
  return c.body(body, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="cases.csv"',
    'cache-control': 'private, no-store',
  });
});
