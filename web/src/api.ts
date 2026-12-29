/** Typed access to the server. Every call is same-origin and carries the session cookie. */
import { activeLocale, tNow } from './i18n';
import { at } from './space';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Whatever else the server answered with: a refused edit carries the page as it is now. */
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** The interface language, so that what the server words itself (errors, labels) can come back in it. */
export const languageHeader = (): Record<string, string> => ({ 'accept-language': activeLocale() });

/**
 * Reads somebody is waiting for: those that begin right after the person did something (opened a
 * page, clicked, pressed a key). What the page asks for by itself, on a timer, is not waited for.
 * The shell shows a bar while this is above zero for longer than a moment.
 */
const INTENT_MS = 1500;
let intentAt = typeof performance === 'undefined' ? 0 : performance.now();
let awaited = 0;
const watchers = new Set<() => void>();
/** Somebody has just asked for something: what is read in the next moment is read for them. (The app says so itself when it starts.) */
export const intent = () => {
  intentAt = performance.now();
};
if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown', 'popstate'])
    window.addEventListener(type, intent, { capture: true, passive: true });
}
const settle = (by: number) => {
  awaited += by;
  for (const fn of watchers) fn();
};
export const awaitedReads = {
  count: () => awaited,
  subscribe(fn: () => void): () => void {
    watchers.add(fn);
    return () => void watchers.delete(fn);
  },
};

/** Something the reader is waiting for that is not a read (a long page being drawn): counted like one until the returned function is called. */
export function holding(): () => void {
  let held = true;
  settle(1);
  return () => {
    if (held) settle(-1);
    held = false;
  };
}

/** Counts a read that has already begun (one started ahead of time, say) as waited for, if somebody now is. */
export async function awaiting<T>(answer: Promise<T>): Promise<T> {
  if (performance.now() - intentAt >= INTENT_MS) return answer;
  settle(1);
  try {
    return await answer;
  } finally {
    settle(-1);
  }
}

/** Told after every change sent to the server, so that what was read before can be asked for again (reads.ts). */
const writeWatchers = new Set<() => void>();
export const onWrite = (fn: () => void): (() => void) => {
  writeWatchers.add(fn);
  return () => void writeWatchers.delete(fn);
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if ((init?.method ?? 'GET') === 'GET') return awaiting(send<T>(path, init));
  const answer = await send<T>(path, init);
  for (const fn of writeWatchers) fn();
  return answer;
}

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(at(path), {
    credentials: 'same-origin',
    ...init,
    headers: { ...languageHeader(), ...init?.headers },
  });
  if (res.status === 401 && !path.startsWith('/api/auth/') && path !== '/api/me') {
    window.dispatchEvent(new Event('kiwi:signed-out'));
  }
  if (!res.ok) {
    let message = tNow()('error.request');
    let data: Record<string, unknown> | undefined;
    try {
      data = (await res.json()) as Record<string, unknown>;
      if (typeof data.error === 'string') message = data.error;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message, data);
  }
  return (await res.json()) as T;
}

export const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal });
/** A read nobody is waiting for yet (a page fetched ahead of a click): no loading bar, nothing held back for it. */
export const getQuietly = <T>(path: string) => send<T>(path);
export const post = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
export const patch = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
export const del = <T>(path: string) => request<T>(path, { method: 'DELETE' });

export interface User {
  id: string;
  login: string;
  name: string;
  is_admin: boolean;
  /** Absent for an administrator who reads everything. */
  clearance?: number;
}

export type Kind = 'doc' | 'section' | 'concept' | 'changes' | 'synthesis' | 'post' | 'source';

export interface Passage {
  anchor: string;
  heading: string;
  snippet: string;
  segment_id?: string;
  /** For a passage of a file with pages: the page it starts on, and the number printed on it where the file gives one. */
  page?: number;
  page_label?: string;
  /** The passage is a picture, shown from /api/media/<segment_id>. */
  figure?: boolean;
}

/** A picture from a document, found by its caption or by what was read in it. */
export interface FigureHit {
  segment_id: string;
  document_id: string;
  document_title: string;
  label: string;
  snippet: string;
  width: number;
  height: number;
}

export interface Hit {
  type: 'article' | 'document';
  id: string;
  kind: Kind;
  /** For a page across sources: its kind ('comparison', 'briefing'…); for a post, its form ('howto', 'checklist'…). */
  page_kind?: string;
  /** For an original file: its format ('pdf', 'hwp'…). */
  format?: string;
  title: string;
  short_title: string;
  breadcrumb: string[];
  snippet: string;
  passages: Passage[];
  /** Sections under a source's overview page: the full title (for the address) and the section's own name (to show). */
  children?: Array<{ id: string; title: string; name: string }>;
  /** What the source's own text says of the query, for a page written from it: its passages, the best first. */
  original?: { id: string; format?: string; passages: Passage[] };
  /** Other results of the same source, folded under this one, best first; `more_total` counts all of them. */
  more?: Array<{ type: 'article' | 'document'; id: string; title: string; name: string; kind: Kind }>;
  more_total?: number;
  updated_at: string | null;
  status?: string;
  score: number;
  exact?: boolean;
  /** Judged to answer the query hardly at all beside a result that answers it: folded away at the end of the page. */
  weak?: true;
  /** The query, when it is another name of this page rather than its title. */
  named_as?: string;
  /** Not everybody may read it. */
  restricted?: true;
  /** A post's blogger and when it was written. */
  post?: { author: { id: string; name: string } | null; created_at: string };
  /** As of when the content is: a day, or a month or a year where that is all the sources say. */
  as_of?: string | null;
  /** The sources a page rests on that this reader may read: how many, and the first few names. */
  sources?: { count: number; titles: string[] };
  /** Places where its sources disagree and nobody has settled it. */
  disagreements?: number;
  /** The page's latest revision: what kind of change and when. */
  revised?: { kind: string; at: string; note: string };
}

/** Why a first page of results has no page in it, as far as that can be checked (server: search/situation.ts). */
export type SearchSituation =
  { kind: 'no_match' } | { kind: 'no_page' } | { kind: 'unread'; state: 'failed' | 'reading'; sources: string[] };

/** A passage at the other end of a reference: where it is, and the words that made the reference. */
export interface LinkedPlace {
  segment_id: string;
  document_id: string;
  title: string;
  label: string;
  said: string;
  /** The chapter or section it says, where that is more than the passage it begins with. */
  part?: string;
  /** A special rule: it holds in place of what the passage says, for some cases or some years. */
  special?: true;
}

/** Both ends of a passage's references, and the places it names in sources the wiki does not hold. */
export interface PlaceLinks {
  to: LinkedPlace[];
  from: LinkedPlace[];
  from_total: number;
  elsewhere: string[];
  /** Places it names that their source, as it is in force, does not have. */
  misfits?: Misfit[];
}

