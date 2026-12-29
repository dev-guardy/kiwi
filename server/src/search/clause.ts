/**
 * A part of a source asked for by the source and the part: "도서관법 28조", "당직 예규 별표 2", or a source's title and
 * a heading of it.
 *
 * Asked word for word, such a query matches every section of the source by its title, and the part asked for by a
 * word or a number among many: a passage that cites a part by its key holds the key as much as the part itself. So
 * the source is read out of the query, and then the part:
 *
 *   - A place by its number (search/places.ts), however it is typed, and the source by any name it goes by: its
 *     title, the short name it is printed with, the one other sources give it (search/linked.ts), or enough words of
 *     its title that only it has. Each place is of the source named before it, so that a query may ask for places in
 *     several. The segmenter gave every article, appendix and form its key, whatever the text says after it.
 *   - Else a heading: the passage whose heading holds what the query says besides the title.
 *   - Else a row that holds the rest, where only a passage or two of the source have one: a line of an appendix, a
 *     name in a table.
 *
 * Where the source is surely named, what the query says besides its name is also searched for within it, on its own:
 * the words of the title are in every passage of the source, and drown those that tell one from another.
 *
 * The search puts those passages among its candidates and the source before the pages that only share its title's words
 * (search/query.ts); an assistant is given them first (api/agent.ts).
 *
 * Where the wiki holds no such source, or the source has no such place, that is known too, and said: what the wiki has
 * of an article of a law it does not hold is the passages that cite it.
 *
 * Nothing is guessed: a query that names no source, or names more than one equally, names nothing here.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { annexTitle, isAnnexKey } from '../segment/annex.ts';
import { nameNorm, type PlaceKey } from '../segment/refs.ts';
import { ruleOf, withoutRule } from '../segment/rules.ts';
import { namesAct, SURE, shortenedBy } from '../segment/shortened.ts';
import { headingOf } from '../segment/special.ts';
import type { PartSaid } from '../segment/within.ts';
import { jamoKey } from '../util/hangul.ts';
import { normName, withinEdits } from '../util/text.ts';
import { mayRead } from './linked.ts';
import { headingsOf, isDivision, type PagesSaid, pagesOf } from './numbered.ts';
import { holdsWords, type NameRun, nameRuns, PARTICLE, placesIn } from './places.ts';

/** A part of a title this long (spaces and marks aside) says which source is meant. */
const TITLE_PART_MIN = 5;
/** A key or a heading is looked for by this much of the query at least. */
const PART_MIN = 2;
/** More sources than this answering to the query: it names none of them. */
const SOURCES_MOST = 2;
/** Parts of one source given for a heading, or for the words they hold, at most. */
const PARTS_MOST = 2;
/** A heading said among other words has this many letters at least: "취소", "신청" are said of anything. */
const HEADING_SAID_MIN = 4;
/** Words this short say what is wanted of a source ("개요", "요약"), not a row of it. */
const ROW_LETTERS = 3;
/** Words that rows in more passages of the source than this hold point at none of them. */
const HOLDING_MOST = 2;
/** A name the query has whole, as words of its own, may be this short: "도서관법". */
const NAME_MIN = 3;
/** Words read together as a name, at the most. */
const NAME_WORDS = 14;
/** A source is surely meant by this much of its title. */
const SURE_SHARE = 0.5;
/** Passages given for one place: a long article is cut in parts, a chapter holds many articles. */
const PLACE_MOST = 4;
const DIVISION_MOST = 8;
/** Pages given for a range of them, and passages of them all. */
const PAGES_MOST = 5;
const PAGE_PASSAGES_MOST = 16;
/** Passages that cite a place, given where the place itself is not held. */
const CITING_MOST = 6;
/** A name typed wrong by one stroke is still read where it has this many letters, and one name only is so near. */
const NEAR_MIN = 3;
/** After a source was named, words that only a title shares name another by this many letters, or as a rule's name ends: "내용", "비교" name none. */
const NAMED_AGAIN_MIN = 4;
/** Titles a short name may be made of before it is said to name none: a rule of a file and the file count twice. */
const MADE_MOST = 4;
/** Words for a source of any kind, said after its name: "별자리 교재 88쪽", "the travel handbook file, page 3". */
const A_SOURCE =
  /[\s,]+(?:자료|문서|파일|책|교재|교범|매뉴얼|보고서|리포트|발표|발표\s?자료|원문|원본|본문|규정|피피티|ppt|pdf|hwp|document|file|book|deck|slides?|report|manual|paper)(?:에서|의|에)?\s*$/i;
/** Words that end as the name of a rule does: a source meant by name, held or not. */
const RULE_NAME = /[가-힣](?:법률|법|시행령|시행규칙|규칙|훈령|예규|규정|고시|지시|지침|조례)$|(?!대통)[가-힣]{2}령$/;
/** What a title goes on with after the name of a rule, where it is another that carries that one out. */
const CARRIES_OUT = /^(?:시행령|시행규칙|시행세칙)/;

