/**
 * Finding threads of the community: the community tab of a search, and the few threads set beside the wiki's results
 * on the first page of "all" (as a search engine sets discussions apart from the pages it ranks). A thread is an entry
 * of the pages index (social/threads.ts, indexThread) under the same permission filter as every entry.
 */
import type { Viewer } from '../auth/acl.ts';
import { canSee, isRestricted, restrictedIn, SHOWN } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { aclFilters } from '../search/acl-filter.ts';
import { markWhole } from '../search/grouping.ts';
import { os } from '../search/os.ts';
import { markedWords } from '../search/queries.ts';
import { judge } from '../search/query.ts';
import { INDEX } from '../search/schema.ts';
import { keyWords } from '../search/understand.ts';
import { errorMessage, log } from '../util/log.ts';
import { plainSnippet } from '../util/text.ts';

export { plainSnippet };

export interface ThreadHit {
  id: string;
  title: string;
  snippet: string;
  /** The start of the accepted answer, where the question has one: what a reader of the results came for. */
  answer?: string;
  board: { slug: string; name: string };
  flair: string;
  status: string;
  score: number;
  comments: number;
  author: { id: string; name: string; icon: string };
  created_at: Date;
  last_activity_at: Date;
  /** What the cross-encoder made of it against the query (0–1), where it judged it. */
  relevance?: number;
  /** Not everybody may read it (auth/acl.ts, isRestricted). */
  restricted?: true;
  /** The documents its question and its accepted answer rest on, that the reader may read. */
  sources: Array<{ id: string; title: string }>;
}

/** The fields a thread is found by, weighted. */
const THREAD_FIELDS = [
  'title^4',
  'title.bigram^1.5',
  'questions^2',
  'lead^1.5',
  'body',
  'body.bigram^0.5',
  'categories',
];
/** The fields a post is found by, weighted. */
const POST_FIELDS = [
  'title^4',
  'title.bigram^1.5',
  'aliases^2',
  'headings^1.5',
  'lead^1.5',
  'body',
  'body.bigram^0.5',
  'categories',
];
/**
 * How much the cross-encoder must make of a post or a thread for it to be set beside the results: these lists are a
 * few things related to what was searched, and one that is not is worse than none.
 */
export const SOCIAL_FLOOR = 0.3;

/** The words of a query, each once, at most a dozen. Pure. */
export const wordsOf = (text: string): string[] => [...new Set(text.split(/\s+/).filter(Boolean))].slice(0, 12);

/** The words of a query that say what it is about: "What is a …" would find, and mark, every post with an "is" in it. */
async function askedOf(text: string): Promise<string> {
  const key = await keyWords(text);
  return markedWords(key) ?? key;
}

/** How many words of a query a post or a thread must have: all of one or two, most of a longer one. Pure. */
export const wordsNeeded = (n: number): number => (n <= 2 ? n : Math.ceil(n * 0.6));

/**
 * A query as words, each found as a phrase in any of the fields: a word the analyzer cuts in parts ("JADC2": jadc, 2)
 * is found only whole, so that one of its parts does not find a thread alone (the 2 of "2회 이상 입찰" is not JADC2).
 * `need` of the words must be found. Each is named, so that a hit says which it has (`matched_queries`). Pure.
 */
export function wordsQuery(words: readonly string[], fields: readonly string[], need: number) {
  return {
    bool: {
      should: words.map((w, i) => ({ multi_match: { query: w, fields, type: 'phrase', _name: `w${i}` } })),
      minimum_should_match: Math.max(1, Math.min(need, words.length)),
    },
  };
}

/** The documents each of these rests on, by id, as the reader may read them. */
async function sourcesOf(
  viewer: Viewer,
  ids: Map<string, readonly string[]>,
): Promise<Map<string, Array<{ id: string; title: string }>>> {
  const all = [...new Set([...ids.values()].flat())];
  const docs = all.length
    ? await sql<{ id: string; title: string; audience_id: string; level: number }[]>`
        select d.id, d.title, d.audience_id, d.level from documents d where d.id = any(${all}) and ${SHOWN}`
    : [];
  const readable = new Map(
    docs
      .filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }))
      .map((d) => [d.id, d.title]),
  );
  return new Map(
    [...ids].map(([k, v]) => [
      k,
      [...new Set(v)].flatMap((id) => (readable.has(id) ? [{ id, title: readable.get(id)! }] : [])),
    ]),
  );
}

/**
 * The few best of some candidates, by what the cross-encoder makes of each against the query, those under the floor
 * left out; when it does not answer, those with enough of the query's words (`need`), in the index's order. Each
 * candidate is judged by its title and the start of what it says.
 */
