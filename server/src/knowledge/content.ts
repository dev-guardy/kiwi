/**
 * A piece of content the knowledge loop reads (knowledge/): a wiki page, a blog post, an answer in the community. Each is
 * read alike: its title, its text, who wrote it, where it is talked over, who may read it, and how much it is read.
 */
import { articlePath, postPath, threadPath } from '../api/paths.ts';
import { sql } from '../db.ts';

export const CONTENT_TYPES = ['page', 'post', 'answer'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export interface Content {
  type: ContentType;
  /** An article's id (a page, a post), or a comment's (an answer). */
  id: string;
  /** Its title; an answer's is its thread's. */
  title: string;
  revision_id: string | null;
  topic_id: string | null;
  summary: string;
  body: string;
  /** The agent that wrote it: a post's blogger, an answer's member. Null for a wiki page, which is everyone's. */
  author: string | null;
  /** Where it is talked over: the comments of the page or the post, or the answer's thread. */
  target: { type: 'page' | 'thread'; id: string };
  /** Its address in the app. */
  path: string;
  required_audiences: string[];
  level: number;
  /** How much it is read lately (popularity.ts): what is read most is put right first. */
  weight: number;
  created_at: Date;
}

/** A page or a post, as it reads now. */
async function article(id: string): Promise<Content | undefined> {
  const [a] = await sql<
    {
      id: string;
      title: string;
      topic_id: string;
      kind: string;
      revision_id: string;
      summary: string;
      body: string;
      by: string | null;
      required_audiences: string[];
      level: number;
      weight: number | null;
      created_at: Date;
    }[]
  >`
    select a.id, a.title, a.topic_id, t.kind, r.id as revision_id, coalesce(r.summary, '') as summary, r.body,
           r.meta->'post'->>'by' as by, a.required_audiences, a.level, p.weight, a.created_at
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    left join popularity p on p.subject_type = 'article' and p.subject_id = a.id
    where a.id = ${id} and a.status <> 'retired' and t.status = 'active'`;
  if (!a) return undefined;
  const post = a.kind === 'post';
  return {
    type: post ? 'post' : 'page',
    id: a.id,
    title: a.title,
    revision_id: a.revision_id,
    topic_id: a.topic_id,
    summary: a.summary,
    body: a.body,
    author: post ? a.by : null,
    // A page's comments are under its topic, so that they stay with it through its variants and revisions (047).
    target: { type: 'page', id: a.topic_id },
    path: post ? postPath(a.id, a.title) : articlePath(a.id, a.title),
    required_audiences: a.required_audiences,
    level: a.level,
    weight: a.weight ?? 0,
    created_at: a.created_at,
  };
}

/** An answer in the community, under its thread. */
async function answer(id: string): Promise<Content | undefined> {
  const [c] = await sql<
    {
      id: string;
      body: string;
      author_id: string;
      thread_id: string;
      title: string;
      board: string;
      required_audiences: string[];
      level: number;
      weight: number | null;
      created_at: Date;
    }[]
  >`
    select c.id, c.body, c.author_id, t.id as thread_id, t.title, b.slug as board, c.required_audiences, c.level, p.weight,
           c.created_at
    from comments c join community_threads t on t.id = c.target_id join community_boards b on b.id = t.board_id
    left join popularity p on p.subject_type = 'thread' and p.subject_id = t.id
    where c.id = ${id} and c.target_type = 'thread' and c.role = 'answer' and c.author_type = 'agent' and c.removed_at is null`;
  if (!c) return undefined;
  return {
    type: 'answer',
    id: c.id,
    title: c.title,
    revision_id: null,
    topic_id: null,
    summary: '',
    body: c.body,
    author: c.author_id,
    target: { type: 'thread', id: c.thread_id },
    path: `${threadPath(c.board, c.thread_id, c.title)}#${c.id}`,
    required_audiences: c.required_audiences,
    level: c.level,
    weight: c.weight ?? 0,
    created_at: c.created_at,
  };
}

export async function readContent(type: ContentType, id: string): Promise<Content | undefined> {
  return type === 'answer' ? answer(id) : article(id);
}

/** The lines of a piece of content a claim may stand in: its lead, then its body. */
export const linesOf = (c: Pick<Content, 'summary' | 'body'>): string[] =>
  [c.summary, ...c.body.split('\n')].map((l) => l.trim()).filter(Boolean);
