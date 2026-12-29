import { asOfArticle } from '../as-of.ts';
import {
  ALL_AUDIENCE_ID,
  canSee,
  fullest,
  isKept,
  isRestricted,
  nameShown,
  readersOf,
  SHOWN,
  type Viewer,
} from '../auth/acl.ts';
import { readableTasks, readableVersions, taskRef } from '../auth/readable.ts';
import type { Amendment } from '../compile/amend.ts';
import { mendTables } from '../compile/amend.ts';
import { pageClaims } from '../compile/claims.ts';
import { type HumanRecord, locate, standing } from '../compile/human.ts';
import { citedIds, extractLinks, markIds } from '../compile/markup.ts';
import { otherMentions } from '../compile/mentions.ts';
import { withNames } from '../compile/named.ts';
import { pageKindOfTopic, seeAlsoPages } from '../compile/synthesis.ts';
import { placeCellPictures } from '../compile/table-pictures.ts';
import { withoutUnshown } from '../compile/unshown.ts';
import { placeEmbeds, showOnce } from '../compile/write/lines.ts';
import { sql } from '../db.ts';
import { type SourceIdentity, sourceIdentities } from '../ingest/identity.ts';
import { processingState, stateColumns } from '../ingest/state.ts';
import { contentDates } from '../ingest/timeline.ts';
import type { Intake } from '../ingest/upload.ts';
import { writerSet } from '../llm/client.ts';
import type { Extraction } from '../parse/types.ts';
import { currentPause, runnableKinds } from '../pause.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { headingAnchor, plainText } from '../search/indexer.ts';
import { postFacts } from '../social/posts.ts';
import { documentUsageOf, LIST_WINDOW, usageCounted } from '../usage.ts';
import { pageOf, type SortDirection } from '../util/paging.ts';
import { keptByScope } from '../util/scoped.ts';
import { asPageTitle, normName } from '../util/text.ts';
import { pageAi } from './ai-view.ts';
import { disagreementKey, loadReviews } from './disagreements.ts';
import { keptDocuments, sayable, served } from './kept.ts';
import { postPath } from './paths.ts';
import { sourceFacts } from './source-facts.ts';
import { viewOf } from './view.ts';

/**
 * Read models for the pages of the application. Every function takes the viewer
 * and returns only what that viewer may read; something the viewer may not read
 * is reported exactly like something that does not exist.
 */

const NAME_RANK: Record<string, number> = { title: 0, alias: 1, former: 2, concept: 3 };

/**
 * The name a page goes by inside its source: a section or a changes page is stored under
 * "<source title>/<topic name>", and source titles have slashes of their own ("퀼론모빌리티
 * (900120/KS)", "IT/반도체", "2026/03/11"), so the title is never split on "/". The topic's name
 * is the short title; without it, the source's title is taken off the front when it is there.
 * Every other page is its title.
 */
export function shortTitle(title: string, kind: string, name?: string | null, parent?: string | null): string {
  if (kind !== 'section' && kind !== 'changes') return title;
  if (name?.trim()) return name.trim();
  if (parent && title.startsWith(`${parent}/`)) return title.slice(parent.length + 1) || title;
  return title;
}

/** Short titles of pages by id (see shortTitle), for lists that know a page only by id, title and kind. */
export async function shortTitles(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await sql<{ id: string; title: string; kind: string; name: string; doc_title: string | null }[]>`
    select a.id, a.title, t.kind, t.name, d.title as doc_title
    from articles a join topics t on t.id = a.topic_id left join documents d on d.id = t.document_id where a.id = any(${unique})`;
  return new Map(rows.map((r) => [r.id, shortTitle(r.title, r.kind, r.name, r.doc_title)]));
}

/** SQL fragment: rows guarded by (required_audiences, level) that the viewer may read. */
export const visible = (viewer: Viewer, alias: string) =>
  sql`(cardinality(${sql(alias)}.required_audiences) > 0 and ${sql(alias)}.required_audiences <@ ${viewer.audiences}::text[] and ${sql(alias)}.level <= ${viewer.clearance})`;

/** Of the given articles, those the viewer should be sent past: a fuller variant is readable. */
export async function superseded(viewer: Viewer, articleIds: string[]): Promise<Set<string>> {
  if (articleIds.length === 0) return new Set();
  const rows = await sql<
    { id: string }[]
  >`select a.id from articles a where a.id = any(${articleIds}) and not ${fullest(viewer, 'a')}`;
  return new Set(rows.map((r) => r.id));
}

/** Resolve names (titles, aliases, redirects) to the best article the viewer may read. */
export async function resolveNames(
  viewer: Viewer,
  names: string[],
  preferDocument?: string | null,
  exclude?: string,
): Promise<Map<string, { id: string; title: string; kind: string }>> {
  const norms = [...new Set(names.map(normName).filter(Boolean))];
  const out = new Map<string, { id: string; title: string; kind: string }>();
  if (norms.length === 0) return out;
  const rows = await sql<
    {
      norm: string;
      name_kind: string;
      id: string;
      title: string;
      kind: string;
      document_id: string | null;
      required_audiences: string[];
      level: number;
      inlinks: number;
    }[]
  >`
    select an.norm, an.kind as name_kind, a.id, a.title, t.kind, t.document_id, a.required_audiences, a.level, a.inlinks
    from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
    where an.norm = any(${norms}) and a.status <> 'retired' and a.current_revision_id is not null and ${fullest(viewer, 'a')}`;
  const rank = (r: (typeof rows)[number]) =>
    (NAME_RANK[r.name_kind] ?? 9) * 10 + (preferDocument && r.document_id === preferDocument ? 0 : 1);
  for (const norm of norms) {
    const best = rows
      .filter((r) => r.norm === norm && r.id !== exclude && canSee(viewer, r))
      .sort((a, b) => rank(a) - rank(b) || b.inlinks - a.inlinks)[0];
    if (best) out.set(norm, { id: best.id, title: best.title, kind: best.kind });
  }
  return out;
}

type NamedPage = { id: string; title: string; kind: string; name: string };

/** The pages a page names without linking to them, those this reader may open, by the name's normal form. */
async function pagesNamed(viewer: Viewer, articleId: string): Promise<Map<string, NamedPage>> {
  const rows = await sql<(NamedPage & { required_audiences: string[]; level: number })[]>`
    select l.target_text as name, a.id, a.title, t.kind, a.required_audiences, a.level
    from links l join articles a on a.topic_id = l.to_topic_id join topics t on t.id = a.topic_id
    where l.from_article_id = ${articleId} and l.named and a.status <> 'retired' and a.current_revision_id is not null
      and a.id <> ${articleId} and ${fullest(viewer, 'a')}`;
  return new Map(
    rows
      .filter((r) => canSee(viewer, r))
      .map((r) => [normName(r.name), { id: r.id, title: r.title, kind: r.kind, name: r.name }]),
  );
}

/** The picture of a figure segment, as the client needs it: it is fetched by the segment's id, which is what permissions are checked on. */
const mediaOf = (s: { media_w: number | null; media_h: number | null }) =>
  s.media_w && s.media_h ? { width: s.media_w, height: s.media_h } : null;

export async function segmentsByIds(ids: string[]) {
  if (ids.length === 0) return [];
  // `id` is the passage cited; `at` the passage it is shown as, which is another only for a passage of an earlier
  // reading of its file (passage_now, ingest/successors.ts): its name, pages and text are those of where it went.
  return sql<
    {
      id: string;
      at: string;
      document_id: string;
      doc_title: string;
      doc_format: string | null;
      label: string;
      path: string[];
      kind: string;
      text: string;
      current: boolean;
      page: number | null;
      page_end: number | null;
      page_label: string | null;
      ordinal: number | null;
      media_w: number | null;
      media_h: number | null;
    }[]
  >`
    select c.id, s.id as at, s.document_id, d.title as doc_title, (select f.format from document_versions f where f.id = d.current_version_id) as doc_format,
           coalesce(vs.label, s.label) as label, coalesce(vs.path, s.path) as path, s.kind, s.text,
           vs.segment_id is not null as current, vs.page_start as page, vs.page_end, vs.page_label, vs.ordinal, m.width as media_w, m.height as media_h
    from segments c join segments s on s.id = passage_now(c.id) join documents d on d.id = s.document_id left join media m on m.id = s.media_id
    left join lateral (
      -- The page number printed on the page, where the file gives one (parse/pdf.ts; read through jsonb so this works before migration 029).
      select v.segment_id, v.label, v.path, v.page_start, v.page_end, to_jsonb(v) ->> 'page_label' as page_label, v.ordinal from version_segments v
      where v.version_id = d.current_version_id and v.segment_id = s.id order by v.ordinal limit 1
    ) vs on true
    where c.id = any(${ids})`;
}

/**
 * The page a merged concept's readers are sent to: the concept it went into (following a chain
 * of merges), as the fullest variant this reader may open. Undefined when there is none.
 */
export async function successorOf(viewer: Viewer, topicId: string): Promise<string | undefined> {
  let at = topicId;
  for (let hop = 0; hop < 5; hop++) {
    const [t] = await sql<
      { status: string; merged_into: string | null }[]
    >`select status, merged_into from topics where id = ${at}`;
    if (!t) return undefined;
    if (t.status !== 'merged') break;
    if (!t.merged_into) return undefined;
    at = t.merged_into;
  }
  const [x] = await sql<{ id: string }[]>`
    select x.id from articles x join topics t on t.id = x.topic_id
    where x.topic_id = ${at} and t.status = 'active' and x.status <> 'retired' and x.current_revision_id is not null and ${visible(viewer, 'x')} and ${fullest(viewer, 'x')}
    limit 1`;
  return x?.id;
}

/** The names of these audiences, but for everybody's. */
async function readerNames(audiences: string[]): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    select name from audiences where id = any(${audiences}) and id <> ${ALL_AUDIENCE_ID} order by name`;
  return rows.map((r) => r.name);
}

/**
 * A page as a reader sees it. The address of a concept that was joined to another
 * (compile/resolve.ts, mergeConcepts) gives the page it went into, with `moved_from` saying so,
 * so that the app can show the new address.
 */
export async function loadArticle(viewer: Viewer, id: string, seq?: number) {
  const page = await articleAt(viewer, id, seq);
  if (page) return { ...page, moved_from: null as string | null, moved_anchor: null as string | null };
  if (seq) return undefined;
  const [m] = await sql<{ topic_id: string }[]>`
    select a.topic_id from articles a join topics t on t.id = a.topic_id where a.id = ${id} and a.status = 'retired' and t.status = 'merged'`;
  const next = m ? await successorOf(viewer, m.topic_id) : undefined;
  const into = next ? await articleAt(viewer, next) : undefined;
  return into && m
    ? { ...into, moved_from: id as string | null, moved_anchor: await movedAnchor(m.topic_id, into.body) }
    : undefined;
}

/**
 * Where in the page it went into the old address of a joined or folded topic lands: the id of the
 * heading that bears the topic's name (as the reader's page gives headings ids), or null when the
 * page has no such heading and the address opens at the top.
 */
async function movedAnchor(topicId: string, body: string): Promise<string | null> {
  const [t] = await sql<{ name: string | null }[]>`select name from topics where id = ${topicId}`;
  const want = t?.name ? normName(t.name) : '';
  if (!want) return null;
  for (const m of body.matchAll(/^#{2,3}\s+(.+)$/gm)) {
    if (normName(plainText(m[1]!).replace(/[*_`]/g, '')) === want) return headingAnchor(m[1]!);
  }
  return null;
}

/**
 * Around a post, as a blog shows it: its blogger's post before it and after it (by when they were written), among
 * what the reader may read.
 */