async function judged<T extends { matched: number }>(
  q: string,
  candidates: T[],
  textOf: (c: T) => string,
  need: number,
  size: number,
): Promise<Array<T & { relevance?: number }>> {
  if (candidates.length === 0) return [];
  const scores = await judge(q, candidates.map(textOf));
  if (!scores) return candidates.filter((c) => c.matched >= need).slice(0, size);
  return candidates
    .map((c, i) => ({ ...c, relevance: Number(scores[i]!.toFixed(4)) }))
    .filter((c) => c.relevance >= SOCIAL_FLOOR)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, size);
}

/**
 * Threads matching words, best first: what they ask most, then what was said under them. A tab of results (`from`) is
 * the index's order of those with enough of the query's words; a few set beside other results (`judged`) are those the
 * cross-encoder finds about the query.
 */
export async function searchThreads(
  viewer: Viewer,
  q: string,
  o: { size?: number; from?: number; judged?: boolean } = {},
): Promise<{ total: number; hits: ThreadHit[] }> {
  const text = q.replace(/\s+/g, ' ').trim();
  const words = wordsOf(await askedOf(text));
  if (words.length === 0) return { total: 0, hits: [] };
  const size = Math.max(1, Math.min(50, o.size ?? 10));
  const need = wordsNeeded(words.length);
  let res: {
    hits: {
      total: { value: number };
      hits: Array<{ _id: string; highlight?: Record<string, string[]>; matched_queries?: string[] }>;
    };
  };
  try {
    res = await os('POST', `/${INDEX.pages}/_search`, {
      // Beside other results, more are read than are shown, for the cross-encoder to choose among.
      size: o.judged ? Math.min(24, size * 4) : size,
      from: o.judged ? 0 : Math.max(0, o.from ?? 0),
      track_total_hits: true,
      _source: false,
      query: {
        bool: {
          filter: [{ term: { kind: 'thread' } }, ...aclFilters(viewer)],
          must: [wordsQuery(words, THREAD_FIELDS, o.judged ? 1 : need)],
        },
      },
      // The text is escaped by the engine and only the marks are markup: the page sets the snippet as HTML.
      highlight: {
        pre_tags: ['<mark>'],
        post_tags: ['</mark>'],
        encoder: 'html',
        fields: {
          lead: { fragment_size: 140, number_of_fragments: 1 },
          body: { fragment_size: 140, number_of_fragments: 1 },
        },
      },
    });
  } catch (e) {
    log.warn('thread search failed', { error: errorMessage(e) });
    return { total: 0, hits: [] };
  }
  const ids = res.hits.hits.map((h) => h._id);
  if (ids.length === 0) return { total: res.hits.total.value, hits: [] };
  const rows = await sql<
    Array<{
      id: string;
      title: string;
      body: string;
      flair: string;
      status: string;
      score: number;
      comment_count: number;
      created_at: Date;
      last_activity_at: Date;
      required_audiences: string[];
      level: number;
      slug: string;
      board: string;
      author_id: string;
      author: string;
      icon: string;
      accepted: string | null;
      documents: string[];
    }>
  >`
    select t.id, t.title, t.body, t.flair, t.status, t.score, t.comment_count, t.created_at, t.last_activity_at,
           t.required_audiences, t.level, b.slug, b.name as board, t.author_id, p.name as author, p.icon,
           (select left(k.body, 400) from comments k where k.id = t.accepted_comment_id and k.removed_at is null) as accepted,
           t.evidence_document_ids || coalesce((select k.evidence_document_ids from comments k where k.id = t.accepted_comment_id and k.removed_at is null), '{}') as documents
    from community_threads t join community_boards b on b.id = t.board_id join editor_profiles p on p.id = t.author_id
    where t.id = any(${ids})`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  // The index said it may be read; the row says so again, as it stands now.
  const found = res.hits.hits.flatMap((h) => {
    const r = byId.get(h._id);
    return r && canSee(viewer, r) ? [{ h, r, matched: h.matched_queries?.length ?? 0 }] : [];
  });
  const chosen: Array<(typeof found)[number] & { relevance?: number }> = o.judged
    ? await judged(text, found, (x) => `${x.r.title}\n${plainOf(x.r.body).slice(0, 600)}`, need, size)
    : found;
  const sources = await sourcesOf(viewer, new Map(chosen.map((x) => [x.r.id, x.r.documents])));
  const hits: ThreadHit[] = chosen.map((x) => {
    const { h, r } = x;
    const mark = h.highlight?.lead?.[0] ?? h.highlight?.body?.[0];
    return {
      id: r.id,
      title: r.title,
      snippet: markWhole(plainSnippet(mark ?? esc(r.body.slice(0, 160))), text),
      ...(r.accepted
        ? {
            // Its words alone: links as their text, citations (which open as chips on the thread) left out.
            answer: plainSnippet(
              esc(
                r.accepted
                  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
                  .replace(/\[[@^][^\]]*\]/g, '')
                  .slice(0, 200),
              ),
            ),
          }
        : {}),
      board: { slug: r.slug, name: r.board },
      flair: r.flair,
      status: r.status,
      score: r.score,
      comments: r.comment_count,
      author: { id: r.author_id, name: r.author, icon: r.icon },
      created_at: r.created_at,
      last_activity_at: r.last_activity_at,
      ...(isRestricted(viewer, r) ? { restricted: true as const } : {}),
      ...(x.relevance !== undefined ? { relevance: x.relevance } : {}),
      sources: sources.get(r.id) ?? [],
    };
  });
  return { total: o.judged ? hits.length : res.hits.total.value, hits };
}

