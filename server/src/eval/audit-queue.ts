/**
 * The audit of the work itself: what the scheduler promises, checked against the queue and
 * the history of the pages. Printed by `cli audit` under the page audit.
 *
 * Two promises can be broken without any page looking wrong. Nothing waits for ever: every
 * class of work with something ready gets started within its patience, whatever is ahead of
 * it (tasks/schedule.ts, promoteAged), and the patrol runs on time. And a page across
 * documents is not rewritten for every document that mentions its concept: the count of its
 * rewrites grows with the logarithm of its documents (conceptCall).
 *
 * Reading only, like the page audit, and for the same reason a command and not a console page.
 */
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { type Lane, laneOf } from '../tasks/lanes.ts';
import { CONCEPT_GROWTH, CONCEPT_MAX_DOCUMENTS, classOf, type WorkClass } from '../tasks/schedule.ts';

/**
 * A class with work ready and none of it started for this long is starving. Twice the longest
 * wait on the way up (upkeep: six hours to move up a step, twice): past that the promise is
 * broken, not merely slow.
 */
export const STARVED_AFTER_HOURS = 24;
/** Patrol rounds missed before it is said to be late. One late round is a long page being written at the wrong moment. */
export const PATROL_LATE_ROUNDS = 3;
/**
 * Rewrites allowed beyond the rule before a concept is reported: corrections (a source
 * revised, a document withdrawn) and rewrites an administrator ordered are rewrites too, and
 * are not what this looks for.
 */
export const REWRITE_SLACK = 3;

export interface ReadyWork {
  lane: Lane;
  class: WorkClass;
  /** Tasks free to start now, and how long the one first in line has been ready. */
  ready: number;
  oldestHours: number;
}

export interface Starved extends ReadyWork {
  /** Hours since any work of this class last started; null when none has in the time looked at. */
  lastStartedHours: number | null;
}

/**
 * The classes that have work ready and have started none of it for too long. A class whose
 * work only became ready lately is not starving, however long ago its last task started.
 */
export function starved(
  ready: ReadyWork[],
  lastStartedHours: Map<string, number>,
  afterHours = STARVED_AFTER_HOURS,
): Starved[] {
  return ready
    .filter((r) => r.ready > 0 && r.oldestHours >= afterHours)
    .map((r) => ({ ...r, lastStartedHours: lastStartedHours.get(`${r.lane}:${r.class}`) ?? null }))
    .filter((r) => r.lastStartedHours === null || r.lastStartedHours >= afterHours);
}

/**
 * The most rewrites the rule gives a concept that this many documents speak of, when the
 * documents arrive one at a time with the import quiet after each (the worst case): one for
 * every document up to what a page is written from, then one for every doubling.
 */
export function rewritesAtMost(documents: number): number {
  if (documents < 2) return 0;
  const complete = Math.min(documents, CONCEPT_MAX_DOCUMENTS) - 1;
  const doublings =
    documents > CONCEPT_MAX_DOCUMENTS
      ? Math.floor(Math.log(documents / CONCEPT_MAX_DOCUMENTS) / Math.log(CONCEPT_GROWTH))
      : 0;
  return complete + doublings;
}

export interface QueueAudit {
  /** Work ready to start, by lane and class. */
  ready: ReadyWork[];
  starved: Starved[];
  patrol: { everyMinutes: number; lastFinishedMinutes: number | null; late: boolean };
  concepts: {
    pages: number;
    /** Revisions an agent wrote beyond the first, over all concept pages, and the most on one page. */
    rewrites: number;
    most: number;
    /** Pages rewritten more often than the rule allows for their documents, the worst first. */
    over: Array<{ id: string; title: string; documents: number; rewrites: number; atMost: number }>;
    /** Concepts with new mentions waiting for the import to go quiet, and how long the oldest has waited. */
    held: number;
    heldOldestHours: number | null;
  };
}

/** How far back started work is looked for: enough to tell "none lately" from "none ever". */
const LOOK_BACK_DAYS = 7;

