import { timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { compress } from 'hono/compress';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { canSee, ensureAudience, guestViewer, shownOnly, type Viewer } from '../auth/acl.ts';
import { readsWith, recordAccessChange } from '../auth/audit.ts';
import { FIRST_ADMIN_PASSWORD_MIN, makeFirstAdmin, wantsFirstAdmin } from '../auth/first-admin.ts';
import { handBack, handOver } from '../auth/handover.ts';
import { oidcEnabled, safeNext } from '../auth/oidc.ts';
import { platformViewer } from '../auth/platform.ts';
import { readableRefs, readableVersions } from '../auth/readable.ts';
import { forgetViewers, login, logout, SESSION_COOKIE, viewerFromToken } from '../auth/session.ts';
import { isAccessToken, viewerFromAccessToken } from '../auth/tokens.ts';
import { config } from '../config.ts';
import { DATABASE_RETRY_AFTER_S, databaseUnavailable, sql } from '../db.ts';
import { keepBackEditions } from '../drive/security.ts';
import { ensurePath } from '../drive/store.ts';
import { trashDays, trashFile, trashSource } from '../drive/trash.ts';
import { defaultLocale } from '../i18n/index.ts';
import { type PreflightFile, type PreflightItem, preflight } from '../ingest/preflight.ts';
import { removeUpload } from '../ingest/remove.ts';
import { retryExtraction } from '../ingest/retry.ts';
import { registerUpload } from '../ingest/upload.ts';
import { statusOf } from '../knowledge/status.ts';
import { recordingHealth, rerankEnabled, rerankHealth, writerSet } from '../llm/client.ts';
import { PICTURE_DIGITS, picturesIn } from '../parse/cell-pictures.ts';
import { acceptedExtensions, formatList } from '../parse/registry.ts';
import { UnsupportedFormat } from '../parse/types.ts';
import { hasDates, hasPeople } from '../people/store.ts';
import { casesFor, hasCases, kindsHeld } from '../records/store.ts';
import { searchChoices } from '../search/choices.ts';
import { otherWords } from '../search/elsewhere.ts';
import { plainText } from '../search/indexer.ts';
import { askedIn, sourceLanguages } from '../search/languages.ts';
import { SearchError } from '../search/os.ts';
import { filtersOf } from '../search/queries.ts';
import { search } from '../search/query.ts';
import { requestPage } from '../search/query-log.ts';
import { FORMER_VERTICALS, VERTICALS } from '../search/results.ts';
import { suggest } from '../search/suggest.ts';
import { inTurn } from '../search/turns.ts';
import { amendedNote } from '../segment/amended.ts';
import { mayEdit, mayHandIn, mayUpload } from '../settings.ts';
import { searchPosts, searchThreads } from '../social/search.ts';
import { fileCount } from '../spaces/files.ts';
import { enterSpace, mayMakeSpaces, spaceRules, spacesOf } from '../spaces/store.ts';
import { heaviest, THUMB_WIDTHS, thumbnail } from '../storage.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { used } from '../usage.ts';
import { Attempts } from '../util/attempts.ts';
import { localDay } from '../util/day.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { SORT_DIRECTIONS } from '../util/paging.ts';
import { forgetKept } from '../util/scoped.ts';
import { normName, openingWords } from '../util/text.ts';
import { drawnPage, findInPages, locateInPages, PagesFailure, pagePicture, pagesOf } from '../view/pages.ts';
import { wantsZone } from '../zone.ts';
import { account } from './account.ts';
import { admin, audienceName } from './admin.ts';
import { adminOps } from './admin-ops.ts';
import {
  agentOpen,
  agentSearch,
  agentSearchText,
  asFound,
  HOLE_NOTE,
  passagesFor,
  placeNotes,
  textGiven,
  withYears,
} from './agent.ts';
import { REPLY_TOKENS, writeAnswer } from './answer.ts';
import { mayAsk } from './asks.ts';
import { calendar, datesOf, datesSuggested } from './calendar.ts';
import { cases, casesNamedIn } from './cases.ts';
import { clientAddress, requestHost, requestProto } from './client.ts';
import { type Env, Refuse, refuse, refused, speak, worded } from './context.ts';
import { listDisagreements } from './disagreements.ts';
import { drive } from './drive.ts';
import { edit } from './edit.ts';
import { editorialAdmin } from './editorial.ts';
import { editorsAdmin } from './editors.ts';
import { exporter } from './export.ts';
import { loginOf, password, readBody, text } from './input.ts';
import { knowledge } from './knowledge.ts';
import { mcpPost } from './mcp.ts';
import { modelsAdmin } from './models.ts';
import { office } from './office.ts';
import { signIn } from './oidc.ts';
import { formatWanted, pageData } from './page-formats.ts';
import { people, peopleListedBy, peopleNamedIn, peopleSuggested, peopleTitled } from './people.ts';
import { popular } from './popular.ts';
import { readRightsChanged } from './read-rights.ts';
import { reader } from './reader.ts';
import { aiAdmin, review } from './review.ts';
import { sampleAdmin } from './sample.ts';
import { baseUrl, pages } from './seo.ts';
import { social } from './social.ts';
import { sourcesAdmin } from './sources-admin.ts';
import { plainPath, spaceOf } from './space-path.ts';
import { spaceMay, spaces, spacesAdmin } from './spaces.ts';
import { opensFile, sendStored } from './stored.ts';
import { pdfjsAsset, playedAs, printedForm, viewOf } from './view.ts';
import {
  articleHistory,
  collectionsParam,
  compareVersion,
  DOCUMENT_SORTS,
  documentVisible,
  homeEvents,
  latestChanges,
  listDocuments,
  loadArticle,
  loadDocument,
  mayRemove,
  pipelineStatus,
  RECENT_BY,
  RECENT_SHOWS,
  readableCollections,
  readingNow,
  recentEvents,
  resolveNames,
  wikiOverview,
} from './views.ts';
import { webAdmin, webIntake } from './web-intake.ts';
import { wiki } from './wiki.ts';

const COOKIE = SESSION_COOKIE;
/** A megabyte, for saying a limit given in bytes the way it was set (PARSE_MAX_FILE_MB). */
const MB = 1024 * 1024;

// What is asked inside a space (/s/<id>/api/…) is answered by the same routes as the wiki's own (api/spaces.ts).
export const app = new Hono<Env>({ getPath: plainPath });

app.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  // The database restarting is not a fault of the request: the client is told to come back, and
  // the pool connects again on the next query.
  if (databaseUnavailable(e)) {
    log.warn('request failed: database unavailable', { path: c.req.path, error: errorMessage(e) });
    c.header('Retry-After', String(DATABASE_RETRY_AFTER_S));
    return refuse(c, 503, 'error.unavailable');
  }
  if (e instanceof SearchError && e.passing) {
    log.warn('request failed: search unavailable', { path: c.req.path, error: errorMessage(e) });
    c.header('Retry-After', String(DATABASE_RETRY_AFTER_S));
    return refuse(c, 503, 'error.unavailable');
  }
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

// Before anything answers: every answer, a refusal included, is in the language the request asked for.
app.use('*', speak);
// Pages, JSON and text go compressed to a browser that takes it: a source's passages come to a fifth of their size.
// Streams of events are left as they are (they must arrive as they are written), and so is anything already compressed.
app.use('*', compress());

const notFound = (c: Context) => refuse(c, 404, 'error.notFound');

const safeHost = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return '';
  }
};

/** A header value as text. Some platforms send non-ASCII values as "b64:" followed by Base64 of the UTF-8 text. */
function headerText(value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  return v.startsWith('b64:') ? Buffer.from(v.slice(4), 'base64').toString('utf8').trim() : v;
}

/**
 * The requests a platform holding the service token may make for its users: the MCP endpoint and the agent API,
 * reading (search, pages, sources, their files and pictures, the person and the collections they read), and handing
 * files in. Anything else (the console, the drive, exports, settings, editing and approving, other people's
 * accounts) is a person's own to do, signed in, and is refused to the token whoever it names.
 */
const PLATFORM_READS = [
  /^\/api\/agent\//,
  /^\/api\/(?:search|suggest|answer|me|collections|cases|people|units|calendar|spaces|health)$/,
  /^\/api\/spaces\/(?:people|[\w-]+)$/,
  /^\/api\/(?:articles|documents|segments|media|versions|community|people)\//,
];
const PLATFORM_WRITES = [/^\/api\/collections\/[^/]+\/(?:upload|preflight)$/, /^\/api\/versions\/[^/]+\/reparse$/];
export function platformMay(method: string, path: string, inside = false): boolean {
  if (path === '/mcp') return true;
  // Inside a space, all a member may do in it (spaces.ts, spaceMay): that is asked for the person named, by their role.
  if (inside) return true;
  if (method === 'GET' || method === 'HEAD') return PLATFORM_READS.some((r) => r.test(path));
  // A person's own spaces are theirs to keep through the platform: made, named, shared, filled and taken away.
  if (/^\/api\/spaces(?:\/|$)/.test(path)) return true;
  if ((method === 'POST' || method === 'DELETE') && path === '/api/handover') return true;
  return method === 'POST' && PLATFORM_WRITES.some((r) => r.test(path));
}

