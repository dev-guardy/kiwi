/**
 * The knowledge loop's part of the patrol (compile/patrol.ts): what keeps it going without anyone asking.
 *
 *   - content read for its claims, a few pieces a round, read most first: a page or a post whose revision is newer than
 *     the one read, an answer not read yet or edited since;
 *   - a challenge's closing word posted once the content reads as it says (a page and a post are written again), or the
 *     challenge left open when the correction did not come;
 *   - a word under a challenge once the other content its conclusion was carried to reads so too, saying how many;
 *   - a challenge whose turn never came taken up again;
 *   - what was scheduled to change, changed on its day: a claim that applied until then becomes a claim of the past;
 *   - an edition read in that was not read against what is known (the worker was down, a task failed), read now.
 */
import { sql } from '../db.ts';
import { getSetting, setSetting } from '../settings.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { log } from '../util/log.ts';
import { type ChallengeMeta, type ChallengeRow, challengeById, postClosing } from './debate.ts';
import { KNOWLEDGE } from './params.ts';
import { drawAgent } from './reconsider.ts';

const SINCE = 'knowledge.since';
const DAY_MS = 24 * 60 * 60 * 1000;

export async function knowledgeRound(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  out.claims = await claimsDue();
  out.closed = await closings();
  out.carried = await carries();
  out.taken_up = await stale();
  out.deferred = await deferred();
  out.changed = await scheduled();
  out.editions = await editionsDue();
  return out;
}

/** Content whose claims were never read, or read from an older revision: a few a round, read most first. */
async function claimsDue(): Promise<number> {
  const due = await sql<{ type: string; id: string }[]>`
    (select case when t.kind = 'post' then 'post' else 'page' end as type, a.id, coalesce(p.weight, 0) as w
     from articles a join topics t on t.id = a.topic_id
     left join claim_reads r on r.content_type in ('page', 'post') and r.content_id = a.id
     left join popularity p on p.subject_type = 'article' and p.subject_id = a.id
     where a.status <> 'retired' and t.status = 'active' and a.current_revision_id is not null
       and t.kind <> 'changes' and (r.content_id is null or r.revision_id is distinct from a.current_revision_id)
       and not exists (select 1 from tasks q where q.kind = 'claims' and q.key = 'claims:' || a.id and q.status in ('queued', 'running')))
    union all
    (select 'answer', c.id, coalesce(p.weight, 0) as w
     from comments c left join claim_reads r on r.content_type = 'answer' and r.content_id = c.id
     left join popularity p on p.subject_type = 'thread' and p.subject_id = c.target_id
     where c.target_type = 'thread' and c.role = 'answer' and c.author_type = 'agent' and c.removed_at is null
       and (r.content_id is null or c.edited_at > r.read_at)
       and not exists (select 1 from tasks q where q.kind = 'claims' and q.key = 'claims:' || c.id and q.status in ('queued', 'running')))
    order by w desc limit ${KNOWLEDGE.claimsPerRound}`;
  for (const d of due)
    await enqueue('claims', `claims:${d.id}`, { type: d.type, id: d.id }, { priority: BAND.upkeep, maxAttempts: 2 });
  return due.length;
}

/** The revision a page or a post has now, or the moment an answer was last edited. */
async function revisionNow(type: string, id: string): Promise<string | null> {
  if (type === 'answer') return null;
  const [a] = await sql<
    { current_revision_id: string | null }[]
  >`select current_revision_id from articles where id = ${id}`;
  return a?.current_revision_id ?? null;
}

