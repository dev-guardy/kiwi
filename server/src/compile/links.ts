/**
 * The stored side of links: which topic a link points to, and how many pages point at each page.
 *
 * Links are written as names and resolved when a page is shown, so a link turns live the moment
 * its target exists. Ranking and "what links here" go by what is stored, and that is brought up
 * to date here. A link's target can change only when a page that carries its name appears, goes,
 * or is renamed, so the upkeep starts from the pages that changed and re-reads the links that
 * could be affected by them: those written to one of their names, those that pointed at them,
 * and their own. Every link is re-read once a day as well (`relinkWhole`), for what no change
 * to a page announces: which of two pages of one name is linked to more, and pages that went
 * with their document. A page links within the wiki, or within the space it is in (spaces/store.ts),
 * never from one to the other.
 */
import { sql } from '../db.ts';
import { keepNamed, pagesNaming, pagesToNameAgain } from './named.ts';

/**
 * The order in which the pages carrying a name are preferred as the target of a link to it: a
 * page's own title before another page's alias, the more linked-to page before the less. The id
 * settles what is left, so that two passes over the same pages agree.
 */
const NAME_ORDER = sql`case an.kind when 'title' then 0 when 'alias' then 1 when 'concept' then 2 else 3 end, a.inlinks desc, a.id`;
/**
 * Candidates kept per name. A link goes to the best page of its name that is not the page it
 * is on, so the second best is needed exactly when the best is the linking page itself.
 */
const CANDIDATES = 2;

/** Topics whose count of pages linking to them is recounted in one statement. */
const RECOUNT_BATCH = 2000;

/**
 * Whether the page `from` is counted among those linking to the page `to` (both aliases of
 * articles): only if everyone who may read `to` may read `from` too, its readers being the same or
 * more and its level no higher. The count orders the home page, llms.txt, search and the choice
 * between pages of one name, and is shown beside a page: counted otherwise, it would tell a reader
 * of a page that pages they may not read point at it.
 */
export const countedLink = (from: string, to: string) =>
  sql`cardinality(${sql(from)}.required_audiences) > 0 and ${sql(from)}.required_audiences <@ ${sql(to)}.required_audiences and ${sql(from)}.level <= ${sql(to)}.level`;

/** How many pages link to each of these topics: recounted after links to them, or who may read the pages on either side, changed. */
export async function recountInlinks(topicIds: string[]): Promise<void> {
  const ids = [...new Set(topicIds)];
  for (let i = 0; i < ids.length; i += RECOUNT_BATCH) {
    await sql`
      update articles a set inlinks = c.n
      from (
        select a2.id, (select count(distinct l.from_article_id)::int from links l join articles f on f.id = l.from_article_id
                       where l.to_topic_id = a2.topic_id and l.from_article_id <> a2.id and ${countedLink('f', 'a2')}) as n
        from articles a2 where a2.topic_id = any(${ids.slice(i, i + RECOUNT_BATCH)})
      ) c
      where c.id = a.id and a.inlinks <> c.n`;
  }
}

export interface LinkScope {
  /** Pages that were published, withdrawn or renamed. */
  articleIds?: string[];
  /** Names (normal form) that a page gained or lost. */
  norms?: string[];
  /** Topics whose pages are gone. */
  topicIds?: string[];
}

/**
 * Resolve again the links these changes can have moved, and recount the pages they touch.
 * Returns how many links now point somewhere else.
 */