async function postAround(
  viewer: Viewer,
  a: { id: string; created_at: Date },
  meta: unknown,
): Promise<{
  prev: { id: string; title: string; path: string } | null;
  next: { id: string; title: string; path: string } | null;
}> {
  const by = ((meta ?? {}) as { post?: { by?: string } }).post?.by ?? null;
  const near = (later: boolean) =>
    by
      ? sql<{ id: string; title: string }[]>`
          select a.id, a.title from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
          where t.kind = 'post' and t.status = 'active' and a.status <> 'retired' and a.id <> ${a.id}
            and r.meta->'post'->>'by' = ${by} and ${visible(viewer, 'a')} and ${fullest(viewer, 'a')}
            and ${later ? sql`a.created_at > ${a.created_at}` : sql`a.created_at < ${a.created_at}`}
          order by a.created_at ${later ? sql`asc` : sql`desc`} limit 1`
      : Promise.resolve([]);
  const [[prev], [next]] = await Promise.all([near(false), near(true)]);
  const link = (p: { id: string; title: string } | undefined) =>
    p ? { id: p.id, title: p.title, path: postPath(p.id, p.title) } : null;
  return { prev: link(prev), next: link(next) };
}

/**
 * The source a page is part of, with what its box of facts shows at once: what kind of document it is and from when it
 * applies, as its identity says them (a person's setting before what was read), so that the box need not wait for the
 * source's own answer.
 */
function ownDocument<D extends { id: string; doc_type: string | null; effective: string | null }>(
  doc: D | undefined,
  identity: SourceIdentity | undefined,
): (D & { kind: string | null }) | null {
  if (!doc) return null;
  return {
    ...doc,
    kind: identity?.kinds.value?.[0] ?? doc.doc_type,
    effective: identity?.effective.value ?? doc.effective,
  };
}

/** Pages listed as leading to a page at most, those most linked to themselves first. */
const BACKLINKS_SHOWN = 60;

/**
 * One page at one of its revisions. What it takes is asked for in three rounds, everything within a round side by side:
 * the page and its text; what stands around it, most of the reads; and what needs the text as it will be shown.
 */
