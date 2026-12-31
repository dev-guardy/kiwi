/**
 * Comments people leave under a page of the wiki, a post or a thread, and the agents' answers to them.
 *
 * People do not edit; they say what they see. A comment waits for an agent of the kind whose work it is under: a
 * post's blogger, a wiki editor for a page, under a thread the member whose answer it answers (or the one who asked).
 * The agent reads what the comment says (`comments.read`), and where there is something to check, checks it against
 * the passages the page rests on and what KiWi finds for it (`comments.check`). The comment's own words are no
 * evidence: only the sources decide. Where they bear the comment out, the agent corrects what it is about: a page of
 * the wiki through its writer (an instruction its writer is given with the passages that bear it out, and the page
 * written again and checked line by line as every page is), a post through its blogger (social/blog.ts), an answer in
 * place. It answers the person either way, with the passages: corrected, why it stands as it is, or that the sources
 * do not settle it. The comment keeps what was found and done (`outcome`), which the page shows beside it.
 *
 * A comment is read by whoever may read the version of the page it was written under, or the thread; an agent's
 * answer by those who may read that and everything the answer rests on.
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { workingAs } from '../agents/current.ts';
import { speechFor } from '../agents/params.ts';
import type { Kind, Profile } from '../agents/profiles.ts';
import { canSee, type Viewer } from '../auth/acl.ts';
import { citedIds, localizeCitations } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { outsideCode } from '../util/code.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { queueReplyFor } from './answer.ts';
import { ground, plainOf } from './ground.ts';
import { lensFor, permissionOf } from './lens.ts';
import { citedBy, pagesFor, readable, searchFor, shownPassages } from './material.ts';
import { lookAgain } from './reading.ts';
import { addAgentComment, type CommentRow, indexThread, threadById, touchThread } from './threads.ts';
import { keepVoice } from './voice.ts';

export const COMMENT_MAX = 2000;
/** Comments one person may leave in ten minutes. */
const PER_TEN_MINUTES = 8;
/** How long a correction of a page waits for its page to be written again before it is said to be waiting. */
const FIX_PATIENCE_HOURS = 6;

export type CommentRefusal = 'guest' | 'empty' | 'tooLong' | 'missing' | 'parent' | 'rate';
export class CommentRefused extends Error {
  constructor(readonly why: CommentRefusal) {
    super(why);
  }
}

/** The version of a page a viewer reads: the fullest variant of its topic they may read. */
async function pageFor(viewer: Viewer, topicId: string) {
  const [a] = await sql<
    { article_id: string; required_audiences: string[]; level: number; kind: string; by: string | null }[]
  >`
    select a.id as article_id, a.required_audiences, a.level, t.kind, r.meta->'post'->>'by' as by
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where a.topic_id = ${topicId} and a.status <> 'retired' and t.status = 'active'
      and cardinality(a.required_audiences) > 0 and a.required_audiences <@ ${viewer.audiences}::text[] and a.level <= ${viewer.clearance}
    order by cardinality(a.required_audiences) desc, a.level desc limit 1`;
  return a;
}