/** What a person's own token opens (auth/tokens.ts): what they read, and nothing that changes anything. */
export const tokenMay = (method: string, path: string): boolean =>
  path === '/mcp' || ((method === 'GET' || method === 'HEAD') && PLATFORM_READS.some((r) => r.test(path)));

function isServiceToken(candidate: string): boolean {
  const expected = config.serviceToken;
  if (!expected || expected.length < 24) return false; // unset, or too short to be a secret
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ───────────────────────── session ─────────────────────────

/** How long the health check waits for the database: a host that drops packets would otherwise hold it for the connect timeout. */
const HEALTH_DB_MS = 3000;

app.get('/api/health', async (c) => {
  // Model calls whose spend could not be recorded by this process (llm/client.ts): a count, never their contents.
  const spend = recordingHealth();
  const spend_records = {
    failed: spend.failed,
    in_a_row: spend.inARow,
    calls_stopped: spend.stopped,
    last_at: spend.lastAt,
  };
  let timer: NodeJS.Timeout | undefined;
  const db = await Promise.race([
    sql`select 1`.then(() => 'up' as const),
    new Promise<'down'>((done) => (timer = setTimeout(() => done('down'), HEALTH_DB_MS))),
  ])
    .catch(() => 'down' as const)
    .finally(() => clearTimeout(timer));
  if (db === 'down') {
    c.header('Retry-After', String(DATABASE_RETRY_AFTER_S));
    return c.json({ ok: false, db, spend_records }, 503);
  }
  // The reranker as this process last found it: a search without it still answers, with its own order and no
  // judgement of each passage (`degraded: ["order"]`). Counts and times only, not where the servers are.
  const servers = rerankHealth();
  const failing = servers.filter((x) => x.failed_at && (!x.ok_at || x.failed_at > x.ok_at));
  const rerank = rerankEnabled()
    ? {
        servers: servers.length,
        failing: failing.length,
        last_ok_at: Math.max(0, ...servers.map((x) => x.ok_at ?? 0)) || null,
        last_failed_at: Math.max(0, ...servers.map((x) => x.failed_at ?? 0)) || null,
        ...(failing[0]?.error ? { error: failing[0].error.replace(/https?:\/\/\S+/g, '') } : {}),
      }
    : null;
  return c.json({ ok: !spend.stopped, db, spend_records, rerank });
});

/**
 * Sign-in attempts that fail, per client and login, a minute at a time. The client is the
 * connection's address, or the one a trusted proxy reports (client.ts): a header the client
 * writes itself does not make it someone else.
 */
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_ATTEMPTS = 8;
/** Clients and logins remembered at once; the oldest windows are forgotten first (util/attempts.ts). */
const LOGIN_KEYS_MAX = 20_000;
const failedLogins = new Attempts(LOGIN_WINDOW_MS, LOGIN_KEYS_MAX);

/**
 * A request that signs someone in comes from this site's own pages, with JSON: a page elsewhere cannot sign a visitor
 * in as someone else (a form posting text/plain shaped like JSON would otherwise be read as a sign-in).
 */
function refuseForeign(c: Context): Response | undefined {
  const origin = c.req.header('origin');
  const host = requestHost(c);
  if (origin && host && safeHost(origin) !== host) return refuse(c, 403, 'auth.forbidden');
  if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return refuse(c, 400, 'error.badRequest');
  return undefined;
}

function signedIn(c: Context, session: { token: string; viewer: Viewer }): Response {
  setCookie(c, COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: config.sessionDays * 86400,
    secure: requestProto(c) === 'https',
  });
  return c.json({ user: publicUser(session.viewer) });
}

app.post('/api/auth/login', async (c) => {
  const foreign = refuseForeign(c);
  if (foreign) return foreign;
  const body = (await c.req.json().catch(() => ({}))) as { login?: string; password?: string };
  const who = `${clientAddress(c)}|${(body.login ?? '').trim().toLowerCase()}`;
  // Counted before the password is checked, so that many tries sent at once are counted as many: counted after,
  // all of them would pass the count before the first failed.
  if (failedLogins.add(who) > LOGIN_ATTEMPTS) return refuse(c, 429, 'auth.tooMany');
  // With single sign-on as the only way in, a password still opens a local administrator's account: the way back in when the provider is down.
  const res =
    body.login && body.password
      ? await login(body.login.trim(), body.password, { adminsOnly: config.oidc.only && oidcEnabled() })
      : undefined;
  if (!res) return refuse(c, 401, 'auth.wrong');
  failedLogins.forget(who);
  return signedIn(c, res);
});

/** Told to someone not signed in while nobody administers this installation: the first to open it makes themselves the administrator. */
const firstAdminWanted = async (): Promise<{ setup?: { password_min: number } }> =>
  (await wantsFirstAdmin()) ? { setup: { password_min: FIRST_ADMIN_PASSWORD_MIN } } : {};

// The first administrator, made by whoever opens a new installation (auth/first-admin.ts).
app.post('/api/auth/setup', async (c) => {
  const foreign = refuseForeign(c);
  if (foreign) return foreign;
  if (!(await wantsFirstAdmin())) return refuse(c, 409, 'setup.done');
  try {
    const b = await readBody(c);
    const loginName = loginOf(b.login);
    const session = await makeFirstAdmin({
      login: loginName,
      name: b.name === undefined || b.name === '' ? loginName : text(b.name, 'field.name', 1, 80),
      password: password(b.password, FIRST_ADMIN_PASSWORD_MIN),
    });
    return session ? signedIn(c, session) : refuse(c, 409, 'setup.done');
  } catch (e) {
    if (e instanceof Refuse) return refused(c, e);
    throw e;
  }
});

const publicUser = (v: Viewer) =>
  v.guest
    ? null
    : {
        id: v.userId,
        login: v.login,
        name: v.name,
        is_admin: v.isAdmin,
        ...(v.readsAll ? { reads_all: true } : { clearance: v.clearance }),
      };

/** What only a signed-in person may ask for, whatever the method. */
const MEMBERS_ONLY = /^\/api\/(?:pipeline|collections|spaces|admin|account|auth\/logout)(?:\/|$)/;

/**
 * Whether this request may be served to someone who has not signed in: reading, and
 * the posts that are reads in disguise (a report that a page was read or a result opened, an MCP call).
 */
function openToGuests(c: Context): boolean {
  if (!config.guestAccess) return false;
  const path = c.req.path;
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return !MEMBERS_ONLY.test(path);
  return c.req.method === 'POST' && (path === '/api/click' || path === '/api/seen' || path === '/mcp');
}

/**
 * Who is asking. Five ways in:
 *  - nothing at all, when guest access is on: a guest, who reads what is open to all,
 *  - a session cookie (the web app),
 *  - a session token as a bearer (scripts),
 *  - a token a person made for their own tools, which reads as they would and does nothing else,
 *  - the service token plus `X-KiWi-User: <login>`: a trusted platform (the chat
 *    server) acting for one of its signed-in users. The platform vouches for who
 *    the user is; what that user may read is still decided here.
 */
const authenticate: MiddlewareHandler<Env> = async (c, next) => {
  if (
    c.req.path === '/api/auth/login' ||
    c.req.path === '/api/auth/setup' ||
    c.req.path === '/api/health' ||
    c.req.path === '/api/auth/providers' ||
    c.req.path.startsWith('/api/auth/oidc/') ||
    // pdf.js's character maps and fonts: the same files for everyone, and nothing of anyone's.
    c.req.path.startsWith('/api/pdfjs/')
  )
    return next();
  const bearer = c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
  const origin = c.req.header('origin');
  const host = requestHost(c);
  const foreign = !!origin && !!host && safeHost(origin) !== host;
  let viewer: Viewer | undefined;
  let token = bearer || getCookie(c, COOKIE);
  const platform = !!bearer && isServiceToken(bearer);
  const space = spaceOf(c);
  if (platform) {
    // A browser never holds the service token; a request carrying it from a web page is not the platform.
    if (origin) return refuse(c, 403, 'auth.forbidden');
    const onBehalfOf = headerText(c.req.header('x-kiwi-user'));
    // The platform names the user it acts for. With no name it is asking as a guest, never as itself.
    viewer = onBehalfOf
      ? await platformViewer(onBehalfOf, headerText(c.req.header('x-kiwi-name')))
      : openToGuests(c)
        ? await guestViewer()
        : undefined;
    if (!viewer) return refuse(c, 403, onBehalfOf ? 'auth.unknownUser' : 'auth.nameUser');
    // What a platform does for its users, and only that: whoever holds the token cannot reach the console, the drive,
    // the exports or anyone's account, as no person it names, administrators included.
    if (!platformMay(c.req.method, c.req.path, !!space)) return refuse(c, 403, 'auth.forbidden');
    token = '';
  } else if (bearer && isAccessToken(bearer)) {
    if (foreign || !config.personalTokens || !tokenMay(c.req.method, c.req.path))
      return refuse(c, 403, 'auth.forbidden');
    viewer = await viewerFromAccessToken(bearer);
    if (!viewer) return refuse(c, 401, 'auth.tokenEnded');
    token = '';
  } else {
    viewer = await viewerFromToken(token);
    if (!viewer || !token) {
      if (!openToGuests(c))
        return refuse(c, 401, 'auth.signIn', undefined, c.req.path === '/api/me' ? await firstAdminWanted() : {});
      viewer = await guestViewer();
      token = '';
    }
    // Requests that change state must come from this origin (cookie sessions). The
    // MCP endpoint refuses other origins outright, whatever the method.
    if (foreign && (c.req.path === '/mcp' || (!bearer && c.req.method !== 'GET' && c.req.method !== 'HEAD')))
      return refuse(c, 403, 'auth.forbidden');
  }
  if (space) {
    // Inside a space: the same person, who reads what is in it and nothing else (auth/acl.ts, inSpace). To anyone who
    // may not go in, it is not there; nor is what the wiki has and a space does not.
    const inside = viewer.guest ? undefined : await enterSpace(viewer, space);
    if (!inside || !spaceMay(c.req.method, c.req.path)) return refuse(c, 404, 'error.notFound');
    viewer = inside;
  }
  c.set('viewer', viewer);
  c.set('token', token);
  c.set('platform', platform);
  return next();
};
// Which ways to sign in exist, and single sign-on: open before there is a session, like the login above.
app.route('/api/auth', signIn);
app.use('/api/*', authenticate);
app.use('/mcp', authenticate);

