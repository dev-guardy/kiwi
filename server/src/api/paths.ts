/**
 * The addresses of what the app shows: a page, a post, a thread. Pure; apart from the pages that build them
 * (api/seo.ts), so that whatever only needs an address can have it without the rest.
 */

const SLUG_CHARS = 80;

/**
 * A title as part of an address: letters and digits of any script kept, everything else a
 * hyphen. "가람시 당직 및 비상근무 규정/당직신고" → "가람시-당직-및-비상근무-규정-당직신고".
 */
export function slugOf(title: string): string {
  const slug = title
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return [...slug].slice(0, SLUG_CHARS).join('').replace(/-+$/, '');
}

/**
 * An article's address: its id, then its title for people to read. Only the id finds the
 * page, so a renamed page keeps working under its old address and is sent on to the new one.
 */
export const articlePath = (id: string, title: string): string => {
  const slug = slugOf(title);
  return slug ? `/a/${id}-${slug}` : `/a/${id}`;
};

/** A post's address: /blog/<page id>-<words of its title>. */
export const postPath = (id: string, title: string): string => {
  const slug = slugOf(title);
  return slug ? `/blog/${id}-${slug}` : `/blog/${id}`;
};

/**
 * A thread's address: /community/<board>/<thread id>-<words of its title>. As written, like every path here: it is
 * encoded where it becomes a URL (a board's slug holds no character a path reserves: social/boards.ts, boardSlug).
 */
export const threadPath = (board: string, id: string, title: string): string => {
  const slug = slugOf(title);
  return `/community/${board}/${slug ? `${id}-${slug}` : id}`;
};

/** The id in "/a/<id>-<slug>". Ids have no hyphen in them. */
export const idOfRef = (ref: string): string => ref.split('-', 1)[0]!;
