import { config } from '../config.ts';
import { unmarked } from '../util/text.ts';
import { LOANWORDS } from './loanwords.ts';
import { os, SearchError } from './os.ts';

/**
 * Index definitions.
 *
 * Korean analysis is configured by hand. The built-in `nori` analyzer drops
 * prefixes (비급여 → 급여, which inverts the meaning) and the `nori_number` filter
 * reads 조 as 10^12 (제12조 → 12000000000000), so neither is used. Each searchable
 * text field has four views: `ko` (morphemes), `.code` (identifiers kept whole:
 * 제12조, RD-200, 제2024-015호), `.bigram` (a recall safety net for text the
 * morphological analyzer splits wrongly) and `.joined`, the pairs of letters of the text with the spaces
 * between Hangul taken out. Korean is spaced loosely, and a file read from a PDF has spaces where a line
 * wrapped inside a word (a name broken over two lines of a narrow table cell): the pairs read either way the same, so a
 * name or a post is found however it was spaced, in the source or in the query (a question typed without spaces).
 *
 * A wiki written in English (CONTENT_LANG=en) keeps the same tokenizer, which passes
 * words in Latin letters through whole, and adds English stemming to the main view, so
 * that "requests" finds "requesting". Korean documents in such a wiki are still analysed
 * as Korean. The main analyzer keeps its name, `ko`, in every content language: the name
 * is in the mapping of indices that exist. The Korean definition is exactly what it was;
 * an index is analysed the way it was created, so changing CONTENT_LANG on a wiki that
 * already has pages takes `cli reindex --drop`.
 */

export const VERSION = 1;
const p = config.indexPrefix;
export const INDEX = {
  pages: `${p}_pages`,
  passages: `${p}_passages`,
  suggest: `${p}_suggest`,
} as const;

/** Text as a mapping filter's rules spell it. */
function escaped(s: string): string {
  return Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');
}

/**
 * Signs that stand for letters and figures and are typed as those: a unit cut as one sign ("㎡", "㎏", "℃"), a Roman
 * numeral ("Ⅱ"), a fraction ("½"), full-width letters ("ＡＢＣ"), a raised figure ("m²"), "㈜", Chinese characters of the
 * compatibility block. Korean documents are full of them and no keyboard has them, so the index and the question both
 * read them as what they stand for. Numbers in circles are left out: "제1항①" would read as 제1항1.
 */
export const PLAIN_SIGNS: string[] = [
  [0x00b2, 0x00b3],
  [0x00b9, 0x00b9],
  [0x00bc, 0x00be],
  [0x2070, 0x209c],
  [0x2100, 0x214e],
  [0x2150, 0x217f],
  [0x3200, 0x321e],
  [0x3300, 0x33ff],
  [0xf900, 0xfad9],
  [0xfb00, 0xfb06],
  [0xff01, 0xff5e],
].flatMap(([from, to]) =>
  Array.from({ length: to! - from! + 1 }, (_, i) => String.fromCodePoint(from! + i)).flatMap((sign) => {
    const plain = sign
      .normalize('NFKC')
      .normalize('NFC')
      .replace(/\u2044/g, '/');
    return plain === sign || !/[\p{L}\p{N}]/u.test(plain) ? [] : [`${escaped(sign)} => ${escaped(plain)}`];
  }),
);

/** Letters with marks read as the bare ones, in the index and in the question: "cafe" finds "café", "Muller" "Müller". */
export const BARE_LETTERS: string[] = [
  [0x00c0, 0x024f],
  [0x0370, 0x03ff],
  [0x0401, 0x0401],
  [0x0451, 0x0451],
  [0x1e00, 0x1fff],
].flatMap(([from, to]) =>
  Array.from({ length: to! - from! + 1 }, (_, i) => String.fromCodePoint(from! + i)).flatMap((letter) => {
    const bare = /\p{L}/u.test(letter) ? unmarked(letter) : letter;
    return bare === letter ? [] : [`${escaped(letter)} => ${escaped(bare)}`];
  }),
);

