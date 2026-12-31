/**
 * The blog: posts the bloggers write in their own voice from what the wiki and the sources hold (task kind 'post').
 *
 * A blogger's turn (social/clock.ts) is one post. It reads as one class of readers (social/lens.ts), is offered what
 * that class may read (pages of the wiki, files, threads the community settled) in the mix its leanings ask for
 * (agents/params.ts, blogParams), and plans one post: a subject the wiki does not tell as a story, in a form of its
 * choosing (a how-to, a checklist, a case, a comparison …). Code holds the plan to what was offered and to what is
 * not told yet (social/told.ts). The post is written from the passages behind what it chose, held to the rules of evidence
 * (social/ground.ts) and published as a page of the kind 'post' in its author's name. A post rests on its passages
 * (topic_evidence, origin 'post'): when one says something else, or a person's comment proves a line wrong, its blogger
 * corrects what that made wrong (social/revise.ts).
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { workingAs } from '../agents/current.ts';
import { blogParams, speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { SHOWN } from '../auth/acl.ts';
import { withoutEmptyHeadings } from '../compile/shape.ts';
import { unspokenUnder } from '../compile/unspoken.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { storeRevision } from '../compile/write/publish.ts';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, writerModel } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { indexArticle } from '../search/indexer.ts';
import { readState, writeState } from '../tasks/state.ts';
import { withoutDashes } from '../util/dashes.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName, truncate } from '../util/text.ts';
import { headingsAnswered } from './asked-headings.ts';
import { headingsInOrder } from './counted.ts';
import { plainEnd } from './ending.ts';
import { dekOf, ground, minutesOf, plainOf } from './ground.ts';
import { withoutIdleSections } from './idle-sections.ts';
import { lensForTurn, permissionOf } from './lens.ts';
import {
  citedBy,
  figuresFor,
  nearestPassages,
  type PageRow,
  pagesFor,
  readable,
  readableDocuments,
  shownPassages,
} from './material.ts';
import { saidStraight, withOpening } from './mend.ts';
import { namedFrom } from './naming.ts';
import { revisePost } from './revise.ts';
import { evenHeadings, withoutSignposts, withoutYes } from './sentences.ts';
import { settled } from './settled.ts';
import { postsFor, type Told, toldBefore, toldPages } from './told.ts';
import { keepVoice } from './voice.ts';
import { papersOfOthers, withoutOthersPapers } from './whose.ts';

/** Posts one blogger publishes in a day at most. */
export const POSTS_PER_DAY = 3;
/** What a blogger is offered to write about, in all. */
const OFFERED = 36;
/** Passages a post is written from, at most. */
const PASSAGES_MAX = 40;
/** Characters of a page a blogger reads to know what it holds. */
const PAGE_CHARS = 1400;

export interface Offer {
  type: 'page' | 'source' | 'thread';
  /** The page's topic, the document, or the thread. */
  id: string;
  title: string;
  line: string;
  page?: PageRow;
  documents: string[];
}

const PlanReply = z.object({
  write: z.boolean(),
  title: z.string().default(''),
  dek: z.string().default(''),
  form: z.string().default(''),
  items: z.array(z.number().int()).default([]),
  outline: z.array(z.string()).default([]),
  hook: z.string().default(''),
  tags: z.array(z.string()).default([]),
  why: z.string().default(''),
});
export type PostPlan = z.infer<typeof PlanReply>;

export interface PlanChoice {
  title: string;
  dek: string;
  form: string;
  items: Offer[];
  outline: string[];
  hook: string;
  tags: string[];
  why: string;
}

/** Words of a title, for telling two titles apart. */
const wordsOf = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2),
  );
/** How much two titles share: the words in common over the words of the shorter. */
export function titleOverlap(a: string, b: string): number {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (x.size === 0 || y.size === 0) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

/** The longest a post's title is; a longer one ends where a word does. */
const TITLE_MAX = 90;
const titleWithin = (title: string): string => {
  if (title.length <= TITLE_MAX) return title;
  const cut = title.lastIndexOf(' ', TITLE_MAX);
  return title.slice(0, cut > 0 ? cut : TITLE_MAX).replace(/[\s,;:—–-]+$/u, '');
};

/** The longest a tag is: one that runs on is a sentence, and cut short it is no word ("regulatory interpretatio"). */
const TAG_MAX = 28;

/** Tags as a post keeps them: short, no hash marks, each once, at most six. Pure. */
export function cleanTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const tag = t.replace(/^#+/, '').replace(/\s+/g, ' ').trim();
    if (tag && tag.length <= TAG_MAX && !out.some((x) => normName(x) === normName(tag))) out.push(tag);
  }
  return out.slice(0, 6);
}