/** A word for a kind of rule, and nothing else. */
const KIND_ALONE = /^(?:법률?|영|시행령|시행규칙|규칙|훈령|예규|규정|고시|지시|지침|조례)(?:에서|의|은|는|을|를|에)?$/;

export interface NamedPart {
  document_id: string;
  segment_id: string;
}

/** A place a query asks for by its number. */
export interface PlaceAsked {
  /** The place, by its key: "제28조". */
  place: PlaceKey;
  /** The part of it that is asked for: its second paragraph. */
  part?: PartSaid;
  /** The source it is asked of: its title where the wiki holds it, else the name as typed. */
  source: string;
  document_id?: string;
  /** Which rule of its file the source is, where the file holds several (segment/rules.ts). */
  rule?: number;
  /** The passages that are the place, in order; none where the source, or the place in it, is not held. */
  segments: string[];
  /** Of a page or a slide with text: the pictures on it. */
  figures?: string[];
  /** Where there are none: passages of other sources that cite the place. */
  citing: NamedPart[];
}

interface Source {
  id: string;
  title: string;
  version: string;
  /** Which rule of the file it is, where it is one of several the file holds: 0 for the source as a whole. */
  rule: number;
}

/** Of the sources a name answers to, a rule of a file and not the file as well. */
const nearest = <T extends Source>(list: T[]): T[] =>
  list.filter((d) => d.rule > 0 || !list.some((o) => o.id === d.id && o.rule > 0));

/** The source named before a place, or after it: by all the words there, or by those before a word for a source of any kind. */
async function sourceNamed(text: string, viewer: Viewer, again = false): ReturnType<typeof sourceCalled> {
  const named = await sourceCalled(text, viewer, again);
  if (named && 'held' in named) return named;
  const less = text.replace(A_SOURCE, '');
  return (less.trim() && less !== text ? await sourceCalled(less, viewer, again) : undefined) ?? named;
}

