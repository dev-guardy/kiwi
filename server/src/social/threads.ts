/**
 * Threads and comments as rows: reading them for an agent, writing what an agent says, and keeping the search index
 * in step (a thread is an entry of the pages index of the kind 'thread', found under the community tab).
 */
import type { Guarded } from '../auth/acl.ts';
import { sql, type Tx } from '../db.ts';
import { refreshIndices } from '../search/indexer.ts';
import { type BulkOp, bulk } from '../search/os.ts';
import { INDEX } from '../search/schema.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { plainOf } from './ground.ts';

export interface ThreadRow extends Guarded {
  id: string;
  board_id: string;
  title: string;
  body: string;
  flair: 'question' | 'discussion' | 'til';
  author_id: string;
  origin: {
    type?: string;
    id?: string;
    title?: string;
    quote?: string;
    article_id?: string;
    document_id?: string;
    segment_id?: string;
    thread_id?: string;
  };
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
  status: 'open' | 'answered' | 'solved' | 'closed';
  accepted_comment_id: string | null;
  score: number;
  comment_count: number;
  views: number;
  meta: Record<string, unknown>;
  last_activity_at: Date;
  created_at: Date;
}

export interface CommentRow extends Guarded {
  id: string;
  target_type: 'page' | 'thread';
  target_id: string;
  parent_id: string | null;
  author_type: 'user' | 'agent';
  author_id: string;
  body: string;
  role: 'comment' | 'answer' | 'reply' | 'outcome';
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
  state: 'posted' | 'waiting' | 'fixing' | 'settled' | 'ignored';
  outcome: Record<string, unknown> | null;
  score: number;
  accepted: boolean;
  removed_at: Date | null;
  edited_at: Date | null;
  meta: Record<string, unknown>;
  created_at: Date;
}

export async function threadById(id: string, tx: Tx | typeof sql = sql): Promise<ThreadRow | undefined> {
  const [t] = await tx<ThreadRow[]>`select * from community_threads where id = ${id}`;
  return t;
}

export async function commentById(id: string, tx: Tx | typeof sql = sql): Promise<CommentRow | undefined> {
  const [c] = await tx<CommentRow[]>`select * from comments where id = ${id}`;
  return c;
}

/** What an agent writes under a thread or a comment. The thread's activity and count follow in the same transaction. */
export async function addAgentComment(c: {
  target_type: 'page' | 'thread';
  target_id: string;
  parent_id: string | null;
  author_id: string;
  body: string;
  role: CommentRow['role'];
  required_audiences: string[];
  level: number;
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
  state?: CommentRow['state'];
  outcome?: Record<string, unknown> | null;
  meta?: Record<string, unknown>;
}): Promise<string> {
  const id = randomId('cmt');
  await sql.begin(async (tx) => {
    await tx`
      insert into comments (id, target_type, target_id, parent_id, author_type, author_id, body, role, required_audiences, level,
                            evidence_segment_ids, evidence_document_ids, state, outcome, meta)
      values (${id}, ${c.target_type}, ${c.target_id}, ${c.parent_id}, 'agent', ${c.author_id}, ${c.body}, ${c.role},
              ${[...new Set(c.required_audiences)].sort()}, ${c.level}, ${c.evidence_segment_ids}, ${c.evidence_document_ids},
              ${c.state ?? 'posted'}, ${c.outcome ? tx.json(c.outcome as never) : null}, ${tx.json((c.meta ?? {}) as never)})`;
    if (c.target_type === 'thread') await touchThread(tx, c.target_id, c.role === 'answer');
  });
  return id;
}

/** A thread's count and last activity, and its standing once it has an answer. */
export async function touchThread(tx: Tx | typeof sql, threadId: string, answered = false): Promise<void> {
  await tx`
    update community_threads set
      comment_count = (select count(*)::int from comments where target_type = 'thread' and target_id = ${threadId} and removed_at is null),
      last_activity_at = now(),
      status = case when ${answered} and status = 'open' then 'answered' else status end
    where id = ${threadId}`;
}

/** A thread in the search index, or out of it when it is gone. */
export async function indexThread(id: string, refresh = true): Promise<void> {
  try {
    const t = await threadById(id);
    if (!t || t.status === 'closed') {
      await bulk([{ index: INDEX.pages, id }]);
      if (refresh) await refreshIndices();
      return;
    }
    const answers = await sql<{ body: string }[]>`
      select body from comments where target_type = 'thread' and target_id = ${id} and removed_at is null and author_type = 'agent'
        and role in ('answer', 'reply') order by accepted desc, score desc, created_at limit 6`;
    const [board] = await sql<{ name: string }[]>`select name from community_boards where id = ${t.board_id}`;
    const op: BulkOp = {
      index: INDEX.pages,
      id,
      doc: {
        article_id: id,
        topic_id: id,
        kind: 'thread',
        page_kind: t.flair,
        title: t.title,
        title_exact: normName(t.title),
        aliases: [],
        aliases_exact: [],
        questions: [t.title],
        headings: [],
        lead: plainOf(t.body),
        body: answers.map((a) => plainOf(a.body)).join('\n\n'),
        categories: board ? [board.name] : [],
        document_ids: t.evidence_document_ids,
        authority: 50,
        inlinks: Math.max(0, t.score),
        updated_at: t.last_activity_at.toISOString(),
        required_audiences: t.required_audiences,
        required_count: t.required_audiences.length,
        level: t.level,
      },
    };
    await bulk([op]);
    if (refresh) await refreshIndices();
  } catch (e) {
    log.warn('a thread was not indexed', { thread: id, error: errorMessage(e) });
  }
}