/**
 * A platform sends the person it acts for on to a page here (auth/handover.ts): the address to send their browser to,
 * which signs them in on the way, or the page itself where they are to sign in themselves.
 */
app.post('/api/handover', async (c) => {
  if (!c.get('platform')) return refuse(c, 403, 'auth.forbidden');
  const path = safeNext(text((await readBody(c)).path, 'field.address', 1, 2000));
  const code = await handOver(c.get('viewer'), path);
  return c.json({ path: code ? `/api/auth/from/${code}` : path, signs_in: !!code });
});
/** They have signed out at the platform: the sessions it opened for them here end with it. */
app.delete('/api/handover', async (c) => {
  if (!c.get('platform')) return refuse(c, 403, 'auth.forbidden');
  return c.json({ ended: await handBack(c.get('viewer')) });
});

app.post('/api/auth/logout', async (c) => {
  await logout(c.get('token'));
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

// A person's own password and tokens: see account.ts.
app.route('/api/account', account);
// Their spaces: see spaces.ts. What is inside one is asked for at /s/<id>/api/….
app.route('/api/spaces', spaces);
app.route('/api/admin/spaces', spacesAdmin);

/** The space a request is made in, or else whether there is anything to show under "spaces". */
async function spacesNow(viewer: Viewer) {
  if (viewer.space) return { space: viewer.space };
  if (viewer.guest) return {};
  return { spaces: (await mayMakeSpaces(viewer)) || (await spacesOf(viewer)).length > 0 };
}

app.get('/api/me', async (c) =>
  c.json({
    user: publicUser(c.get('viewer')),
    guest_access: config.guestAccess,
    can_upload: await mayUpload(c.get('viewer')),
    // Hand files in to what is not filed yet (settings.ts): everyone who may upload, and members when it is opened to them.
    can_hand_in: await mayHandIn(c.get('viewer')),
    can_edit: await mayEdit(c.get('viewer')),
    // Whether there is a model to write the short answer beside the results with.
    answers: writerSet(),
    // Whether any of their sources reports a case (api/cases.ts): the bar has that place only for those who do.
    cases: await hasCases(c.get('viewer')),
    // Whether they name anybody who works here (api/people.ts).
    people: await hasPeople(c.get('viewer')),
    // Whether they name a day for anything (api/calendar.ts).
    dates: await hasDates(c.get('viewer')),
    // The space the page is in, and whether the person has any, or may make one: the bar has that place only then.
    ...(await spacesNow(c.get('viewer'))),
    locale: defaultLocale(),
    ...(c.get('viewer').guest ? await firstAdminWanted() : {}),
    // Where this installation stands is not known yet: an administrator's browser is asked (zone.ts).
    ...(c.get('viewer').isAdmin && (await wantsZone()) ? { zone_wanted: true } : {}),
  }),
);

// ───────────────────────── search ─────────────────────────

app.get('/api/search', async (c) => {
  // A tab of an earlier version ('changes', 'research') is the wiki's now.
  const asked = c.req.query('v') ?? 'all';
  const vertical = VERTICALS.find((x) => x === asked) ?? FORMER_VERTICALS[asked] ?? 'all';
  const viewer = c.get('viewer');
  const q = c.req.query('q') ?? '';
  const page = Number(c.req.query('page') ?? 1) || 1;
  const size = Number(c.req.query('size') ?? 10) || 10;
  if (vertical === 'community') {
    const found = await searchThreads(viewer, q, { size, from: (page - 1) * size });
    return c.json({
      q,
      vertical,
      total: found.total,
      hits: [],
      threads: found.hits,
      choices: await searchChoices(viewer),
    });
  }
  const request = {
    q,
    viewer,
    // ?collection=<id>&type=<doc type>&from=YYYY[-MM[-DD]]&to=…, as the address of the result page carries them.
    filters: filtersOf((name) => c.req.query(name)),
    locale: c.get('locale'),
    group: true,
  } as const;
  // Beside the first page of everything: what the blog and the community said of it, set apart from the wiki's results
  // as discussions are on a search engine's page, never ranked among them. Each is found by the query's words, whole,
  // and kept only where the cross-encoder finds it about the query (social/search.ts), asked beside the search itself.
  const besides = vertical === 'all' && page === 1 && !!q.trim();
  const [res, posts, threads, named, folk, dates] = await Promise.all([
    search({ ...request, vertical, page, size }),
    besides ? searchPosts(viewer, q, 3) : null,
    besides ? searchThreads(viewer, q, { size: 3, judged: true }) : null,
    besides ? casesNamedIn(viewer, q) : null,
    besides ? peopleNamedIn(viewer, q) : null,
    besides ? datesOf(viewer, q) : null,
  ]);
  const { timings, ...found } = res;
  if (timings)
    c.header(
      'Server-Timing',
      [...Object.entries(timings), ['total', res.took_ms]].map(([k, ms]) => `${k};dur=${ms}`).join(', '),
    );
  const brief = (hits: typeof res.hits) =>
    hits.map((h) => ({ ...h, passages: h.passages.map(({ text: _t, cites: _c, marked: _m, ...p }) => p) }));
  // Passage text is for agents and answers; the result page needs only the snippets. The page
  // also gets what it can offer to narrow the search to, so its controls arrive with the results.
  return c.json({
    ...found,
    hits: brief(res.hits),
    ...(posts?.length || threads?.hits.length ? { social: { posts: posts ?? [], threads: threads?.hits ?? [] } } : {}),
    ...(named ? { cases: named } : {}),
    ...(folk ? { people: folk } : {}),
    ...(dates ? { dates } : {}),
    choices: await searchChoices(viewer),
  });
});

app.get('/api/suggest', async (c) => {
  const [q, viewer] = [c.req.query('q') ?? '', c.get('viewer')];
  const [suggestions, folk, dates] = await Promise.all([
    suggest(q, viewer),
    peopleSuggested(viewer, q),
    datesSuggested(viewer, q),
  ]);
  return c.json({ suggestions, ...(folk.length ? { people: folk } : {}), ...(dates.length ? { dates } : {}) });
});

// A signed-in reader asks for a page on words that found none: counted as demand (search/query-log.ts). Nothing is written now.
app.post('/api/search/request', async (c) => {
  const viewer = c.get('viewer');
  if (viewer.guest) return refuse(c, 401, 'auth.signIn');
  const body = await c.req.json<{ q?: unknown }>().catch(() => ({}) as { q?: unknown });
  const q = typeof body.q === 'string' ? body.q.replace(/\s+/g, ' ').trim() : '';
  if (!q || q.length > 300) return refuse(c, 400, 'error.badRequest');
  return c.json({ outcome: await requestPage(viewer.userId, q) });
});

// What was read and which results were opened: see popular.ts.
app.route('/api', popular);

// A cited passage's neighbours and a page's current revision, for someone reading an article: see reader.ts.
app.route('/api', reader);

// The blog, the community, comments and votes: see social.ts. The wiki's front door: wiki.ts.
app.route('/api', social);
app.route('/api', knowledge);
app.route('/api', wiki);
app.route('/api', cases);
app.route('/api', people);
app.route('/api', calendar);

/**
 * How much source text the answer above the results is written from, in characters. Of 236
 * questions put as people put them, the place of the answer was in the first nine thousand for 91.9% and in twelve
 * thousand for 93.2%; more brought nothing until twice as much. A model with a short context window is given what fits beside the
 * instructions and the reply: a token is about a letter and a half of Korean.
 */
const ANSWER_CONTEXT_CHARS = 12_000;
const answerRoom = () =>
  Math.min(ANSWER_CONTEXT_CHARS, Math.max(3000, (config.llm.contextTokens - REPLY_TOKENS - 2600) * 1.5));
/** How much more is read when what was found does not answer and other words are tried (search/elsewhere.ts). */
const WIDER_CONTEXT_CHARS = 8000;
/** How much of each source a reader is shown at its number in the answer, in characters: a glance, not the passage. */
const ANSWER_EXCERPT_CHARS = 280;

/** A short answer written from the passages that bear on the question, streamed, with numbered sources. */
app.get('/api/answer', (c) => {
  const viewer = c.get('viewer');
  const t = c.get('t');
  const q = (c.req.query('q') ?? '').trim();
  // Each answer is a model call: counted per reader (api/asks.ts).
  const limited = !mayAsk(viewer, clientAddress(c));
  return streamSSE(c, async (stream) => {
    const abort = new AbortController();
    stream.onAbort(() => abort.abort());
    try {
      if (limited) {
        await stream.writeSSE({ event: 'sources', data: '[]' });
        await stream.writeSSE({
          event: 'error',
          data: JSON.stringify({ error: t(viewer.guest ? 'answer.limitedGuest' : 'answer.limited') }),
        });
        return;
      }
      // Written from the results the reader is looking at: narrowed the same way, and not logged
      // again (the search that drew the page was), so one search never counts twice as demand.
      // The passages an assistant would be given for the question (api/agent.ts, passagesFor): judged one by one,
      // best first, each whole or as the part that matched, under whose its source is. As many as the room holds.
      const filters = filtersOf((name) => c.req.query(name));
      const locale = c.get('locale');
      const found = await passagesFor(viewer, q, { size: 6, locale, filters, record: false });
      const sources: Array<{
        n: number;
        type: string;
        id: string;
        title: string;
        heading: string;
        anchor: string;
        segment_id?: string;
        excerpt: string;
      }> = [];
      // An article asked for by number that the source does not have, or whose source is not held, is said first: the
      // passages nearest to it would otherwise be answered from as if they were it.
      const notes = [...(found.catalogue ? [found.catalogue] : []), ...placeNotes(found.places)];
      const blocks: string[] = [];
      /** The numbers of those the wiki's own list came to: what a count told in the notes was counted from. */
      const counted: number[] = [];
      const given = new Set<string>();
      // With what the last amendment changed in it, where one did: the answer to "what changed" stands there.
      const withNote = (x: (typeof found.passages)[number]) =>
        `${withYears(textGiven(x).text)}${x.amended ? `\n${amendedNote(x.amended)}` : ''}`;
      /** The passages told under the next numbers, as many as the room holds; whether there were any. */
      const tell = (passages: typeof found.passages, room: number): boolean => {
        let budget = room;
        const before = sources.length;
        for (const p of passages) {
          // One too long for the room left comes as the part that answers, and where that is too long as well it gives way
          // to the shorter ones after it.
          const x = [p, asFound(p)].find((y) => y && withNote(y).length <= budget);
          if (!x) continue;
          const text = withNote(x);
          if (given.has(text)) continue;
          given.add(text);
          budget -= text.length;
          const n = sources.length + 1;
          sources.push({
            n,
            type: x.h.type,
            id: x.h.id,
            title: x.h.short_title,
            heading: x.p.heading,
            anchor: x.p.anchor,
            segment_id: x.p.segment_id,
            excerpt: openingWords(plainText(textGiven(x).text), ANSWER_EXCERPT_CHARS),
          });
          if (x.listed) counted.push(n);
          if (x.hole) notes.push(`${x.h.title} › ${x.p.heading}: ${HOLE_NOTE}`);
          if (x.note && !notes.includes(x.note)) notes.push(x.note);
          blocks.push(
            `[${n}] ${[x.p.source, x.h.title].filter(Boolean).join(' · ')}${x.p.heading ? ` › ${x.p.heading}` : ''}\n${text}`,
          );
        }
        return sources.length > before;
      };
      tell(found.passages, answerRoom());
      await stream.writeSSE({ event: 'sources', data: JSON.stringify(sources) });
      // What was found does not answer: looked for once more in other words (search/elsewhere.ts), and what is new told
      // under the numbers after those given.
      const widen = async () => {
        void stream.writeSSE({ event: 'widening', data: '{}' });
        const ways = await otherWords(
          q,
          found.searches,
          found.passages.map((p) => p.h.title),
          await sourceLanguages().catch(() => []),
        );
        const more = await Promise.all(
          ways.map((way) =>
            passagesFor(viewer, way, { size: 4, locale, filters, record: false, plan: false, listed: false }),
          ),
        );
        const passages = inTurn(
          more.map((m) => m.passages),
          (p) => textGiven(p).text,
          Number.POSITIVE_INFINITY,
        );
        if (!tell(passages, WIDER_CONTEXT_CHARS)) return undefined;
        await stream.writeSSE({ event: 'sources', data: JSON.stringify(sources) });
        return { passages: blocks, notes };
      };
      // Nothing at all: somebody asks in Russian of a book the wiki has in English.
      const nothing = sources.length === 0;
      if (nothing && !(await widen())) {
        await stream.writeSSE({ event: 'done', data: JSON.stringify({ empty: true }) });
        return;
      }
      const { empty } = await writeAnswer(
        {
          passages: [...blocks],
          notes: [...notes],
          question: q,
          today: localDay(),
          brief: found.brief,
          counted,
          groups: found.groups,
          language: askedIn(q),
        },
        (text) => void stream.writeSSE({ event: 'delta', data: JSON.stringify(text) }),
        // What was shown is written anew: a reader of the stream starts over (web, AnswerBox).
        () => void stream.writeSSE({ event: 'again', data: '{}' }),
        abort.signal,
        nothing ? undefined : widen,
      );
      for (const key of new Set(sources.map((x) => `${x.type}:${x.id}`)))
        used(key.startsWith('article:') ? 'article' : 'document', key.slice(key.indexOf(':') + 1), 'answer');
      await stream.writeSSE({ event: 'done', data: JSON.stringify(empty ? { empty: true } : {}) });
    } catch (e) {
      // A reader who leaves before the answer is written is no failure; anything else is.
      if (abort.signal.aborted) return log.debug('answer left unfinished', { error: errorMessage(e) });
      log.warn('answer failed', { error: errorMessage(e) });
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ error: t('answer.failed') }) });
    }
  });
});

