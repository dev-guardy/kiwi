/**
 * The space this window is in (server: spaces/store.ts): a wiki of one's own, whose pages stand at /s/<id>/… as the
 * wiki's stand at /…. The same app draws both; which one it is drawing is in the address it was opened at and does
 * not change while the window lives, so going from the wiki into a space, or out of it, loads the page anew and
 * nothing read in one is left in the memory of the other.
 */
const AT = /^\/s\/([\w-]{1,64})(?=\/|$)/;

/** The space, or null for the wiki. */
export const SPACE: string | null =
  typeof window === 'undefined' ? null : (AT.exec(window.location.pathname)?.[1] ?? null);

/** What every address of this window begins with. */
export const BASE = SPACE ? `/s/${SPACE}` : '';

/** Asked of the server itself, wherever the window is: who is signed in, their account, their spaces, a file format's tables. */
const OF_THE_SERVER = /^\/api\/(?:auth|account|spaces|pdfjs)(?:[/?]|$)/;

/** An address of the API, or of a file it serves, as this window asks for it. */
export const at = (path: string): string => (BASE && !OF_THE_SERVER.test(path) ? `${BASE}${path}` : path);

/** The path a page is known by, without the space it is in; undefined for one outside this window's space. */
export function within(pathname: string): string | undefined {
  if (!BASE) return AT.test(pathname) ? undefined : pathname;
  if (pathname === BASE) return '/';
  return pathname.startsWith(`${BASE}/`) ? pathname.slice(BASE.length) : undefined;
}

/** Where a space's own pages begin, for a link into it. Followed as any link to another site is: the page is loaded anew. */
export const spaceAddress = (id: string, path = ''): string => `/s/${id}${path}`;