/** The sources a run of words before a place names, by a name one goes by, or by words only its title has. */
async function sourceCalled(
  text: string,
  viewer: Viewer,
  again = false,
): Promise<{ held: Source[] } | { name: string; norms: string[] } | undefined> {
  const runs = nameRuns(text);
  if (runs.length === 0) return undefined;
  const norms = [...new Set(runs.flatMap((r) => r.norms))];
  const docs = (
    await sql<
      {
        id: string;
        title: string;
        title_norm: string;
        version: string;
        audience_id: string;
        level: number;
        rule: number;
        names: string[];
      }[]
    >`
      select d.id, d.title, d.title_norm, d.current_version_id as version, d.audience_id, d.level, 0 as rule,
             coalesce((select array_agg(n.name) from document_names n where n.document_id = d.id and n.rule = 0), '{}') as names
      from documents d where d.current_version_id is not null
      union all
      -- Each rule of a file that holds several, by its own name.
      select d.id, coalesce(min(n.printed), d.title), min(n.name), d.current_version_id, d.audience_id, d.level, n.rule, array_agg(n.name)
      from documents d join document_names n on n.document_id = d.id and n.rule > 0
      where d.current_version_id is not null group by d.id, n.rule`
  ).filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }));
  // What other sources call it for short, where they all mean the same by it: of those this reader may read, as is every
  // name here. A name only a sealed source has is one the wiki does not know.
  const given = await sql<{ short: string; names: string[]; printed: string }[]>`
    select g.short, array_agg(distinct g.name) as names, min(g.printed) as printed
    from names_given g join documents d on d.id = g.document_id
    where g.short = any(${norms}) and ${mayRead(viewer)} group by g.short`;
  const longFor = new Map(
    given.filter((g) => g.names.length === 1).map((g) => [g.short, { name: g.names[0]!, printed: g.printed }]),
  );
  const cited = new Set(
    (
      await sql<{ name: string }[]>`
        select distinct r.name from passage_refs r join documents d on d.id = r.document_id
        where r.name = any(${norms}) and ${mayRead(viewer)}`
    ).map((r) => r.name),
  );
  const called = (run: NameRun) => {
    const asks = new Set(run.norms.flatMap((n) => [n, ...(longFor.has(n) ? [longFor.get(n)!.name] : [])]));
    return nearest(docs.filter((d) => asks.has(d.title_norm) || d.names.some((n) => asks.has(n))));
  };
  // The words set against the place, the longest name first: one a source here goes by, or one that sources here give
  // to a source that is not here ("박물관법 시행령" is not the decree this wiki holds, though both are called 시행령).
  const beside = runs.filter((r) => r.away === 0);
  for (const run of beside) {
    const held = called(run);
    if (held.length) return held.length <= SOURCES_MOST ? { held } : undefined;
    const long = run.norms.map((n) => longFor.get(n)).find(Boolean);
    if (long) return { name: long.printed, norms: [long.name] };
    // "국가계약법", of the "국가를 당사자로 하는 계약에 관한 법률" held here.
    const acts = run.norms.filter(namesAct);
    const made = nearest(shortenedBy(acts, docs, { title: (d) => d.title, least: SURE, most: MADE_MOST }));
    if (made.length && made.length <= SOURCES_MOST) return { held: made };
    if (run.norms.some((n) => cited.has(n))) return { name: run.words.join(' '), norms: run.norms };
  }
  // Words that only one source's title has. A word for the kind of rule alone ("훈령") says which only where it is all
  // that was typed; and words are left off the front of the run while they are no name themselves.
  for (const [k, run] of beside.entries()) {
    const dropped = beside[0]!.words.slice(0, beside[0]!.words.length - run.words.length);
    if (dropped.some((w) => RULE_NAME.test(w)) || (k > 0 && run.words.length === 1 && KIND_ALONE.test(run.words[0]!)))
      break;
    if (run.words.length === 1 && A_SOURCE.test(` ${run.words[0]}`)) continue;
    const letters = Math.min(...run.norms.map((n) => n.length));
    if (again && letters < NAMED_AGAIN_MIN && !run.norms.some((n) => RULE_NAME.test(n))) continue;
    // "대출령" is not the rules that carry it out, though their title begins with its name.
    const under = (name: string) =>
      run.norms.some(
        (n) => RULE_NAME.test(n) && name.includes(n) && CARRIES_OUT.test(name.slice(name.indexOf(n) + n.length)),
      );
    const by = nearest(
      docs.filter((d) => [...d.names, d.title_norm].some((n) => holdsWords(n, run.words) && !under(n))),
    );
    if (by.length && by.length <= SOURCES_MOST) return { held: by };
  }
  for (const run of runs) {
    const held = run.away > 0 ? called(run) : [];
    if (held.length && held.length <= SOURCES_MOST) return { held };
  }
  const elsewhere = await sql<{ name: string; printed: string }[]>`
    select r.name, min(r.printed) as printed from passage_refs r join documents d on d.id = r.document_id
    where r.printed is not null and ${mayRead(viewer)} group by r.name`;
  // A name made of a title's words less surely, or made so of one that is cited here and not held.
  for (const run of beside) {
    const held = nearest(shortenedBy(run.norms, docs, { title: (d) => d.title, least: 1, most: MADE_MOST }));
    if (held.length && held.length <= SOURCES_MOST) return { held };
    const [cites] = shortenedBy(run.norms, elsewhere, { title: (n) => n.printed, least: 1, most: 1 });
    if (cites) return { name: cites.printed, norms: [cites.name] };
  }
  // One stroke from the name of one source and of no other ("도서관볍"): that source is meant.
  const names = [...docs.flatMap((d) => [d.title_norm, ...d.names].map((name) => ({ name, of: d }))), ...elsewhere];
  const digits = (s: string) => s.replace(/\D/g, '');
  const keyed = names.map((n) => ({ ...n, key: jamoKey(n.name), digits: digits(n.name) }));
  for (const run of beside) {
    // Another number is another source ("제32집"), not a slip.
    const typed = run.norms.filter((r) => r.length >= NEAR_MIN).map((r) => ({ key: jamoKey(r), digits: digits(r) }));
    const near = keyed.filter((n) => typed.some((r) => r.digits === n.digits && withinEdits(r.key, n.key, 1)));
    const held = new Set(near.flatMap((n) => ('of' in n ? [n.of] : [])));
    if (held.size === 1) return { held: [...held] };
    const cites = near.flatMap((n) => ('printed' in n ? [n] : []));
    if (held.size === 0 && cites.length === 1) return { name: cites[0]!.printed, norms: [cites[0]!.name] };
  }
  const rule = [...beside].reverse().find((r) => r.norms.some((n) => RULE_NAME.test(n) && !KIND_ALONE.test(n)));
  return rule ? { name: rule.words.join(' '), norms: rule.norms } : undefined;
}

/** A chapter or a section of a source: its heading, under those of the wider ones it is in, and what it holds. */
export interface Division {
  title: string;
  /** Its articles, in order; one cut in several parts once, by its first. */
  holds: Array<{ segment_id: string; label: string }>;
  /** Every passage of it, in order. */
  segments: string[];
}

