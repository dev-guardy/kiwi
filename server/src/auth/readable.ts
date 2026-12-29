/**
 * Whether a viewer may read what a file, a collection or a task is about: the read rule
 * (acl.ts) for things that are not pages or sources themselves.
 *
 * Administrators are held to it like anyone else, and read everything only where the setting says so (acl.ts). Acting on something (removing a file, reading
 * it again, retrying or cancelling the work on it) or being shown its error text is for those who
 * may read it; to anyone else it does not exist.
 */
import { sql } from '../db.ts';
import { canSee, type Viewer } from './acl.ts';

/**
 * Of these uploaded files, the ones this viewer may read: by their source's readers; before they are one, by their
 * collection's, or, dropped in a security folder, by the members of its groups and the person who dropped it.
 */
export async function readableVersions(viewer: Viewer, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<
    { id: string; audience_id: string; level: number; marked: string[]; kept: boolean; uploaded_by: string | null }[]
  >`
    select v.id, coalesce(d.audience_id, c.audience_id) as audience_id, coalesce(d.level, c.level) as level,
           case when d.id is null then v.security else '{}' end as marked,
           d.id is null and not v.original_open as kept, v.uploaded_by
    from document_versions v join collections c on c.id = v.collection_id left join documents d on d.id = v.document_id
    where v.id = any(${[...new Set(ids)]})`;
  return new Set(
    rows
      .filter(
        (r) =>
          canSee(viewer, { required_audiences: [r.audience_id], level: r.level }) &&
          !(r.kept && viewer.shownOnly) &&
          ((r.marked.length === 0 && !r.kept) ||
            !!viewer.readsAll ||
            (!!viewer.userId && r.uploaded_by === viewer.userId) ||
            // One that will not be shown is its bringer's alone from the start, whatever groups it is marked with.
            (!r.kept && r.marked.some((g) => viewer.principals.includes(`group:${g}`)))),
      )
      .map((r) => r.id),
  );
}

/** Of these collections, the ones this viewer may read. */
export async function readableCollectionIds(viewer: Viewer, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<
    { id: string; audience_id: string; level: number }[]
  >`select id, audience_id, level from collections where id = any(${[...new Set(ids)]})`;
  return new Set(
    rows.filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level })).map((r) => r.id),
  );
}

/** Of these sources, the ones this viewer may read. */
async function readableDocuments(viewer: Viewer, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<
    { id: string; audience_id: string; level: number }[]
  >`select id, audience_id, level from documents where id = any(${[...new Set(ids)]})`;
  return new Set(
    rows.filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level })).map((r) => r.id),
  );
}

/** Tasks keyed by an uploaded file, by a source, by a page's topic. */
const BY_VERSION = new Set(['parse', 'link']);
const BY_DOCUMENT = new Set(['plan', 'index_document', 'relate', 'profile', 'records', 'people']);
/** Rounds over the whole wiki: about nothing in particular, so nothing to hide. */
const ROUNDS = new Set(['patrol', 'discover', 'organise', 'file', 'post', 'visit']);

export interface TaskRef {
  kind: string;
  key: string;
}

export const taskRef = (t: TaskRef): string => `${t.kind}:${t.key}`;

/**
 * Of these tasks, the ones whose subject this viewer may read, as `kind:key` (taskRef). A page's
 * work (write) is about every source the page may be written from, so it is readable to those who
 * may read all of them. A task of a kind not known here is not readable: it fails closed.
 */
