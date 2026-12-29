/**
 * The queries a search sends to the search engine: over pages, over passages and by vector, with the phrases a
 * question quotes, the section it names and the filters a reader narrowed it by.
 */
import { normName } from '../util/text.ts';
import { asPhrase, lexicalFit } from './clauses.ts';
import type { NamedSource } from './plan.ts';
import { FILTER_DATE, type SearchFilters } from './results.ts';
import { valueClauses } from './values.ts';

export const POOL = 60;
const HIGHLIGHT = { pre_tags: ['<mark>'], post_tags: ['</mark>'], encoder: 'html' };

/**
 * Words of a question that say how it is asked, not what it is about ("What did … add to the …"). A snippet does not
 * mark them: marked, every "the" of a result stood out. They still count in the ranking; only the marking leaves
 * them out. Korean needs no list: its particles are not words of the index (schema.ts, ko_pos).
 */
const ASKING = new Set(
  (
    'a an the and or of to in on at by for from with as is are was were be been being do does did what which who whom ' +
    'whose when where why how can could should would will shall may might must it its this that these those there ' +
    'their they them about into than then not no any all some i me my we our you your'
  ).split(' '),
);

/** What a snippet marks of a query: its words but those that only ask; undefined when that is all of them or none. */
export function markedWords(q: string): string | undefined {
  const words = q.split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !ASKING.has(w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')));
  return kept.length === words.length || kept.length === 0 ? undefined : kept.join(' ');
}

/** Queries with letters or digits also match fields that keep codes and numbers whole ("제12조", "RD-200"). */
export const codeLike = (q: string) => /[A-Za-z0-9]/.test(q);

const QUOTE = /["\u201c\u201d\u201e\u00ab\u00bb]/g;

/**
 * A query as typed, taken apart: words in double quotes must appear as written, in that order
 * ("업무의 인계" finds that phrase, not pages that have both words somewhere); everything,
 * quoted or not, is also searched as usual, so the ranking and the meaning-based retrieval see
 * the whole query.
 */
export function phrasesOf(q: string): { text: string; phrases: string[] } {
  const phrases = [
    ...q.matchAll(
      /["\u201c\u201d\u201e\u00ab\u00bb]([^"\u201c\u201d\u201e\u00ab\u00bb]+)["\u201c\u201d\u201e\u00ab\u00bb]/g,
    ),
  ]
    .map((m) => m[1]!.trim())
    .filter(Boolean);
  return { text: q.replace(QUOTE, ' ').replace(/\s+/g, ' ').trim(), phrases };
}

/** Characters (spaces and marks aside) a part of a source's title needs to say which source is meant: "행정업무". */
const SOURCE_PART_MIN = 4;

/**
 * Whether a query names a section the way people do, by its source and its own name:
 * 'full' when it is the source's title and the section's name and nothing else ("가람시 행정업무
 * 운영 규정 업무의 인계·인수"), 'part' when it is the section's name with words that all come
 * from the source's title and together point at it ("인계·인수 행정업무 규정"). The
 * section's name must be there whole; a page's stored title joins the two with "/", which nobody types.
 */
export function namesSection(query: string, source: string, section: string): 'full' | 'part' | undefined {
  const own = normName(section);
  const title = normName(source);
  const words = query.split(/\s+/).map(normName).filter(Boolean);
  const q = words.join('');
  if (own.length < 2 || !title || !q.includes(own)) return undefined;
  if (q === title + own || q === own + title) return 'full';
  for (let at = q.indexOf(own); at >= 0; at = q.indexOf(own, at + 1)) {
    const end = at + own.length;
    // What each word has outside the section's name, before or after it, must be in the title.
    const outside: string[] = [];
    let pos = 0;
    for (const w of words) {
      const from = pos;
      pos += w.length;
      if (from < at) outside.push(w.slice(0, Math.min(w.length, at - from)));
      if (pos > end) outside.push(w.slice(Math.max(0, end - from)));
    }
    const length = outside.reduce((n, p) => n + p.length, 0);
    if (length >= Math.min(SOURCE_PART_MIN, title.length) && outside.every((p) => title.includes(p))) return 'part';
  }
  return undefined;
}

/** Collections one search can be narrowed to at once. */
const MAX_COLLECTIONS = 20;
/** Longer than any issuer a source names; past it the value is not a name. */
const MAX_ISSUER_CHARS = 120;

/** The filters named in an address (?collection=a,b&type=&from=&to=); what is malformed is left out. */
export function filtersOf(param: (name: string) => string | undefined): SearchFilters | undefined {
  const word = (v: string | undefined) => (v && v.length <= 80 && !/[\s,]/.test(v) ? v : undefined);
  const date = (v: string | undefined) => (v && FILTER_DATE.test(v) ? v : undefined);
  const collections = [
    ...new Set(
      (param('collection') ?? '')
        .split(',')
        .map((v) => word(v.trim()))
        .filter((v): v is string => !!v),
    ),
  ]
    .sort()
    .slice(0, MAX_COLLECTIONS);
  // An issuer is a name, spaces and all; only its length and control characters are limited.
  const name = (v: string | undefined) => {
    const trimmed = v?.trim();
    return trimmed && trimmed.length <= MAX_ISSUER_CHARS && !/[\p{Cc}]/u.test(trimmed) ? trimmed : undefined;
  };
  const f: SearchFilters = {
    collections: collections.length ? collections : undefined,
    type: word(param('type')),
    issuer: name(param('issuer')),
    from: date(param('from')),
    to: date(param('to')),
  };
  return Object.values(f).some(Boolean) ? f : undefined;
}

/** The first day after a period given as a year, a month or a day: where "up to and including it" ends. */
export function dayAfter(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number?, number?];
  const next = d
    ? new Date(Date.UTC(y, m! - 1, d + 1))
    : m
      ? new Date(Date.UTC(y, m, 1))
      : new Date(Date.UTC(y + 1, 0, 1));
  return next.toISOString().slice(0, 10);
}

/** The filters as engine filters. An undated result never satisfies a date range. */
export function narrowingFilters(f: SearchFilters | undefined): unknown[] {
  if (!f) return [];
  const out: unknown[] = [];
  if (f.collections?.length) out.push({ terms: { collection_ids: f.collections } });
  if (f.type) out.push({ term: { doc_types: f.type } });
  if (f.issuer) out.push({ term: { issuer_keys: f.issuer } });
  const from = f.from && FILTER_DATE.test(f.from) ? f.from : undefined;
  const to = f.to && FILTER_DATE.test(f.to) ? f.to : undefined;
  if (from || to)
    out.push({
      range: {
        as_of: {
          ...(from ? { gte: from } : {}),
          ...(to ? { lt: dayAfter(to) } : {}),
          format: 'strict_date_optional_time||yyyy-MM||yyyy',
        },
      },
    });
  return out;
}

/** Longer than what a question says of a source's issuer or title; past it the value is not a name. */
const MAX_NAMED_CHARS = 160;

/**
 * The source a question names (search/plan.ts) as conditions for the engine, the strictest first: everything
 * the question says of it, then the same without its date, then, where it gave both who issued the source and
 * what it is called, what it is called alone. The search uses the first that finds anything.
 *
 * Who issued it is looked for as words among a result's issuers and in its title, all of them in one of the
 * two ("SK Securities" is no match for a report on SK hynix by someone else); what it is called, in its title,
 * most of the words; its date is the day, month or year its content is as of. A question's date is often the
 * day a report was printed, and a source's the day before or after: when nothing bears that date, the issuer
 * and the title alone say which source is meant, if less sharply. Who a question says wrote a source may be
 * what the source does not record: a story asked about as `"Diamonds in the Rough" by John Pastier`, held under
 * its title and nobody's name, was no match for both, and the search went to another story with the same words.
 */
export function namedFilters(n: NamedSource | undefined): unknown[][] {
  const words = (v: string | undefined) => {
    const t = v?.replace(/\s+/g, ' ').trim();
    return t && t.length <= MAX_NAMED_CHARS ? t : undefined;
  };
  const issuer = words(n?.issuer);
  const title = words(n?.title);
  const date = n?.date && FILTER_DATE.test(n.date) ? n.date : undefined;
  const called = title ? [{ match: { title: { query: title, minimum_should_match: '2<70%' } } }] : [];
  const who: unknown[] = [
    ...(issuer ? [{ multi_match: { query: issuer, fields: ['issuers', 'title'], operator: 'and' } }] : []),
    ...called,
  ];
  const when = date
    ? [{ range: { as_of: { gte: date, lt: dayAfter(date), format: 'strict_date_optional_time||yyyy-MM||yyyy' } } }]
    : [];
  if (who.length === 0) return when.length ? [when] : [];
  return [...(when.length ? [[...who, ...when]] : []), who, ...(issuer && title ? [called] : [])];
}

/** What a result counts for whose words stand some in one field and some in another, against one that has them in one. */
const ACROSS_FIELDS = 0.5;

/** How many of the query's key words a result must hold: most of them. */
const MOST_WORDS = '2<70%';
/**
 * Where the words are all there is to find it by (no embeddings, or their server was late): of a question told at length,
 * fewer. No passage holds seven in ten of the forty words somebody tells their case in, and by its words alone such a
 * question had found nothing at all.
 */
const WORDS_ALONE = '2<70% 5<50% 10<25%';

/**
 * The lexical clause every result must meet: most of the query's key words, in one field, or some in one and some in
 * another. A question names its source and then what it wants of it: "연구팀의 법정교육 평균 점수는?" has half its words in
 * the title ("법정교육 이수 현황") and half in the rows, neither half is most of them, and by its words nothing was found.
 */
function wordsClause(fit: { q: string; fields: string[]; every: string[] }, alone: boolean): Record<string, unknown> {
  const most = { query: fit.q, operator: 'or', minimum_should_match: alone ? WORDS_ALONE : MOST_WORDS };
  const inOne = { multi_match: { ...most, fields: fit.fields, type: 'most_fields' } };
  if (!fit.every.length) return inOne;
  const across = { multi_match: { ...most, fields: fit.every, type: 'cross_fields', boost: ACROSS_FIELDS } };
  return { dis_max: { queries: [inOne, across] } };
}

/** Letters of Korean, spaced as one likes, and of scripts written without spaces. */
const LOOSELY_SPACED = '[\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー]';
/** Such letters from one end to the other. */
const LOOSE = new RegExp(`^${LOOSELY_SPACED}+$`, 'u');
const LOOSE_WORD = new RegExp(`^${LOOSELY_SPACED}{3,}$`, 'u');

/** At most this many characters, spaces aside, of a query are asked for as one unbroken run of letters. */
const RUN_MOST = 40;

/**
 * What counts for a result that holds the query's key words as one unbroken run of letters, however it is spaced
 * (search/schema.ts, `joined`): a name or a title split by a line wrapped in a table cell, or typed without spaces.
 * Each key word of three letters or more counts on its own as well, which the pairs otherwise find anywhere in a long
 * text, half of it here and half there; and each two words that stand side by side, which are often one name (a
 * technique, a post, an item of a budget) with another matter asked of it after.
 */
function runClauses(key: string, fields: Array<[string, number]>): Record<string, unknown>[] {
  const whole = key.replace(/\s+/g, '');
  if (!new RegExp(LOOSELY_SPACED, 'u').test(whole) || whole.length < 2 || whole.length > RUN_MOST) return [];
  const words = key.split(/\s+/).filter((w) => LOOSE_WORD.test(w));
  const said = key.split(/\s+/);
  // Two words are the whole query, which counts as it is.
  const beside =
    said.length > 2 ? said.slice(1).flatMap((w, i) => (LOOSE.test(said[i]! + w) ? [`${said[i]} ${w}`] : [])) : [];
  const phrase = (query: string, field: string, boost: number) => ({ match_phrase: { [field]: { query, boost } } });
  return [
    ...fields.map(([f, b]) => phrase(key, f, b)),
    ...(words.length > 1 ? words.slice(0, 4).flatMap((w) => fields.map(([f, b]) => phrase(w, f, b / 2))) : []),
    ...beside.slice(0, 4).flatMap((w) => fields.map(([f, b]) => phrase(w, f, b / 2))),
  ];
}

/** Each quoted phrase as a condition every result must meet, in one of the given fields. */
export const phraseFilters = (phrases: string[], fields: string[]) =>
  phrases.map((query) => ({ multi_match: { query, type: 'phrase', fields } }));

/**
 * `key`: the query's key words (search/understand.ts); the query itself when they are not known. `alone`: no search by
 * meaning stands beside this one.
 */
export function pagesQuery(typed: string, filters: unknown[], key = typed, alone = false): Record<string, unknown> {
  const q = key || typed;
  const fields = [
    'title^6',
    'aliases^5',
    // What a part of a source covers counts as much as a heading of it, and is never the page's name (search/indexer.ts).
    'covers^2',
    'questions^2.5',
    'headings^2',
    'lead^2',
    'body',
    'issuers',
    'title.bigram^1.2',
    'aliases.bigram',
    'body.bigram^0.2',
    'title.joined^1.2',
    'aliases.joined',
    'body.joined^0.2',
  ];
  if (codeLike(q)) fields.push('title.code^4', 'aliases.code^3', 'body.code^1.5');
  // A title, a name or a phrase is matched as typed, particles and all, as well as by the key words.
  const as = [...new Set([typed, q])];
  // A long question is asked of fewer fields, so that OpenSearch takes it (search/clauses.ts).
  const fit = lexicalFit(q, fields, ['title^3', 'aliases^3', 'headings', 'lead', 'body', 'issuers']);
  return {
    size: POOL,
    // Which page it is (an entry's id is its page's), and nothing of what it says.
    _source: false,
    query: {
      bool: {
        filter: filters,
        must: [wordsClause(fit, alone)],
        should: [
          ...runClauses(q, [
            ['title.joined', 4],
            ['aliases.joined', 3],
            ['body.joined', 1.5],
          ]),
          ...as.flatMap((t) => [
            { term: { title_exact: { value: normName(t), boost: 30, _name: 'full.title' } } },
            { term: { aliases_exact: { value: normName(t), boost: 18, _name: 'full.alias' } } },
            ...(asPhrase(t)
              ? [
                  { match_phrase: { title: { query: t, boost: 5 } } },
                  { match_phrase: { aliases: { query: t, boost: 4 } } },
                  { match_phrase: { body: { query: t, slop: 2, boost: 2 } } },
                ]
              : []),
          ]),
          // All words present counts for more than many repeats of one word.
          ...(fit.every.length
            ? [
                {
                  multi_match: {
                    query: fit.q,
                    fields: fit.every,
                    type: 'cross_fields',
                    operator: 'and',
                    boost: 3,
                    _name: 'full.terms',
                  },
                },
              ]
            : []),
        ],
      },
    },
  };
}

/**
 * Where the query's words stand in the pages themselves, for the few results no passage of which holds them
 * (search/query.ts). Asked for apart from the pages: marking the words in the text of sixty pages took the engine longer
 * than finding the pages did, and all but a few of the marks were thrown away.
 */
export function pageMarksQuery(ids: string[], said: string[]): Record<string, unknown> {
  const words = [...new Set(said.map((q) => markedWords(q) ?? q))];
  return {
    size: ids.length,
    _source: false,
    query: {
      bool: {
        filter: [{ terms: { article_id: ids } }],
        should: words.map((query) => ({ multi_match: { query, fields: ['lead', 'body'] } })),
      },
    },
    highlight: {
      ...HIGHLIGHT,
      fields: {
        lead: { number_of_fragments: 1, fragment_size: 180 },
        body: { number_of_fragments: 1, fragment_size: 180 },
      },
    },
  };
}

/**
 * `any`: a passage need hold none of the words, which then only say which comes first: the filters are what it must meet.
 * `alone`: as of pagesQuery.
 */
export function passagesQuery(
  typed: string,
  filters: unknown[],
  size = POOL,
  key = typed,
  { any = false, alone = false }: { any?: boolean; alone?: boolean } = {},
): Record<string, unknown> {
  const q = key || typed;
  const fields = [
    'text',
    'heading^2',
    'title^1.5',
    'about^1.5',
    'within',
    'issuers',
    'text.bigram^0.2',
    'text.joined^0.2',
  ];
  if (codeLike(q)) fields.push('text.code^1.5', 'heading.code^3', 'title.code^2');
  const fit = lexicalFit(q, fields, ['text', 'heading', 'title', 'about', 'within', 'issuers']);
  const marked = markedWords(q);
  // A date, a sum or a telephone number the query states is held by a passage however either writes it (search/values.ts).
  const values = valueClauses(typed);
  const must = values.length ? { bool: { should: [wordsClause(fit, alone), ...values] } } : wordsClause(fit, alone);
  return {
    size,
    _source: { excludes: ['embedding'] },
    query: {
      bool: {
        filter: filters,
        must: any ? [] : [must],
        should: [
          ...(any && values.length ? values : []),
          ...(any ? [{ multi_match: { query: fit.q, fields: fit.fields, type: 'most_fields' } }] : []),
          ...runClauses(q, [['text.joined', 2]]),
          ...[...new Set([typed, q])]
            .filter(asPhrase)
            .flatMap((t) => [
              { match_phrase: { text: { query: t, slop: 2, boost: 3 } } },
              { match_phrase: { heading: { query: t, boost: 4 } } },
              { match_phrase: { within: { query: t, boost: 2 } } },
            ]),
          ...(fit.every.length
            ? [
                {
                  multi_match: {
                    query: fit.q,
                    fields: fit.every,
                    type: 'cross_fields',
                    operator: 'and',
                    boost: 3,
                    _name: 'full.terms',
                  },
                },
              ]
            : []),
        ],
      },
    },
    highlight: {
      ...HIGHLIGHT,
      ...(marked ? { highlight_query: { match: { text: { query: marked } } } } : {}),
      fields: { text: { number_of_fragments: 1, fragment_size: 200 } },
    },
  };
}

export function vectorQuery(vector: number[], filters: unknown[], q: string, size = POOL): Record<string, unknown> {
  return {
    size,
    _source: { excludes: ['embedding'] },
    query: { knn: { embedding: { vector, k: size, filter: { bool: { filter: filters } } } } },
    // A passage found by meaning is still shown at the words it shares with the query, where it has any.
    highlight: {
      ...HIGHLIGHT,
      fields: {
        text: {
          number_of_fragments: 1,
          fragment_size: 200,
          highlight_query: { match: { text: { query: markedWords(q) ?? q } } },
        },
      },
    },
  };
}
