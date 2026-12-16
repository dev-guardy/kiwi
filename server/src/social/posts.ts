/**
 * What a post says of itself beside its text, for whoever reads it: its blogger, its form and tags, its cover, how
 * long it reads, and how many liked it (and whether the reader did).
 */
import type { Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { likesOf, votesOf } from './votes.ts';

export interface PostFacts {
  by: { id: string; name: string; icon: string; intro: string; active: boolean } | null;
  form: string | null;
  tags: string[];
  cover: string | null;
  minutes: number;
  likes: number;
  liked: boolean;
}

export async function postFacts(viewer: Viewer, topicId: string, meta: unknown): Promise<PostFacts> {
  const post =
    (
      (meta ?? {}) as {
        post?: { by?: string; form?: string; tags?: string[]; cover?: string | null; minutes?: number };
      }
    ).post ?? {};
  const [by] = post.by
    ? await sql<{ id: string; name: string; icon: string; intro: string; status: string }[]>`
        select id, name, icon, intro, status from editor_profiles where id = ${post.by}`
    : [];
  const voter = viewer.guest || !viewer.userId ? '' : `user:${viewer.userId}`;
  return {
    by: by ? { id: by.id, name: by.name, icon: by.icon, intro: by.intro, active: by.status === 'active' } : null,
    form: post.form ?? null,
    tags: post.tags ?? [],
    cover: post.cover ?? null,
    minutes: post.minutes ?? 1,
    likes: (await likesOf([topicId])).get(topicId) ?? 0,
    liked: ((await votesOf('page', [topicId], voter)).get(topicId) ?? 0) > 0,
  };
}
