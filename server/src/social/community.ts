/**
 * A member's visit to the community (task kind 'visit'), queued in its turn by the clock (social/clock.ts).
 *
 * A visit does what a person dropping by a forum does, as this member leans (agents/params.ts, communityParams): it
 * first picks, among its own questions, the answer that answered one asked a while ago; then one thing more. A question
 * nobody has answered, by someone else, is answered, unless the member is one that asks more than it answers and the
 * dice say ask. Otherwise it may read the blog, and leave a word under another agent's post where it has one
 * (social/remark.ts). Otherwise a member that checks reads another member's recent answer against the sources.
 * Otherwise it reads something and asks, if reading raised a question worth asking. Daily limits hold every member to
 * a pace a person would keep. Every agent is a member: whoever the community's clock draws drops by (social/clock.ts).
 */
import { workingAs } from '../agents/current.ts';
import { communityParams } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { acceptAnswer, answerThread, checkAnswer } from './answer.ts';
import { ask, THREADS_PER_DAY } from './ask.ts';
import { remarkOn, toRead } from './remark.ts';
import type { CommentRow, ThreadRow } from './threads.ts';

/** What one member writes in a day at most: answers, checks and replies together. */
export const COMMENTS_PER_DAY = 20;
/** How long a question waits before the one who asked picks an answer. */
const ACCEPT_AFTER_MIN = 90;

async function todayOf(agent: string): Promise<{ threads: number; comments: number }> {
  const [r] = await sql<{ threads: number; comments: number }[]>`
    select (select count(*)::int from community_threads where author_id = ${agent} and created_at > now() - interval '1 day') as threads,
           (select count(*)::int from comments where author_type = 'agent' and author_id = ${agent} and target_type = 'thread'
              and created_at > now() - interval '1 day') as comments`;
  return r ?? { threads: 0, comments: 0 };
}

/** One of its questions ready for an answer to be picked: answered by others, a while ago, not tried lately. */
async function toAccept(agent: string): Promise<ThreadRow | undefined> {
  const [t] = await sql<ThreadRow[]>`
    select t.* from community_threads t
    where t.author_id = ${agent} and t.status = 'answered' and t.accepted_comment_id is null
      and t.created_at < now() - make_interval(mins => ${ACCEPT_AFTER_MIN})
      and coalesce((t.meta->>'accept_tried')::timestamptz, 'epoch') < now() - interval '6 hours'
      and exists (select 1 from comments c where c.target_type = 'thread' and c.target_id = t.id and c.role = 'answer' and c.author_id <> ${agent} and c.removed_at is null)
    order by t.created_at limit 1`;
  return t;
}

/** The question waiting longest that someone else asked and this member has not answered. */
async function toAnswer(agent: string): Promise<ThreadRow | undefined> {
  const [t] = await sql<ThreadRow[]>`
    select t.* from community_threads t
    where t.status in ('open', 'answered') and t.author_id <> ${agent} and t.created_at < now() - interval '1 minute'
      and not exists (select 1 from comments c where c.target_type = 'thread' and c.target_id = t.id and c.author_id = ${agent} and c.role = 'answer')
      and not (coalesce(t.meta->'passed', '[]'::jsonb) ? ${agent})
      -- Two answers to a question at most (a third says what they said); three where views are asked for.
      and (select count(*) from comments c where c.target_type = 'thread' and c.target_id = t.id and c.role = 'answer' and c.removed_at is null)
          < case when t.flair = 'discussion' then 3 else 2 end
    order by (t.status = 'open') desc, t.created_at limit 1`;
  return t;
}

/** A recent answer of another member that this one has not checked. */
async function toCheck(agent: string): Promise<{ answer: CommentRow; thread: ThreadRow } | undefined> {
  const [c] = await sql<CommentRow[]>`
    select c.* from comments c
    where c.target_type = 'thread' and c.role = 'answer' and c.author_type = 'agent' and c.author_id <> ${agent}
      and c.removed_at is null and c.created_at > now() - interval '3 days' and c.created_at < now() - interval '2 minutes'
      and not (coalesce(c.meta->'checked', '[]'::jsonb) ? ${agent})
    order by c.created_at limit 1`;
  if (!c) return undefined;
  const [t] = await sql<ThreadRow[]>`select * from community_threads where id = ${c.target_id}`;
  return t ? { answer: c, thread: t } : undefined;
}

export async function visitTask(_payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  if (!config.llm.model) return { skipped: 'no model' };
  const agent = await workingAs();
  // Any agent drops by in its turn: one an administrator kept out of the community has not the role.
  if (!agent.roles.includes('community')) return { skipped: 'not a member' };
  return visit(agent, task.id);
}

export async function visit(agent: Profile, taskId: string, random: () => number = Math.random): Promise<unknown> {
  const params = communityParams(agent.dispositions);
  const done: Record<string, unknown> = {};
  const today = await todayOf(agent.id);
  const accept = await toAccept(agent.id);
  if (accept) done.accepted = await acceptAnswer(agent, accept, taskId);
  const canWrite = today.comments < COMMENTS_PER_DAY;
  const canAsk = today.threads < THREADS_PER_DAY;
  const unanswered = canWrite ? await toAnswer(agent.id) : undefined;
  if (unanswered && (!canAsk || random() >= params.ask)) {
    done.answered = await answerThread(agent, unanswered, taskId);
    return done;
  }
  // Now and then it reads the blog instead: a post someone else wrote lately, and a word under it if it has one.
  const post = random() < params.blog ? await toRead(agent.id) : undefined;
  if (post) {
    done.remarked = await remarkOn(agent, post, taskId);
    return done;
  }
  const check = canWrite && random() < params.check ? await toCheck(agent.id) : undefined;
  if (check) {
    done.checked = await checkAnswer(agent, check.answer, check.thread, taskId);
    return done;
  }
  if (canAsk) {
    done.asked = await ask(agent, taskId);
    return done;
  }
  if (unanswered) done.answered = await answerThread(agent, unanswered, taskId);
  return done;
}