/** A citation of an article that is not there now, was deleted, or lacks the paragraph cited (server: search/misfits.ts). */
export interface Misfit {
  segment_id: string;
  document_id: string;
  title: string;
  label: string;
  said: string;
  of: { document_id: string; title: string; segment_id?: string };
  why: 'gone' | 'deleted' | 'part';
  lacks: string;
}

/** Another source at the other end of a source's references, and how many of the citing one's passages say so. */
export interface CitedSource {
  document_id: string;
  title: string;
  passages: number;
}

/** What a source cites and what cites it (server: search/linked.ts, citationsOf). */
export interface SourceCitations {
  cites: CitedSource[];
  cited_by: CitedSource[];
  elsewhere: Array<{ name: string; passages: number }>;
  /** Its passages with something at the other end of a reference. */
  linked: string[];
}

/** A place a query asks for by its number ("도서관법 28조"), with what it says (server: search/place-found.ts). */
export interface PlaceAsked {
  /** Its key: "제28조". */
  place: string;
  /** The title of its source, or the name as typed where the wiki does not hold it. */
  source: string;
  document_id?: string;
  as_of?: string | null;
  /** Why there is no text: the wiki does not hold the source, the source has no such place, or its file has only its title. */
  missing?: 'source' | 'place' | 'text';
  /** The part of it asked for ("제2항"): what it says, or what the place lacks of it. */
  part?: { said: string; text?: string; lacks?: string; of?: number };
  passages: Array<{
    segment_id: string;
    label: string;
    path: string[];
    text: string;
    page: number | null;
    page_label: string | null;
    /** Tables and drawings its source prints as images, and where in the text they stand. */
    pictures?: Array<{ segment_id: string; label: string; text: string; width: number; height: number }>;
    pictures_at?: number;
    /** Where in the text a table or a drawing of the file stands that was not read. */
    breaks_off?: number;
  }>;
  /** For a chapter or a section: its heading and what it holds; several where each chapter has a section of that number. */
  divisions?: Array<{ title: string; holds: Array<{ segment_id: string; label: string }> }>;
  /** Pages or slides, by their numbers: the passages are what is on them, each under its own heading. */
  pages?: true;
  before?: { segment_id: string; label: string };
  after?: { segment_id: string; label: string };
  links?: PlaceLinks;
  /** Where there is no text: the passages that cite the place. */
  citing: LinkedPlace[];
  /** Found by a sentence of it, pasted: that sentence, and the other passages that have it. */
  quote?: string;
  also?: LinkedPlace[];
}

export interface SearchResult {
  q: string;
  vertical: string;
  search_id: string | null;
  total: number;
  took_ms: number;
  hits: Hit[];
  figures?: FigureHit[];
  /** The places the query asks for by number, whole, on the first page. */
  places?: PlaceAsked[];
  did_you_mean?: string;
  searched_for?: string;
  /** The page whose own name the query is, when there is one. */
  top?: TopHit;
  situation?: SearchSituation;
  /** What this reader can narrow the search to: collections and kinds of source with something readable in them. */
  choices?: { collections: Array<{ id: string; name: string }>; types: string[]; issuers: string[] };
  /** The community tab: its threads. */
  threads?: ThreadHit[];
  /** Beside the first page of everything: what the blog and the community said of it, never ranked among the results. */
  /** The cases of a person or a matter the words name (server: api/cases.ts). */
  cases?: CasesNamed;
  /** The people or the unit the words name (server: api/people.ts). */
  people?: PeopleNamed;
  /** The dated things the words are about (server: api/calendar.ts). */
  dates?: DatesNamed;
  social?: {
    posts: Array<{
      id: string;
      title: string;
      snippet: string;
      author: { id: string; name: string; icon: string } | null;
      form: string | null;
      created_at: string | null;
    }>;
    threads: ThreadHit[];
  };
}

// ───────────────────────── the blog and the community (server: api/social.ts) ─────────────────────────

/** An agent as the blog and the community name it. */
export interface Author {
  id: string;
  name: string;
  icon: string;
  intro?: string;
}

export interface PostFacts {
  by: (Author & { intro: string; active: boolean }) | null;
  form: string | null;
  tags: string[];
  /** The passage of the picture it opens on. */
  cover: string | null;
  minutes: number;
  likes: number;
  liked: boolean;
  /** Its blogger's post before it and after it, and its comments the reader may read. */
  prev?: { id: string; title: string; path: string } | null;
  next?: { id: string; title: string; path: string } | null;
  comments?: number;
}

export interface PostCard {
  article_id: string;
  topic_id: string;
  path: string;
  title: string;
  dek: string;
  form: string | null;
  tags: string[];
  /** The address of its cover picture. */
  cover: string | null;
  minutes: number;
  likes: number;
  liked: boolean;
  comments: number;
  author: (Author & { intro: string }) | null;
  created_at: string;
  updated_at: string;
  /** Not everybody may read it. */
  restricted?: true;
}

export interface Blogger extends Author {
  intro: string;
  active: boolean;
  voice: string;
  angle: string;
  posts: number;
  last: string | null;
  /** Over all its posts the reader may read: likes, comments, and posts by form (its categories). */
  likes?: number;
  comments?: number;
  forms?: Record<string, number>;
}

export interface Board {
  id: string;
  slug: string;
  name: string;
  description: string;
  threads: number;
  last: string | null;
}

export type Flair = 'question' | 'discussion' | 'til';
export type ThreadStatus = 'open' | 'answered' | 'solved' | 'closed';

export interface ThreadCard {
  id: string;
  path: string;
  title: string;
  excerpt: string;
  flair: Flair;
  status: ThreadStatus;
  score: number;
  /** The reader's own vote: 1, -1 or 0. */
  mine: number;
  comments: number;
  board: { id: string; slug: string; name: string };
  author: Author;
  /** What its author was reading when it came to ask. */
  /** What raised it, named only to a reader who may open it. */
  origin: { type: string; title: string; href: string } | null;
  created_at: string;
  last_activity_at: string;
  /** Not everybody may read it. */
  restricted?: true;
}

export interface ThreadHit {
  id: string;
  title: string;
  snippet: string;
  /** The start of the accepted answer, where there is one. */
  answer?: string;
  board: { slug: string; name: string };
  flair: Flair;
  status: ThreadStatus;
  score: number;
  comments: number;
  author: Author;
  created_at: string;
  last_activity_at: string;
  /** Not everybody may read it. */
  restricted?: true;
}

export interface Member extends Author {
  intro: string;
  active: boolean;
  threads: number;
  answers: number;
  accepted: number;
  /** When it last asked or answered here, or null if it has not yet. */
  last_active: string | null;
}

/** A source an agent's comment cites, as the reader may open it. */
export interface CommentRef {
  id: string;
  document_id: string;
  document_title: string;
  label: string;
  page: number | null;
  url: string;
  /** The passage's words, as the file has them. */
  text: string;
  /** Who issued the file and when, where it says so: "교통부, 2024-03-01". */
  source?: string;
}