const analysis = {
  char_filter: {
    plain_signs: { type: 'mapping', mappings: [...PLAIN_SIGNS, ...BARE_LETTERS] },
    // A loan word spelled another way is read as the spelling the index has for it (search/loanwords.ts).
    loanwords: { type: 'mapping', mappings: LOANWORDS.map(([as, readAs]) => `${escaped(as)} => ${escaped(readAs)}`) },
    code_join: { type: 'pattern_replace', pattern: '([A-Za-z]+)-(\\d+)', replacement: '$1$2' },
    // Middle dots, two of which Unicode classes as letters: without this "접수ㆍ처리"
    // is one unknown word and a search for "처리" does not find it.
    dots: {
      type: 'pattern_replace',
      pattern: '[\\u318d\\u119e\\u00b7\\u2027\\uff65\\u2024\\u30fb\\u2219\\u2022\\u22c5]',
      replacement: ' ',
    },
    // The spaces between two Hangul letters, for the pairs read regardless of spacing (`joined`), and between two of the
    // scripts written without any, which a file has where a line wrapped or a label is set wide ("总 则").
    hangul_join: {
      type: 'pattern_replace',
      pattern:
        '(?<=[\\uac00-\\ud7a3])\\s+(?=[\\uac00-\\ud7a3])|(?<=[\\u0e00-\\u0e7f\\u3040-\\u30ff\\u4e00-\\u9fff])\\s+(?=[\\u0e00-\\u0e7f\\u3040-\\u30ff\\u4e00-\\u9fff])',
      replacement: '',
    },
  },
  tokenizer: {
    ko_tok: { type: 'nori_tokenizer', decompound_mode: 'mixed', discard_punctuation: true },
    bigram_tok: { type: 'ngram', min_gram: 2, max_gram: 2, token_chars: ['letter', 'digit'] },
  },
  filter: {
    ko_pos: {
      type: 'nori_part_of_speech',
      // Endings, particles, the copula (이다, 아니다: "누구야" is 누구 + 이 + 야), adverbs and symbols. The prefix
      // tag XPN is kept on purpose.
      stoptags: [
        'EP',
        'EF',
        'EC',
        'ETN',
        'ETM',
        'IC',
        'JKS',
        'JKC',
        'JKG',
        'JKO',
        'JKB',
        'JKV',
        'JKQ',
        'JX',
        'JC',
        'MAG',
        'MAJ',
        'MM',
        'SP',
        'SSC',
        'SSO',
        'SC',
        'SE',
        'XSA',
        'XSV',
        'UNA',
        'NA',
        'VSV',
        'VCP',
        'VCN',
      ],
    },
    // Only where pages are written in English; they do nothing to a word that is not.
    ...(config.contentLang === 'en'
      ? {
          en_possessive: { type: 'stemmer', language: 'possessive_english' },
          en_stem: { type: 'stemmer', language: 'english' },
        }
      : {}),
    code_parts: {
      type: 'word_delimiter_graph',
      catenate_all: true,
      preserve_original: true,
      generate_word_parts: false,
      generate_number_parts: false,
      split_on_numerics: false,
    },
  },
  analyzer: {
    ko: {
      type: 'custom',
      char_filter: ['plain_signs', 'loanwords', 'dots', 'code_join'],
      tokenizer: 'ko_tok',
      filter: [
        'ko_pos',
        'nori_readingform',
        'lowercase',
        ...(config.contentLang === 'en' ? ['en_possessive', 'en_stem'] : []),
      ],
    },
    code: {
      type: 'custom',
      char_filter: ['plain_signs', 'loanwords'],
      tokenizer: 'whitespace',
      filter: ['code_parts', 'lowercase'],
    },
    bigram: {
      type: 'custom',
      char_filter: ['plain_signs', 'loanwords', 'dots'],
      tokenizer: 'bigram_tok',
      filter: ['lowercase'],
    },
    joined: {
      type: 'custom',
      char_filter: ['plain_signs', 'loanwords', 'dots', 'hangul_join'],
      tokenizer: 'bigram_tok',
      filter: ['lowercase'],
    },
  },
};