// ───────────────────────── wiki ─────────────────────────

app.get('/api/wiki', async (c) => {
  const title = c.req.query('title') ?? '';
  const hit = (await resolveNames(c.get('viewer'), [title])).get(normName(title));
  return hit ? c.json(hit) : notFound(c);
});

app.get('/api/articles/:id', async (c) => {
  const seq = Number(c.req.query('seq')) || undefined;
  const viewer = c.get('viewer');
  const a = await loadArticle(viewer, c.req.param('id'), seq);
  // An old revision opened from the history is someone studying the history, not using the page.
  if (a && !seq) used('article', a.id, 'view');
  if (!a) return notFound(c);
  // How the page stands against the sources in force (knowledge/status.ts): shown with it, not after it.
  const type = a.kind === 'post' ? 'post' : 'page';
  const knowledge = seq ? null : ((await statusOf(viewer, type, [a.id])).get(a.id) ?? null);
  // The cases of the person or the matter a page is about: counted from the reader's own, now.
  // So are the people and the units its title names.
  // The overview of a list of people leaves them to the directory, and shows the way to them.
  const [named, folk] =
    !seq && a.kind === 'concept'
      ? await Promise.all([casesNamedIn(viewer, a.title, true), peopleTitled(viewer, a.title)])
      : [null, !seq && a.kind === 'doc' && a.document ? await peopleListedBy(viewer, a.document.id) : null];
  return c.json({ ...a, knowledge, cases: named, people: folk });
});

app.get('/api/articles/:id/history', async (c) => {
  const h = await articleHistory(c.get('viewer'), c.req.param('id'));
  return h ? c.json(h) : notFound(c);
});

/** A note for readers, or an instruction for the writer that is applied on the next rebuild. */
app.post('/api/articles/:id/notes', async (c) => {
  const viewer = c.get('viewer');
  const b = (await c.req.json().catch(() => ({}))) as { kind?: string; body?: string };
  const body = (b.body ?? '').trim().slice(0, 2000);
  const kind = b.kind === 'instruction' ? 'instruction' : 'note';
  if (!body) return refuse(c, 400, 'note.empty');
  const [a] = await sql<{ topic_id: string; required_audiences: string[]; level: number; status: string }[]>`
    select topic_id, required_audiences, level, status from articles where id = ${c.req.param('id')}`;
  if (!a || a.status === 'retired' || !canSee(viewer, a)) return notFound(c);
  if (kind === 'instruction' && !viewer.isAdmin) return refuse(c, 403, 'note.instructionAdmins');
  // Kept for the readers of this version of the page: those of another version do not see it, and an
  // instruction is applied only to versions its author may read and that are at least as closed (compile/write/task.ts).
  await sql`insert into pins (id, topic_id, kind, body, author, required_audiences, level)
            values (${randomId('pin')}, ${a.topic_id}, ${kind}, ${body}, ${`user:${viewer.userId}`}, ${a.required_audiences}, ${a.level})`;
  if (kind === 'instruction') {
    await sql`update topics set dirty = true, dirty_reasons = dirty_reasons || ${sql.json([{ type: 'instruction' }] as never)} where id = ${a.topic_id}`;
    await enqueueWrite(a.topic_id);
  }
  return c.json({ ok: true });
});

