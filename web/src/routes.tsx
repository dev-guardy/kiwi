/**
 * The pages, each in a file of its own that is fetched when somebody goes there, and the
 * way to fetch one ahead of time.
 *
 * A link the pointer rests on, the keyboard reaches or a finger touches is very likely the
 * next page. Its code and its first read are asked for then, so that the click finds both
 * already here: the page is drawn in the same frame instead of after two round trips. The same
 * is done once at start for the address the window opened on, beside "who am I".
 */
import { useEffect } from 'react';
import { articleId } from './address';
import { work } from './i18n';
import { type Loader, onDemand as page } from './on-demand';
import { peek, prefetch } from './reads';
import { SPACE, within } from './space';
import { localDay, plusDays } from './util';

/** The orders the list of sources can be put in, and the direction each starts in. ("issued" is the content date: ingest/timeline.ts.) */
export const DOCUMENT_ORDER = { name: 'asc', issued: 'desc', cited: 'desc' } as const;
export type DocumentSort = keyof typeof DOCUMENT_ORDER;

/**
 * Where the drive is showing (pages/drive): all of it is in the address, so a place can be shared and returned
 * to, and the back button walks back up through folders.
 */
export interface DocumentsWant {
  q: string;
  sort: DocumentSort;
  dir: 'asc' | 'desc';
  /** A collection's id, or '' for every collection. */
  collection: string;
  /** A folder's id in that collection, or '' for the top of the place. */
  folder: string;
  /**
   * Where in the collection: the folders the agents keep (''), the files handed in and not yet filed with the folders
   * that mark what is dropped in them with security groups ('waiting'), or the trash. Beside the collections, for an
   * administrator, lie the spaces people keep of their own ('spaces').
   */
  place: '' | 'waiting' | 'trash' | 'spaces';
  /** Every source marked with this security group, wherever it lies, in place of a folder. */
  group: string;
  /** What the agents read out of the sources at the place: its pictures or its tables, in place of the sources. */
  view: '' | 'figures' | 'tables';
  /** A document type, or '' for every type. */
  type: string;
  page: number;
}

const PLACES = ['waiting', 'trash', 'spaces'] as const;

/** Read from an address's query. Anything not said, or not understood, is the usual. */
export function documentsWant(params: URLSearchParams): DocumentsWant {
  const sort = (Object.keys(DOCUMENT_ORDER) as DocumentSort[]).find((id) => id === params.get('sort')) ?? 'name';
  const dir = params.get('dir');
  return {
    q: params.get('q') ?? '',
    sort,
    dir: dir === 'asc' || dir === 'desc' ? dir : DOCUMENT_ORDER[sort],
    collection: params.get('collection') ?? '',
    folder: params.get('folder') ?? '',
    place: PLACES.find((p) => p === params.get('place')) ?? '',
    group: params.get('group') ?? '',
    view: params.get('view') === 'figures' ? 'figures' : params.get('view') === 'tables' ? 'tables' : '',
    type: params.get('type') ?? '',
    page: Math.max(1, Math.trunc(Number(params.get('page'))) || 1),
  };
}

/** The address of a list: only what differs from the usual is written into it. */
export function documentsAddress(want: DocumentsWant): string {
  const out = new URLSearchParams();
  if (want.q) out.set('q', want.q);
  if (want.collection) out.set('collection', want.collection);
  if (want.folder) out.set('folder', want.folder);
  if (want.place) out.set('place', want.place);
  if (want.group) out.set('group', want.group);
  if (want.view) out.set('view', want.view);
  if (want.type) out.set('type', want.type);
  if (want.sort !== 'name') out.set('sort', want.sort);
  if (want.dir !== DOCUMENT_ORDER[want.sort]) out.set('dir', want.dir);
  if (want.page > 1) out.set('page', String(want.page));
  return `/docs${out.size ? `?${out}` : ''}`;
}

/**
 * The sources the drive shows at a place, as it asks for them: spelled here so that asking ahead asks for the same
 * thing. What is typed is looked for in the whole collection (in every one, with none chosen), wherever it lies.
 * None for the trash and the spaces, which are read apart, and for the collections side by side with nothing typed.
 */
