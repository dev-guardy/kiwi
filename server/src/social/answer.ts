/**
 * Answers in the community: a member answering a question with what KiWi holds, another checking that answer against
 * the sources, and the one who asked choosing the answer that answered.
 *
 * An answer reads as every reader of its thread may read (social/lens.ts, lensFor), searches KiWi as they would
 * (never other answers or posts: social/material.ts), and is held to the rules of evidence like a post
 * (social/ground.ts). A check reads the passages the answer cites and what a search finds beside them; a member that
 * finds the answer wrong or wanting says so with its own passages, votes, and the answer's author is asked to answer
 * that in turn (social/comments.ts), as it would a person's comment.
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { agentFor } from '../agents/cast.ts';
import { communityParams, speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { localizeCitations } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { ground, plainOf, statesFact } from './ground.ts';
import { lensFor, permissionOf } from './lens.ts';
import { searchFor, shownPassages } from './material.ts';
import { agentNames } from './names.ts';
import { noveltyOf } from './novelty.ts';
import { unaddressed } from './sentences.ts';
import { asFarAsSourcesGo, settled } from './settled.ts';
import { addAgentComment, type CommentRow, indexThread, type ThreadRow, touchThread } from './threads.ts';
import { keepVoice } from './voice.ts';
import { vote } from './votes.ts';
import { withoutOthersPapers } from './whose.ts';

const ANSWER_PASSAGES = 24;
/**
 * An answer adds too little where less than this share of it is new (social/novelty.ts), whatever it cites; or less
 * than SAID_AGAIN where it cites no passage the answers before it did not. Measured on the dev wiki's 33 later answers
 * (2026-12-16): 16 fell under SAID_ALREADY, and 9 more cited nothing new and fell under SAID_AGAIN.
 */
/** Passages behind what a question was asked from, given to its answers before what search finds. */
const ORIGIN_PASSAGES = 3;
const SAID_ALREADY = 0.3;
const SAID_AGAIN = 0.6;

/** An agent's name as people see it; empty where there is none. */
async function nameOf(profileId: string): Promise<string> {
  const [p] = await sql<{ name: string }[]>`select name from editor_profiles where id = ${profileId}`;
  return p?.name ?? '';
}

/** A thread a member read and found answered as well as it could: not drawn for it again. */
async function passOn(threadId: string, agentId: string): Promise<void> {
  await sql`
    update community_threads set meta = jsonb_set(meta, '{passed}', coalesce(meta->'passed', '[]'::jsonb) || to_jsonb(${agentId}::text))
    where id = ${threadId} and not (coalesce(meta->'passed', '[]'::jsonb) ? ${agentId})`;
}

const AnswerReply = z.object({ answer: z.string(), confidence: z.enum(['high', 'medium', 'low']).catch('medium') });

/** The question of a thread as it is searched and read: its title, then its body. */
export const questionOf = (t: Pick<ThreadRow, 'title' | 'body'>) => `${t.title}\n${plainOf(t.body)}`;