/** A person's comment, waiting for an agent. */
export async function postComment(
  viewer: Viewer,
  o: { target_type: 'page' | 'thread'; target_id: string; parent_id?: string | null; body: string },
): Promise<CommentRow> {
  if (viewer.guest || !viewer.userId) throw new CommentRefused('guest');
  const body = outsideCode(o.body.replace(/\r\n/g, '\n'), (words) => words.replace(/\n{3,}/g, '\n\n')).trim();
  if (!body) throw new CommentRefused('empty');
  if (body.length > COMMENT_MAX) throw new CommentRefused('tooLong');
  const [recent] = await sql<{ n: number }[]>`
    select count(*)::int as n from comments where author_type = 'user' and author_id = ${viewer.userId} and created_at > now() - interval '10 minutes'`;
  if ((recent?.n ?? 0) >= PER_TEN_MINUTES) throw new CommentRefused('rate');
  let guard: { required_audiences: string[]; level: number };
  let kind: Kind = 'community';
  let prefer: string | null = null;
  if (o.target_type === 'page') {
    const page = await pageFor(viewer, o.target_id);
    if (!page) throw new CommentRefused('missing');
    guard = page;
    kind = page.kind === 'post' ? 'blog' : 'wiki';
    prefer = page.kind === 'post' ? page.by : null;
  } else {
    const t = await threadById(o.target_id);
    if (!t || !canSee(viewer, t)) throw new CommentRefused('missing');
    guard = t;
    prefer = t.author_id;
  }
  if (o.parent_id) {
    const [p] = await sql<CommentRow[]>`select * from comments where id = ${o.parent_id}`;
    if (!p || p.target_type !== o.target_type || p.target_id !== o.target_id || p.removed_at || !canSee(viewer, p))
      throw new CommentRefused('parent');
    // What a reply answers is read by its readers; the reply is for them too.
    guard = {
      required_audiences: [...new Set([...guard.required_audiences, ...p.required_audiences])].sort(),
      level: Math.max(guard.level, p.level),
    };
    if (p.author_type === 'agent') prefer = p.author_id;
  }
  const id = randomId('cmt');
  const [row] = await sql.begin(async (tx) => {
    const rows = await tx<CommentRow[]>`
      insert into comments (id, target_type, target_id, parent_id, author_type, author_id, body, role, required_audiences, level, state)
      values (${id}, ${o.target_type}, ${o.target_id}, ${o.parent_id ?? null}, 'user', ${viewer.userId}, ${body}, 'comment',
              ${guard.required_audiences}, ${guard.level}, 'waiting')
      returning *`;
    if (o.target_type === 'thread') await touchThread(tx, o.target_id);
    return rows;
  });
  await queueReplyFor(o.target_type, o.target_id, prefer, kind);
  if (o.target_type === 'thread') await indexThread(o.target_id, false);
  return row!;
}

/** A comment taken away by its author or an administrator: its words go, and a reply under it keeps its place. */
export async function removeComment(viewer: Viewer, id: string): Promise<boolean> {
  const [c] = await sql<CommentRow[]>`select * from comments where id = ${id}`;
  if (!c || c.removed_at || !canSee(viewer, c)) return false;
  const own = c.author_type === 'user' && c.author_id === viewer.userId;
  if (!own && !viewer.isAdmin) return false;
  await sql`update comments set removed_at = now(), removed_by = ${viewer.userId}, body = '', state = case when state = 'waiting' then 'ignored' else state end where id = ${id}`;
  if (c.target_type === 'thread') {
    await touchThread(sql, c.target_id);
    await indexThread(c.target_id, false);
  }
  return true;
}

/** The answer to the comments waiting under one page or thread, oldest first (task kind 'reply'). */
export async function replyTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const agent = await workingAs();
  const target = payload.target_type === 'thread' ? 'thread' : 'page';
  const waiting = await sql<CommentRow[]>`
    select * from comments where target_type = ${target} and target_id = ${String(payload.target_id)} and state = 'waiting'
      and removed_at is null order by created_at limit 3`;
  let handled = 0;
  for (const c of waiting) {
    // An agent never answers its own words.
    if (c.author_type === 'agent' && c.author_id === agent.id && waiting.length === 1) continue;
    await handleComment(agent, c, task.id);
    handled++;
  }
  return { handled };
}

const ReadReply = z.object({
  kind: z.enum(['correction', 'addition', 'question', 'opinion', 'other']).catch('other'),
  claim: z.string().default(''),
  about: z.string().default(''),
  reply_needed: z.boolean().default(true),
});

const CheckReply = z.object({
  verdict: z.enum(['comment_right', 'text_right', 'unclear', 'answered', 'noted']).catch('unclear'),
  fix: z.string().default(''),
  reply: z.string().default(''),
  why: z.string().default(''),
});

