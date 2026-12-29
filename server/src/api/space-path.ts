/**
 * The space a request is made in, read from its address: what is inside a space is asked for at /s/<id>/api/… and
 * /s/<id>/mcp, as the wiki's own is at /api/… and /mcp (api/spaces.ts). Every address handed out in answer to such a
 * request begins with the space too (client.ts, requestBase), so that following one stays in it.
 */
import type { Context } from 'hono';
import { getPath } from 'hono/utils/url';

/** The start of an address inside a space, and the space it names. Only the API and the tools are answered there; the rest is the web app's. */
const INSIDE = /^\/s\/([\w-]{1,64})(?=\/(?:api\/|mcp$))/;

/** The path as the routes know it: without the space it is asked in. */
export const plainPath = (request: Request): string => getPath(request).replace(INSIDE, '');

/** The space a request is made in, by its address; undefined for the wiki. */
export const spaceOf = (c: Context): string | undefined => INSIDE.exec(getPath(c.req.raw))?.[1];

/** Where the pages of a space are, on this server. */
export const spacePath = (id: string): string => `/s/${id}`;
