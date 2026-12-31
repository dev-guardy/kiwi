/**
 * The patrol: upkeep nobody asked for.
 *
 * Everything else in the pipeline reacts to a file arriving. A wiki that is only
 * ever written in reaction slowly rots: a rebuild lost to a crash stays lost, a page
 * the verifier doubted stays doubted, and a term people search for every day never
 * gets a page because no single document made it a heading. The patrol is a task that
 * runs every few minutes, does a bounded amount of each of these, and schedules its
 * next round. It only queues work; the writers do the writing.
 */

import { releaseStranded } from '../agents/cast.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { settleSourcePageNames } from '../ingest/identity.ts';
import { rereadFigures } from '../ingest/reread-figures.ts';
import { knowledgeRound } from '../knowledge/upkeep.ts';
import { writerModel } from '../llm/client.ts';
import { visionEnabled } from '../llm/vision.ts';
import { currentPause } from '../pause.ts';
import { queueDuePeople } from '../people/task.ts';
import { queueDueRecords } from '../records/task.ts';
import { queueDueThemes } from '../records/themes.ts';
import { agentsRound } from '../review/sweep.ts';
import { loadedSample } from '../sample/loaded.ts';
import { OF_ANY_SPACE } from '../search/acl-filter.ts';
import { connectStale } from '../search/linked.ts';
import { os } from '../search/os.ts';
import { fillVectors } from '../search/rebuild.ts';
import { INDEX } from '../search/schema.ts';
import { getSetting } from '../settings.ts';
import { queueSocial } from '../social/clock.ts';
import { followUpFixes } from '../social/comments.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState, enqueueWrite } from '../tasks/schedule.ts';
import { readState, writeState } from '../tasks/state.ts';
import { errorMessage, log } from '../util/log.ts';
import { CONFLICTS_VERSION, checkConflicts, mayCheckConflicts } from './conflicts.ts';
import { understandRound } from './context.ts';
import { coverageRound, coverPerRound } from './coverage.ts';
import { subjectAsked } from './demand.ts';
import { detailRound } from './detail.ts';
import { queueDiscovery } from './editorial.ts';
import { proposeUntold } from './fold.ts';
import { articlesChangedSince, relink, relinkWhole } from './links.ts';
import { countMentions, findMentionsOfConcept } from './mentions.ts';
import { overviewHold } from './plan.ts';
import { KIND_VERSION, PROMPT_VERSION } from './prompts.ts';
import { resolveConcepts } from './resolve.ts';
import { tidyRound } from './tidy.ts';

export const PATROL_KEY = 'round';

const LIMITS = {
  /** Second attempts at doubted pages queued per round, and per page per month. */
  reviewPerRound: 3,
  reviewPerPage: 2,
  /** A doubted page is left alone this long first: its sources may still be arriving. */
  reviewAfterMinutes: 30,
  /** Search terms examined per round, and how often a term must have been searched. */
  demandPerRound: 3,
  demandSearches: 3,
  demandDays: 14,
  /** Pictures read again per round after the way they are read changed. */
  pictures: 6,
};

/**
 * Minutes between rounds: what an administrator set, or the configured number (PATROL_MINUTES).
 * 0 stops the patrol. A round already queued is brought forward when the time is shortened
 * (enqueue keeps the sooner start), and the next one is queued after the new time.
 */
export const PATROL_MINUTES_KEY = 'patrol.minutes';
export const PATROL_MINUTES_MAX = 1440;
export async function patrolMinutes(): Promise<number> {
  const n = Number((await getSetting<number | null>(PATROL_MINUTES_KEY, null)) ?? config.patrolMinutes);
  return Number.isFinite(n) ? Math.min(PATROL_MINUTES_MAX, Math.max(0, Math.floor(n))) : 0;
}

/** Put the next round on the queue. Called at worker start, at the end of every round, and when the time between rounds is changed. */
export async function schedulePatrol(delayMs?: number): Promise<void> {
  const minutes = await patrolMinutes();
  if (minutes <= 0) return;
  await enqueue(
    'patrol',
    PATROL_KEY,
    {},
    { priority: BAND.patrol, delayMs: delayMs ?? minutes * 60_000, maxAttempts: 1 },
  );
}