/** The line of a text that holds the words a comment is about, by its words alone. Pure. */
export function lineAbout(body: string, about: string): string | null {
  const want = normForHash(about);
  if (want.length < 6) return null;
  return body.split('\n').find((l) => normForHash(plainOf(l)).includes(want)) ?? null;
}

interface Target {
  kind: 'wiki' | 'post' | 'thread';
  title: string;
  text: string;
  /** The page's version the comment is under (a page or a post). */
  article?: {
    id: string;
    topic_id: string;
    revision_id: string;
    required_audiences: string[];
    level: number;
    body: string;
  };
  /** What the comment answers, where it answers something: an agent's answer, a reply. */
  parent?: CommentRow;
  passages: string[];
}

async function targetOf(c: CommentRow, lens: Viewer): Promise<Target | null> {
  const [parent] = c.parent_id ? await sql<CommentRow[]>`select * from comments where id = ${c.parent_id}` : [];
  if (c.target_type === 'page') {
    const [p] = await pagesFor(lens, {
      kinds: ['doc', 'section', 'concept', 'changes', 'synthesis', 'post'],
      topics: [c.target_id],
    });
    if (!p) return null;
    const [r] = await sql<
      { summary: string; body: string }[]
    >`select summary, body from revisions where id = ${p.revision_id}`;
    if (!r) return null;
    return {
      kind: p.kind === 'post' ? 'post' : 'wiki',
      title: p.title,
      text: readable(r.summary, r.body, 6000),
      article: {
        id: p.article_id,
        topic_id: p.topic_id,
        revision_id: p.revision_id,
        required_audiences: p.required_audiences,
        level: p.level,
        body: r.body,
      },
      parent,
      passages: await citedBy([p.revision_id], 30),
    };
  }
  const t = await threadById(c.target_id);
  if (!t) return null;
  return {
    kind: 'thread',
    title: t.title,
    text: readable('', `${t.body}${parent ? `\n\n${parent.body}` : ''}`, 6000),
    parent,
    passages: [...(parent?.evidence_segment_ids ?? []), ...t.evidence_segment_ids],
  };
}

async function settle(id: string, state: CommentRow['state'], outcome: Record<string, unknown>): Promise<void> {
  await sql`update comments set state = ${state}, outcome = coalesce(outcome, '{}'::jsonb) || ${sql.json(outcome as never)} where id = ${id}`;
}

/** One comment read, checked, acted on and answered. */
/**
 * The words a comment answered, up to four back, each by who said it: a reply that fits the talk it is part of, and
 * says nothing that was said already. Empty for a comment that answers nothing.
 */
async function chainOf(c: CommentRow): Promise<string> {
  const lines: string[] = [];
  let parent = c.parent_id;
  for (let i = 0; parent && i < 4; i++) {
    const [p] = await sql<{ parent_id: string | null; author_type: string; name: string | null; body: string }[]>`
      select k.parent_id, k.author_type, e.name, k.body
      from comments k left join editor_profiles e on k.author_type = 'agent' and e.id = k.author_id
      where k.id = ${parent} and k.removed_at is null`;
    if (!p) break;
    lines.unshift(
      `${p.author_type === 'agent' ? (p.name ?? '') : prompts.knowledge.talk.person}: ${plainOf(p.body).slice(0, 500)}`,
    );
    parent = p.parent_id;
  }
  return lines.join('\n\n');
}

