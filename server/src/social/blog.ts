/**
 * The blog: posts the bloggers write in their own voice from what the wiki and the sources hold (task kind 'post').
 *
 * A blogger's turn (social/clock.ts) is one post. It reads as one class of readers (social/lens.ts), is offered what
 * that class may read (pages of the wiki, files, threads the community settled) in the mix its leanings ask for
 * (agents/params.ts, blogParams), and plans one post: a subject the wiki does not tell as a story, in a form of its
 * choosing (a how-to, a checklist, a case, a comparison …). Code holds the plan to what was offered and to what is
 * not written yet. The post is written from the passages behind what it chose, held to the rules of evidence
 * (social/ground.ts) and published as a page of the kind 'post' in its author's name. A post rests on its passages
 * (topic_evidence, origin 'post'): when one is amended, its blogger brings the post up to date (revisePost), with a
 * line saying what changed; when a person's comment proves a line wrong, it corrects that line (social/comments.ts).
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { workingAs } from '../agents/current.ts';
import { blogParams, speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { SHOWN } from '../auth/acl.ts';
import { citedIds, citingNow } from '../compile/markup.ts';
import { unspokenUnder } from '../compile/unspoken.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { storeRevision } from '../compile/write/publish.ts';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { passagesNow } from '../ingest/successors.ts';
import { chatJson, writerModel } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { indexArticle } from '../search/indexer.ts';
import { readState, writeState } from '../tasks/state.ts';
import { localDay } from '../util/day.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash, normName, truncate } from '../util/text.ts';
import { dekOf, ground, plainOf } from './ground.ts';
import { lensFor, lensForTurn, permissionOf } from './lens.ts';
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

/** Tags as a post keeps them: short, no hash marks, each once, at most six. Pure. */
export function cleanTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const tag = t.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (tag && !out.some((x) => normName(x) === normName(tag))) out.push(tag);
  }
  return out.slice(0, 6);
}

/**
 * Whether a plan can be written: something to write, a title no page and no post has, nor near enough to a post
 * written already, the items among those offered, a form the blogger writes in, and not the same subject at the centre
 * as its own last posts. Pure: the reply, what was offered, the names taken, the titles of posts, its own last items.
 */