/** A post's title, the line under it and the scene it opens with, as they are kept. Pure. */
const namesIn = (x: { title: string; dek: string; hook: string }) => ({
  title: withoutDashes(titleWithin(x.title.replace(/\s+/g, ' ').trim())),
  dek: withoutDashes(truncate(x.dek.replace(/\s+/g, ' ').trim(), 160)),
  hook: x.hook.trim(),
});

/** Why a title cannot be a post's: none, one a page has, one near enough to a post there is. Pure. */
const unfit = (
  title: string,
  taken: ReadonlySet<string>,
  posts: ReadonlyArray<{ title: string }>,
): string | undefined => {
  if (title.length < 4) return 'unnamed';
  if (taken.has(normName(title))) return 'taken';
  return posts.some((p) => titleOverlap(p.title, title) >= 0.7) ? 'written' : undefined;
};

/**
 * Whether a plan can be written: something to write, a title no page and no post has, nor near enough to a post
 * written already, the items among those offered, and a form the blogger writes in. Pure: the reply, what was offered,
 * the names taken, the posts there are.
 */
export function checkPostPlan(
  reply: PostPlan,
  offered: readonly Offer[],
  taken: ReadonlySet<string>,
  posts: ReadonlyArray<{ title: string }>,
  forms: readonly string[],
): { ok: true; choice: PlanChoice } | { ok: false; why: string } {
  if (!reply.write) return { ok: false, why: 'none' };
  const { title, dek, hook } = namesIn(reply);
  const bad = unfit(title, taken, posts);
  if (bad) return { ok: false, why: bad };
  const items = [...new Set(reply.items)].map((n) => offered[n - 1]).filter((o): o is Offer => !!o);
  if (items.length === 0) return { ok: false, why: 'no items' };
  const form = forms.includes(reply.form) ? reply.form : forms[0]!;
  return {
    ok: true,
    choice: {
      title,
      dek,
      form,
      items: items.slice(0, 4),
      outline: reply.outline
        .map((h) => h.trim())
        .filter(Boolean)
        .slice(0, 8),
      hook,
      tags: cleanTags(reply.tags),
      why: reply.why.trim(),
    },
  };
}

/**
 * Of a list, `n` in the order a blogger leans to: what changed lately first, what has stood longest and is read most
 * first, or the two in turn; with `unread` of them from what is read least. Pure but for the chance in the order of
 * equals.
 */
export function pick<T>(
  list: readonly T[],
  n: number,
  o: { unread: number; order: 'recent' | 'lasting' | 'mixed' },
  at: (x: T) => number,
  reads: (x: T) => number,
  random: () => number = Math.random,
): T[] {
  if (list.length <= n) return [...list];
  const jitter = new Map(list.map((x) => [x, random()]));
  const leastRead = [...list].sort((a, b) => reads(a) - reads(b) || jitter.get(a)! - jitter.get(b)!);
  const recent = [...list].sort((a, b) => at(b) - at(a) || jitter.get(a)! - jitter.get(b)!);
  const lasting = [...list].sort((a, b) => reads(b) - reads(a) || jitter.get(a)! - jitter.get(b)!);
  const out = new Set<T>();
  const fromUnread = Math.round(n * o.unread);
  for (const x of leastRead) {
    if (out.size >= fromUnread) break;
    out.add(x);
  }
  const lists = o.order === 'recent' ? [recent] : o.order === 'lasting' ? [lasting] : [recent, lasting];
  for (let i = 0; out.size < n && i < list.length; i++) for (const l of lists) if (l[i] && out.size < n) out.add(l[i]!);
  // Shown in a mixed order: the position in the list is no hint of what to choose.
  return [...out].sort(() => random() - 0.5);
}

/**
 * What a blogger reading as `lens` is offered: pages, files and settled threads, in its mix, less what the posts have
 * told. A file that is worked from and not shown is offered by its pages alone: under its own name, a post would be
 * about the file.
 */
