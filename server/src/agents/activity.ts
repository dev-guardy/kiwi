/**
 * What an agent is doing, said from inside the work.
 *
 * A task runs at a seat; the seat is carried through the task's async calls, so any
 * step of the pipeline can say "now verifying this page" without being handed anything.
 * Outside a seat (the CLI, tests) these calls do nothing.
 *
 * Every report names what is being worked on together with the permission it needs.
 * The name is stored for those who may read it and is never part of a text shown to all.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ofSpace } from '../auth/acl.ts';
import { audienceFor } from '../auth/groups.ts';
import { sql } from '../db.ts';

export type AgentState =
  | 'idle'
  | 'reading'
  | 'looking'
  | 'linking'
  | 'planning'
  | 'researching'
  | 'writing'
  | 'amending'
  | 'verifying'
  | 'publishing'
  | 'indexing'
  | 'patrolling'
  | 'filing'
  | 'blogging'
  | 'asking'
  | 'answering'
  | 'replying'
  // The knowledge loop (knowledge/): new material read against what is known, a challenge raised, talked over, settled,
  // an old question gone back to.
  | 'comparing'
  | 'challenging'
  | 'debating'
  | 'settling'
  | 'revisiting';
/** 'proposed': wrote a revision that waits for a person to approve it (compile/proposals.ts). */
export type AgentVerb =
  | 'read'
  | 'looked'
  | 'linked'
  | 'planned'
  | 'wrote'
  | 'amended'
  | 'proposed'
  | 'verified'
  | 'indexed'
  | 'patrolled'
  | 'filed'
  | 'posted'
  | 'asked'
  | 'answered'
  | 'replied'
  | 'commented'
  | 'accepted'
  | 'reconsidered'
  | 'challenged'
  | 'debated'
  | 'settled'
  | 'carried'
  | 'revisited'
  | 'failed';

export interface Subject {
  type: 'article' | 'document' | 'thread';
  /** Unknown while a page or document is still being made. */
  id?: string | null;
  title: string;
  required: string[];
  level: number;
}

interface Seat {
  agentId: string;
  taskId: string;
  /** The agent (editor profile) the task is done as; null for the install's own work. */
  profile: { id: string; version: number } | null;
  subject?: Subject | null;
  state?: AgentState;
  /** The agent it works with now, if any (agents.partner). */
  partner?: string | null;
  lastProgress: number;
}

const seats = new AsyncLocalStorage<Seat>();

export function atSeat<T>(
  agentId: string,
  taskId: string,
  fn: () => Promise<T>,
  profile: { id: string; version: number } | null = null,
): Promise<T> {
  return seats.run({ agentId, taskId, profile, lastProgress: 0 }, fn);
}

const quiet = (p: Promise<unknown>) => void p.catch(() => {});

/**
 * Say what this agent is doing now. `subject` stays as last reported when left out;
 * pass null for work that is about nothing in particular (a patrol round).
 */
export function report(
  state: AgentState,
  opts: {
    subject?: Subject | null;
    progress?: { done: number; total: number } | null;
    /** The agent this work is done with (an editor profile): whose desk the room shows it going to. */
    with?: string | null;
  } = {},
): void {
  const seat = seats.getStore();
  if (!seat) return;
  const changed =
    state !== seat.state ||
    (opts.with !== undefined && opts.with !== (seat.partner ?? null)) ||
    (opts.subject !== undefined &&
      (opts.subject?.title !== seat.subject?.title || opts.subject?.id !== seat.subject?.id));
  // Progress alone is said at most about once a second.
  if (!changed && Date.now() - seat.lastProgress < 900) return;
  seat.lastProgress = Date.now();
  // Whom it works with lasts as long as the state it was said with.
  if (opts.with !== undefined) seat.partner = opts.with;
  else if (state !== seat.state) seat.partner = null;
  seat.state = state;
  if (opts.subject !== undefined) seat.subject = opts.subject;
  const s = seat.subject ?? null;
  quiet(
    sql`
    update agents set state = ${state}, task_id = ${seat.taskId},
                      subject_type = ${s?.type ?? null}, subject_id = ${s?.id ?? null}, subject_title = ${s?.title ?? null},
                      required_audiences = ${s?.required ?? []}, level = ${s?.level ?? 0},
                      progress_done = ${opts.progress?.done ?? null}, progress_total = ${opts.progress?.total ?? null},
                      partner = ${seat.partner ?? null},
                      since = case when ${changed} then now() else since end
    where id = ${seat.agentId}`.then(() => sql`select pg_notify('agents', ${seat.agentId})`),
  );
}

/**
 * One detail of a finished piece of work: what kind, and how many. Kept as data, so that each
 * reader is told in their own language (the words are `office.fact.<name>` in src/i18n).
 * Numbers only: a name never goes into text everyone reads.
 */
export type Fact = [name: FactName, count?: number];
export type FactName =
  | 'ordered'
  | 'segments'
  | 'pictures'
  | 'slides'
  | 'alternate'
  | 'created'
  | 'current'
  | 'archived'
  | 'topics'
  | 'concepts'
  | 'queued'
  | 'requeued'
  | 'refreshed'
  | 'disagreements'
  | 'clear'
  | 'evidence'
  | 'revision'
  | 'filed'
  | 'moved'
  | 'folders'
  | 'trashed'
  | 'claims'
  | 'challenges'
  | 'supports'
  | 'answers';