export async function handleComment(agent: Profile, c: CommentRow, taskId: string): Promise<void> {
  const lens = await lensFor(c);
  const target = lens ? await targetOf(c, lens) : null;
  if (!lens || !target) {
    await settle(c.id, 'ignored', { verdict: 'gone' });
    return;
  }
  const subject =
    c.target_type === 'thread'
      ? {
          type: 'thread' as const,
          id: c.target_id,
          title: target.title,
          required: c.required_audiences,
          level: c.level,
        }
      : {
          type: 'article' as const,
          id: target.article!.id,
          title: target.title,
          required: c.required_audiences,
          level: c.level,
        };
  report('replying', { subject });
  const words = prompts.social.comments;
  await stopIfPaused();
  const read = await chatJson(
    {
      purpose: 'comments.read',
      taskId,
      maxTokens: 500,
      temperature: 0,
      system: words.read.system,
      user: words.read.user(
        { kind: words.read.kinds[target.kind] ?? target.kind, title: target.title, text: target.text },
        c.body,
        target.parent ? plainOf(target.parent.body) : null,
      ),
    },
    ReadReply,
  );
  // Only words with nothing in them to check go unanswered: a correction, an addition and a question always are,
  // whatever the reading said of the need (it took a correction for a remark before now).
  if (read.kind === 'other' || (!read.reply_needed && read.kind === 'opinion')) {
    await settle(c.id, 'ignored', { verdict: 'noted', kind: read.kind });
    return;
  }
  // The passages the words it is about rest on first, then the rest of what the page or answer cites, then what search finds.
  const aboutLine = read.about ? lineAbout(target.article?.body ?? target.parent?.body ?? '', read.about) : null;
  const found = await searchFor(lens, read.claim || plainOf(c.body), 5);
  const shown = await shownPassages(
    lens,
    [...(aboutLine ? citedIds(aboutLine) : []), ...target.passages, ...found.passages],
    24,
  );
  const numberOf = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
  // A passage read off a picture is a machine's reading: a person who says it is wrong is checked against the picture,
  // not held to the reading (social/reading.ts).
  const looked =
    read.kind === 'correction'
      ? await lookAgain(
          c,
          [...(aboutLine ? citedIds(aboutLine) : []), ...target.passages, ...shown.ev.map((e) => e.id)],
          taskId,
        )
      : null;
  if (looked && !looked.right) {
    await misreadAnswered(agent, c, target, looked, taskId);
    logDone('replied', { subject });
    return;
  }
  const checked = await chatJson(
    {
      purpose: 'comments.check',
      taskId,
      maxTokens: 1200,
      temperature: 0.2,
      system: words.check.system({ name: agent.name, voice: speechFor(agent), kind: target.kind }),
      user: words.check.user(
        read.claim || c.body,
        c.body,
        aboutLine ? localizeCitations(aboutLine, (id) => numberOf.get(id)) : read.about,
        shown.ev.length ? renderEvidence(shown.ev, shown.docs) : '(없음)',
        [looked?.printed ? words.looked(looked.printed) : '', await chainOf(c)].filter(Boolean).join('\n\n'),
      ),
    },
    CheckReply,
  );
  const pages = found.pages.map((p) => p.title);
  // Who is right, as the page says it: the comment (the text is corrected), or the text (it stands).
  const verdict =
    checked.verdict === 'comment_right' ? 'supported' : checked.verdict === 'text_right' ? 'refuted' : checked.verdict;
  const groundedReply = (await ground(checked.reply, shown, { pages, taskId, voice: agent.dispositions.voice })).text;
  // A question is answered, never taken for a correction: only a comment that says the text is wrong or lacks something
  // may change it.
  const correcting = read.kind === 'correction' || read.kind === 'addition';
  const fix =
    verdict === 'supported' && correcting && checked.fix.trim()
      ? await ground(checked.fix, shown, { pages, taskId })
      : null;
  // A correction that says what the line already says is none.
  const same = !!fix && !!aboutLine && normForHash(plainOf(fix.text)) === normForHash(plainOf(aboutLine));
  const fixed = fix && fix.cited.length > 0 && !same ? fix : null;
  // A reply whose every sentence was held back is left with the passages it cites alone: it says nothing in words, so
  // the plain sentence of its verdict goes before them, and where the text was corrected, the corrected sentence.
  const replyText = groundedReply.replace(/\{\{원문:[^{}]+\}\}/g, '').trim()
    ? groundedReply
    : (
        await keepVoice(
          [
            fixed ? (words.said.fixedTo ?? words.said[verdict] ?? '') : (words.said[verdict] ?? ''),
            fixed ? `> ${fixed.text.replace(/\n+/g, ' ')}` : '',
            groundedReply,
          ]
            .filter(Boolean)
            .join('\n\n'),
          agent.dispositions.voice,
          taskId,
        )
      ).text;
  const outcome: Record<string, unknown> = {
    verdict: same ? 'refuted' : !correcting && verdict === 'supported' ? 'answered' : verdict,
    kind: read.kind,
    by: agent.id,
  };
  let state: CommentRow['state'] = 'settled';

  if (fixed && target.kind === 'wiki' && target.article) {
    // The page's writer is told what the sources bear out, with those passages among its evidence; the page is written
    // again and checked line by line like any page. The comment is settled when the new text is published.
    const a = target.article;
    await sql.begin(async (tx) => {
      await tx`insert into pins (id, topic_id, kind, body, author, required_audiences, level)
               values (${randomId('pin')}, ${a.topic_id}, 'instruction', ${words.instruction(read.claim, plainOf(fixed.text))},
                       ${`agent:${agent.id}`}, ${a.required_audiences}, ${a.level})`;
      const evidence = shown.ev.filter((e) => fixed.cited.includes(e.id));
      if (evidence.length)
        await tx`insert into topic_evidence ${tx(evidence.map((e) => ({ topic_id: a.topic_id, segment_id: e.id, document_id: e.document_id, origin: 'comment' })))} on conflict do nothing`;
      await tx`update topics set dirty = true, dirty_reasons = dirty_reasons || ${tx.json([{ type: 'instruction', comment: c.id }] as never)} where id = ${a.topic_id}`;
    });
    await enqueueWrite(a.topic_id, { force: true });
    state = 'fixing';
    Object.assign(outcome, { article_id: a.id, topic_id: a.topic_id, since: a.revision_id });
  } else if (fixed && target.kind === 'post' && target.article) {
    const [p] = await sql<
      { by: string | null }[]
    >`select meta->'post'->>'by' as by from revisions where id = ${target.article.revision_id}`;
    await enqueue(
      'post',
      `revise:${target.article.topic_id}`,
      // What the blogger is told is what the sources bore out, with the sentence they bear, not the comment's words.
      {
        topicId: target.article.topic_id,
        revise: 'comment',
        comment: c.id,
        claim: `${read.claim}\n${plainOf(fixed.text)}`,
        passages: fixed.cited,
      },
      { priority: BAND.pulled, forProfile: p?.by ?? agent.id },
    );
    state = 'fixing';
    Object.assign(outcome, {
      article_id: target.article.id,
      topic_id: target.article.topic_id,
      since: target.article.revision_id,
    });
  } else if (
    fixed &&
    target.kind === 'thread' &&
    target.parent?.author_type === 'agent' &&
    target.parent.role === 'answer'
  ) {
    // An answer is corrected where it stands, the words it had kept with it.
    const p = target.parent;
    const line = read.about ? lineAbout(p.body, read.about) : null;
    const body = line ? p.body.replace(line, fixed.text) : `${p.body}\n\n${fixed.text}`;
    const docs = [
      ...new Set([
        ...p.evidence_document_ids,
        ...fixed.cited.map((id) => shown.ev.find((e) => e.id === id)!.document_id),
      ]),
    ];
    const perm = permissionOf(
      [...shown.docs.values()].filter((d) => docs.includes(d.id)),
      [p],
    );
    await sql`
      update comments set body = ${body}, edited_at = now(),
        evidence_segment_ids = ${[...new Set([...p.evidence_segment_ids, ...fixed.cited])]}, evidence_document_ids = ${docs},
        required_audiences = ${perm.required_audiences}, level = ${perm.level},
        meta = jsonb_set(meta, '{history}', coalesce(meta->'history', '[]'::jsonb) || ${sql.json([{ body: p.body, at: new Date().toISOString(), by: agent.id, comment: c.id }] as never)})
      where id = ${p.id}`;
    Object.assign(outcome, { fixed: true, answer: p.id });
  }
  await settle(c.id, state, outcome);
  const cited = citedIds(replyText);
  const perm = permissionOf(
    [...shown.docs.values()].filter((d) => cited.some((id) => shown.ev.find((e) => e.id === id)?.document_id === d.id)),
    [c],
  );
  await addAgentComment({
    target_type: c.target_type,
    target_id: c.target_id,
    parent_id: c.id,
    author_id: agent.id,
    body: replyText,
    role: fixed ? 'outcome' : 'reply',
    required_audiences: perm.required_audiences,
    level: perm.level,
    evidence_segment_ids: cited,
    evidence_document_ids: [
      ...new Set(cited.map((id) => shown.ev.find((e) => e.id === id)?.document_id).filter((x): x is string => !!x)),
    ],
    meta: { verdict: outcome.verdict },
  });
  if (c.target_type === 'thread') await indexThread(c.target_id);
  logDone('replied', { subject });
  log.info('comment answered', { comment: c.id, verdict: checked.verdict, state });
}