async function articleAt(viewer: Viewer, id: string, seq?: number) {
  const [[a], [r]] = await Promise.all([
    sql<
      {
        id: string;
        topic_id: string;
        title: string;
        status: string;
        required_audiences: string[];
        level: number;
        inlinks: number;
        updated_at: Date;
        created_at: Date;
        current_revision_id: string | null;
        kind: string;
        document_id: string | null;
        version_id: string | null;
        dirty: boolean;
        topic_status: string;
        topic_name: string;
      }[]
    >`
      select a.id, a.topic_id, a.title, a.status, a.required_audiences, a.level, a.inlinks, a.updated_at, a.created_at, a.current_revision_id,
             t.kind, t.document_id, t.version_id, t.dirty, t.status as topic_status, t.name as topic_name
      from articles a join topics t on t.id = a.topic_id where a.id = ${id}`,
    sql<
      {
        id: string;
        seq: number;
        title: string;
        summary: string;
        body: string;
        meta: {
          aliases?: string[];
          questions?: string[];
          categories?: string[];
          amendments?: Amendment[];
        } & HumanRecord;
        evidence_segment_ids: string[];
        evidence_document_ids: string[];
        required_audiences: string[];
        level: number;
        change_kind: string;
        note: string;
        author: string;
        author_type: string;
        author_name: string | null;
        model: string | null;
        stats: Record<string, unknown>;
        created_at: Date;
      }[]
    >`
      select id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, change_kind, note, author, author_type, author_name, model, stats, created_at
      from revisions r where article_id = ${id} and (id = (select current_revision_id from articles where id = ${id}) or ${sayable('r')})
        and ${seq ? sql`seq = ${seq}` : sql`id = (select current_revision_id from articles where id = ${id})`}`,
  ]);
  if (!a || a.status === 'retired' || !canSee(viewer, a)) return undefined;
  // An older revision may have been written from sources this viewer cannot read.
  if (!r || !canSee(viewer, r)) return undefined;
  const current = r.id === a.current_revision_id;
  // A page renamed with its source keeps its text (ingest/identity.ts, followRename): it goes by the name it has now, not the one it was written under.
  const title = current ? a.title : r.title;
  // An agent by the name it has now (the profile the revision was written as), not the one it was written under.
  const writtenAs =
    r.author_type === 'agent'
      ? ((r.meta as { agent?: { id?: string }; post?: { by?: string } }).agent?.id ??
        (r.meta as { post?: { by?: string } }).post?.by)
      : undefined;
  // A table a revision left in pieces (a row's words or its header taken out by an earlier check) is read in its shape.
  r.body = mendTables(r.body.split('\n')).join('\n');
  let cited = citedIds(`${r.summary}\n${r.body}`);
  const conflictItems =
    (
      r.meta as {
        conflicts?: {
          items?: Array<{
            topic: string;
            a: { segment_id: string; quote: string };
            b: { segment_id: string; quote: string };
          }>;
        };
      } | null
    )?.conflicts?.items ?? [];

  const [
    runners,
    [writer],
    allSegs,
    allDocs,
    identities,
    kin,
    leading,
    names,
    others,
    pins,
    [busy],
    [{ n: revisions } = { n: 0 }],
    [{ n: comments } = { n: 0 }],
    [content],
    [fuller],
    ai,
    reviews,
    related,
    pageKind,
    asOf,
    post,
  ] = await Promise.all([
    sql<{ name: string }[]>`select name from agents`,
    writtenAs ? sql<{ name: string }[]>`select name from editor_profiles where id = ${writtenAs}` : [],
    segmentsByIds([...new Set([...cited, ...r.evidence_segment_ids])]),
    r.evidence_document_ids.length
      ? sql<
          {
            id: string;
            title: string;
            rule_no: string | null;
            issuer: string | null;
            issued: string | null;
            revision_kind: string | null;
            versions: number;
            restricted: boolean;
            version_id: string | null;
            version_seq: number | null;
            format: string | null;
            doc_type: string | null;
            effective: string | null;
            pages: number | null;
          }[]
        >`
        select d.id, d.title, d.rule_no, d.issuer, coalesce(v.issued_date, v.effective_date)::text as issued, v.revision_kind,
               -- The edition in force, so that a passage can be opened in its file at its page (the source panel).
               v.id as version_id, v.version_seq, v.format,
               -- What kind of document it is, from when it applies, and how long it is: the facts a reader weighs it by.
               d.doc_type, v.effective_date::text as effective, v.page_count as pages,
               (${!viewer.space}::boolean and (d.audience_id <> ${ALL_AUDIENCE_ID} or d.level > 0)) as restricted,
               (select count(*)::int from document_versions x where x.document_id = d.id and x.status = 'linked') as versions
        from documents d left join document_versions v on v.id = d.current_version_id where d.id = any(${r.evidence_document_ids}) order by d.title`
      : [],
    a.document_id ? sourceIdentities([a.document_id]) : undefined,
    // The other pages of the same document: its overview, its topics, its revisions.
    a.document_id
      ? sql<
          {
            id: string;
            title: string;
            kind: string;
            name: string;
            summary: string;
            required_audiences: string[];
            level: number;
          }[]
        >`
      select x.id, x.title, t.kind, t.name, case when t.kind = 'doc' then x.summary else '' end as summary, x.required_audiences, x.level
      from topics t join articles x on x.topic_id = t.id
      where t.document_id = ${a.document_id} and t.status = 'active' and x.status <> 'retired' and x.current_revision_id is not null
      order by case t.kind when 'doc' then 0 when 'section' then 1 else 2 end, t.created_at, t.id`
      : [],
    // Most linked to first. The pages that link here are read before anything is ordered: a concept has thousands.
    sql<{ id: string; title: string; kind: string; name: string }[]>`
      with linking as materialized (
        select x.id, x.topic_id, x.title, x.inlinks, x.required_audiences, x.level
        from (select l.from_article_id as id from links l where l.to_topic_id = ${a.topic_id} offset 0) l join articles x on x.id = l.id
        where x.topic_id <> ${a.topic_id} and x.status <> 'retired' and ${visible(viewer, 'x')}
      ), most_linked as materialized (
        -- Of a page in several versions the fullest is kept below: enough are taken that the list stays full.
        select * from linking order by inlinks desc, title, id limit ${BACKLINKS_SHOWN * 4}
      )
      select x.id, x.title, t.kind, t.name from most_linked x join topics t on t.id = x.topic_id
      where ${fullest(viewer, 'x')} order by x.inlinks desc, x.title, x.id limit ${BACKLINKS_SHOWN}`,
    // The page's other names, shown as "also known as". A title the page had before its source was renamed
    // still leads here (ingest/identity.ts, renamePages) but is not another name of it: often the very misreading the
    // rename put right (a line of a table of contents taken for the title). Nor is a concept this part of a source
    // covers (compile/write/publish.ts, syncConceptNames): a list of the generals holds each of their posts, and
    // none of them is the list's name. Such a concept is only shown where it has a page of its own, as a way there.
    sql<
      { name: string; kind: string }[]
    >`select name, kind from article_names where article_id = ${a.id} and kind not in ('title', 'former') order by kind, name`,
    // A concept more documents speak of than its page was written from: the others, for "also mentioned in".
    a.kind === 'concept' && current ? otherMentions(a.topic_id, r.evidence_document_ids, viewer) : null,
    sql<
      {
        id: string;
        kind: string;
        body: string;
        author: string;
        created_at: Date;
        required_audiences: string[];
        level: number;
      }[]
    >`
      select p.id, p.kind, p.body, coalesce(u.name, p.author) as author, p.created_at, p.required_audiences, p.level
      from pins p left join users u on 'user:' || u.id = p.author where p.topic_id = ${a.topic_id} and p.status = 'active' order by p.created_at`,
    sql<{ n: number }[]>`
      select count(*)::int as n from tasks where kind = 'write' and key = ${a.topic_id} and status in ('queued', 'running')`,
    sql<{ n: number }[]>`
      select count(*)::int as n from revisions r where r.article_id = ${a.id} and (r.id = ${a.current_revision_id} or ${sayable('r')})`,
    // What was said under the page that the reader may read: the count its tools show beside "comments".
    sql<{ n: number }[]>`
      select count(*)::int as n from comments k
      where k.target_type = 'page' and k.target_id = ${a.topic_id} and k.removed_at is null and ${visible(viewer, 'k')}`,
    // When what the page says last changed: this revision, or the latest before it that was not the
    // system's own bookkeeping (a revision that only rewrote detail links, compile/detail.ts). Its
    // note is the short account of that change the byline shows; prev_seq is what to compare it with.
    sql<
      {
        seq: number;
        prev_seq: number | null;
        created_at: Date;
        note: string;
        change_kind: string;
        author_type: string;
        author_name: string | null;
      }[]
    >`
      select x.seq, (select max(p.seq) from revisions p where p.article_id = x.article_id and p.seq < x.seq and ${sayable('p')}) as prev_seq,
             x.created_at, case when ${sayable('x')} then x.note else '' end as note, x.change_kind, x.author_type,
             -- An agent by the name it has now: a revision keeps the one it was written under, which may since have changed.
             case when x.author_type = 'agent'
               then coalesce((select ep.name from editor_profiles ep where ep.id = coalesce(x.meta->'agent'->>'id', x.meta->'post'->>'by')), x.author_name)
               else x.author_name end as author_name
      from revisions x where x.article_id = ${a.id} and x.seq <= ${r.seq} and x.author_type <> 'system' order by x.seq desc limit 1`,
    // Reached by an old link or one shared by someone who sees less: point to the fuller page.
    sql<{ id: string }[]>`
      select x.id from articles x
      where x.topic_id = ${a.topic_id} and x.id <> ${a.id} and x.status <> 'retired' and x.current_revision_id is not null and ${visible(viewer, 'x')} and ${fullest(viewer, 'x')}
        and (cardinality(x.required_audiences), x.level) > (${a.required_audiences.length}, ${a.level})
      limit 1`,
    // What the AI editors may do with this page, and what of theirs waits (ai-view.ts). Said with the page as it is now only.
    current ? pageAi(viewer, a.id) : null,
    loadReviews(conflictItems.map((c) => disagreementKey(c))),
    // The pages an editorial decision tied to this one (compile/editorial.ts).
    seeAlsoPages(a.topic_id, viewer),
    // A page across documents the editors proposed: which kind (compile/synthesis.ts).
    a.kind === 'synthesis' ? pageKindOfTopic(a.topic_id) : null,
    current ? asOfArticle(a.id) : null,
    a.kind === 'post'
      ? Promise.all([postFacts(viewer, a.topic_id, r.meta), postAround(viewer, a, r.meta)]).then(([facts, around]) => ({
          ...facts,
          ...around,
        }))
      : null,
  ]);
  // Written from a source this reader is not shown (api/kept.ts): the page is theirs to read, and nothing leads to it.
  const kept = await keptDocuments([a.document_id, ...allDocs.map((d) => d.id), ...allSegs.map((s) => s.document_id)]);
  const segs = allSegs.filter((s) => !kept.has(s.document_id));
  const docs = allDocs.filter((d) => !kept.has(d.id));
  if (kept.size) {
    const passages = new Set(allSegs.flatMap((s) => (kept.has(s.document_id) ? [s.id] : [])));
    cited = cited.filter((id) => !passages.has(id));
    const editions = new Set((r.meta.amendments ?? []).flatMap((m) => (kept.has(m.document_id) ? [m.id] : [])));
    const unshown = { passages, editions };
    r.body = withoutUnshown(r.body, unshown);
    r.summary = withoutUnshown(r.summary, unshown);
    r.note = withoutUnshown(r.note, unshown);
    if (content) content.note = withoutUnshown(content.note, unshown);
    if (post?.cover && passages.has(post.cover)) post.cover = null;
    if (a.document_id && kept.has(a.document_id)) a.document_id = a.version_id = null;
  }
  if (writer) r.author_name = writer.name;
  // A revision an agent wrote before revisions were signed with its profile's name carries the runner's ("실행기 3"),
  // which tells a reader nothing: it is shown unnamed, as the wiki's.
  const running = new Set(runners.map((x) => x.name));
  const signed = (type: string, name: string | null) => (type === 'agent' && name && running.has(name) ? null : name);

  // A passage shown whole stands on a line of its own, never as text in a sentence, and once (compile/write/lines.ts); the
  // pictures of the tables the page copied stand where they stood in its passages' tables (compile/table-pictures.ts).
  const labelOf = new Map(segs.map((s) => [s.id, s.label]));
  r.body = placeCellPictures(showOnce(placeEmbeds(r.body.split('\n'), (id) => labelOf.get(id))).join('\n'), segs);
  const citedSet = new Set(cited);
  const kinReadable = kin.filter((x) => canSee(viewer, x));
  const family = kinReadable.map((x) => ({
    id: x.id,
    title: x.title,
    short_title: shortTitle(x.title, x.kind, x.name),
    kind: x.kind,
  }));
  // The page that introduces the document this page is part of, with its lead: what "its document" is, without a second read.
  const lead = kinReadable.find((x) => x.kind === 'doc' && x.id !== a.id);
  const overview = lead ? { id: lead.id, title: lead.title, kind: lead.kind, summary: lead.summary } : null;
  const backlinks = leading.map((x) => ({
    id: x.id,
    title: x.title,
    short_title: shortTitle(x.title, x.kind, x.name),
    kind: x.kind,
  }));
  // What the marks in the text point to, and the page that explains each amending edition.
  const live = new Set(markIds(r.body));
  const amendments = (r.meta.amendments ?? []).filter((m) => live.has(m.id) && !kept.has(m.document_id));
  const amendingVersions = [...new Set(amendments.map((m) => m.version_id).filter((x): x is string => !!x))];
  // A name that is the title of another page this reader can open is not another name of this
  // page: it is that page's, and is shown as a way to it. (To a reader who cannot open that
  // page the name still leads here, which is why it is kept with this one.)
  const keyed = (list: string[]) => {
    const m = new Map(list.map((n) => [normName(n), n]));
    m.delete(normName(title));
    m.delete('');
    return m;
  };
  const answersTo = keyed([...(r.meta.aliases ?? []), ...names.filter((n) => n.kind !== 'concept').map((n) => n.name)]);
  const covered = keyed(names.filter((n) => n.kind === 'concept').map((n) => n.name));
  const sought = [...new Set([...answersTo.keys(), ...covered.keys()])];

  const [links, named, changes, titled, claims] = await Promise.all([
    resolveNames(
      viewer,
      extractLinks(`${r.summary}\n${r.body}`).map((l) => l.target),
      a.document_id,
      a.id,
    ),
    current ? pagesNamed(viewer, a.id) : new Map<string, NamedPage>(),
    amendingVersions.length
      ? sql<{ id: string; version_id: string; required_audiences: string[]; level: number }[]>`
          select x.id, t.version_id, x.required_audiences, x.level from topics t join articles x on x.topic_id = t.id
          where t.kind = 'changes' and t.status = 'active' and t.version_id = any(${amendingVersions}) and x.status <> 'retired' and x.current_revision_id is not null`
      : [],
    sought.length
      ? sql<
          {
            norm: string;
            id: string;
            title: string;
            kind: string;
            required_audiences: string[];
            level: number;
            inlinks: number;
          }[]
        >`
          select x.title_norm as norm, x.id, x.title, t.kind, x.required_audiences, x.level, x.inlinks
          from articles x join topics t on t.id = x.topic_id
          where x.title_norm = any(${sought}) and x.topic_id <> ${a.topic_id} and x.status <> 'retired' and x.current_revision_id is not null and ${fullest(viewer, 'x')}
          order by x.inlinks desc, x.id`
      : [],
    pageClaims(r.summary ?? '', r.body),
  ]);
  // The first mention of a page of its own leads there, whether or not the writer made it a link (compile/named.ts).
  const body = withNames(r.body, named, new Set([...links.values()].map((x) => x.id)));
  for (const [norm, page] of named) if (!links.has(norm)) links.set(norm, page);
  const changePages = changes.filter((x) => canSee(viewer, x));
  const pagesOfTheirOwn = new Map<string, { id: string; title: string; kind: string }>();
  for (const x of titled)
    if (canSee(viewer, x) && !pagesOfTheirOwn.has(x.norm))
      pagesOfTheirOwn.set(x.norm, { id: x.id, title: x.title, kind: x.kind });
  for (const [norm, page] of pagesOfTheirOwn) if (!links.has(norm)) links.set(norm, page);
  // Names this page is also found under that have a page of their own, with the pages tied to it by an editor.
  const alsoSee = [
    ...new Map([...pagesOfTheirOwn.values(), ...related].filter((x) => x.id !== a.id).map((x) => [x.id, x])).values(),
  ];
  const short = await shortTitles(alsoSee.map((x) => x.id));
  // A note is for the readers of the version it was written on (it may speak of what that version
  // says), and its author's name only for those who sign in (nameShown).
  const notes = pins
    .filter((p) => canSee(viewer, p))
    .map(({ required_audiences: _a, level: _l, author, ...p }) => ({ ...p, author: nameShown(viewer, author) }));
  const human = standing(r.meta, r.body);

  return {
    id: a.id,
    kind: a.kind,
    // Comments and likes are kept by the topic, so that they stay with the page through its versions and revisions.
    topic_id: a.topic_id,
    comments,
    ...(post ? { post: { ...post, comments } } : {}),
    title,
    short_title: shortTitle(title, a.kind, a.topic_name),
    status: a.status,
    summary: r.summary,
    body,
    // For each citation mark, the words of the passage that support its line, and what kind of claim the line is (compile/claims.ts).
    ...claims,
    aliases: [...answersTo].filter(([norm]) => !pagesOfTheirOwn.has(norm)).map(([, name]) => name),
    // Names this page is also found under that have a page of their own; each is in `links` under its normal form.
    // With the pages an editorial decision tied to this one (compile/editorial.ts).
    see_also: alsoSee.map((x) => ({ ...x, short_title: short.get(x.id) ?? x.title })),
    // A page across documents the editors proposed: which kind (compile/synthesis.ts).
    page_kind: pageKind,
    questions: r.meta.questions ?? [],
    // Named as a title is, a capital first (util/text.ts): pages written before that rule filed some in lower case.
    categories: (r.meta.categories ?? []).map(asPageTitle),
    // People are named to those signed in (nameShown); a guest is told only that an editor wrote it.
    revision: {
      id: r.id,
      seq: r.seq,
      created_at: r.created_at,
      change_kind: r.change_kind,
      note: r.note,
      author: r.author,
      author_type: r.author_type,
      author_name: nameShown(viewer, signed(r.author_type, r.author_name)),
      model: r.model,
      // How its lines were held to its sources, in numbers. The rest of the record (the lines left out, and why) is for
      // whoever reviews it (api/review.ts).
      stats: { verify: r.stats.verify, coverage: r.stats.coverage },
      is_current: current,
      count: revisions,
    },
    // The revision whose text a reader should date the page by (see above); null only for a page with none of its own.
    content_revision: content
      ? { ...content, author_name: nameShown(viewer, signed(content.author_type, content.author_name)) }
      : null,
    // As of when the content is (as-of.ts): for the page as it is now, the one rule; for an older revision, its own sources' dates.
    as_of: current
      ? asOf
      : (docs
          .map((d) => d.issued)
          .filter((x): x is string => !!x)
          .sort()
          .pop() ?? null),
    // A locked page is not being updated, whatever is queued: the agents will leave it as it is.
    updating: (a.dirty || (busy?.n ?? 0) > 0) && current && ai?.mode !== 'locked',
    ai,
    document: a.document_id
      ? ownDocument(
          docs.find((d) => d.id === a.document_id),
          identities?.get(a.document_id),
        )
      : null,
    overview,
    other_mentions: others,
    version_id: a.version_id,
    // How a reader is shown each source's file at a passage (the source panel): as printed, as pages, as a picture, or as text.
    sources: docs.map((d) => ({ ...d, view: viewOf(d.format ?? '') })),
    segments: segs
      .sort((x, y) => x.doc_title.localeCompare(y.doc_title) || (x.ordinal ?? 1e9) - (y.ordinal ?? 1e9))
      .map((s) => ({
        id: s.id,
        ...(s.at !== s.id ? { at: s.at } : {}),
        document_id: s.document_id,
        doc_title: s.doc_title,
        doc_format: s.doc_format,
        label: s.label,
        path: s.path,
        kind: s.kind,
        text: s.text,
        current: s.current,
        page: s.page,
        page_end: s.page_end,
        page_label: s.page_label,
        cited: citedSet.has(s.id),
        media: mediaOf(s),
      })),
    links: Object.fromEntries(links),
    family,
    backlinks,
    notes,
    inlinks: a.inlinks,
    created_at: a.created_at,
    updated_at: a.updated_at,
    // In a space everything is its members' alone: said once, of the space, and not on every page of it.
    restricted: isRestricted(viewer, a),
    // Who else may read it: those who are in every one of these.
    ...(isRestricted(viewer, a) ? { readers: await readerNames(a.required_audiences) } : {}),
    fuller_id: fuller?.id ?? null,
    // Places where the documents behind this page say different things about the same matter (found by the patrol).
    // Shown only when both clauses are among this revision's own sources.
    conflicts: conflictItems.flatMap((c) => {
      const sa = segs.find((s) => s.id === c.a.segment_id);
      const sb = segs.find((s) => s.id === c.b.segment_id);
      if (!sa || !sb) return [];
      const key = disagreementKey(c);
      // What someone responsible decided about it, if anyone has looked.
      const review = reviews.get(key);
      return [
        {
          key,
          topic: c.topic,
          review: review ? { ...review, by: nameShown(viewer, review.by) } : null,
          sides: [
            { segment_id: sa.id, document_title: sa.doc_title, label: sa.label, quote: c.a.quote },
            { segment_id: sb.id, document_title: sb.doc_title, label: sb.label, quote: c.b.quote },
          ],
        },
      ];
    }),
    // Lines people wrote, by where they stand in the body, and whether a source changed under them since.
    human: locate(human, r.meta.human_stale, r.body).map((h) => ({ ...h, by: nameShown(viewer, h.by) })),
    human_summary: human?.summary ? { ...human.summary, by: nameShown(viewer, human.summary.by) } : null,
    human_hold: r.meta.human_hold ?? null,
    amendments: amendments.map((m) => ({
      ...m,
      document_title: docs.find((d) => d.id === m.document_id)?.title ?? '',
      changes_article_id: changePages.find((p) => p.version_id === m.version_id)?.id ?? null,
    })),
  };
}