/** The chapters or sections of an edition that go by a number: one, or each chapter's own where only a section's was said. */
export async function divisionsAt(version: string, place: PlaceKey, rule = 0): Promise<Division[]> {
  const rows = await sql<{ segment_id: string; path: string[]; key: string; label: string }[]>`
    select vs.segment_id, vs.path, vs.key, vs.label from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${version} and s.kind <> 'figure' order by vs.ordinal`;
  const steps = headingsOf(place);
  const headed = rows.map((r) => [...r.path, r.label]);
  // A book whose chapters are drawn, or told by the numbers of their sections alone, has the sections: "3.1", "3.2" of the third.
  const sections = headed.some((h) => h.some((x) => steps.at(-1)?.like(x))) ? undefined : steps.at(-1)?.sections;
  if (sections) steps[steps.length - 1] = { ...steps.at(-1)!, is: sections };
  const out = new Map<string, Division & { keys: Set<string> }>();
  for (const [n, r] of rows.entries()) {
    if (rule > 0 && ruleOf(r.key) !== rule) continue;
    // A source cut by its headings alone has them in its path or as its own label.
    let at = -1;
    const held = steps.every((step) => {
      at = headed[n]!.findIndex((h, i) => i > at && step.is(h));
      return at >= 0;
    });
    if (!held) continue;
    const above = [...r.path, r.label].slice(0, sections ? at : at + 1).map(headingShown);
    const title = [...above, ...(sections ? [place.split(' ').at(-1)!] : [])].join(' › ');
    const d = out.get(title) ?? { title, holds: [], segments: [], keys: new Set<string>() };
    out.set(title, d);
    d.segments.push(r.segment_id);
    const key = r.key.replace(/#\d+$/, '');
    if (d.keys.has(key)) continue;
    d.keys.add(key);
    d.holds.push({ segment_id: r.segment_id, label: r.label.replace(/\s*\(\d+\/\d+\)$/, '') });
  }
  // "3장 2절" of one that numbers its sections "3.2".
  const dotted = out.size ? undefined : /^(.*?)제(\d+)장 제(\d+)절$/.exec(place);
  if (dotted) return divisionsAt(version, `${dotted[1]}${dotted[2]}.${dotted[3]}`, rule);
  return [...out.values()].map(({ keys: _, ...d }) => d);
}

/**
 * Whether an edition may be said to lack such a place, having none: it numbers its parts that way, or its pages end
 * before the one asked for. Of a source with no headings of the kind, or no pages, nothing is known.
 */
async function lacks(version: string, place: PlaceKey): Promise<boolean> {
  const pages = pagesOf(place);
  if (pages) {
    const [v] = await sql<{ last: number | null }[]>`
      select max(coalesce(page_end, page_start)) as last from version_segments where version_id = ${version}`;
    return !!v?.last && pages.from > v.last;
  }
  if (!isDivision(place)) return true;
  // "3.9" may be a value, or a version.
  if (/\d\.\d/.test(place)) return false;
  const rows = await sql<{ path: string[]; label: string }[]>`
    select path, label from version_segments where version_id = ${version}`;
  const step = headingsOf(place).at(-1);
  return rows.some((r) => [...r.path, r.label].some((h) => step?.like(h)));
}

/** The passages on the pages asked for, in order: by the numbers printed on them, else by their place in the file. */
async function passagesOn(version: string, pages: PagesSaid): Promise<{ segments: string[]; figures?: string[] }> {
  const [v] = await sql<{ labels: Array<string | null> | null; last: number | null }[]>`
    select page_labels as labels, (select max(coalesce(page_end, page_start)) from version_segments where version_id = ${version}) as last
    from document_versions where id = ${version}`;
  if (!v?.last) return { segments: [] };
  const past = Number.isFinite(pages.from) && pages.from > v.last;
  const printed = (label: string) => (v.labels ?? []).findIndex((l) => l?.replace(/\s+/g, '') === label) + 1;
  const last = Math.min(pages.to, v.last);
  const from = Math.min(pages.from, last);
  const several = Array.from({ length: Math.min(last - from + 1, PAGES_MOST) }, (_, i) => from + i);
  const own = pages.label ? printed(pages.label) : 0;
  const byNumber = past ? printed(String(pages.from)) : 0;
  if (past && !own && !byNumber) return { segments: [] };
  const at =
    own || byNumber
      ? [own || byNumber]
      : several.map((n) => (Number.isFinite(pages.from) ? printed(String(n)) || n : n));
  const rows = await sql<{ segment_id: string; kind: string }[]>`
    select vs.segment_id, s.kind from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${version}
      and exists (select 1 from unnest(${at}::int[]) p where p between vs.page_start and coalesce(vs.page_end, vs.page_start))
    order by vs.ordinal`;
  const ids = (list: Array<{ segment_id: string }>) => list.slice(0, PAGE_PASSAGES_MOST).map((r) => r.segment_id);
  const [text, figures] = [rows.filter((r) => r.kind !== 'figure'), rows.filter((r) => r.kind === 'figure')];
  return text.length ? { segments: ids(text), figures: ids(figures) } : { segments: ids(rows) };
}

/** A chapter's heading without the date it was last amended: "제6장 대출 <개정 2011. 5. 24.>". */
const headingShown = (heading: string): string =>
  heading
    .replace(/\s*[<〈][^>〉]*[>〉]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The passages of a source's edition in force that are the place named: in one rule of it, or in every one it holds. */
async function passagesAt(version: string, place: PlaceKey, rule: number): Promise<string[]> {
  const of = <T extends { key: string }>(rows: readonly T[]) =>
    rule > 0 ? rows.filter((r) => ruleOf(r.key) === rule) : [...rows];
  if (isDivision(place)) {
    const divisions = await divisionsAt(version, place, rule);
    const every = divisions.flatMap((d) => d.segments);
    if (every.length <= DIVISION_MOST) return every;
    // Of several that go by the number ("1.1" of every chapter), the beginning of each before the rest of any.
    const longest = Math.max(...divisions.map((d) => d.holds.length));
    return Array.from({ length: longest }, (_, i) => divisions.flatMap((d) => d.holds[i]?.segment_id ?? []))
      .flat()
      .slice(0, DIVISION_MOST);
  }
  // Addenda are numbered as they stand, each amendment's after the one before: the last is of the edition in force.
  if (place === '부칙') {
    const rows = await sql<{ segment_id: string; key: string }[]>`
      select segment_id, key from version_segments
      where version_id = ${version} and key ~ '^부칙( [0-9]+)?( [[][0-9]+[]])?(#[0-9]+)?$' order by ordinal`;
    const by = new Map<string, string[]>();
    for (const r of of(rows)) {
      const whole = r.key.replace(/#\d+$/, '');
      by.set(whole, [...(by.get(whole) ?? []), r.segment_id]);
    }
    return [...by.values()].slice(-PARTS_MOST).reverse().flat().slice(0, PLACE_MOST);
  }
  const rows = await sql<{ segment_id: string; key: string }[]>`
    select segment_id, key from version_segments
    where version_id = ${version} and (key = ${place} or key like ${`${place}#%`} or key like ${`${place} (%`} or key like ${`${place} [%`}) order by ordinal`;
  const own = of(rows);
  // "별지 서식은 뭐가 있어?": the kind alone is asked for, of a source that numbers them. The list it has of them, or the first.
  if (!own.length && isAnnexKind(place)) return (await annexesAt(version, place, rule)).first;
  // "28조" of a source written in English.
  const article = own.length ? undefined : /^제(\d+)조$/.exec(place);
  if (article) return (await passagesAt(version, `Article ${article[1]}`, rule)).slice(0, PLACE_MOST);
  return own.slice(0, PLACE_MOST).map((r) => r.segment_id);
}

/** Whether a place is a kind of appendix without a number: all of them are asked for, or the only one. */
export const isAnnexKind = (place: PlaceKey): boolean => isAnnexKey(place) && !/\d/.test(place);

/** The appendices of a kind that an edition has, in order, each once; and the passages that say so at once: its own list of them, or the first ones. */
export async function annexesAt(
  version: string,
  kind: PlaceKey,
  rule = 0,
): Promise<{ holds: Division['holds']; first: string[] }> {
  const rows = (
    await sql<{ segment_id: string; key: string; label: string }[]>`
      select vs.segment_id, vs.key, vs.label from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${version} and vs.key ~ ${`^${kind}`} and s.kind <> 'figure' order by vs.ordinal`
  ).filter((r) => !(rule > 0) || ruleOf(r.key) === rule);
  const list = rows.filter((r) => /목차/.test(r.key));
  const holds = new Map<string, Division['holds'][number]>();
  for (const r of rows) {
    const key = withoutRule(r.key.replace(/#\d+$/, ''));
    if (/\d/.test(key) && !holds.has(key))
      holds.set(key, { segment_id: r.segment_id, label: r.label.replace(/\s*\(\d+\/\d+\)$/, '') });
  }
  return {
    holds: [...holds.values()],
    first: (list.length ? list : [...holds.values()]).slice(0, PLACE_MOST).map((r) => r.segment_id),
  };
}

/** Passages, of the sources this reader may read, that cite a place of a source by one of its names. */
async function citing(viewer: Viewer, norms: string[], place: PlaceKey): Promise<NamedPart[]> {
  const rows = await sql<{ segment_id: string; document_id: string; audience_id: string; level: number }[]>`
    select r.segment_id, r.document_id, d.audience_id, d.level
    from passage_refs r join documents d on d.id = r.document_id join segments s on s.id = r.segment_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where r.name = any(${norms}) and r.place = ${place} and s.material and s.kind <> 'addendum'
    order by d.authority desc, d.id, vs.ordinal limit 50`;
  return rows
    .filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }))
    .slice(0, CITING_MOST)
    .map(({ segment_id, document_id }) => ({ segment_id, document_id }));
}

/** The places the query asks for by number, with the source each is asked of; none when it names no source surely. */
export async function placesAsked(query: string, viewer: Viewer): Promise<PlaceAsked[]> {
  const { places, after } = placesIn(query);
  if (places.length === 0) return [];
  const out: PlaceAsked[] = [];
  let source: Awaited<ReturnType<typeof sourceNamed>>;
  for (const [i, p] of places.entries()) {
    // Of the source named before it; where nothing is, of the last one, or of what is named after ("28조 도서관법").
    const named = p.before ? await sourceNamed(p.before, viewer, !!source) : undefined;
    source = named ?? source ?? (i === 0 && after ? await sourceNamed(after, viewer) : undefined);
    if (!source) continue;
    for (const place of p.keys) {
      const part = p.part && place === p.keys.at(-1) ? { part: p.part } : {};
      if ('name' in source) {
        // Nobody cites a source by its page.
        if (pagesOf(place) || /^[\dA-Z]/.test(place)) continue;
        const cites = await citing(viewer, source.norms, place);
        out.push({ place, ...part, source: source.name, segments: [], citing: cites });
        continue;
      }
      const found = await Promise.all(
        source.held.map(async (s) => {
          const pages = pagesOf(place);
          return {
            s,
            ...(pages
              ? await passagesOn(s.version, pages)
              : { segments: await passagesAt(s.version, place, s.rule), figures: undefined }),
          };
        }),
      );
      const having = found.filter((f) => f.segments.length);
      if (!having.length && !(await lacks(found[0]!.s.version, place))) continue;
      for (const { s, segments, figures } of having.length ? having : found.slice(0, 1))
        out.push({
          place,
          ...part,
          source: s.title,
          document_id: s.id,
          ...(s.rule ? { rule: s.rule } : {}),
          segments,
          ...(figures?.length ? { figures } : {}),
          citing: [],
        });
    }
  }
  return out;
}

/** The most files with the text of one appendix: it, and what amended it since. */
const ANNEX_FILES = 3;

/**
 * The files that hold an appendix of a rule on its own, by what they are called: the national law database gives a law
 * without its appendices, and each of them in a file named after it, its title and the law ("[별표 1] 시설
 * 기준(제3조 관련)(도서관법 시행령).hwp"). The newest first, its first passages with it. `names` are the rule's.
 */
export async function annexFiles(
  viewer: Viewer,
  place: PlaceKey,
  names: string[],
  but?: string,
): Promise<Array<{ document_id: string; title: string; segments: string[] }>> {
  const own = names.filter((n) => n.length >= NAME_MIN);
  if (!isAnnexKey(place) || own.length === 0) return [];
  const docs = await sql<
    { id: string; title: string; filename: string; version: string; audience_id: string; level: number }[]
  >`
    select d.id, d.title, v.filename, v.id as version, d.audience_id, d.level
    from documents d join document_versions v on v.id = d.current_version_id
    where d.id <> ${but ?? ''} and (v.filename ~ '별표|별지|서식' or d.title ~ '별표|별지|서식')
    order by v.effective_date desc nulls last, v.created_at desc`;
  const called = docs
    .filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }))
    .filter((d) =>
      [d.filename.replace(/\.\w{2,5}$/, '').replace(/_/g, ' '), d.title].some(
        (name) =>
          placesIn(name).places.some((p) => p.keys.includes(place)) &&
          own.some((rule) => namesRule(normName(name), rule)),
      ),
    )
    .slice(0, ANNEX_FILES);
  return Promise.all(
    called.map(async (d) => ({
      document_id: d.id,
      title: d.title,
      segments: (
        await sql<{ segment_id: string }[]>`
          select vs.segment_id from version_segments vs join segments s on s.id = vs.segment_id
          where vs.version_id = ${d.version} and s.kind <> 'figure' order by vs.ordinal limit ${PLACE_MOST}`
      ).map((r) => r.segment_id),
    })),
  );
}