/**
 * The collections the agents may draw on when they propose a page nobody planned (from what
 * people search for): the ids an administrator chose, or null for all of them.
 */
export const EXPLORE_KEY = 'ai.explore';
export async function exploreCollections(): Promise<string[] | null> {
  const v = await getSetting<unknown>(EXPLORE_KEY, null);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
}

/**
 * Topics marked dirty with no rebuild waiting or running. This happens when a task
 * fails for good, a worker dies between marking and queueing, or the queue is cleared.
 * A topic that keeps failing is left for a person: two failures in a day is enough.
 */
async function sweep(): Promise<number> {
  const rows = await sql<{ id: string; kind: string }[]>`
    select t.id, t.kind from topics t
    where t.dirty and t.status = 'active'
      -- A concept whose news waits for the import to go quiet is not forgotten: it is waiting (tasks/schedule.ts).
      and t.held_at is null
      -- A post is brought up to date by its blogger, under a key of its own (social/blog.ts).
      and not exists (select 1 from tasks k where ((k.kind = 'write' and k.key = t.id) or (k.kind = 'post' and k.key = 'revise:' || t.id))
                      and k.status in ('queued', 'running'))
      and (select count(*) from tasks k where ((k.kind = 'write' and k.key = t.id) or (k.kind = 'post' and k.key = 'revise:' || t.id))
             and k.status = 'failed' and k.finished_at > now() - interval '1 day') < 2
      -- A document still being read will queue its own topics when it is done.
      and not exists (select 1 from tasks k where k.kind in ('parse', 'link', 'plan') and k.status in ('queued', 'running')
                      and (k.key = t.document_id or k.key in (select v.id from document_versions v where v.document_id = t.document_id)))
    order by t.updated_at limit 200`;
  for (const t of rows) await enqueueWrite(t.id);
  return rows.length;
}

/**
 * Pages published with a warning get written again from their sources, a limited number
 * of times. Writing is not deterministic; most doubted pages pass on a second attempt,
 * and the ones that do not are the ones worth a person's attention.
 */
async function review(): Promise<number> {
  const rows = await sql<{ topic_id: string }[]>`
    select distinct a.topic_id from articles a join topics t on t.id = a.topic_id
    where a.status = 'needs_review' and t.status = 'active' and not t.dirty
      and a.updated_at < now() - make_interval(mins => ${LIMITS.reviewAfterMinutes})
      -- A page people edited is theirs to put right; it is not written again behind their back.
      and not exists (select 1 from revisions r where r.id = a.current_revision_id and jsonb_exists(r.meta, 'human'))
      -- Nor a page locked against the agents (compile/proposals.ts).
      and a.ai_mode is distinct from 'locked'
      and not exists (select 1 from tasks k where k.kind = 'write' and k.key = a.topic_id and k.status in ('queued', 'running'))
      and (select count(*) from tasks k where k.kind = 'write' and k.key = a.topic_id and k.payload->>'patrol' = 'review'
             and k.created_at > now() - interval '30 days') < ${LIMITS.reviewPerPage}
    limit ${LIMITS.reviewPerRound}`;
  for (const r of rows) await enqueueWrite(r.topic_id, { force: true, patrol: 'review' }, { band: BAND.upkeep });
  return rows.length;
}

/** A term short and plain enough to be the title of a page, not a question or a sentence. */
export function titleLike(q: string): boolean {
  const t = q.trim();
  if (t.length < 2 || t.length > 24) return false;
  if (!/^[\p{L}\p{N} ·-]+$/u.test(t)) return false;
  if (t.split(/\s+/).length > 3) return false;
  // Endings of a question or a request (Korean puts them last, English first), and bare numbers.
  return (
    !/(?:나요|까요|가요|은가|는가|인가|하는 ?법|방법|어떻게|무엇|언제|누가|얼마|알려줘|해줘)$/u.test(t) &&
    !/^(?:how|what|when|where|who|whom|whose|why|which|can|could|do|does|is|are|should|may)\b/i.test(t) &&
    !/^\d+$/.test(t)
  );
}

