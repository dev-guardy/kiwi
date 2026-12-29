/**
 * New material read against what is already known: the first half of the loop (learn, discover).
 *
 * When an edition of a source is read in (ingest/link-task.ts, followLink), an agent reads it against the claims the
 * wiki, the blog and the community already state. Which claims it may bear on is found without reading everything:
 *   - lineage: the passages this edition changed or took out, and the claims resting on what they were before;
 *   - relation: a source it says it replaces or corrects (document_relations), passage by passage of the same name;
 *   - meaning: the passages nearest in meaning to what it says anew, in other sources, and the claims resting on them.
 * A model judges each claim against the passage that bears on it (supports, supersedes, contradicts, refines, gives
 * an exception, covers others, or leaves it unsure), weighing authority, scope, the date of effect and how the sources
 * stand; the code holds it to what it may conclude (`settle`). What bears a claim out is added to what it rests on;
 * whatever else opens a challenge on the content that states it, read most first (knowledge/debate.ts), at most a few
 * a day. A question nobody could answer for want of material is looked at again: if the new material answers it, an
 * agent goes back to it (knowledge/revisit.ts).
 *
 * New material is never right because it is new: a lower authority does not replace a higher one, a date of effect not
 * yet come leaves what applies now standing, and a source for other people is no contradiction.
 */