export async function readableTasks(viewer: Viewer, tasks: TaskRef[]): Promise<Set<string>> {
  const keys = (kinds: Set<string> | string) => [
    ...new Set(
      tasks.filter((t) => (typeof kinds === 'string' ? t.kind === kinds : kinds.has(t.kind))).map((t) => t.key),
    ),
  ];
  const [versions, documents, topics, proposals, trials, webPages, webSources] = await Promise.all([
    readableVersions(viewer, keys(BY_VERSION)),
    readableDocuments(viewer, keys(BY_DOCUMENT)),
    readableTopics(viewer, keys('write')),
    guarded(viewer, 'proposals', keys('review')),
    guarded(viewer, 'agent_trials', keys('trial')),
    webGuarded(viewer, 'web_pages', keys('fetch')),
    webGuarded(viewer, 'web_sources', keys('web_run')),
  ]);
  const open = (t: TaskRef): boolean =>
    ROUNDS.has(t.kind) ||
    (BY_VERSION.has(t.kind) && versions.has(t.key)) ||
    (BY_DOCUMENT.has(t.kind) && documents.has(t.key)) ||
    (t.kind === 'write' && topics.has(t.key)) ||
    (t.kind === 'review' && proposals.has(t.key)) ||
    (t.kind === 'trial' && trials.has(t.key)) ||
    (t.kind === 'fetch' && webPages.has(t.key)) ||
    (t.kind === 'web_run' && webSources.has(t.key));
  return new Set(tasks.filter(open).map(taskRef));
}

/**
 * Of these refs (`article:…`, `document:…`, `segment:…`, `thread:…`, as an assistant is given them), the ones this
 * viewer may read all of: a thread, with every reply in it. For a platform that keeps what one person was given and is
 * asked for it by another. What does not exist, or no longer, is not among them.
 */
export async function readableRefs(viewer: Viewer, refs: string[]): Promise<string[]> {
  const ids = (type: string) => refs.filter((r) => r.startsWith(`${type}:`)).map((r) => r.slice(type.length + 1));
  const rows = await sql<{ ref: string; required_audiences: string[]; level: number }[]>`
    select 'article:' || id as ref, required_audiences, level from articles where id = any(${ids('article')})
    union all
    select 'document:' || id, array[audience_id], level from documents where id = any(${ids('document')})
    union all
    select 'segment:' || s.id, array[d.audience_id], d.level
    from segments s join documents d on d.id = s.document_id where s.id = any(${ids('segment')})
    union all
    select 'thread:' || id, required_audiences, level from community_threads where id = any(${ids('thread')})
    union all
    select 'thread:' || target_id, required_audiences, level from comments
    where target_type = 'thread' and target_id = any(${ids('thread')}) and removed_at is null`;
  const known = new Set(rows.map((r) => r.ref));
  const kept = new Set(rows.filter((r) => !canSee(viewer, r)).map((r) => r.ref));
  return [...new Set(refs)].filter((r) => known.has(r) && !kept.has(r));
}

/** Topics every source of which this viewer may read: the sources of its evidence and the source it is a page of. None: not readable. */
async function readableTopics(viewer: Viewer, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<{ topic_id: string; open: boolean }[]>`
    select x.topic_id, bool_and(d.audience_id = any(${viewer.audiences}::text[]) and d.level <= ${viewer.clearance}) as open
    from (select te.topic_id, te.document_id from topic_evidence te where te.topic_id = any(${ids})
          union select t.id, t.document_id from topics t where t.id = any(${ids}) and t.document_id is not null) x
    join documents d on d.id = x.document_id
    group by x.topic_id`;
  return new Set(rows.filter((r) => r.open).map((r) => r.topic_id));
}

/** Rows that carry their own readers (required_audiences, level). */
async function guarded(viewer: Viewer, table: 'proposals' | 'agent_trials', ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<
    { id: string; required_audiences: string[]; level: number }[]
  >`select id, required_audiences, level from ${sql(table)} where id = any(${ids})`;
  return new Set(rows.filter((r) => canSee(viewer, r)).map((r) => r.id));
}

/** Web pages and web sources, by the readers of their collection. */
async function webGuarded(viewer: Viewer, table: 'web_pages' | 'web_sources', ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<
    { id: string; collection_id: string }[]
  >`select id, collection_id from ${sql(table)} where id = any(${ids})`;
  const open = await readableCollectionIds(
    viewer,
    rows.map((r) => r.collection_id),
  );
  return new Set(rows.filter((r) => open.has(r.collection_id)).map((r) => r.id));
}
