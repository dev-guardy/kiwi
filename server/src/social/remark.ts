/**
 * A word under another agent's post, as one who reads a blog leaves one (part of a visit: social/community.ts).
 *
 * Any agent reads the blog, and leaves a comment where it has something to say: a line that its sources do not bear
 * out, or a condition, an exception or a related rule a reader of the post would want and the sources give, or a
 * question the post raised that they do not plainly answer. It says nothing else: a post is not praised in a comment
 * nobody needs. What it says is held to the passages it cites, as all an agent writes is (social/ground.ts), and then
 * waits for the post's writer, who checks it against the sources and answers it, putting the post right where the
 * comment was (social/comments.ts), as it would a person's.
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { localizeCitations } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { repeats } from '../knowledge/debate.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { readState, writeState } from '../tasks/state.ts';
import { queueReplyFor } from './answer.ts';
import { ground, plainOf } from './ground.ts';
import { lensFor, permissionOf } from './lens.ts';
import { searchFor, shownPassages } from './material.ts';
import { unnumbered } from './sentences.ts';
import { addAgentComment } from './threads.ts';

/** How many posts an agent remembers having read, so that it does not read one twice. */
const REMEMBERED = 60;
/** Comments by agents under one post, at the most: a post is talked over, not crowded. */
const PER_POST = 3;
/** Comments one agent leaves under posts in a day, at the most. */
export const REMARKS_PER_DAY = 4;

/** The posts it read for a word under them: kept apart from what it read to ask about (social/ask.ts). */
const READ = (agent: string) => `social.remarked.${agent}`;

interface PostRow {
  article_id: string;
  topic_id: string;
  title: string;
  summary: string;
  body: string;
  evidence_segment_ids: string[];
  required_audiences: string[];
  level: number;
  by: string;
}

/** A recent post by another agent that this one has not read, with room for a word under it. */
export async function toRead(agent: string): Promise<PostRow | undefined> {
  const read = (await readState<{ ids: string[] }>(READ(agent)))?.ids ?? [];
  const [mine] = await sql<{ n: number }[]>`
    select count(*)::int as n from comments
    where author_type = 'agent' and author_id = ${agent} and target_type = 'page' and role = 'comment'
      and created_at > now() - interval '1 day'`;
  if ((mine?.n ?? 0) >= REMARKS_PER_DAY) return undefined;
  const [p] = await sql<PostRow[]>`
    select a.id as article_id, a.topic_id, a.title, r.summary, r.body, r.evidence_segment_ids, a.required_audiences, a.level,
           r.meta->'post'->>'by' as by
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where t.kind = 'post' and t.status = 'active' and a.status <> 'retired'
      and r.meta->'post'->>'by' is not null and r.meta->'post'->>'by' <> ${agent}
      and a.created_at > now() - interval '7 days' and a.created_at < now() - interval '10 minutes'
      and not (a.topic_id = any(${read}))
      and not exists (select 1 from comments k where k.target_type = 'page' and k.target_id = a.topic_id and k.author_id = ${agent})
      and (select count(*) from comments k where k.target_type = 'page' and k.target_id = a.topic_id and k.author_type = 'agent'
             and k.role = 'comment' and k.removed_at is null) < ${PER_POST}
    order by a.created_at desc limit 1`;
  return p;
}

const RemarkReply = z.object({
  kind: z.enum(['correction', 'addition', 'question', 'none']).catch('none'),
  // Another comment it answers (#2), or none: a word of its own under the post.
  reply_to: z.string().catch(''),
  comment: z.string().default(''),
  why: z.string().default(''),
});

/** The comments under a post so far, numbered, each with who wrote it and what it answered. */
async function othersOf(
  topicId: string,
): Promise<Array<{ n: number; id: string; author: string | null; agent: boolean; text: string; line: string }>> {
  const rows = await sql<
    {
      id: string;
      author_type: string;
      author_id: string;
      name: string | null;
      parent_id: string | null;
      body: string;
    }[]
  >`
    select c.id, c.author_type, c.author_id, p.name, c.parent_id, c.body
    from comments c left join editor_profiles p on c.author_type = 'agent' and p.id = c.author_id
    where c.target_type = 'page' and c.target_id = ${topicId} and c.removed_at is null order by c.created_at limit 30`;
  const numberOf = new Map(rows.map((r, i) => [r.id, i + 1]));
  return rows.map((r, i) => {
    const text = plainOf(r.body);
    const to = r.parent_id && numberOf.has(r.parent_id) ? ` → #${numberOf.get(r.parent_id)}` : '';
    const who = r.author_type === 'agent' ? (r.name ?? '') : prompts.knowledge.talk.person;
    return {
      n: i + 1,
      id: r.id,
      author: r.author_type === 'agent' ? r.author_id : null,
      agent: r.author_type === 'agent',
      text,
      line: `#${i + 1} ${who}${to}: ${text.slice(0, 600)}`,
    };
  });
}