app.post('/api/articles/:id/rebuild', async (c) => {
  const viewer = c.get('viewer');
  if (!viewer.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  // Being an administrator does not include reading everything: an article the administrator cannot see does not exist for them.
  const [a] = await sql<
    {
      topic_id: string;
      required_audiences: string[];
      level: number;
      status: string;
      edited: boolean;
      locked: boolean;
    }[]
  >`
    select a.topic_id, a.required_audiences, a.level, a.status, coalesce(jsonb_exists(r.meta, 'human'), false) as edited, a.ai_mode = 'locked' as locked
    from articles a left join revisions r on r.id = a.current_revision_id where a.id = ${c.req.param('id')}`;
  if (!a || a.status === 'retired' || !canSee(viewer, a)) return notFound(c);
  // Writing the page again gives up the lines people wrote. That takes the administrator's word, said in the request.
  const b = (await c.req.json().catch(() => ({}))) as { discard_human?: unknown };
  const discardHuman = b.discard_human === true;
  if (a.edited && !discardHuman) return refuse(c, 409, 'page.humanEdited', {}, { needs: 'discard_human' });
  // A page locked against the agents is not written by them, ordered or not (compile/proposals.ts).
  if (a.locked) return refuse(c, 409, 'review.lockedRebuild');
  // An administrator pressing "write again" is an order like one given from the office.
  await enqueueWrite(
    a.topic_id,
    { force: true, ...(discardHuman ? { discardHuman: true } : {}) },
    { orderedBy: viewer.userId },
  );
  return c.json({ ok: true });
});

// ───────────────────────── sources ─────────────────────────

// One page of the list: ?q= part of a name or rule number, ?collection= its id, ?doc_type=,
// ?sort=name|used|cited|issued, ?dir=asc|desc, ?page= from 1, ?size=. Where in the drive (drive/): ?folder= a folder's
// id, or ?place=top (directly under the collection) or waiting (not filed yet).
app.get('/api/documents', async (c) => {
  const folder = c.req.query('folder');
  const place = c.req.query('place');
  return c.json(
    await listDocuments(c.get('viewer'), {
      q: c.req.query('q'),
      collection: c.req.query('collection') || undefined,
      docType: c.req.query('doc_type') || undefined,
      place: folder ? { folder } : place === 'top' || place === 'waiting' ? place : undefined,
      group: c.req.query('group') || undefined,
      sort: DOCUMENT_SORTS.find((x) => x === c.req.query('sort')),
      dir: SORT_DIRECTIONS.find((x) => x === c.req.query('dir')),
      page: Number(c.req.query('page')) || undefined,
      size: Number(c.req.query('size')) || undefined,
    }),
  );
});

app.get('/api/documents/:id', async (c) => {
  // `passages=0`: its facts alone, as its overview page shows them. That is not the source opened.
  const passages = c.req.query('passages') !== '0';
  const d = await loadDocument(c.get('viewer'), c.req.param('id'), c.req.query('version') || undefined, { passages });
  if (d && passages) used('document', d.id, 'view');
  return d ? c.json(d) : notFound(c);
});

// Put a document in the trash (drive/trash.ts): every page and revision written from it goes at once; the document and its
// files are kept there for the trash's days. For an administrator, or the person who uploaded all of it.
app.delete('/api/documents/:id', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const [d] = await sql<
    { audience_id: string; level: number }[]
  >`select audience_id, level from documents where id = ${id}`;
  if (!d || !canSee(viewer, { required_audiences: [d.audience_id], level: d.level })) return notFound(c);
  if (!(await mayRemove(viewer, id))) return refuse(c, 403, 'document.removeDenied');
  const trashed = await trashSource(id, viewer.userId);
  if (!trashed) return notFound(c);
  // The home page's figures and concept titles counted it.
  forgetKept();
  return c.json({
    removed: { title: trashed.title, articles: trashed.pages, rewritten: trashed.rewritten },
    trash: { id: trashed.id, days: await trashDays() },
  });
});

// Take one file out: an upload that never became a document (failed, or still waiting) is taken back; an edition of a
// source, or a source's only file, goes to the trash, and what is left of the source goes on without it.
app.delete('/api/versions/:id', async (c) => {
  const viewer = c.get('viewer');
  const [v] = await sql<
    { uploaded_by: string | null; document_id: string | null }[]
  >`select uploaded_by, document_id from document_versions where id = ${c.req.param('id')}`;
  // Only for those who may read it, its uploader included: whoever lost the right to read it may not act on it.
  if (
    !v ||
    !(viewer.isAdmin || (v.uploaded_by && v.uploaded_by === viewer.userId)) ||
    !(await readableVersions(viewer, [c.req.param('id')])).size
  )
    return notFound(c);
  if (v.document_id) {
    const trashed = await trashFile(c.req.param('id'), viewer.userId);
    if (!trashed) return notFound(c);
    forgetKept();
    return c.json({
      removed: { title: trashed.title, articles: trashed.pages, rewritten: trashed.rewritten },
      trash: { id: trashed.id, days: await trashDays() },
    });
  }
  return c.json({ removed: await removeUpload(c.req.param('id'), viewer.userId) });
});

// Read a file again from the original kept, without uploading it again (after a failure, or a reading in part).
app.post('/api/versions/:id/reparse', async (c) => {
  const viewer = c.get('viewer');
  const [v] = await sql<
    { uploaded_by: string | null }[]
  >`select uploaded_by from document_versions where id = ${c.req.param('id')}`;
  if (
    !v ||
    !(viewer.isAdmin || (v.uploaded_by && v.uploaded_by === viewer.userId)) ||
    !(await readableVersions(viewer, [c.req.param('id')])).size
  )
    return notFound(c);
  const { queued } = await retryExtraction([c.req.param('id')]);
  return c.json({ ok: true, queued: queued.length, message: c.get('t')('upload.reparse.queued') });
});

app.get('/api/versions/:id/compare', async (c) => {
  const r = await compareVersion(c.get('viewer'), c.req.param('id'));
  return r ? c.json(r) : notFound(c);
});

app.get('/api/pdfjs/:kind/:name', pdfjsAsset);

/**
 * A file as a reader is shown it (view.ts): a PDF as it is, a file LibreOffice can print as the PDF it prints, a
 * picture as itself, a recording to be played. 415 for a file with no printed form here: its text is shown instead.
 */