export interface CommentView {
  id: string;
  parent_id: string | null;
  author:
    | { type: 'agent'; id: string; name: string; icon: string; kind: string }
    | { type: 'user'; id: string; name: string | null };
  body: string;
  role: 'comment' | 'answer' | 'reply' | 'outcome';
  /** A person's comment: waiting for an agent, being acted on, settled, or left. */
  state: 'posted' | 'waiting' | 'fixing' | 'settled' | 'ignored';
  outcome: {
    verdict: 'supported' | 'refuted' | 'unclear' | 'answered' | 'noted' | 'gone' | null;
    fixed: boolean;
    waiting: boolean;
    revision?: { article_id: string; seq: number };
  } | null;
  refs: Record<string, CommentRef>;
  score: number;
  mine: number;
  accepted: boolean;
  edited: boolean;
  removed: boolean;
  can_remove: boolean;
  /** A word in a challenge (server: knowledge/debate.ts): which turn it is and how the challenge stands now. */
  challenge?: CommentChallenge;
  /** An old question answered with new material (server: knowledge/revisit.ts), after so many days. */
  revisit?: { days: number };
  /** An answer: how it stands against the sources in force. */
  knowledge?: ContentStatus;
  created_at: string;
}

export interface CommentChallenge {
  id: string;
  stance: 'raise' | 'counter' | 'add' | 'settle' | 'carried' | string;
  relation: string;
  decision: string | null;
  counts: { pages: number; posts: number; answers: number } | null;
  status: 'open' | 'settled' | 'unresolved' | 'dismissed';
  effective_from: string | null;
}

/** How a piece of content stands against the sources in force (server: knowledge/status.ts). */
export type KnowledgeState = 'conflict' | 'challenged' | 'reviewing' | 'scheduled' | 'historical' | 'verified';
export interface ContentStatus {
  state: KnowledgeState | null;
  claims: number;
  open: number;
  unresolved: number;
  from: string | null;
  checked_at: string | null;
}

/** One claim of a piece of content, with what it rests on, where else it is stated and how it was challenged. */
export interface ClaimView {
  id: string;
  statement: string;
  status: string;
  scope: string;
  valid_from: string | null;
  valid_until: string | null;
  sentence: string;
  sources: Array<{
    segment_id: string;
    relation: string;
    document_id: string;
    title: string;
    label: string;
    evidence: string;
  }>;
  elsewhere: { pages: number; posts: number; answers: number };
  challenges: Array<{
    id: string;
    relation: string;
    status: string;
    resolution: string | null;
    note: string | null;
    created_at: string;
  }>;
}

/** What changed in what KiWi knows (server: knowledge/feed.ts). */
export interface KnowledgeEvent {
  key: string;
  kind: 'arrived' | 'challenged' | 'debating' | 'settled' | 'carried' | 'revisited';
  at: string;
  agent: { id: string; name: string; icon: string } | null;
  agents?: number;
  relation?: string;
  decision?: string;
  age_days?: number;
  days?: number;
  counts?: { pages: number; posts: number; answers: number };
  stats?: { claims: number; challenges: number; questions: number; again?: boolean };
  title: string;
  path: string;
  source?: string;
}

export interface NotificationView {
  id: number;
  kind: 'evidence_found' | 'answered' | 'space_ready' | 'space_asked';
  subject_type: string;
  subject_id: string;
  title: string;
  facts: { path: string; days?: number; source?: string; by?: string; files?: number; failed?: number };
  created_at: string;
  read: boolean;
}

export interface ThreadDetail {
  thread: ThreadCard & {
    body: string;
    views: number;
    accepted_comment_id: string | null;
    origin: { type: string; title: string; quote: string; href: string | null } | null;
  };
  comments: CommentView[];
  can_comment: boolean;
}

export interface TopHit {
  id: string;
  title: string;
  /** Its own name: for a section of a source, the section's. Never cut out of `title`, whose parts may contain "/". */
  short_title: string;
  kind: Kind;
  lead: string;
  /** The headings of its main sections, in order. */
  sections: string[];
  /** How many places in the documents the page is written from. */
  sources: number;
  updated_at: string | null;
  as_of?: string | null;
}

export interface Suggestion {
  text: string;
  article_id: string;
  kind: string;
  article_kind: string;
  /** The document a section belongs to. */
  context?: string;
}

/** Somebody or a unit that the letters typed so far may be about (server: people/view.ts, suggested). */
export interface NameSuggested {
  text: string;
  to: string;
  unit: boolean;
  as: string | null;
  at: string | null;
  reach: string | null;
  n: number | null;
  first: boolean;
}

export interface Segment {
  id: string;
  /** The passage it is shown as, where it is another: a passage of an earlier reading of its file, read again since, is shown where it went. */
  at?: string;
  document_id: string;
  doc_title: string;
  /** The format of the source's file: what its places are (pages, slides). */
  doc_format?: string | null;
  label: string;
  path: string[];
  kind: string;
  text: string;
  current: boolean;
  /** The page of the file the passage starts and ends on; the page number printed on that page where the file gives one ("16", "iv"). */
  page: number | null;
  page_end?: number | null;
  page_label?: string | null;
  cited: boolean;
  /** For a figure: the size of its picture, served at /api/media/<segment id>. */
  media: { width: number; height: number } | null;
}

export interface SourceDoc {
  id: string;
  title: string;
  rule_no: string | null;
  issuer: string | null;
  issued: string | null;
  revision_kind: string | null;
  versions: number;
  /** Not open to everyone. An article written from it is seen only by those who can see it. */
  restricted?: boolean;
  /** False: worked from, and shown to nobody but whoever handed it in and administrators. */
  shown?: boolean;
  /** The version in force (to open its file at a passage's page), its number, and the file's format. */
  version_id?: string | null;
  version_seq?: number | null;
  format?: string | null;
  /** How its file is shown at a passage: as printed, as pages drawn on the server, as a picture, as a recording to play, or as its text. */
  view?: 'pdf' | 'pages' | 'image' | 'recording' | 'text';
  /** What kind of document it is ('규정', '보고서'…), as its reading named it. */
  doc_type?: string | null;
  /** From when the edition in force applies, and how many pages it has. */
  effective?: string | null;
  pages?: number | null;
  /** The page's own source only: what kind of document it is, as its identity says (a person's setting first). */
  kind?: string | null;
}

/** What cases there are of a person or a matter (server: api/cases.ts, namedIn). */
export interface CasesNamed {
  by: 'who' | 'theme';
  key: string;
  name: string;
  total: number;
  open: number;
  last: string | null;
  most: Array<{ key: string; by: 'who' | 'theme' | 'area'; name: string; count: number }>;
}