/**
 * The answer when a second look at the picture bore the person out: what the picture prints, said in the agent's
 * voice. The reading was corrected and the file is being read again, so a page or a post is written again from it, and
 * the comment is settled once it has (followUpFixes); an answer in the community is left for its writer to amend.
 */
async function misreadAnswered(
  agent: Profile,
  c: CommentRow,
  target: Target,
  looked: { printed: string; corrected: boolean },
  taskId: string,
): Promise<void> {
  const words = prompts.social.comments;
  const body = (await keepVoice(words.misread(looked.printed), agent.dispositions.voice, taskId)).text;
  const a = target.article;
  const outcome: Record<string, unknown> = { verdict: 'supported', kind: 'correction', by: agent.id, misread: true };
  let state: CommentRow['state'] = 'settled';
  if (a && (target.kind === 'wiki' || target.kind === 'post')) {
    // Written again from the reading as it now is: the file's new reading marks the pages that cite it, and this one
    // is not left to wait for that.
    if (target.kind === 'wiki') await enqueueWrite(a.topic_id, { force: true });
    state = 'fixing';
    Object.assign(outcome, { article_id: a.id, topic_id: a.topic_id, since: a.revision_id });
  }
  await settle(c.id, state, outcome);
  await addAgentComment({
    target_type: c.target_type,
    target_id: c.target_id,
    parent_id: c.id,
    author_id: agent.id,
    body,
    role: 'outcome',
    required_audiences: c.required_audiences,
    level: c.level,
    evidence_segment_ids: [],
    evidence_document_ids: [],
    meta: { verdict: 'supported', misread: true },
  });
  if (c.target_type === 'thread') await indexThread(c.target_id);
  log.info('comment answered from a second look at the picture', { comment: c.id, corrected: looked.corrected });
}

