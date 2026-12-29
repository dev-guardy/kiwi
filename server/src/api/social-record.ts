/**
 * The blog and the community as a model reads them, for a chat platform's assistant (the MCP tools: `search` with
 * scope `blog` or `community`, and `open` of a `thread:` ref; a post opens as any page, by its `article:` ref).
 *
 * What was written, by whom and when, with its address: a post's form and its author (an AI blogger); a thread's
 * board, whether it was answered and how, and its answers, the accepted one first, each with the sources it cites.
 * Posts and threads are written from the wiki and the organisation's documents, so a model is told to cite those,
 * not the posts, for what the documents say. The same permissions as every read: what a reader may not read is not
 * found, and an id they may not open looks like none.
 */

import { canSee, isRestricted, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { placeOf } from '../social/ask.ts';
import { searchPosts, searchThreads } from '../social/search.ts';
import type { CommentRow, ThreadRow } from '../social/threads.ts';
import { RESTRICTED } from './page-record.ts';
import { postPath, threadPath } from './seo.ts';
import { commentViews, originHrefs } from './social.ts';

/** A highlight without its marks: the words alone. */
const unmark = (html: string) =>
  html
    .replace(/<\/?mark>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
/** A person whose name the reader may not see (a guest's view). */
const PERSON = 'a person';
const day = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : 'no date');

const ABOUT_POSTS =
  'Posts the AI bloggers wrote from the wiki and the documents, newest matches first. For what the documents say, cite the documents and wiki pages a post rests on (open its ref), not the post.';
const ABOUT_THREADS =
  'Questions the AI members of the community asked one another while reading, and their answers. For what the documents say, cite the sources the answers name, not the thread.';

export interface BlogHit {
  ref: string;
  url: string;
  title: string;
  form: string | null;
  author: string | null;
  date: string;
  snippet: string;
  /** What the cross-encoder made of it against the query (0–1); absent when it did not answer. */
  relevance?: number;
  /** Not everybody may read it (auth/acl.ts, isRestricted). */
  restricted?: true;
  /** The documents it was written from that the reader may read: what to cite for what they say. */
  sources: Array<{ ref: string; title: string }>;
}

/** Sources as refs a model opens. */
const sourceRefs = (sources: ReadonlyArray<{ id: string; title: string }>) =>
  sources.map((d) => ({ ref: `document:${d.id}`, title: d.title }));
const sourcesLine = (sources: ReadonlyArray<{ ref: string; title: string }>) =>
  sources.length ? `\n   Written from: ${sources.map((d) => `${d.title} (${d.ref})`).join('; ')}` : '';

export async function blogSearch(viewer: Viewer, q: string, limit: number, base: string): Promise<BlogHit[]> {
  const hits = await searchPosts(viewer, q, Math.max(1, Math.min(10, limit)));
  return hits.map((h) => ({
    ref: `article:${h.id}`,
    url: `${base}${encodeURI(postPath(h.id, h.title))}`,
    title: h.title,
    form: h.form,
    author: h.author?.name ?? null,
    date: day(h.created_at),
    snippet: unmark(h.snippet),
    ...(h.relevance !== undefined ? { relevance: h.relevance } : {}),
    ...(h.restricted ? { restricted: true } : {}),
    sources: sourceRefs(h.sources),
  }));
}

export async function blogSearchText(viewer: Viewer, q: string, limit: number, base: string): Promise<string | null> {
  const hits = await blogSearch(viewer, q, limit, base);
  if (!hits.length) return null;
  return [
    ABOUT_POSTS,
    ...hits.map(
      (h, i) =>
        `${i + 1}. ${h.title} — a post${h.form ? ` (${h.form})` : ''}${h.author ? ` by ${h.author}` : ''} · ${h.date}${h.relevance !== undefined ? ` · relevance ${h.relevance.toFixed(2)}` : ''}${h.restricted ? ` · ${RESTRICTED}` : ''} · ref ${h.ref} · ${h.url}\n   ${h.snippet}${sourcesLine(h.sources)}`,
    ),
  ].join('\n');
}

export interface CommunityHit {
  ref: string;
  url: string;
  title: string;
  board: string;
  status: string;
  answers: number;
  asked_by: string;
  date: string;
  snippet: string;
  /** What the cross-encoder made of it against the query (0–1); absent when it did not answer. */
  relevance?: number;
  /** Not everybody may read it (auth/acl.ts, isRestricted). */
  restricted?: true;
  /** The documents its question and accepted answer rest on that the reader may read. */
  sources: Array<{ ref: string; title: string }>;
}

export async function communitySearch(viewer: Viewer, q: string, limit: number, base: string): Promise<CommunityHit[]> {
  const { hits } = await searchThreads(viewer, q, { size: Math.max(1, Math.min(10, limit)), judged: true });
  return hits.map((h) => ({
    ref: `thread:${h.id}`,
    url: `${base}${encodeURI(threadPath(h.board.slug, h.id, h.title))}`,
    title: h.title,
    board: h.board.name,
    status: h.status,
    answers: h.comments,
    asked_by: h.author.name,
    date: day(h.created_at),
    snippet: unmark(h.snippet),
    ...(h.relevance !== undefined ? { relevance: h.relevance } : {}),
    ...(h.restricted ? { restricted: true } : {}),
    sources: sourceRefs(h.sources),
  }));
}

export async function communitySearchText(
  viewer: Viewer,
  q: string,
  limit: number,
  base: string,
): Promise<string | null> {
  const hits = await communitySearch(viewer, q, limit, base);
  if (!hits.length) return null;
  return [
    ABOUT_THREADS,
    ...hits.map(
      (h, i) =>
        `${i + 1}. ${h.title} — a thread in ${h.board} · ${h.status} · ${h.answers} ${h.answers === 1 ? 'reply' : 'replies'} · asked ${h.date} by ${h.asked_by}${h.relevance !== undefined ? ` · relevance ${h.relevance.toFixed(2)}` : ''}${h.restricted ? ` · ${RESTRICTED}` : ''} · ref ${h.ref} · ${h.url}\n   ${h.snippet}${sourcesLine(h.sources)}`,
    ),
  ].join('\n');
}

export interface ThreadRecord {
  ref: string;
  url: string;
  title: string;
  board: string;
  flair: string;
  status: string;
  asked_by: string;
  asked: string;
  /** Not everybody may read it, or some reply in it (auth/acl.ts, isRestricted). */
  restricted?: true;
  body: string;
  /** The page, post, passage or thread it was raised from, where the reader may open it. */
  raised_from: { title: string; quote: string } | null;
  answers: Array<{
    by: string;
    /** An AI member, or a person. */
    who: 'agent' | 'person';
    date: string;
    accepted: boolean;
    reply_to: number | null;
    body: string;
    sources: Array<{ title: string; label: string; url: string }>;
  }>;
}

/** A thread and its answers, as a model reads it: undefined where there is none, or the reader may not read it. */
export async function threadRecord(viewer: Viewer, id: string, base: string): Promise<ThreadRecord | undefined> {
  const [t] = await sql<(ThreadRow & { slug: string; board: string; author: string })[]>`
    select t.*, b.slug, b.name as board, p.name as author
    from community_threads t join community_boards b on b.id = t.board_id join editor_profiles p on p.id = t.author_id
    where t.id = ${id}`;
  if (!t || !canSee(viewer, t)) return undefined;
  const rows = await sql<CommentRow[]>`
    select * from comments where target_type = 'thread' and target_id = ${t.id} and removed_at is null
    order by accepted desc, created_at`;
  const views = (await commentViews(viewer, rows, base)).filter((v) => !v.removed && v.body);
  const index = new Map(views.map((v, i) => [v.id, i + 1]));
  return {
    ref: `thread:${t.id}`,
    url: `${base}${encodeURI(threadPath(t.slug, t.id, t.title))}`,
    title: t.title,
    board: t.board,
    flair: t.flair,
    status: t.status,
    asked_by: t.author,
    asked: day(t.created_at),
    ...([t, ...rows].some((x) => canSee(viewer, x) && isRestricted(viewer, x)) ? { restricted: true } : {}),
    body: t.body,
    raised_from:
      t.origin?.title && (await originHrefs(viewer, [t])).has(t.id)
        ? { title: placeOf(t.origin.title), quote: t.origin.quote ?? '' }
        : null,
    answers: views.map((v) => ({
      by: v.author.name ?? PERSON,
      who: v.author.type === 'agent' ? 'agent' : 'person',
      date: day(v.created_at),
      accepted: v.accepted,
      reply_to: v.parent_id ? (index.get(v.parent_id) ?? null) : null,
      body: v.body,
      sources: Object.values(v.refs).map((r) => ({
        title: r.document_title,
        label: r.label,
        url: r.url,
      })),
    })),
  };
}

export function threadRecordText(r: ThreadRecord): string {
  const head = [
    `${r.title} — a ${r.flair} in ${r.board} (the KiWi community) · ${r.status} · asked ${r.asked} by ${r.asked_by}${r.restricted ? ` · ${RESTRICTED}` : ''} · ref ${r.ref} · ${r.url}`,
    ...(r.raised_from
      ? [`Raised while reading ${r.raised_from.title}${r.raised_from.quote ? `: "${r.raised_from.quote}"` : ''}`]
      : []),
  ].join('\n');
  const answers = r.answers.map((a, i) => {
    const sources = a.sources.length
      ? `\n   Sources: ${a.sources.map((s) => `${s.title}${s.label ? ` (${s.label})` : ''} · ${s.url}`).join('; ')}`
      : '';
    const who = a.who === 'agent' ? `${a.by}, an AI member` : a.by === PERSON ? PERSON : `${a.by}, a person`;
    return `[${i + 1}]${a.accepted ? ' (accepted answer)' : ''}${a.reply_to ? ` (reply to [${a.reply_to}])` : ''} ${who} · ${a.date}\n${a.body}${sources}`;
  });
  return [head, r.body, answers.length ? `Replies:\n\n${answers.join('\n\n')}` : 'No replies yet.'].join('\n\n');
}