async function offersFor(
  lens: Parameters<typeof pagesFor>[0],
  reading: ReturnType<typeof blogParams>['reading'],
  posts: readonly Told[],
): Promise<Offer[]> {
  const all = await pagesFor(lens);
  const told = await toldPages(all, posts);
  const pages = all.filter((p) => !told.has(p.topic_id));
  // How much each file is used, through its pages too (document_usage, kept by the patrol over 30 days).
  const docRows = await sql<{ id: string; title: string; issuer: string | null; updated_at: Date; uses: number }[]>`
    select d.id, d.title, d.issuer, d.updated_at, coalesce(u.total, 0)::int as uses
    from documents d left join document_usage u on u.document_id = d.id and u.days = 30
    where d.current_version_id is not null and ${SHOWN} and d.audience_id = any(${lens.audiences}) and d.level <= ${lens.clearance}`;
  const threads = await sql<
    {
      id: string;
      title: string;
      score: number;
      comment_count: number;
      created_at: Date;
      evidence_document_ids: string[];
    }[]
  >`
    select id, title, score, comment_count, created_at, evidence_document_ids from community_threads t
    where status in ('answered', 'solved') and score >= 1 and cardinality(required_audiences) > 0
      and required_audiences <@ ${lens.audiences}::text[] and level <= ${lens.clearance}
      -- One whose best answer is that no source tells is no post: there is nothing to tell.
      and not exists (select 1 from comments c where c.id = t.accepted_comment_id and c.meta->>'rests' = 'unsaid')
    order by score desc, created_at desc limit 40`;
  const pagePicks = pick(
    pages,
    Math.round(OFFERED * 0.66),
    reading,
    (p) => p.updated_at.getTime(),
    (p) => p.views + p.inlinks * 3,
  );
  const docPicks = pick(
    docRows.filter((d) => !told.has(d.id)),
    Math.round(OFFERED * 0.22),
    reading,
    (d) => d.updated_at.getTime(),
    (d) => d.uses,
  );
  const threadPicks = threads.filter((t) => !told.has(t.id)).slice(0, OFFERED - pagePicks.length - docPicks.length);
  const kindName = (p: PageRow) => (p.page_kind ? (prompts.synthesis.kindNames[p.page_kind] ?? p.kind) : p.kind);
  return [
    ...pagePicks.map(
      (p): Offer => ({
        type: 'page',
        id: p.topic_id,
        title: p.title,
        line: truncate(`${kindName(p)} · ${p.summary.replace(/\s+/g, ' ')}`, 170),
        page: p,
        documents: p.documents,
      }),
    ),
    ...docPicks.map(
      (d): Offer => ({
        type: 'source',
        id: d.id,
        title: d.title,
        line: truncate([d.issuer, d.updated_at.toISOString().slice(0, 10)].filter(Boolean).join(' · '), 120),
        documents: [d.id],
      }),
    ),
    ...threadPicks.map(
      (t): Offer => ({
        type: 'thread',
        id: t.id,
        title: t.title,
        line: `▲${t.score} · ${t.comment_count}`,
        documents: t.evidence_document_ids,
      }),
    ),
  ];
}

/** How often a turn may draw its plan. */
const DRAWS = 3;
/** The passages a post needs behind it: with fewer it says one passage over again. */
const LEAST_PASSAGES = 3;

const TURN = (id: string) => `social.turn.${id}`;