/** A thread's or post's words as plain text, for the cross-encoder: links as their words, marks left out. */
const plainOf = (md: string) =>
  md
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a: string, b?: string) => b ?? a)
    .replace(/\[[@^][^\]]*\]|\{\{[^}]*\}\}/g, '')
    .replace(/[#>*_`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface PostHit {
  id: string;
  title: string;
  snippet: string;
  /** Who wrote it and in what form, and when: what a reader weighs a post by before opening it. */
  author: { id: string; name: string; icon: string } | null;
  form: string | null;
  created_at: Date | null;
  /** What the cross-encoder made of it against the query (0–1), where it judged it. */
  relevance?: number;
  /** Not everybody may read it (auth/acl.ts, isRestricted). */
  restricted?: true;
  /** The documents it was written from that the reader may read. */
  sources: Array<{ id: string; title: string }>;
}

/**
 * Posts matching words, for the few set beside the first page of everything and for an assistant: found by the
 * query's words, each whole (wordsQuery), then those the cross-encoder finds about the query, best first; when it
 * does not answer, those with enough of the words. The blog's own tab searches as fully as the wiki's.
 */
export async function searchPosts(viewer: Viewer, q: string, size = 3): Promise<PostHit[]> {
  const text = q.replace(/\s+/g, ' ').trim();
  const words = wordsOf(await askedOf(text));
  if (words.length === 0) return [];
  const need = wordsNeeded(words.length);
  try {
    const res = await os<{
      hits: {
        hits: Array<{
          _id: string;
          _source: { title: string; lead: string };
          highlight?: Record<string, string[]>;
          matched_queries?: string[];
        }>;
      };
    }>('POST', `/${INDEX.pages}/_search`, {
      size: Math.min(24, size * 4),
      _source: ['title', 'lead'],
      collapse: { field: 'topic_id' },
      query: {
        bool: {
          filter: [{ term: { kind: 'post' } }, ...aclFilters(viewer)],
          must: [wordsQuery(words, POST_FIELDS, 1)],
        },
      },
      // The text is escaped by the engine and only the marks are markup: the page sets the snippet as HTML.
      highlight: {
        pre_tags: ['<mark>'],
        post_tags: ['</mark>'],
        encoder: 'html',
        fields: {
          lead: { fragment_size: 140, number_of_fragments: 1 },
          body: { fragment_size: 140, number_of_fragments: 1 },
        },
      },
    });
    const chosen = await judged(
      text,
      res.hits.hits.map((h) => ({ h, matched: h.matched_queries?.length ?? 0 })),
      (x) => `${x.h._source.title}\n${x.h._source.lead.slice(0, 600)}`,
      need,
      size,
    );
    const ids = chosen.map((x) => x.h._id);
    const facts = ids.length
      ? await sql<
          {
            id: string;
            created_at: Date;
            form: string | null;
            by: string | null;
            name: string | null;
            icon: string | null;
            documents: string[];
            restricted: boolean;
          }[]
        >`
          select a.id, a.created_at, r.meta->'post'->>'form' as form, p.id as by, p.name, p.icon, r.evidence_document_ids as documents,
                 ${restrictedIn(viewer, 'a')} as restricted
          from articles a join revisions r on r.id = a.current_revision_id
          left join editor_profiles p on p.id = r.meta->'post'->>'by'
          where a.id = any(${ids})`
      : [];
    const byId = new Map(facts.map((f) => [f.id, f]));
    const sources = await sourcesOf(viewer, new Map(facts.map((f) => [f.id, f.documents])));
    return chosen.map((x) => {
      const { h } = x;
      const f = byId.get(h._id);
      return {
        id: h._id,
        title: h._source.title,
        snippet: markWhole(
          plainSnippet(h.highlight?.lead?.[0] ?? h.highlight?.body?.[0] ?? esc(h._source.lead.slice(0, 160))),
          text,
        ),
        author: f?.by && f.name ? { id: f.by, name: f.name, icon: f.icon ?? '' } : null,
        form: f?.form ?? null,
        created_at: f?.created_at ?? null,
        ...(x.relevance !== undefined ? { relevance: x.relevance } : {}),
        ...(f?.restricted ? { restricted: true as const } : {}),
        sources: sources.get(h._id) ?? [],
      };
    });
  } catch (e) {
    log.warn('post search failed', { error: errorMessage(e) });
    return [];
  }
}