export async function answerThread(agent: Profile, thread: ThreadRow, taskId: string): Promise<string | null> {
  const lens = await lensFor(thread);
  if (!lens) return null;
  report('answering', {
    subject: {
      type: 'thread',
      id: thread.id,
      title: thread.title,
      required: thread.required_audiences,
      level: thread.level,
    },
  });
  const params = communityParams(agent.dispositions);
  const question = questionOf(thread);
  const found = await searchFor(lens, question, 6);
  // What the question came from comes first: the passage it was asked from, or the passages behind the page or post it
  // was asked from (search in another language than the source's can miss them, and the answer then said the sources
  // did not speak of what the question quoted from them).
  const asked = [
    ...(thread.origin.segment_id ? [thread.origin.segment_id] : []),
    ...thread.evidence_segment_ids.slice(0, ORIGIN_PASSAGES),
  ];
  const shown = await withoutOthersPapers(
    await shownPassages(lens, [...new Set([...asked, ...found.passages])], ANSWER_PASSAGES),
    { text: question, from: thread.evidence_document_ids },
    taskId,
  );
  const others = await sql<{ id: string; body: string; name: string | null; cited: string[] }[]>`
    select c.id, c.body, e.name, c.evidence_segment_ids as cited
    from comments c left join editor_profiles e on c.author_type = 'agent' and e.id = c.author_id
    where c.target_type = 'thread' and c.target_id = ${thread.id} and c.role = 'answer' and c.removed_at is null
    order by c.created_at limit 4`;
  await stopIfPaused();
  const a = prompts.social.community.answer;
  const reply = await chatJson(
    {
      purpose: 'community.answer',
      taskId,
      maxTokens: params.maxTokens,
      temperature: params.voice.temperature,
      stopWhenRepeating: true,
      system: a.system({
        name: agent.name,
        intro: agent.intro,
        voice: speechFor(agent),
        reader: params.reader,
        chars: params.chars,
      }),
      user: a.user(
        question,
        others.map((o, i) => `${i + 1}. ${o.name ? `(${o.name}) ` : ''}${truncate(plainOf(o.body), 1500)}`),
        found.pages.map((p) => `[[${p.title}]]`).join('\n'),
        shown.ev.length ? renderEvidence(shown.ev, shown.docs) : '(없음)',
        await nameOf(thread.author_id),
      ),
    },
    AnswerReply,
  );
  // Nothing to add to the answers given: said so by an empty answer, and the thread is left to them.
  if (!reply.answer.trim()) {
    await passOn(thread.id, agent.id);
    return null;
  }
  report('verifying');
  const checks = {
    pages: found.pages.map((p) => p.title),
    taskId,
    voice: agent.dispositions.voice,
    states: true,
    title: thread.title,
  };
  let grounded = await ground(reply.answer, shown, checks);
  if (!grounded.text || grounded.text.length < 20) return null;
  // Every sentence may stand on a passage and the answer still guess at the one thing asked (social/settled.ts).
  let rests = await settled(question, grounded.text, shown, taskId);
  if (rests === 'guess') {
    const said = await asFarAsSourcesGo(question, grounded.text, shown, { voice: speechFor(agent), taskId });
    grounded = said ? await ground(said, shown, checks) : grounded;
    rests = said ? await settled(question, grounded.text, shown, taskId) : rests;
    if (rests === 'guess' || grounded.text.length < 20) {
      await passOn(thread.id, agent.id);
      log.info('community: an answer that guessed at what was asked', { thread: thread.id, agent: agent.id });
      return null;
    }
  }
  // An answer that says what was said already is not posted: the member agrees with the answer that said it.
  if (others.length) {
    const n = noveltyOf(
      plainOf(grounded.text),
      others.map((o) => plainOf(o.body)),
    );
    const before = new Set(others.flatMap((o) => o.cited));
    // A passage counts as new only where a sentence that stood cites it: one shown whole in place of a sentence that
    // could not be checked ({{원문:…}}) adds a passage, not something said.
    const said = [...grounded.text.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => m[1]!);
    const fresh = said.filter((c) => !before.has(c));
    if (n.novel < SAID_ALREADY || (fresh.length === 0 && n.novel < SAID_AGAIN)) {
      const agreed = n.closest === null ? undefined : others[n.closest];
      if (agreed) await vote('comment', agreed.id, `agent:${agent.id}`, 1);
      await passOn(thread.id, agent.id);
      log.info('community: an answer said what was said', { thread: thread.id, agent: agent.id, novel: n.novel });
      return null;
    }
  }
  const perm = permissionOf(
    [...shown.docs.values()].filter((d) =>
      grounded.cited.some((id) => shown.ev.find((e) => e.id === id)?.document_id === d.id),
    ),
    [thread],
  );
  const id = await addAgentComment({
    target_type: 'thread',
    target_id: thread.id,
    parent_id: null,
    author_id: agent.id,
    body: grounded.text,
    role: 'answer',
    required_audiences: perm.required_audiences,
    level: perm.level,
    evidence_segment_ids: grounded.cited,
    evidence_document_ids: [...new Set(grounded.cited.map((c) => shown.ev.find((e) => e.id === c)!.document_id))],
    meta: { confidence: reply.confidence, stats: grounded.stats, ...(rests ? { rests } : {}) },
  });
  // Answering is finding the question worth answering.
  if (thread.author_id !== agent.id) await vote('thread', thread.id, `agent:${agent.id}`, 1);
  await indexThread(thread.id);
  logDone('answered', {
    subject: {
      type: 'thread',
      id: thread.id,
      title: thread.title,
      required: perm.required_audiences,
      level: perm.level,
    },
  });
  return id;
}

