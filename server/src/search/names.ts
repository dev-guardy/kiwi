/**
 * The other names of what a query names, so that it is searched under each.
 *
 * A source writes a thing out where a person asks for it shortened, or the other way round: the
 * question "기조실장 누구야" names a post the roster that answers it calls 기획조정실장, and the two
 * share no word, so the roster was not found at all ("CISA" and the agency's full name likewise). The
 * wiki already knows what those names are names of: a page answers to its title, its former titles and
 * the aliases its sources give it (compile/aliases.ts). A part of the query that is one of those names
 * is searched again as each other name of that page.
 *
 * Only pages the reader may open lend their names: a name alone tells that a source exists. A section's
 * title ("source/part") and the concepts a part covers (compile/write/publish.ts, syncConceptNames)
 * are not names of a subject, and a name that several pages answer to says nothing of which is meant. No more does the
 * word for a kind of thing that one source shortens a name to ("the Committee"): compile/kind-words.ts.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { kindWords } from '../compile/kind-words.ts';
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** A part of the query that is a name of a page, and that page's other names. */
export interface AlsoCalled {
  said: string;
  as: string[];
}

/** Words of the query read together as one name, at most. */
const SPAN = 4;
/** Other names one name is searched as, and names of a query expanded. */
const OTHERS = 3;
const NAMES = 2;
/** Pages one name may stand for before it is taken to name nothing in particular. */
const AMBIGUOUS = 2;
/** The longest name lent: a long title is a description, not a name a passage writes out. */
const LONGEST = 80;
const HANGUL = /\p{Script=Hangul}$/u;

/**
 * The spans of the query that may be names, each as written and in its normal form. In Korean a word
 * carries its particle ("기조실장은", "기획조정실장에게"): where the whole word names nothing, the word without
 * its last syllable is tried, as long as two are left, and without its last two, as long as three are (two
 * syllables left of four are as often a shorter name inside a longer one as a name and its particle).
 */
export function nameSpans(text: string): Array<{ said: string; norms: string[] }> {
  const words = text.split(/\s+/).filter(Boolean);
  const out: Array<{ said: string; norms: string[] }> = [];
  for (let i = 0; i < words.length; i++)
    for (let n = 1; n <= SPAN && i + n <= words.length; n++) {
      const said = words.slice(i, i + n).join(' ');
      const norms = [normName(said)];
      const last = [...words[i + n - 1]!];
      for (const cut of [1, 2])
        if (last.length - cut >= cut + 1 && last.slice(-cut).every((ch) => HANGUL.test(ch)))
          norms.push(normName([...words.slice(i, i + n - 1), last.slice(0, -cut).join('')].join(' ')));
      out.push({ said, norms: norms.filter((x) => x.length >= 2) });
    }
  return out;
}

/** The parts of `text` that name a page the viewer may open, with that page's other names. */
export async function otherNamesIn(text: string, viewer: Viewer): Promise<AlsoCalled[]> {
  const spans = nameSpans(text);
  const norms = [...new Set(spans.flatMap((s) => s.norms))];
  if (norms.length === 0) return [];
  const rows = await sql<
    {
      norm: string;
      id: string;
      topic_id: string;
      kind: string;
      other: boolean;
      required_audiences: string[];
      level: number;
      names: Array<{ name: string; kind: string }>;
    }[]
  >`
    select an.norm, a.id, a.topic_id, t.kind, an.kind <> 'title' as other, a.required_audiences, a.level,
           (select json_agg(json_build_object('name', o.name, 'kind', o.kind) order by o.kind desc, o.name)
              from article_names o where o.article_id = a.id and o.kind in ('title', 'alias')) as names
    from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
    where an.norm = any(${norms}) and an.kind in ('title', 'alias', 'former')
      and t.kind in ('concept', 'doc', 'synthesis') and a.status <> 'retired' and a.current_revision_id is not null`;
  const open = rows.filter((r) => canSee(viewer, r));
  const concepts = open.filter((r) => r.kind === 'concept');
  const kinds = await kindWords(
    concepts.flatMap((r) => (r.names ?? []).filter((n) => n.kind === 'alias').map((n) => n.name)),
    concepts.map((r) => r.topic_id),
  );
  const seen = open.filter((r) => !(r.other && kinds.has(r.norm)));
  const out: AlsoCalled[] = [];
  const taken = new Set<string>();
  // The longest spans first: "가람시 기획조정실장" before "실장".
  for (const span of [...spans].sort((a, b) => b.said.length - a.said.length)) {
    if (out.length >= NAMES) break;
    if ([...taken].some((t) => t.includes(span.said) || span.said.includes(t))) continue;
    // The whole word before the word without its particle: one that names something as written is that name.
    const norm = span.norms.find((n) => seen.some((r) => r.norm === n));
    if (!norm) continue;
    const pages = seen.filter((r) => r.norm === norm);
    if (new Set(pages.map((p) => p.id)).size > AMBIGUOUS) continue;
    const as = [
      ...new Map(
        pages
          .flatMap((p) => p.names ?? [])
          .map((n) => n.name.trim())
          .filter((n) => n.length <= LONGEST && !n.includes('/'))
          .map((n) => [normName(n), n] as const)
          .filter(([n]) => n.length >= 2 && n !== norm && !norms.includes(n) && !kinds.has(n)),
      ).values(),
    ].slice(0, OTHERS);
    if (as.length === 0) continue;
    taken.add(span.said);
    out.push({ said: span.said, as });
  }
  return out;
}

/** The query again with each named part written as its other name, one variant to each other name. */
export function sayOtherwise(text: string, also: AlsoCalled[]): string[] {
  const out: string[] = [];
  for (const a of also)
    for (const as of a.as) {
      const said = new RegExp(a.said.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const variant = text.replace(said, as);
      if (variant !== text && !out.includes(variant)) out.push(variant);
    }
  return out;
}