/** An agent as a list shows it: its name now, and the one it wrote under when that differs. Null: written before agents had profiles. */
export function agentOf(r: {
  agent_id?: string | null;
  agent_name: string | null;
  agent_then: string | null;
}): { id: string | null; name: string; then: string | null } | null {
  const name = r.agent_name ?? r.agent_then;
  if (!name) return null;
  // Its card opens only while it has a profile to show (a profile retired since leaves the name alone).
  return {
    id: r.agent_name ? (r.agent_id ?? null) : null,
    name,
    then: r.agent_then && r.agent_then !== name ? r.agent_then : null,
  };
}

/**
 * What the history says under a revert that undid the agents' work: the reason picked and the
 * person's words, and whether the memory still stands. It stands while every source the undone text
 * rests on is at the edition it was undone on; the agents do not make that change again until then
 * (compile/proposals.ts standingRejections). Instructions changed since: a person is asked first.
 */
async function undoneBy(articleId: string): Promise<
  Map<
    string,
    {
      because: string | null;
      note: string;
      by_name: string | null;
      standing: boolean;
      lifted: { by_name: string | null; seq: number | null } | null;
    }
  >
> {
  const rows = await sql<
    {
      revert_id: string;
      because: string | null;
      note: string;
      by_name: string | null;
      standing: boolean;
      lifted: { by_name: string | null; seq: number | null } | null;
    }[]
  >`
    select x.stats->'rejected'->>'revert_id' as revert_id, x.stats->'rejected'->>'because' as because, x.decision_note as note, x.decided_by_name as by_name,
           -- Lifted when the revert was itself undone (compile/approve.ts liftUndone).
           case when x.status = 'outdated' then jsonb_build_object('by_name', x.stats->'lifted'->>'by_name',
             'seq', (select l.seq from revisions l where l.id = x.stats->'lifted'->>'revision_id')) end as lifted,
           x.status = 'rejected' and not exists (
             select 1 from jsonb_to_recordset(x.sources) s(document_id text, version_id text)
             left join documents d on d.id = s.document_id
             where d.id is null or d.current_version_id is distinct from s.version_id) as standing
    from proposals x join articles a on a.topic_id = x.topic_id and a.variant_key = x.variant_key
    where a.id = ${articleId} and (x.status = 'rejected' or x.stats ? 'lifted') and x.stats->'rejected'->>'code' = 'reverted' and x.stats->'rejected' ? 'revert_id'`;
  return new Map(rows.map(({ revert_id, ...r }) => [revert_id, r]));
}

export async function articleHistory(viewer: Viewer, id: string) {
  const [a] = await sql<
    {
      id: string;
      title: string;
      status: string;
      required_audiences: string[];
      level: number;
      current_revision_id: string | null;
    }[]
  >`
    select id, title, status, required_audiences, level, current_revision_id from articles where id = ${id}`;
  if (!a || a.status === 'retired' || !canSee(viewer, a)) return undefined;
  const rows = await sql<
    {
      id: string;
      seq: number;
      title: string;
      change_kind: string;
      note: string;
      author: string;
      author_type: string;
      author_name: string | null;
      model: string | null;
      created_at: Date;
      chars: number;
      delta: number | null;
      required_audiences: string[];
      level: number;
      approved_by_name: string | null;
      approved_by: string | null;
      approved_at: string | null;
      approved_partial: { taken: number; of: number } | null;
      settled_at: string | null;
      settled_taken: number;
      agent_id: string | null;
      agent_name: string | null;
      agent_then: string | null;
      approved_agent: string | null;
    }[]
  >`
    select r.id, r.seq, r.title, r.change_kind, case when ${sayable('r')} then r.note else '' end as note, r.author, r.author_type, r.author_name, r.model, r.created_at, r.required_audiences, r.level,
           -- A revision the agents proposed and a person (or an agent of another perspective) approved (compile/approve.ts).
           r.meta->'approved'->>'by_name' as approved_by_name, r.meta->'approved'->>'by' as approved_by, r.meta->'approved'->>'at' as approved_at, r.meta->'approved'->'partial' as approved_partial,
           coalesce(pa.name, r.meta->'approved'->'agent'->>'name') as approved_agent,
           -- A revision published by the policy on what stays unsettled, less the statements in dispute (review/settle.ts).
           r.meta->'settled'->>'at' as settled_at, coalesce((r.meta->'settled'->>'taken')::int, jsonb_array_length(r.meta->'settled'->'disputed'), 0)::int as settled_taken,
           ep.id as agent_id, ep.name as agent_name, r.meta->'agent'->>'name' as agent_then,
           length(r.summary) + length(r.body) as chars,
           -- How much the text grew or shrank against the revision before it.
           length(r.summary) + length(r.body) - lag(length(r.summary) + length(r.body)) over (order by r.seq) as delta
    from revisions r
    -- An agent's revision names the agent; a post's, written by its blogger, names the blogger (meta.post.by).
    left join editor_profiles ep on ep.id = coalesce(r.meta->'agent'->>'id', r.meta->'post'->>'by')
    left join editor_profiles pa on pa.id = r.meta->'approved'->'agent'->>'id'
    where r.article_id = ${id} and (r.id = ${a.current_revision_id} or ${sayable('r')}) order by r.seq desc`;
  const undone = await undoneBy(a.id);
  // A note is one line in the words of whoever wrote it, which may cite (api/kept.ts).
  const notes = await served(rows.map((r) => r.note));
  rows.forEach((r, i) => {
    r.note = notes[i]!;
  });
  return {
    id: a.id,
    title: a.title,
    // The name it goes by inside its source (shortTitle): never the title cut at a "/".
    short_title: (await shortTitles([a.id])).get(a.id) ?? a.title,
    revisions: rows
      .filter((r) => canSee(viewer, r))
      .map((r) => ({ r, undo: undone.get(r.id) }))
      .map(({ r, undo }) => ({
        seq: r.seq,
        title: r.title,
        change_kind: r.change_kind,
        note: r.note,
        author: r.author,
        author_type: r.author_type,
        // A person by name. An agent by its profile's name as it is now (and as it was, when renamed since); none for
        // revisions written before agents had profiles, and none for the system's own passes (links, tidying), which
        // carry the meta of the revision they were made on. The seat that ran the work ("Agent 1") is not an author.
        // A guest is not told which person (nameShown).
        author_name: r.author_type === 'user' ? nameShown(viewer, r.author_name) : null,
        agent: r.author_type === 'agent' ? agentOf(r) : null,
        model: r.model,
        created_at: r.created_at,
        chars: r.chars,
        delta: r.delta,
        is_current: r.id === a.current_revision_id,
        approved_by_name:
          r.approved_agent ?? (r.approved_by ? nameShown(viewer, r.approved_by_name) : r.approved_by_name),
        approved_at: r.approved_at,
        approved_partial: r.approved_partial,
        // A pass that only ties the page's links again carries the meta of the revision it was made on: it settled nothing.
        settled: r.settled_at && r.change_kind !== 'links' ? { at: r.settled_at, taken: r.settled_taken } : null,
        undo: undo
          ? {
              ...undo,
              by_name: nameShown(viewer, undo.by_name),
              lifted: undo.lifted ? { ...undo.lifted, by_name: nameShown(viewer, undo.lifted.by_name) } : null,
            }
          : null,
      })),
    // What the agents proposed and a person has not published: waiting, or turned down with a reason. Newest first.
    proposals: await proposalHistory(viewer, a.id, rows),
  };
}

/**
 * The proposals of a page that belong in its history: the one waiting and those people turned
 * down. Those set aside (a newer proposal or a published revision took their place) were never
 * decided by anyone and are left out; one approved is in the history as its revision.
 */
async function proposalHistory(viewer: Viewer, articleId: string, revisions: Array<{ id: string; seq: number }>) {
  const seqOf = new Map(revisions.map((r) => [r.id, r.seq]));
  const rows = await sql<
    {
      id: string;
      status: string;
      base_revision_id: string | null;
      change_kind: string;
      note: string;
      author_name: string | null;
      agent_name: string | null;
      model: string | null;
      created_at: Date;
      decided_at: Date | null;
      decided_by_name: string | null;
      decision_note: string;
      decision_code: string | null;
      hold: { by_name: string | null; at: string; note: string } | null;
      chars: number;
      required_audiences: string[];
      level: number;
      current: string | null;
    }[]
  >`
    select x.id, x.status, x.base_revision_id, x.change_kind, x.note, x.author_name, (select ep.name from editor_profiles ep where ep.id = x.author_profile_id) as agent_name,
           x.model, x.created_at, x.decided_at, x.decided_by_name, x.decision_note,
           x.stats->'rejected'->>'code' as decision_code, x.stats->'hold' as hold,
           length(x.summary) + length(x.body) as chars, x.required_audiences, x.level, a.current_revision_id as current
    from proposals x join articles a on a.topic_id = x.topic_id and a.variant_key = x.variant_key
    -- An undone revision is remembered as a rejection (compile/approve.ts); the history shows it as the revert it was.
    where a.id = ${articleId} and x.status in ('pending', 'rejected') and coalesce(x.stats->'rejected'->>'code', '') <> 'reverted'
    order by x.created_at desc limit 50`;
  return rows
    .filter((x) => canSee(viewer, x))
    .map((x) => ({
      id: x.id,
      status: x.status,
      change_kind: x.change_kind,
      note: x.note,
      // The writing agent's profile name as it is now; none for proposals made before agents had profiles (never the seat).
      author_name: x.agent_name,
      model: x.model,
      created_at: x.created_at,
      decided_at: x.decided_at,
      decided_by_name: nameShown(viewer, x.decided_by_name),
      decision_note: x.decision_note,
      decision_code: x.decision_code,
      hold: x.status === 'pending' && x.hold ? { ...x.hold, by_name: nameShown(viewer, x.hold.by_name) } : null,
      chars: x.chars,
      // The revision it was written against, by number; null for a page that did not exist yet.
      base_seq: x.base_revision_id ? (seqOf.get(x.base_revision_id) ?? null) : null,
      stale: x.status === 'pending' && (x.base_revision_id ?? null) !== x.current,
    }));
}

const docVisible = (viewer: Viewer, d: { audience_id: string; level: number }) =>
  canSee(viewer, { required_audiences: [d.audience_id], level: d.level });

/** How a list of documents may be ordered: by name, by use in the last 30 days, by how much the wiki cites it, by when it was issued. */
export type DocumentSort = 'name' | 'used' | 'cited' | 'issued';
export const DOCUMENT_SORTS: readonly DocumentSort[] = ['name', 'used', 'cited', 'issued'];

/** The way each order runs when none is asked for: names from the top, the rest from the most or the newest. */
const USUAL_DIRECTION: Record<DocumentSort, SortDirection> = {
  name: 'asc',
  used: 'desc',
  cited: 'desc',
  issued: 'desc',
};