export function checkPostPlan(
  reply: PostPlan,
  offered: readonly Offer[],
  taken: ReadonlySet<string>,
  posts: readonly string[],
  forms: readonly string[],
  mineCentred: ReadonlySet<string>,
): { ok: true; choice: PlanChoice } | { ok: false; why: string } {
  if (!reply.write) return { ok: false, why: 'none' };
  const title = reply.title.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (title.length < 4) return { ok: false, why: 'unnamed' };
  if (taken.has(normName(title))) return { ok: false, why: 'taken' };
  if (posts.some((p) => titleOverlap(p, title) >= 0.7)) return { ok: false, why: 'written' };
  const items = [...new Set(reply.items)].map((n) => offered[n - 1]).filter((o): o is Offer => !!o);
  if (items.length === 0) return { ok: false, why: 'no items' };
  if (mineCentred.has(items[0]!.id)) return { ok: false, why: 'again' };
  const form = forms.includes(reply.form) ? reply.form : forms[0]!;
  return {
    ok: true,
    choice: {
      title,
      dek: reply.dek.replace(/\s+/g, ' ').trim().slice(0, 120),
      form,
      items: items.slice(0, 4),
      outline: reply.outline
        .map((h) => h.trim())
        .filter(Boolean)
        .slice(0, 8),
      hook: reply.hook.trim(),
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
 * What a blogger reading as `lens` is offered: pages, files and settled threads, in its mix. A file that is worked from
 * and not shown is offered by its pages alone: under its own name, a post would be about the file.
 */
async function offersFor(
  lens: Parameters<typeof pagesFor>[0],
  reading: ReturnType<typeof blogParams>['reading'],
): Promise<Offer[]> {
  const pages = await pagesFor(lens);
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
    select id, title, score, comment_count, created_at, evidence_document_ids from community_threads
    where status in ('answered', 'solved') and score >= 1 and cardinality(required_audiences) > 0
      and required_audiences <@ ${lens.audiences}::text[] and level <= ${lens.clearance}
    order by score desc, created_at desc limit 40`;
  const pagePicks = pick(
    pages,
    Math.round(OFFERED * 0.66),
    reading,
    (p) => p.updated_at.getTime(),
    (p) => p.views + p.inlinks * 3,
  );
  const docPicks = pick(
    docRows,
    Math.round(OFFERED * 0.22),
    reading,
    (d) => d.updated_at.getTime(),
    (d) => d.uses,
  );
  const threadPicks = threads.slice(0, OFFERED - pagePicks.length - docPicks.length);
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

/** The posts written so far: every post's title, and what this blogger's last posts centred on. */
async function postsSoFar(by: string): Promise<{ titles: string[]; mine: string[]; centred: Set<string> }> {
  const rows = await sql<{ title: string; by: string | null; items: string[] | null }[]>`
    select a.title, r.meta->'post'->>'by' as by, array(select jsonb_array_elements_text(coalesce(r.meta->'post'->'items', '[]'))) as items
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where t.kind = 'post' and t.status = 'active' and a.status <> 'retired'
    order by a.created_at desc limit 80`;
  const mine = rows.filter((r) => r.by === by);
  return {
    titles: rows.map((r) => r.title),
    mine: mine.slice(0, 8).map((r) => r.title),
    centred: new Set(mine.slice(0, 5).flatMap((r) => (r.items?.[0] ? [r.items[0]] : []))),
  };
}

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
  const offered = await offersFor(lens, params.reading);
  if (offered.length < 3) return { skipped: 'too little to read' };
  const so = await postsSoFar(agent.id);
  const taken = new Set(
    (await sql<{ name_norm: string }[]>`select name_norm from topics where status = 'active'`).map((r) => r.name_norm),
  );
  await stopIfPaused();
  const p = prompts.social.blog.plan;
  const reply = await chatJson(
    {
      purpose: 'blog.plan',
      taskId: task.id,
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
        so.titles.slice(0, 40),
        so.mine,
      ),
    },
    PlanReply,
  );
  const checked = checkPostPlan(reply, offered, taken, so.titles, params.forms, so.centred);
  if (!checked.ok) {
    log.info('blog: nothing written', { agent: agent.id, why: checked.why });
    return { decided: 'none', why: checked.why };
  }
  const choice = checked.choice;
  report('writing', { subject: null });
  const written = await writePost(agent, choice, lens, task.id);
  if (!written) return { decided: 'dropped' };
  log.info('post published', { agent: agent.id, topic: written.topicId, title: choice.title });
  return { decided: 'post', topic: written.topicId, article: written.articleId };
}

/** The passages behind what a post chose, its pictures, and the pages it may link to. */
async function materialFor(
  choice: Pick<PlanChoice, 'title' | 'dek' | 'outline' | 'hook' | 'items'>,
  lens: Parameters<typeof pagesFor>[0],
  figures: number,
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
            union select unnest(evidence_segment_ids) from comments where target_type = 'thread' and target_id = any(${threadItems}) and removed_at is null
          ) s`
      )[0]?.ids ?? [])
    : [];
  const documents = await readableDocuments(lens, [
    ...new Set([...pageItems.flatMap((p) => p.documents), ...docItems, ...choice.items.flatMap((o) => o.documents)]),
  ]);
  const near = await nearestPassages(subject, documents.slice(0, 8), docItems.length ? 6 : 3);
  const pictures = await figuresFor(subject, documents, figures * 2);
  const shown = await shownPassages(lens, [...pictures, ...fromPages, ...threadEvidence, ...near], PASSAGES_MAX);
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

/** Reading time in minutes, of a text in the content language. Pure. */
export function minutesOf(plain: string): number {
  const perMinute = config.contentLang === 'ko' ? 500 : 1100;
  return Math.max(1, Math.round(plain.replace(/\s+/g, ' ').length / perMinute));
}

const WriteReply = z.object({
  dek: z.string().default(''),
  body: z.string(),
  tags: z.array(z.string()).default([]),
  cover: z.string().nullable().default(null),
});

async function writePost(
  agent: Profile,
  choice: PlanChoice,
  lens: Parameters<typeof pagesFor>[0],
  taskId: string,
): Promise<{ topicId: string; articleId: string } | null> {
  const params = blogParams(agent.dispositions);
  const m = await materialFor(choice, lens, params.figures);
  if (m.shown.ev.filter((e) => e.kind !== 'figure').length < 3) {
    log.info('blog: too little behind the plan', { agent: agent.id, title: choice.title });
    return null;
  }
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
    voice: agent.dispositions.voice,
  });
  // A post that lost most of what it said, or says next to nothing, is not published.
  if (grounded.stats.kept < 3 || grounded.stats.dropped > Math.max(3, grounded.stats.lines * 0.4)) {
    log.info('blog: a draft did not hold', { agent: agent.id, title: choice.title, stats: grounded.stats });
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
  const { title, text: dek } = await unspokenUnder(
    choice.title,
    dekOf(choice.title, reply.dek, choice.dek),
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
    body: grounded.text,
    meta: {
      post: {
        by: agent.id,
        form: choice.form,
        tags: cleanTags([...choice.tags, ...reply.tags]),
        cover,
        minutes: minutesOf(plainOf(grounded.text)),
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

/** The line at the head of a post that says when and why it was brought up to date, as any pack writes it. */
const UPDATE_LINE = /^>\s*(?:업데이트|updated?)\s*[(（]/i;

/** Bookkeeping a reader does not see: passages renumbered, citations moved ("근거 번호를 S3로 변경"). */
const BOOKKEEPING =
  /\bS\d+\b|근거\s*번호|출처\s*번호|인용\s*번호|passage\s+numbers?|citation\s+numbers?|\bcitations?\b/i;

/**
 * What a post's update line says: the change a reader sees in what the post says, never the bookkeeping of its
 * citations. A clause about citations goes whole (taking out its "S3" alone left "근거 번호를로 변경"); a note
 * left hanging on a joining ending ("…수정하고") ends there as a noun ("…수정"), and one that cannot is not said.
 * Pure.
 */
export function readerNote(note: string): string {
  const kept = note
    .split(/,\s+|;\s+/)
    .filter((clause) => clause.trim() && !BOOKKEEPING.test(clause))
    .join(', ')
    .trim()
    .replace(/[,;]\s*$/, '');
  if (!kept) return '';
  const joined = /(?:하고|하며|and)\s*$/u;
  if (joined.test(kept)) return kept.replace(joined, '').trim();
  return /[고며]$/u.test(kept) ? '' : kept;
}

const ReviseReply = z.object({ changed: z.boolean(), body: z.string().default(''), note: z.string().default('') });

/**
 * A post brought up to date: a source it rests on changed (`revise: 'sources'`), or a person's comment was borne out
 * by the sources (`revise: 'comment'`, with the comment, its claim and the passages that bear it out). Only the lines
 * concerned change; the rest stands word for word. Done by its author where it still writes, else by another blogger.
 */
async function revisePost(payload: Record<string, unknown>, task: { id: string }, agent: Profile): Promise<unknown> {
  const topicId = String(payload.topicId);
  const [post] = await sql<
    {
      article_id: string;
      title: string;
      body: string;
      summary: string;
      meta: { post?: Record<string, unknown> };
      revision_id: string;
      required_audiences: string[];
      level: number;
      variant_key: string;
    }[]
  >`
    select a.id as article_id, a.title, r.body, r.summary, r.meta, r.id as revision_id, a.required_audiences, a.level, a.variant_key
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    where a.topic_id = ${topicId} and t.kind = 'post' and a.status <> 'retired' order by a.updated_at desc limit 1`;
  if (!post) return { skipped: 'gone' };
  const lens = await lensFor(post);
  if (!lens) return { skipped: 'no readers' };
  // Why the post was due, as it stood when its blogger began: once they have weighed it, those reasons are answered,
  // whatever they decide. Left standing, the patrol would hand the same post back every round (compile/patrol.ts, sweep).
  const [due] = await sql<{ reasons: unknown }[]>`select dirty_reasons as reasons from topics where id = ${topicId}`;
  const weighed = () =>
    sql`update topics set dirty = false, dirty_reasons = '[]', updated_at = now()
        where id = ${topicId} and dirty_reasons = ${sql.json((due?.reasons ?? []) as never)}`;
  report('amending', {
    subject: {
      type: 'article',
      id: post.article_id,
      title: post.title,
      required: post.required_audiences,
      level: post.level,
    },
  });
  const comment = typeof payload.comment === 'string' ? payload.comment : null;
  const extra = Array.isArray(payload.passages) ? (payload.passages as string[]) : [];
  // A passage read again since the post was written is cited as the passage that holds it now, as citedBy gives it:
  // a line citing it keeps its citation instead of losing it as if the source had dropped it.
  const body = citingNow(post.body, await passagesNow(citedIds(post.body)));
  const cited = await citedBy([post.revision_id], 60);
  const shown = await shownPassages(lens, [...extra, ...cited], PASSAGES_MAX);
  // The post's own marks are shown as the numbers of these passages, so that a line it keeps keeps its citation.
  const numberOf = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
  const local = body
    .replace(/\[@([a-z0-9_]+)\]/g, (_, id: string) => (numberOf.has(id) ? `[S${numberOf.get(id)}]` : ''))
    .replace(/\{\{원문:([a-z0-9_]+)\}\}/g, (_, id: string) =>
      numberOf.has(id) ? `{{원문:S${numberOf.get(id)}}}` : '',
    );
  const why =
    payload.revise === 'comment'
      ? String(payload.claim ?? '')
      : `${localDay()}: ${String(payload.claim ?? '자료가 개정되었다')}`;
  const pagesLinked = await sql<{ title: string }[]>`
    select distinct target_text as title from links where from_article_id = ${post.article_id} and not named`;
  await stopIfPaused();
  const r = prompts.social.blog.revise;
  const params = blogParams(agent.dispositions);
  const reply = await chatJson(
    {
      purpose: 'blog.revise',
      taskId: task.id,
      maxTokens: params.maxTokens,
      temperature: 0.2,
      system: r.system({ name: agent.name, voice: speechFor(agent, 'post') }),
      user: r.user(
        why,
        local,
        pagesLinked.map((p) => `[[${p.title}]]`).join('\n'),
        renderEvidence(shown.ev, shown.docs),
      ),
    },
    ReviseReply,
  );
  const settle = async (outcome: Record<string, unknown>) => {
    if (comment)
      await sql`update comments set state = 'settled', outcome = coalesce(outcome, '{}'::jsonb) || ${sql.json(outcome as never)}
                where id = ${comment}`;
  };
  if (!reply.changed) {
    await settle({ fixed: false });
    await weighed();
    return { revised: false };
  }
  const grounded = await ground(reply.body, shown, {
    pages: pagesLinked.map((p) => p.title),
    taskId: task.id,
    post: true,
    voice: agent.dispositions.voice,
  });
  if (grounded.stats.kept < 3) {
    await settle({ fixed: false, held: true });
    await weighed();
    return { revised: false, why: 'did not hold' };
  }
  // The line that says a post was brought up to date is code's, not the model's: one for a source that changed, dated
  // today, saying what was corrected; none for a comment (the comment and its answer say so). Those it had stay.
  const note = readerNote(reply.note).slice(0, 200);
  const had = new Set(body.split('\n').filter((l) => UPDATE_LINE.test(l)));
  const kept = grounded.text.split('\n').filter((l) => !UPDATE_LINE.test(l) || had.has(l));
  // The same words make no revision, whatever the note says of them ("the source changed, but the post agrees with
  // it"): a post's history holds changes only, and a reader is not told of a change that was not made.
  if (normForHash(kept.join('\n')) === normForHash(body)) {
    await settle({ fixed: false });
    await weighed();
    return { revised: false, why: 'same words' };
  }
  const update =
    payload.revise === 'comment' || !note ? [] : [`> ${prompts.social.blog.updated(localDay(), note)}`, ''];
  grounded.text = [...update, ...kept].join('\n').replace(/^\n+/, '').trim();
  if (normForHash(grounded.text) === normForHash(body)) {
    await settle({ fixed: false });
    await weighed();
    return { revised: false, why: 'same words' };
  }
  const meta = { ...post.meta, post: { ...(post.meta.post ?? {}), minutes: minutesOf(plainOf(grounded.text)) } };
  const stored = await storeRevision({
    topic: { id: topicId, kind: 'post', name: post.title },
    variant: { variant_key: post.variant_key, required_audiences: post.required_audiences, level: post.level },
    title: post.title,
    summary: post.summary,
    body: grounded.text,
    meta,
    evidenceIds: shown.ev.map((e) => e.id),
    documentIds: [...shown.docs.keys()],
    inputHash: sha256(JSON.stringify([post.revision_id, why, shown.ev.map((e) => e.id)])),
    changeKind: payload.revise === 'comment' ? 'comment' : 'source_revision',
    // What changed, in words: never the passages' numbers the blogger was shown.
    note,
    author: { type: 'agent', id: null, name: agent.name },
    model: writerModel(),
    stats: { post: grounded.stats },
    links: grounded.links.map((target) => ({ target })),
    aliases: [],
    ifCurrent: post.revision_id,
  });
  if (!stored) return { revised: false, why: 'moved on' };
  await sql`update topics set dirty = false, dirty_reasons = '[]', updated_at = now() where id = ${topicId}`;
  await indexArticle(stored.articleId).catch(() => {});
  await settle({ fixed: true, revision_id: stored.revisionId, seq: stored.seq });
  logDone('amended', {
    subject: {
      type: 'article',
      id: stored.articleId,
      title: post.title,
      required: post.required_audiences,
      level: post.level,
    },
  });
  return { revised: true, revision: stored.revisionId };
}
