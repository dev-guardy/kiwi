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
import { nameNorm, type PlaceKey } from '../segment/refs.ts';
import type { PartSaid } from '../segment/within.ts';
import { jamoKey } from '../util/hangul.ts';
import { normName, withinEdits } from '../util/text.ts';
import { mayRead } from './linked.ts';
import { holdsWords, isDivision, type NameRun, nameRuns, PARTICLE, placesIn } from './places.ts';

/** A part of a title this long (spaces and marks aside) says which source is meant. */
const TITLE_PART_MIN = 5;
/** A key or a heading is looked for by this much of the query at least. */
const PART_MIN = 2;
/** More sources than this answering to the query: it names none of them. */
const SOURCES_MOST = 2;
/** Parts of one source given for a heading, or for the words they hold, at most. */
const PARTS_MOST = 2;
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
/** Passages that cite a place, given where the place itself is not held. */
const CITING_MOST = 6;
/** A name typed wrong by one stroke is still read where it has this many letters, and one name only is so near. */
const NEAR_MIN = 3;
/** After a source was named, words that only a title shares name another by this many letters, or as a rule's name ends: "내용", "비교" name none. */
const NAMED_AGAIN_MIN = 4;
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
  /** The passages that are the place, in order; none where the source, or the place in it, is not held. */
  segments: string[];
  /** Where there are none: passages of other sources that cite the place. */
  citing: NamedPart[];
}

interface Source {
  id: string;
  title: string;
  version: string;
}

/** The sources a run of words before a place names, by a name one goes by, or by words only its title has. */
async function sourceNamed(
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
        names: string[];
      }[]
    >`
      select d.id, d.title, d.title_norm, d.current_version_id as version, d.audience_id, d.level,
             coalesce((select array_agg(n.name) from document_names n where n.document_id = d.id), '{}') as names
      from documents d where d.current_version_id is not null`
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
    return docs.filter((d) => asks.has(d.title_norm) || d.names.some((n) => asks.has(n)));
  };
  // The words set against the place, the longest name first: one a source here goes by, or one that sources here give
  // to a source that is not here ("박물관법 시행령" is not the decree this wiki holds, though both are called 시행령).
  const beside = runs.filter((r) => r.away === 0);
  for (const run of beside) {
    const held = called(run);
    if (held.length) return held.length <= SOURCES_MOST ? { held } : undefined;
    const long = run.norms.map((n) => longFor.get(n)).find(Boolean);
    if (long) return { name: long.printed, norms: [long.name] };
    if (run.norms.some((n) => cited.has(n))) return { name: run.words.join(' '), norms: run.norms };
  }
  // Words that only one source's title has. A word for the kind of rule alone ("훈령") says which only where it is all
  // that was typed; and words are left off the front of the run while they are no name themselves.
  for (const [k, run] of beside.entries()) {
    const dropped = beside[0]!.words.slice(0, beside[0]!.words.length - run.words.length);
    if (dropped.some((w) => RULE_NAME.test(w)) || (k > 0 && run.words.length === 1 && KIND_ALONE.test(run.words[0]!)))
      break;
    const letters = Math.min(...run.norms.map((n) => n.length));
    if (again && letters < NAMED_AGAIN_MIN && !run.norms.some((n) => RULE_NAME.test(n))) continue;
    // "대출령" is not the rules that carry it out, though their title begins with its name.
    const under = (name: string) =>
      run.norms.some(
        (n) => RULE_NAME.test(n) && name.includes(n) && CARRIES_OUT.test(name.slice(name.indexOf(n) + n.length)),
      );
    const by = docs.filter((d) => [...d.names, d.title_norm].some((n) => holdsWords(n, run.words) && !under(n)));
    if (by.length && by.length <= SOURCES_MOST) return { held: by };
  }
  for (const run of runs) {
    const held = run.away > 0 ? called(run) : [];
    if (held.length && held.length <= SOURCES_MOST) return { held };
  }
  // One stroke from the name of one source and of no other ("도서관볍"): that source is meant.
  const names = [
    ...docs.flatMap((d) => [d.title_norm, ...d.names].map((name) => ({ name, of: d }))),
    ...(await sql<{ name: string; printed: string }[]>`
      select r.name, min(r.printed) as printed from passage_refs r join documents d on d.id = r.document_id
      where r.printed is not null and ${mayRead(viewer)} group by r.name`),
  ];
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
}