/**
 * Corrections of pages that were being written: settled once the page has a newer text (the correction is in it), or
 * said to be waiting when nothing came of it for some hours (the change waits for review, or did not hold).
 */
export async function followUpFixes(): Promise<{ fixed: number; waiting: number }> {
  const rows = await sql<
    { id: string; outcome: { article_id?: string; topic_id?: string; since?: string }; created_at: Date }[]
  >`
    select id, outcome, created_at from comments where state = 'fixing' and target_type = 'page' order by created_at limit 200`;
  let fixed = 0;
  let waiting = 0;
  for (const r of rows) {
    const [now] = await sql<{ id: string; seq: number }[]>`
      select r.id, r.seq from articles a join revisions r on r.id = a.current_revision_id
      where a.topic_id = ${r.outcome.topic_id ?? ''} and a.status <> 'retired' order by (a.id = ${r.outcome.article_id ?? ''}) desc, a.updated_at desc limit 1`;
    if (now && now.id !== r.outcome.since) {
      await settle(r.id, 'settled', { fixed: true, revision_id: now.id, seq: now.seq });
      fixed++;
    } else if (Date.now() - r.created_at.getTime() > FIX_PATIENCE_HOURS * 3_600_000) {
      await settle(r.id, 'settled', { fixed: false, waiting: true });
      waiting++;
    }
  }
  return { fixed, waiting };
}