/** Closing words waiting for their content to read so: posted when it does; the challenge left open when it never does. */
async function closings(): Promise<number> {
  const rows = await sql<{ id: string }[]>`
    select id from challenges where meta ? 'closing' order by settled_at limit 40`;
  let n = 0;
  for (const r of rows) {
    const ch = await challengeById(r.id);
    if (!ch?.meta.closing) continue;
    const c = ch.meta.closing;
    const now = await revisionNow(ch.content_type, ch.content_id);
    const meta: ChallengeMeta = { ...ch.meta };
    delete meta.closing;
    if (now && now !== c.since) {
      await postClosing(ch, c);
      await sql`update challenges set meta = ${sql.json(meta as never)}, updated_at = now() where id = ${ch.id}`;
      // The content reads as settled: what it states now is read at once, and the doubt it was raised for is over.
      await sql`update claims set status = 'current', status_at = now() where id = ${ch.claim_id} and status in ('conflicting', 'challenged')`;
      await enqueue(
        'claims',
        `claims:${ch.content_id}`,
        { type: ch.content_type, id: ch.content_id },
        { priority: BAND.page, maxAttempts: 2 },
      );
      n++;
    } else if (Date.now() - (ch as ChallengeRow & { settled_at?: Date }).created_at.getTime() > DAY_MS) {
      // The correction never came (it did not hold against the sources, or waits for a person): said to be open, never done.
      await sql`update challenges set status = 'unresolved', resolution = null, meta = ${sql.json(meta as never)}, updated_at = now() where id = ${ch.id}`;
      await sql`update claims set status = 'challenged', status_at = now() where id = ${ch.claim_id} and status <> 'withdrawn'`;
    }
  }
  return n;
}

/** Content a conclusion was carried to: once each reads so (or a day has passed), one word saying how many did. */
async function carries(): Promise<number> {
  const rows = await sql<
    { id: string }[]
  >`select id from challenges where meta ? 'carried' order by updated_at limit 40`;
  let n = 0;
  for (const r of rows) {
    const ch = await challengeById(r.id);
    const carried = ch?.meta.carried;
    if (!ch || !carried) continue;
    const state = await Promise.all(
      carried.items.map(async (i) => ({
        i,
        done: i.type === 'answer' || (await revisionNow(i.type, i.id)) !== i.since,
      })),
    );
    const waited = Date.now() - Date.parse(carried.at) > DAY_MS;
    if (!waited && state.some((s) => !s.done)) continue;
    const done = state.filter((s) => s.done).map((s) => s.i);
    const meta: ChallengeMeta = { ...ch.meta };
    delete meta.carried;
    await sql`update challenges set meta = ${sql.json(meta as never)}, updated_at = now() where id = ${ch.id}`;
    if (done.length === 0) continue;
    const { prompts } = await import('../content/index.ts');
    const counts = {
      pages: done.filter((d) => d.type === 'page').length,
      posts: done.filter((d) => d.type === 'post').length,
      answers: done.filter((d) => d.type === 'answer').length,
    };
    await postClosing(ch, {
      by: carried.by,
      body: prompts.knowledge.carried(counts),
      counts,
      evidence: [],
      documents: [],
      required: ch.required_audiences,
      level: ch.level,
      since: null,
      decision: 'carried',
    });
    n++;
  }
  return n;
}

/** A challenge whose next turn never came (its agent stopped, its task failed): taken up again by another, or settled. */
async function stale(): Promise<number> {
  const rows = await sql<{ id: string; turns: number; opened_by: string | null }[]>`
    select id, turns, opened_by from challenges c
    where status = 'open' and updated_at < now() - make_interval(secs => ${KNOWLEDGE.staleMs / 1000})
      and not exists (select 1 from tasks q where q.kind = 'challenge' and q.key like 'challenge:' || c.id || '%' and q.status in ('queued', 'running'))
    order by updated_at limit 10`;
  for (const r of rows) {
    const step = r.turns === 0 ? 'raise' : 'settle';
    const who = await drawAgent(step === 'raise' ? 'review' : 'write', step === 'raise' ? [] : [r.opened_by]);
    if (!who) continue;
    await sql`update challenges set updated_at = now() where id = ${r.id}`;
    await enqueue(
      'challenge',
      `challenge:${r.id}:${step}`,
      { challenge: r.id, step },
      { priority: BAND.page, forProfile: who, maxAttempts: 2 },
    );
  }
  return rows.length;
}

/**
 * Doubts an edition found beyond what it raised at once (knowledge/reconsider.ts, challengesPerEdition): one a round,
 * within the day's allowance, about the content read most first. A doubt over a month old is let go: the content was
 * read again since, or nobody reads it.
 */