/** Somebody who works here, or a desk with a number of its own, as a line of a list (server: people/view.ts). */
export interface PersonRow {
  id: string;
  name: string;
  to: string;
  desk: boolean;
  post: string | null;
  rank: string | null;
  path: UnitAt[];
  about: string | null;
  phones: Phone[];
  email: string | null;
  when: When;
  /** The day of the newest source that has them there now, where that is more than a year ago. */
  as_of: string | null;
  /** What the words of a search are met by, where the rest of the line does not show it: a trait, a role, another name. */
  by?: Array<{ name: string | null; value: string }>;
}
export type When = 'now' | 'past' | 'next';
export interface UnitAt {
  /** What `/people?unit=` takes for it; none where the sources do not say which of several units is meant. */
  id: string | null;
  name: string;
}
export interface Phone {
  name: string | null;
  number: string;
  /** The whole of an extension. */
  full?: string[];
  /** The one to dial, where the entry is of several. */
  dial?: string;
}
export interface UnitRow {
  id: string;
  name: string;
  up: string | null;
  n: number;
  names: string[];
}
export interface UnitHeaded extends UnitRow {
  head: PersonRow | null;
}
export interface UnitNamed extends UnitHeaded {
  path: UnitAt[];
}
/** Something a source names a day for (server: people/calendar.ts). */
export interface CalendarEntry {
  id: string;
  what: string;
  who: string | null;
  by: Array<{ name: string; to: string }>;
  when: string | null;
  time: string | null;
  place: string | null;
  to: string | null;
  form: string | null;
  /** The day, or the last of a stretch that begins on `from`; `only` where it is known by its month or week alone. */
  on: string;
  from?: string;
  only?: 'month' | 'week';
  deadline: boolean;
  round: boolean;
  sources: Array<{ document_id: string; title: string; segment_id: string | null }>;
  turns: Array<{ what: string; who: string | null; to: string | null }> | null;
}
/** What comes round on no one day: every week, by the days it comes on; or only so often. */
interface Undated extends Omit<CalendarEntry, 'on' | 'from' | 'only' | 'round' | 'sources' | 'turns'> {
  source: CalendarEntry['sources'][number] | null;
}
export interface CalendarHabit extends Undated {
  weekdays: number[];
}
export interface CalendarOften extends Undated {
  every: { every: 'week' | 'month' | 'quarter' | 'half' | 'year'; n?: number };
}
export interface CalendarPage {
  from: string;
  to: string;
  unit: { id: string; name: string; path: UnitAt[] } | null;
  entries: CalendarEntry[];
  weekly: CalendarHabit[];
  often: CalendarOften[];
  units: Array<{ id: string; name: string; n: number }>;
  /** The words asked for name a time of their own, and the days are of that. */
  period: boolean;
  any: boolean;
}

/** What a search is about that has a day: the next of each, or all of it in the time the search names. */
export interface DatesNamed {
  entries: CalendarEntry[];
  total: number;
}
/** A dated thing the letters typed so far are of (server: people/ask-when.ts, datesBegun). */
export type DateSuggested = Pick<CalendarEntry, 'what' | 'on' | 'from' | 'only' | 'time' | 'deadline'>;

/** Whom or what units a search names (server: api/people.ts, peopleNamedIn). */
export interface PeopleNamed {
  people: PersonRow[];
  total: number;
  units: UnitNamed[];
  desks: PersonRow[];
}

export interface Article {
  id: string;
  kind: Kind;
  /** The page's topic: what its comments and likes are kept by. */
  topic_id: string;
  /** Comments under the page the reader may read. */
  comments: number;
  /** How the page stands against the sources in force (server: knowledge/status.ts); null for an old revision. */
  knowledge?: ContentStatus | null;
  /** Whoever or whatever unit the page is about, as the directory has them. */
  people?: PeopleNamed | null;
  /** The cases of the person or the matter the page is about. */
  cases?: CasesNamed | null;
  /** A post of the blog: its blogger, form, tags, cover and likes. */
  post?: PostFacts;
  title: string;
  short_title: string;
  status: string;
  summary: string;
  body: string;
  aliases: string[];
  /** Names this page is stored under that are another readable page's title; each also resolves through `links`. */
  see_also?: Array<{ id: string; title: string; short_title?: string; kind: string }>;
  /** A concept page at its current revision: documents that mention it and were not written from. */
  other_mentions?: { documents: Array<{ id: string; title: string; passages: number }>; total: number } | null;
  /** The page's document's overview page; null on the overview itself. */
  overview?: { id: string; title: string; kind: string; summary: string } | null;
  /** Set when the page was asked for under the id of a page that was joined into it: that id. */
  moved_from?: string | null;
  /** Where in this page the old address lands (a heading's id), when `moved_from` names a topic folded into it. */
  moved_anchor?: string | null;
  /** A page across sources that the AI editors proposed: which kind (outlook_over_time, comparison, …, or one they named). */
  page_kind?: string | null;
  questions: string[];
  categories: string[];
  revision: {
    id: string;
    seq: number;
    created_at: string;
    change_kind: string;
    note: string;
    author: string;
    author_type: AuthorType;
    author_name: string | null;
    model: string | null;
    stats: Record<string, unknown>;
    is_current: boolean;
    count: number;
  };
  /**
   * The revision a reader should date the page's content by: this one, or the latest before it that
   * was not the system's own bookkeeping (detail links). Its note is the short account of the change.
   */
  content_revision?: {
    seq: number;
    prev_seq: number | null;
    created_at: string;
    note: string;
    change_kind: string;
    author_type: AuthorType;
    author_name: string | null;
  } | null;
  /** As of when the content is: the latest date of the sources (YYYY-MM-DD, or YYYY-MM / YYYY as given); null when none is dated. */
  as_of?: string | null;
  /**
   * The part of a cited passage that supports a citation mark: `mark` is the 0-based index of the
   * `[@seg]` occurrence in `summary + "\n" + body`; `start`/`end` are offsets into that segment's text.
   */
  quotes?: Array<{ segment_id: string; mark: number; start: number; end: number; quote: string }>;
  /** What kind of claim the sentence a mark stands behind is, where the verifier classified it. */
  claims?: Array<{ mark: number; kind: 'fact' | 'opinion' | 'forecast' | 'synthesis' | 'unconfirmed' }>;
  updating: boolean;
  /** The agents and this page: its mode, what waits for review, what was held back, whether they are paused. */
  ai?: PageAi | null;
  document: SourceDoc | null;
  version_id: string | null;
  sources: SourceDoc[];
  segments: Segment[];
  links: Record<string, { id: string; title: string; kind: string }>;
  family: Array<{ id: string; title: string; short_title: string; kind: Kind }>;
  backlinks: Array<{ id: string; title: string; short_title?: string; kind: Kind }>;
  /** author: null for a guest, who is not told people's names. */
  notes: Array<{ id: string; kind: string; body: string; author: string | null; created_at: string }>;
  inlinks: number;
  created_at: string;
  updated_at: string;
  restricted: boolean;
  /** Of a restricted page, who may read it: those who are in every one of these; empty where it is kept by clearance. */
  readers?: string[];
  /** A variant of the same page written from more sources, which this reader may also read. */
  fuller_id: string | null;
  /** What the amendment marks in the body point to. */
  amendments: Amendment[];
  /** Lines of the body that a person wrote or changed, and that the AI therefore leaves alone. */
  human: HumanLine[];
  /** The lead paragraph was written by a person. */
  human_summary: { by: string | null; seq: number } | null;
  /** The sources changed in a way the page could not follow without discarding edits made by people. */
  human_hold: { at: string } | null;
  /** Places where two source documents say different things about the same matter, each side quoted to the letter. */
  conflicts: Array<{
    key: string;
    topic: string;
    /** What someone responsible decided about it, once anyone has looked. */
    review: { status: 'acknowledged' | 'resolved'; note: string; by: string | null; at: string } | null;
    sides: Array<{ segment_id: string; document_title: string; label: string; quote: string }>;
  }>;
}

