/**
 * Challenges talked over in public: the second half of the loop (challenge, revise).
 *
 * New material bore on a claim (knowledge/reconsider.ts), and a challenge was opened on the content read most that
 * states it. It is talked over in that content's comments, a turn at a time, each turn a task of its own agent:
 *   raise    an agent drawn as doubting suits it says what differs, with the passages, and asks for a check;
 *   respond  another, drawn the same way, looks again: a date of effect not yet come, others the rule covers, a source
 *            of lower authority. It says nothing when it has nothing to add;
 *   settle   the content's writer (a wiki page's: an agent drawn as writing suits it) decides from the sources: correct
 *            it, tell apart what applies now from what applies later, tell apart whom each covers, keep it, or leave it
 *            open. A correction is made as every correction is (a page written again on an instruction, a post brought
 *            up to date, an answer edited in place, the earlier text kept in its history);
 *   carry    the same conclusion is taken to the other pages, posts and answers that state the claim.
 * Three turns at the most (KNOWLEDGE.rounds): then it is settled, or left open as it stands, said to be open. What an
 * agent says is held to the passages it cites (social/ground.ts), and what it says of the past comes from the records
 * (knowledge/history.ts). A word that says the content was corrected is posted once it is (knowledge/upkeep.ts).
 */
import { z } from 'zod';
import { logDone, report, type Subject } from '../agents/activity.ts';
import { workingAs } from '../agents/current.ts';
import { speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import type { Guarded } from '../auth/acl.ts';
import { citedIds, localizeCitations } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { ground, plainOf } from '../social/ground.ts';
import { lensFor, permissionOf } from '../social/lens.ts';
import { type Shown, searchFor, shownPassages } from '../social/material.ts';
import { unnumbered } from '../social/sentences.ts';
import { addAgentComment } from '../social/threads.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { normForHash, truncate } from '../util/text.ts';
import { type Content, readContent } from './content.ts';
import { pastBetween } from './history.ts';
import { KNOWLEDGE } from './params.ts';
import { drawAgent } from './reconsider.ts';

export interface ChallengeRow {
  id: string;
  claim_id: string;
  relation: string;
  new_segment_id: string | null;
  new_document_id: string | null;
  old_segment_id: string | null;
  effective_from: string | null;
  reason: string;
  status: 'open' | 'settled' | 'unresolved' | 'dismissed';
  resolution: string | null;
  resolution_note: string | null;
  turns: number;
  target_type: 'page' | 'thread';
  target_id: string;
  content_type: 'page' | 'post' | 'answer';
  content_id: string;
  opened_by: string | null;
  comment_id: string | null;
  required_audiences: string[];
  level: number;
  meta: ChallengeMeta;
  created_at: Date;
}

/** What waits to be said (knowledge/upkeep.ts posts it when it is so). */
export interface ChallengeMeta {
  /** The closing word, until the content is corrected: posted once its revision is newer than `since`. */
  closing?: {
    by: string;
    body: string;
    evidence: string[];
    documents: string[];
    required: string[];
    level: number;
    since: string | null;
    decision: string;
    /** For the word that a conclusion was carried: how many of each were corrected. */
    counts?: { pages: number; posts: number; answers: number };
  };
  /** The other content the conclusion was carried to, each with the revision it had then. */
  carried?: { by: string; at: string; items: Array<{ type: Content['type']; id: string; since: string | null }> };
  /** The conclusion, as carried to other content. */
  settled?: { fix: string; note: string; passages: string[] };
  /** How many times each agent spoke in the talk, and how many turns in a row had nothing to add. */
  spoke?: Record<string, number>;
  passes?: number;
}

const Raise = z.object({ comment: z.string().catch('') });
const Respond = z.object({
  stance: z.enum(['counter', 'add', 'question', 'concede', 'pass']).catch('pass'),
  reply_to: z.string().catch(''),
  comment: z.string().catch(''),
  // The talk has gathered enough for the sources to settle it.
  settled: z.boolean().catch(false),
});
const Resolve = z.object({
  decision: z.enum(['revise', 'schedule', 'scope', 'keep', 'unresolved']).catch('unresolved'),
  fix: z.string().catch(''),
  reply: z.string().catch(''),
  note: z.string().catch(''),
});
const Carry = z.object({ fix: z.string().catch('') });

export const DECISION_RESOLUTION: Record<string, ChallengeRow['resolution']> = {
  revise: 'revised',
  schedule: 'scheduled',
  scope: 'scoped',
  keep: 'kept',
};

export async function challengeById(id: string): Promise<ChallengeRow | undefined> {
  const [c] = await sql<ChallengeRow[]>`
    select id, claim_id, relation, new_segment_id, new_document_id, old_segment_id, effective_from::text, reason, status,
           resolution, resolution_note, turns, target_type, target_id, content_type, content_id, opened_by, comment_id,
           required_audiences, level, meta, created_at
    from challenges where id = ${id}`;
  return c;
}

/** The task: one turn of a challenge. */
export async function challengeTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  if (payload.step === 'carry') return carryTask(payload, task);
  return challengeTurn(payload, task.id, await workingAs());
}