/** Whether a name holds that of a rule, and not of the one that carries it out: "도서관법" is not said in "도서관법 시행령". */
const namesRule = (name: string, rule: string): boolean => {
  for (let at = name.indexOf(rule); at !== -1; at = name.indexOf(rule, at + 1))
    if (!CARRIES_OUT.test(name.slice(at + rule.length))) return true;
  return false;
};

/** The longest run of `said` from its start (or, `fromEnd`, to its end) that `title` holds; 0 when shorter than a title part. */
function heldRun(said: string, title: string, fromEnd: boolean): number {
  for (let n = said.length; n >= TITLE_PART_MIN; n--)
    if (title.includes(fromEnd ? said.slice(said.length - n) : said.slice(0, n))) return n;
  return 0;
}

/** A source the query names, and what it says besides. */
interface SourceSaid {
  id: string;
  version: string;
  /** Where the name is that of a rule in a file of several: which. */
  rule?: number;
  /** What the query says besides the name, in its normal form and as the words typed. */
  rest: string;
  words: string[];
  /** Named by its title, by a name it goes by, or by most of its title: not by a word its title only shares. */
  sure: boolean;
}

/** The words of a query outside a run of `n` letters at its start (or at its end); a word cut by the run keeps what is left. */
function wordsBeside(words: string[], n: number, fromEnd: boolean): string[] {
  const out: string[] = [];
  let left = n;
  for (const w of fromEnd ? [...words].reverse() : words) {
    const norm = normName(w);
    if (left >= norm.length) {
      left -= norm.length;
      continue;
    }
    const kept = fromEnd ? norm.slice(0, norm.length - left) : norm.slice(left);
    // What is left of the name's last word is its particle ("훈령에서"), or a word written on to it.
    if (left === 0) out.push(w);
    else if (kept.replace(PARTICLE, '').length >= PART_MIN) out.push(kept);
    left = 0;
  }
  return fromEnd ? out.reverse() : out;
}