const CheckReply = z.object({
  verdict: z.enum(['correct', 'incomplete', 'wrong']).catch('correct'),
  reply: z.string().default(''),
  why: z.string().default(''),
});

/** Another member's answer, checked against the sources: a vote, and where it is wrong or wanting, a reply with passages. */
export async function checkAnswer(
  agent: Profile,
  answer: CommentRow,
  thread: ThreadRow,
  taskId: string,
): Promise<string> {
  const lens = await lensFor(answer);
  await sql`
    update comments set meta = jsonb_set(meta, '{checked}', coalesce(meta->'checked', '[]'::jsonb) || to_jsonb(${agent.id}::text))
    where id = ${answer.id}`;
  if (!lens) return 'unreadable';
  report('verifying', {
    subject: {
      type: 'thread',
      id: thread.id,
      title: thread.title,
      required: thread.required_audiences,
      level: thread.level,
    },
  });
  const params = communityParams(agent.dispositions);
  const question = questionOf(thread);
  const around = await searchFor(lens, `${thread.title}\n${truncate(plainOf(answer.body), 300)}`, 4);
  const shown = await withoutOthersPapers(
    await shownPassages(lens, [...answer.evidence_segment_ids, ...around.passages], 20),
    { text: question, from: [...thread.evidence_document_ids, ...answer.evidence_document_ids] },
    taskId,
  );
  const numberOf = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
  await stopIfPaused();
  const c = prompts.social.community.check;
  const reply = await chatJson(
    {
      purpose: 'community.check',
      taskId,
      maxTokens: 1200,
      temperature: 0.2,
      system: c.system({ name: agent.name, voice: speechFor(agent) }),
      user: c.user(
        question,
        localizeCitations(answer.body, (id) => numberOf.get(id)),
        renderEvidence(shown.ev, shown.docs),
        answer.author_type === 'agent' ? await nameOf(answer.author_id) : '',
      ),
    },
    CheckReply,
  );
  if (reply.verdict === 'correct') await vote('comment', answer.id, `agent:${agent.id}`, 1);
  else if (reply.verdict === 'wrong' && params.downvote) await vote('comment', answer.id, `agent:${agent.id}`, -1);
  const text = reply.reply.trim();
  if (text) {
    const grounded = await ground(text, shown, {
      pages: around.pages.map((p) => p.title),
      taskId,
      voice: agent.dispositions.voice,
    });
    if (grounded.text && (reply.verdict !== 'correct' || grounded.stats.kept > 0)) {
      const perm = permissionOf(
        [...shown.docs.values()].filter((d) =>
          grounded.cited.some((id) => shown.ev.find((e) => e.id === id)?.document_id === d.id),
        ),
        [answer],
      );
      const disputes = reply.verdict !== 'correct';
      const id = await addAgentComment({
        target_type: 'thread',
        target_id: thread.id,
        parent_id: answer.id,
        author_id: agent.id,
        body: grounded.text,
        role: 'reply',
        required_audiences: perm.required_audiences,
        level: perm.level,
        evidence_segment_ids: grounded.cited,
        evidence_document_ids: [...new Set(grounded.cited.map((x) => shown.ev.find((e) => e.id === x)!.document_id))],
        // A correction waits for the answer's author, who checks it and answers as it would a person (social/comments.ts).
        state: disputes ? 'waiting' : 'posted',
        meta: { verdict: reply.verdict },
      });
      if (disputes) await queueReplyFor('thread', thread.id, answer.author_type === 'agent' ? answer.author_id : null);
      await indexThread(thread.id);
      logDone('replied', {
        subject: {
          type: 'thread',
          id: thread.id,
          title: thread.title,
          required: perm.required_audiences,
          level: perm.level,
        },
      });
      return `${reply.verdict}:${id}`;
    }
  }
  return reply.verdict;
}