/** A blogger's turn, or a post brought up to date (`topicId`). */
export async function postTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  if (!config.llm.model) return { skipped: 'no model' };
  const agent = await workingAs();
  if (typeof payload.topicId === 'string') return revisePost(payload, task, agent);
  // Any agent writes a post in its turn: one an administrator kept from posting has not the role.
  if (!agent.roles.includes('post')) return { skipped: 'not a blogger' };
  const [today] = await sql<{ n: number }[]>`
    select count(*)::int as n from revisions r join articles a on a.id = r.article_id join topics t on t.id = a.topic_id
    where t.kind = 'post' and r.seq = 1 and r.meta->'post'->>'by' = ${agent.id} and r.created_at > now() - interval '1 day'`;
  if ((today?.n ?? 0) >= POSTS_PER_DAY) return { skipped: 'enough today' };
  const turn = ((await readState<{ n: number }>(TURN(agent.id)))?.n ?? -1) + 1;
  await writeState(TURN(agent.id), { n: turn });
  const lens = await lensForTurn(turn);
  if (!lens) return { skipped: 'no readers' };
  report('blogging', { subject: null });
  const params = blogParams(agent.dispositions);
  const posts = await postsFor(lens);
  let offered = await offersFor(lens, params.reading, posts);
  const taken = new Set(
    (await sql<{ name_norm: string }[]>`select name_norm from topics where status = 'active'`).map((r) => r.name_norm),
  );
  // A plan that is about what was told, that nothing bears on, or that has next to nothing behind it is drawn again
  // without what it was drawn around.
  let why = 'too little to read';
  for (let go = 0; go < DRAWS && offered.length >= 3; go++) {
    await stopIfPaused();
    const reply = await planned(agent, offered, posts, task.id);
    if (!reply.write) return { decided: 'none', why: go ? why : 'none' };
    const checked = checkPostPlan(reply, offered, taken, posts, params.forms);
    const choice = checked.ok
      ? await bearingOnTitle(checked.choice, task.id, (title) => !unfit(title, taken, posts))
      : undefined;
    const before = choice && (await toldBefore(choice, posts, task.id));
    const m = choice && !before ? await materialFor(choice, lens, params.figures, task.id) : undefined;
    if (choice && m && m.shown.ev.filter((e) => e.kind !== 'figure').length >= LEAST_PASSAGES) {
      report('writing', { subject: null });
      const written = await writePost(agent, choice, m, task.id, (title) => !unfit(title, taken, posts));
      if (!written) return { decided: 'dropped' };
      log.info('post published', { agent: agent.id, topic: written.topicId, title: choice.title });
      return { decided: 'post', topic: written.topicId, article: written.articleId };
    }
    why = !checked.ok ? checked.why : before ? 'told already' : m ? 'too little behind it' : 'nothing bears on it';
    log.info('blog: a plan not written', { agent: agent.id, title: reply.title, why, before: before?.title });
    const centre = offered[(reply.items[0] ?? 0) - 1];
    offered = offered.filter((o) => o !== centre);
  }
  return { decided: 'none', why };
}

/** A blogger's plan for one post, from what it was offered. */
function planned(agent: Profile, offered: readonly Offer[], posts: readonly Told[], taskId: string): Promise<PostPlan> {
  const params = blogParams(agent.dispositions);
  const p = prompts.social.blog.plan;
  return chatJson(
    {
      purpose: 'blog.plan',
      taskId,
      maxTokens: 900,
      temperature: Math.min(0.9, params.voice.temperature + 0.15),
      system: p.system({
        name: agent.name,
        intro: agent.intro,
        voice: speechFor(agent, 'post'),
        reader: params.reader,
        forms: params.forms,
      }),
      user: p.user(
        offered.map((o, i) => p.offer(i + 1, p.kinds[o.type] ?? o.type, o.title, o.line)),
        posts.slice(0, 40).map((x) => x.title),
        posts
          .filter((x) => x.by === agent.id)
          .slice(0, 8)
          .map((x) => x.title),
      ),
    },
    PlanReply,
  );
}

const FitReply = z.object({
  items: z.array(z.object({ n: z.number().int(), is: z.string().default('') })).default([]),
});
const NamedReply = z.object({ title: z.string(), dek: z.string().default(''), hook: z.string().default('') });
/** How much of a thing to read is shown to weigh it by: its beginning says what it is about. */
const FIT_CHARS = 700;
/** The share of its name's words a title holds for it to name the thing. */
const NAMED = 0.7;

/** The beginning of each thing a post was planned from: a page's words, a file's, a thread's. */
async function beginningsOf(items: readonly Offer[]): Promise<Array<{ title: string; text: string }>> {
  const revisions = items.flatMap((o) => (o.page ? [o.page.revision_id] : []));
  const pages = await sql<{ id: string; summary: string; body: string }[]>`
    select id, summary, body from revisions where id = any(${revisions})`;
  const files = await sql<{ id: string; text: string }[]>`
    select d.id, coalesce((select string_agg(s.text, E'\n' order by s.ordinal) from (
      select text, ordinal from version_segments vs join segments g on g.id = vs.segment_id
      where vs.version_id = d.current_version_id order by ordinal limit 3) s), '') as text
    from documents d where d.id = any(${items.filter((o) => o.type === 'source').map((o) => o.id)})`;
  const threads = await sql<{ id: string; body: string }[]>`
    select id, body from community_threads where id = any(${items.filter((o) => o.type === 'thread').map((o) => o.id)})`;
  return items.map((o) => {
    const page = pages.find((p) => p.id === o.page?.revision_id);
    const text = page
      ? readable(page.summary, page.body, FIT_CHARS)
      : (files.find((f) => f.id === o.id)?.text ?? threads.find((t) => t.id === o.id)?.body ?? o.line);
    return { title: o.title, text: truncate(text.replace(/\s+/g, ' '), FIT_CHARS) };
  });
}