/**
 * Pages people are asking for. A term searched repeatedly that no page is named after,
 * that at least two documents talk about and that stands for one thing in them (demand.ts),
 * becomes a concept. It goes through the same resolution as a concept proposed by the planner,
 * so "휴가 종류" asked ten times attaches to an existing page about the same thing instead of
 * duplicating it.
 */
async function demand(taskId: string): Promise<{ created: number; attached: number }> {
  // Deciding what a search term is a page about takes a model; it waits with the rest when the day's budget is used up,
  // and while the agents are paused (pause.ts).
  if ((await budgetState()).open !== 'all' || (await currentPause())) return { created: 0, attached: 0 };
  const explore = await exploreCollections();
  if (explore && explore.length === 0) return { created: 0, attached: 0 };
  const terms = await sql<{ q_norm: string; q: string; n: number }[]>`
    select l.q_norm, (array_agg(l.q order by l.at desc))[1] as q, count(*)::int as n
    from search_log l
    where l.at > now() - make_interval(days => ${LIMITS.demandDays}) and length(l.q_norm) between 2 and 24
      and not exists (select 1 from demand_terms d where d.q_norm = l.q_norm)
    group by l.q_norm having count(*) >= ${LIMITS.demandSearches}
    order by count(*) desc limit 40`;
  let created = 0;
  let attached = 0;
  let examined = 0;
  for (const term of terms) {
    if (examined >= LIMITS.demandPerRound) break;
    const decide = (outcome: string, topicId: string | null = null) =>
      sql`insert into demand_terms (q_norm, q, searches, outcome, topic_id) values (${term.q_norm}, ${term.q}, ${term.n}, ${outcome}, ${topicId}) on conflict do nothing`;
    if (!titleLike(term.q)) {
      await decide('thin');
      continue;
    }
    const [named] = await sql<{ x: number }[]>`
      select 1 as x from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
      where an.norm = ${term.q_norm} and t.space_id is null
      union all select 1 from topic_names tn join topics t on t.id = tn.topic_id
      where tn.norm = ${term.q_norm} and t.status = 'active' and t.space_id is null limit 1`;
    if (named) {
      await decide('exists');
      continue;
    }
    examined++;
    // Where the documents use the term, as a phrase, in their current text.
    let hits: Array<{ _source: { segment_id: string; document_id: string; text: string } }> = [];
    try {
      const res = (await os('POST', `/${INDEX.passages}/_search`, {
        size: 80,
        _source: ['segment_id', 'document_id', 'text'],
        query: {
          bool: {
            filter: [{ term: { type: 'segment' } }],
            must: [{ match_phrase: { text: term.q } }],
            // A page asked for in the wiki is written from the wiki's sources, never from a space's (spaces/store.ts).
            must_not: [OF_ANY_SPACE],
          },
        },
      })) as { hits: { hits: typeof hits } };
      hits = res.hits.hits;
    } catch (e) {
      log.warn('patrol: demand search failed', { error: errorMessage(e) });
      continue; // not decided: try again next round
    }
    const perDoc = new Map<string, Array<{ id: string; n: number }>>();
    for (const h of hits) {
      const n = countMentions(h._source.text, term.q_norm);
      if (n === 0) continue;
      const list = perDoc.get(h._source.document_id) ?? [];
      // A long passage is indexed by its parts (search/parts.ts): the mentions of its parts are its own.
      const same = list.find((x) => x.id === h._source.segment_id);
      if (same) same.n += n;
      else list.push({ id: h._source.segment_id, n });
      perDoc.set(h._source.document_id, list);
    }
    // Only what is in force counts: a term found in superseded text is history.
    const ids = [...perDoc.values()].flat().map((x) => x.id);
    const current = new Set(
      (
        await sql<{ id: string }[]>`
          select s.id from segments s join documents d on d.id = s.document_id
          join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id where s.id = any(${ids}) and s.material and d.space_id is null`
      ).map((r) => r.id),
    );
    // Only the collections the agents may draw on for pages of their own (null: every one).
    const allowed = explore
      ? new Set(
          (
            await sql<
              { id: string }[]
            >`select id from documents where id = any(${[...perDoc.keys()]}) and collection_id = any(${explore})`
          ).map((r) => r.id),
        )
      : null;
    const docs = [...perDoc]
      .filter(([documentId]) => !allowed || allowed.has(documentId))
      .map(([documentId, list]) => ({
        documentId,
        list: list.filter((x) => current.has(x.id)).sort((a, b) => b.n - a.n),
      }))
      .filter((d) => d.list.length > 0)
      .sort((a, b) => b.list.reduce((s, x) => s + x.n, 0) - a.list.reduce((s, x) => s + x.n, 0));
    const mentions = docs.reduce((s, d) => s + d.list.reduce((t, x) => t + x.n, 0), 0);
    if (docs.length < 2 || mentions < 4) {
      await decide('thin');
      continue;
    }
    // Whether the words are one subject, and which of the passages say something of it (demand.ts).
    let subject: Awaited<ReturnType<typeof subjectAsked>>;
    try {
      subject = await subjectAsked(
        term.q.trim(),
        docs.slice(0, 8).flatMap((d) => d.list.slice(0, 6).map((x) => ({ segmentId: x.id, documentId: d.documentId }))),
        taskId,
      );
    } catch (e) {
      log.warn('patrol: not asked whether a search term is a subject', { error: errorMessage(e) });
      continue; // not decided: try again next round
    }
    if (!subject) {
      await decide('no_subject');
      continue;
    }
    const kept = new Map<string, string[]>();
    for (const u of subject.uses) kept.set(u.documentId, [...(kept.get(u.documentId) ?? []), u.segmentId]);
    if (kept.size < 2) {
      await decide('thin');
      continue;
    }
    const [[firstDocument, firstPassages], ...others] = [...kept] as [[string, string[]], ...Array<[string, string[]]>];
    const r = await resolveConcepts(
      firstDocument,
      [{ name: term.q.trim(), aliases: [], summary: subject.what, segmentIds: firstPassages }],
      taskId,
    );
    const topicId = r.topicIds[0];
    if (!topicId) {
      await decide('thin');
      continue;
    }
    for (const [document_id, passages] of others) {
      const rows = passages.map((segment_id) => ({ topic_id: topicId, segment_id, document_id, origin: 'retrieval' }));
      await sql`insert into topic_evidence ${sql(rows)} on conflict do nothing`;
    }
    await findMentionsOfConcept(topicId);
    await sql`update topics set dirty = true, updated_at = now() where id = ${topicId}`;
    await sql`update topics set dirty_reasons = dirty_reasons || ${sql.json([{ type: 'demand', searches: term.n }] as never)} where id = ${topicId}`;
    await enqueueWrite(topicId);
    await decide(r.created ? 'created' : 'attached', topicId);
    if (r.created) created++;
    else attached++;
    log.info('patrol: page from demand', {
      term: term.q,
      searches: term.n,
      documents: docs.length,
      created: r.created > 0,
    });
  }
  return { created, attached };
}