/** Documents on one page of the list, and the most a caller may ask for at once. */
export const DOCUMENTS_PER_PAGE = 50;
const DOCUMENTS_PER_PAGE_MAX = 100;

export interface DocumentQuery {
  /** Part of a name or of a rule number. */
  q?: string;
  /** Only documents of this collection (its id). */
  collection?: string;
  /** Only documents of this type. */
  docType?: string;
  /**
   * Only documents lying at one place of a collection's tree (drive/): waiting to be filed outside any folder where
   * files are handed in, directly under the collection, or in one folder.
   */
  place?: 'waiting' | 'top' | { folder: string };
  /** Only documents marked with this security group (drive/security.ts), wherever they lie. */
  group?: string;
  sort?: DocumentSort;
  dir?: SortDirection;
  /** Counted from 1. */
  page?: number;
  size?: number;
}

/** What a list of documents can be narrowed to, with how many documents each choice holds. */
export interface DocumentFacets {
  collections: Array<{ id: string; name: string; n: number }>;
  doc_types: Array<{ type: string; n: number }>;
}

/**
 * SQL fragment: documents (alias `d`) the viewer may read. A document has one audience, so this is a plain membership
 * test. Administrators are held to it like anyone else (SECURITY.md).
 */
export const documentVisible = (viewer: Viewer) =>
  sql`d.audience_id = any(${viewer.audiences}::text[]) and d.level <= ${viewer.clearance}`;

/** A LIKE pattern for "contains this text", with the characters LIKE gives a meaning to taken literally. */
export const containing = (part: string) => `%${part.replace(/[\\%_]/g, '\\$&')}%`;

/** What someone typed into a filter box, as far as it is looked at. */
export const typedFilter = (q: string | undefined) => (q ?? '').trim().slice(0, 80);

/**
 * SQL fragment: documents whose name, issuer or rule number contains what was typed. Names are
 * compared in their normal form, so spacing, case and punctuation do not matter; the issuer as
 * written, case aside.
 */
function documentMatching(q: string | undefined) {
  const typed = typedFilter(q);
  if (!typed) return sql``;
  const name = normName(typed);
  return name
    ? sql`and (d.title_norm like ${containing(name)} or d.issuer ilike ${containing(typed)} or d.rule_no ilike ${containing(typed)})`
    : sql`and (d.issuer ilike ${containing(typed)} or d.rule_no ilike ${containing(typed)})`;
}

/**
 * SQL: the date a source's content is as of, as ingest/timeline.ts contentDates() decides it
 * (aliases `d` the document, `v` its edition in force, `p` that edition's profile): a date a
 * person set first (as of, effective, issued), then the edition's as of, effective and issued
 * dates as read. Dates may be partial ("2026", "2026-03"), which order as text.
 */
const contentDateOf = () => sql`coalesce(
  (select o.value #>> '{}' from document_overrides o where o.document_id = d.id and o.field = 'as_of'),
  (select o.value #>> '{}' from document_overrides o where o.document_id = d.id and o.field = 'effective'),
  (select o.value #>> '{}' from document_overrides o where o.document_id = d.id and o.field = 'issued'),
  p.profile -> 'dates' -> 'as_of' ->> 'value',
  v.effective_date::text, p.profile -> 'dates' -> 'effective' ->> 'value',
  v.issued_date::text, p.profile -> 'dates' -> 'issued' ->> 'value')`;

/**
 * The order of a list of documents (aliases: `d` the document, `u` its counted use, `v` its
 * edition in force). The direction turns what the list is ordered by; documents that tie on
 * it stay in name order either way, and a document with no date goes last whichever way the
 * dates run, since "no date" is neither old nor new.
 */
function documentOrder(sort: DocumentSort, dir: SortDirection) {
  const way = dir === 'asc' ? sql`asc` : sql`desc`;
  if (sort === 'used') return sql`coalesce(u.total, 0) ${way}, coalesce(u.citations, 0) ${way}, d.title, d.id`;
  if (sort === 'cited') return sql`coalesce(u.citations, 0) ${way}, coalesce(u.pages, 0) ${way}, d.title, d.id`;
  if (sort === 'issued') return sql`${contentDateOf()} ${way} nulls last, d.title, d.id`;
  return sql`d.title ${way}, d.id ${way}`;
}

/**
 * One page of the documents the viewer may read, with how many there are in all and what
 * the list can be narrowed to.
 *
 * Finding, ordering and cutting the page happen in the database: the list is as quick at
 * ten thousand documents as at ten, and what each row needs counted (its editions, its
 * pages, the pages still being written) is counted for the rows of the page only. How much
 * a document is cited and used comes from the counts kept in `document_usage`.
 *
 * The facets count every document the viewer may read that matches what was typed, whatever
 * collection or type the list is narrowed to: they are the choices on offer, and a choice
 * must not vanish from the list because another one was taken.
 */
export async function listDocuments(viewer: Viewer, query: DocumentQuery = {}) {
  const { page, size, offset } = pageOf(query.page, query.size, DOCUMENTS_PER_PAGE, DOCUMENTS_PER_PAGE_MAX);
  const sort = query.sort ?? 'name';
  const dir = query.dir ?? USUAL_DIRECTION[sort];
  await usageCounted(LIST_WINDOW);
  const matching = sql`${documentVisible(viewer)} ${documentMatching(query.q)}`;
  const place = query.place;
  const lying =
    place === 'waiting'
      ? sql`and d.filed_by = 'none' and d.folder_id is null`
      : place === 'top'
        ? sql`and d.folder_id is null and d.filed_by <> 'none'`
        : place
          ? sql`and d.folder_id = ${place.folder}`
          : sql``;
  const among = sql`${matching} ${query.collection ? sql`and d.collection_id = ${query.collection}` : sql``} ${query.docType ? sql`and d.doc_type = ${query.docType}` : sql``} ${query.group ? sql`and ${query.group} = any(d.security)` : sql``} ${lying}`;
  const [rows, [count], counted] = await Promise.all([
    sql<
      {
        id: string;
        title: string;
        doc_type: string;
        issuer: string | null;
        rule_no: string | null;
        restricted: boolean;
        collection_id: string;
        collection: string;
        folder_id: string | null;
        filed_by: 'none' | 'agent' | 'person';
        security: string[];
        /** Shown to its readers, or only worked from (auth/acl.ts, keptAudience). */
        shown: boolean;
        version_id: string | null;
        format: string | null;
        bytes: string | null;
        issued: string | null;
        revision_kind: string | null;
        versions: number;
        segments: number;
        articles: number;
        pending: number;
        updated_at: Date;
        cited_pages: number;
        citations: number;
        uses_30d: number;
        last_used: string | null;
        version_status: string | null;
        extraction: Extraction | null;
        parse_task: string | null;
        parse_activity: string | null;
      }[]
    >`
      with listed as (
        select d.id, row_number() over (order by ${documentOrder(sort, dir)}) as nth, u.pages, u.citations, u.total, u.last_used
        from documents d left join document_usage u on u.days = ${LIST_WINDOW} and u.document_id = d.id
             ${sort === 'issued' ? sql`left join document_versions v on v.id = d.current_version_id left join document_profiles p on p.version_id = v.id` : sql``}
        where ${among}
        order by nth limit ${size} offset ${offset}
      )
      select d.id, d.title, d.doc_type, d.issuer, d.rule_no, (${!viewer.space}::boolean and (readers_of(d.audience_id) <> ${ALL_AUDIENCE_ID} or d.level > 0)) as restricted, d.collection_id, c.name as collection,
             d.folder_id, d.filed_by, d.security, ${SHOWN} as shown, v.id as version_id, v.format, v.bytes::text as bytes,
             coalesce(v.issued_date, v.effective_date)::text as issued, v.revision_kind,
             (select count(*)::int from document_versions x where x.document_id = d.id and x.status = 'linked') as versions,
             coalesce(v.segment_count, 0) as segments,
             (select count(*)::int from topics t join articles a on a.topic_id = t.id where t.document_id = d.id and t.status = 'active' and a.status <> 'retired') as articles,
             (select count(*)::int from topics t where t.document_id = d.id and t.status = 'active' and t.dirty) as pending,
             d.updated_at,
             -- How much the wiki leans on this file, and how much it was reached in the last 30 days.
             coalesce(l.pages, 0) as cited_pages, coalesce(l.citations, 0) as citations, coalesce(l.total, 0) as uses_30d, l.last_used::text,
             -- Where its edition in force stands: being read, read whole, read in part, not readable.
             v.status as version_status, v.extraction, ${stateColumns()}
      from listed l join documents d on d.id = l.id join collections c on c.id = d.collection_id left join document_versions v on v.id = d.current_version_id
      order by l.nth`,
    sql<{ n: number }[]>`select count(*)::int as n from documents d where ${among}`,
    // Both counts from one pass over the documents: a row is a collection's or a type's, said by which of the two it was grouped on.
    sql<
      {
        by_type: boolean;
        collection_id: string | null;
        collection: string | null;
        doc_type: string | null;
        n: number;
      }[]
    >`
      select grouping(d.doc_type) = 0 as by_type, c.id as collection_id, c.name as collection, d.doc_type, count(*)::int as n
      from documents d join collections c on c.id = d.collection_id
      where ${matching}
      group by grouping sets ((c.id, c.name), (d.doc_type))
      -- Collections by name, as everywhere they are listed; types from the most documents down.
      order by c.name nulls last, n desc, d.doc_type`,
  ]);
  const facets: DocumentFacets = {
    collections: counted.filter((r) => !r.by_type).map((r) => ({ id: r.collection_id!, name: r.collection!, n: r.n })),
    doc_types: counted.filter((r) => r.by_type).map((r) => ({ type: r.doc_type!, n: r.n })),
  };
  // For the rows of this page only: the date the content is as of (and which date that is), and whether the title was read with confidence.
  const ids = rows.map((r) => r.id);
  const [dates, identities] = await Promise.all([contentDates(ids), sourceIdentities(ids)]);
  const documents = rows.map(({ version_status, extraction, parse_task, parse_activity, bytes, security, ...r }) => ({
    ...r,
    // Which groups a source is marked with is the drive's, as loadDocument says it: to administrators only.
    security: viewer.isAdmin ? security : [],
    bytes: bytes === null ? null : Number(bytes),
    content_date: dates.get(r.id) ?? null,
    title_uncertain: identities.get(r.id)?.title.uncertain ?? false,
    state: version_status ? processingState({ status: version_status, extraction, parse_task, parse_activity }) : null,
  }));
  // Files handed in at this place and not read into a source yet: shown where they were dropped, being read or not
  // readable, so that an upload is seen at once in the drive and not only in its sender's tray.
  const uploads =
    place && page === 1 && !query.q && !query.group && query.collection
      ? await uploadsAt(viewer, query.collection, place)
      : [];
  return { documents, uploads, total: count?.n ?? 0, page, size, sort, dir, facets };
}

/** A file handed in that is no source yet, as the drive lists it beside the sources of its place. */
export interface UploadRow {
  version_id: string;
  filename: string;
  format: string | null;
  bytes: number | null;
  uploaded_at: Date;
  /** The source it becomes is shown to its readers, or only worked from. */
  shown: boolean;
  state: ReturnType<typeof processingState>;
}