/** What a post is about, as other people's papers are held to it (whose.ts): its title and line, and what these came from. */
const matterOf = (choice: Pick<PlanChoice, 'title' | 'dek'>, items: readonly Offer[]) => ({
  text: `${choice.title}\n${choice.dek}`,
  from: [...new Set(items.flatMap((o) => o.documents))],
});

/**
 * The plan with what bears on its title, and none where nothing does. A plan is drawn from a list of titles, and a small
 * model ties together what has nothing to do with each other: a page on blood pressure in a post about a boiler. With a
 * part of it gone the post is named afresh from what is left, or "Three bridges, three contracts" is written about one of
 * them, and its headings are the writer's to choose. A question that fails leaves the plan as it is.
 */
async function bearingOnTitle(
  choice: PlanChoice,
  taskId: string,
  free: (title: string) => boolean,
): Promise<PlanChoice | undefined> {
  if (choice.items.length < 2) return choice;
  const { fit, again } = prompts.social.blog.plan;
  const beginnings = await beginningsOf(choice.items);
  const reply = await chatJson(
    {
      purpose: 'blog.plan',
      taskId,
      maxTokens: 900,
      temperature: 0,
      system: fit.system,
      user: fit.user(choice.title, choice.dek, beginnings),
    },
    FitReply,
  ).catch((e) => {
    log.warn('blog: a plan not weighed', { error: errorMessage(e) });
    return undefined;
  });
  if (!reply) return choice;
  const beside = new Set(reply.items.filter((i) => /touches/i.test(i.is)).map((i) => i.n));
  // Other people's contracts and minutes settle nothing about what the first of them, the post's centre, is of. A post
  // that compares sets them side by side on purpose.
  const others =
    choice.form === 'compare'
      ? new Set<string>()
      : await papersOfOthers(
          matterOf(choice, choice.items.slice(0, 1)),
          choice.items.flatMap((o) => o.documents),
          taskId,
        );
  const ofOthers = (o: Offer) => o.documents.length > 0 && o.documents.every((d) => others.has(d));
  // What the title itself names is what the post is about, whatever the answer says.
  const stays = choice.items.map(
    (o, i) => !ofOthers(o) && (!beside.has(i + 1) || titleOverlap(o.title, choice.title) >= NAMED),
  );
  const items = choice.items.filter((_, i) => stays[i]);
  if (!items.length) return undefined;
  if (items.length === choice.items.length) return choice;
  const named = namesIn(
    await chatJson(
      {
        purpose: 'blog.plan',
        taskId,
        maxTokens: 400,
        temperature: 0.3,
        system: again.system,
        user: again.user(beginnings.filter((_, i) => stays[i])),
      },
      NamedReply,
    ),
  );
  return free(named.title) ? { ...choice, ...named, items, outline: [], tags: [], why: '' } : undefined;
}