/** Pages rewritten under new instructions per round: what an administrator set, or the configured number. 0 pauses it. */
export const REFRESH_KEY = 'patrol.refreshPerRound';
export const REFRESH_MAX = 50;
export async function refreshPerRound(): Promise<number> {
  const n = Number((await getSetting<number | null>(REFRESH_KEY, null)) ?? config.patrolRefresh);
  return Number.isFinite(n) ? Math.min(REFRESH_MAX, Math.max(0, Math.floor(n))) : 0;
}

/**
 * How much a page is read lately, for ordering inside a query that ends in a limit. The stored
 * weight puts pages in the order popularityOf() would (popularity.ts: every weight fades by the
 * same factor), so it is compared as it stands.
 */
const readLately = (article: string) =>
  sql`coalesce((select p.weight from popularity p where p.subject_type = 'article' and p.subject_id = ${sql(article)}.id), 0)`;

/** Where the walk through pages of an older recipe has got to (job_state). */
const REFRESH_STATE = 'patrol.refresh';
interface RefreshWalk {
  /** The instructions and the model the walk is bringing pages up to. A change starts it again. */
  recipe: string;
  /** First the pages that are read, most read first; then every page; then nothing until the next walk. */
  phase: 'read' | 'rest' | 'done';
  /** The last page looked at: its reading weight and id while going by reading, its id after that. */
  after: { weight: number; id: string } | string | null;
  doneAt?: string;
}
/** Pages looked at per query, and per round at most: a round reads a few thousand rows however large the wiki is. */
const REFRESH_CHUNK = 100;
const REFRESH_LOOK_PER_ROUND = 500;
/**
 * A finished walk starts again after this long, for the pages it had to pass over: being
 * written at the time, tried and not improved (those are left alone for the same seven days),
 * or written since by a worker still running the older instructions.
 */
