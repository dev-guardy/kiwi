/**
 * The wiki's front door (`/wiki` in the app, read from `/api/wiki/front`): what the wiki holds, as a reader finds their
 * way into it. Every source's overview page, the one an agent wrote last first, with a line of what it says and who
 * that agent is; the concepts linked to most; the pages written across sources. Through the viewer's permissions like
 * every read here: a page is listed only to a reader who may read it, in its fullest version for them.
 *
 * Which sources there are, in what order and of what kind, is a pass over every page and is kept for each scope of
 * rights (util/scoped.ts); what a row says is read for the rows sent, a page of them at a time, so that the front of a
 * wiki of ten thousand sources is no heavier than that of ten.
 */
import { Hono } from 'hono';
import { fullest, restrictedIn, SHOWN, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { keptByScope } from '../util/scoped.ts';
import { SOURCE_KINDS } from './app-markup.ts';
import type { Env } from './context.ts';
import { served } from './kept.ts';
import { visible } from './views.ts';

export interface WikiSource {
  id: string;
  title: string;
  /** Its source, and what is known of it: nothing where the source is worked from and not shown. */
  document_id: string | null;
  issuer: string | null;
  rule_no: string | null;
  /** The kinds its reading gave it, most likely first ("regulation", "report"): what it is grouped by. */
  kinds: string[];
  /** Pages of the wiki written from it that the reader may read. */
  pages: number;
  updated_at: Date;
  /** What its overview page says it is, in a sentence or two: the page's own summary. */
  summary: string | null;
  /** The agent who wrote the overview page last, by the name it has now (a revision keeps the name it was written under). */
  editor: { id: string; name: string } | null;
  /** When that agent wrote it; when the page has had no agent's revision, when it last changed. */
  edited_at: Date;
  /** Its page is kept from others (auth/acl.ts, restrictedIn). */
  restricted?: boolean;
}

/** A kind of source and how many there are of it: what the list can be narrowed to (`?kind=`). */
export interface WikiKind {
  kind: string;
  n: number;
}

/** Some of the sources, and where the next ones begin (`?offset=`); null at the end. */
export interface WikiSources {
  sources: WikiSource[];
  next: number | null;
}

export interface WikiFront extends WikiSources {
  /** The kind the list is narrowed to, or null for all of them: also when the address asked for a kind nobody has. */
  kind: string | null;
  /** How many sources the list holds, of which `sources` are the first. */
  total: number;
  kinds: WikiKind[];
  concepts: Array<{ id: string; title: string; inlinks: number }>;
  across: Array<{
    id: string;
    title: string;
    page_kind: string | null;
    sources: number;
    updated_at: Date;
    summary: string | null;
    restricted?: boolean;
  }>;
  counts: { sources: number; pages: number; concepts: number };
}

/** Sources in the first answer: of all of them a page's worth, of one kind more. */
const FIRST = 12;
const FIRST_OF_KIND = 48;
/** Sources in each answer after it. */
const MORE = 48;
/** Concepts and pages across sources listed at most: the rest are found by search. */
const CONCEPTS = 18;
const ACROSS = 12;
/** Kinds named at most; the smallest, and kinds the vocabulary has no word for, are "other" together. */
const KINDS_SHOWN = 6;
/** A summary is shown in a line or two: no more of it is sent. */
const SUMMARY_CHARS = 240;

/** The front is good for this long, and this old it is still shown while a new one is worked out. */
const FRESH_MS = 20_000;
const STALE_MS = 10 * 60_000;

/** The kind a source is counted under: its own, when the vocabulary has a word for it. */
const kindNamed = (kind: string | null): string =>
  kind && (SOURCE_KINDS as readonly string[]).includes(kind) && kind !== 'document' ? kind : 'other';

/**
 * The kinds of source, the largest first and "other" last, and for each kind there is the one it is shown under. Pure.
 */
export function kindsOf(own: ReadonlyArray<string | null>): { kinds: WikiKind[]; under: Map<string, string> } {
  const counts = new Map<string, number>();
  for (const k of own) counts.set(kindNamed(k), (counts.get(kindNamed(k)) ?? 0) + 1);
  const other = counts.get('other') ?? 0;
  counts.delete('other');
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const room = other ? KINDS_SHOWN - 1 : KINDS_SHOWN;
  const named = sorted.length > room ? sorted.slice(0, room - (other ? 0 : 1)) : sorted;
  const rest = sorted.slice(named.length);
  const n = other + rest.reduce((sum, [, k]) => sum + k, 0);
  return {
    kinds: [...named.map(([kind, k]) => ({ kind, n: k })), ...(n ? [{ kind: 'other', n }] : [])],
    under: new Map([...named.map(([k]) => [k, k] as const), ...rest.map(([k]) => [k, 'other'] as const)]),
  };
}

/** A summary as far as it goes in SUMMARY_CHARS: whole sentences where they fill most of it, else whole words and "…".
 *  Never a word cut in two. Pure. */
export function clipped(text: string | null): string | null {
  if (!text || [...text].length <= SUMMARY_CHARS) return text;
  const cut = [...text].slice(0, SUMMARY_CHARS).join('');
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('다. '), cut.lastIndexOf('? '));
  if (stop > SUMMARY_CHARS * 0.5) return cut.slice(0, stop + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > SUMMARY_CHARS * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:·-]+$/, '')}…`;
}

/** What the wiki holds for one scope of rights: its sources in order, each with the kind it is listed under. */
interface Contents extends Pick<WikiFront, 'kinds' | 'concepts' | 'across' | 'counts'> {
  sources: Array<{ id: string; kind: string }>;
}
const contents = keptByScope<Contents>(FRESH_MS, STALE_MS);

const readable = (viewer: Viewer, alias: string) =>
  sql`${sql(alias)}.status <> 'retired' and ${sql(alias)}.current_revision_id is not null and ${visible(viewer, alias)} and ${fullest(viewer, alias)}`;

/** The last revision an agent signed (a pass over links is the system's, not an agent's), named as it is now. */
const lastEditor = sql`
  select r.meta->'agent'->>'id' as id, coalesce(ep.name, r.meta->'agent'->>'name') as name, r.created_at as at
  from revisions r left join editor_profiles ep on ep.id = r.meta->'agent'->>'id'
  where r.article_id = a.id and r.author_type = 'agent' and r.meta->'agent'->>'id' is not null
  order by r.seq desc limit 1`;

async function readContents(viewer: Viewer): Promise<Contents> {
  const [sources, concepts, across, [counts]] = await Promise.all([
    sql<Array<{ id: string; own: string | null }>>`
      select a.id, p.kinds[1] as own
      from articles a join topics t on t.id = a.topic_id join documents d on d.id = t.document_id
      left join document_profiles p on p.version_id = d.current_version_id
      left join lateral (${lastEditor}) ed on true
      where t.kind = 'doc' and t.status = 'active' and ${readable(viewer, 'a')}
      order by coalesce(ed.at, a.updated_at) desc, a.title`,
    sql<Array<{ id: string; title: string; inlinks: number }>>`
      select a.id, a.title, a.inlinks from articles a join topics t on t.id = a.topic_id
      where t.kind = 'concept' and t.status = 'active' and ${readable(viewer, 'a')}
      order by a.inlinks desc, a.title limit ${CONCEPTS}`,
    sql<WikiFront['across']>`
      select a.id, a.title, t.page_kind, 
             (select count(*)::int from documents d where d.id = any(r.evidence_document_ids) and ${SHOWN}) as sources, a.updated_at,
             ${restrictedIn(viewer, 'a')} as restricted,
             left(nullif(btrim(a.summary), ''), ${SUMMARY_CHARS + 80}) as summary
      from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
      where t.kind = 'synthesis' and t.status = 'active' and ${readable(viewer, 'a')}
      order by a.updated_at desc limit ${ACROSS}`,
    sql<Array<{ pages: number; concepts: number }>>`
      select count(*)::int as pages, count(*) filter (where t.kind = 'concept')::int as concepts
      from articles a join topics t on t.id = a.topic_id
      where t.kind in ('doc', 'section', 'concept', 'changes', 'synthesis') and t.status = 'active' and ${readable(viewer, 'a')}`,
  ]);
  const { kinds, under } = kindsOf(sources.map((s) => s.own));
  const leads = await served(across.map((p) => p.summary));
  return {
    sources: sources.map((s) => ({ id: s.id, kind: under.get(kindNamed(s.own)) ?? 'other' })),
    kinds,
    concepts,
    across: across.map((p, i) => ({ ...p, summary: clipped(leads[i]!) })),
    counts: { sources: sources.length, pages: counts?.pages ?? 0, concepts: counts?.concepts ?? 0 },
  };
}

/** What the rows say, in the order asked for. Read as the viewer may read now, whatever was kept. */
async function sourceRows(viewer: Viewer, ids: string[]): Promise<WikiSource[]> {
  if (ids.length === 0) return [];
  const rows = await sql<WikiSource[]>`
    select a.id, a.title, case when ${SHOWN} then t.document_id end as document_id,
           case when ${SHOWN} then d.issuer end as issuer, case when ${SHOWN} then d.rule_no end as rule_no, coalesce(p.kinds, '{}') as kinds, a.updated_at,
           (select count(*)::int from articles x join topics xt on xt.id = x.topic_id
            where xt.document_id = t.document_id and xt.status = 'active' and ${readable(viewer, 'x')}) as pages,
           left(nullif(btrim(a.summary), ''), ${SUMMARY_CHARS + 80}) as summary,
           case when ed.id is not null then json_build_object('id', ed.id, 'name', ed.name) end as editor,
           coalesce(ed.at, a.updated_at) as edited_at, ${restrictedIn(viewer, 'a')} as restricted
    from articles a join topics t on t.id = a.topic_id join documents d on d.id = t.document_id
    left join document_profiles p on p.version_id = d.current_version_id
    left join lateral (${lastEditor}) ed on true
    where a.id = any(${ids}) and t.status = 'active' and ${readable(viewer, 'a')}`;
  const leads = await served(rows.map((r) => r.summary));
  const by = new Map(rows.map((r, i) => [r.id, { ...r, summary: clipped(leads[i]!) }]));
  return ids.flatMap((id) => {
    const r = by.get(id);
    return r ? [r] : [];
  });
}

/** The sources from `offset` on, of one kind or of all. */
async function sourcesFrom(
  viewer: Viewer,
  held: Contents,
  { kind, offset, size }: { kind: string | null; offset: number; size: number },
): Promise<WikiSources & { total: number }> {
  const list = kind ? held.sources.filter((s) => s.kind === kind) : held.sources;
  const page = list.slice(offset, offset + size);
  return {
    sources: await sourceRows(
      viewer,
      page.map((s) => s.id),
    ),
    total: list.length,
    next: offset + size < list.length ? offset + size : null,
  };
}

const contentsFor = (viewer: Viewer) => contents.get(viewerScope(viewer), () => readContents(viewer));

/** A kind the wiki has, as an address may name it; anything else is all of them. */
const kindIn = (held: Contents, asked: string | null | undefined): string | null =>
  held.kinds.some((k) => k.kind === asked) ? asked! : null;

export async function wikiFront(viewer: Viewer, asked?: string | null): Promise<WikiFront> {
  const held = await contentsFor(viewer);
  const kind = kindIn(held, asked);
  const first = await sourcesFrom(viewer, held, { kind, offset: 0, size: kind ? FIRST_OF_KIND : FIRST });
  const { kinds, concepts, across, counts } = held;
  return { kind, ...first, kinds, concepts, across, counts };
}

export const wiki = new Hono<Env>();

// Beside the lookup of a page by its name (`/api/wiki?title=`), which answers to /w/<title>.
wiki.get('/wiki/front', async (c) => c.json(await wikiFront(c.get('viewer'), c.req.query('kind'))));

/** More of the front's list: `?offset=` as `next` gave it, `?kind=` as the front was asked for. */
wiki.get('/wiki/sources', async (c) => {
  const viewer = c.get('viewer');
  const held = await contentsFor(viewer);
  const offset = Math.max(0, Math.floor(Number(c.req.query('offset')) || 0));
  const { sources, next } = await sourcesFrom(viewer, held, {
    kind: kindIn(held, c.req.query('kind')),
    offset,
    size: MORE,
  });
  return c.json({ sources, next } satisfies WikiSources);
});