export function documentsRead(want: DocumentsWant): string | null {
  if (want.place === 'trash' || want.place === 'spaces' || (want.view && !want.q && !want.place && !want.group))
    return null;
  if (!want.collection && !want.q && !want.group && want.place !== 'waiting') return null;
  const ask = new URLSearchParams({ q: want.q, sort: want.sort, dir: want.dir, page: String(want.page) });
  if (want.collection) ask.set('collection', want.collection);
  if (want.type) ask.set('doc_type', want.type);
  if (want.group) ask.set('group', want.group);
  else if (!want.q) {
    if (want.folder) ask.set('folder', want.folder);
    else if (want.place === 'waiting') ask.set('place', 'waiting');
    else ask.set('place', 'top');
  }
  return `/api/documents?${ask}`;
}

/** What the drive reads beside the sources at a place: the folders of every collection, and the trash when it is open. */
export const DRIVE_READ = '/api/drive';
export const TRASH_READ = '/api/drive/trash';

export const home = page(() => import('./pages/Home').then((m) => m.HomePage));
export const spaces = page(() => work(import('./pages/Spaces')).then((m) => m.SpacesPage));
/** The first page of a space (space.ts): its files and what is written from them. */
export const spaceHome = page(() => work(import('./pages/SpaceHome')).then((m) => m.SpaceHomePage));
export const search = page(() => import('./pages/Search').then((m) => m.SearchPage));
export const article = page(() => import('./pages/Article').then((m) => m.ArticlePage));
export const history = page(() => import('./pages/History').then((m) => m.HistoryPage));
export const review = page(() => work(import('./pages/Review')).then((m) => m.ReviewPage));
export const revisionDiff = page(() => import('./pages/History').then((m) => m.RevisionDiffPage));
export const edit = page(() => work(import('./pages/Edit')).then((m) => m.EditPage));
export const documents = page(() => work(import('./pages/drive/Drive')).then((m) => m.DrivePage));
export const documentPage = page(() => import('./pages/Document').then((m) => m.DocumentPage));
export const compare = page(() => import('./pages/Compare').then((m) => m.ComparePage));
export const files = page(() => work(import('./pages/Files')).then((m) => m.FilesPage));
export const cases = page(() => import('./pages/Cases').then((m) => m.CasesPage));
export const people = page(() => import('./pages/People').then((m) => m.PeoplePage));
export const person = page(() => import('./pages/Person').then((m) => m.PersonPage));
export const calendar = page(() => import('./pages/Calendar').then((m) => m.CalendarPage));
export const recent = page(() => import('./pages/Recent').then((m) => m.RecentPage));
export const office = page(() => work(import('./pages/Office')).then((m) => m.OfficePage));
export const admin = page(() => work(import('./pages/Admin')).then((m) => m.AdminPage));
export const account = page(() => work(import('./pages/Account')).then((m) => m.AccountPage));
export const wiki = page(() => import('./pages/Wiki').then((m) => m.WikiRedirect));
export const wikiHome = page(() => import('./pages/WikiHome').then((m) => m.WikiHomePage));
export const blog = page(() => import('./pages/Blog').then((m) => m.BlogPage));
export const community = page(() => import('./pages/Community').then((m) => m.CommunityPage));
export const thread = page(() => import('./pages/Thread').then((m) => m.ThreadPage));

/**
 * For an address: the page's file, and what the page reads first. The reads must be spelled
 * exactly as the page asks for them, or the page asks again. A search is never asked ahead of
 * time: the server counts what people search for.
 */
/** The wiki's front, narrowed to a kind of source where the address says so (server: api/seo.ts, wikiRead). */
export const wikiRead = (params: URLSearchParams): string =>
  `/api/wiki/front${params.get('kind') ? `?${new URLSearchParams({ kind: params.get('kind')! })}` : ''}`;

