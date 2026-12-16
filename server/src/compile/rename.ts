/**
 * Renaming a page in place. The topic takes the new name; each of its pages takes the title made of it, and
 * keeps the title it had as a name it answers to ('former'), so that links and addresses that used it still
 * lead there. No revision is written and the page's date of change stays as it was: the page says what it
 * said, under the name of what it covers. Links and the search index are brought up to date by the caller,
 * once for all the pages it renamed (links.ts relink, search/indexer.ts indexArticle).
 */
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** Rename a topic from `from` to `to`, and its pages with it. Returns the ids of the pages renamed. */
export async function renameTopic(topicId: string, from: string, to: string): Promise<string[]> {
  await sql`update topics set name = ${to}, name_norm = ${normName(to)} where id = ${topicId}`;
  const articles = await sql<
    { id: string; title: string }[]
  >`select id, title from articles where topic_id = ${topicId}`;
  const renamed: string[] = [];
  for (const a of articles) {
    // A section page is titled "<document>/<name>": only the name is changed.
    const title = a.title.endsWith(`/${from}`)
      ? `${a.title.slice(0, -from.length)}${to}`
      : a.title === from
        ? to
        : a.title;
    if (title === a.title) continue;
    await sql`update articles set title = ${title}, title_norm = ${normName(title)} where id = ${a.id}`;
    await sql`delete from article_names where article_id = ${a.id} and kind = 'title'`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${a.id}, ${title}, ${normName(title)}, 'title')
              on conflict (article_id, norm) do update set kind = 'title', name = excluded.name`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${a.id}, ${a.title}, ${normName(a.title)}, 'former')
              on conflict (article_id, norm) do nothing`;
    renamed.push(a.id);
  }
  return renamed;
}