async function deferred(): Promise<number> {
  const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`
    select count(*)::int as n from challenges where created_at > now() - interval '1 day'`;
  if (n >= KNOWLEDGE.challengesPerDay) return 0;
  const [x] = await sql<
    {
      claim_id: string;
      segment_id: string;
      relation: string;
      evidence: string;
      document_id: string;
      old: string | null;
    }[]
  >`
    select s.claim_id, s.segment_id, s.relation, s.evidence, g.document_id,
           (select r.segment_id from claim_sources r where r.claim_id = s.claim_id and r.relation = 'rests_on' limit 1) as old
    from claim_sources s join segments g on g.id = s.segment_id join claims c on c.id = s.claim_id
    where s.relation in ('supersedes', 'contradicts', 'exception') and s.judged_by = 'model'
      and s.created_at > now() - interval '30 days' and c.status not in ('withdrawn', 'historical')
      and not exists (select 1 from challenges ch where ch.claim_id = s.claim_id
                        and (ch.status = 'open' or (coalesce(ch.new_document_id, '') = g.document_id and ch.relation = s.relation)))
    order by (select coalesce(max(p.weight), 0) from claim_occurrences o
              left join popularity p on p.subject_id = o.content_id where o.claim_id = s.claim_id) desc, s.created_at
    limit 1`;
  if (!x?.old) return 0;
  const { openChallenge, statusFor } = await import('./reconsider.ts');
  const status = statusFor(x.relation as never, null, new Date().toISOString().slice(0, 10));
  if (status)
    await sql`update claims set status = ${status}, status_at = now() where id = ${x.claim_id} and status = 'current'`;
  const opened = await openChallenge({
    claim: x.claim_id,
    relation: x.relation as 'supersedes' | 'contradicts' | 'exception',
    fresh: x.segment_id,
    freshDocument: x.document_id,
    old: x.old,
    effective: null,
    reason: x.evidence,
  });
  return opened ? 1 : 0;
}

/** What was scheduled to change changes on its day; what applied until then is of the past. */
async function scheduled(): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  const now = await sql`
    update claims set status = 'current', status_at = now(), updated_at = now()
    where status = 'scheduled' and valid_from is not null and valid_from <= ${today} returning id`;
  const past = await sql`
    update claims set status = 'historical', status_at = now(), updated_at = now()
    where status = 'current' and valid_until is not null and valid_until < ${today} returning id`;
  return now.length + past.length;
}

/**
 * Editions read in since the loop began that were never read against what is known. What came in before it began is
 * left as it is: reading the whole of an existing collection at once is a choice for a person (cli reconsider).
 */
async function editionsDue(): Promise<number> {
  let since = await getSetting<string | null>(SINCE, null);
  if (!since) {
    since = new Date().toISOString();
    await setSetting(SINCE, since, null);
    log.info('the knowledge loop reads editions linked from now on', { since });
    return 0;
  }
  const due = await sql<{ id: string }[]>`
    select v.id from documents d join document_versions v on v.id = d.current_version_id
    where v.linked_at > ${since} and v.linked_at < now() - interval '10 minutes'
      and not exists (select 1 from reconsiderations r where r.version_id = v.id)
      and not exists (select 1 from tasks q where q.kind = 'reconsider' and q.key = 'reconsider:' || v.id and q.status in ('queued', 'running'))
    order by v.linked_at limit 5`;
  for (const d of due) await queueReconsider(d.id);
  return due.length;
}

/** Read an edition against what is known, once it is in the index (followLink queues it as soon as it is linked). */
export async function queueReconsider(
  versionId: string,
  opts: { again?: boolean; delayMs?: number } = {},
): Promise<void> {
  await enqueue(
    'reconsider',
    `reconsider:${versionId}`,
    { versionId, ...(opts.again ? { again: true } : {}) },
    {
      priority: BAND.plan,
      delayMs: opts.delayMs ?? 60_000,
      maxAttempts: 6,
    },
  );
}