const REFRESH_AGAIN_DAYS = 7;

export const currentRecipe = (): string => `${PROMPT_VERSION}|${JSON.stringify(KIND_VERSION)}|${writerModel()}`;

interface Looked {
  id: string;
  weight: number;
  topic_id: string | null;
  stale: boolean;
}

/**
 * The next pages of the walk after `walk.after`, each with whether it should be written again. `replanning`: the
 * coverage duty plans documents again whose plan cannot carry them (coverage.ts), and their pages are written then:
 * written now as well, they would be written twice.
 */
async function lookAhead(walk: RefreshWalk, replanning: boolean): Promise<Looked[]> {
  // A sample is there to be looked at: whoever connects a model to try it does not pay for writing it all again.
  const sample = await loadedSample();
  // Whether a page is of an older recipe and not held by a person.
  const stale = sql`
    coalesce(a.status <> 'retired' and t.status = 'active' and not t.dirty
      -- Lines people wrote would not survive being written anew.
      and not (r.meta ? 'human')
      -- A page locked against the agents is left as it is (compile/proposals.ts).
      and a.ai_mode is distinct from 'locked'
      ${sample ? sql`and r.created_at > ${sample.loaded_at}` : sql``}
      ${
        replanning
          ? sql`and not (t.kind in ('doc', 'section') and exists (select 1 from document_coverage c where c.document_id = t.document_id and (c.held_tokens > ${overviewHold()} or c.oversized_pages > 0)))`
          : sql``
      }
      and (r.stats->>'prompt_version' is distinct from ${PROMPT_VERSION}::text || coalesce('+' || t.kind || (${sql.json(KIND_VERSION)}::jsonb ->> t.kind), '')
           or r.stats->>'model' is distinct from ${writerModel()}), false)`;
  if (walk.phase === 'read') {
    const after = walk.after as { weight: number; id: string } | null;
    return sql<Looked[]>`
      select p.subject_id as id, p.weight, a.topic_id, ${stale} as stale
      from popularity p
      left join articles a on a.id = p.subject_id
      left join revisions r on r.id = a.current_revision_id
      left join topics t on t.id = a.topic_id
      where p.subject_type = 'article'
        ${after ? sql`and p.weight <= ${after.weight} and (p.weight < ${after.weight} or p.subject_id < ${after.id})` : sql``}
      order by p.weight desc, p.subject_id desc limit ${REFRESH_CHUNK}`;
  }
  return sql<Looked[]>`
    select a.id, 0::float8 as weight, a.topic_id, ${stale} as stale
    from articles a
    left join revisions r on r.id = a.current_revision_id
    left join topics t on t.id = a.topic_id
    where a.id > ${typeof walk.after === 'string' ? walk.after : ''}
    order by a.id limit ${REFRESH_CHUNK}`;
}

/**
 * A page that failed to come out better is not tried again every round. Asked per page about
 * to be queued, by the history of that page's work: inside the walk's query the planner reads
 * every task instead.
 */