/** The passages behind what a post chose, its pictures, and the pages it may link to. */
async function materialFor(
  choice: Pick<PlanChoice, 'title' | 'dek' | 'outline' | 'hook' | 'items'>,
  lens: Parameters<typeof pagesFor>[0],
  figures: number,
  taskId: string,
) {
  const subject = [choice.title, choice.dek, choice.hook, ...choice.outline].join('\n');
  const pageItems = choice.items.filter((o) => o.type === 'page' && o.page).map((o) => o.page!);
  const docItems = choice.items.filter((o) => o.type === 'source').map((o) => o.id);
  const threadItems = choice.items.filter((o) => o.type === 'thread').map((o) => o.id);
  const fromPages = await citedBy(
    pageItems.map((p) => p.revision_id),
    10,
  );
  const threadEvidence = threadItems.length
    ? ((
        await sql<{ ids: string[] }[]>`
          select coalesce(array_agg(distinct x), '{}') as ids from (
            select unnest(evidence_segment_ids) as x from community_threads where id = any(${threadItems})
            union select unnest(c.evidence_segment_ids) from comments c join community_threads t on t.id = c.target_id
            where c.target_type = 'thread' and t.id = any(${threadItems}) and c.removed_at is null
              and (t.accepted_comment_id is null or c.id = t.accepted_comment_id or c.parent_id = t.accepted_comment_id)
          ) s`
      )[0]?.ids ?? [])
    : [];
  const documents = await readableDocuments(lens, [
    ...new Set([...pageItems.flatMap((p) => p.documents), ...docItems, ...choice.items.flatMap((o) => o.documents)]),
  ]);
  const near = await nearestPassages(subject, documents.slice(0, 8), docItems.length ? 6 : 3);
  const pictures = await figuresFor(subject, documents, figures * 2);
  const shown = await withoutOthersPapers(
    await shownPassages(lens, [...pictures, ...fromPages, ...threadEvidence, ...near], PASSAGES_MAX),
    matterOf(choice, choice.items),
    taskId,
  );
  const pages = await pagesFor(lens, { topics: pageItems.map((p) => p.topic_id) });
  const pageText = await sql<{ article_id: string; summary: string; body: string }[]>`
    select a.id as article_id, r.summary, r.body from articles a join revisions r on r.id = a.current_revision_id
    where a.id = any(${pages.map((p) => p.article_id)})`;
  const textOf = new Map(pageText.map((r) => [r.article_id, readable(r.summary, r.body, PAGE_CHARS)]));
  return {
    shown,
    pages,
    pagesText: pages.map((p) => `[[${p.title}]]\n${textOf.get(p.article_id) ?? p.summary}`).join('\n\n'),
  };
}

const WriteReply = z.object({
  dek: z.string().default(''),
  body: z.string(),
  tags: z.array(z.string()).default([]),
  cover: z.string().nullable().default(null),
});

/** The lines there are for under a post's title: those that tell before those that ask, less one that says the title again. */
const decksOf = (lines: readonly string[], title: string): string[] => {
  const asks = (d: string) => Number(/[?？]\s*$/.test(d));
  return lines
    .map((d) => dekOf(title, withoutYes(withoutDashes(d))))
    .filter(Boolean)
    .sort((a, b) => asks(a) - asks(b));
};

/** The ways a post may set out (the content pack's OPENS), by its form; the first is the form's own, twice as likely. */
const OPENS_BY_FORM: Record<string, readonly string[]> = {
  explainer: ['answer', 'question', 'quote', 'contrast'],
  howto: ['scene', 'answer', 'question'],
  checklist: ['scene', 'answer', 'quote'],
  case: ['scene', 'question', 'contrast'],
  compare: ['contrast', 'answer', 'quote'],
  faq: ['question', 'answer', 'scene'],
  background: ['quote', 'answer', 'contrast'],
};

/** How this post sets out, dealt by its title: the same draft asked for again sets out the same way. Pure. */
export function opensWith(form: string, title: string): string {
  const ways = OPENS_BY_FORM[form] ?? OPENS_BY_FORM.explainer!;
  const n = Number.parseInt(sha256(title).slice(0, 8), 16) % (ways.length + 1);
  return ways[Math.max(0, n - 1)]!;
}