interface Named {
  id: string;
  title_norm: string;
  audience_id: string;
  level: number;
  version: string;
  /** The names of the query it goes by. */
  names: string[];
}

/** The sources whose titles names of the query are made of ("국가계약법"), beside those `known` to go by one of its names. */
async function madeOf(names: string[], known: readonly Named[], viewer: Viewer): Promise<Named[]> {
  const asked = names.filter(
    (n) => RULE_NAME.test(n) && !KIND_ALONE.test(n) && !known.some((d) => d.title_norm === n || d.names.includes(n)),
  );
  if (asked.length === 0) return [];
  const docs = (
    await sql<(Omit<Named, 'names'> & { title: string })[]>`
      select d.id, d.title, d.title_norm, d.audience_id, d.level, d.current_version_id as version
      from documents d where d.current_version_id is not null`
  ).filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }));
  const by = new Map<string, Named>();
  for (const name of asked)
    for (const d of shortenedBy([name], docs, { title: (x) => x.title, least: 1, most: 1 }))
      by.set(d.id, { ...d, names: [...(by.get(d.id)?.names ?? []), name] });
  return [...by.values()];
}

/** The sources the query names, with words besides; none when it names none, or more than a few equally. */
async function sourcesSaid(query: string, viewer: Viewer): Promise<SourceSaid[]> {
  const said = normName(query);
  const words = query.split(/\s+/).filter((w) => normName(w));
  // Every run of its words, as a name would be written: with the particle after it and without.
  const runs = new Map<string, { from: number; to: number }>();
  for (let from = 0; from < words.length; from++)
    for (let to = from + 1; to <= Math.min(words.length, from + NAME_WORDS); to++) {
      const run = words.slice(from, to);
      const last = run.at(-1)!;
      for (const form of [last, last.replace(PARTICLE, '')]) {
        const norm = nameNorm([...run.slice(0, -1), form].join(' '));
        if (norm.length >= NAME_MIN && !runs.has(norm)) runs.set(norm, { from, to });
      }
    }
  const docs = (
    await sql<Named[]>`
      select d.id, d.title_norm, d.audience_id, d.level, d.current_version_id as version,
             coalesce((select array_agg(n.name) from document_names n where n.document_id = d.id and n.name = any(${[...runs.keys()]})), '{}') as names
      from documents d
      where d.current_version_id is not null and d.title_norm <> ${said}
        and (d.title_norm = any(${[...runs.keys()]})
          or exists (select 1 from document_names n where n.document_id = d.id and n.name = any(${[...runs.keys()]}))
          or (length(d.title_norm) >= ${TITLE_PART_MIN} and ${said.length >= TITLE_PART_MIN + PART_MIN}
            and (strpos(${said}, d.title_norm) > 0
              or strpos(d.title_norm, ${said.slice(0, TITLE_PART_MIN)}) > 0
              or strpos(d.title_norm, ${said.slice(-TITLE_PART_MIN)}) > 0)))`
  ).filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }));
  for (const made of await madeOf([...runs.keys()], docs, viewer)) {
    const known = docs.find((d) => d.id === made.id);
    if (known) known.names = [...known.names, ...made.names];
    else docs.push(made);
  }
  const rules = docs.length
    ? await sql<{ document_id: string; name: string; rule: number }[]>`
        select document_id, name, rule from document_names
        where rule > 0 and document_id = any(${docs.map((d) => d.id)}) and name = any(${[...runs.keys()]})`
    : [];
  const read = docs
    .map((d) => {
      const of = { id: d.id, version: d.version };
      const name = [d.title_norm, ...d.names].filter((n) => runs.has(n)).sort((a, b) => b.length - a.length)[0];
      if (name) {
        const { from, to } = runs.get(name)!;
        // "도서관법 시행규칙" is another source than "도서관법", held or not.
        if (KIND_ALONE.test(words[to] ?? '')) return undefined;
        const beside = [...words.slice(0, from), ...words.slice(to)];
        const rule = rules.find((r) => r.document_id === d.id && r.name === name)?.rule;
        return {
          ...of,
          ...(rule ? { rule } : {}),
          called: true,
          held: name.length,
          rest: normName(beside.join('')),
          words: beside,
          sure: true,
        };
      }
      if (said.includes(d.title_norm)) {
        const beside = said.startsWith(d.title_norm)
          ? wordsBeside(words, d.title_norm.length, false)
          : said.endsWith(d.title_norm)
            ? wordsBeside(words, d.title_norm.length, true)
            : [said.replace(d.title_norm, ' ')];
        return { ...of, held: d.title_norm.length, rest: said.replace(d.title_norm, ''), words: beside, sure: true };
      }
      const head = heldRun(said, d.title_norm, false);
      const tail = heldRun(said, d.title_norm, true);
      const held = Math.max(head, tail);
      const rest = head >= tail ? said.slice(head) : said.slice(0, said.length - tail);
      return {
        ...of,
        held,
        rest,
        words: wordsBeside(words, held, head < tail),
        sure: held >= d.title_norm.length * SURE_SHARE,
      };
    })
    .filter(
      (r): r is SourceSaid & { held: number; called?: boolean } =>
        !!r && r.held >= NAME_MIN && r.rest.length >= PART_MIN,
    );
  if (read.length === 0) return [];
  // The source the query holds the most of is the one meant.
  const most = Math.max(...read.map((r) => r.held));
  // Called just that, before one whose title begins so and goes on by a letter the next word happens to have: "도서관법
  // 시설 기준" is asked of the act, not of its 시행령.
  const called = read.filter((r) => r.called && r.held >= most - 1);
  const meant = called.length ? called : read.filter((r) => r.held === most);
  return meant.length > SOURCES_MOST ? [] : meant;
}