/** A line of an article that was changed because its source was amended, added or repealed. */
export interface Amendment {
  id: string;
  kind: 'modified' | 'added' | 'removed';
  why: 'revision' | 'new_source';
  document_id: string;
  document_title: string;
  version_id: string | null;
  date: string | null;
  rule_no: string | null;
  label: string;
  before?: string;
  changes_article_id: string | null;
}

export type AuthorType = 'agent' | 'user' | 'system';

/** A line a person edited. `line` is its index in the body; `stale` means a source it cites has changed since. */
export interface HumanLine {
  line: number;
  /** Null for a guest, who is not told who (server auth/acl.ts nameShown). */
  by: string | null;
  seq: number;
  stale: boolean;
}

export interface Revision {
  seq: number;
  title: string;
  change_kind: string;
  note: string;
  author: string;
  author_type: AuthorType;
  author_name: string | null;
  model: string | null;
  created_at: string;
  chars: number;
  /** Change in length against the revision before it; null for the first. */
  delta: number | null;
  is_current: boolean;
  /** An agent's revision a person approved (and whether only in part). */
  approved_by_name?: string | null;
  approved_at?: string | null;
  approved_partial?: { taken: number; of: number } | null;
  /** An agent's revision published by the wiki's policy with no approval: `taken` statements still in dispute were left out. */
  settled?: { at: string; taken: number } | null;
  /** The agent that wrote it: its profile's name now, and the one it wrote under when renamed since. Null: a person, or before agents had profiles. */
  agent?: AgentName | null;
  /** A revert that undid the agents' work: why, and whether they still keep from making that change again. */
  undo?: {
    because: RejectCode | null;
    note: string;
    by_name: string | null;
    standing: boolean;
    lifted?: { by_name: string | null; seq: number | null } | null;
  } | null;
}

/** An agent as lists name it (server views.ts agentOf). */
export interface AgentName {
  /** Its profile, whose card the name opens; null once it has none. */
  id: string | null;
  name: string;
  then: string | null;
}

/** A revision as its editor sees it: citations are numbers into `sources`. */
export interface ArticleSource {
  id: string;
  title: string;
  short_title: string;
  revision_id: string;
  seq: number;
  is_current: boolean;
  summary: string;
  body: string;
  sources: Array<{ n: number; segment_id: string; label: string; document_title: string; current: boolean }>;
  /** Who wrote which line, where a person did: index of the line in `body`. */
  human: Array<{ line: number; by: string | null; seq: number }>;
  author_type: AuthorType;
  author_name: string | null;
  /** A source changed under a line a person wrote, or the page could not follow its sources: someone should look. */
  needs_check: boolean;
}

export interface DocumentRow {
  id: string;
  title: string;
  doc_type: string;
  issuer: string | null;
  rule_no: string | null;
  collection_id: string;
  collection: string;
  issued: string | null;
  revision_kind: string | null;
  versions: number;
  segments: number;
  articles: number;
  pending: number;
  restricted: boolean;
  /** Pages in force that are written from this file. */
  cited_pages: number;
  /** Places in those pages that cite it. */
  citations: number;
  /** Times it was reached in the last 30 days, directly or through a page written from it. */
  uses_30d: number;
  /** The last day it was used, 'YYYY-MM-DD'. */
  last_used: string | null;
  /** The date its content is as of, and which date that is (ingest/timeline.ts). */
  content_date: ContentDate | null;
  /** The title was not read with confidence: a person should confirm it. */
  title_uncertain: boolean;
  /** Where its edition in force stands; null for a source with no edition. */
  state: ProcessingState | null;
  /** The folder of its collection it lies in (pages/drive), and who put it there; 'none': it waits to be filed. */
  folder_id?: string | null;
  filed_by?: 'none' | 'agent' | 'person';
  /** The security groups it is marked with (pages/drive): read by their members alone. Empty: by its collection's readers. */
  security?: string[];
  /** False: worked from, and shown to nobody but whoever handed it in and administrators (pages/upload/shown.tsx). */
  shown?: boolean;
  /** Its edition in force: the file's id, its format ('pdf', 'hwp', 'docx'…) and size in bytes. */
  version_id?: string | null;
  format?: string | null;
  bytes?: number | null;
}

/** One page of the documents a reader may read (GET /api/documents?q=&sort=&page=&size=). */
/** A file handed in at a place that is no source yet: queued, being read, or not readable (server: api/views.ts, uploadsAt). */
export interface UploadRow {
  version_id: string;
  filename: string;
  format: string | null;
  bytes: number | null;
  uploaded_at: string;
  state: ProcessingState;
  /** False: to be worked from and not shown. */
  shown?: boolean;
}

export interface DocumentList {
  documents: DocumentRow[];
  /** At a place of a collection, on its first page: the files handed in there that are no sources yet, newest first. */
  uploads?: UploadRow[];
  /** How many documents match in all, over every page. */
  total: number;
  /** Counted from 1. */
  page: number;
  /** Documents to a page. */
  size: number;
  /** The order the list is in, as the server understood it. */
  sort: 'name' | 'issued' | 'used' | 'cited';
  dir: 'asc' | 'desc';
  /** What the list can be narrowed to: every collection and type among the documents matching what was typed, with how many each holds. */
  facets: {
    collections: Array<{ id: string; name: string; n: number }>;
    doc_types: Array<{ type: string; n: number }>;
  };
}

/** How much the wiki is written from a file (live), and how often it was reached in the window. */
export interface DocumentUsage {
  pages: number;
  citations: number;
  views: number;
  downloads: number;
  answers: number;
  agent: number;
  clicks: number;
  /** Uses of pages written from this source in the window, by kind: read by people, drawn on by an AI answer, fetched by an external tool. */
  via_views: number;
  via_answers: number;
  via_agent: number;
  /** The three above added together, and `total` that with the source's own uses: for ordering and "any use at all", never shown as a figure (spec §18). */
  via_pages: number;
  total: number;
  last_used: string | null;
}

export interface Version {
  id: string;
  filename: string;
  format: string;
  status: string;
  issued: string | null;
  revision_kind: string | null;
  rule_no: string | null;
  version_seq: number | null;
  page_count: number | null;
  segment_count: number | null;
  bytes: string;
  created_at: string;
  changed: number;
  added: number;
  removed: number;
  /** How well it was read (docs/FORMATS.md, "Extraction status"). Absent for a version read before it was recorded. */
  extraction?: Extraction | null;
  error?: string | null;
  state?: ProcessingState;
  intake?: Intake | null;
  /** The viewer uploaded it (and so may have it read again). */
  mine?: boolean;
  /** How a reader is shown it (server api/view.ts): as printed (/api/versions/:id/view), as a picture, as a recording to play, or as its text. */
  view?: 'pdf' | 'pages' | 'image' | 'recording' | 'text';
}