async function writePost(
  agent: Profile,
  choice: PlanChoice,
  m: Awaited<ReturnType<typeof materialFor>>,
  taskId: string,
  free: (title: string) => boolean,
): Promise<{ topicId: string; articleId: string } | null> {
  const params = blogParams(agent.dispositions);
  await stopIfPaused();
  const w = prompts.social.blog.write;
  const reply = await chatJson(
    {
      purpose: 'blog.write',
      taskId,
      maxTokens: params.maxTokens,
      temperature: params.voice.temperature,
      stopWhenRepeating: true,
      system: w.system({
        name: agent.name,
        intro: agent.intro,
        voice: speechFor(agent, 'post'),
        reader: params.reader,
        form: choice.form,
        opens: opensWith(choice.form, choice.title),
        chars: params.chars,
        sections: params.sections,
        figures: params.figures,
      }),
      user: w.user(choice, m.pagesText, renderEvidence(m.shown.ev, m.shown.docs)),
    },
    WriteReply,
  );
  report('verifying', { subject: null });
  const grounded = await ground(reply.body, m.shown, {
    pages: m.pages.map((p) => p.title),
    taskId,
    post: true,
    states: true,
    voice: agent.dispositions.voice,
    title: choice.title,
  });
  // A post that lost most of what it said, or says next to nothing, is not published.
  if (grounded.stats.kept < 3 || grounded.stats.dropped > Math.max(3, grounded.stats.lines * 0.4)) {
    log.info('blog: a draft did not hold', { agent: agent.id, title: choice.title, stats: grounded.stats });
    return null;
  }
  const voice = agent.dispositions.voice;
  const about = await headingsAnswered(
    await withoutIdleSections(plainEnd(evenHeadings(grounded.text)), { ...choice, taskId }),
    { title: choice.title, questions: choice.form === 'faq', taskId },
  );
  const opened = await withOpening(withoutEmptyHeadings(withoutSignposts(headingsInOrder(about), true)), {
    title: choice.title,
    dek: choice.dek,
    voice,
    taskId,
    shown: m.shown,
  });
  const asks = opensWith(choice.form, choice.title) === 'question';
  // The opening may have been written after the rest was held to its voice.
  const straight = withoutYes(await saidStraight(opened, { title: choice.title, asks, taskId }));
  const body = (await keepVoice(straight, voice, taskId)).text;
  // By the title alone: the line under it says the answer, and a model shown that finds it told.
  const rests = await settled(choice.title, body, m.shown, taskId);
  if (rests === 'guess' || rests === 'unsaid') {
    log.info('blog: a post that does not answer its title', { agent: agent.id, title: choice.title, rests });
    return null;
  }
  const coverN = /S?(\d+)/.exec(reply.cover ?? '')?.[1];
  const coverEv = coverN ? m.shown.ev[Number(coverN) - 1] : undefined;
  // The first picture shown in the text: a passage of text shown whole in place of a sentence is no cover.
  const firstFigure =
    [...grounded.text.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)]
      .map((x) => x[1]!)
      .find((id) => m.shown.ev.find((e) => e.id === id)?.kind === 'figure') ?? null;
  const cover = coverEv?.kind === 'figure' && !m.shown.docs.get(coverEv.document_id)?.kept ? coverEv.id : firstFigure;
  const perm = permissionOf([...m.shown.docs.values()], m.pages);
  const topicId = randomId('top');
  const shownIds = m.shown.ev.map((e) => e.id);
  const named = await namedFrom(
    body,
    { title: choice.title, deks: decksOf([reply.dek, choice.dek], choice.title) },
    {
      taskId,
      free,
      // A new question over the post is held to it as the one it was planned under was.
      answered: async (question) => /told|follows/.test((await settled(question, body, m.shown, taskId)) ?? ''),
    },
  );
  const { title, text: dek } = await unspokenUnder(
    named.title,
    (await keepVoice(named.dek, voice, taskId)).text,
    { documents: [...m.shown.docs.keys()] },
    taskId,
  );
  if (!title) {
    log.info('blog: nothing to say without its sources', { agent: agent.id });
    return null;
  }
  await sql.begin(async (tx) => {
    await tx`
      insert into topics (id, kind, name, name_norm, descriptor, page_kind, dirty, dirty_reasons)
      values (${topicId}, 'post', ${title}, ${normName(title)}, ${dek}, ${choice.form}, false, '[]')`;
    if (shownIds.length)
      await tx`insert into topic_evidence ${tx(
        m.shown.ev.map((e) => ({ topic_id: topicId, segment_id: e.id, document_id: e.document_id, origin: 'post' })),
      )} on conflict do nothing`;
  });
  const stored = await storeRevision({
    topic: { id: topicId, kind: 'post', name: title },
    variant: perm,
    title,
    summary: dek,
    body,
    meta: {
      post: {
        by: agent.id,
        form: choice.form,
        tags: cleanTags([...choice.tags, ...reply.tags]),
        cover,
        minutes: minutesOf(plainOf(body)),
        items: choice.items.map((o) => o.id),
        why: choice.why,
      },
    },
    evidenceIds: shownIds,
    documentIds: [...m.shown.docs.keys()],
    inputHash: sha256(JSON.stringify([choice.title, shownIds, agent.id, agent.version])),
    changeKind: 'create',
    note: '',
    author: { type: 'agent', id: null, name: agent.name },
    model: writerModel(),
    stats: { post: grounded.stats },
    status: 'published',
    links: grounded.links.map((target) => ({ target })),
    aliases: [],
  });
  if (!stored) return null;
  await indexArticle(stored.articleId).catch((e) => log.warn('post not indexed', { error: errorMessage(e) }));
  logDone('posted', {
    subject: {
      type: 'article',
      id: stored.articleId,
      title,
      required: perm.required_audiences,
      level: perm.level,
    },
  });
  return { topicId, articleId: stored.articleId };
}