/**
 * The posts the blog asks for at an address: all, one blogger's, or under a tag, as many at once as the server gives
 * (server: api/social.ts). A category (`form`) is chosen among them on the page: the server does not narrow by it.
 * Spelled here so that asking ahead asks for the same.
 */
export function blogRead(params: URLSearchParams): string {
  const ask = new URLSearchParams();
  if (params.get('by')) ask.set('by', params.get('by')!);
  if (params.get('tag')) ask.set('tag', params.get('tag')!);
  // A category (a post's form) is narrowed on the server, so its pages are whole pages of that category.
  if (params.get('form')) ask.set('form', params.get('form')!);
  ask.set('size', '48');
  return `/api/blog?${ask}`;
}

/** What the list of cases is narrowed by, in the order it is said over the list (pages/Cases.tsx; server: api/cases.ts). */
export const CASES_BY = ['who', 'area', 'theme', 'office', 'kind', 'state', 'on', 'q'] as const;
/** The cases a list asks for, by what its address narrows them to. */
export function casesRead(params: URLSearchParams): string {
  const ask = new URLSearchParams();
  for (const k of CASES_BY) if (params.get(k)) ask.set(k, params.get(k)!);
  return `/api/cases${ask.size ? `?${ask}` : ''}`;
}

/** A person's spaces, and one of them with its files and members (server: api/spaces.ts). */
export const SPACES_READ = '/api/spaces';
export const spaceRead = (id: string): string => `/api/spaces/${id}`;
/** The people a list asks for: of a unit, or whoever the words are about (pages/People.tsx; server: api/people.ts). */
export function peopleRead(params: URLSearchParams): string {
  const ask = new URLSearchParams();
  for (const k of ['q', 'unit']) if (params.get(k)) ask.set(k, params.get(k)!);
  return `/api/people${ask.size ? `?${ask}` : ''}`;
}
/** Every unit, for the tree beside them. */
export const UNITS_READ = '/api/units';
/** One person, by name; and by an id, where several go by it. */
export const personRead = (name: string, params: URLSearchParams): string =>
  `/api/people/${encodeURIComponent(name)}${params.get('id') ? `?${new URLSearchParams({ id: params.get('id')! })}` : ''}`;

/** Days a calendar shows at first (server: api/calendar.ts, USUAL_DAYS), and as many more each time more is asked for. */
const CALENDAR_DAYS = 61;
export const calendarEnd = (from: string, times: number): string => plusDays(from, CALENDAR_DAYS * times);
/**
 * The days a calendar asks for: from the one in the address, or today where the reader is, for as long as it is shown
 * (pages/Calendar.tsx; server: api/calendar.ts).
 */
export function calendarRead(params: URLSearchParams, times = 1): string {
  const from = params.get('from') ?? localDay();
  // Until when is left open at first: what the words name is then looked for farther on, where it is not in these days.
  const ask = new URLSearchParams({ from, ...(times > 1 ? { to: calendarEnd(from, times) } : {}) });
  for (const k of ['q', 'unit']) if (params.get(k)) ask.set(k, params.get(k)!);
  return `/api/calendar?${ask}`;
}

/** What changed in what the wiki knows, as the first page lists it (pages/Home.tsx). Spelled here so that asking ahead asks for the same. */
export const KNOWLEDGE_READ = '/api/knowledge/feed?limit=8';

/** What comes next of what has a day, on the same page. */
export const COMING_READ = '/api/calendar/next';

/** The threads a board asks for at an address, in its order. */
export function threadsRead(board: string, params: URLSearchParams): string {
  const ask = new URLSearchParams({
    sort: params.get('sort') === 'new' || params.get('sort') === 'top' ? params.get('sort')! : 'hot',
  });
  if (board) ask.set('board', board);
  if (params.get('sort') === 'top' && params.get('t')) ask.set('t', params.get('t')!);
  return `/api/community/threads?${ask}`;
}

/** Whether the drive's reads may be asked ahead: it is the administrators' alone, and anyone else is refused them. */
let driveOpen = false;
export const openDrive = (open: boolean): void => {
  driveOpen = open;
};