export async function runQueueAudit(examples = 3): Promise<QueueAudit> {
  const waiting = await sql<
    { kind: string; priority: number; ordered: boolean; ready: number; oldest_hours: number }[]
  >`
    select kind, priority, ordered_by is not null as ordered, count(*)::int as ready,
           (extract(epoch from now() - min(run_after)) / 3600)::float8 as oldest_hours
    from tasks where status = 'queued' and run_after <= now() and kind <> 'patrol'
    group by 1, 2, 3`;
  const ready = new Map<string, ReadyWork>();
  for (const w of waiting) {
    const lane = laneOf(w.kind);
    const cls = classOf(w.priority, w.ordered);
    const line = ready.get(`${lane}:${cls}`) ?? { lane, class: cls, ready: 0, oldestHours: 0 };
    line.ready += w.ready;
    line.oldestHours = Math.max(line.oldestHours, w.oldest_hours);
    ready.set(`${lane}:${cls}`, line);
  }
  // A task keeps the class it was queued in; one moved up for waiting counts as the class it came from (classOf).
  const started = await sql<{ kind: string; priority: number; ordered: boolean; hours: number }[]>`
    select kind, priority, ordered_by is not null as ordered, (extract(epoch from now() - max(started_at)) / 3600)::float8 as hours
    from tasks where started_at > now() - make_interval(days => ${LOOK_BACK_DAYS}) and kind <> 'patrol'
    group by 1, 2, 3`;
  const last = new Map<string, number>();
  for (const s of started) {
    const key = `${laneOf(s.kind)}:${classOf(s.priority, s.ordered)}`;
    last.set(key, Math.min(last.get(key) ?? Infinity, s.hours));
  }
  const [patrol] = await sql<{ minutes: number | null }[]>`
    select (extract(epoch from now() - max(finished_at)) / 60)::float8 as minutes from tasks where kind = 'patrol' and status = 'done'`;
  const lastPatrol = patrol?.minutes ?? null;

  const concepts = await sql<{ id: string; title: string; documents: number; rewrites: number }[]>`
    select a.id, a.title,
           (select count(distinct te.document_id)::int from topic_evidence te where te.topic_id = a.topic_id) as documents,
           (select count(*)::int from revisions r where r.article_id = a.id and r.author_type = 'agent') - 1 as rewrites
    from articles a join topics t on t.id = a.topic_id
    where t.kind = 'concept' and a.status <> 'retired' and a.current_revision_id is not null`;
  const over = concepts
    .map((c) => ({ ...c, rewrites: Math.max(0, c.rewrites), atMost: rewritesAtMost(c.documents) + REWRITE_SLACK }))
    .filter((c) => c.rewrites > c.atMost)
    .sort((a, b) => b.rewrites - b.atMost - (a.rewrites - a.atMost));
  const [held] = await sql<{ n: number; hours: number | null }[]>`
    select count(*)::int as n, (extract(epoch from now() - min(held_at)) / 3600)::float8 as hours from topics where held_at is not null`;
  return {
    ready: [...ready.values()],
    starved: starved([...ready.values()], last),
    patrol: {
      everyMinutes: config.patrolMinutes,
      lastFinishedMinutes: lastPatrol,
      late: config.patrolMinutes > 0 && lastPatrol !== null && lastPatrol > PATROL_LATE_ROUNDS * config.patrolMinutes,
    },
    concepts: {
      pages: concepts.length,
      rewrites: concepts.reduce((n, c) => n + Math.max(0, c.rewrites), 0),
      most: concepts.reduce((n, c) => Math.max(n, c.rewrites), 0),
      over: over.slice(0, Math.max(examples, 1) * 3),
      held: held?.n ?? 0,
      heldOldestHours: held?.hours ?? null,
    },
  };
}

const hours = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : `${Math.round(h * 10) / 10} h`);

export function formatQueueAudit(q: QueueAudit): string {
  const out = ['', 'the queue'];
  const waiting = q.ready.reduce((n, r) => n + r.ready, 0);
  out.push(
    `  ${waiting} tasks ready to start${
      waiting
        ? ` (${q.ready
            .sort((a, b) => b.ready - a.ready)
            .map((r) => `${r.ready} ${r.class} in ${r.lane}, oldest ${hours(r.oldestHours)}`)
            .join('; ')})`
        : ''
    }`,
  );
  if (q.starved.length === 0)
    out.push(`  starved      0  no class has had work ready for ${STARVED_AFTER_HOURS} h without starting any`);
  for (const s of q.starved) {
    out.push(
      `  starved      ${s.class} in ${s.lane}: ${s.ready} ready, the oldest for ${hours(s.oldestHours)}, ${s.lastStartedHours === null ? `none started in ${LOOK_BACK_DAYS} days` : `none started for ${hours(s.lastStartedHours)}`}`,
    );
  }
  out.push(
    q.patrol.everyMinutes <= 0
      ? '  patrol       off (PATROL_MINUTES=0)'
      : q.patrol.lastFinishedMinutes === null
        ? '  patrol       has not finished a round yet'
        : `  patrol       ${q.patrol.late ? 'LATE: ' : ''}last round finished ${Math.round(q.patrol.lastFinishedMinutes)} min ago (every ${q.patrol.everyMinutes} min)`,
  );
  const c = q.concepts;
  out.push(
    `  rewrites     ${c.pages} pages across documents, ${c.rewrites} rewrites in all, at most ${c.most} on one page; ${c.over.length} over what the rule allows`,
  );
  for (const o of c.over)
    out.push(
      `    ${o.id}  ${o.title}  —  ${o.rewrites} rewrites for ${o.documents} documents (the rule allows ${o.atMost})`,
    );
  if (c.held)
    out.push(
      `  held         ${c.held} concepts wait for the import to go quiet, the oldest for ${hours(c.heldOldestHours ?? 0)}`,
    );
  return out.join('\n');
}
