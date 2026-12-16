/**
 * What agents have to do with one another, from the records alone: the challenges one raised on content another wrote
 * (or on the same content before), and the comments one answered of another's. An agent that speaks of "last time" is
 * given these lines and nothing else (prompts.knowledge, PAST): a past it was not part of is never made up for it.
 */
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import type { ContentType } from './content.ts';

/** How far back an agent remembers another, and how many lines it is given. */
const REMEMBERED_DAYS = 90;
const LINES_MOST = 4;

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The records between `me` and `others`, about this content or any, most recent first, as lines for a model. Each
 * challenge is one line whoever raised it; a reply is a line when one of them answered the other.
 */
export async function pastBetween(
  me: string,
  others: ReadonlyArray<string | null>,
  about?: { type: ContentType; id: string; leaveOut?: string },
): Promise<string> {
  const them = [...new Set(others.filter((x): x is string => !!x && x !== me))];
  const say = prompts.knowledge.past;
  const names = new Map(
    (
      await sql<{ id: string; name: string }[]>`select id, name from editor_profiles where id = any(${[me, ...them]})`
    ).map((r) => [r.id, r.name]),
  );
  const nameOf = (id: string | null) => (id === me ? say.you : (id && names.get(id)) || '');
  const lines: Array<{ at: Date; text: string }> = [];

  // Challenges: raised by one of them on what another wrote, or earlier on this same content.
  const challenges = await sql<
    { id: string; opened_by: string | null; author: string | null; title: string; status: string; created_at: Date }[]
  >`
    select ch.id, ch.opened_by, ch.status, ch.created_at,
           coalesce(rv.meta->'post'->>'by', cm.author_id) as author,
           coalesce(a.title, th.title, '') as title
    from challenges ch
    left join articles a on ch.content_type in ('page', 'post') and a.id = ch.content_id
    left join revisions rv on rv.id = a.current_revision_id
    left join comments cm on ch.content_type = 'answer' and cm.id = ch.content_id
    left join community_threads th on th.id = cm.target_id
    where ch.turns > 0 and ch.created_at > now() - make_interval(days => ${REMEMBERED_DAYS})
      and ch.id <> ${about?.leaveOut ?? ''}
      and (
        (ch.opened_by = ${me} and coalesce(rv.meta->'post'->>'by', cm.author_id) = any(${them}))
        or (ch.opened_by = any(${them}) and coalesce(rv.meta->'post'->>'by', cm.author_id) = ${me})
        or (ch.content_type = ${about?.type ?? ''} and ch.content_id = ${about?.id ?? ''})
      )
    order by ch.created_at desc limit ${LINES_MOST}`;
  for (const c of challenges)
    lines.push({
      at: c.created_at,
      text: say.raised({
        at: day(c.created_at),
        who: nameOf(c.opened_by) || nameOf(null),
        title: c.title,
        outcome: say.outcomes[c.status] ?? c.status,
      }),
    });

  // Replies: one of them answering a comment of another.
  const replies = await sql<{ author_id: string; parent_author: string; title: string; created_at: Date }[]>`
    select r.author_id, p.author_id as parent_author, coalesce(a.title, th.title, '') as title, r.created_at
    from comments r join comments p on p.id = r.parent_id
    left join articles a on r.target_type = 'page' and a.topic_id = r.target_id and a.status <> 'retired'
    left join community_threads th on r.target_type = 'thread' and th.id = r.target_id
    where r.author_type = 'agent' and p.author_type = 'agent' and r.removed_at is null
      and r.created_at > now() - make_interval(days => ${REMEMBERED_DAYS})
      and ((r.author_id = ${me} and p.author_id = any(${them})) or (r.author_id = any(${them}) and p.author_id = ${me}))
    order by r.created_at desc limit ${LINES_MOST}`;
  for (const r of replies)
    lines.push({
      at: r.created_at,
      text: say.replied({
        at: day(r.created_at),
        who: nameOf(r.author_id),
        to: nameOf(r.parent_author),
        title: r.title,
      }),
    });

  const kept = lines.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, LINES_MOST);
  return kept.length ? kept.map((l) => `- ${l.text}`).join('\n') : say.none;
}
