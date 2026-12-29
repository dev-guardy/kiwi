/**
 * What was written while a source was shown, once it is not (drive/security.ts, setShown): put in words that do not
 * speak of the source (compile/unspoken.ts).
 *
 * Every page, post and thread is a task of its own, and the sources are looked for once more a while later: a page
 * being written as the source was closed is published after it. A page that showed passages of the source whole says
 * less without them, and is written again.
 *
 * What people wrote is theirs: their comments, and their lines on a page, stay as they wrote them.
 */
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { indexThread } from '../social/threads.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { type HumanRecord, lineKey, standing } from './human.ts';
import { pageRows, storeAgain } from './tidy.ts';
import { EMBED, hiddenOf, titled, without } from './unspoken.ts';

/** What was being written as a source was closed is published by then. */
const LATER_MS = 30 * 60_000;

const restingOn = (documents: readonly string[], evidence: readonly string[] = []) =>
  documents.filter((d) => evidence.includes(d));

/** What a text was put in other words for, kept with it: it is not looked at for the same sources again. */
const MARKED = 'unnamed';
type Marks = Record<string, unknown> | null;
const marked = (marks: Marks): string[] => (Array.isArray(marks?.[MARKED]) ? (marks[MARKED] as string[]) : []);
const withMark = (marks: Marks, ids: readonly string[]) => ({
  ...marks,
  [MARKED]: [...new Set([...marked(marks), ...ids])].sort(),
});

/** SQL fragment: written from one of these sources while it was shown, or about then, and not looked at since. */
const due = (alias: string, marks: string) => {
  const [t, m] = [sql(alias), sql(marks)];
  return sql`exists (select 1 from documents kd where kd.id = any(${t}.evidence_document_ids) and kd.kept_since is not null
    and ${t}.created_at < kd.kept_since + make_interval(secs => ${LATER_MS / 1000}) and not coalesce(${t}.${m}->${MARKED}, '[]') ? kd.id)`;
};

/** Every text written from sources that have stopped being shown, each as a task of its own; and once more a while later. */
async function findTask(documents: string[], later: boolean): Promise<unknown> {
  const { ids } = await hiddenOf(documents);
  if (ids.length === 0) return { skipped: 'shown' };
  const [pages, threads, under] = await Promise.all([
    sql<{ id: string }[]>`
      select a.id from articles a join revisions r on r.id = a.current_revision_id
      where a.status <> 'retired' and r.evidence_document_ids && ${ids} and ${due('r', 'stats')}`,
    sql<{ id: string }[]>`
      select t.id from community_threads t where t.evidence_document_ids && ${ids} and ${due('t', 'meta')}`,
    sql<{ target_type: 'page' | 'thread'; target_id: string }[]>`
      select distinct c.target_type, c.target_id from comments c
      where c.author_type = 'agent' and c.removed_at is null and c.evidence_document_ids && ${ids} and ${due('c', 'meta')}`,
  ]);
  const work = [
    ...pages.map((p) => ({ article: p.id })),
    ...[
      ...new Map(
        [...threads.map((t) => ({ target_type: 'thread' as const, target_id: t.id })), ...under].map((t) => [
          `${t.target_type}:${t.target_id}`,
          { talk: t.target_type, under: t.target_id },
        ]),
      ).values(),
    ],
  ];
  for (const w of work)
    await enqueue(
      'unname',
      'article' in w ? `article:${w.article}` : `${w.talk}:${w.under}`,
      { documents: ids, ...w },
      { priority: BAND.correct, maxAttempts: 3 },
    );
  if (!later)
    await enqueue(
      'unname',
      `later:${ids[0]}`,
      { documents: ids, later: true },
      { priority: BAND.correct, delayMs: LATER_MS },
    );
  return { texts: work.length };
}