/** Where a file stands (server ingest/state.ts). */
export type ProcessingState =
  'queued' | 'extracting' | 'ocr_in_progress' | 'ok' | 'partial' | 'encrypted' | 'unsupported' | 'failed';

/** How well a version was read (document_versions.extraction). */
export interface Extraction {
  status: 'ok' | 'partial' | 'needs_ocr' | 'encrypted' | 'unsupported' | 'failed';
  reason?: string;
  counts?: Record<string, number>;
  /** What the numbers in `at` count in. */
  unit?: 'page' | 'slide' | 'sheet';
  at?: Record<string, number[]>;
  removed?: { furniture?: string[] };
  quality?: 'parse' | 'reparse' | 'stored';
  /** PDF: the layout service and its models that said where the tables are. */
  layout?: string;
}

/** What a file was when it was taken in (document_versions.intake). */
export interface Intake {
  filename?: string;
  bytes?: number;
  sha256?: string;
  received_at?: string;
  via?: 'upload' | 'platform' | 'watch' | 'archive' | 'mail' | 'web';
  /** Administrators only: who uploaded it, and their name. */
  uploaded_by?: string;
  uploaded_by_name?: string | null;
  source?: string;
  container?: { kind: string; filename: string; sha256?: string; path?: string };
  mime?: string;
  declared_mime?: string;
  format?: string;
  /** Taken in before the record existed: written afterwards. */
  recorded?: 'after';
  /** A web edition whose bytes are those of an earlier version (A → B → A): that version's id, set on the returning one only. */
  same_as?: string;
}

/** A passage's flags (docs/FORMATS.md, "Passage flags"). */
export type PassageFlag =
  | 'table_flattened'
  | 'table_broken'
  | 'value_missing'
  | 'ocr_low_quality'
  | 'order_uncertain'
  | 'figure_unread'
  | 'from_picture'
  | 'from_recording'
  | 'from_conversation';

/** A value as shown: what the source says, what a person set, and which is in force (ingest/identity.ts). */
export interface Valued<T> {
  value: T | null;
  extracted: T | null;
  by: 'source' | 'person' | null;
  set_by?: string | null;
  set_by_name?: string | null;
  set_at?: string;
  note?: string;
}

export type TitleSource = 'header' | 'model' | 'cover' | 'described' | 'case' | 'hint' | 'filename';

export interface SourceIdentity {
  id: string;
  title: Valued<string> & {
    printed: string | null;
    from: TitleSource | null;
    confidence: number | null;
    uncertain: boolean;
    candidates: Array<{ title: string; from: TitleSource }>;
  };
  filename: string | null;
  issuer: Valued<string>;
  authors: Valued<string[]>;
  issued: Valued<string>;
  effective: Valued<string>;
  as_of: Valued<string>;
  subject: Valued<string>;
  kinds: Valued<string[]>;
}

export interface ContentDate {
  date: string;
  basis: 'as_of' | 'effective' | 'issued';
  by: 'source' | 'person';
}

export interface SourceTimes {
  issued: string | null;
  effective: string | null;
  as_of: string | null;
  content_date: ContentDate | null;
  collected_at: string | null;
  source_changed_at: string | null;
  page_updated_at: string | null;
  editions: Array<{
    version_id: string;
    version_seq: number | null;
    status: string;
    filename: string;
    issued: string | null;
    effective: string | null;
    as_of: string | null;
    collected_at: string;
    changed_source: boolean;
    read_at: string | null;
  }>;
}

export type RelationKind =
  | 'duplicate'
  | 'revision_of'
  | 'series_next'
  | 'same_subject'
  | 'corrects'
  | 'retracts'
  | 'supersedes'
  | 'translation_of';
export type RelationStatus = 'confirmed' | 'uncertain' | 'rejected';

/** How a source stands to another, as seen from it (server api/source-facts.ts). */
export interface SourceRelation {
  id: string;
  kind: RelationKind;
  status: RelationStatus;
  /** 'from': this source is the one the relation is said of (it corrects, it is the later edition); 'to': the other is; null: undirected. */
  side: 'from' | 'to' | null;
  other: { document_id: string; title: string };
  confidence: number | null;
  decided_by: 'rule' | 'model' | 'person';
  decided_at: string;
  note: string;
  reasons: string | null;
  rule: string | null;
}

export interface DocumentView {
  id: string;
  title: string;
  doc_type: string;
  issuer: string | null;
  rule_no: string | null;
  collection: string;
  collection_id?: string;
  /** Who may read it: its collection's readers. */
  readers?: { name: string | null; everyone: boolean };
  current_version_id: string | null;
  shown_version_id: string | null;
  restricted: boolean;
  /** False: worked from, and shown to nobody but whoever handed it in and administrators. */
  shown?: boolean;
  /** Whether the reader may remove this document (its uploader, or an administrator). */
  can_remove: boolean;
  /** The folders of its collection down to where it lies, and who put it there ('none': it waits to be filed). */
  folder_path?: Array<{ id: string; name: string }>;
  filed_by?: 'none' | 'agent' | 'person';
  /** Counts of use over the last 30 days; pages and citations are as of now. */
  usage?: DocumentUsage;
  versions: Version[];
  articles: Array<{ id: string; title: string; short_title: string; kind: Kind; summary: string; updated_at: string }>;
  segments: Array<{
    id: string;
    ordinal: number;
    kind: string;
    label: string;
    path: string[];
    text: string;
    change: string;
    page: number | null;
    page_end?: number | null;
    /** The number printed on the page it starts on, where the file gives one. */
    page_label?: string | null;
    material: boolean;
    quality?: PassageFlag[];
    media: { width: number; height: number } | null;
    articles: Array<{ id: string; title: string; kind: Kind }>;
  }>;
  /** Runs of a long sheet's rows not sent with the source: each is opened by its own address. */
  row_runs_left?: number;
  identity?: SourceIdentity | null;
  profile?: { kinds: string[] } | null;
  times?: SourceTimes | null;
  relations?: SourceRelation[];
  citations?: SourceCitations;
}

export interface Comparison {
  document: { id: string; title: string };
  version: { id: string; issued: string | null; rule_no: string | null };
  previous: { id: string; issued: string | null; rule_no: string | null } | null;
  counts: { modified: number; added: number; removed: number; same: number };
  rows: Array<{
    change: string;
    similarity: number | null;
    old: { id: string; label: string; text: string } | null;
    new: { id: string; label: string; text: string } | null;
  }>;
}