const AHEAD: Array<[RegExp, Loader, ((m: RegExpExecArray, url: URL) => string[])?]> = [
  // The first page: its counts, the office it shows under the search box and what the wiki learned lately
  // (pages/Home.tsx, office/HomeOffice.tsx).
  SPACE
    ? [/^\/$/, spaceHome.load, () => [spaceRead(SPACE!)]]
    : [/^\/$/, home.load, () => ['/api/home', '/api/agents', KNOWLEDGE_READ]],
  [/^\/spaces$/, spaces.load, () => [SPACES_READ]],
  [/^\/search$/, search.load],
  [
    /^\/a\/([^/]+)$/,
    article.load,
    (m, url) => [
      `/api/articles/${articleId(decodeURIComponent(m[1]!))}${url.searchParams.get('seq') ? `?seq=${url.searchParams.get('seq')}` : ''}`,
    ],
  ],
  [
    /^\/wiki$/,
    wikiHome.load,
    // As pages/WikiHome.tsx asks for them (WIKI_CHANGES), letter for letter, or a read made ahead is not the one used.
    (_, url) => [
      wikiRead(url.searchParams),
      '/api/events?show=changes&limit=8&distinct=1',
      '/api/popular?limit=8&of=wiki',
    ],
  ],
  [/^\/blog\/([^/]+)$/, article.load, (m) => [`/api/articles/${articleId(decodeURIComponent(m[1]!))}`]],
  [/^\/blog$/, blog.load, (_, url) => [blogRead(url.searchParams), '/api/blog/authors']],
  [
    /^\/community(?:\/([^/]+))?$/,
    community.load,
    (m, url) => [
      '/api/community/boards',
      threadsRead(m[1] ? decodeURIComponent(m[1]) : '', url.searchParams),
      '/api/community/members',
    ],
  ],
  [
    /^\/community\/([^/]+)\/([^/]+)$/,
    thread.load,
    // The thread, and what its column shows beside it: the boards, the members, the rest of its board (pages/Thread.tsx).
    (m) => [
      `/api/community/threads/${articleId(decodeURIComponent(m[2]!))}`,
      '/api/community/boards',
      '/api/community/members',
      threadsRead(decodeURIComponent(m[1]!), new URLSearchParams()),
    ],
  ],
  [/^\/a\/([^/]+)\/history$/, history.load, (m) => [`/api/articles/${articleId(decodeURIComponent(m[1]!))}/history`]],
  [/^\/a\/[^/]+\/edit$/, edit.load],
  [/^\/review\/([^/]+)$/, review.load, (m) => [`/api/proposals/${m[1]}`]],
  [/^\/a\/[^/]+\/diff$/, revisionDiff.load],
  [
    /^\/docs$/,
    documents.load,
    (_, url) => {
      if (!driveOpen) return [];
      const want = documentsWant(url.searchParams);
      const read = documentsRead(want);
      return [DRIVE_READ, ...(read ? [read] : []), ...(want.place === 'trash' ? [TRASH_READ] : [])];
    },
  ],
  [
    /^\/d\/([^/]+)$/,
    documentPage.load,
    (m, url) => [
      `/api/documents/${m[1]}${url.searchParams.get('version') ? `?version=${url.searchParams.get('version')}` : ''}`,
    ],
  ],
  [/^\/d\/[^/]+\/compare\/[^/]+$/, compare.load],
  [/^\/files$/, files.load],
  [/^\/cases$/, cases.load, (_, url) => [casesRead(url.searchParams)]],
  [/^\/people$/, people.load, (_, url) => [peopleRead(url.searchParams), UNITS_READ]],
  [/^\/people\/([^/]+)$/, person.load, (m, url) => [personRead(decodeURIComponent(m[1]!), url.searchParams)]],
  [/^\/calendar$/, calendar.load, (_, url) => [calendarRead(url.searchParams)]],
  [/^\/recent$/, recent.load, (_, url) => (url.search ? [] : ['/api/events?show=changes&limit=100'])],
  // The office draws its room at once from this, then its live stream takes over (office/useOffice.ts).
  [/^\/office$/, office.load, () => ['/api/agents']],
  [/^\/admin$/, admin.load],
  [/^\/account$/, account.load, () => ['/api/account']],
];