/** The files handed in at a place of a collection and not read into a source yet, newest first. */
async function uploadsAt(
  viewer: Viewer,
  collection: string,
  place: NonNullable<DocumentQuery['place']>,
): Promise<UploadRow[]> {
  // A file handed in with no place waits to be filed: its edition says so with no filing at all (ingest/upload.ts).
  const at =
    place === 'waiting'
      ? sql`v.folder_id is null and (v.filed_by is null or v.filed_by = 'none')`
      : place === 'top'
        ? sql`v.folder_id is null and v.filed_by is not null and v.filed_by <> 'none'`
        : sql`v.folder_id = ${place.folder}`;
  const rows = await sql<
    {
      id: string;
      filename: string;
      format: string | null;
      bytes: string | null;
      created_at: Date;
      shown: boolean;
      status: string;
      extraction: Extraction | null;
      parse_task: string | null;
      parse_activity: string | null;
    }[]
  >`
    select v.id, v.filename, v.format, v.bytes::text as bytes, v.created_at, v.original_open as shown, v.status, v.extraction, ${stateColumns()}
    from document_versions v
    where v.document_id is null and v.collection_id = ${collection} and v.status in ('uploaded', 'parsed', 'failed') and ${at}
      ${viewer.isAdmin ? sql`` : sql`and v.uploaded_by = ${viewer.userId ?? ''}`}
    order by v.created_at desc limit 50`;
  const readable = await readableVersions(
    viewer,
    rows.map((r) => r.id),
  );
  return rows
    .filter((r) => readable.has(r.id))
    .map((r) => ({
      version_id: r.id,
      filename: r.filename,
      format: r.format,
      bytes: r.bytes === null ? null : Number(r.bytes),
      uploaded_at: r.created_at,
      shown: r.shown,
      // Read, and being taken in as a source: still on its way.
      state: r.status === 'parsed' && !r.parse_task ? 'extracting' : processingState(r),
    }));
}

/** What the front page says about the wiki as a whole: how much the viewer may read, and the concepts most pages link to. */
export interface WikiOverview {
  documents: number;
  articles: number;
  concepts: number;
  popular: Array<{ id: string; title: string; inlinks: number }>;
  /**
   * The pages the editors wrote across sources (comparisons, outlooks over time, briefings, explainers), newest first:
   * what the wiki made of its sources that no one source says.
   */
  across: Array<{ id: string; title: string; page_kind: string | null; sources: number; updated_at: Date }>;
}

/**
 * How long the front page's figures are good for, and how old they may be and still be shown
 * while new ones are worked out.
 */
const OVERVIEW_FRESH_MS = 60_000;
const OVERVIEW_STALE_MS = 10 * 60_000;

/**
 * Counting the pages one reader may read means testing every page against that reader's
 * audiences: a pass over the pages and the topics, the same for one reader as for a
 * thousand. The front page is the most opened page there is and these figures are for
 * scale, so they are worked out once a minute for each set of permissions, once however
 * many ask at the same moment, and one set of permissions at a time (util/kept-fresh.ts).
 */
const overviews = keptByScope<WikiOverview>(OVERVIEW_FRESH_MS, OVERVIEW_STALE_MS);

export const wikiOverview = (viewer: Viewer, collections: string[] = []): Promise<WikiOverview> =>
  overviews.get(`${viewerScope(viewer)}|${collections.join(',')}`, () => countOverview(viewer, collections));

/**
 * The collections a reader narrowed the home page to (`?collection=a,b`): ids only, at most a
 * dozen. Empty: everything the reader may read.
 */
export const collectionsParam = (value: string | undefined): string[] =>
  [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter((x) => /^col_[a-z0-9]+$/.test(x)),
    ),
  ].slice(0, 12);

/** Whether a page draws on a source in one of these collections (always, when none are given). */
export const pageInCollections = (alias: string, collections: string[]) =>
  collections.length === 0
    ? sql`true`
    : sql`exists (select 1 from revisions cr join documents cd on cd.id = any(cr.evidence_document_ids) where cr.id = ${sql(alias)}.current_revision_id and cd.collection_id = any(${collections}))`;

async function countOverview(viewer: Viewer, collections: string[] = []): Promise<WikiOverview> {
  const readable = sql`a.status <> 'retired' and a.current_revision_id is not null and ${visible(viewer, 'a')} and ${pageInCollections('a', collections)}`;
  // One statement after another: each is a pass of its own, and the point is not to run them side by side.
  const [docs] = await sql<{ n: number }[]>`
    select count(*)::int as n from documents d where ${documentVisible(viewer)} ${collections.length ? sql`and d.collection_id = any(${collections})` : sql``}`;
  // A page is a topic the viewer can read some variant of. Counting topics, not variants, is
  // both what "pages" means to a reader and the lighter question: the topics are matched
  // against the ids of the readable pages, with no page compared against its siblings.
  const [pages] = await sql<{ articles: number; concepts: number }[]>`
    select count(*)::int as articles, count(*) filter (where t.kind = 'concept')::int as concepts
    from topics t where exists (select 1 from articles a where a.topic_id = t.id and ${readable})`;
  // Read from the most linked-to page down (migrations/023_overview.sql) until fourteen concepts are found.
  const popular = await sql<{ id: string; title: string; inlinks: number }[]>`
    select a.id, a.title, a.inlinks from articles a join topics t on t.id = a.topic_id
    where t.kind = 'concept' and ${readable} and ${fullest(viewer, 'a')}
    order by a.inlinks desc, a.updated_at desc limit 14`;
  // By when the page's words last changed: a pass that only ties its links again is not news of it.
  const across = await sql<WikiOverview['across']>`
    select a.id, a.title, t.page_kind, (select count(*)::int from documents d where d.id = any(r.evidence_document_ids) and ${SHOWN}) as sources,
           coalesce((select max(x.created_at) from revisions x where x.article_id = a.id and x.change_kind <> 'links'), a.updated_at) as updated_at
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where t.kind = 'synthesis' and t.status = 'active' and ${readable} and ${fullest(viewer, 'a')}
    order by 5 desc, a.id limit 14`;
  return {
    documents: docs?.n ?? 0,
    articles: pages?.articles ?? 0,
    concepts: pages?.concepts ?? 0,
    popular: [...popular],
    across: [...across],
  };
}

/** An administrator may remove any document; anyone else only one whose every file they uploaded themselves. */
export async function mayRemove(viewer: Viewer, documentId: string): Promise<boolean> {
  if (viewer.guest || !viewer.userId) return false;
  if (viewer.isAdmin) return true;
  const [r] = await sql<{ n: number; mine: number }[]>`
    select count(*)::int as n, count(*) filter (where uploaded_by = ${viewer.userId})::int as mine from document_versions where document_id = ${documentId}`;
  return !!r && r.n > 0 && r.n === r.mine;
}

/** Runs of a long sheet's rows sent with the source (segment/segmenter.ts, recordPassages): about eight hundred rows. */
const ROW_RUNS_SHOWN = 40;

/**
 * A source as a reader sees it: its facts, its readings, the pages on it, and its passages with the pages citing each.
 * `passages: false` leaves the passages out, for whoever shows only the facts: a long source's are megabytes.
 */
export async function loadDocument(
  viewer: Viewer,
  id: string,
  versionId?: string,
  { passages = true }: { passages?: boolean } = {},
) {
  const [d] = await sql<
    {
      id: string;
      title: string;
      doc_type: string;
      issuer: string | null;
      rule_no: string | null;
      audience_id: string;
      level: number;
      authority: number;
      current_version_id: string | null;
      collection: string;
      collection_id: string;
      readers: string | null;
      meta: Record<string, unknown>;
      filed_by: 'none' | 'agent' | 'person';
      folder_path: Array<{ id: string; name: string }> | null;
      security: string[];
    }[]
  >`
    select d.id, d.title, d.doc_type, d.issuer, d.rule_no, d.audience_id, d.level, d.authority, d.current_version_id, c.name as collection, c.id as collection_id, au.name as readers, d.meta,
           d.filed_by, d.security,
           -- Where it lies in its collection's folders (drive/), from the top down.
           (with recursive up as (
              select f.id, f.parent_id, f.name, 1 as lv from folders f where f.id = d.folder_id
              union all select p.id, p.parent_id, p.name, up.lv + 1 from folders p join up on p.id = up.parent_id
            ) select json_agg(json_build_object('id', id, 'name', name) order by lv desc) from up) as folder_path
    from documents d join collections c on c.id = d.collection_id left join audiences au on au.id = d.audience_id where d.id = ${id}`;
  if (!d || !docVisible(viewer, d)) return undefined;
  const [versions, pages, removable, usage, facts] = await Promise.all([
    sql<
      {
        id: string;
        filename: string;
        format: string;
        status: string;
        issued: string | null;
        revision_kind: string | null;
        rule_no: string | null;
        version_seq: number | null;
        page_count: number | null;
        segment_count: number | null;
        bytes: string;
        created_at: Date;
        changed: number;
        added: number;
        removed: number;
        extraction: Extraction | null;
        error: string | null;
        intake: Intake | null;
        parse_task: string | null;
        parse_activity: string | null;
        mine: boolean;
        uploader_name: string | null;
      }[]
    >`
    select v.id, v.filename, v.format, v.status, coalesce(v.issued_date, v.effective_date)::text as issued, v.revision_kind, v.meta->'header'->>'rule_no' as rule_no,
           v.version_seq, v.page_count, v.segment_count, v.bytes::text, v.created_at, v.extraction, v.error, v.intake, ${stateColumns()},
           -- The viewer uploaded it, and so may have it read again (POST /api/versions/:id/reparse); who uploaded it is not said.
           coalesce(v.uploaded_by = ${viewer.userId}, false) as mine,
           (select u.name from users u where u.id = v.uploaded_by) as uploader_name,
           (select count(*)::int from version_segments s where s.version_id = v.id and s.change = 'modified') as changed,
           (select count(*)::int from version_segments s where s.version_id = v.id and s.change = 'added') as added,
           (select count(*)::int from version_removed s where s.version_id = v.id) as removed
    from document_versions v where v.document_id = ${id} order by v.version_seq desc nulls last, v.created_at desc`,
    sql<
      {
        id: string;
        title: string;
        kind: string;
        name: string;
        summary: string;
        required_audiences: string[];
        level: number;
        updated_at: Date;
      }[]
    >`
      select a.id, a.title, t.kind, t.name, a.summary, a.required_audiences, a.level, a.updated_at
      from topics t join articles a on a.topic_id = t.id
      where t.document_id = ${id} and t.status = 'active' and a.status <> 'retired' and a.current_revision_id is not null
      order by case t.kind when 'doc' then 0 when 'section' then 1 else 2 end, t.created_at, t.id`,
    mayRemove(viewer, id),
    documentUsageOf(id),
    // Who the source is, its profile, its dates kept apart, and its relations with sources the viewer may read (source-facts.ts).
    sourceFacts(viewer, id),
  ]);
  const shown =
    versions.find((v) => v.id === versionId) ?? versions.find((v) => v.id === d.current_version_id) ?? versions[0];
  const segments =
    passages && shown
      ? await sql<
          {
            id: string;
            ordinal: number;
            kind: string;
            label: string;
            path: string[];
            text: string;
            change: string;
            page: number | null;
            page_end: number | null;
            page_label: string | null;
            material: boolean;
            media_w: number | null;
            media_h: number | null;
            quality: string[];
            run: boolean;
          }[]
        >`
        select s.id, vs.ordinal, s.kind, vs.key like 'rows:%' as run, vs.label, vs.path, s.text, vs.change, vs.page_start as page, vs.page_end, vs.page_label, s.material, m.width as media_w, m.height as media_h,
               coalesce(q.flags, '{}') as quality
        from version_segments vs join segments s on s.id = vs.segment_id left join media m on m.id = s.media_id
        left join passage_quality q on q.version_id = vs.version_id and q.ordinal = vs.ordinal
        -- A register of thousands of rows is not sent whole: its first runs of rows (segment/segmenter.ts), and any other by its own address.
        where vs.version_id = ${shown.id} and (vs.key not like 'rows:%' or vs.ordinal <= (
          select min(r.ordinal) + ${ROW_RUNS_SHOWN - 1} from version_segments r where r.version_id = ${shown.id} and r.key like 'rows:%'))
        order by vs.ordinal`
      : [];
  // Asked of any source that has rows: the runs sent are counted from its first sheet's on, whatever lies between them.
  const rowRuns = segments.filter((s) => s.run).length;
  const [runs] =
    rowRuns > 0
      ? await sql<{ n: number }[]>`
        select count(*)::int as n from version_segments where version_id = ${shown!.id} and key like 'rows:%'`
      : [];
  const rowRunsLeft = runs ? runs.n - rowRuns : 0;
  // Which articles cite each segment: provenance read from the source side. A page citing a passage of an earlier
  // reading of the file cites the passage it went to (ingest/successors.ts).
  const ids = segments.map((s) => s.id);
  const citing = segments.length
    ? await sql<
        {
          segment_id: string;
          id: string;
          title: string;
          kind: string;
          name: string;
          required_audiences: string[];
          level: number;
        }[]
      >`
        select distinct passage_now(c.segment_id) as segment_id, a.id, a.title, t.kind, t.name, a.required_audiences, a.level
        from citations c join articles a on a.current_revision_id = c.revision_id join topics t on t.id = a.topic_id
        -- One list of passages, so that the index on citations is used: with "or" every citation of the wiki is read.
        where c.segment_id = any(array(select unnest(${ids}::text[]) union select p.segment_id from passage_successors p where p.successor_id = any(${ids})))
          and a.status <> 'retired'`
    : [];
  const bySeg = new Map<string, Array<{ id: string; title: string; kind: string }>>();
  for (const c of citing) {
    if (!canSee(viewer, c)) continue;
    const list = bySeg.get(c.segment_id) ?? [];
    if (!list.some((x) => x.id === c.id))
      bySeg.set(c.segment_id, [...list, { id: c.id, title: shortTitle(c.title, c.kind, c.name), kind: c.kind }]);
  }
  const articles = pages
    .filter((a) => canSee(viewer, a))
    .map((a) => ({
      id: a.id,
      title: a.title,
      short_title: shortTitle(a.title, a.kind, a.name),
      kind: a.kind,
      summary: a.summary,
      updated_at: a.updated_at,
    }));
  return {
    id: d.id,
    title: d.title,
    doc_type: d.doc_type,
    issuer: d.issuer,
    rule_no: d.rule_no,
    collection: d.collection,
    collection_id: d.collection_id,
    authority: d.authority,
    // Who may read it: the readers of its collection.
    readers: { name: d.readers, everyone: d.audience_id === ALL_AUDIENCE_ID && d.level === 0 },
    current_version_id: d.current_version_id,
    shown_version_id: shown?.id ?? null,
    restricted: !viewer.space && (readersOf(d.audience_id) !== ALL_AUDIENCE_ID || d.level > 0),
    can_remove: removable,
    folder_path: d.folder_path ?? [],
    filed_by: d.filed_by,
    // Shown to its readers, or only worked from: then whoever brought it in and an administrator read this and nobody else.
    shown: !isKept(d.audience_id),
    // The groups it is secured to, for those who keep the drive.
    ...(viewer.isAdmin ? { security: d.security } : {}),
    usage,
    // How a reader is shown each: as printed, as a picture, or as its text (view.ts).
    versions: versions.map((v) => ({ ...withState(viewer, v), view: viewOf(v.format) })),
    articles,
    segments: segments.map(({ media_w, media_h, ...s }) => ({
      ...s,
      media: mediaOf({ media_w, media_h }),
      articles: bySeg.get(s.id) ?? [],
    })),
    // Runs of a long sheet's rows not sent here: found by search, and opened one by one (GET /api/segments/:id/context).
    ...(rowRunsLeft > 0 ? { row_runs_left: rowRunsLeft } : {}),
    ...facts,
  };
}