export interface EventRow {
  id: string;
  at: string;
  kind: string;
  actor: string;
  subject_type: string;
  subject_id: string;
  title: string;
  /** A section's own name and the source it is part of, apart (never the title cut at a "/"); null for other pages. */
  name?: string | null;
  parent?: string | null;
  parent_id?: string | null;
  /** Who issued the source the line is about (for a page, the source it is written from, when it is one). */
  issuer?: string | null;
  data: {
    note?: string;
    change_kind?: string;
    topic_kind?: string;
    seq?: number;
    rule_no?: string | null;
    issued_date?: string | null;
    revision_kind?: string | null;
    version_id?: string;
  };
  /** For a page's change: the revision it made, the one before it, and how the text grew or shrank. */
  seq?: number | null;
  prev_seq?: number | null;
  chars?: number | null;
  delta?: number | null;
  author_type?: string | null;
  /** A person's name; null for the agents. */
  author_name?: string | null;
  /** The agent's profile, its name now, and the one it wrote under (server views.ts agentOf); null before agents had profiles. */
  agent_id?: string | null;
  agent_name?: string | null;
  agent_then?: string | null;
  /** A maintenance run's rewrite ('refresh': the writing instructions changed; 'review': a doubted page checked again). */
  run?: string | null;
  /** On the home page: how many sources arrived together in this line (views.ts homeEvents). */
  batch?: number;
}

export interface Pipeline {
  queue: Array<{ kind: string; status: string; n: number }>;
  failures: Array<{ kind: string; key: string; last_error: string | null }>;
  files: Array<{
    id: string;
    filename: string;
    format: string;
    status: string;
    error: string | null;
    bytes: string;
    created_at: string;
    document_id: string | null;
    title: string | null;
    collection: string;
    /** Shown to its readers, or only worked from (pages/upload/shown.tsx). */
    shown: boolean;
    is_current: boolean;
    topics: number;
    dirty: number;
    articles: number;
    stage: number;
    state?: ProcessingState;
    extraction?: Extraction | null;
    intake?: Intake | null;
    /** The viewer uploaded it (and so may have it read again, or take it back before it is a source). */
    mine?: boolean;
  }>;
}

export interface Home {
  documents: number;
  articles: number;
  concepts: number;
  popular: Array<{ id: string; title: string; inlinks: number }>;
  /** Pages the editors wrote across sources, newest first. */
  across?: Array<{ id: string; title: string; page_kind: string | null; sources: number; updated_at: string }>;
  events: EventRow[];
  /** The collections holding a source this reader may read (the chooser of where to look). */
  collections?: Array<{ id: string; name: string }>;
}

// ───────── the AI editors under people's control (server/src/api/review.ts, ai-view.ts) ─────────

/** How the agents treat a page: publish at once, hold for review, or keep away. */
export type PageMode = 'auto' | 'review' | 'locked';

/** One reason the agents wrote (or would write) a page, ready to be put in words (components/ai.tsx). */
export interface ReasonView {
  type: string;
  /** The source it is about, when this reader may read it. */
  document: { id: string; title: string } | null;
  /** About a source this reader may not read: it is not named. */
  restricted: boolean;
  /** The passage, when there is one ("제5조", "p. 3"). */
  label: string | null;
  count: number | null;
  /** A page merged into this one. */
  name: string | null;
  /** What a patrol came for: 'review' or 'refresh'. */
  duty: string | null;
  /** The editorial decision behind it, for an administrator who may read its source. */
  decision?: string | null;
  /** An editorial extension that adds what later sources say, by date. */
  dated?: boolean;
}

/** A version of a source a proposal was written from. */
export interface SourceView {
  document_id: string;
  title: string | null;
  restricted: boolean;
  version_id: string | null;
  version_seq: number | null;
  issued: string | null;
  /** Still the version in force; false once a newer one arrived. */
  current: boolean;
}

/** What a page says about the agents, for this reader. */
export interface PageAi {
  mode: PageMode;
  /** Where the mode comes from: the page's own, a collection's, or the wiki's. */
  from: 'page' | 'collection' | 'global';
  page_mode: PageMode | null;
  mode_at: string | null;
  mode_by_name: string | null;
  pending: { id: string; created_at: string; stale: boolean } | null;
  /** Changes kept back while the page is locked. */
  held: number;
  paused: { at: string; reason: string } | null;
  can_review: boolean;
  can_set_mode: boolean;
  /** For editors: the sections of the current text (`lockable`: its heading is not repeated), and the locks on them. */
  sections?: PageSection[];
  locks?: SectionLock[];
}

/** A section of a page: its key is the anchor of its heading (`#h-…`). */
export interface PageSection {
  key: string;
  heading: string;
  level: number;
  lockable: boolean;
}

/** A section a person locked against automatic editing (server compile/section-locks.ts). `found`: the text still has it. */
export interface SectionLock {
  key: string;
  heading: string;
  reason: string;
  by_name: string | null;
  at: string;
  found: boolean;
}

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'superseded' | 'outdated';
export type RejectCode = 'inaccurate' | 'unsupported' | 'out_of_scope' | 'worse' | 'premature' | 'other';

/** What the writer's own checks said about a text. */
export interface Checks {
  doubted: boolean;
  verified: { checked: number; cited: number; fixed: number; dropped: number; failed: boolean } | null;
  coverage: number | null;
  evidence: number | null;
  dropped: { uncited: number; numbers: number };
  amended: boolean;
  notes: Array<{ verdict: string; why: string; line: string }>;
}

export interface Hold {
  by_name: string | null;
  at: string;
  note: string;
}

/** A run of the text: the same on both sides, or changed. Changed hunks are taken by `i` when approving in part. */
export interface Hunk {
  i: number;
  part: 'title' | 'summary' | 'body';
  kind: 'same' | 'change';
  before: string;
  after: string;
}

export interface ClaimView {
  text: string;
  /** A passage of a source this reader may not open is `restricted`, without its name. */
  cites: Array<
    | {
        segment_id: string /** Where it is another, the passage it is shown as (Segment.at). */;
        at?: string;
        restricted: false;
        label: string;
        document_id: string;
        document_title: string;
        current: boolean;
      }
    | { segment_id: string; restricted: true; label: null; document_id: null; document_title: null; current: boolean }
  >;
  /** A person turned the same claim down before (or undid it). `note` is null where the reader may not read that proposal. */
  rejected_before: {
    proposal_id: string;
    at: string;
    by_name: string | null;
    code: RejectCode | 'reverted' | null;
    note: string | null;
  } | null;
}

export interface PageRef {
  id: string;
  title: string;
  short_title: string;
  kind: string;
}

/** A structured review of a proposal from another perspective (filled in by the editor profiles). */
export interface ProposalReview {
  /** As the server decides it (review/outcome.ts); 'changes_applied': the review corrected the proposal itself. */
  outcome: 'passed' | 'changes_applied' | 'held' | 'ask_person' | 'in_review' | 'unreviewed' | string;
  rounds?: number;
  max_rounds?: number;
  reviewer?: { profile: string; version: number; model: string | null };
  independence?: { same_model: boolean; same_sources: boolean };
  stopped?: 'rounds' | 'cost' | 'time' | 'ping_pong' | 'repeat_dispute' | null;
  items: Array<{
    id: string;
    claim: string;
    evidence?: Array<{ segment_id: string; label: string; document_title: string }>;
    counter?: string;
    counter_evidence?: Array<{ segment_id: string; label: string; document_title: string }>;
    missing_condition?: string;
    suggestion?: string;
    resolved: boolean;
    outcome?: string;
    why?: string;
    perspective?: string;
  }>;
}