async function triedLately(topicId: string): Promise<boolean> {
  const [tried] = await sql<{ x: number }[]>`
    select 1 as x from tasks k
    where k.kind = 'write' and k.key = ${topicId} and k.payload->>'patrol' = 'refresh' and k.created_at > now() - make_interval(days => ${REFRESH_AGAIN_DAYS}) limit 1`;
  return !!tried;
}

/**
 * Pages written by an older model or under older instructions are written again, a few per
 * round, most read first, and only while nothing else is waiting to be written. The trail of
 * past amendments moves to the new text (carryMarks); pages that were corrected by hand keep
 * their pins, and pages that people edited are not touched at all. A wiki that changes writers
 * this way is consistent again within days, without a day on which every page is being rewritten.
 *
 * Which pages are of an older recipe is not asked of the whole wiki every round. The patrol
 * walks through the pages once per recipe, a bounded number per round, and remembers where it
 * is: first those people read, in the order they are read, then all the others. A page written
 * in the meantime is of the current recipe already, so nothing behind the walk needs a second
 * look until the walk starts again.
 */
export async function refresh(): Promise<number> {
  const perRound = await refreshPerRound();
  if (perRound <= 0 || !config.llm.model) return 0;
  const [busy] = await sql<
    { x: number }[]
  >`select 1 as x from tasks where kind in ('parse', 'link', 'plan', 'write') and status in ('queued', 'running') limit 1`;
  if (busy) return 0;
  const recipe = currentRecipe();
  let walk = await readState<RefreshWalk>(REFRESH_STATE);
  if (!walk || walk.recipe !== recipe) walk = { recipe, phase: 'read', after: null };
  else if (walk.phase === 'done') {
    if (Date.now() - Date.parse(walk.doneAt ?? '') < REFRESH_AGAIN_DAYS * 24 * 3600_000) return 0;
    walk = { recipe, phase: 'read', after: null };
  }
  const queued = new Set<string>();
  let looked = 0;
  const replanning = (await coverPerRound()) > 0;
  while (looked < REFRESH_LOOK_PER_ROUND && queued.size < perRound && walk.phase !== 'done') {
    const rows = await lookAhead(walk, replanning);
    for (const row of rows) {
      looked++;
      walk.after = walk.phase === 'read' ? { weight: row.weight, id: row.id } : row.id;
      if (row.stale && row.topic_id && !queued.has(row.topic_id) && !(await triedLately(row.topic_id))) {
        queued.add(row.topic_id);
        await enqueueWrite(row.topic_id, { force: true, patrol: 'refresh' }, { band: BAND.upkeep });
        if (queued.size >= perRound) break;
      }
    }
    // A short answer is the end of this part of the walk.
    if (rows.length < REFRESH_CHUNK && queued.size < perRound) {
      walk =
        walk.phase === 'read'
          ? { recipe, phase: 'rest', after: null }
          : { recipe, phase: 'done', after: null, doneAt: new Date().toISOString() };
    }
  }
  await writeState(REFRESH_STATE, walk);
  return queued.size;
}

/** When links were last brought up to date, and when all of them were last read (job_state). */
const RELINK_STATE = 'patrol.relink';
interface RelinkState {
  since: string;
  wholeAt: string;
}
/**
 * A page changed just before the last round may have been committed just after it; pages are
 * asked for again from this far back. Publishing a page is one short transaction.
 */
const RELINK_OVERLAP_MS = 5 * 60_000;
/** Every link is read again this often (links.ts says what only that finds). */
const RELINK_WHOLE_HOURS = 24;

/** Bring the stored targets of links, and the counts of pages linking to each page, up to date (links.ts). */
export async function relinkRound(): Promise<number> {
  const [clock] = await sql<{ at: Date }[]>`select now() as at`;
  const now = clock!.at;
  const state = await readState<RelinkState>(RELINK_STATE);
  const whole = !state || now.getTime() - Date.parse(state.wholeAt) >= RELINK_WHOLE_HOURS * 3600_000;
  const moved = whole
    ? await relinkWhole()
    : await relink({ articleIds: await articlesChangedSince(new Date(Date.parse(state.since) - RELINK_OVERLAP_MS)) });
  await writeState(RELINK_STATE, { since: now.toISOString(), wholeAt: whole ? now.toISOString() : state!.wholeAt });
  return moved;
}