export async function relink(scope: LinkScope): Promise<number> {
  const articleIds = scope.articleIds ?? [];
  const norms = scope.norms ?? [];
  const topicIds = scope.topicIds ?? [];
  if (articleIds.length + norms.length + topicIds.length === 0) return 0;
  // What the changed pages name, and which pages name them, is read again first, with where each name leads
  // (compile/named.ts): that goes by the sources of both pages, not by the name alone.
  const named = await keepNamed([
    ...new Set([
      ...articleIds,
      ...(await pagesNaming(articleIds, norms)),
      ...(await pagesToNameAgain({ articleIds, norms, topicIds })),
    ]),
  ]);
  // The pages a name can lead to are ranked once per name, not once per link: a name many pages
  // link to is the common case, and the costly one.
  const moved = await sql<{ was: string | null; now: string | null }[]>`
    with names as (
      select an.norm from article_names an where an.article_id = any(${articleIds})
      union select unnest(${norms}::text[])
    ), topics_changed as (
      select a.topic_id from articles a where a.id = any(${articleIds})
      union select unnest(${topicIds}::text[])
    ), touched as (
      select l.from_article_id, l.target_norm, l.to_topic_id as was from links l where not l.named and l.target_norm in (select norm from names)
      union
      select l.from_article_id, l.target_norm, l.to_topic_id from links l where not l.named and l.to_topic_id in (select topic_id from topics_changed)
      union
      select l.from_article_id, l.target_norm, l.to_topic_id from links l where not l.named and l.from_article_id = any(${articleIds})
    ), affected as materialized (
      select x.*, t.space_id as space from touched x join articles f on f.id = x.from_article_id join topics t on t.id = f.topic_id
    ), ranked as materialized (
      select n.norm, n.space, c.article_id, c.topic_id, c.nth
      from (select distinct target_norm as norm, space from affected) n
      cross join lateral (
        select a.id as article_id, a.topic_id, row_number() over (order by ${NAME_ORDER}) as nth
        from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
        where an.norm = n.norm and a.status <> 'retired' and a.current_revision_id is not null and t.space_id is not distinct from n.space
        order by ${NAME_ORDER} limit ${CANDIDATES}
      ) c
    ), fresh as (
      select distinct on (x.from_article_id, x.target_norm) x.from_article_id, x.target_norm, x.was, r.topic_id
      from affected x left join ranked r on r.norm = x.target_norm and r.space is not distinct from x.space and r.article_id <> x.from_article_id
      order by x.from_article_id, x.target_norm, r.nth
    )
    update links l set to_topic_id = f.topic_id from fresh f
    where f.from_article_id = l.from_article_id and f.target_norm = l.target_norm and f.was is distinct from f.topic_id
    returning f.was, f.topic_id as now`;
  // Who may read a changed page decides whether it counts for the pages it links to, and which of
  // the pages linking to it count for it: those are recounted too, links moved or not.
  const touched = articleIds.length
    ? await sql<{ topic_id: string }[]>`
        select topic_id from articles where id = any(${articleIds})
        union select to_topic_id from links where from_article_id = any(${articleIds}) and to_topic_id is not null`
    : [];
  await recountInlinks(
    [...named, ...moved.flatMap((m) => [m.was, m.now]), ...touched.map((t) => t.topic_id)].filter(
      (id): id is string => !!id,
    ),
  );
  return moved.length;
}

/**
 * Every link resolved again and every count taken again, each in one pass over the tables
 * instead of one lookup per link. Returns how many links now point somewhere else.
 */
export async function relinkWhole(): Promise<number> {
  await keepNamed();
  const moved = await sql`
    with ranked as materialized (
      select norm, space, article_id, topic_id, nth from (
        select an.norm, t.space_id as space, a.id as article_id, a.topic_id, row_number() over (partition by an.norm, t.space_id order by ${NAME_ORDER}) as nth
        from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
        where a.status <> 'retired' and a.current_revision_id is not null
      ) c where nth <= ${CANDIDATES}
    ), fresh as (
      select distinct on (l.from_article_id, l.target_norm) l.from_article_id, l.target_norm, l.to_topic_id as was, r.topic_id
      from links l join articles f on f.id = l.from_article_id join topics t on t.id = f.topic_id
      left join ranked r on r.norm = l.target_norm and r.space is not distinct from t.space_id and r.article_id <> l.from_article_id
      where not l.named
      order by l.from_article_id, l.target_norm, r.nth
    )
    update links l set to_topic_id = f.topic_id from fresh f
    where f.from_article_id = l.from_article_id and f.target_norm = l.target_norm and f.was is distinct from f.topic_id
    returning l.from_article_id`;
  await sql`
    update articles a set inlinks = c.n
    from (
      select a2.id, coalesce(n.n, 0) as n
      from articles a2 left join (
        select a3.id, count(distinct l.from_article_id)::int as n
        from links l join articles a3 on a3.topic_id = l.to_topic_id and a3.id <> l.from_article_id join articles f on f.id = l.from_article_id
        where ${countedLink('f', 'a3')}
        group by a3.id) n on n.id = a2.id
    ) c
    where c.id = a.id and a.inlinks <> c.n`;
  return moved.length;
}

/** The pages published, withdrawn or renamed after a moment, for `relink`. */
export async function articlesChangedSince(since: Date): Promise<string[]> {
  return (await sql<{ id: string }[]>`select id from articles where updated_at > ${since}`).map((r) => r.id);
}