import { z } from 'zod';
import { counted, currentProfile, logDone, report } from '../agents/activity.ts';
import { drawFor } from '../agents/leanings.ts';
import { allAgents } from '../agents/store.ts';
import { isKept, readersOf } from '../auth/acl.ts';
import { locate } from '../compile/claims.ts';
import { indexNearness } from '../compile/discover.ts';
import { passagesAsEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, embeddingsEnabled, TruncatedError } from '../llm/client.ts';
import { questionOf } from '../social/answer.ts';
import { plainOf } from '../social/ground.ts';
import { Defer, enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { localDay } from '../util/day.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { dateOf } from './claims.ts';
import { readContent } from './content.ts';
import { KNOWLEDGE } from './params.ts';

export const RELATIONS = [
  'supports',
  'supersedes',
  'contradicts',
  'refines',
  'exception',
  'different_scope',
  'uncertain',
  'unrelated',
] as const;
export type Relation = (typeof RELATIONS)[number];
/** What opens a challenge: everything but agreement and unrelatedness. */
export type Raised = Exclude<Relation, 'supports' | 'unrelated'>;

const Judged = z.object({
  judgements: z
    .array(
      z.object({
        claim: z.string(),
        passage: z.string().catch(''),
        relation: z.enum(RELATIONS).catch('unrelated'),
        why: z.string().catch(''),
        effective_from: z.string().nullable().catch(null),
        scope: z.string().catch(''),
        confidence: z.enum(['high', 'medium', 'low']).catch('low'),
        // What differs, in each passage's own words, and whether both speak of the same thing.
        quote_old: z.string().catch(''),
        quote_new: z.string().catch(''),
        same_subject: z.boolean().catch(false),
      }),
    )
    .catch([]),
});
type Judgement = z.infer<typeof Judged>['judgements'][number];

const Verified = z.object({ incompatible: z.boolean().catch(false), why: z.string().catch('') });

const Answered = z.object({
  answers: z
    .array(
      z.object({
        question: z.string(),
        passage: z.string().catch(''),
        answers: z.boolean().catch(false),
        why: z.string().catch(''),
      }),
    )
    .catch([]),
});

interface Edition {
  id: string;
  document_id: string;
  title: string;
  issuer: string | null;
  rule_no: string | null;
  authority: number;
  audience_id: string;
  level: number;
  /** The space it is in (spaces/store.ts): read against what that space holds, and nothing of the wiki's. */
  space_id: string | null;
  issued: string | null;
  effective: string | null;
  seq: number | null;
  prev: string | null;
}

interface ClaimRow {
  id: string;
  statement: string;
  scope: string;
  valid_from: string | null;
  valid_until: string | null;
  status: string;
}

/** A claim and the passages it is read against: the new passage that may bear on it, and the one it rested on. */
export interface Pair {
  claim: ClaimRow;
  /** The passage of the new edition; null when the passage it rested on was taken out of it. */
  fresh: string | null;
  old: string;
  how: 'lineage' | 'relation' | 'meaning';
}

/**
 * What a judgement may conclude, as the code holds it. Null: nothing follows. Pure.
 *   - an unrelated passage, a support the judgement is not sure of: nothing;
 *   - a judgement that is not sure: unsure;
 *   - only an edition of the same rule, or a source that says it replaces the other (`replaces`), replaces a rule;
 *     anything else that says otherwise contradicts it;
 *   - a source issued before the one the claim rests on neither replaces nor contradicts it: what was said later
 *     stands (an old rule read in again is no news);
 *   - a source of lower authority neither replaces nor contradicts one of higher authority: it is unsure;
 *   - two different sources contradict only when the judgement is sure of it: rules of different rank mostly coexist,
 *     the lower setting out the detail of the higher.
 */
export function settle(
  j: Pick<Judgement, 'relation' | 'confidence'>,
  o: {
    lineage: boolean;
    replaces?: boolean;
    freshAuthority: number;
    oldAuthority: number;
    freshIssued?: string | null;
    oldIssued?: string | null;
  },
): Relation | null {
  if (j.relation === 'unrelated') return null;
  if (j.relation === 'supports') return j.confidence === 'low' ? null : 'supports';
  if (j.confidence === 'low') return 'uncertain';
  const changing = j.relation === 'supersedes' || j.relation === 'contradicts';
  if (!changing) return j.relation;
  if (o.lineage) return j.relation;
  if (o.freshIssued && o.oldIssued && o.freshIssued < o.oldIssued) return null;
  if (o.freshAuthority + KNOWLEDGE.authorityMargin < o.oldAuthority) return 'uncertain';
  if (j.relation === 'supersedes' && o.replaces) return 'supersedes';
  return j.confidence === 'high' ? 'contradicts' : 'uncertain';
}

/**
 * What raises a challenge in public: a claim the sources in force now say otherwise of, or that a rule replaced, or
 * that misses an exception; and, where the claim's own passage was amended (`lineage`), one the amendment made more
 * precise: the content describes the old wording. What makes a claim more precise from another source, applies to
 * others, or leaves it unsure is kept with the claim (claim_sources) for whoever reads it next; it does not make the
 * content wrong. Pure.
 */
export const raises = (r: Relation, lineage = false): r is 'supersedes' | 'contradicts' | 'exception' | 'refines' =>
  r === 'supersedes' || r === 'contradicts' || r === 'exception' || (lineage && r === 'refines');

/**
 * The status a claim takes from what new material does to it, before anyone has talked it over: a change in force is
 * a conflict, a change from a date still to come is scheduled, a doubt is a challenge. Pure.
 */
export function statusFor(r: Relation, effectiveFrom: string | null, today: string): string | null {
  if (r === 'supports' || r === 'unrelated') return null;
  if (r === 'supersedes' || r === 'contradicts')
    return effectiveFrom && effectiveFrom > today ? 'scheduled' : 'conflicting';
  return 'challenged';
}

async function editionOf(versionId: string): Promise<Edition | undefined> {
  const [v] = await sql<Edition[]>`
    select v.id, v.document_id, d.title, d.issuer, d.rule_no, d.authority, d.audience_id, d.level, d.space_id,
           v.issued_date::text as issued, v.effective_date::text as effective, v.version_seq as seq,
           (select p.id from document_versions p where p.document_id = v.document_id and p.status = 'linked'
              and p.version_seq < v.version_seq order by p.version_seq desc limit 1) as prev
    from document_versions v join documents d on d.id = v.document_id
    where v.id = ${versionId} and v.status = 'linked'`;
  return v;
}

/** The passages this edition says anew: changed or added (all of a first edition), and those it took out. */
async function changesOf(e: Edition): Promise<{ fresh: Array<{ id: string; prev: string | null }>; gone: string[] }> {
  const rows = await sql<{ segment_id: string; prev_segment_id: string | null; change: string; tokens: number }[]>`
    select vs.segment_id, vs.prev_segment_id, vs.change, s.tokens
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${e.id} and s.material and s.kind <> 'figure' and (${!e.prev} or vs.change <> 'same')
    order by vs.ordinal`;
  // A first edition says everything anew: what it says most of is looked from first, as far as the budget goes.
  const fresh = (e.prev ? rows : [...rows].sort((a, b) => b.tokens - a.tokens))
    .slice(0, KNOWLEDGE.freshPassagesMost)
    .map((r) => ({ id: r.segment_id, prev: r.prev_segment_id }));
  const gone = e.prev
    ? (await sql<{ segment_id: string }[]>`select segment_id from version_removed where version_id = ${e.id}`).map(
        (r) => r.segment_id,
      )
    : [];
  return { fresh, gone };
}

/** Claims resting on any of these passages, by passage. */
async function claimsResting(segmentIds: readonly string[]): Promise<Map<string, ClaimRow[]>> {
  const out = new Map<string, ClaimRow[]>();
  if (segmentIds.length === 0) return out;
  const rows = await sql<(ClaimRow & { segment_id: string })[]>`
    select s.segment_id, c.id, c.statement, c.scope, c.valid_from::text, c.valid_until::text, c.status
    from claim_sources s join claims c on c.id = s.claim_id
    where s.relation = 'rests_on' and s.segment_id = any(${segmentIds as string[]}) and c.status <> 'withdrawn'`;
  for (const r of rows) {
    const { segment_id, ...claim } = r;
    out.set(segment_id, [...(out.get(segment_id) ?? []), claim]);
  }
  return out;
}

/** The claims this edition may bear on, each with the passages it is read against, nearest first, within the budget. */
export async function candidatesFor(e: Edition): Promise<Pair[]> {
  const { fresh, gone } = await changesOf(e);
  const pairs: Pair[] = [];
  const seen = new Set<string>();
  const add = (p: Pair) => {
    if (seen.has(p.claim.id) || pairs.length >= KNOWLEDGE.candidatesMost) return;
    seen.add(p.claim.id);
    pairs.push(p);
  };
  // Lineage: what the claims rested on, as it was before this edition changed or removed it.
  const before = await claimsResting([...fresh.flatMap((f) => (f.prev ? [f.prev] : [])), ...gone]);
  for (const f of fresh)
    for (const c of f.prev ? (before.get(f.prev) ?? []) : [])
      add({ claim: c, fresh: f.id, old: f.prev!, how: 'lineage' });
  for (const g of gone) for (const c of before.get(g) ?? []) add({ claim: c, fresh: null, old: g, how: 'lineage' });

  // Relation: a source this one says it replaces or corrects, passage by passage of the same name.
  const replaced = await sql<{ to_document_id: string }[]>`
    select to_document_id from document_relations
    where from_document_id = ${e.document_id} and kind in ('supersedes', 'corrects', 'retracts') and status = 'confirmed'`;
  if (replaced.length) {
    const named = await sql<{ fresh: string; old: string }[]>`
      select n.segment_id as fresh, o.segment_id as old
      from version_segments n join documents d on d.id = any(${replaced.map((r) => r.to_document_id)})
      join version_segments o on o.version_id = d.current_version_id and o.label = n.label
      where n.version_id = ${e.id} and n.segment_id = any(${fresh.map((f) => f.id)})`;
    const resting = await claimsResting(named.map((n) => n.old));
    for (const n of named)
      for (const c of resting.get(n.old) ?? []) add({ claim: c, fresh: n.fresh, old: n.old, how: 'relation' });
  }

  // Meaning: the passages of other sources nearest to what this edition says anew, and the claims resting on them.
  // Without an embedding model no passage ever has a vector: the reading goes by lineage and relation alone, where it
  // would otherwise wait for vectors that never come, two minutes at a time.
  if (!embeddingsEnabled()) return pairs;
  const vectors = await indexNearness.vectorsOf(fresh.map((f) => f.id));
  const looked = fresh.filter((f) => vectors.has(f.id));
  if (fresh.length && looked.length === 0)
    throw new Defer(KNOWLEDGE.notIndexedRetryMs, 'the edition is not indexed yet');
  const near = await indexNearness.nearest(
    looked.map((f) => vectors.get(f.id)!),
    { exclude: [e.document_id], only: null, k: KNOWLEDGE.nearPerPassage, space: e.space_id },
  );
  const close = looked.flatMap((f, i) =>
    (near[i] ?? [])
      .filter((h) => h.cosine >= KNOWLEDGE.nearCosine)
      .map((h) => ({ fresh: f.id, old: h.segment_id, cosine: h.cosine })),
  );
  close.sort((a, b) => b.cosine - a.cosine);
  const resting = await claimsResting(close.map((c) => c.old));
  for (const c of close)
    for (const claim of resting.get(c.old) ?? []) add({ claim, fresh: c.fresh, old: c.old, how: 'meaning' });
  return pairs;
}

/** What a source is called to the model: what it says of it is read by people, so not by its name when it is not shown. */
const calledOf = (d: { title: string; audience_id: string } | undefined): string =>
  d && isKept(d.audience_id) ? prompts.evidence.unnamed : (d?.title ?? '');

/** What the model is told of the new material: what it is, when it was issued and takes effect, what it replaces. */
function materialLine(e: Edition, lineage: boolean): string {
  return [
    isKept(e.audience_id)
      ? calledOf(e)
      : `${e.title}${e.rule_no ? ` (${e.rule_no})` : ''}${e.issuer ? ` · ${e.issuer}` : ''}`,
    `발행 ${e.issued ?? '모름'} · 시행 ${e.effective ?? '밝히지 않음'} · 권위 ${e.authority}`,
    lineage ? '같은 규정의 새 판이다(이전 판을 대체한다).' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The task: one edition read against what is known. */
export async function reconsiderTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const versionId = String(payload.versionId);
  const e = await editionOf(versionId);
  if (!e) return { skipped: 'gone' };
  const [done] = await sql<{ status: string }[]>`select status from reconsiderations where version_id = ${versionId}`;
  if (done?.status === 'done' && !payload.again) return { skipped: 'done' };
  await sql`
    insert into reconsiderations (version_id, document_id, status, started_at, by_profile)
    values (${versionId}, ${e.document_id}, 'reading', now(), ${currentProfile()?.id ?? null})
    on conflict (version_id) do update set status = 'reading', started_at = now(), by_profile = excluded.by_profile`;
  const subject = {
    type: 'document' as const,
    id: e.document_id,
    title: e.title,
    required: [e.audience_id],
    level: e.level,
  };
  report('comparing', { subject });
  try {
    const stats = await reconsider(e, task.id);
    // Read again when asked (cli reconsider --again): no new material, and the feed says so.
    const kept = { ...stats, ...(payload.again ? { again: true } : {}) };
    await sql`update reconsiderations set status = 'done', stats = ${sql.json(kept as never)}, finished_at = now() where version_id = ${versionId}`;
    logDone('reconsidered', {
      subject,
      facts: [
        ...counted('claims', stats.claims),
        ...counted('challenges', stats.challenges),
        ...counted('supports', stats.supports),
        ...counted('answers', stats.questions),
      ],
    });
    return stats;
  } catch (err) {
    if (err instanceof Defer) {
      await sql`update reconsiderations set status = 'queued' where version_id = ${versionId}`;
      throw err;
    }
    await sql`update reconsiderations set status = 'failed', finished_at = now() where version_id = ${versionId}`;
    throw err;
  }
}

export interface ReconsiderStats {
  claims: number;
  judged: Partial<Record<Relation, number>>;
  supports: number;
  challenges: number;
  questions: number;
}

export async function reconsider(e: Edition, taskId: string): Promise<ReconsiderStats> {
  const stats: ReconsiderStats = { claims: 0, judged: {}, supports: 0, challenges: 0, questions: 0 };
  const pairs = await candidatesFor(e);
  stats.claims = pairs.length;
  if (pairs.length) {
    // The sources this edition says it replaces or corrects: only those it replaces, besides its own earlier editions.
    const replaced = new Set(
      (
        await sql<{ to_document_id: string }[]>`
          select to_document_id from document_relations
          where from_document_id = ${e.document_id} and kind in ('supersedes', 'corrects', 'retracts') and status = 'confirmed'`
      ).map((r) => r.to_document_id),
    );
    const raised: Raising[] = [];
    // Being read: what it states is under review until the reading is done.
    await sql`update claims set status = 'reviewing', status_at = now() where id = any(${pairs.map((p) => p.claim.id)}) and status = 'current'`;
    try {
      for (let i = 0; i < pairs.length; i += KNOWLEDGE.judgePerCall) {
        await stopIfAsked();
        await judgeHalving(e, pairs.slice(i, i + KNOWLEDGE.judgePerCall), stats, taskId, replaced, raised);
      }
      // The strongest doubts of this edition are raised now; the rest wait their turn (knowledge/upkeep.ts, deferred).
      raised.sort((a, b) => RAISE_ORDER[a.relation] - RAISE_ORDER[b.relation] || Number(b.sure) - Number(a.sure));
      for (const x of raised.slice(0, KNOWLEDGE.challengesPerEdition)) {
        if (x.status)
          await sql`update claims set status = ${x.status}, status_note = ${truncate(x.reason, 300)}, status_at = now(),
                    updated_at = now() where id = ${x.claim}`;
        if (await openChallenge(x)) stats.challenges++;
      }
    } finally {
      // Read and nothing found, or nothing raised yet: as it was.
      await sql`update claims set status = 'current', status_at = now() where id = any(${pairs.map((p) => p.claim.id)}) and status = 'reviewing'`;
    }
  }
  stats.questions = await questionsAnswered(e, taskId);
  return stats;
}

/** A pause between calls where an administrator paused the agents (pause.ts). */
async function stopIfAsked(): Promise<void> {
  const { stopIfPaused } = await import('../pause.ts');
  await stopIfPaused();
}

/** Claims judged in one call; where the answer would not fit, in two halves, down to one claim. */
async function judgeHalving(
  e: Edition,
  batch: Pair[],
  stats: ReconsiderStats,
  taskId: string,
  replaced: ReadonlySet<string>,
  raised: Raising[],
): Promise<void> {
  try {
    await judgeBatch(e, batch, stats, taskId, replaced, raised);
  } catch (err) {
    if (!(err instanceof TruncatedError)) throw err;
    if (batch.length === 1) {
      log.warn('a claim judged at more length than one answer carries: left as it is', { claim: batch[0]!.claim.id });
      return;
    }
    const half = Math.ceil(batch.length / 2);
    await judgeHalving(e, batch.slice(0, half), stats, taskId, replaced, raised);
    await judgeHalving(e, batch.slice(half), stats, taskId, replaced, raised);
  }
}

async function judgeBatch(
  e: Edition,
  batch: Pair[],
  stats: ReconsiderStats,
  taskId: string,
  replaced: ReadonlySet<string>,
  raised: Raising[],
): Promise<void> {
  const freshIds = [...new Set(batch.flatMap((p) => (p.fresh ? [p.fresh] : [])))];
  const oldIds = [...new Set(batch.map((p) => p.old))];
  // The edition's supplementary provisions say when it takes effect: they go with its passages.
  const [addendum] = await sql<{ segment_id: string }[]>`
    select vs.segment_id from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${e.id} and s.kind = 'addendum' order by vs.ordinal desc limit 1`;
  const shownFresh = [
    ...freshIds,
    ...(addendum && !freshIds.includes(addendum.segment_id) ? [addendum.segment_id] : []),
  ];
  const { ev, docs } = await passagesAsEvidence([...shownFresh, ...oldIds]);
  const byId = new Map(ev.map((x) => [x.id, x]));
  const freshNo = new Map(shownFresh.map((id, i) => [id, i + 1]));
  const passages = shownFresh
    .map((id, i) => {
      const x = byId.get(id);
      return x
        ? `N${i + 1} (${x.label}${id === addendum?.segment_id ? ' · 부칙' : ''})\n${truncate(x.text, KNOWLEDGE.passageChars)}`
        : '';
    })
    .filter(Boolean)
    .join('\n\n');
  const claims = batch
    .map((p, i) => {
      const old = byId.get(p.old);
      const d = old ? docs.get(old.document_id) : undefined;
      const where = p.fresh ? `가장 가까운 새 조각: N${freshNo.get(p.fresh)}` : '새 판에서 이 근거가 빠졌다.';
      return [
        `K${i + 1}: ${p.claim.statement}${p.claim.scope ? ` (적용 대상: ${p.claim.scope})` : ''}`,
        `  근거: 「${calledOf(d)}」 ${old?.label ?? ''}${d?.issued ? ` (${d.issued})` : ''}: ${truncate(old?.text ?? '', KNOWLEDGE.passageChars / 2)}`,
        `  ${where}`,
      ].join('\n');
    })
    .join('\n\n');
  const lineage = batch.some((p) => p.how === 'lineage');
  report('comparing');
  const say = prompts.knowledge.judge;
  const out = await chatJson(
    {
      purpose: 'knowledge.judge',
      taskId,
      maxTokens: 5000,
      temperature: 0,
      system: say.system,
      user: say.user({ material: materialLine(e, lineage), passages, claims }),
    },
    Judged,
  );
  const today = localDay();
  // Each passage a claim rested on: how high its source stands, and when that edition was issued.
  const oldSource = new Map(
    (
      await sql<{ id: string; document_id: string; authority: number; issued: string | null }[]>`
        select s.id, d.id as document_id, d.authority, coalesce(v.issued_date, v.effective_date)::text as issued
        from segments s join documents d on d.id = s.document_id left join document_versions v on v.id = s.created_version_id
        where s.id = any(${oldIds})`
    ).map((r) => [r.id, r]),
  );
  for (const j of out.judgements) {
    const p = batch[Number(/^K?(\d+)$/i.exec(j.claim.trim())?.[1] ?? 0) - 1];
    if (!p) continue;
    const named = shownFresh[Number(/^N?(\d+)$/i.exec(j.passage.trim())?.[1] ?? 0) - 1];
    const freshSeg = named ?? p.fresh;
    const old = oldSource.get(p.old);
    // A change is said in both passages' own words, about one thing: words a passage does not hold, or two sources
    // each speaking of itself (its own scope, purpose, terms), are no change of the claim (compile/claims.ts, locate).
    const freshText = freshSeg ? byId.get(freshSeg)?.text : undefined;
    const oldText = byId.get(p.old)?.text;
    const quoted =
      !!freshText &&
      !!j.quote_new.trim() &&
      !!locate(j.quote_new, freshText) &&
      (p.how === 'lineage' || (!!oldText && !!j.quote_old.trim() && !!locate(j.quote_old, oldText) && j.same_subject));
    const shown = j.relation === 'supersedes' || j.relation === 'contradicts' || j.relation === 'exception';
    const r = settle(shown && !quoted ? { ...j, confidence: 'low' } : j, {
      lineage: p.how === 'lineage',
      replaces: !!old && replaced.has(old.document_id),
      freshAuthority: e.authority,
      oldAuthority: old?.authority ?? e.authority,
      freshIssued: e.issued,
      oldIssued: old?.issued ?? null,
    });
    if (!r) continue;
    stats.judged[r] = (stats.judged[r] ?? 0) + 1;
    const effective = dateOf(j.effective_from) ?? (p.how === 'lineage' ? e.effective : null);
    if (freshSeg)
      await sql`
        insert into claim_sources (claim_id, segment_id, relation, evidence, judged_by)
        values (${p.claim.id}, ${freshSeg}, ${r}, ${truncate(j.why, 600)}, 'model')
        on conflict (claim_id, segment_id, relation) do update set evidence = excluded.evidence, created_at = now()`;
    if (r === 'supports') {
      stats.supports++;
      await sql`update claims set checked_at = now(), status = case when status = 'reviewing' then 'current' else status end,
                status_at = now() where id = ${p.claim.id}`;
      continue;
    }
    // What makes a claim more precise, applies to others or leaves it unsure is kept with it: no doubt in public.
    if (!raises(r, p.how === 'lineage')) continue;
    // Between two different sources that do not say one replaces the other, a conflict is looked at once more from the
    // two sentences alone; one that does not hold is a difference of scope, kept with the claim and raised nowhere.
    if (p.how !== 'lineage' && !(old && replaced.has(old.document_id)) && r !== 'exception') {
      const v = await chatJson(
        {
          purpose: 'knowledge.verify',
          taskId,
          maxTokens: 300,
          temperature: 0,
          system: prompts.knowledge.verify.system,
          user: prompts.knowledge.verify.user({
            claim: p.claim.statement,
            old: `「${calledOf(docs.get(byId.get(p.old)?.document_id ?? ''))}」 ${byId.get(p.old)?.label ?? ''} (${old?.issued ?? ''}): ${j.quote_old}`,
            fresh: `「${calledOf(e)}」 ${freshSeg ? (byId.get(freshSeg)?.label ?? '') : ''} (${e.issued ?? ''}): ${j.quote_new}`,
          }),
        },
        Verified,
      ).catch(() => ({ incompatible: false, why: '' }));
      if (!v.incompatible) {
        stats.judged[r] = Math.max(0, (stats.judged[r] ?? 1) - 1);
        stats.judged.different_scope = (stats.judged.different_scope ?? 0) + 1;
        if (freshSeg)
          await sql`
            update claim_sources set relation = 'different_scope', evidence = ${truncate(v.why || j.why, 600)}
            where claim_id = ${p.claim.id} and segment_id = ${freshSeg} and relation = ${r}
              and not exists (select 1 from claim_sources x where x.claim_id = ${p.claim.id} and x.segment_id = ${freshSeg} and x.relation = 'different_scope')`;
        continue;
      }
    }
    raised.push({
      claim: p.claim.id,
      relation: r,
      fresh: freshSeg,
      freshDocument: e.document_id,
      old: p.old,
      effective,
      reason: j.why,
      sure: j.confidence === 'high',
      status: statusFor(r, effective, today),
    });
  }
}

/** A doubt worth raising, found while reading an edition: raised once the reading is done, the strongest first. */
interface Raising {
  claim: string;
  relation: 'supersedes' | 'contradicts' | 'exception' | 'refines';
  fresh: string | null;
  freshDocument: string;
  old: string;
  effective: string | null;
  reason: string;
  sure: boolean;
  status: string | null;
}

/** The order doubts are raised in: a rule replaced, then a contradiction, then a missing exception; the surer first. */
const RAISE_ORDER: Record<Raising['relation'], number> = { supersedes: 0, contradicts: 1, exception: 2, refines: 3 };

/**
 * A challenge on the claim, raised under the content read most that states it, by an agent drawn as it suits doubting
 * (agents/leanings.ts, review), never the content's own writer. One open challenge a claim; the same source does not
 * raise the same doubt twice. Its first turn is queued at once within the day's allowance and later beyond it.
 */
export async function openChallenge(o: {
  claim: string;
  relation: Raised;
  fresh: string | null;
  freshDocument: string;
  old: string;
  effective: string | null;
  reason: string;
}): Promise<string | null> {
  const [busy] = await sql<
    { id: string }[]
  >`select id from challenges where claim_id = ${o.claim} and status = 'open' limit 1`;
  if (busy) return null;
  const places = await sql<{ content_type: 'page' | 'post' | 'answer'; content_id: string }[]>`
    select distinct content_type, content_id from claim_occurrences where claim_id = ${o.claim}`;
  const contents = (await Promise.all(places.map((p) => readContent(p.content_type, p.content_id)))).filter(
    (c): c is NonNullable<typeof c> => !!c,
  );
  const where = contents.sort((a, b) => b.weight - a.weight || b.created_at.getTime() - a.created_at.getTime())[0];
  if (!where) return null;
  // The same material raising doubts about several claims of one piece of content is one talk, not several: the first
  // stands for them, and settling it puts the content right for all of them.
  const [talking] = await sql<{ id: string }[]>`
    select id from challenges where content_type = ${where.type} and content_id = ${where.id}
      and coalesce(new_document_id, '') = ${o.freshDocument} and status = 'open' limit 1`;
  if (talking) return null;
  const [docs] = await sql<{ audience_id: string; level: number }[]>`
    select audience_id, level from documents where id = ${o.freshDocument}`;
  const required = [...new Set([...where.required_audiences, ...(docs ? [readersOf(docs.audience_id)] : [])])].sort();
  const level = Math.max(where.level, docs?.level ?? 0);
  const id = randomId('chl');
  const [made] = await sql<{ id: string }[]>`
    insert into challenges (id, claim_id, relation, new_segment_id, new_document_id, old_segment_id, effective_from, reason,
                            target_type, target_id, content_type, content_id, required_audiences, level)
    values (${id}, ${o.claim}, ${o.relation}, ${o.fresh}, ${o.freshDocument}, ${o.old}, ${o.effective}, ${truncate(o.reason, 600)},
            ${where.target.type}, ${where.target.id}, ${where.type}, ${where.id}, ${required}, ${level})
    on conflict do nothing returning id`;
  if (!made) return null;
  const challenger = await drawAgent('review', [where.author]);
  if (!challenger) return made.id;
  // The day's allowance first; beyond it, one every so often, read most first as they were raised.
  const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`
    select count(*)::int as n from challenges where created_at > now() - interval '1 day'`;
  const delayMs =
    n > KNOWLEDGE.challengesPerDay
      ? (n - KNOWLEDGE.challengesPerDay) * KNOWLEDGE.beyondAllowanceMs
      : KNOWLEDGE.firstTurnMs;
  await sql`update challenges set opened_by = ${challenger} where id = ${made.id}`;
  await enqueue(
    'challenge',
    `challenge:${made.id}`,
    { challenge: made.id, step: 'raise' },
    {
      priority: BAND.page,
      forProfile: challenger,
      delayMs,
      maxAttempts: 2,
    },
  );
  return made.id;
}

/** An agent for a kind of work, drawn as the work suits it and as long as it went without, leaving some out. */
export async function drawAgent(
  duty: 'review' | 'write' | 'visit',
  leaveOut: ReadonlyArray<string | null>,
): Promise<string | null> {
  const agents = (await allAgents()).filter((a) => a.status === 'active' && !leaveOut.includes(a.id));
  if (agents.length === 0) return null;
  const kind = duty === 'review' ? 'challenge' : duty === 'visit' ? 'revisit' : 'write';
  const last = new Map(
    (
      await sql<{ profile_id: string; at: Date }[]>`
        select profile_id, max(created_at) as at from tasks where kind = ${kind} and profile_id is not null group by profile_id`
    ).map((r) => [r.profile_id, r.at.getTime()]),
  );
  const now = Date.now();
  return drawFor(duty, agents, (id) => (last.has(id) ? now - last.get(id)! : undefined), KNOWLEDGE.turnEveryMs);
}

/**
 * Questions nobody could answer for want of material, looked at again: an open question in the community, a person's
 * question under a page that the sources could not answer. Those the new edition answers are gone back to.
 */
async function questionsAnswered(e: Edition, taskId: string): Promise<number> {
  // They were asked in the wiki: a file in a space answers none of them.
  if (e.space_id) return 0;
  const threads = await sql<{ id: string; title: string; body: string; created_at: Date }[]>`
    select id, title, body, created_at from community_threads
    where status = 'open' and flair = 'question' and created_at < now() - interval '1 hour'
      and not exists (select 1 from comments c where c.target_type = 'thread' and c.target_id = community_threads.id and c.role = 'answer' and c.removed_at is null)
    order by created_at limit ${KNOWLEDGE.questionsMost}`;
  const asked = await sql<{ id: string; body: string; created_at: Date }[]>`
    select id, body, created_at from comments
    where author_type = 'user' and role = 'comment' and removed_at is null and outcome->>'kind' = 'question'
      and outcome->>'verdict' in ('unclear', 'answered') and coalesce(outcome->>'revisited', '') = ''
      and created_at < now() - interval '1 hour'
    order by created_at limit ${KNOWLEDGE.questionsMost}`;
  const questions = [
    ...threads.map((t) => ({ kind: 'thread' as const, id: t.id, text: questionOf(t) })),
    ...asked.map((c) => ({ kind: 'comment' as const, id: c.id, text: plainOf(c.body) })),
  ];
  if (questions.length === 0) return 0;
  // The passages of this edition nearest each question, in meaning.
  const { vectorsFor } = await import('../search/vectors.ts');
  const vectors = await vectorsFor(questions.map((q) => q.text)).catch(() => questions.map(() => undefined));
  const asking = questions.flatMap((q, i) => (vectors[i] ? [{ q, v: vectors[i]! }] : []));
  if (asking.length === 0) return 0;
  const near = await indexNearness.nearest(
    asking.map((a) => a.v),
    { exclude: [], only: [e.document_id], k: 3 },
  );
  const pairs = asking
    .map((a, i) => ({
      q: a.q,
      passages: (near[i] ?? []).filter((h) => h.cosine >= KNOWLEDGE.answerCosine).map((h) => h.segment_id),
    }))
    .filter((p) => p.passages.length > 0);
  if (pairs.length === 0) return 0;
  const ids = [...new Set(pairs.flatMap((p) => p.passages))];
  const { ev } = await passagesAsEvidence(ids);
  const no = new Map(ev.map((x, i) => [x.id, i + 1]));
  const say = prompts.knowledge.answers;
  const out = await chatJson(
    {
      purpose: 'knowledge.answers',
      taskId,
      maxTokens: 1500,
      temperature: 0,
      system: say.system,
      user: say.user({
        material: materialLine(e, !!e.prev),
        passages: ev.map((x, i) => `N${i + 1} (${x.label})\n${truncate(x.text, KNOWLEDGE.passageChars)}`).join('\n\n'),
        questions: pairs
          .map(
            (p, i) =>
              `Q${i + 1}: ${truncate(p.q.text, 500)} (가까운 조각: ${p.passages.map((s) => `N${no.get(s)}`).join(', ')})`,
          )
          .join('\n'),
      }),
    },
    Answered,
  );
  let n = 0;
  for (const a of out.answers) {
    if (!a.answers) continue;
    const p = pairs[Number(/^Q?(\d+)$/i.exec(a.question.trim())?.[1] ?? 0) - 1];
    const passage = ev[Number(/^N?(\d+)$/i.exec(a.passage.trim())?.[1] ?? 0) - 1]?.id ?? p?.passages[0];
    if (!p || !passage) continue;
    const who = await drawAgent('visit', []);
    if (!who) continue;
    await enqueue(
      'revisit',
      `revisit:${p.q.kind}:${p.q.id}`,
      {
        kind: p.q.kind,
        id: p.q.id,
        passages: [passage, ...p.passages.filter((s) => s !== passage)],
        document: e.document_id,
        version: e.id,
        why: truncate(a.why, 300),
      },
      { priority: BAND.page, forProfile: who, delayMs: KNOWLEDGE.firstTurnMs, maxAttempts: 2 },
    );
    n++;
  }
  log.info('questions looked at again', { version: e.id, asked: questions.length, near: pairs.length, answered: n });
  return n;
}
