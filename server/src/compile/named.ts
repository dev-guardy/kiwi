/**
 * The pages a page names without linking to them.
 *
 * A link is written by the model that writes the page, from a list of titles it is offered, and mostly it writes none:
 * of eighty pages just written, four linked to another. A page on a memory chip named its next generation, its maker
 * and its contracts, each with a page of its own, and led to none of them. So the names are looked for by code. What is
 * found is kept with the links (`links.named`) and counts as one (what links here, how much a page is linked to), and
 * is laid on the text when it is shown (withNames): the stored text stays as it was written, a page that appears
 * tomorrow is linked from the pages that named it today, and a reader who may not open it sees plain words.
 *
 * A name is a page's own where the two speak of the same thing: a page across sources where one of the sources of this
 * page was found to speak of it (topic_evidence, which the mention gate keeps: compile/mention-gate.ts), a concept told
 * within a source on the pages of that source, and a source by its title anywhere. A short form that is the end of the
 * page's own name ("the Committee") is that page's only where the source that shortens it so is spoken of.
 */
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** Pages read in one statement. */
const BATCH = 200;
/** A name in an alphabet of syllables or signs is a name from this many of them; a shorter one is a word of everyday writing. */
const NAME_LEAST = 3;
/** One written like any capitalised word is taken from this length. */
const WORD_LEAST = 4;

const SYLLABIC = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Capitals or digits within the word: "HBM", "HBM4E", "iPhone". No word of running text is written so. */
const MARKED_WORD = /^\S*(?:\S\p{Lu}|\p{L}\S*\d)\S*$/u;

/** Whether a name can be told in running text from the words around it. Pure. */
export function tellableName(name: string): boolean {
  const norm = normName(name);
  if (!/\p{L}/u.test(norm)) return false;
  if (SYLLABIC.test(norm)) return norm.length >= NAME_LEAST;
  if (/\s/.test(name.trim())) return true;
  return MARKED_WORD.test(name.trim()) ? norm.length >= NAME_LEAST : norm.length >= WORD_LEAST;
}

/** What a Korean name may run on into and still be that name: "특별휴가를", "처리과에서는", not "기록관" in "기록관리". */
const PARTICLES =
  '(?:께서|에게서|에게|에서|에|으로서|으로써|으로|로서|로써|로|부터|까지|보다|처럼|마다|만|도|은|는|이라는|라는|이라고|라고|이란|란|이라|라|이며|며|이고|고|이다|다|이자|자|이나|나|이었다|였다|이|가|을|를|의|과|와|하고|인|일|임|등|들|별|및|뿐|조차){0,3}';
