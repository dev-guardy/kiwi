/**
 * Words that say what kind of thing something is, taken for the name of one of its kind.
 *
 * A source shortens the names it uses often: "the Harbour Safety Committee (the Committee)". Within that source the
 * short form is the name of the one it means. To everybody else it is the word for all of them: a page that answers to
 * "Committee" is what a search for the word opens first, and what every other committee's pages lead to.
 *
 * Which words are such is told by the wiki's own pages and by no list: one that ends the names of several others.
 */
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** Other pages whose names end in a word that make it the word for their kind. */
const OF_A_KIND = 2;

const SYLLABIC = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Whether a longer name ends in this one: "Harbour Safety Committee" in "Committee", 안전심의회 in 심의회. In an alphabet
 * of letters only a whole word counts: "Program" does not end in "RAM". Pure.
 */
export function endsIn(name: string, ending: string): boolean {
  const [n, e] = [normName(name), normName(ending)];
  if (e.length < 2 || n.length <= e.length || !n.endsWith(e)) return false;
  if (SYLLABIC.test(e[0]!)) return true;
  const words = name.trim().split(/[\s\-–/]+/);
  return words.some((_, i) => i > 0 && normName(words.slice(i).join('')) === e);
}

/**
 * Of these names, in their normal form, those that are the word for a kind: pages across sources with another name end
 * in them. `except`: the page whose names they are. `readers`: only pages that all of them may open are counted, since
 * what a page is not called must not tell that others exist.
 */
export async function kindWords(
  names: string[],
  except: string[],
  readers: { required_audiences: string[]; level: number } | null = null,
): Promise<Set<string>> {
  const norms = [...new Set(names.map(normName))].filter((n) => n.length >= 2);
  if (norms.length === 0) return new Set();
  const rows = await sql<{ norm: string; name: string }[]>`
    select distinct n.norm, t.name from unnest(${norms}::text[]) n(norm)
    join topics t on length(t.name_norm) > length(n.norm) and right(t.name_norm, length(n.norm)) = n.norm
    join articles a on a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null
    where t.kind = 'concept' and t.status = 'active' and t.space_id is null and not (t.id = any(${except}))
      ${readers ? sql`and a.required_audiences <@ ${readers.required_audiences}::text[] and a.level <= ${readers.level}` : sql``}`;
  return new Set(norms.filter((n) => rows.filter((r) => r.norm === n && endsIn(r.name, n)).length >= OF_A_KIND));
}