/**
 * What the community said resting on a source that is taken away, gone with it: threads raised from it with everything
 * said under them, answers and replies that cite it, and every person's comment under a page of the source. Returns the
 * threads to take out of the search index, and those to index again. In the transaction that removes the source.
 */
export async function forgetSource(
  tx: Tx,
  documentId: string,
  topics: readonly string[],
): Promise<{ gone: string[]; touched: string[] }> {
  const gone = (
    await tx<
      { id: string }[]
    >`delete from community_threads where evidence_document_ids @> ${[documentId]}::text[] returning id`
  ).map((r) => r.id);
  if (gone.length) {
    await tx`delete from votes where target_type = 'comment' and target_id in (select id from comments where target_type = 'thread' and target_id = any(${gone}))`;
    await tx`delete from comments where target_type = 'thread' and target_id = any(${gone})`;
    await tx`delete from votes where target_type = 'thread' and target_id = any(${gone})`;
  }
  const said = await tx<{ id: string; target_type: string; target_id: string }[]>`
    delete from comments where evidence_document_ids @> ${[documentId]}::text[] or (target_type = 'page' and target_id = any(${topics as string[]}))
    returning id, target_type, target_id`;
  if (said.length)
    await tx`delete from votes where target_type = 'comment' and target_id = any(${said.map((c) => c.id)})`;
  const touched = [...new Set(said.filter((c) => c.target_type === 'thread').map((c) => c.target_id))].filter(
    (id) => !gone.includes(id),
  );
  for (const id of touched) await touchThread(tx, id);
  return { gone, touched };
}

/**
 * The readers of what the community said, after the readers of its sources changed (auth/reaccess.ts): a thread and an
 * agent's comment are read by those who may read every source they rest on; a person's comment follows what it is
 * under and never opens to more readers than before. In the transaction that changed the sources' readers.
 */
export async function rederiveSocial(tx: Tx, documentIds: readonly string[]): Promise<void> {
  if (documentIds.length === 0) return;
  const ids = documentIds as string[];
  await tx`
    update community_threads t set required_audiences = p.auds, level = p.level
    from (
      select t.id, coalesce(array_agg(distinct readers_of(d.audience_id) order by readers_of(d.audience_id)) filter (where d.id is not null), '{}') as auds,
             coalesce(max(d.level), 0) as level
      from community_threads t left join documents d on d.id = any(t.evidence_document_ids)
      where t.evidence_document_ids && ${ids} group by t.id
    ) p where t.id = p.id`;
  // An agent's comment: every source it rests on and the thread it is in, and never more readers than it had.
  await tx`
    update comments k set required_audiences = p.auds, level = p.level
    from (
      select k2.id,
             array(select distinct x from unnest(
               k2.required_audiences
               || coalesce(array_agg(readers_of(d.audience_id)) filter (where d.id is not null), '{}')
               || coalesce((select t.required_audiences from community_threads t where k2.target_type = 'thread' and t.id = k2.target_id), '{}')
             ) x order by x) as auds,
             greatest(k2.level, coalesce(max(d.level), 0),
               coalesce((select t.level from community_threads t where k2.target_type = 'thread' and t.id = k2.target_id), 0)) as level
      from comments k2 left join documents d on d.id = any(k2.evidence_document_ids)
      where k2.author_type = 'agent' and (k2.evidence_document_ids && ${ids}
        or exists (select 1 from community_threads t where k2.target_type = 'thread' and t.id = k2.target_id and t.evidence_document_ids && ${ids}))
      group by k2.id
    ) p where k.id = p.id`;
  // A person's comment: what it was under, and anything that it is under now, together.
  await tx`
    update comments k set required_audiences = array(select distinct x from unnest(k.required_audiences || t.required_audiences) x order by x),
                          level = greatest(k.level, t.level)
    from community_threads t
    where k.target_type = 'thread' and k.target_id = t.id and k.author_type = 'user' and t.evidence_document_ids && ${ids}`;
  await tx`
    update comments k set required_audiences = array(select distinct x from unnest(k.required_audiences || p.auds) x order by x),
                          level = greatest(k.level, p.level)
    from (
      select a.topic_id, array(select distinct x from unnest(array_agg(distinct au)) x order by x) as auds, max(a.level) as level
      from articles a join revisions r on r.id = a.current_revision_id, unnest(a.required_audiences) au
      where a.status <> 'retired' and r.evidence_document_ids && ${ids}
      group by a.topic_id
    ) p
    where k.target_type = 'page' and k.target_id = p.topic_id and k.author_type = 'user'`;
}