const text = (opts: { code?: boolean; bigram?: boolean; offsets?: boolean } = {}) => ({
  type: 'text',
  analyzer: 'ko',
  ...(opts.offsets ? { index_options: 'offsets' } : {}),
  fields: {
    ...(opts.code ? { code: { type: 'text', analyzer: 'code' } } : {}),
    ...(opts.bigram
      ? { bigram: { type: 'text', analyzer: 'bigram' }, joined: { type: 'text', analyzer: 'joined' } }
      : {}),
  },
});

const acl = {
  required_audiences: { type: 'keyword' },
  required_count: { type: 'integer' },
  level: { type: 'integer' },
};

/**
 * What a result can be narrowed by, and its issuer as words: the collections and types of the
 * documents behind it, who issued them (as words to search, and whole to filter by), and as of when
 * its content is (as-of.ts). A page carries
 * those of all its sources; a passage of a document, the document's. A date may be a year or a
 * month only, which the date type takes as it is.
 *
 * These came after the first mapping. They are added to an index that lacks them when the
 * process starts (adding a field is allowed; changing one is not), and `cli reindex` fills them.
 */
const facets = () => ({
  // For a page across sources and its sections: the kind of page (compile/editorial.ts, PAGE_KINDS; 'research').
  page_kind: { type: 'keyword' },
  collection_ids: { type: 'keyword' },
  doc_types: { type: 'keyword' },
  issuers: text(),
  issuer_keys: { type: 'keyword' },
  as_of: { type: 'date', format: 'strict_date_optional_time||yyyy-MM||yyyy' },
});

/**
 * What an entry carries beside what is searched. `part`, for an entry that is one part of a long passage
 * (search/parts.ts): the entry the passage would be whole, and which of how many parts this is. `cites`,
 * for a section of a page: the passages it rests on. Kept with the entry, not searched. Added to an index
 * that lacks them like the fields above; `cli reindex` cuts the long passages already indexed.
 */
const partOf = () => ({
  // For a passage of a source: the names of the wiki's sections written from it (search/indexer.ts, aboutOf).
  about: text(),
  // For a passage of a source: the chapters and sections it stands in, which are printed once, over all their passages.
  within: text(),
  // The terms it says the meaning of (segment/defined.ts), in normal form.
  defines: { type: 'keyword' },
  // The dates, telephone numbers, sums and measures it states, each in one form (search/values.ts).
  values: { type: 'keyword' },
  // The names it writes, each after how it sounds, for a query that writes them in other letters (search/heard.ts).
  heard: { type: 'keyword' },
  part: { type: 'object', enabled: false },
  // The passages a section of a page, or this part of it, cites: read back with the entry, not searched.
  cites: { type: 'keyword', index: false, doc_values: false },
  // The same text with its citations where they stand, for an assistant to tell which source says each line: not searched.
  marked: { type: 'text', index: false },
});

/**
 * For a page, the concepts it is where a reader lands for without being called so: those a part of a source
 * covers (compile/write/publish.ts, syncConceptNames). Searched as words, never as the page's name. Added to an
 * index that lacks it like the fields above; `cli reindex` fills it.
 */
const covering = () => ({ covers: text({ bigram: true }) });

const vector = {
  type: 'knn_vector',
  dimension: config.embedding.dims,
  method: { name: 'hnsw', engine: 'lucene', space_type: 'cosinesimil', parameters: { m: 32, ef_construction: 256 } },
};

const settings = (knn: boolean) => ({
  index: {
    number_of_shards: 1, // one shard keeps BM25 statistics exact; split when an index outgrows it
    number_of_replicas: 0,
    refresh_interval: '1s',
    ...(knn ? { knn: true } : {}),
  },
  analysis,
});

