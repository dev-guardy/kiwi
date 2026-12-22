/**
 * Autocomplete: titles that match what is typed so far, whether it is typed as syllables, as jamo, as initial
 * consonants or as Hangul on an English keyboard layout.
 */
import { fullest, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { popularityOf } from '../popularity.ts';
import { isChosungOnly, jamoKey, mistypedIn, qwertyToJamo, syllableKey } from '../util/hangul.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { aclFilters, viewerScope } from './acl-filter.ts';
import { suggestCache } from './cache.ts';
import { os } from './os.ts';
import { READERS_HALF, sat } from './ranking.ts';
import type { OsSearch, Suggestion } from './results.ts';
import { INDEX } from './schema.ts';

/** How far readers may move a completion: enough to order near-ties, not to put a worse match first. */
const SUGGEST_READERS_LIFT = 0.25;
/** Names looked at for one that was meant and mistyped, where nothing begins or reads as typed. */
const MISTYPED_LOOKED = 40;

/**
 * Completions for a partly typed query. Works while a syllable is still being
 * composed ("킥볻" → "킥보드"), on initial consonants ("ㅊㅇㅎㄱ"), and when the
 * keyboard was left in English ("cjddnjs"). Only names the viewer may see are
 * candidates, so a completion never reveals a title.
 */
export async function suggest(input: string, viewer: Viewer, size = 8): Promise<Suggestion[]> {
  const q = input.trim().slice(0, 60);
  if (!q) return [];
  const key = `${viewerScope(viewer)}|${q}`;
  const cached = suggestCache.get(key);
  if (cached) return cached;
  const should: unknown[] = [];
  if (isChosungOnly(q)) should.push({ prefix: { key_chosung: { value: syllableKey(q), boost: 2 } } });
  else {
    // The very name typed, before the longer ones that begin with it, however much more those are read.
    should.push({ term: { key_syll: { value: syllableKey(q), boost: 12 } } });
    should.push({ prefix: { key_syll: { value: syllableKey(q), boost: 4 } } });
    should.push({ prefix: { key_jamo: { value: jamoKey(q), boost: 3 } } });
    should.push({ match: { text: { query: q, operator: 'and', boost: 1.5 } } });
    if (syllableKey(q).length >= 2)
      should.push({ match: { 'text.bigram': { query: q, minimum_should_match: '100%', boost: 0.5 } } });
    const typed = qwertyToJamo(q);
    if (typed)
      should.push(
        { term: { key_jamo: { value: typed, boost: 6 } } },
        { prefix: { key_jamo: { value: typed, boost: 2 } } },
      );
  }
  let out: Suggestion[] = [];
  const named = async (should: unknown[], size: number) =>
    (
      await os<OsSearch<{ display: string; target: string; kind: string; article_kind?: string; context?: string }>>(
        'POST',
        `/${INDEX.suggest}/_search`,
        {
          size,
          _source: ['display', 'target', 'kind', 'article_kind', 'context'],
          query: {
            function_score: {
              query: { bool: { filter: aclFilters(viewer), should, minimum_should_match: 1 } },
              field_value_factor: { field: 'weight', missing: 1 },
              boost_mode: 'multiply',
            },
          },
        },
      )
    ).hits?.hits ?? [];
  try {
    // One line per article: a section is listed by its own name, with its document beside it.
    // Among names that match about as well, the page people read more comes first.
    let matched = await named(should, size * 3);
    // A slip of the finger in a long name ("근무성적평졍") begins no name and is a word of none: the names that share most
    // of its pairs of letters are looked through for the one that was meant.
    if (matched.length === 0 && !isChosungOnly(q))
      matched = (
        await named([{ match: { 'text.bigram': { query: q, minimum_should_match: '50%' } } }], MISTYPED_LOOKED)
      ).filter((h) => mistypedIn(q, h._source.display));
    const readers = await popularityOf([...new Set(matched.map((h) => h._source.target))]);
    const found = matched
      .map((h, at) => ({
        h,
        at,
        score: h._score * (1 + SUGGEST_READERS_LIFT * sat(readers.get(h._source.target) ?? 0, READERS_HALF)),
      }))
      .sort((x, y) => y.score - x.score || x.at - y.at)
      .map((x) => x.h);
    // Names of a variant the viewer has a fuller version of would lead to the lesser page.
    const targets = [...new Set(found.map((h) => h._source.target))];
    const lesser = new Set(
      targets.length
        ? (
            await sql<
              { id: string }[]
            >`select a.id from articles a where a.id = any(${targets}) and not ${fullest(viewer, 'a')}`
          ).map((r) => r.id)
        : [],
    );
    const seen = new Set<string>();
    for (const h of found) {
      if (lesser.has(h._source.target)) continue;
      const text = h._source.display.trim();
      if (seen.has(h._source.target) || seen.has(`n:${normName(text)}`)) continue;
      seen.add(h._source.target);
      seen.add(`n:${normName(text)}`);
      out.push({
        text,
        article_id: h._source.target,
        kind: h._source.kind,
        article_kind: h._source.article_kind ?? 'section',
        ...(h._source.context ? { context: h._source.context } : {}),
      });
      if (out.length >= size) break;
    }
  } catch (e) {
    log.warn('suggest failed', { error: errorMessage(e) });
    out = [];
  }
  suggestCache.set(key, out);
  return out;
}