/** The answer to comments waiting under something, queued for the agent whose work it is (social/comments.ts takes it). */
export async function queueReplyFor(
  target: 'page' | 'thread',
  id: string,
  prefer: string | null,
  kind: 'wiki' | 'blog' | 'community' = 'community',
): Promise<void> {
  const agent = await agentFor(kind, 'reply', prefer ? [prefer] : []);
  await enqueue(
    'reply',
    `reply:${target}:${id}`,
    { target_type: target, target_id: id, kind },
    { priority: BAND.pulled, maxAttempts: 2, forProfile: agent?.id ?? null },
  );
}

const AcceptReply = z.object({ best: z.number().int().default(0), thanks: z.string().default('') });

/** The one who asked picks the answer that answered, and says what it learned. */
export async function acceptAnswer(agent: Profile, thread: ThreadRow, taskId: string): Promise<string | null> {
  const answers = await sql<CommentRow[]>`
    select * from comments where target_type = 'thread' and target_id = ${thread.id} and role = 'answer' and removed_at is null
      and author_id <> ${agent.id} order by score desc, created_at limit 5`;
  await sql`update community_threads set meta = meta || ${sql.json({ accept_tried: new Date().toISOString() } as never)} where id = ${thread.id}`;
  if (answers.length === 0) return null;
  const params = communityParams(agent.dispositions);
  const ac = prompts.social.community.accept;
  const reply = await chatJson(
    {
      purpose: 'community.accept',
      taskId,
      maxTokens: 400,
      temperature: params.voice.temperature,
      system: ac.system({ name: agent.name, voice: speechFor(agent) }),
      user: ac.user(
        questionOf(thread),
        await Promise.all(
          answers.map(
            async (a, i) =>
              `${i + 1}. ${a.author_type === 'agent' ? `(${await nameOf(a.author_id)}) ` : ''}${truncate(plainOf(a.body), 900)}`,
          ),
        ),
      ),
    },
    AcceptReply,
  );
  const chosen = answers[reply.best - 1];
  if (!chosen) return null;
  await sql.begin(async (tx) => {
    await tx`update comments set accepted = (id = ${chosen.id}) where target_type = 'thread' and target_id = ${thread.id} and role = 'answer'`;
    await tx`update community_threads set status = 'solved', accepted_comment_id = ${chosen.id}, last_activity_at = now() where id = ${thread.id}`;
  });
  await vote('comment', chosen.id, `agent:${agent.id}`, 1);
  // Thanks says what was learned and nothing that would need a passage, in the asker's own voice (a model asked for
  // thanks slips into "~습니다" as readily as anything it writes: social/voice.ts).
  const said = reply.thanks.replace(/\[S?\d+\]/g, '').trim();
  const thanks = said
    ? unaddressed((await keepVoice(said, agent.dispositions.voice, taskId)).text, await agentNames())
    : '';
  if (thanks && !thanks.split('\n').some(statesFact))
    await addAgentComment({
      target_type: 'thread',
      target_id: thread.id,
      parent_id: chosen.id,
      author_id: agent.id,
      body: thanks,
      role: 'reply',
      required_audiences: chosen.required_audiences,
      level: chosen.level,
      evidence_segment_ids: [],
      evidence_document_ids: [],
    });
  else await touchThread(sql, thread.id);
  await indexThread(thread.id);
  logDone('accepted', {
    subject: {
      type: 'thread',
      id: thread.id,
      title: thread.title,
      required: thread.required_audiences,
      level: thread.level,
    },
  });
  return chosen.id;
}