/** One turn of a challenge, taken by this agent (the task's: challengeTask). */
export async function challengeTurn(
  payload: Record<string, unknown>,
  taskId: string,
  agent: Profile,
): Promise<unknown> {
  const ch = await challengeById(String(payload.challenge));
  if (ch?.status !== 'open') return { skipped: 'closed' };
  const content = await readContent(ch.content_type, ch.content_id);
  const [claim] = await sql<
    { statement: string; status: string }[]
  >`select statement, status from claims where id = ${ch.claim_id}`;
  const [occurrence] = await sql<{ sentence: string }[]>`
    select sentence from claim_occurrences where claim_id = ${ch.claim_id} and content_type = ${ch.content_type} and content_id = ${ch.content_id}
    limit 1`;
  // The content is gone, or no longer says it: nothing to talk over.
  if (!content || !claim || !occurrence) {
    await sql`update challenges set status = 'dismissed', settled_at = now(), updated_at = now() where id = ${ch.id}`;
    return { dismissed: true };
  }
  const lens = await lensFor(ch);
  if (!lens) return { skipped: 'no readers' };
  const subject: Subject = {
    type: content.type === 'answer' ? 'thread' : 'article',
    id: content.type === 'answer' ? content.target.id : content.id,
    title: content.title,
    required: ch.required_audiences,
    level: ch.level,
  };
  const step = String(payload.step);
  const turn = {
    ch,
    agent,
    content,
    claim: claim.statement,
    sentence: occurrence.sentence,
    lens,
    subject,
    taskId,
  };
  if (step === 'raise') return raise(turn);
  if (step === 'respond') return respond(turn, Number(payload.n ?? 1));
  if (step === 'settle') return settleTurn(turn);
  return { skipped: 'step' };
}

interface Turn {
  ch: ChallengeRow;
  agent: Profile;
  content: Content;
  claim: string;
  sentence: string;
  lens: NonNullable<Awaited<ReturnType<typeof lensFor>>>;
  subject: Subject;
  taskId: string;
}

/** What a challenge is read with: the new passage, the one the claim rested on, the edition's date of effect, and what the sentence cites. */
async function materialOf(t: Pick<Turn, 'ch' | 'sentence' | 'lens'>, search?: string): Promise<Shown> {
  const ids = [t.ch.new_segment_id, t.ch.old_segment_id].filter((x): x is string => !!x);
  // A voice in the talk brings what it finds itself besides: other sources on the same matter.
  if (search) ids.push(...(await searchFor(t.lens, search, 4).catch(() => ({ passages: [] as string[] }))).passages);
  if (t.ch.new_document_id) {
    const [addendum] = await sql<{ segment_id: string }[]>`
      select vs.segment_id from documents d join version_segments vs on vs.version_id = d.current_version_id
      join segments s on s.id = vs.segment_id
      where d.id = ${t.ch.new_document_id} and s.kind = 'addendum' order by vs.ordinal desc limit 1`;
    if (addendum) ids.push(addendum.segment_id);
  }
  return shownPassages(t.lens, [...new Set([...ids, ...citedIds(t.sentence)])], 14);
}

/** The sentence as a model reads it: its citations as the numbers of the passages shown. */
const sentenceFor = (sentence: string, shown: Shown) => {
  const no = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
  return plainOf(localizeCitations(sentence, (id) => no.get(id)));
};

/** The comments of a challenge so far, each by its agent's name, as a model reads them. */
/** One word in a challenge's talk: its number in the talk, who said it, what it answered, and how. */
export interface Said {
  n: number;
  id: string;
  /** The agent that said it; null for a person. */
  author: string | null;
  name: string;
  parent: string | null;
  stance: string;
  text: string;
}

/**
 * A challenge's talk so far: the agents' words and those of people who answered under it, numbered in order, each
 * saying which it answered, for the agents to read before they speak.
 */
