/**
 * An old question gone back to (part of the loop: discover). A question nobody could answer for want of material, an
 * open question in the community or a person's question under a page that the sources could not answer, was found to
 * be answered by material that came in since (knowledge/reconsider.ts). An agent drawn as answering suits it goes back,
 * says that the material is new and could not be checked when the question was asked, and answers from it, held to its
 * passages like any answer. A person who asked is told (knowledge/notify.ts).
 */
import { z } from 'zod';
import { logDone, report, type Subject } from '../agents/activity.ts';
import { workingAs } from '../agents/current.ts';
import { communityParams, speechFor } from '../agents/params.ts';
import { articlePath, postPath, threadPath } from '../api/paths.ts';
import { isKept } from '../auth/acl.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { questionOf } from '../social/answer.ts';
import { ground, plainOf } from '../social/ground.ts';
import { lensFor, permissionOf } from '../social/lens.ts';
import { shownPassages } from '../social/material.ts';
import { addAgentComment, commentById, indexThread, threadById } from '../social/threads.ts';
import { notify } from './notify.ts';

const Revisit = z.object({ answer: z.string().catch('') });

const DAY_MS = 24 * 60 * 60 * 1000;
const daysSince = (d: Date) => Math.max(1, Math.round((Date.now() - d.getTime()) / DAY_MS));

/** Where a comment's page is, and what it is called: a page, a post or a thread. */
async function placeOf(
  targetType: 'page' | 'thread',
  targetId: string,
): Promise<{ title: string; path: string } | null> {
  if (targetType === 'thread') {
    const [t] = await sql<{ title: string; board: string }[]>`
      select t.title, b.slug as board from community_threads t join community_boards b on b.id = t.board_id where t.id = ${targetId}`;
    return t ? { title: t.title, path: threadPath(t.board, targetId, t.title) } : null;
  }
  const [a] = await sql<{ id: string; title: string; kind: string }[]>`
    select a.id, a.title, t.kind from articles a join topics t on t.id = a.topic_id
    where a.topic_id = ${targetId} and a.status <> 'retired' order by a.updated_at desc limit 1`;
  return a ? { title: a.title, path: a.kind === 'post' ? postPath(a.id, a.title) : articlePath(a.id, a.title) } : null;
}

export async function revisitTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const agent = await workingAs();
  const kind = payload.kind === 'comment' ? 'comment' : 'thread';
  const id = String(payload.id);
  const passages = Array.isArray(payload.passages) ? (payload.passages as string[]) : [];
  const [doc] = await sql<
    { title: string; audience_id: string }[]
  >`select title, audience_id from documents where id = ${String(payload.document ?? '')}`;
  // What answers it now may be a source that is not shown: that something came in is said, and not what.
  const material = doc && !isKept(doc.audience_id) ? doc.title : undefined;

  // The question, where it is asked, who may read it and when it was asked.
  let question: string;
  let asked: Date;
  let where: { type: 'page' | 'thread'; id: string; parent: string | null };
  let guard: { required_audiences: string[]; level: number };
  let asker: string | null = null;
  if (kind === 'thread') {
    const t = await threadById(id);
    // Answered meanwhile, or closed: nothing to go back to.
    if (t?.status !== 'open') return { skipped: 'answered' };
    question = questionOf(t);
    asked = t.created_at;
    where = { type: 'thread', id: t.id, parent: null };
    guard = t;
  } else {
    const c = await commentById(id);
    if (!c || c.removed_at || c.author_type !== 'user' || c.outcome?.revisited) return { skipped: 'gone' };
    question = plainOf(c.body);
    asked = c.created_at;
    where = { type: c.target_type, id: c.target_id, parent: c.id };
    guard = c;
    asker = c.author_id;
  }
  const place = await placeOf(where.type, where.id);
  if (!place) return { skipped: 'gone' };
  const subject: Subject = {
    type: where.type === 'thread' ? 'thread' : 'article',
    id: where.type === 'thread' ? where.id : null,
    title: place.title,
    required: guard.required_audiences,
    level: guard.level,
  };
  report('revisiting', { subject });
  const lens = await lensFor(guard);
  if (!lens) return { skipped: 'no readers' };
  const shown = await shownPassages(lens, passages, 8);
  if (shown.ev.length === 0) return { skipped: 'not readable' };
  const days = daysSince(asked);
  const params = communityParams(agent.dispositions);
  const say = prompts.knowledge.revisit;
  await stopIfPaused();
  const out = await chatJson(
    {
      purpose: 'knowledge.revisit',
      taskId: task.id,
      maxTokens: params.maxTokens,
      temperature: params.voice.temperature,
      system: say.system({ name: agent.name, voice: speechFor(agent), days }),
      user: say.user({
        question,
        material: material ?? prompts.evidence.unnamed,
        passages: renderEvidence(shown.ev, shown.docs),
      }),
    },
    Revisit,
  );
  const grounded = await ground(out.answer, shown, {
    pages: [],
    taskId: task.id,
    voice: agent.dispositions.voice,
    states: true,
  });
  if (!grounded.text.trim() || grounded.cited.length === 0) return { skipped: 'did not hold' };
  const docs = [...shown.docs.values()].filter((d) =>
    grounded.cited.some((c) => shown.ev.find((e) => e.id === c)?.document_id === d.id),
  );
  const perm = permissionOf(docs, [guard]);
  const commentId = await addAgentComment({
    target_type: where.type,
    target_id: where.id,
    parent_id: where.parent,
    author_id: agent.id,
    body: grounded.text,
    role: where.type === 'thread' && !where.parent ? 'answer' : 'reply',
    required_audiences: perm.required_audiences,
    level: perm.level,
    evidence_segment_ids: grounded.cited,
    evidence_document_ids: docs.map((d) => d.id),
    meta: { revisit: { days, document: String(payload.document ?? ''), version: String(payload.version ?? '') } },
  });
  if (where.type === 'thread') await indexThread(where.id);
  if (kind === 'comment')
    await sql`update comments set outcome = coalesce(outcome, '{}'::jsonb) || ${sql.json({ revisited: new Date().toISOString(), answer: commentId } as never)}
              where id = ${id}`;
  // The person who asked hears of it, as far as they may read the answer.
  if (asker)
    await notify({
      userId: asker,
      kind: 'evidence_found',
      subjectType: where.type,
      subjectId: where.id,
      title: place.title,
      facts: { path: `${place.path}#${commentId}`, days, ...(material ? { source: material } : {}), by: agent.name },
      guard: perm,
    });
  logDone('revisited', { subject });
  return { answered: commentId, days };
}