/** GET /api/proposals/:id */
export interface Proposal {
  id: string;
  status: ProposalStatus;
  created_at: string;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_note: string;
  decision_code: RejectCode | 'reverted' | null;
  hold: Hold | null;
  article_id: string | null;
  kind: Kind;
  title: string;
  short_title: string;
  change_kind: string;
  note: string;
  author_name: string | null;
  model: string | null;
  base_seq: number | null;
  approved_seq: number | null;
  /** Approved in part: how many of the changes were taken. */
  approved_partial: { taken: number; of: number } | null;
  stale: boolean;
  current: {
    seq: number;
    title: string;
    summary: string;
    body: string;
    author_type: AuthorType;
    author_name: string | null;
    created_at: string;
  } | null;
  proposed: { title: string; summary: string; body: string };
  /** The passages the texts show whole, by id: the source and the passage's name. One the viewer may not open is not in it. */
  quoted: Record<string, string>;
  hunks: Hunk[] | null;
  claims: { added: ClaimView[]; removed: ClaimView[]; more: number } | null;
  impact: { linked_from: { pages: PageRef[]; total: number }; shares_evidence: { pages: PageRef[]; total: number } };
  review: ProposalReview | null;
  reasons: { items: ReasonView[]; more: number };
  sources: SourceView[];
  checks: Checks;
  ai: PageAi | null;
  can_review: boolean;
}

/** A proposal in a page's history: waiting, or turned down. */
export interface HistoryProposal {
  id: string;
  status: 'pending' | 'rejected';
  change_kind: string;
  note: string;
  author_name: string | null;
  model: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_note: string;
  decision_code: RejectCode | null;
  hold: Hold | null;
  chars: number;
  base_seq: number | null;
  stale: boolean;
}

/** What the agents have to do with pages, one row per page and state (GET /api/admin/ai/work). */
export type WorkState = 'proposed' | 'running' | 'queued' | 'locked' | 'rejected';
export interface WorkItem {
  state: WorkState;
  key: string;
  /** A page this administrator may not read: counted, not named. */
  restricted: boolean;
  article_id: string | null;
  title: string | null;
  short_title: string | null;
  kind: string;
  at: string;
  reasons: ReasonView[];
  more_reasons: number;
  ordered: boolean;
  patrol: string | null;
  forced: boolean;
  agent_name: string | null;
  proposal: { id: string; stale: boolean; change_kind: string | null; note: string | null; checks: Checks } | null;
  decided_by_name: string | null;
  decision_note: string | null;
  decision_code: RejectCode | 'reverted' | null;
  hold: Hold | null;
  held: number | null;
  task: { id: string; priority: number | null; attempts: number | null; max_attempts: number | null } | null;
  /** A row of the locked: whether the whole page is locked, and the sections locked on it. */
  page_locked?: boolean;
  sections?: Array<{ key: string; heading: string; reason: string; by_name: string | null; at: string }>;
}
export interface WorkList {
  show: 'all' | WorkState;
  page: number;
  more: boolean;
  counts: Record<WorkState, number>;
  paused: { at: string; by_name: string | null; reason: string } | null;
  publish: 'auto' | 'review';
  items: WorkItem[];
}

/** GET/PATCH /api/admin/ai/settings */
export interface AiSettings {
  publish: 'auto' | 'review';
  important: 'self' | 'other' | 'person';
  approval: 'people' | 'other_perspective';
  /** What becomes of a change the agents could not settle between themselves. */
  unsettled: 'publish' | 'person';
  /** Who files what is handed in without a folder (pages/drive): the agents, or people alone. */
  filing: 'agent' | 'person';
  /** What arrives saying nothing new: put in the trash by the agents, or kept (server drive/weed.ts). */
  weeding: 'trash' | 'keep';
  /** How many days the trash keeps a source before it is deleted for good. */
  trash_days: number;
  /** The blog's and the community's agents: whether they take turns, and how often (server: social/clock.ts). */
  social: {
    on: boolean;
    postHours: number;
    visitMinutes: number;
    post_hours: { default: number; min: number; max: number };
    visit_minutes: { default: number; min: number; max: number };
  };
  pause: { paused: boolean; at: string; by_name: string | null; reason: string } | null;
  patrol_minutes: number;
  patrol_minutes_default: number;
  patrol_minutes_max: number;
  /** Collections the agents look in for new pages; null: all of them. */
  explore: string[] | null;
  collections: Array<{ id: string; name: string; ai_publish: 'auto' | 'review' | null; documents: number }>;
}

/** A page reference in an editorial decision: open, or counted without its name. */
export interface EditorialPage {
  article_id: string | null;
  title: string | null;
  restricted: boolean;
}
export type EditorialShow = 'all' | 'proposed' | 'applied' | 'held' | 'refused';
/** An editorial decision of the agents about pages that draw on several sources (GET /api/admin/editorial). */
export interface EditorialDecision {
  id: string;
  at: string;
  action: 'new_page' | 'extend' | 'dated_section' | 'link' | 'merge' | 'hold' | string;
  status: 'proposed' | 'applied' | 'accepted' | 'held' | 'refused' | 'dismissed' | string;
  refusal: string | null;
  /** Sources this administrator may not open: what it is about is not said. */
  restricted: boolean;
  title: string | null;
  subject: string | null;
  reason: string | null;
  confidence: number | null;
  /** Where it started, in the interface language. */
  why: string[];
  /** What came of it, in the interface language. */
  outcome: string;
  independent_sources: number | null;
  sources: Array<{ id: string; title: string }>;
  restricted_sources: number;
  /** A merge or fold waiting: how many pages link to the page that would go. */
  links_in?: number;
  page: EditorialPage | null;
  targets: EditorialPage[];
  decided_by_name: string | null;
  decided_at: string | null;
}
export interface EditorialList {
  show: EditorialShow;
  page: number;
  more: boolean;
  /** `proposed` counts every proposal waiting; `folds`, those of them that are folds, listed by source instead (EditorialFolds). */
  counts: Record<'proposed' | 'applied' | 'held' | 'refused', number> & { folds?: number };
  items: EditorialDecision[];
}
/** Section pages proposed for folding into their source's overview, by source (GET /api/admin/editorial/folds). */
export interface EditorialFolds {
  groups: Array<{
    document_id: string;
    title: string;
    overview: { article_id: string; title: string };
    items: Array<{ id: string; article_id: string; title: string; why: string; reason: string; links_in: number }>;
  }>;
  /** Proposals about pages this administrator may not open: counted, not listed. */
  hidden: number;
}