/** A path as the patterns have it: the router takes "/docs/" for "/docs", and so does the server. */
const plain = (pathname: string): string => (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname);

/** Addresses that are pages without being in the list above: a title that redirects to its article, and an old name for the documents list. */
const ALSO = [/^\/w\/[^/]+$/, /^\/documents$/];

/** Whether the app has a page at this path. (The server's list of page addresses must agree: server/src/api/seo.ts.) */
export function known(pathname: string): boolean {
  const path = plain(pathname);
  return AHEAD.some(([pattern]) => pattern.test(path)) || ALSO.some((pattern) => pattern.test(path));
}

/** Fetch what the page at `href` will need. Safe to call for any address, any number of times. Answers with the arrival of the page's file, if the address is a page. */
export function ahead(href: string, { data = true }: { data?: boolean } = {}): Promise<unknown> | undefined {
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return undefined;
  }
  if (url.origin !== window.location.origin) return undefined;
  const path = within(url.pathname);
  if (path === undefined) return undefined;
  for (const [pattern, code, reads] of AHEAD) {
    const m = pattern.exec(plain(path));
    if (!m) continue;
    const file = code().catch(() => {});
    if (data && reads) for (const path of reads(m, url)) prefetch(path);
    return file;
  }
  return undefined;
}

/** Whether the page at `href` can be drawn in full right now: its file is loaded and its first reads are kept. */
export function here(href: string): boolean {
  const url = new URL(href, window.location.origin);
  const path = within(url.pathname);
  if (path === undefined) return false;
  for (const [pattern, code, reads] of AHEAD) {
    const m = pattern.exec(plain(path));
    if (!m) continue;
    const wanted = reads?.(m, url) ?? [];
    return !!code.done && wanted.length > 0 && wanted.every((path) => peek(path) !== undefined);
  }
  return false;
}

/** The pointer has to rest on a link this long: one it merely crosses is not fetched. */
const REST_MS = 70;

/**
 * Fetch ahead for every link of the app, from one place: no link has to ask for it. A reader
 * who asked the browser to save data gets the code only (small, and kept by the browser), not
 * the pages they might not open.
 */
export function useFetchAhead(): void {
  useEffect(() => {
    const saving = !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    let timer = 0;
    let waitingFor: Element | null = null;
    const linkOf = (target: EventTarget | null): HTMLAnchorElement | null => {
      const a = target instanceof Element ? target.closest('a[href]') : null;
      return a instanceof HTMLAnchorElement && !a.target && !a.hasAttribute('download') ? a : null;
    };
    const go = (a: HTMLAnchorElement) => void ahead(a.href, { data: !saving });
    const over = (e: Event) => {
      const a = linkOf(e.target);
      if (!a || a === waitingFor) return;
      window.clearTimeout(timer);
      waitingFor = a;
      timer = window.setTimeout(() => {
        waitingFor = null;
        go(a);
      }, REST_MS);
    };
    const out = (e: Event) => {
      if (linkOf(e.target) !== waitingFor) return;
      window.clearTimeout(timer);
      waitingFor = null;
    };
    const now = (e: Event) => {
      const a = linkOf(e.target);
      if (a) go(a);
    };
    // A press is a click on its way (the click comes when the button is let go): the page is asked for at once, not
    // after the pointer has rested, which a quick click does not wait for.
    const pressed = (e: PointerEvent) => {
      if (e.button !== 0) return;
      window.clearTimeout(timer);
      waitingFor = null;
      now(e);
    };
    document.addEventListener('pointerover', over, { passive: true });
    document.addEventListener('pointerout', out, { passive: true });
    document.addEventListener('pointerdown', pressed, { passive: true });
    document.addEventListener('focusin', now, { passive: true });
    document.addEventListener('touchstart', now, { passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('pointerdown', pressed);
      document.removeEventListener('focusin', now);
      document.removeEventListener('touchstart', now);
    };
  }, []);
}