/** What a part of a source is called besides its number: the heading of an article, the title of an appendix. */
const partName = (label: string): string => headingOf(label) || annexTitle(label);

/** Whether a heading is called this, its number aside: "운영 등" of "제7조의14(운영 등)", "시장 전망" of "3. 시장 전망". */
export const calledSo = (heading: string, norm: string): boolean =>
  [partName(heading), heading, heading.replace(/^[\d.\s]+|\s*[(（][^()（）]*쪽[)）]$/g, '')].some(
    (h) => normName(h) === norm,
  );

/** What a query asks of a source it names besides a place by its number. */
export interface AskedOfSource {
  /** The parts it names by a heading, or by the words of a row that no more than a few passages of that source hold. */
  parts: NamedPart[];
  /** The source it surely names, and its words besides the name: they are searched for within it on their own as well. */
  within?: { documents: string[]; words: string };
}

/** What the query asks of the sources it names; nothing when it names no source surely. */
export async function askedOfSource(query: string, viewer: Viewer): Promise<AskedOfSource> {
  const meant = await sourcesSaid(query, viewer);
  const parts: NamedPart[] = [];
  for (const { id, version, rule, rest, words, sure } of meant) {
    const every = await sql<{ segment_id: string; key: string | null; label: string | null; kind: string }[]>`
      select vs.segment_id, vs.key, vs.label, s.kind from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${version} order by vs.ordinal`;
    const all = rule ? every.filter((p) => ruleOf(p.key ?? '') === rule) : [...every];
    // The part whose key the rest holds, the longest such key first; else the part whose heading holds the rest.
    const keyed = all
      .map((p) => ({ p, k: normName(withoutRule(p.key ?? '')) }))
      .filter((x) => x.k.length >= PART_MIN && rest.includes(x.k))
      .sort((a, b) => b.k.length - a.k.length);
    let found = keyed.length
      ? keyed.filter((x) => x.k.length === keyed[0]!.k.length).map((x) => x.p)
      : all
          .filter((p) => normName(p.label ?? '').includes(rest))
          // Called so, before those that have it in a longer name: "운영 등" in "플랫폼의 구축 및 운영 등".
          .sort((a, b) => Number(calledSo(b.label ?? '', rest)) - Number(calledSo(a.label ?? '', rest)));
    // Else the one whose whole heading is said among other words: "여권법에서 수수료의 면제에 대해 알려줘".
    if (!found.length) {
      const said = all
        .map((p) => ({ p, name: normName(partName(p.label ?? '')) }))
        .filter((x) => x.name.length >= HEADING_SAID_MIN && rest.includes(x.name))
        .sort((a, b) => b.name.length - a.name.length);
      found = said.filter((x) => x.name === said[0]!.name).map((x) => x.p);
    }
    // Else the passages with a row that holds every word of the rest, where they are few: a line of an appendix, a name in a table.
    if (!found.length && sure) {
      const holding = await rowsHolding(version, words);
      found = all.filter((p) => holding.has(p.segment_id) && p.kind !== 'figure');
      if (found.length > HOLDING_MOST) found = [];
    }
    parts.push(...found.slice(0, PARTS_MOST).map((p) => ({ document_id: id, segment_id: p.segment_id })));
  }
  const sure = meant.filter((m) => m.sure && m.words.length);
  return {
    parts,
    ...(sure.length ? { within: { documents: sure.map((m) => m.id), words: sure[0]!.words.join(' ') } } : {}),
  };
}

/**
 * The passages of a version with a row that holds every one of `words`, spaced any way; the last of them with or
 * without its particle. A row of a table is short on words and the cross-encoder makes little of one line in forty, so it
 * is found by its letters; what a sentence says is for the search itself to find.
 */
async function rowsHolding(version: string, words: string[]): Promise<Set<string>> {
  const asked = words.map((w, i) => {
    const whole = normName(w);
    return i === words.length - 1 ? [...new Set([whole, normName(w.replace(PARTICLE, ''))])] : [whole];
  });
  if (asked.map((f) => f[0]!).join('').length < ROW_LETTERS || asked.some((f) => f.some((x) => !x))) return new Set();
  const rows = await sql<{ id: string; text: string }[]>`
    select s.id, s.text from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${version} and strpos(s.text, '|') > 0`;
  return new Set(
    rows
      .filter((r) =>
        r.text.split('\n').some((line) => {
          if (!line.startsWith('|')) return false;
          const row = normName(line);
          return asked.every((forms) => forms.some((f) => row.includes(f)));
        }),
      )
      .map((r) => r.id),
  );
}