/** The chapters or sections of an edition that go by a number: one, or each chapter's own where only a section's was said. */
export async function divisionsAt(version: string, place: PlaceKey): Promise<Division[]> {
  const rows = await sql<{ segment_id: string; path: string[]; key: string; label: string }[]>`
    select vs.segment_id, vs.path, vs.key, vs.label from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${version} and s.kind <> 'figure' order by vs.ordinal`;
  const wanted = place.split(' ');
  const out = new Map<string, Division & { keys: Set<string> }>();
  for (const r of rows) {
    // A source cut by its headings alone has them in its path or as its own label.
    const headings = [...r.path, r.label];
    let at = -1;
    const held = wanted.every((w) => {
      at = headings.findIndex((h, i) => i > at && new RegExp(`^${w}(?![0-9의])`).test(h.replace(/\s+/g, '')));
      return at >= 0;
    });
    if (!held) continue;
    const title = headings
      .slice(0, at + 1)
      .map(headingShown)
      .join(' › ');
    const d = out.get(title) ?? { title, holds: [], keys: new Set<string>() };
    out.set(title, d);
    const key = r.key.replace(/#\d+$/, '');
    if (d.keys.has(key)) continue;
    d.keys.add(key);
    d.holds.push({ segment_id: r.segment_id, label: r.label.replace(/\s*\(\d+\/\d+\)$/, '') });
  }
  return [...out.values()].map(({ title, holds }) => ({ title, holds }));
}

/** A chapter's heading without the date it was last amended: "제6장 대출 <개정 2011. 5. 24.>". */
const headingShown = (heading: string): string =>
  heading
    .replace(/\s*[<〈][^>〉]*[>〉]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The passages of a source's edition in force that are the place named. */
async function passagesAt(version: string, place: PlaceKey): Promise<string[]> {
  if (isDivision(place))
    return (await divisionsAt(version, place))
      .flatMap((d) => d.holds)
      .slice(0, DIVISION_MOST)
      .map((r) => r.segment_id);
  // Addenda are numbered as they stand, each amendment's after the one before: the last is of the edition in force.
  if (place === '부칙') {
    const rows = await sql<{ segment_id: string; key: string }[]>`
      select segment_id, key from version_segments
      where version_id = ${version} and key ~ '^부칙( [0-9]+)?(#[0-9]+)?$' order by ordinal`;
    const by = new Map<string, string[]>();
    for (const r of rows) {
      const whole = r.key.replace(/#\d+$/, '');
      by.set(whole, [...(by.get(whole) ?? []), r.segment_id]);
    }
    return [...by.values()].slice(-PARTS_MOST).reverse().flat().slice(0, PLACE_MOST);
  }
  const rows = await sql<{ segment_id: string; key: string }[]>`
    select segment_id, key from version_segments
    where version_id = ${version} and (key = ${place} or key like ${`${place}#%`} or key like ${`${place} (%`}) order by ordinal`;
  return rows.slice(0, PLACE_MOST).map((r) => r.segment_id);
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
        const cites = await citing(viewer, source.norms, place);
        out.push({ place, ...part, source: source.name, segments: [], citing: cites });
        continue;
      }
      const found = await Promise.all(
        source.held.map(async (s) => ({ s, segments: await passagesAt(s.version, place) })),
      );
      const having = found.filter((f) => f.segments.length);
      for (const { s, segments } of having.length ? having : found.slice(0, 1))
        out.push({ place, ...part, source: s.title, document_id: s.id, segments, citing: [] });
    }
  }
  return out;
}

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
    await sql<
      { id: string; title_norm: string; audience_id: string; level: number; version: string; names: string[] }[]
    >`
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
  const read = docs
    .map((d) => {
      const of = { id: d.id, version: d.version };
      const name = [d.title_norm, ...d.names].filter((n) => runs.has(n)).sort((a, b) => b.length - a.length)[0];
      if (name) {
        const { from, to } = runs.get(name)!;
        // "도서관법 시행규칙" is another source than "도서관법", held or not.
        if (KIND_ALONE.test(words[to] ?? '')) return undefined;
        const beside = [...words.slice(0, from), ...words.slice(to)];
        return { ...of, held: name.length, rest: normName(beside.join('')), words: beside, sure: true };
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
    .filter((r): r is SourceSaid & { held: number } => !!r && r.held >= NAME_MIN && r.rest.length >= PART_MIN);
  if (read.length === 0) return [];
  // The source the query holds the most of is the one meant.
  const most = Math.max(...read.map((r) => r.held));
  const meant = read.filter((r) => r.held === most);
  return meant.length > SOURCES_MOST ? [] : meant;
}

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
  for (const { id, version, rest, words, sure } of meant) {
    const all = await sql<{ segment_id: string; key: string | null; label: string | null; kind: string }[]>`
      select vs.segment_id, vs.key, vs.label, s.kind from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${version} order by vs.ordinal`;
    // The part whose key the rest holds, the longest such key first; else the part whose heading holds the rest.
    const keyed = all
      .map((p) => ({ p, k: normName(p.key ?? '') }))
      .filter((x) => x.k.length >= PART_MIN && rest.includes(x.k))
      .sort((a, b) => b.k.length - a.k.length);
    let found = keyed.length
      ? keyed.filter((x) => x.k.length === keyed[0]!.k.length).map((x) => x.p)
      : all.filter((p) => normName(p.label ?? '').includes(rest));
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