app.get('/api/versions/:id/view', async (c) => {
  const viewer = c.get('viewer');
  const [v] = await sql<
    {
      filename: string;
      storage_key: string;
      format: string;
      audience_id: string;
      level: number;
      document_id: string | null;
    }[]
  >`
    select v.filename, v.storage_key, v.format, v.document_id, coalesce(d.audience_id, col.audience_id) as audience_id, coalesce(d.level, col.level) as level
    from document_versions v join collections col on col.id = v.collection_id left join documents d on d.id = v.document_id where v.id = ${c.req.param('id')}`;
  if (!v || !(await readableVersions(viewer, [c.req.param('id')])).has(c.req.param('id'))) return notFound(c);
  const how = viewOf(v.format);
  const headers = { 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' };
  if (how === 'image') {
    const ext = v.filename.toLowerCase().split('.').pop() ?? '';
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext];
    if (!type) return c.json({ view: 'text' }, 415);
    used('document', v.document_id, 'view');
    return (await sendStored(c, v.storage_key, { ...headers, 'content-type': type })) ?? notFound(c);
  }
  if (how === 'recording') {
    if (opensFile(c)) used('document', v.document_id, 'view');
    return (await sendStored(c, v.storage_key, { ...headers, 'content-type': playedAs(v) })) ?? notFound(c);
  }
  const pdf = how === 'pdf' ? await printedForm(v) : undefined;
  if (!pdf) return c.json({ view: 'text' }, 415);
  if (opensFile(c)) used('document', v.document_id, 'view');
  const name = `${v.filename.replace(/\.[^.]+$/, '')}.pdf`;
  const sent = await sendStored(c, pdf, {
    ...headers,
    'content-type': 'application/pdf',
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  return sent ?? notFound(c);
});

/** A version a viewer may see, with what serving its file needs; undefined where they may not, or there is none. */
async function versionSeen(c: Context<Env>) {
  const [v] = await sql<
    {
      id: string;
      filename: string;
      storage_key: string;
      format: string;
      audience_id: string;
      level: number;
      document_id: string | null;
    }[]
  >`
    select v.id, v.filename, v.storage_key, v.format, v.document_id, coalesce(d.audience_id, col.audience_id) as audience_id, coalesce(d.level, col.level) as level
    from document_versions v join collections col on col.id = v.collection_id left join documents d on d.id = v.document_id where v.id = ${c.req.param('id') ?? ''}`;
  // Read as the file is: by its source's readers, or before it is one, by its collection's or its security folder's.
  return v && (await readableVersions(c.get('viewer'), [v.id])).has(v.id) ? v : undefined;
}

/** A JSON body as drawn pages send it: compressed where the reader's browser takes it, kept by it for a day. */
function pagesBody(c: Context<Env>, json: string) {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    // A version's bytes never change; whether this reader may have them is checked on every request.
    'cache-control': 'private, max-age=86400',
    vary: 'accept-encoding',
  };
  if (json.length > 1024 && /\bgzip\b/.test(c.req.header('accept-encoding') ?? ''))
    return c.body(new Uint8Array(gzipSync(json, { level: 6 })), 200, { ...headers, 'content-encoding': 'gzip' });
  return c.body(json, 200, headers);
}

/** Why a file's pages could not be shown: locked with a password (423), or not drawn (503: shown as text instead). */
function pagesFailed(c: Context<Env>, e: unknown) {
  if (e instanceof PagesFailure && e.why === 'locked') return c.json({ error: 'locked' }, 423);
  log.warn('pages could not be served', { error: errorMessage(e) });
  return c.json({ error: e instanceof PagesFailure ? e.why : 'engine' }, 503);
}

/**
 * An HWP or HWPX file's pages, drawn here as the reader comes to them (view/pages.ts): how many and their sizes;
 * a page (its drawing, its fonts, its text's place); a page's pictures; the pages a word stands on; the page a
 * passage starts on. 415 for a file shown otherwise.
 */
app.get('/api/versions/:id/pages', async (c) => {
  const v = await versionSeen(c);
  if (!v) return notFound(c);
  if (viewOf(v.format) !== 'pages') return c.json({ view: viewOf(v.format) }, 415);
  try {
    const manifest = await pagesOf(v);
    used('document', v.document_id, 'view');
    return pagesBody(c, JSON.stringify(manifest));
  } catch (e) {
    return pagesFailed(c, e);
  }
});

app.get('/api/versions/:id/pages/find', async (c) => {
  const v = await versionSeen(c);
  if (!v || viewOf(v.format) !== 'pages') return notFound(c);
  try {
    return c.json({ pages: await findInPages(v, (c.req.query('q') ?? '').slice(0, 200)) });
  } catch (e) {
    return pagesFailed(c, e);
  }
});

app.get('/api/versions/:id/pages/locate', async (c) => {
  const v = await versionSeen(c);
  if (!v || viewOf(v.format) !== 'pages') return notFound(c);
  try {
    return c.json({ page: await locateInPages(v, (c.req.query('text') ?? '').slice(0, 600)) });
  } catch (e) {
    return pagesFailed(c, e);
  }
});

app.get('/api/versions/:id/pages/:n{[0-9]{1,5}}', async (c) => {
  const v = await versionSeen(c);
  if (!v || viewOf(v.format) !== 'pages') return notFound(c);
  try {
    const json = await drawnPage(v, Number(c.req.param('n')));
    return json ? pagesBody(c, json) : notFound(c);
  } catch (e) {
    return pagesFailed(c, e);
  }
});

app.get('/api/versions/:id/pages/:n{[0-9]{1,5}}/pictures/:hash{[0-9a-f]{8,40}}', async (c) => {
  const v = await versionSeen(c);
  if (!v || viewOf(v.format) !== 'pages') return notFound(c);
  try {
    const p = await pagePicture(v, Number(c.req.param('n')), c.req.param('hash'));
    if (!p) return notFound(c);
    return c.body(new Uint8Array(p.bytes), 200, {
      'content-type': p.mime,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=86400',
      'content-security-policy': "default-src 'none'; sandbox",
    });
  } catch (e) {
    return pagesFailed(c, e);
  }
});

app.get('/api/versions/:id/file', async (c) => {
  const viewer = c.get('viewer');
  const [v] = await sql<
    {
      filename: string;
      storage_key: string;
      format: string;
      audience_id: string;
      level: number;
      document_id: string | null;
    }[]
  >`
    select v.filename, v.storage_key, v.format, v.document_id, coalesce(d.audience_id, col.audience_id) as audience_id, coalesce(d.level, col.level) as level
    from document_versions v join collections col on col.id = v.collection_id left join documents d on d.id = v.document_id where v.id = ${c.req.param('id')}`;
  if (!v || !(await readableVersions(viewer, [c.req.param('id')])).has(c.req.param('id'))) return notFound(c);
  if (opensFile(c)) used('document', v.document_id, 'download');
  const sent = await sendStored(c, v.storage_key, {
    'content-type': v.format === 'pdf' ? 'application/pdf' : 'application/octet-stream',
    'content-disposition': `${v.format === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(v.filename)}`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=3600',
  });
  return sent ?? notFound(c);
});

/**
 * The picture of a figure. It is asked for by segment, not by picture: the same picture
 * can sit in two documents with different readers, and it is the document that decides.
 */
app.get('/api/media/:segmentId', async (c) => {
  const [m] = await sql<MediaRow[]>`
    select m.id, m.storage_key, m.mime, m.width, m.bytes, d.audience_id, d.level
    from segments s join media m on m.id = s.media_id join documents d on d.id = s.document_id where s.id = ${c.req.param('segmentId')}`;
  return sendMedia(c, m);
});

/**
 * A picture standing in a table cell of a passage (parse/cell-pictures.ts, compile/table-pictures.ts). Only a picture
 * the passage's text names is given, on the passage's document's terms; digits that name two pictures name none.
 */
app.get('/api/media/:segmentId/:picture', async (c) => {
  const picture = c.req.param('picture').toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${PICTURE_DIGITS}}$`).test(picture)) return notFound(c);
  // The passage as it reads now: a page cites a passage of an earlier reading of its file by the id it had then (views.ts,
  // segmentsByIds), and shows the pictures of where it went.
  const [seg] = await sql<{ text: string; audience_id: string; level: number }[]>`
    select s.text, d.audience_id, d.level from segments s join documents d on d.id = s.document_id
    where s.id = passage_now(${c.req.param('segmentId')})`;
  if (!seg || !picturesIn(seg.text).includes(picture)) return notFound(c);
  const found = await sql<MediaRow[]>`
    select id, storage_key, mime, width, bytes, ${seg.audience_id} as audience_id, ${seg.level}::int as level
    from media where id like ${`${picture}%`} limit 2`;
  return sendMedia(c, found.length === 1 ? found[0] : undefined);
});

interface MediaRow {
  id: string;
  storage_key: string;
  mime: string;
  width: number;
  bytes: number;
  audience_id: string;
  level: number;
}

async function sendMedia(c: Context<Env>, m: MediaRow | undefined) {
  if (!m || !canSee(c.get('viewer'), { required_audiences: [m.audience_id], level: m.level })) return notFound(c);
  const w = Number(c.req.query('w'));
  let key = m.storage_key;
  let mime = m.mime;
  // Made smaller where it is much wider than asked for, and re-encoded where it is heavy whatever its width (a
  // screenshot kept as a PNG of a megabyte): never wider than it is.
  if (THUMB_WIDTHS.includes(w) && (m.width > w * 1.25 || m.bytes > heaviest(w))) {
    try {
      key = await thumbnail(m.id, m.storage_key, w);
      mime = 'image/webp';
    } catch (e) {
      log.warn('thumbnail failed, sending the picture as stored', { media: m.id, error: errorMessage(e) });
    }
  }
  const sent = await sendStored(c, key, {
    'content-type': mime,
    'x-content-type-options': 'nosniff',
    // The bytes behind a segment never change; whether this reader may have them is checked on every request.
    'cache-control': 'private, max-age=86400',
    'content-security-policy': "default-src 'none'; sandbox",
  });
  return sent ?? notFound(c);
}

app.get('/api/collections', async (c) => {
  const viewer = c.get('viewer');
  const rows = await sql<
    {
      id: string;
      name: string;
      description: string;
      audience_id: string;
      level: number;
      audience: string;
      everyone: boolean;
      documents: number;
    }[]
  >`
    select c.id, c.name, c.description, c.audience_id, c.level, a.name as audience, 'all' = any(a.principals) as everyone,
           -- Only the documents this reader may open are counted: a narrower document's being there is not told.
           (select count(*)::int from documents d where d.collection_id = c.id
              and ${documentVisible(viewer)}) as documents
    from collections c join audiences a on a.id = c.audience_id order by c.created_at`;
  const seen = rows.filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }));
  // For one who may hand files in, the folders made for it, with who will read what is dropped in each: the members
  // of its security groups, or with none the collection's readers (drive/security.ts).
  const inboxes =
    seen.length && (await mayHandIn(viewer))
      ? await sql<{ id: string; collection_id: string; name: string; groups: string[] }[]>`
          select f.id, f.collection_id, f.name,
                 coalesce((select array_agg(g.name order by g.name) from groups g where g.id = any(f.security)), '{}') as groups
          from folders f where f.area = 'inbox' and f.collection_id = any(${seen.map((r) => r.id)})
          order by f.name_norm, f.id`
      : undefined;
  return c.json({
    collections: seen.map(({ audience_id: _a, ...r }) => ({
      ...r,
      ...(inboxes
        ? {
            inboxes: inboxes
              .filter((f) => f.collection_id === r.id)
              .map((f) => ({
                id: f.id,
                name: f.name,
                readers: f.groups.length ? f.groups.join(' · ') : r.audience,
                everyone: f.groups.length === 0 && r.everyone,
              })),
          }
        : {}),
    })),
  });
});

app.post('/api/collections', async (c) => {
  const viewer = c.get('viewer');
  if (!viewer.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  const b = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    description?: string;
    principals?: string[];
    level?: number;
  };
  const name = (b.name ?? '').trim();
  const principals = (b.principals ?? ['all']).filter((p) => /^(all|members|group:[\w-]+|user:[\w-]+)$/.test(p));
  if (!name || principals.length === 0) return refuse(c, 400, 'collection.needNameReaders');
  const id = randomId('col');
  const level = Math.max(0, Math.min(9, Number(b.level) || 0));
  await sql.begin(async (tx) => {
    const audienceId = await ensureAudience(principals, audienceName(principals, name), tx);
    await tx`insert into collections (id, name, description, audience_id, level) values (${id}, ${name}, ${b.description ?? ''}, ${audienceId}, ${level})`;
    await recordAccessChange(tx, viewer, {
      action: 'collection.created',
      subject: { type: 'collection', id, name },
      own: readsWith(viewer, { principals, level }),
      after: { name, principals, level },
    });
  });
  readRightsChanged();
  return c.json({ id });
});

/** Reasons a file is refused that the person uploading it is told in their own language. */
const UNREADABLE = { format: 1, legacyOffice: 1, encrypted: 1, archive: 1, image: 1, notText: 1, tooLarge: 1 } as const;

app.post('/api/collections/:id/upload', async (c) => {
  const viewer = c.get('viewer');
  // What goes in decides what the wiki says. By default only administrators add files; an administrator may let
  // members hand files in to what is not filed yet, or add them anywhere (settings.ts, upload.by).
  if (!(await mayHandIn(viewer))) return refuse(c, 403, 'upload.adminsOnly');
  const arranges = await mayUpload(viewer);
  const [col] = await sql<
    { id: string; audience_id: string; level: number }[]
  >`select id, audience_id, level from collections where id = ${c.req.param('id')}`;
  if (!col || !canSee(viewer, { required_audiences: [col.audience_id], level: col.level })) return notFound(c);
  const form = await c.req.parseBody({ all: true });
  const raw = form.files ?? form.file;
  const files = (Array.isArray(raw) ? raw : [raw]).filter((f): f is File => f instanceof File);
  if (files.length === 0) return refuse(c, 400, 'upload.noFile');
  // Where it goes (drive/): a folder of this collection, and for a file out of a directory handed in whole, the folders
  // down to it ("A/B"), made where they are missing. A place a person chose is theirs. With neither, the agents file it.
  const field = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');
  const at = field(form.folder).trim();
  const path = field(form.path)
    .split('/')
    .map((x) => x.trim())
    .filter(Boolean);
  const [chosen] = at
    ? await sql<{ area: 'tree' | 'inbox' }[]>`select area from folders where id = ${at} and collection_id = ${col.id}`
    : [];
  if (at && !chosen) return notFound(c);
  // One who may only hand files in leaves them where they wait to be filed: loose, or in a folder made for handing
  // files in. Making folders, or putting a file in the agents' tree, is arranging the drive.
  if (!arranges && (path.length > 0 || chosen?.area === 'tree')) return refuse(c, 403, 'upload.unsortedOnly');
  const folderId = path.length ? await ensurePath(viewer.userId, col.id, at || null, path) : at || null;
  // Into the agents' tree: a person's placement. Into a folder where files are handed in: it waits to be filed,
  // marked with that folder's security groups (drive/security.ts).
  const [into] = folderId
    ? await sql<
        { area: 'tree' | 'inbox'; security: string[] }[]
      >`select area, security from folders where id = ${folderId}`
    : [];
  const placed = folderId !== null && into?.area !== 'inbox';
  // "shown=false": worked from and not shown (auth/acl.ts, keptAudience). What is in a space is its members' as it is.
  const keptBack = field(form.shown) === 'false' && !viewer.space;
  type Result = {
    filename: string;
    ok: boolean;
    duplicate?: boolean;
    version_id?: string;
    error?: string;
    members?: Result[];
  };
  const results: Result[] = [];
  // A space holds so many files (spaces/store.ts): what would be one too many is refused, and said, file by file.
  let room = viewer.space ? (await spaceRules()).files - (await fileCount(viewer.space.id)) : Number.POSITIVE_INFINITY;
  for (const f of files) {
    try {
      if (room <= 0) throw new Refuse(409, 'space.full', { most: (await spaceRules()).files });
      // The largest file the reader will open (PARSE_MAX_FILE_MB): a larger one could never become a source.
      if (f.size > config.parse.maxFileBytes)
        throw new Refuse(400, 'upload.tooLarge', { mb: Math.round(config.parse.maxFileBytes / MB) });
      const r = await registerUpload({
        collectionId: col.id,
        filename: f.name,
        data: new Uint8Array(await f.arrayBuffer()),
        userId: viewer.userId,
        mime: f.type || undefined,
        // What a person puts in a space lies where they put it: no agent files there.
        ...(placed || viewer.space ? { folderId, filedBy: 'person' as const } : {}),
        ...(into?.area === 'inbox' ? { folderId, security: into.security } : {}),
        ...(arranges ? {} : { handIn: true }),
        ...(c.get('platform') ? { platform: true } : {}),
        ...(keptBack ? { keptBack: true } : {}),
      });
      // Here already, and now not to be shown: so it is from now on, where whoever says so may arrange the drive.
      const again = [r, ...(r.members ?? [])].flatMap((x) => (x.duplicate && x.versionId ? [x.versionId] : []));
      if (keptBack && arranges && again.length) {
        await keepBackEditions(viewer, again);
        readRightsChanged();
        forgetKept();
      }
      // The same bytes already here, as a source this person may not read: they are told it is here, not which it is.
      const hidden = await unreadableDuplicates(viewer, [
        ...(r.duplicate && r.versionId ? [r.versionId] : []),
        ...(r.members ?? []).flatMap((m) => (m.duplicate && m.versionId ? [m.versionId] : [])),
      ]);
      // A ZIP's documents and a mail's attachments are uploads of their own, listed under it.
      const members = r.members?.map(
        (m): Result => ({
          filename: m.filename,
          ok: m.ok,
          duplicate: m.duplicate,
          version_id: m.versionId && !hidden.has(m.versionId) ? m.versionId : undefined,
          error:
            m.reason && m.reason in UNREADABLE
              ? c.get('t')(`upload.unreadable.${m.reason as keyof typeof UNREADABLE}`)
              : m.error,
        }),
      );
      if (!r.duplicate) room -= Math.max(1, r.members?.filter((m) => m.ok && !m.duplicate).length ?? 1);
      results.push({
        filename: f.name,
        ok: true,
        duplicate: r.duplicate,
        version_id: r.versionId && !hidden.has(r.versionId) ? r.versionId : undefined,
        ...(members ? { members } : {}),
      });
    } catch (e) {
      results.push({
        filename: f.name,
        ok: false,
        error:
          e instanceof Refuse
            ? worded(c.get('t'), e.key, e.vars)
            : e instanceof UnsupportedFormat
              ? c.get('t')(`upload.unreadable.${e.reason}`)
              : errorMessage(e).slice(0, 200),
      });
    }
  }
  // Whoever handed these in, and administrators, hold an audience there may not have been before.
  if (keptBack) forgetViewers();
  return c.json({ results });
});

/** Of these files already in a collection, the ones the viewer may not read. */
async function unreadableDuplicates(viewer: Viewer, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const readable = await readableVersions(viewer, ids);
  return new Set(ids.filter((id) => !readable.has(id)));
}

// Before anything is stored: what would happen to each file of a batch (ingest/preflight.ts). The files are sent as for
// an upload (their bytes are looked at and dropped), or only described: {"files": [{"name", "size", "sha256"}]}.
app.post('/api/collections/:id/preflight', async (c) => {
  const viewer = c.get('viewer');
  if (!(await mayHandIn(viewer))) return refuse(c, 403, 'upload.adminsOnly');
  const [col] = await sql<
    { id: string; audience_id: string; level: number }[]
  >`select id, audience_id, level from collections where id = ${c.req.param('id')}`;
  if (!col || !canSee(viewer, { required_audiences: [col.audience_id], level: col.level })) return notFound(c);
  let files: PreflightFile[];
  if ((c.req.header('content-type') ?? '').includes('application/json')) {
    const body = (await c.req.json().catch(() => null)) as { files?: unknown } | null;
    if (!Array.isArray(body?.files)) return refuse(c, 400, 'error.badRequest');
    files = (body.files as Array<Record<string, unknown>>)
      .filter((f) => f && typeof f.name === 'string')
      .map((f) => ({
        name: f.name as string,
        ...(typeof f.size === 'number' ? { size: f.size } : {}),
        ...(typeof f.sha256 === 'string' ? { sha256: f.sha256 } : {}),
      }));
  } else {
    const form = await c.req.parseBody({ all: true });
    const raw = form.files ?? form.file;
    const sent = (Array.isArray(raw) ? raw : [raw]).filter((f): f is File => f instanceof File);
    files = await Promise.all(
      sent.map(async (f) =>
        f.size > config.parse.maxFileBytes
          ? { name: f.name, size: f.size }
          : { name: f.name, data: new Uint8Array(await f.arrayBuffer()) },
      ),
    );
  }
  if (files.length === 0) return refuse(c, 400, 'upload.noFile');
  const out = await preflight(col.id, files, viewer, { handIn: !(await mayUpload(viewer)) });
  if (!out) return notFound(c);
  const t = c.get('t');
  // Each file with what it says to the person uploading: why it would not be taken, and what would happen to it.
  const said = (i: PreflightItem): PreflightItem & { why?: string; notes: string[] } => {
    const notes: string[] = [];
    if (i.duplicate) notes.push(t('upload.preflight.duplicate', { title: i.duplicate.title ?? i.duplicate.filename }));
    if (i.repeated_in_batch)
      notes.push(t('upload.preflight.repeated', { name: i.repeated_in_batch.path ?? i.repeated_in_batch.name }));
    if (i.new_version_of) notes.push(t('upload.preflight.newVersion', { title: i.new_version_of.title }));
    if (i.previously_removed) notes.push(t('upload.preflight.removedBefore'));
    if (i.supported && i.vision === 'pages')
      notes.push(t(out.vision_available ? 'upload.preflight.visionPages' : 'upload.preflight.visionMissing'));
    if (i.supported && i.converter) notes.push(t('upload.preflight.converter', { to: i.converter.to.toUpperCase() }));
    if (i.supported && i.transcribed)
      notes.push(t(i.format === 'video' ? 'upload.preflight.transcribedVideo' : 'upload.preflight.transcribed'));
    const why = i.reason
      ? t(
          i.reason in UNREADABLE
            ? `upload.unreadable.${i.reason as keyof typeof UNREADABLE}`
            : `upload.preflight.${i.reason as Exclude<typeof i.reason, keyof typeof UNREADABLE>}`,
        )
      : undefined;
    return { ...i, ...(why ? { why } : {}), notes, ...(i.members ? { members: i.members.map(said) } : {}) };
  };
  const readers = out.collection.readers.everyone ? t('audience.all') : out.collection.readers.name;
  return c.json({
    ...out,
    items: out.items.map(said),
    // Three policies, each its own: keeping the files, writing from them, publishing what is written.
    texts: {
      keep: t('upload.preflight.keep', { collection: out.collection.name, readers }),
      write: t('upload.preflight.write'),
      publish: t(out.policy.publish === 'auto' ? 'upload.preflight.publishAuto' : 'upload.preflight.publishReview'),
    },
  });
});

// ───────────────────────── activity ─────────────────────────

app.get('/api/events', async (c) => {
  const viewer = c.get('viewer');
  const show = RECENT_SHOWS.find((x) => x === c.req.query('show')) ?? 'all';
  const by = RECENT_BY.find((x) => x === c.req.query('by'));
  const limit = Number(c.req.query('limit')) || 50;
  const before = c.req.query('before') || undefined;
  // One line per page, its latest change, for a short list (the wiki's front): no paging, nothing beside.
  if (c.req.query('distinct') === '1' && show === 'changes' && !before && !by)
    return c.json({ events: await latestChanges(viewer, Math.min(limit, 50)) });
  const events = await recentEvents(viewer, limit, before, show, { by });
  if ((show !== 'pages' && show !== 'changes') || by === 'people') return c.json({ events });
  // Page changes leave out the first drafts of pages and what maintenance runs rewrote; those of the same
  // stretch of the feed come beside, for the list to show as one line per run (views.ts, `drafts` and
  // `runs`). Both are the AI's work, so a list of what people did has neither.
  const after = events.length >= Math.min(200, limit) ? events.at(-1)?.id : undefined;
  const [drafts, runs] = await Promise.all([
    recentEvents(viewer, 500, before, 'drafts', { after }),
    recentEvents(viewer, 500, before, 'runs', { after }),
  ]);
  return c.json({ events, drafts, runs });
});

app.get('/api/pipeline', async (c) => c.json(await pipelineStatus(c.get('viewer'))));
app.get('/api/pipeline/reading', async (c) => c.json({ reading: await readingNow(c.get('viewer').space?.id) }));

// What can be uploaded: every format the server reads (parse/registry.ts), for the upload form's accept list.
app.get('/api/formats', (c) =>
  c.json({
    extensions: acceptedExtensions(),
    formats: formatList(),
    // What one upload may be, said before anything is chosen (the preflight says it again per batch).
    limits: {
      max_file_bytes: config.parse.maxFileBytes,
      archive_files: config.parse.archiveFiles,
      max_unpacked_bytes: config.parse.maxUnpackedBytes,
      mail_attachments: config.parse.mailAttachments,
    },
  }),
);

// Places where two documents say different things, among what this reader may read.
app.get('/api/disagreements', async (c) => c.json(await listDisagreements(c.get('viewer'))));

// The home page: counts, the concepts most linked to and what changed lately (page changes and
// sources taken in; not the first drafts of an import), narrowed to collections when asked.
app.get('/api/home', async (c) => {
  const viewer = c.get('viewer');
  const collections = collectionsParam(c.req.query('collection'));
  const [overview, events, choices] = await Promise.all([
    wikiOverview(viewer, collections),
    homeEvents(viewer, collections),
    readableCollections(viewer),
  ]);
  return c.json({ ...overview, events, collections: choices });
});

/** The sorts of cases the person's sources report (records/store.ts): what a platform may be asked about without a word that says so. */
app.get('/api/agent/records', async (c) => c.json({ records: kindsHeld(await casesFor(shownOnly(c.get('viewer')))) }));

// ───────────────────────── agents ─────────────────────────

/**
 * The two tools a chat assistant needs: search, and open what a result points to.
 * They run with the permissions of the person the assistant is working for, less the sources that are not shown.
 */
app.get('/api/agent/search', async (c) => {
  const [q, k, filters] = [
    c.req.query('q') ?? '',
    Number(c.req.query('k')) || 6,
    filtersOf((name) => c.req.query(name)),
  ];
  // The question the query was made of, as the MCP tool takes it (search/results.ts, `question`).
  const question = c.req.query('question')?.trim();
  // Read by the model while the reader has questions left this minute; past that, searched as asked (api/asks.ts).
  const opts = {
    ...(question ? { question } : {}),
    ...(c.req.query('tables') === 'false' ? { tables: false } : {}),
    ...(mayAsk(c.get('viewer'), clientAddress(c)) ? {} : { plan: false }),
  };
  // As text a model reads (`format=text`, what the MCP tool gives), or as data.
  if (c.req.query('format') === 'text')
    return c.text(
      (await agentSearchText(shownOnly(c.get('viewer')), q, k, baseUrl(c), filters, opts)) ??
        c.get('t')('agent.nothing', { query: q }),
    );
  return c.json(await agentSearch(shownOnly(c.get('viewer')), q, k, baseUrl(c), filters, opts));
});

app.get('/api/agent/open', async (c) => {
  const opened = await agentOpen(shownOnly(c.get('viewer')), c.req.query('ref') ?? '', baseUrl(c));
  return opened ? c.json(opened) : notFound(c);
});

/** Which of these refs the person may read: for a platform that keeps what somebody else was given (docs/API.md). */
app.get('/api/agent/readable', async (c) => {
  const refs = (c.req.query('refs') ?? '').split(',').filter(Boolean).slice(0, 200);
  return c.json({ readable: await readableRefs(shownOnly(c.get('viewer')), refs) });
});

app.post('/mcp', (c) => mcpPost(c, shownOnly(c.get('viewer')), () => mayAsk(c.get('viewer'), clientAddress(c))));
// No server-initiated stream is offered, and there is no session to end.
app.on(['GET', 'DELETE'], '/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));

// ───────────────────────── administration ─────────────────────────

// What the agents are doing, for anyone to watch: see office.ts.
app.route('/api/articles', edit);
// Proposals, a page's AI mode (review.ts).
app.route('/api', review);
app.route('/api/agents', office);
app.route('/api/drive', drive);

// Users, groups, collections and their readers, the task queue: see admin.ts.
// The AI editors' settings and work, before the rest of the console (review.ts).
app.route('/api/admin/ai', aiAdmin);
// What the AI editors found to write about across sources, and why (editorial.ts).
app.route('/api/admin/editorial', editorialAdmin);
// Sources corrected by a person: fields, relations, versions joined or kept apart (sources-admin.ts).
app.route('/api/admin/sources', sourcesAdmin);
// Web sources of a collection, and one address added by hand inside their allow-lists (api/web-intake.ts).
app.route('/api/admin/web', webAdmin);
app.route('/api', webIntake);
// Agents: their profiles, history, work, memory and trials (editors.ts). Runners are counted in admin.ts.
app.route('/api/admin/editors', editorsAdmin);
// How the installation is doing, the tasks and what they are about, settings history (admin-ops.ts).
app.route('/api/admin/ops', adminOps);
// The models the wiki writes and searches with: see models.ts.
app.route('/api/admin/models', modelsAdmin);
app.route('/api/admin/sample', sampleAdmin);
app.route('/api/admin', admin);

// Everything a person may read, as one archive to take away: see export.ts.
app.route('/api/export', exporter);

app.all('/api/*', (c) => notFound(c));

// A page as Markdown or JSON (/a/<id>.md, /a/<id>.json, /w/<name>.md, or its address asked for as
// text/markdown): see page-formats.ts. What a reader gets depends on who they are, so these pass the
// same check as the API; the HTML of the same addresses is the guest's, for everyone (seo.ts).
const asData = (c: Context<Env>) => !!formatWanted(decodeURIComponent(c.req.path), c.req.header('accept'));
app.on(
  'GET',
  ['/a/:ref', '/w/:name'],
  (c, next) => (asData(c) ? authenticate(c, next) : next()),
  (c, next) => (asData(c) ? pageData(c) : next()),
);

// Page addresses as HTML, for search engines and link previews: see seo.ts.
app.route('/', pages);