/** Pages drawn from several documents not looked at for disagreements when they were written, or in an older way (compile/conflicts.ts). */
async function conflicts(taskId: string): Promise<number> {
  if (!(await mayCheckConflicts())) return 0;
  const pages = await sql<{ revision_id: string; title: string }[]>`
    select r.id as revision_id, a.title
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    where a.status = 'published' and t.kind = 'concept' and cardinality(r.evidence_document_ids) >= 2
      and coalesce((r.meta->'conflicts'->>'v')::int, 0) < ${CONFLICTS_VERSION}
    -- What is shown to readers and was found the older way comes first.
    order by (r.meta @? '$.conflicts.items[0]') desc, ${readLately('a')} desc, a.inlinks desc, r.created_at
    limit ${config.patrolConflicts}`;
  let found = 0;
  for (const p of pages) found += await checkConflicts(p.revision_id, p.title, taskId);
  return found;
}

export async function patrolTask(_payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const out: Record<string, unknown> = {};
  // Each duty stands alone: one failing must not stop the others or the next round.
  for (const [name, duty] of [
    ['requeued', sweep],
    ['second_pass', review],
    ['demand', () => demand(task.id)],
    ['relinked', relinkRound],
    // Pages of a source written under its old title while it was renamed, renamed as the rename would have (ingest/identity.ts).
    ['renamed', async () => (await settleSourcePageNames()).length],
    ['detail', () => detailRound()],
    // Pages published before the rules they are finished by now, stored again as those leave them (tidy.ts).
    ['tidied', tidyRound],
    ['understood', () => understandRound()],
    // What the pages carry of each document, measured again where it changed, and the documents carried least repaired (coverage.ts).
    ['coverage', () => coverageRound()],
    // Sources whose references to one another were read by an earlier version, or never (search/linked.ts). No model is asked.
    ['connected', () => connectStale()],
    // Sources never read for the cases they report, or by an older reading; and cases without a name to be counted by (records/).
    ['records', async () => (await queueDueRecords()) + (await queueDueThemes())],
    // Sources never read for who works where, or by an older reading (people/).
    ['people', () => queueDuePeople()],
    // Pictures read before the way they are read changed, read again a few at a time (ingest/reread-figures.ts).
    ['pictures', async () => (visionEnabled() ? (await rereadFigures({ most: LIMITS.pictures })).read : 0)],
    // Passages indexed while the embedding model did not answer, given their vectors (search/rebuild.ts).
    ['vectors', () => fillVectors()],
    // Pages that rest on nothing but the titles of appendices, for a person to fold into the overview (fold.ts).
    ['untold', proposeUntold],
    ['refresh', refresh],
    ['disagreements', () => conflicts(task.id)],
    // Pages across documents nobody planned: a round is queued in quiet time, in the writing model's lane (editorial.ts).
    ['discovery', queueDiscovery],
    // The bloggers' and the members' turns, each as it falls due (social/clock.ts).
    ['social', () => queueSocial()],
    // Corrections from comments whose page has been written again since, settled (social/comments.ts).
    ['comments', followUpFixes],
    // Reviews handed on or left to people, agents' memories trimmed, organising rounds (review/sweep.ts).
    ['agents', agentsRound],
    // Work left to an agent that no longer takes it, given to another of its kind (agents/cast.ts).
    ['stranded', releaseStranded],
    // The knowledge loop kept going: claims read, challenges closed and taken up, scheduled changes made (knowledge/upkeep.ts).
    ['knowledge', knowledgeRound],
  ] as const) {
    try {
      out[name] = await duty();
    } catch (e) {
      out[name] = { error: errorMessage(e) };
      log.warn('patrol duty failed', { duty: name, error: errorMessage(e) });
    }
  }
  await schedulePatrol();
  return out;
}