/** What a name does not stand in: a link, a citation, a passage shown whole, code, an address. */
const APART = /\[\[[^\]]*\]\]|\[@[^\]]*\]|\{\{[^}]*\}\}|`[^`]*`|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One expression for all the names, the longest first: "HBM4E" is not "HBM4" with a letter after it. */
function anyOf(names: string[]): RegExp | null {
  const parts = [...new Map(names.filter(tellableName).map((n) => [normName(n), n.trim()])).values()]
    .sort((a, b) => b.length - a.length)
    .map((n) => {
      const words = n.split(/\s+/).map(escaped).join('\\s?');
      const end = SYLLABIC.test(n.at(-1)!)
        ? `(?=${PARTICLES}(?![\\p{L}\\p{N}]))(?!\\s*시행(?:령|규칙|세칙))`
        : '(?![A-Za-z0-9]|-[A-Za-z0-9])';
      return `${words}${end}`;
    });
  return parts.length ? new RegExp(`(?<![\\p{L}\\p{N}]|[A-Za-z0-9]-)(?:${parts.join('|')})`, 'giu') : null;
}

/** Whether what was found is the name and not a word that happens to be spelt so, or a piece of a longer name. */
function isTheName(name: string, line: string, at: number): boolean {
  // In the brackets titles are written in stands a whole title: 「도서관 이용 규정」 is not named by 「도서관 이용 규정 해설」.
  const open = Math.max(line.lastIndexOf('「', at), line.lastIndexOf('『', at));
  if (open >= 0 && !/[」』]/.test(line.slice(open, at))) {
    const close = line.slice(at).search(/[」』]/);
    if (close >= 0 && normName(line.slice(open + 1, at + close)) !== normName(name)) return false;
  }
  if (SYLLABIC.test(name) || /\s/.test(name)) return true;
  if (MARKED_WORD.test(name)) return true;
  // A single word like any other is a name where it has its capital, and not from opening a sentence.
  return /^\p{Lu}/u.test(name) && !/(?:^|[.!?:|])[\s*_>#\d.)-]*$/.test(line.slice(0, at));
}

/** The first mention of each name: `lay` says what is written for it, or nothing to go on looking. */
function eachMention(body: string, names: string[], lay: (norm: string, shown: string) => string | null): string {
  const any = anyOf(names);
  if (!any) return body;
  const exact = new Map(names.map((n) => [normName(n), n.trim()]));
  return body
    .split('\n')
    .map((line) => {
      if (/^\s*#{1,6}\s/.test(line)) return line;
      const apart = [...line.matchAll(APART)].map((m) => [m.index, m.index + m[0].length] as const);
      return line.replace(any, (shown: string, ...rest) => {
        const at = rest.find((x): x is number => typeof x === 'number')!;
        if (apart.some(([from, to]) => at < to && at + shown.length > from)) return shown;
        const name = exact.get(normName(shown));
        // "Dock" the product is not "dock" the noun; a name of several words is one in any case of letters.
        if (!name || (!/\s/.test(name) && !SYLLABIC.test(name) && shown !== name)) return shown;
        return isTheName(shown, line, at) ? (lay(normName(shown), shown) ?? shown) : shown;
      });
    })
    .join('\n');
}

/** Which of these names a text mentions, in their normal form. Pure. */
export function namesIn(body: string, names: string[]): Set<string> {
  const found = new Set<string>();
  eachMention(body, names, (norm) => {
    found.add(norm);
    return null;
  });
  return found;
}

/**
 * The text with the first mention of each page made a link to it. `pages`: the page each name leads to, by the name's
 * normal form; `linked`: pages the text links to already. Pure.
 */
export function withNames(body: string, pages: Map<string, { name: string; id: string }>, linked: Set<string>): string {
  const done = new Set(linked);
  return eachMention(
    body,
    [...pages.values()].map((p) => p.name),
    (norm, shown) => {
      const page = pages.get(norm);
      if (!page || done.has(page.id)) return null;
      done.add(page.id);
      return `[[${shown}]]`;
    },
  );
}

/** A name a page is found under, and where it may be meant: on the pages of these sources, or anywhere (null). */
export interface PageName {
  name: string;
  norm: string;
  topic_id: string;
  docs: Set<string> | null;
  /** The space the page is in (spaces/store.ts); none for a page of the wiki. Pages name one another within one. */
  space?: string | null;
  /** How much of a name it is: 0 the page's own title, 1 another name of it, 2 a concept told on a page of a source. */
  rank: number;
}

/**
 * The page a name leads to from a page resting on these sources: of those it may mean there, the one whose own name it
 * is. "심의회" is a name of two committees, each on the pages of its own rules; on a page that rests on both it may be
 * either, and leads nowhere. Pure.
 */
export function meantBy(
  names: PageName[],
  from: { topic_id: string; docs: string[]; space?: string | null },
): PageName | undefined {
  const here = names.filter(
    (x) =>
      x.topic_id !== from.topic_id &&
      (x.space ?? null) === (from.space ?? null) &&
      (!x.docs || from.docs.some((d) => x.docs!.has(d))),
  );
  const best = here.filter((x) => x.rank === Math.min(...here.map((o) => o.rank)));
  return new Set(best.map((x) => x.topic_id)).size === 1 ? best[0] : undefined;
}

/** The names pages are found under, by their normal form, and the lengths of those that begin with two given characters. */
async function pageNames(): Promise<{ byNorm: Map<string, PageName[]>; lengths: Map<string, number[]> }> {
  const rows = await sql<
    { name: string; norm: string; topic_id: string; docs: string[] | null; space: string | null; rank: number }[]
  >`
    select distinct an.name, an.norm, t.id as topic_id, t.space_id as space,
      case when t.kind = 'section' then 2 when an.kind = 'title' then 0 else 1 end as rank,
      case t.kind when 'section' then array[t.document_id]
        when 'concept' then coalesce(
          case when an.kind = 'alias' and length(t.name_norm) > length(an.norm) and right(t.name_norm, length(an.norm)) = an.norm then (
            select array_agg(distinct s.document_id) from jsonb_array_elements(
              case when jsonb_typeof(r.meta->'alias_sources') = 'array' then r.meta->'alias_sources' else '[]' end) x
            join segments s on s.id = x->>'segment_id' where x->>'name' = an.name) end,
          (select array_agg(distinct e.document_id) from topic_evidence e where e.topic_id = t.id)) end as docs
    from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
      join revisions r on r.id = a.current_revision_id
    where a.status <> 'retired' and a.current_revision_id is not null and t.status = 'active' and length(an.norm) >= ${NAME_LEAST}
      and case t.kind when 'concept' then an.kind <> 'former' when 'section' then an.kind = 'concept' when 'doc' then true
            when 'synthesis' then an.kind = 'title' else false end`;
  const byNorm = new Map<string, PageName[]>();
  const lengths = new Map<string, number[]>();
  for (const r of rows) {
    if (!tellableName(r.name)) continue;
    byNorm.set(r.norm, [...(byNorm.get(r.norm) ?? []), { ...r, docs: r.docs && new Set(r.docs) }]);
    const head = r.norm.slice(0, 2);
    const of = lengths.get(head) ?? [];
    if (!of.includes(r.norm.length)) lengths.set(head, [...of, r.norm.length]);
  }
  return { byNorm, lengths };
}

/**
 * Keep what these pages name now, and which page each name leads to; every page without `articleIds`. Returns the
 * topics that are named by more or fewer pages than before, whose count of links is to be taken again.
 */
export async function keepNamed(articleIds?: string[]): Promise<string[]> {
  const all =
    articleIds ??
    (
      await sql<{ id: string }[]>`select id from articles where status <> 'retired' and current_revision_id is not null`
    ).map((r) => r.id);
  if (all.length === 0) return [];
  const { byNorm, lengths } = await pageNames();
  const moved = new Set<string>();
  for (let i = 0; i < all.length; i += BATCH) {
    const ids = all.slice(i, i + BATCH);
    const pages = await sql<
      { id: string; topic_id: string; body: string; docs: string[]; space: string | null; own: string[] | null }[]
    >`
      select a.id, a.topic_id, r.body, r.evidence_document_ids as docs, t.space_id as space,
        (select array_agg(an.norm) from article_names an where an.article_id = a.id) as own
      from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id where a.id = any(${ids}) and a.status <> 'retired'`;
    const rows = pages.flatMap((p) => {
      const own = new Set(p.own ?? []);
      const text = normName(p.body);
      const meant = new Map<string, PageName>();
      for (let at = 0; at < text.length - 1; at++)
        for (const n of lengths.get(text.slice(at, at + 2)) ?? []) {
          const norm = text.slice(at, at + n);
          if (norm.length < n || meant.has(norm) || own.has(norm)) continue;
          const name = meantBy(byNorm.get(norm) ?? [], p);
          if (name) meant.set(norm, name);
        }
      return [
        ...namesIn(
          p.body,
          [...meant.values()].map((m) => m.name),
        ),
      ].map((norm) => ({
        from_article_id: p.id,
        target_norm: norm,
        target_text: meant.get(norm)!.name,
        to_topic_id: meant.get(norm)!.topic_id,
        named: true,
      }));
    });
    const key = (l: { from_article_id: string; target_norm: string }) => `${l.from_article_id} ${l.target_norm}`;
    await sql.begin(async (tx) => {
      const was = new Map(
        (
          await tx<{ from_article_id: string; target_norm: string; to_topic_id: string | null }[]>`
            select from_article_id, target_norm, to_topic_id from links where named and from_article_id = any(${ids}) for update`
        ).map((l) => [key(l), l]),
      );
      const now = new Map(rows.map((r) => [key(r), r]));
      const gone = [...was].filter(([k]) => !now.has(k)).map(([, l]) => l);
      const fresh = rows.filter((r) => was.get(key(r))?.to_topic_id !== r.to_topic_id);
      if (gone.length)
        await tx`
          delete from links l using unnest(${gone.map((l) => l.from_article_id)}::text[], ${gone.map((l) => l.target_norm)}::text[]) as k(a, n)
          where l.named and l.from_article_id = k.a and l.target_norm = k.n`;
      if (fresh.length)
        await tx`
          insert into links ${tx(fresh)}
          on conflict (from_article_id, target_norm) do update set to_topic_id = excluded.to_topic_id, target_text = excluded.target_text
          where links.named`;
      for (const l of [...gone, ...fresh, ...fresh.map((r) => was.get(key(r)))])
        if (l?.to_topic_id) moved.add(l.to_topic_id);
    });
  }
  return [...moved];
}

/** The pages whose named pages may be others now: the name is gone from the page it led to, or has gone to one of these. */
export async function pagesToNameAgain(scope: {
  articleIds: string[];
  norms: string[];
  topicIds: string[];
}): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select distinct l.from_article_id as id from links l
    where l.named and (l.target_norm = any(${scope.norms}) or l.to_topic_id = any(${scope.topicIds})
      or (l.to_topic_id in (select topic_id from articles where id = any(${scope.articleIds}))
        and not exists (select 1 from article_names an join articles a on a.id = an.article_id
                        where a.topic_id = l.to_topic_id and an.norm = l.target_norm and a.status <> 'retired' and a.current_revision_id is not null)))`;
  return rows.map((r) => r.id);
}

/**
 * The pages that say a name of one of these pages: what a page that has just appeared is linked from, and one that
 * goes by another name now. A page that has stood for longer is linked already, or is on the next whole pass.
 */
export async function pagesNaming(articleIds: string[], norms: string[]): Promise<string[]> {
  if (articleIds.length + norms.length === 0) return [];
  const rows = await sql<{ id: string }[]>`
    with said as materialized (
      select distinct lower(an.name) as name from article_names an join articles x on x.id = an.article_id
      where length(an.norm) >= ${NAME_LEAST}
        and ((an.article_id = any(${articleIds}) and x.created_at > now() - interval '1 day') or an.norm = any(${norms}))
    )
    select a.id from articles a join revisions r on r.id = a.current_revision_id
    where a.status <> 'retired' and exists (select 1 from said s where strpos(lower(r.body), s.name) > 0)`;
  return rows.map((r) => r.id);
}
