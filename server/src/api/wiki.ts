/**
 * The wiki's front door (`/wiki` in the app, read from `/api/wiki/front`): what the wiki holds, as a reader finds their
 * way into it. Every source's overview page, the one an agent wrote last first, with a line of what it says and who
 * that agent is; the concepts linked to most; the pages written across sources. One read, through the viewer's
 * permissions like every read here: a page is listed only to a reader who may read it, in its fullest version for them.
 */
import { Hono } from 'hono';
import { fullest, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import type { Env } from './context.ts';
import { visible } from './views.ts';

export interface WikiSource {
  id: string;
  title: string;
  document_id: string;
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
}

export interface WikiFront {
  sources: WikiSource[];
  concepts: Array<{ id: string; title: string; inlinks: number }>;
  across: Array<{
    id: string;
    title: string;
    page_kind: string | null;
    sources: number;
    updated_at: Date;
    summary: string | null;
  }>;
  counts: { sources: number; pages: number; concepts: number };
}

/** Concepts and pages across sources listed at most: the rest are found by search. */
const CONCEPTS = 60;
const ACROSS = 12;
/** A summary is shown in a line or two: no more of it is sent. */
const SUMMARY_CHARS = 240;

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

export async function wikiFront(viewer: Viewer): Promise<WikiFront> {
  const readable = (alias: string) =>
    sql`${sql(alias)}.status <> 'retired' and ${sql(alias)}.current_revision_id is not null and ${visible(viewer, alias)} and ${fullest(viewer, alias)}`;
  const [sources, concepts, across, counts] = await Promise.all([
    sql<WikiSource[]>`
      select a.id, a.title, t.document_id, d.issuer, d.rule_no, coalesce(p.kinds, '{}') as kinds, a.updated_at,
             (select count(*)::int from articles x join topics xt on xt.id = x.topic_id
              where xt.document_id = t.document_id and xt.status = 'active' and ${readable('x')}) as pages,
             left(nullif(btrim(a.summary), ''), ${SUMMARY_CHARS + 80}) as summary,
             case when ed.id is not null then json_build_object('id', ed.id, 'name', ed.name) end as editor,
             coalesce(ed.at, a.updated_at) as edited_at
      from articles a join topics t on t.id = a.topic_id join documents d on d.id = t.document_id
      left join document_profiles p on p.version_id = d.current_version_id
      left join lateral (
        -- The last revision an agent signed (a pass over links is the system's, not an agent's), named as it is now.
        select r.meta->'agent'->>'id' as id, coalesce(ep.name, r.meta->'agent'->>'name') as name, r.created_at as at
        from revisions r left join editor_profiles ep on ep.id = r.meta->'agent'->>'id'
        where r.article_id = a.id and r.author_type = 'agent' and r.meta->'agent'->>'id' is not null
        order by r.seq desc limit 1
      ) ed on true
      where t.kind = 'doc' and t.status = 'active' and ${readable('a')}
      order by edited_at desc, a.title`,
    sql<Array<{ id: string; title: string; inlinks: number }>>`
      select a.id, a.title, a.inlinks from articles a join topics t on t.id = a.topic_id
      where t.kind = 'concept' and t.status = 'active' and ${readable('a')}
      order by a.inlinks desc, a.title limit ${CONCEPTS}`,
    sql<WikiFront['across']>`
      select a.id, a.title, t.page_kind, cardinality(r.evidence_document_ids) as sources, a.updated_at,
             left(nullif(btrim(a.summary), ''), ${SUMMARY_CHARS + 80}) as summary
      from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
      where t.kind = 'synthesis' and t.status = 'active' and ${readable('a')}
      order by a.updated_at desc limit ${ACROSS}`,
    sql<Array<{ pages: number; concepts: number }>>`
      select count(*)::int as pages, count(*) filter (where t.kind = 'concept')::int as concepts
      from articles a join topics t on t.id = a.topic_id
      where t.kind in ('doc', 'section', 'concept', 'changes', 'synthesis') and t.status = 'active' and ${readable('a')}`,
  ]);
  return {
    sources: sources.map((s) => ({ ...s, summary: clipped(s.summary) })),
    concepts,
    across: across.map((p) => ({ ...p, summary: clipped(p.summary) })),
    counts: { sources: sources.length, pages: counts[0]?.pages ?? 0, concepts: counts[0]?.concepts ?? 0 },
  };
}

export const wiki = new Hono<Env>();

// Beside the lookup of a page by its name (`/api/wiki?title=`), which answers to /w/<title>.
wiki.get('/wiki/front', async (c) => c.json(await wikiFront(c.get('viewer'))));
