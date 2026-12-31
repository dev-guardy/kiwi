/**
 * What the blog has told already, so that no post tells it over again. Two bloggers read the same wiki, and a small
 * model shown forty titles still plans the forty-first on what the third is about: of 77 posts on a wiki of 900 pages
 * nine told an earlier one again, four of them the same loss of the same goods.
 *
 * A page a post was written around is not offered again, nor one whose passages the posts have cited a good part of
 * (`toldPages`): that is code's to see. What is left is one matter told on two pages; there the model is asked which
 * posts a plan is near, and of each whether its reader had the same question (`toldBefore`).
 */
import { z } from 'zod';
import type { Viewer } from '../auth/acl.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { plainOf } from './ground.ts';
import type { PageRow } from './material.ts';

/** A post as the next one is held against it. */
export interface Told {
  id: string;
  title: string;
  dek: string;
  by: string | null;
  /** What it was planned from, the one it centres on first. */
  items: string[];
  revision_id: string;
}

/** The posts these readers have, the latest first. One they may not open is not named where they would read of it. */
export async function postsFor(lens: Viewer): Promise<Told[]> {
  return sql<Told[]>`
    select a.id, a.title, a.summary as dek, r.meta->'post'->>'by' as by, r.id as revision_id,
           array(select jsonb_array_elements_text(coalesce(r.meta->'post'->'items', '[]'))) as items
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where t.kind = 'post' and t.status = 'active' and a.status <> 'retired'
      and cardinality(a.required_audiences) > 0 and a.required_audiences <@ ${lens.audiences}::text[] and a.level <= ${lens.clearance}
    order by a.created_at desc`;
}

/**
 * How much of a page posts have cited for it to be told: this part of its passages, and two at least. Of the 77 posts,
 * those that told an earlier one again shared 40% or more with it, and the others a third at the most.
 */
const TOLD = 0.4;

/** The topics, of these pages, that the posts have told. */
export async function toldPages(pages: readonly PageRow[], posts: readonly Told[]): Promise<Set<string>> {
  const told = new Set(posts.flatMap((p) => p.items.slice(0, 1)));
  if (!posts.length) return told;
  const rows = await sql<{ revision_id: string }[]>`
    with cited as (select distinct segment_id from citations where revision_id = any(${posts.map((p) => p.revision_id)}))
    select c.revision_id from citations c left join cited on cited.segment_id = c.segment_id
    where c.revision_id = any(${pages.map((p) => p.revision_id)})
    group by 1
    having count(distinct cited.segment_id) >= 2 and count(distinct cited.segment_id) >= ${TOLD}::float8 * count(distinct c.segment_id)`;
  const revisions = new Set(rows.map((r) => r.revision_id));
  for (const p of pages) if (revisions.has(p.revision_id)) told.add(p.topic_id);
  return told;
}

const NearReply = z.object({ near: z.array(z.number().int()).default([]) });
const PairReply = z.object({ is: z.string().default('') });
/** Posts a plan is held against word for word, at most. */
const NEAREST = 3;
/** Characters of a post that say what question it answers. */
const OPENING = 600;

/**
 * The post that answers a plan's question already, or null. Asked in two steps: which posts are on the same matter,
 * from their titles; then of each alone whether the two questions are one. A call that fails says nothing.
 */
export async function toldBefore(
  plan: { title: string; dek: string; hook: string; outline: readonly string[] },
  posts: readonly Told[],
  taskId: string,
): Promise<Told | null> {
  if (!posts.length) return null;
  const { near, same } = prompts.social.blog.plan;
  try {
    const { near: numbers } = await chatJson(
      {
        purpose: 'blog.plan',
        taskId,
        maxTokens: 100,
        temperature: 0,
        system: near.system,
        user: near.user(
          plan.title,
          plan.dek,
          posts.map((p) => ({ title: p.title, dek: p.dek })),
        ),
      },
      NearReply,
    );
    const nearest = [...new Set(numbers)].flatMap((n) => posts[n - 1] ?? []).slice(0, NEAREST);
    if (!nearest.length) return null;
    const bodies = await sql<{ id: string; body: string }[]>`
      select id, body from revisions where id = any(${nearest.map((p) => p.revision_id)})`;
    const headings = (body: string) => [...body.matchAll(/^## (.*)$/gm)].map((m) => m[1]!);
    const answers = await Promise.all(
      nearest.map((p) => {
        const body = bodies.find((b) => b.id === p.revision_id)?.body ?? '';
        return chatJson(
          {
            purpose: 'blog.plan',
            taskId,
            maxTokens: 300,
            temperature: 0,
            system: same.system,
            user: same.user(
              {
                title: p.title,
                dek: p.dek,
                opening: truncate(plainOf(body).replace(/\s+/g, ' '), OPENING),
                headings: headings(body),
              },
              { title: plan.title, dek: plan.dek, opening: plan.hook, headings: plan.outline },
            ),
          },
          PairReply,
        );
      }),
    );
    return nearest.find((_, i) => /^same/i.test(answers[i]!.is.trim())) ?? null;
  } catch (e) {
    log.warn('blog: a plan not held against the posts there are', { error: errorMessage(e) });
    return null;
  }
}