/** Old and new text of a revision, clause by clause, in reading order. */
export async function compareVersion(viewer: Viewer, versionId: string) {
  const [v] = await sql<
    {
      id: string;
      document_id: string;
      version_seq: number;
      audience_id: string;
      level: number;
      title: string;
      issued: string | null;
      rule_no: string | null;
    }[]
  >`
    select v.id, v.document_id, v.version_seq, d.audience_id, d.level, d.title, coalesce(v.issued_date, v.effective_date)::text as issued, v.meta->'header'->>'rule_no' as rule_no
    from document_versions v join documents d on d.id = v.document_id where v.id = ${versionId}`;
  if (!v || !docVisible(viewer, v)) return undefined;
  const [prev] = await sql<{ id: string; issued: string | null; rule_no: string | null }[]>`
    select id, coalesce(issued_date, effective_date)::text as issued, meta->'header'->>'rule_no' as rule_no from document_versions
    where document_id = ${v.document_id} and status = 'linked' and version_seq < ${v.version_seq} order by version_seq desc limit 1`;
  const now = await sql<
    {
      id: string;
      ordinal: number;
      label: string;
      text: string;
      change: string;
      similarity: number | null;
      prev_segment_id: string | null;
    }[]
  >`
    select s.id, vs.ordinal, vs.label, s.text, vs.change, vs.similarity, vs.prev_segment_id
    from version_segments vs join segments s on s.id = vs.segment_id
    -- Of a long sheet's entries, those that changed: thousands that did not are not worth sending.
    where vs.version_id = ${v.id} and (s.kind <> 'rows' or vs.change <> 'same') order by vs.ordinal`;
  const before = prev
    ? await sql<{ id: string; ordinal: number; label: string; text: string }[]>`
        select s.id, vs.ordinal, vs.label, s.text from version_segments vs join segments s on s.id = vs.segment_id
        where vs.version_id = ${prev.id} and (s.kind <> 'rows' or not exists (
          select 1 from version_segments x where x.version_id = ${v.id} and x.segment_id = s.id)) order by vs.ordinal`
    : [];
  const oldById = new Map(before.map((b) => [b.id, b]));
  const matched = new Set<string>();
  type Row = {
    change: string;
    similarity: number | null;
    old: { id: string; label: string; text: string } | null;
    new: { id: string; label: string; text: string } | null;
    at: number;
  };
  const rows: Row[] = [];
  let lastOld = -1;
  for (const n of now) {
    const o = n.change === 'same' ? oldById.get(n.id) : n.prev_segment_id ? oldById.get(n.prev_segment_id) : undefined;
    if (o) {
      matched.add(o.id);
      lastOld = o.ordinal;
    }
    rows.push({
      change: prev ? n.change : 'same',
      similarity: n.similarity,
      old: o ? { id: o.id, label: o.label, text: o.text } : null,
      new: { id: n.id, label: n.label, text: n.text },
      at: o ? o.ordinal : lastOld + 0.5,
    });
  }
  // Removed clauses are placed where they stood in the old text.
  for (const o of before)
    if (!matched.has(o.id))
      rows.push({
        change: 'removed',
        similarity: null,
        old: { id: o.id, label: o.label, text: o.text },
        new: null,
        at: o.ordinal - 0.25,
      });
  const order = new Map(rows.filter((r) => r.new).map((r, i) => [r, i]));
  rows.sort((a, b) => (a.new && b.new ? order.get(a)! - order.get(b)! : a.at - b.at));
  return {
    document: { id: v.document_id, title: v.title },
    version: { id: v.id, issued: v.issued, rule_no: v.rule_no },
    previous: prev ?? null,
    counts: {
      modified: rows.filter((r) => r.change === 'modified').length,
      added: rows.filter((r) => r.change === 'added').length,
      removed: rows.filter((r) => r.change === 'removed').length,
      same: rows.filter((r) => r.change === 'same').length,
    },
    rows: rows.map(({ at: _at, ...r }) => r),
  };
}

/**
 * Which changes to list. `pages`: what changed in pages after they were first written; `documents`: sources taken in;
 * `people`: what people did; `changes`: both page changes and sources (the home page's list, and the recent changes'
 * usual view), without the first drafts that are the bulk of an import; `all`: everything.
 */
export type RecentShow = 'pages' | 'changes' | 'people' | 'documents' | 'all';
/**
 * `runs`: only what a patrol's maintenance pass rewrote (refresh, review; revisions.stats.run); `drafts`: only the
 * first drafts of pages. The `pages` and `changes` views leave both out, and the list has those of the same stretch
 * beside, shown as one line per run (api/app.ts /api/events).
 */
type FeedShow = RecentShow | 'runs' | 'drafts';
/**
 * SQL: the page change of event `e` was written by a maintenance run. Only an agent's revision is one: a person's edit
 * and the system's pass over a page's links keep the stats of the revision they were made on (api/edit.ts, compile/detail.ts).
 */
const ofRun = sql`exists (select 1 from revisions xr where xr.id = e.data->>'revision_id' and xr.author_type = 'agent' and xr.stats ? 'run')`;
export const RECENT_SHOWS: readonly RecentShow[] = ['pages', 'changes', 'people', 'documents', 'all'];
/** Who made a change: a person, or the AI (the writers, and the system's own passes over pages). A source taken in is neither's. */
export type RecentBy = 'people' | 'ai';
export const RECENT_BY: readonly RecentBy[] = ['people', 'ai'];

/**
 * What narrows the feed besides its view: `collections` (a source in one of them, or a page drawing on one), `by` (who
 * made the change), and `after` (an event id), the lower end of a stretch for a list fetched beside another.
 */
interface Narrow {
  collections?: string[];
  by?: RecentBy;
  after?: string;
}

/**
 * The change feed, newest first. A page's change carries what its revision was: which one,
 * who saved it, and how much text it added or took away.
 *
 * Each filter is a condition on the event itself, written as the partial index for it is
 * (migrations/017_read_paths.sql), so a page of the feed reads about a page of events. An
 * edit by a person is recorded with that person as the actor, in the statement that saves
 * the revision.
 */
export async function recentEvents(
  viewer: Viewer,
  limit = 50,
  before?: string,
  show: FeedShow = 'all',
  narrow: Narrow = {},
) {
  const rows = await feed(viewer, limit, before, show, narrow);
  if (!viewer.guest) return rows;
  // A guest is not told which person saved a change (nameShown): neither on the line nor in what the event recorded.
  return rows.map((e) => ({ ...e, author_name: null, data: (({ author_name: _n, ...data }) => data)(e.data) }));
}