export async function talkOf(ch: Pick<ChallengeRow, 'id'>): Promise<{ said: Said[]; text: string }> {
  const rows = await sql<
    {
      id: string;
      author_type: string;
      author_id: string;
      name: string | null;
      parent_id: string | null;
      stance: string | null;
      body: string;
    }[]
  >`
    select c.id, c.author_type, c.author_id, p.name, c.parent_id, c.meta->>'stance' as stance, c.body
    from comments c left join editor_profiles p on c.author_type = 'agent' and p.id = c.author_id
    where c.removed_at is null
      and (c.meta->>'challenge' = ${ch.id}
           or c.parent_id in (select x.id from comments x where x.meta->>'challenge' = ${ch.id}))
    order by c.created_at`;
  const words = prompts.knowledge.talk;
  const said: Said[] = rows.map((r, i) => ({
    n: i + 1,
    id: r.id,
    author: r.author_type === 'agent' ? r.author_id : null,
    name: r.author_type === 'agent' ? (r.name ?? '') : words.person,
    parent: r.parent_id,
    stance: r.author_type === 'agent' ? (r.stance ?? '') : 'person',
    text: plainOf(r.body),
  }));
  const numberOf = new Map(said.map((x) => [x.id, x.n]));
  const text = said
    .map((x) => {
      const to = x.parent && numberOf.has(x.parent) ? ` → #${numberOf.get(x.parent)}` : '';
      return `#${x.n} ${x.name}${to} [${words.stance[x.stance] ?? x.stance}]: ${truncate(x.text, 700)}`;
    })
    .join('\n\n');
  return { said, text: text || words.none };
}