/** A counted fact, or nothing when there is nothing to count. */
export const counted = (name: FactName, n: unknown): Fact[] =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? [[name, n]] : [];

/**
 * Put a line in the public log: something was finished. What was done in a space is counted for the seat and not
 * logged: the log is the wiki's, short, and nobody who reads it may be told of a space.
 */
export function logDone(verb: AgentVerb, opts: { subject?: Subject | null; facts?: Fact[] } = {}): void {
  const seat = seats.getStore();
  if (!seat) return;
  const s = opts.subject === undefined ? (seat.subject ?? null) : opts.subject;
  const isLogged = !s?.required.some(ofSpace);
  const line = () => sql`
    insert into agent_events (agent_id, profile_id, verb, subject_type, subject_id, subject_title, facts, required_audiences, level)
    values (${seat.agentId}, ${seat.profile?.id ?? null}, ${verb}, ${s?.type ?? null}, ${s?.id ?? null}, ${s?.title ?? null}, ${opts.facts?.length ? sql.json(opts.facts as never) : null}, ${s?.required ?? []}, ${s?.level ?? 0})`;
  quiet(
    (isLogged ? line() : Promise.resolve())
      .then(() =>
        verb === 'failed'
          ? undefined
          : sql`update agents set done_count = case when done_day = current_date then done_count + 1 else 1 end, done_day = current_date where id = ${seat.agentId}`,
      )
      .then(() => sql`select pg_notify('agents', ${seat.agentId})`),
  );
}

/** The task at this seat gave up for good. Says so about whatever it was last working on. */
export function logFailure(): void {
  logDone('failed');
}

/** The agent doing this work, so that what it publishes carries its name. Null outside a seat (the CLI, tests). */
export function currentAgent(): string | null {
  return seats.getStore()?.agentId ?? null;
}

/**
 * The agent (editor profile) this work is done as, and the version of its profile. Null outside
 * a runner and for the install's own work; agents/current.ts then answers with the default agent.
 */
export function currentProfile(): { id: string; version: number } | null {
  return seats.getStore()?.profile ?? outside.getStore() ?? null;
}

/**
 * Work done as an agent where there is no runner (the command line, the demo pipeline, tests):
 * a review meant for one agent is done as that agent (tasks/queue.ts). Nothing is shown in the
 * Office for it: there is no seat to show it at.
 */
const outside = new AsyncLocalStorage<{ id: string; version: number }>();
export function asAgent<T>(profile: { id: string; version: number }, fn: () => Promise<T>): Promise<T> {
  return outside.run(profile, fn);
}

/** The task this work belongs to, for limits counted per task. Null outside a runner. */
export function currentTask(): string | null {
  return seats.getStore()?.taskId ?? null;
}

/** The task at this seat is over, however it ended. */
export async function rest(agentId: string): Promise<void> {
  await sql`
    update agents set state = 'idle', task_id = null, subject_type = null, subject_id = null, subject_title = null,
                      required_audiences = '{}', level = 0, progress_done = null, progress_total = null, since = now()
    where id = ${agentId}`.catch(() => {});
  await sql`select pg_notify('agents', ${agentId})`.catch(() => {});
}

/** Keep the log short: it is a window on what is happening, not a record. */
export async function trimLog(keep = 600): Promise<void> {
  await sql`delete from agent_events where id < (select coalesce(min(id), 0) from (select id from agent_events order by id desc limit ${keep}) t)`.catch(
    () => {},
  );
}

/** The subject a document stands for: its own audience decides who may know it is being worked on. */
export async function documentSubject(documentId: string): Promise<Subject | null> {
  const [d] = await sql<
    { id: string; title: string; audience_id: string; level: number }[]
  >`select id, title, audience_id, level from documents where id = ${documentId}`;
  return d ? { type: 'document', id: d.id, title: d.title, required: [d.audience_id], level: d.level } : null;
}

/**
 * An upload that is not a document yet: it is as closed as the collection it was put in, or, dropped in a security
 * folder, as its groups (drive/security.ts): the source it becomes is read by their members only. One handed in to be
 * worked from and not shown is named to whoever handed it in.
 */
export async function versionSubject(versionId: string): Promise<Subject | null> {
  const [v] = await sql<
    {
      document_id: string | null;
      title: string | null;
      filename: string;
      audience_id: string;
      level: number;
      collection_id: string;
      security: string[] | null;
      original_open: boolean;
      uploaded_by: string | null;
    }[]
  >`
    select v.document_id, v.title, v.filename, coalesce(d.audience_id, c.audience_id) as audience_id, coalesce(d.level, c.level) as level,
           v.collection_id, v.security, v.original_open, v.uploaded_by
    from document_versions v join collections c on c.id = v.collection_id left join documents d on d.id = v.document_id
    where v.id = ${versionId}`;
  if (!v) return null;
  const secured =
    !v.document_id && ((v.security ?? []).length > 0 || !v.original_open)
      ? await audienceFor(sql, v.collection_id, v.security ?? [], v.original_open ? undefined : { by: v.uploaded_by })
      : null;
  return {
    type: 'document',
    id: v.document_id,
    title: v.title ?? v.filename.replace(/\.[^.]+$/, ''),
    required: [secured?.audience ?? v.audience_id],
    level: secured?.level ?? v.level,
  };
}
