/**
 * Addresses of pages. An article lives at "/a/<id>-<title>": the id finds it, the title is
 * for people reading the address. The server builds the same address (server/src/api/seo.ts)
 * and sends an old or bare one on to it, so this must cut a title the same way.
 */
const SLUG_CHARS = 80;

export function slugOf(title: string): string {
  const slug = title
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return [...slug].slice(0, SLUG_CHARS).join('').replace(/-+$/, '');
}

export function articlePath(id: string, title: string): string {
  const slug = slugOf(title);
  return slug ? `/a/${id}-${slug}` : `/a/${id}`;
}

/** A post of the blog lives at "/blog/<id>-<title>", cut as the server cuts it (server/src/api/paths.ts, postPath). */
export function postPath(id: string, title: string): string {
  const slug = slugOf(title);
  return slug ? `/blog/${id}-${slug}` : `/blog/${id}`;
}

/** The id in the ":id" part of "/a/:id". Ids have no hyphen in them. */
export const articleId = (ref: string): string => ref.split('-', 1)[0]!;