/** For an index beside the three above that must be analysed and embedded exactly as they are (eval/rag: the plain-RAG baseline). */
export const indexParts = { settings, text, vector };

const definitions: Record<keyof typeof INDEX, unknown> = {
  pages: {
    settings: settings(false),
    mappings: {
      dynamic: 'strict',
      properties: {
        article_id: { type: 'keyword' },
        topic_id: { type: 'keyword' },
        kind: { type: 'keyword' },
        title: text({ code: true, bigram: true }),
        title_exact: { type: 'keyword' },
        aliases: text({ code: true, bigram: true }),
        aliases_exact: { type: 'keyword' },
        ...covering(),
        questions: text(),
        headings: text(),
        lead: text({ offsets: true }),
        body: text({ code: true, bigram: true, offsets: true }),
        categories: { type: 'keyword' },
        document_ids: { type: 'keyword' },
        authority: { type: 'integer' },
        inlinks: { type: 'integer' },
        updated_at: { type: 'date' },
        ...facets(),
        ...acl,
      },
    },
  },
  passages: {
    settings: settings(true),
    mappings: {
      dynamic: 'strict',
      properties: {
        type: { type: 'keyword' }, // section | segment
        parent: { type: 'keyword' }, // article id or document id: the unit results collapse on
        article_id: { type: 'keyword' },
        document_id: { type: 'keyword' },
        segment_id: { type: 'keyword' },
        anchor: { type: 'keyword' },
        title: text({ code: true }), // parent title, so a passage can match on it
        heading: text({ code: true }),
        path: { type: 'keyword', index: false },
        text: text({ code: true, bigram: true, offsets: true }),
        kind: { type: 'keyword' },
        authority: { type: 'integer' },
        updated_at: { type: 'date' },
        embedding: vector,
        ...partOf(),
        ...facets(),
        ...acl,
      },
    },
  },
  suggest: {
    settings: settings(false),
    mappings: {
      dynamic: 'strict',
      properties: {
        text: { type: 'text', analyzer: 'ko', fields: { bigram: { type: 'text', analyzer: 'bigram' } } },
        display: { type: 'keyword', index: false },
        target: { type: 'keyword' }, // article id
        kind: { type: 'keyword' }, // title | alias
        article_kind: { type: 'keyword' }, // doc | section | concept | changes
        context: { type: 'keyword', index: false }, // the document a section belongs to
        key_syll: { type: 'keyword' },
        key_jamo: { type: 'keyword' },
        key_chosung: { type: 'keyword' },
        weight: { type: 'float' },
        ...acl,
      },
    },
  },
};

/**
 * Create indices that do not exist yet. Each index is `<name>_v<N>` behind an alias
 * `<name>`, so a mapping change is deployed by building `_v<N+1>` and moving the
 * alias, with no window in which search is unavailable.
 */
export async function ensureIndices(): Promise<void> {
  for (const key of Object.keys(INDEX) as Array<keyof typeof INDEX>) {
    const alias = INDEX[key];
    const exists = await os('HEAD', `/_alias/${alias}`).then(
      () => true,
      (e) => {
        if (e instanceof SearchError && e.status === 404) return false;
        throw e;
      },
    );
    if (exists) {
      if (key !== 'suggest')
        await os('PUT', `/${alias}/_mapping`, {
          properties: { ...facets(), ...(key === 'pages' ? covering() : {}), ...(key === 'passages' ? partOf() : {}) },
        });
      continue;
    }
    const body = definitions[key] as Record<string, unknown>;
    await os('PUT', `/${alias}_v${VERSION}`, { ...body, aliases: { [alias]: {} } });
  }
}

export async function dropIndices(): Promise<void> {
  // Exactly this wiki's indices, in every version: the prefix alone would also match a neighbour
  // on the same cluster whose prefix merely begins with ours ("kiwi" and "kiwi_staging").
  const names = Object.values(INDEX).map((alias) => `${alias}_v*`);
  await os('DELETE', `/${names.join(',')}`).catch(() => {});
}