async function pageTask(articleId: string, documents: string[], taskId: string): Promise<unknown> {
  const [page] = await pageRows(sql`a.id = ${articleId}`);
  const { hidden, ids, passages } = await hiddenOf(restingOn(documents, page?.evidence_document_ids));
  if (!page || hidden.length === 0) return { skipped: 'gone' };
  const human = standing(page.meta as HumanRecord | null, page.body);
  const theirs = new Set((human?.lines ?? []).map((l) => l.h));
  const stats = withMark(page.stats, ids);
  const post = page.kind === 'post';
  // The title of a post is its writer's words, as the lead of every page is; a page of the wiki is called what it is about.
  const [title, summary, body] = await without(
    [post ? page.title : '', human?.summary ? '' : page.summary, page.body],
    { hidden, passages, evidence: page.evidence_document_ids, name: post ? undefined : page.title },
    taskId,
    (l) => theirs.has(lineKey(l)),
  ).then(({ texts: [t, s, b] }) => [post ? t : page.title, human?.summary ? page.summary : s, b] as const);
  const changed = body !== page.body || summary !== page.summary || title !== page.title;
  if (changed) {
    const note = words.note.why.wording;
    if (
      !(await storeAgain(page, {
        title: title || titled(page.title, summary, hidden),
        summary,
        body,
        note,
        stats,
      }))
    )
      throw new Error('the page moved on while it was put in other words');
  } else {
    await sql`update revisions set stats = ${sql.json(stats as never)} where id = ${page.revision_id}`;
    // It is found no more by what it cites of them.
    await indexArticle(page.id).catch((e) =>
      log.warn('a page not indexed', { article: page.id, error: errorMessage(e) }),
    );
  }
  // What it showed of the source whole is not on it any more.
  const less = page.body.split('\n').some((l) => passages.has(EMBED.exec(l)?.[1] ?? ''));
  if (less && !post && !human) {
    await sql`
      update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${sql.json(ids.map((id) => ({ type: 'kept_back', document_id: id })) as never)}
      where id = ${page.topic_id}`;
    await enqueueWrite(page.topic_id);
  }
  return { changed, ...(less ? { less } : {}) };
}

async function talkTask(on: 'page' | 'thread', id: string, documents: string[], taskId: string): Promise<unknown> {
  const all = await hiddenOf(documents);
  if (all.hidden.length === 0) return { skipped: 'shown' };
  /** Of these sources, those a text rests on. */
  const of = (evidence: string[]) => all.hidden.filter((d) => evidence.includes(d.id));
  const { ids, passages } = all;
  let changed = 0;
  if (on === 'thread') {
    const [t] = await sql<{ title: string; body: string; meta: Marks; evidence: string[] }[]>`
      select t.title, t.body, t.meta, t.evidence_document_ids as evidence from community_threads t where t.id = ${id} and t.evidence_document_ids && ${ids}`;
    if (t) {
      const {
        texts: [title, body],
      } = await without([t.title, t.body], { hidden: of(t.evidence), passages, evidence: t.evidence }, taskId);
      if (title !== t.title || body !== t.body) changed++;
      await sql`update community_threads set title = ${title || titled(t.title, body, of(t.evidence))}, body = ${body}, meta = ${sql.json(withMark(t.meta, ids) as never)} where id = ${id}`;
    }
  }
  // Under a page about the source "this policy" is what the page is about.
  const [about] =
    on === 'page' ? await sql<{ title: string }[]>`select name as title from topics where id = ${id}` : [];
  const name = about?.title;
  const said = await sql<{ id: string; body: string; meta: Marks; evidence: string[] }[]>`
    select c.id, c.body, c.meta, c.evidence_document_ids as evidence from comments c
    where c.target_type = ${on} and c.target_id = ${id} and c.author_type = 'agent' and c.removed_at is null
      and c.evidence_document_ids && ${ids} and ${due('c', 'meta')} order by c.created_at`;
  for (const c of said) {
    const {
      texts: [body],
    } = await without([c.body], { hidden: of(c.evidence), passages, evidence: c.evidence, name }, taskId);
    if (body !== c.body) changed++;
    // One that said nothing but where a thing is written has nothing left to say.
    await sql`
      update comments set body = ${body}, meta = ${sql.json(withMark(c.meta, ids) as never)}, removed_at = ${body.trim() ? null : new Date()}
      where id = ${c.id}`;
  }
  if (on === 'thread')
    await indexThread(id).catch((e) =>
      log.warn('a thread not indexed after rewording', { thread: id, error: errorMessage(e) }),
    );
  return { changed };
}

export async function unnameTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const documents = Array.isArray(payload.documents) ? (payload.documents as string[]) : [];
  if (typeof payload.article === 'string') return pageTask(payload.article, documents, task.id);
  if (typeof payload.under === 'string')
    return talkTask(payload.talk === 'page' ? 'page' : 'thread', payload.under, documents, task.id);
  return findTask(documents, payload.later === true);
}