/** Whether a word says again what was said: most of its pairs of letters are in an earlier one. Pure. */
export function repeats(text: string, earlier: readonly string[]): boolean {
  const pairs = (t: string) => {
    const s = t.replace(/\[@[a-z0-9_]+\]|\{\{[^}]*\}\}/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
    const out = new Set<string>();
    for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const mine = pairs(text);
  if (mine.size < 8) return false;
  return earlier.some((e) => {
    const theirs = pairs(e);
    let shared = 0;
    for (const p of mine) if (theirs.has(p)) shared++;
    return shared / Math.min(mine.size, Math.max(1, theirs.size)) > 0.72;
  });
}

/** How the challenge was judged, in a line for the agents. */
const judgedLine = (ch: ChallengeRow) =>
  `${prompts.knowledge.relation[ch.relation] ?? ch.relation}${ch.effective_from ? ` · 시행일 ${ch.effective_from}` : ''} · ${ch.reason}`;

/** A comment in the challenge, as its agent says it, readable by those who may read the content and what it cites. */
async function post(
  t: Turn,
  shown: Shown,
  text: string,
  o: { parent: string | null; role: 'comment' | 'reply' | 'outcome'; stance: string; extra?: Record<string, unknown> },
): Promise<string> {
  const cited = citedIds(text);
  const docs = [
    ...new Set(cited.map((id) => shown.ev.find((e) => e.id === id)?.document_id).filter((x): x is string => !!x)),
  ];
  const perm = permissionOf(
    [...shown.docs.values()].filter((d) => docs.includes(d.id)),
    [t.content],
  );
  return addAgentComment({
    target_type: t.ch.target_type,
    target_id: t.ch.target_id,
    parent_id: o.parent,
    author_id: t.agent.id,
    body: text,
    role: o.role,
    required_audiences: perm.required_audiences,
    level: perm.level,
    evidence_segment_ids: cited,
    evidence_document_ids: docs,
    meta: { challenge: t.ch.id, turn: t.ch.turns + 1, stance: o.stance, relation: t.ch.relation, ...(o.extra ?? {}) },
  });
}

/** The next turn, for its agent, after a pause: a talk, not a burst. */
async function next(ch: ChallengeRow, step: 'respond' | 'settle', agent: string | null, round = 0): Promise<void> {
  // Raised, answered back and forth for a few rounds at the most (KNOWLEDGE.rounds), settled.
  await enqueue(
    'challenge',
    `challenge:${ch.id}:${step}${round ? `:${round}` : ''}`,
    { challenge: ch.id, step, ...(round ? { n: round } : {}) },
    {
      priority: BAND.page,
      forProfile: agent,
      delayMs: KNOWLEDGE.turnGapMs,
      maxAttempts: 2,
    },
  );
}

/** Who settles: the content's writer where it still works, else an agent drawn as writing suits it. */
async function settler(t: Pick<Turn, 'content' | 'ch'>): Promise<string | null> {
  if (t.content.author) {
    const [a] = await sql<
      { id: string }[]
    >`select id from editor_profiles where id = ${t.content.author} and status = 'active'`;
    if (a) return a.id;
  }
  return drawAgent('write', [t.ch.opened_by]);
}

async function raise(t: Turn): Promise<unknown> {
  // It goes over to the writer of what it doubts, where the writer is an agent.
  report('challenging', { subject: t.subject, with: t.content.author });
  const shown = await materialOf(t);
  if (shown.ev.length === 0) return dismiss(t.ch, 'no passages');
  const say = prompts.knowledge.raise;
  await stopIfPaused();
  const out = await chatJson(
    {
      purpose: 'knowledge.raise',
      taskId: t.taskId,
      maxTokens: 900,
      temperature: 0.3,
      system: say.system({ name: t.agent.name, voice: speechFor(t.agent) }),
      user: say.user({
        kind: t.content.type,
        title: t.content.title,
        sentence: sentenceFor(t.sentence, shown),
        claim: t.claim,
        judged: judgedLine(t.ch),
        past: await pastBetween(t.agent.id, [t.content.author], {
          type: t.content.type,
          id: t.content.id,
          leaveOut: t.ch.id,
        }),
        passages: renderEvidence(shown.ev, shown.docs),
      }),
    },
    Raise,
  );
  const grounded = await ground(out.comment, shown, { pages: [], taskId: t.taskId, voice: t.agent.dispositions.voice });
  // A doubt that cites nothing it could stand on is not raised.
  if (!grounded.text.trim() || grounded.cited.length === 0) return dismiss(t.ch, 'did not hold');
  const id = await post(t, shown, grounded.text, { parent: null, role: 'comment', stance: 'raise' });
  await sql`update challenges set comment_id = ${id}, turns = turns + 1, opened_by = ${t.agent.id}, updated_at = now() where id = ${t.ch.id}`;
  await sql`update claims set status = 'challenged', status_at = now() where id = ${t.ch.claim_id} and status in ('current', 'reviewing')`;
  logDone('challenged', { subject: t.subject });
  // The writer of what is doubted answers first, where it is an agent; else another, as doubting suits it.
  const first = await nextSpeaker(t, { by: t.agent.id, to: t.content.author, stance: 'raise' }, {});
  await next(t.ch, first ? 'respond' : 'settle', first ?? (await settler(t)), first ? 1 : 0);
  return { raised: id };
}

/** A word in the talk, as its speaker came to it: who said it, to whom, in which stance. */
interface Spoken {
  by: string;
  to: string | null;
  stance: string;
}

/**
 * Who speaks next in a challenge's talk. A doubt, a counter or a question is answered by the one it was put to, while
 * that one may still speak; the writer of what is doubted answers once; else another agent, drawn as doubting suits it,
 * never the one that just spoke and never one that spoke twice already.
 */
async function nextSpeaker(
  t: Pick<Turn, 'ch' | 'content' | 'agent'>,
  last: Spoken | null,
  spoke: Record<string, number>,
): Promise<string | null> {
  const active = async (id: string | null) =>
    !!id &&
    (await sql<{ id: string }[]>`select id from editor_profiles where id = ${id} and status = 'active'`).length > 0;
  // The raise is its raiser's first word.
  const count = (id: string) => (spoke[id] ?? 0) + (id === t.ch.opened_by ? 1 : 0);
  if (
    last?.to &&
    last.to !== last.by &&
    ['counter', 'question', 'raise'].includes(last.stance) &&
    count(last.to) < 2 &&
    (await active(last.to))
  )
    return last.to;
  if (t.content.author && t.content.author !== last?.by && !spoke[t.content.author] && (await active(t.content.author)))
    return t.content.author;
  const done = Object.keys(spoke).filter((id) => count(id) >= 2);
  return drawAgent('review', [last?.by ?? t.agent.id, ...done]);
}

async function respond(t: Turn, round: number): Promise<unknown> {
  const talk = await talkOf(t.ch);
  const lastAgent = [...talk.said].reverse().find((x) => x.author && x.author !== t.agent.id);
  // It sits down with whoever spoke last.
  report('debating', { subject: t.subject, with: lastAgent?.author ?? t.ch.opened_by });
  // What it brings is its own: the challenge's passages, and what it finds on the matter.
  const shown = await materialOf(t, t.claim);
  const say = prompts.knowledge.respond;
  await stopIfPaused();
  const out = await chatJson(
    {
      purpose: 'knowledge.respond',
      taskId: t.taskId,
      maxTokens: 900,
      temperature: 0.35,
      system: say.system({ name: t.agent.name, voice: speechFor(t.agent) }),
      user: say.user({
        kind: t.content.type,
        title: t.content.title,
        sentence: sentenceFor(t.sentence, shown),
        claim: t.claim,
        talk: talk.text,
        past: await pastBetween(
          t.agent.id,
          talk.said.map((x) => x.author),
          { type: t.content.type, id: t.content.id, leaveOut: t.ch.id },
        ),
        passages: renderEvidence(shown.ev, shown.docs),
      }),
    },
    Respond,
  );
  // What it answers: the word it names (by reply_to, or by its number in the words, which no reader sees), never its
  // own; else the raise.
  const pointed = unnumbered(out.comment);
  const asked = out.reply_to.replace(/^#/, '').trim() || (pointed.n ? String(pointed.n) : '');
  const named = talk.said.find((x) => String(x.n) === asked);
  const target = named && named.author !== t.agent.id ? named : talk.said[0];
  let said: string | null = null;
  if (out.stance !== 'pass' && pointed.text && target) {
    const grounded = await ground(pointed.text, shown, {
      pages: [],
      taskId: t.taskId,
      voice: t.agent.dispositions.voice,
    });
    // A word with no source behind it, or one that says again what was said, is not said.
    if (
      grounded.text.trim() &&
      grounded.cited.length > 0 &&
      !repeats(
        grounded.text,
        talk.said.map((x) => x.text),
      )
    )
      said = await post(t, shown, grounded.text, {
        parent: target.id,
        role: 'reply',
        stance: out.stance,
        extra: { round, to: target.author },
      });
  }
  const spoke = { ...(t.ch.meta.spoke ?? {}) };
  if (said) spoke[t.agent.id] = (spoke[t.agent.id] ?? 0) + 1;
  const passes = said ? 0 : (t.ch.meta.passes ?? 0) + 1;
  const meta: ChallengeMeta = { ...t.ch.meta, spoke, passes };
  await sql`update challenges set turns = turns + ${said ? 1 : 0}, meta = ${sql.json(meta as never)}, updated_at = now()
            where id = ${t.ch.id}`;
  if (said) logDone('debated', { subject: t.subject });
  // Settled when the sources settle it, when the rounds are spent, or when two in a row had nothing to add.
  const enough = (!!said && out.settled) || round >= KNOWLEDGE.rounds || passes >= 2;
  const who = enough
    ? null
    : await nextSpeaker(t, said ? { by: t.agent.id, to: target?.author ?? null, stance: out.stance } : null, spoke);
  if (who) await next(t.ch, 'respond', who, round + 1);
  else await next(t.ch, 'settle', await settler(t));
  return { said, stance: out.stance, round };
}

async function settleTurn(t: Turn): Promise<unknown> {
  report('settling', { subject: t.subject });
  const shown = await materialOf(t);
  const say = prompts.knowledge.resolve;
  await stopIfPaused();
  const out = await chatJson(
    {
      purpose: 'knowledge.resolve',
      taskId: t.taskId,
      maxTokens: 1200,
      temperature: 0.2,
      system: say.system({ name: t.agent.name, voice: speechFor(t.agent), kind: t.content.type }),
      user: say.user({
        kind: t.content.type,
        title: t.content.title,
        sentence: sentenceFor(t.sentence, shown),
        claim: t.claim,
        talk: (await talkOf(t.ch)).text,
        past: await pastBetween(t.agent.id, [t.ch.opened_by], {
          type: t.content.type,
          id: t.content.id,
          leaveOut: t.ch.id,
        }),
        passages: renderEvidence(shown.ev, shown.docs),
      }),
    },
    Resolve,
  );
  const note = plainOf(out.note)
    .replace(/\[S\d+\]/g, '')
    .trim()
    .slice(0, 300);
  const changing = out.decision === 'revise' || out.decision === 'schedule' || out.decision === 'scope';
  const fix = changing ? await ground(out.fix, shown, { pages: [], taskId: t.taskId }) : null;
  // A change the sources do not bear out, or one that says what the sentence says already, is no change: left open.
  const same = !!fix && normForHash(plainOf(fix.text)) === normForHash(sentenceFor(t.sentence, shown));
  const decision = changing && (!fix || fix.cited.length === 0 || same) ? 'unresolved' : out.decision;
  const reply = await ground(out.reply, shown, { pages: [], taskId: t.taskId, voice: t.agent.dispositions.voice });
  // Words that lost every sentence to the rules of evidence give way to the plain sentence of what was done, with the
  // corrected sentence, its sources marked, where there is one.
  const done = decision === 'keep' ? 'refuted' : decision === 'unresolved' ? 'unclear' : 'supported';
  const replyText = reply.text.trim()
    ? reply.text
    : [
        prompts.social.comments.said[done] ?? '',
        fix && decision !== 'unresolved' && fix.cited.length ? prompts.knowledge.nowReads(fix.text) : '',
      ]
        .filter(Boolean)
        .join('\n\n');
  const resolution = DECISION_RESOLUTION[decision] ?? null;
  const status = decision === 'unresolved' ? 'unresolved' : 'settled';

  if (decision === 'keep') {
    await sql`update claims set status = 'current', status_note = ${note || null}, checked_at = now(), status_at = now() where id = ${t.ch.claim_id}`;
  } else if (decision === 'unresolved') {
    await sql`update claims set status = 'challenged', status_note = ${note || null}, status_at = now() where id = ${t.ch.claim_id}`;
  } else if (decision === 'schedule' && t.ch.effective_from) {
    // What applies now still does, until the day before the change.
    await sql`update claims set status = 'current', valid_until = (${t.ch.effective_from}::date - 1), status_note = ${note || null},
              status_at = now() where id = ${t.ch.claim_id}`;
  }
  const since = t.content.revision_id;
  let applied = false;
  if (fix && changing && decision !== 'unresolved') {
    applied = await correct(t.content, t.sentence, fix, shown, {
      agent: t.agent,
      claim: t.claim,
      note,
      from: t.ch,
      challenge: t.ch.id,
    });
  }
  const meta: ChallengeMeta = { ...t.ch.meta };
  const closing = {
    by: t.agent.id,
    body: replyText,
    evidence: citedIds(replyText),
    documents: [
      ...new Set(
        citedIds(replyText)
          .map((id) => shown.ev.find((e) => e.id === id)?.document_id)
          .filter((x): x is string => !!x),
      ),
    ],
    required: t.content.required_audiences,
    level: t.content.level,
    since: applied && t.content.type !== 'answer' ? since : null,
    decision,
  };
  if (applied) {
    meta.settled = { fix: plainOf(fix!.text), note, passages: fix!.cited };
    // An answer is put right at once: what it states now is read again at once.
    if (t.content.type === 'answer') {
      await sql`update claims set status = 'current', status_at = now() where id = ${t.ch.claim_id} and status in ('conflicting', 'challenged')`;
      await enqueue(
        'claims',
        `claims:${t.content.id}`,
        { type: 'answer', id: t.content.id },
        { priority: BAND.page, maxAttempts: 2 },
      );
    }
    // Said once the content reads so (knowledge/upkeep.ts): an answer is edited at once, a page and a post are written again.
    if (closing.since) meta.closing = closing;
  }
  await sql`
    update challenges set status = ${status}, resolution = ${resolution}, resolution_note = ${note || null}, turns = turns + 1,
      meta = ${sql.json(meta as never)}, settled_at = now(), updated_at = now()
    where id = ${t.ch.id}`;
  if (!meta.closing) await postClosing(t.ch, closing);
  // The same conclusion for the other content that states the claim, by the agent that reached it.
  if (applied)
    await enqueue(
      'challenge',
      `challenge:${t.ch.id}:carry`,
      { challenge: t.ch.id, step: 'carry' },
      {
        priority: BAND.page,
        forProfile: t.agent.id,
        delayMs: KNOWLEDGE.turnGapMs,
        maxAttempts: 2,
      },
    );
  logDone('settled', { subject: t.subject });
  log.info('challenge settled', { challenge: t.ch.id, decision, applied });
  return { decision, applied };
}

/** The closing word of a challenge, under the comment that raised it. */
export async function postClosing(
  ch: Pick<ChallengeRow, 'id' | 'target_type' | 'target_id' | 'comment_id' | 'relation' | 'turns'>,
  c: NonNullable<ChallengeMeta['closing']>,
): Promise<void> {
  const [docs] = await sql<{ audiences: string[]; level: number }[]>`
    select coalesce(array_agg(distinct readers_of(audience_id)), '{}') as audiences, coalesce(max(level), 0) as level from documents where id = any(${c.documents})`;
  await addAgentComment({
    target_type: ch.target_type,
    target_id: ch.target_id,
    parent_id: ch.comment_id,
    author_id: c.by,
    body: c.body,
    role: 'outcome',
    required_audiences: [...new Set([...c.required, ...(docs?.audiences ?? [])])],
    level: Math.max(c.level, docs?.level ?? 0),
    evidence_segment_ids: c.evidence,
    evidence_document_ids: c.documents,
    meta: {
      challenge: ch.id,
      stance: c.decision === 'carried' ? 'carried' : 'settle',
      decision: c.decision,
      relation: ch.relation,
      ...(c.counts ? { counts: c.counts } : {}),
    },
  });
}

async function dismiss(ch: ChallengeRow, why: string): Promise<unknown> {
  await sql`update challenges set status = 'dismissed', resolution_note = ${why}, settled_at = now(), updated_at = now() where id = ${ch.id}`;
  await sql`update claims set status = 'current', status_at = now() where id = ${ch.claim_id} and status in ('challenged', 'reviewing')`;
  return { dismissed: why };
}

/** Whether everyone who may read `content` may read what the readers of `from` read: its audiences among the content's, its level no higher. */
const toldTo = (from: Guarded, content: Guarded): boolean =>
  from.level <= content.level && from.required_audiences.every((a) => content.required_audiences.includes(a));

/**
 * Correct a piece of content where it states the claim, as every correction is made: a wiki page written again on an
 * instruction with the passages among its evidence, a post brought up to date by its blogger, an answer edited in
 * place with its earlier words kept. True when the correction is made or queued.
 *
 * `note` is what the model concluded, in words of its own, and `fix` the sentence it wrote; both were drawn from what
 * the readers of `from` read (the challenge, or this content). Where those are fewer than the content's readers, the
 * correction carries the conclusion and the sentence only where its readers become those who may read them (a page's
 * instruction, an answer's words); a post keeps its readers, and its blogger is told the claim alone, to put right from
 * the sources the post's readers read.
 */
export async function correct(
  content: Content,
  sentence: string,
  fix: { text: string; cited: string[] },
  shown: Shown,
  o: { agent: Profile; claim: string; note: string; from: Guarded; challenge: string },
): Promise<boolean> {
  const told = toldTo(o.from, content);
  if (content.type === 'page' && content.topic_id) {
    const evidence = shown.ev.filter((e) => fix.cited.includes(e.id));
    // The instruction is read by those who may read the page and what it was drawn from.
    const readers = told
      ? { required_audiences: content.required_audiences, level: content.level }
      : permissionOf([...shown.docs.values()], [content, o.from]);
    const instruction = prompts.knowledge.instruction(o.claim, plainOf(fix.text), o.note);
    await sql.begin(async (tx) => {
      await tx`insert into pins (id, topic_id, kind, body, author, required_audiences, level)
               values (${randomId('pin')}, ${content.topic_id}, 'instruction', ${instruction}, ${`agent:${o.agent.id}`},
                       ${readers.required_audiences}, ${readers.level})`;
      if (evidence.length)
        await tx`insert into topic_evidence ${tx(evidence.map((e) => ({ topic_id: content.topic_id!, segment_id: e.id, document_id: e.document_id, origin: 'comment' })))} on conflict do nothing`;
      await tx`update topics set dirty = true, dirty_reasons = dirty_reasons || ${tx.json([{ type: 'instruction', challenge: o.challenge }] as never)}
               where id = ${content.topic_id}`;
    });
    await enqueueWrite(content.topic_id, { force: true });
    return true;
  }
  if (content.type === 'post' && content.topic_id) {
    await enqueue(
      'post',
      `revise:${content.topic_id}`,
      {
        topicId: content.topic_id,
        revise: 'comment',
        claim: told ? `${o.claim}\n${o.note}\n${plainOf(fix.text)}` : o.claim,
        passages: fix.cited,
      },
      { priority: BAND.pulled, forProfile: content.author ?? o.agent.id },
    );
    return true;
  }
  if (content.type === 'answer') {
    const [c] = await sql<{ body: string; evidence_segment_ids: string[]; evidence_document_ids: string[] }[]>`
      select body, evidence_segment_ids, evidence_document_ids from comments where id = ${content.id}`;
    if (!c) return false;
    const line = c.body.split('\n').find((l) => normForHash(l) === normForHash(sentence)) ?? null;
    const body = line ? c.body.replace(line, fix.text) : `${c.body}\n\n${fix.text}`;
    const docs = [
      ...new Set([
        ...c.evidence_document_ids,
        ...fix.cited.map((id) => shown.ev.find((e) => e.id === id)!.document_id),
      ]),
    ];
    const perm = permissionOf(
      [...shown.docs.values()].filter((d) => docs.includes(d.id)),
      [content],
    );
    await sql`
      update comments set body = ${body}, edited_at = now(),
        evidence_segment_ids = ${[...new Set([...c.evidence_segment_ids, ...fix.cited])]}, evidence_document_ids = ${docs},
        required_audiences = ${perm.required_audiences}, level = ${perm.level},
        meta = jsonb_set(meta, '{history}', coalesce(meta->'history', '[]'::jsonb) || ${sql.json([{ body: c.body, at: new Date().toISOString(), by: o.agent.id, challenge: o.challenge }] as never)})
      where id = ${content.id}`;
    // Read again for its claims at the next round (knowledge/upkeep.ts): its words changed.
    await sql`delete from claim_reads where content_type = 'answer' and content_id = ${content.id}`;
    return true;
  }
  return false;
}

/**
 * The conclusion of a settled challenge taken to the other content that states the claim, read most first: each
 * sentence put to the same conclusion where the sources bear it out. Done by the agent that settled it.
 */
export async function carryTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const ch = await challengeById(String(payload.challenge));
  if (ch?.status !== 'settled' || !ch.meta.settled) return { skipped: 'not settled' };
  const agent = await workingAs();
  const places = await sql<{ content_type: Content['type']; content_id: string; sentence: string }[]>`
    select distinct on (content_type, content_id) content_type, content_id, sentence from claim_occurrences
    where claim_id = ${ch.claim_id} and not (content_type = ${ch.content_type} and content_id = ${ch.content_id})`;
  const contents = (
    await Promise.all(places.map(async (p) => ({ p, c: await readContent(p.content_type, p.content_id) })))
  )
    .filter((x): x is { p: (typeof places)[number]; c: Content } => !!x.c)
    .sort((a, b) => b.c.weight - a.c.weight)
    .slice(0, KNOWLEDGE.carryMost);
  const [claim] = await sql<{ statement: string }[]>`select statement from claims where id = ${ch.claim_id}`;
  const items: NonNullable<ChallengeMeta['carried']>['items'] = [];
  for (const { p, c } of contents) {
    const lens = await lensFor(c);
    if (!lens) continue;
    // The conclusion was drawn from what the challenge's readers may read. It is told here only where everyone who reads
    // this content is one of them; elsewhere the sentence is put right from the sources this content's readers read.
    const told = toldTo(ch, c);
    const settled = told ? ch.meta.settled : { note: '', fix: '' };
    report('amending', {
      subject: {
        type: c.type === 'answer' ? 'thread' : 'article',
        id: c.type === 'answer' ? c.target.id : c.id,
        title: c.title,
        required: c.required_audiences,
        level: c.level,
      },
    });
    const shown = await shownPassages(lens, [...ch.meta.settled.passages, ...citedIds(p.sentence)], 10);
    if (shown.ev.length === 0) continue;
    const say = prompts.knowledge.carry;
    await stopIfPaused();
    const out = await chatJson(
      {
        purpose: 'knowledge.carry',
        taskId: task.id,
        maxTokens: 700,
        temperature: 0.2,
        system: say.system({ name: agent.name, voice: speechFor(agent), kind: c.type }),
        user: say.user({
          kind: c.type,
          title: c.title,
          sentence: sentenceFor(p.sentence, shown),
          claim: claim?.statement ?? '',
          settled: told ? `${settled.note}\n${settled.fix}` : '',
          passages: renderEvidence(shown.ev, shown.docs),
        }),
      },
      Carry,
    );
    if (!out.fix.trim()) continue;
    const fix = await ground(out.fix, shown, { pages: [], taskId: task.id });
    if (fix.cited.length === 0 || normForHash(plainOf(fix.text)) === normForHash(sentenceFor(p.sentence, shown)))
      continue;
    const done = await correct(c, p.sentence, fix, shown, {
      agent,
      claim: claim?.statement ?? '',
      note: settled.note,
      // The sentence was put right from what this content's readers read.
      from: c,
      challenge: ch.id,
    });
    if (done) items.push({ type: c.type, id: c.id, since: c.revision_id });
  }
  if (items.length) {
    const meta: ChallengeMeta = { ...ch.meta, carried: { by: agent.id, at: new Date().toISOString(), items } };
    await sql`update challenges set meta = ${sql.json(meta as never)}, updated_at = now() where id = ${ch.id}`;
    logDone('carried', {
      subject: {
        type: 'article',
        id: null,
        title: claim?.statement ?? '',
        required: ch.required_audiences,
        level: ch.level,
      },
      facts: [['revision', items.length]],
    });
  }
  return { carried: items.length };
}