async function feed(
  viewer: Viewer,
  limit: number,
  before: string | undefined,
  show: FeedShow,
  { collections = [], by, after }: Narrow,
) {
  const only =
    show === 'changes'
      ? // The home page's few lines: a maintenance run's rewrites are in the recent changes, as one line.
        sql`and e.kind <> 'article.created' and not ${ofRun}`
      : show === 'pages'
        ? sql`and e.subject_type = 'article' and e.kind <> 'article.created' and not ${ofRun}`
        : show === 'runs'
          ? sql`and e.subject_type = 'article' and e.kind = 'article.updated' and ${ofRun}`
          : show === 'drafts'
            ? sql`and e.kind = 'article.created'`
            : show === 'people'
              ? sql`and e.actor like 'user:%'`
              : show === 'documents'
                ? sql`and e.subject_type = 'document'`
                : sql``;
  // People are their own actors (user:…); the AI is whoever else changed a page.
  const who =
    by === 'people'
      ? sql`and e.actor like 'user:%'`
      : by === 'ai'
        ? sql`and e.subject_type = 'article' and e.actor not like 'user:%'`
        : sql``;
  // Narrowed to collections: a source in one of them, or a page drawing on one.
  const inside = collections.length
    ? sql`and case when e.subject_type = 'document' then exists (select 1 from documents xd where xd.id = e.subject_id and xd.collection_id = any(${collections}))
                   when e.subject_type = 'article' then exists (select 1 from articles xa where xa.id = e.subject_id and ${pageInCollections('xa', collections)})
                   else false end`
    : sql``;
  return sql<
    {
      id: string;
      at: Date;
      kind: string;
      actor: string;
      subject_type: string;
      subject_id: string;
      title: string;
      data: Record<string, unknown>;
      seq: number | null;
      prev_seq: number | null;
      chars: number | null;
      delta: number | null;
      author_type: string | null;
      author_name: string | null;
      agent_id: string | null;
      agent_name: string | null;
      agent_then: string | null;
      run: string | null;
      name: string | null;
      parent: string | null;
      parent_id: string | null;
      /** Who issued the source the line is about (a page: the source it is written from, when it is one). */
      issuer: string | null;
    }[]
  >`
    select e.id::text, e.at, e.kind, e.actor, e.subject_type, e.subject_id,
           -- A page, or a source, by the name it has now: a source renamed since keeps no old title in the list.
           coalesce(pg.title, (select xd.title from documents xd where e.subject_type = 'document' and xd.id = e.subject_id), e.title) as title,
           -- Which sources it was written from is what the page says where it cites them, not what the list does.
           e.data - 'document_ids' as data,
           rv.seq, rv.prev_seq, rv.chars, rv.chars - rv.prev_chars as delta, rv.author_type,
           -- A person by name; an agent by its profile (agentOf), never by the seat that ran it.
           case when rv.author_type = 'user' then rv.author_name end as author_name,
           (select ep.id from editor_profiles ep where ep.id = rv.agent_id) as agent_id,
           (select ep.name from editor_profiles ep where ep.id = rv.agent_id) as agent_name, rv.agent_then, rv.run,
           -- A page's own name and the source it is part of, as they are now: a list shows them apart
           -- instead of cutting the stored "<source>/<name>" title at a "/" (see shortTitle). A source's
           -- own page shows the source's name as it is now, not the one it had when the event was recorded.
           pg.name, pg.parent, pg.parent_id,
           coalesce(pg.issuer, (select nullif(btrim(xd.issuer), '') from documents xd where e.subject_type = 'document' and xd.id = e.subject_id)) as issuer
    from events e
    left join lateral (
      select case when t.kind = 'doc' then ea.title else null end as title,
             case when t.kind in ('section', 'changes') then t.name else null end as name,
             case when t.kind in ('section', 'changes') then d.title else null end as parent,
             case when t.kind in ('section', 'changes') and ${SHOWN} then d.id else null end as parent_id,
             case when ${SHOWN} then nullif(btrim(d.issuer), '') end as issuer
      from articles ea join topics t on t.id = ea.topic_id left join documents d on d.id = t.document_id
      where e.subject_type = 'article' and ea.id = e.subject_id
    ) pg on true
    left join lateral (
      -- An agent's revision names the agent; a post's, written by its blogger, names the blogger (meta.post.by).
      select r.seq, r.author_type, r.author_name, coalesce(r.meta->'agent'->>'id', r.meta->'post'->>'by') as agent_id, r.meta->'agent'->>'name' as agent_then,
             -- The run an agent's revision was written in (ofRun): not one a person's edit or a pass over links kept.
             case when r.author_type = 'agent' then r.stats->>'run' end as run,
             length(r.summary) + length(r.body) as chars, p.seq as prev_seq, p.chars as prev_chars
      from revisions r
      left join lateral (
        select x.seq, length(x.summary) + length(x.body) as chars from revisions x where x.article_id = r.article_id and x.seq < r.seq order by x.seq desc limit 1
      ) p on true
      where e.subject_type = 'article' and r.id = e.data->>'revision_id'
    ) rv on true
    where ${visible(viewer, 'e')} ${before ? sql`and e.id < ${before}` : sql``} ${after ? sql`and e.id > ${after}` : sql``} ${only} ${who} ${inside}
      and not exists (select 1 from articles ea where e.subject_type = 'article' and ea.id = e.subject_id and not ${fullest(viewer, 'ea')})
    order by e.id desc limit ${Math.max(1, Math.min(200, limit))}`;
}

/** The collections that hold a source this reader may read, by name: what the home page's chooser offers. */
export async function readableCollections(viewer: Viewer): Promise<Array<{ id: string; name: string }>> {
  return sql<{ id: string; name: string }[]>`
    select c.id, c.name from collections c
    where exists (select 1 from documents d where d.collection_id = c.id and ${documentVisible(viewer)})
    order by c.created_at`;
}

/** How many lines the home page's list of changes has, at most (the page shows six). */
export const HOME_EVENTS = 8;
/** Sources taken in by one person within this long of each other were one upload: one line. */
const BATCH_MS = 12 * 3600_000;

/**
 * What changed lately, as the home page lists it: page changes and sources taken in, newest
 * first. Sources uploaded together (one after another by the same person) are one line, carrying
 * how many they were in `batch`: a bulk import is one event to a reader, not a screenful. A page
 * or source changed more than once is one line too, at its latest change: the list says what
 * changed, and its history says how often.
 */
/**
 * The latest change of each page or source, the most recent first: a short list (the wiki's front) where a page
 * changed twice in a row is one line, not two that read like a mistake. The recent changes page shows every one.
 */
export async function latestChanges(viewer: Viewer, limit: number) {
  const events = await recentEvents(viewer, limit * 6, undefined, 'changes');
  const listed = new Set<string>();
  const out: Array<(typeof events)[number]> = [];
  for (const e of events) {
    const subject = `${e.subject_type}:${e.subject_id}`;
    if (listed.has(subject)) continue;
    listed.add(subject);
    out.push(e);
    if (out.length === limit) break;
  }
  return out;
}

export async function homeEvents(viewer: Viewer, collections: string[] = []) {
  const events = await recentEvents(viewer, HOME_EVENTS * 6, undefined, 'changes', { collections });
  const out: Array<(typeof events)[number] & { batch: number }> = [];
  const listed = new Set<string>();
  for (const e of events) {
    const subject = `${e.subject_type}:${e.subject_id}`;
    if (listed.has(subject)) continue;
    listed.add(subject);
    const last = out.at(-1);
    if (
      last &&
      e.kind === 'document.added' &&
      last.kind === 'document.added' &&
      e.actor === last.actor &&
      last.at.getTime() - e.at.getTime() < BATCH_MS
    ) {
      last.batch++;
      continue;
    }
    if (out.length === HOME_EVENTS) break;
    out.push({ ...e, batch: 1 });
  }
  return out;
}

/**
 * A version as the files and document pages show it: where it stands (`state`, ingest/state.ts)
 * beside how well it was read (`extraction`), and what it was when taken in (`intake`). Who
 * uploaded it is told to administrators only.
 */
function withState<
  T extends {
    status: string;
    extraction: Extraction | null;
    intake: Intake | null;
    parse_task: string | null;
    parse_activity: string | null;
    uploader_name?: string | null;
  },
>(viewer: Viewer, v: T) {
  const { parse_task, parse_activity, intake, uploader_name, ...rest } = v;
  // An administrator is told who by name, not by an id; anyone else is not told.
  const shown = !intake
    ? intake
    : viewer.isAdmin
      ? { ...intake, ...(intake.uploaded_by ? { uploaded_by_name: uploader_name ?? null } : {}) }
      : (({ uploaded_by: _u, ...i }) => i)(intake);
  return {
    ...rest,
    state: processingState({ status: v.status, extraction: v.extraction, parse_task, parse_activity }),
    intake: shown,
  };
}

/** Where every recently uploaded file stands in the pipeline. */
/** The work of taking files in, which the bar marks beside the drive: not the agents' own, which never ends. */
const READING = ['parse', 'link', 'relate', 'file', 'index_document'];

/** How much of that work is under way: queued or running, and of a kind that may start now (pause.ts). */
export async function readingNow(space?: string): Promise<number> {
  const kinds = runnableKinds(READING, { paused: !!(await currentPause()), writer: writerSet() });
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from tasks where status in ('queued', 'running') and kind = any(${kinds}) ${space ? sql`and scope = ${space}` : sql``}`;
  return row?.n ?? 0;
}

export async function pipelineStatus(viewer: Viewer) {
  const files = await sql<
    {
      id: string;
      filename: string;
      format: string;
      status: string;
      error: string | null;
      bytes: string;
      created_at: Date;
      document_id: string | null;
      title: string | null;
      extraction: Extraction | null;
      intake: Intake | null;
      parse_task: string | null;
      parse_activity: string | null;
      mine: boolean;
      uploader_name: string | null;
      audience_id: string;
      level: number;
      collection: string;
      /** Shown to its readers, or only worked from: of the source it is, or as it was handed in before it is one. */
      shown: boolean;
      is_current: boolean;
      topics: number;
      dirty: number;
      articles: number;
      planned: boolean;
    }[]
  >`
    select v.id, v.filename, v.format, v.status, v.error, v.bytes::text, v.created_at, v.document_id, coalesce(d.title, v.title) as title, v.extraction,
           v.intake, ${stateColumns()},
           -- The viewer uploaded it, and so may have it read again or take it back; who uploaded it is not said.
           coalesce(v.uploaded_by = ${viewer.userId}, false) as mine,
           (select u.name from users u where u.id = v.uploaded_by) as uploader_name,
           c.audience_id, c.level, c.name as collection, case when d.id is null then v.original_open else ${SHOWN} end as shown,
           d.current_version_id = v.id as is_current,
           (select count(*)::int from topics t where t.document_id = v.document_id and t.status = 'active') as topics,
           (select count(*)::int from topics t where t.document_id = v.document_id and t.status = 'active' and t.dirty) as dirty,
           (select count(*)::int from topics t join articles a on a.topic_id = t.id where t.document_id = v.document_id and a.status <> 'retired') as articles,
           -- Its pages are planned, or are being planned again. (The work done is not kept for ever, and came with no wiki that
           -- was loaded: a source with pages has been planned.)
           case when exists (select 1 from tasks k where k.kind = 'plan' and k.key = v.document_id and k.status in ('queued', 'running')) then false
                else exists (select 1 from topics t where t.document_id = v.document_id)
                  or exists (select 1 from tasks k where k.kind = 'plan' and k.key = v.document_id and k.status = 'done') end as planned
    from document_versions v join collections c on c.id = v.collection_id left join documents d on d.id = v.document_id
    where ${viewer.space ? sql`c.id = ${viewer.space.id}` : sql`c.kind = 'shared'`}
    order by v.created_at desc limit 200`;
  // Read as their files are: by their source's readers, or before they are one, by their collection's or their
  // security folder's (auth/readable.ts). The collection alone would name what was handed in to a group.
  const readable = await readableVersions(
    viewer,
    files.map((f) => f.id),
  );
  const queue = await sql<{ kind: string; status: string; n: number }[]>`
    select kind, status, count(*)::int as n from tasks where status in ('queued', 'running', 'failed') group by kind, status`;
  // What failed, for administrators: what each task was about and its error only when they may read
  // that (auth/readable.ts). An error can quote a model's reply or a passage.
  const failed = viewer.isAdmin
    ? await sql<{ kind: string; key: string; last_error: string | null; finished_at: Date | null }[]>`
        select kind, key, last_error, finished_at from tasks where status = 'failed' order by finished_at desc nulls last limit 20`
    : [];
  const open = await readableTasks(viewer, failed);
  const failures = failed.map((f) =>
    open.has(taskRef(f)) ? { ...f, restricted: false } : { ...f, key: null, last_error: null, restricted: true },
  );
  return {
    queue,
    failures,
    files: files
      .filter((f) => readable.has(f.id))
      .map(({ audience_id: _a, level: _l, ...f }) => {
        // The step in progress: 접수(0) → 분석(1) → 연결(2) → 기획(3) → 집필(4) → 완료(5)
        let stage = 1;
        if (f.status === 'failed') stage = -1;
        else if (f.status === 'alternate') stage = 5;
        else if (f.status === 'parsed') stage = 2;
        else if (f.status === 'linked' || f.status === 'planned')
          stage = !f.is_current ? 5 : !f.planned ? 3 : f.dirty > 0 ? 4 : 5;
        return { ...withState(viewer, f), stage };
      }),
  };
}