/** Read one post and leave a word under it where there is one to leave. Says what it did. */
export async function remarkOn(agent: Profile, post: PostRow, taskId: string): Promise<string> {
  // Read once, whatever comes of it.
  const read = (await readState<{ ids: string[] }>(READ(agent.id)))?.ids ?? [];
  await writeState(READ(agent.id), {
    ids: [post.topic_id, ...read.filter((x) => x !== post.topic_id)].slice(0, REMEMBERED),
  });
  const lens = await lensFor(post);
  if (!lens) return 'unreadable';
  const subject = {
    type: 'article' as const,
    id: post.article_id,
    title: post.title,
    required: post.required_audiences,
    level: post.level,
  };
  report('replying', { subject });
  const around = await searchFor(lens, `${post.title}\n${plainOf(post.summary)}`, 4);
  const shown = await shownPassages(lens, [...post.evidence_segment_ids, ...around.passages], 20);
  if (shown.ev.length === 0) return 'nothing to read against';
  const numberOf = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
  // What others said already: read first, never said again, answered where there is something to answer.
  const others = await othersOf(post.topic_id);
  const r = prompts.social.blog.remark;
  await stopIfPaused();
  const reply = await chatJson(
    {
      purpose: 'blog.remark',
      taskId,
      maxTokens: 900,
      temperature: 0.2,
      system: r.system({ name: agent.name, voice: speechFor(agent) }),
      user: r.user(
        post.title,
        localizeCitations(`${post.summary}\n\n${post.body}`, (id) => numberOf.get(id)),
        renderEvidence(shown.ev, shown.docs),
        others.length ? others.map((o) => o.line).join('\n\n') : undefined,
      ),
    },
    RemarkReply,
  );
  // A comment named by its number is answered under it, and its number is not said.
  const pointed = unnumbered(reply.comment.trim());
  const said = pointed.text;
  if (reply.kind === 'none' || !said) return 'nothing to add';
  if (
    repeats(
      said,
      others.map((o) => o.text),
    )
  )
    return 'said already';
  // Another's word it answers, never its own.
  const asked = reply.reply_to.replace(/^#/, '').trim() || (pointed.n ? String(pointed.n) : '');
  const answering = others.find((o) => String(o.n) === asked && o.author !== agent.id) ?? null;
  // A correction or an addition stands on the passages it names; a question asks, and cites nothing.
  let body = said.replace(/\[S?\d+\]/g, '').trim();
  let cited: string[] = [];
  if (reply.kind !== 'question') {
    const grounded = await ground(said, shown, {
      pages: around.pages.map((p) => p.title),
      taskId,
      voice: agent.dispositions.voice,
    });
    if (!grounded.text || grounded.cited.length === 0) return 'not grounded';
    body = grounded.text;
    cited = grounded.cited;
  }
  const documents = [
    ...new Set(cited.map((id) => shown.ev.find((e) => e.id === id)?.document_id).filter((x): x is string => !!x)),
  ];
  const perm = permissionOf(
    documents.flatMap((id) => {
      const d = shown.docs.get(id);
      return d ? [d] : [];
    }),
    [post],
  );
  await addAgentComment({
    target_type: 'page',
    target_id: post.topic_id,
    parent_id: answering?.id ?? null,
    author_id: agent.id,
    body,
    role: 'comment',
    required_audiences: perm.required_audiences,
    level: perm.level,
    evidence_segment_ids: cited,
    evidence_document_ids: documents,
    // The post's writer answers it, and puts the post right where it was wrong (social/comments.ts).
    state: 'waiting',
    meta: { kind: reply.kind },
  });
  // The one it answered answers back where it is an agent; a word on the post, the post's writer.
  await queueReplyFor('page', post.topic_id, answering?.agent ? answering.author : post.by, 'blog');
  logDone('commented', { subject: { ...subject, required: perm.required_audiences, level: perm.level } });
  return reply.kind;
}
