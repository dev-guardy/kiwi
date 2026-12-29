/**
 * What passages say of one another: the act a decree carries out, the directives that cite an article, the appendix a
 * clause sends its reader to.
 *
 * The connections are the sources' own words (segment/refs.ts), read when a source is indexed and kept by name, so
 * that the two ends are joined only when they are asked for: a law added today is connected at once to every ruling
 * and directive that named it before, and an amendment that renumbers nothing breaks nothing. Reading them asks no
 * model and costs milliseconds a source; `connectStale` brings what an earlier version read, or never read, up to date.
 *
 * Asked for a passage, they give both ends: what it refers to, and what refers to it. That is what an answer needs that
 * no search for the question's words finds: "how long may leave be?" is answered by the act's article, the decree's
 * article that sets the time, and the directive's that says how to apply, and only the first shares the question's words.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { glossedSources } from '../ingest/glossed.ts';
import { annexKeys, onlyNamed } from '../segment/annex.ts';
import { sourceNames } from '../segment/part-refs.ts';
import { namesOfTitle, namingOf, type PassageRead, plainName, refsOf, standsAlone, underOf } from '../segment/refs.ts';
import { ruleKey, ruleOf, withoutRule } from '../segment/rules.ts';
import { namesAct, SURE, shortenedBy } from '../segment/shortened.ts';
import { generalRule, headingOf, specialIn } from '../segment/special.ts';
import { normName } from '../util/text.ts';
import { type Misfit, misfits } from './misfits.ts';
import { headingsOf } from './numbered.ts';
import { type PartRow, partRows, settleParts } from './part-links.ts';

/** The grammar references are read by: raised when it changes, so that every source is read again. */
export const REFS_RULE = 9;
/** Sources read again for their references in one round of upkeep. */
const STALE_PER_ROUND = 200;
/** A passage longer than this, in characters, is more than an appendix's title. */
const ANNEX_TITLE_MOST = 200;
/** A name that several sources answer to names none of them surely past this many. */
const SOURCES_MOST = 2;

/**
 * What a source's special rules are special to (segment/special.ts), as references: said by the heading, to the article
 * of the source itself or of the act it carries out that lays the matter down.
 */
async function specialTo(
  title: string,
  passages: ReadonlyArray<PassageRead & { id: string; label: string }>,
): Promise<Array<{ segment_id: string; name: string | null; place: string; said: string }>> {
  const special = passages.flatMap((p) => {
    const words = p.kind === 'article' ? specialIn(p.label) : undefined;
    return words ? [{ p, words }] : [];
  });
  if (special.length === 0) return [];
  const { base, under } = underOf(namesOfTitle(title)[0] ?? '');
  const laidDown = under
    ? await sql<{ key: string; label: string; text: string; rule: number }[]>`
        select vs.key, vs.label, s.text, dn.rule from document_names dn join documents d on d.id = dn.document_id
        join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
        where dn.name = ${base} and s.kind = 'article' order by vs.ordinal`
    : [];
  // Of the act alone where it stands in a file with other rules.
  const act = laidDown
    .filter((a) => a.rule === 0 || a.rule === ruleOf(a.key))
    .map((a) => ({ ...a, key: withoutRule(a.key) }));
  const own = passages.filter((p) => p.kind === 'article');
  return special.flatMap(({ p, words }) => {
    const here = generalRule(
      words,
      own.filter((a) => a.id !== p.id),
    );
    const above = here ? undefined : generalRule(words, act);
    const place = here ?? above;
    return place ? [{ segment_id: p.id, name: here ? null : base, place, said: headingOf(p.label) }] : [];
  });
}

/**
 * The names sources go by because others call them so, settled again for the short names given (`shorts`). A name is
 * lent where all who give it mean the same by it, and only by a source that whoever may read the one named may read:
 * what a sealed directive calls an open act is not for the act's readers to know.
 */
async function lendNames(tx: Tx, shorts: readonly string[]): Promise<void> {
  if (shorts.length === 0) return;
  await tx`delete from document_names where lent and name = any(${shorts as string[]})`;
  const lent = await tx<{ document_id: string; name: string; rule: number }[]>`
    select distinct named.id as document_id, g.short as name, dn.rule
    from names_given g join documents giver on giver.id = g.document_id join audiences a on a.id = giver.audience_id
    join document_names dn on dn.name = g.name and not dn.lent join documents named on named.id = dn.document_id
    where g.short = any(${shorts as string[]})
      and (giver.audience_id = named.audience_id or 'all' = any(a.principals)) and giver.level <= named.level
      and giver.space_id is not distinct from named.space_id
      and not exists (select 1 from names_given o join documents x on x.id = o.document_id
                      where o.short = g.short and o.name <> g.name and x.space_id is not distinct from named.space_id)`;
  const names = lent.filter((n) => standsAlone(n.name)).map((n) => ({ ...n, lent: true }));
  if (names.length) await tx`insert into document_names ${tx(names)} on conflict do nothing`;
}

/**
 * Acts cited by a name made of their title's words, which no source says is theirs ("국가계약법 제7조"): lent to the act held
 * here, where it is one. Looked for among the names `documentId` cites, and among all that are cited for its own title.
 */
async function lendShortened(tx: Tx, documentId: string): Promise<void> {
  const [doc] = await tx<{ title: string; title_norm: string; space_id: string | null }[]>`
    select title, title_norm, space_id from documents where id = ${documentId}`;
  if (!doc) return;
  const cited = (
    await tx<{ name: string; own: boolean }[]>`
      select r.name, bool_or(r.document_id = ${documentId}) as own from passage_refs r join documents d on d.id = r.document_id
      where r.name is not null and d.space_id is not distinct from ${doc.space_id}::text
        and not exists (select 1 from document_names dn join documents o on o.id = dn.document_id
                        where dn.name = r.name and o.space_id is not distinct from ${doc.space_id}::text) group by r.name`
  ).filter((r) => namesAct(r.name));
  const asked = cited.filter(
    (r) => r.own || shortenedBy([r.name], [doc.title], { title: String, least: SURE, most: 1 }).length,
  );
  if (asked.length === 0) return;
  const acts = (
    await tx<{ id: string; title: string; title_norm: string }[]>`
      select id, title, title_norm from documents
      where current_version_id is not null and space_id is not distinct from ${doc.space_id}::text`
  ).filter((d) => namesAct(d.title_norm));
  const names = asked.flatMap(({ name }) =>
    shortenedBy([name], acts, { title: (d) => d.title, least: SURE, most: 1 }).map((d) => ({
      document_id: d.id,
      name,
      rule: 0,
      lent: true,
    })),
  );
  if (names.length) await tx`insert into document_names ${tx(names)} on conflict do nothing`;
}

/**
 * Read what a source's passages refer to, and the names it goes by, from its edition in force; and again what the
 * special rules of its decrees are special to, which is found in its own text.
 */
export async function connectDocument(documentId: string, alone = false): Promise<{ refs: number }> {
  const [doc] = await sql<{ title: string; version_id: string | null; filename: string | null }[]>`
    select d.title, d.current_version_id as version_id, v.filename
    from documents d left join document_versions v on v.id = d.current_version_id where d.id = ${documentId}`;
  if (!doc) return { refs: 0 };
  const passages = doc.version_id
    ? await sql<(PassageRead & { id: string; ordinal: number; label: string; path: string[] })[]>`
        select s.id, vs.ordinal, vs.key, vs.label, vs.path, s.kind, s.text from version_segments vs join segments s on s.id = vs.segment_id
        where vs.version_id = ${doc.version_id} and s.kind <> 'figure' order by vs.ordinal`
    : [];
  // What names a place is found by its key: an amendment of an appendix, in an edition cut before it was told from one, gives the number up.
  const keys = annexKeys(passages);
  for (const p of passages) p.key = keys.get(p.ordinal) ?? p.key;
  const held = await sql<
    { name: string }[]
  >`select distinct name from document_names where document_id <> ${documentId}`;
  const rules = rulesOf(doc.title, passages);
  const namings = new Map(
    rules.map((r) => [
      r.n,
      namingOf(r.title, r.passages, [...held.map((h) => h.name), ...rules.flatMap((o) => o.names.map((x) => x.name))]),
    ]),
  );
  const rows = rules.flatMap((rule) =>
    rule.passages.flatMap((p) =>
      refsOf(p, namings.get(rule.n)!).map((r, n) => ({
        segment_id: p.id,
        n,
        document_id: documentId,
        name: r.name ?? null,
        printed: r.printed ?? null,
        // A place of the rule itself is told from the same one of the other rules in the file.
        place: r.place ? (r.name ? r.place : ruleKey(r.place, rule.n)) : null,
        said: r.said.slice(0, 200),
      })),
    ),
  );
  const said = new Map<string, number>();
  for (const r of rows) said.set(r.segment_id, r.n + 1);
  for (const rule of rules)
    for (const r of await specialTo(rule.title, rule.passages)) {
      const place = r.name ? r.place : ruleKey(r.place, rule.n);
      // One that names the article by its number as well says so once.
      if (rows.some((x) => x.segment_id === r.segment_id && x.name === r.name && x.place === place)) continue;
      rows.push({ ...r, place, n: said.get(r.segment_id) ?? 0, document_id: documentId, printed: null });
    }
  // What it goes by itself: its title, and the number of a standard or a law.
  const glossed = (await glossedSources()).find((s) => s.id === documentId);
  const called = [
    ...new Set([...sourceNames(doc.title, doc.filename ?? ''), ...(glossed?.names ?? []).map(normName)]),
  ].filter((n) => n.length >= 2);
  const next = new Map<string, number>();
  for (const r of rows) next.set(r.segment_id, Math.max(next.get(r.segment_id) ?? 0, r.n + 1));
  const parts = await partRows(
    { id: documentId, names: called, held: new Set(held.map((h) => h.name)) },
    passages,
    next,
  );
  // One passage may stand twice in an edition (the same text under two keys): its references are read once.
  const once = [
    ...new Map(
      [...rows.map((r): Omit<PartRow, 'part'> & { part: string | null } => ({ ...r, part: null })), ...parts].map(
        (r) => [`${r.segment_id}|${r.n}`, r],
      ),
    ).values(),
  ];
  // A rule of the file that the file is called by is asked for by that name, before the file as a whole.
  const names = [
    ...new Map(
      [
        ...called.map((name) => ({ name, rule: 0, printed: null as string | null })),
        ...(rules.length > 1 ? rules.flatMap((r) => r.names.map((x) => ({ ...x, rule: r.n }))) : []),
      ].map((x) => [x.name, { document_id: documentId, ...x }]),
    ).values(),
  ];
  const given = [...new Map([...namings.values()].flatMap((naming) => [...naming.short])).entries()]
    .map(([short, printed]) => ({
      document_id: documentId,
      short,
      name: normName(plainName(printed)),
      printed: plainName(printed),
    }))
    .filter((g) => g.short.length >= 3 && g.short !== g.name);
  // One source at a time: a source is read for itself and again for one it is under, and the names they lend are shared.
  await withLock('passage-refs', async (tx) => {
    if (keys.size)
      await tx`update version_segments vs set key = k.key
               from unnest(${[...keys.keys()]}::int[], ${[...keys.values()]}::text[]) as k(ordinal, key)
               where vs.version_id = ${doc.version_id} and vs.ordinal = k.ordinal`;
    // The short names to settle again: those it gave, those it gives, and those others give it, by its title then and now.
    const touched = await tx<{ short: string }[]>`
      select short from names_given where document_id = ${documentId}
      union
      select g.short from names_given g join document_names dn on dn.name = g.name where dn.document_id = ${documentId}`;
    await tx`delete from passage_refs where document_id = ${documentId}`;
    await tx`delete from document_names where document_id = ${documentId}`;
    await tx`delete from names_given where document_id = ${documentId}`;
    for (let i = 0; i < once.length; i += 1000) await tx`insert into passage_refs ${tx(once.slice(i, i + 1000))}`;
    if (names.length) await tx`insert into document_names ${tx(names)}`;
    if (given.length) await tx`insert into names_given ${tx(given)} on conflict do nothing`;
    await settleParts(tx, { id: documentId, names: called }, passages);
    const now = await tx<
      { short: string }[]
    >`select short from names_given where name = any(${names.map((n) => n.name)})`;
    await lendNames(tx, [...new Set([...touched, ...now, ...given].map((g) => g.short))]);
    await lendShortened(tx, documentId);
    await tx`
      insert into document_refs_read (document_id, version_id, title, rule)
      values (${documentId}, ${doc.version_id ?? ''}, ${doc.title}, ${REFS_RULE})
      on conflict (document_id) do update set version_id = excluded.version_id, title = excluded.title, rule = excluded.rule, read_at = now()`;
  });
  if (!alone && names.length) {
    const under = await sql<{ id: string }[]>`
      select distinct dn.document_id as id from document_names dn join document_refs_read r on r.document_id = dn.document_id
      where dn.document_id <> ${documentId}
        and dn.name = any(${names.flatMap(({ name }) => ['시행령', '시행규칙', '시행세칙'].map((u) => name + u))})`;
    for (const d of under) await connectDocument(d.id, true);
  }
  return { refs: once.length };
}

/** One rule of a source: its place among them, what it is called and its passages, their keys as they are in the rule itself. */
interface RuleRead<P> {
  n: number;
  title: string;
  names: Array<{ name: string; printed: string }>;
  passages: P[];
}

/** The rules a source holds (segment/rules.ts), each to be read as a source of its own; one of its own title where it is one. */
function rulesOf<P extends PassageRead & { path: string[] }>(title: string, passages: readonly P[]): RuleRead<P>[] {
  const by = new Map<number, P[]>();
  for (const p of passages) by.set(ruleOf(p.key), [...(by.get(ruleOf(p.key)) ?? []), p]);
  if (by.size < 2) return [{ n: 1, title, names: [], passages: [...passages] }];
  return [...by].map(([n, all]) => {
    // Its passages stand under its name; what comes before the first rule of a file stands under none.
    const tops = all.filter((p) => p.kind === 'article').map((p) => p.path[0]);
    const name = tops[0] && tops.every((t) => t === tops[0]) ? tops[0] : undefined;
    return {
      n,
      title: name ?? title,
      names: name ? namesOfTitle(name).map((x) => ({ name: x, printed: name })) : [],
      passages: all.map((p) => ({ ...p, key: withoutRule(p.key) })),
    };
  });
}

/** Sources whose references were never read, or were read from another edition, title or grammar: read now, some at a time. */
export async function connectStale(most = STALE_PER_ROUND): Promise<number> {
  const rows = await sql<{ id: string }[]>`
    select d.id from documents d left join document_refs_read r on r.document_id = d.id
    where d.current_version_id is not null
      and (r.document_id is null or r.version_id <> d.current_version_id or r.title <> d.title or r.rule <> ${REFS_RULE})
    order by d.id limit ${most}`;
  // The names first: a source read before another is held would not know that one's name.
  if (rows.length) {
    const titles = await sql<{ id: string; title: string; filename: string }[]>`
      select d.id, d.title, v.filename from documents d join document_versions v on v.id = d.current_version_id
      where d.id = any(${rows.map((r) => r.id)})`;
    const names = titles.flatMap((d) => sourceNames(d.title, d.filename).map((name) => ({ document_id: d.id, name })));
    if (names.length) await sql`insert into document_names ${sql(names)} on conflict do nothing`;
  }
  for (const r of rows) await connectDocument(r.id);
  // A name whose giver was removed since is no longer lent, unless it is made of the source's title.
  const lent = await sql<{ document_id: string; name: string; title: string }[]>`
    select dn.document_id, dn.name, d.title from document_names dn join documents d on d.id = dn.document_id
    where dn.lent and not exists (select 1 from names_given g where g.short = dn.name)`;
  for (const l of lent)
    if (!namesAct(l.name) || !shortenedBy([l.name], [l.title], { title: String, least: SURE, most: 1 }).length)
      await sql`delete from document_names where lent and document_id = ${l.document_id} and name = ${l.name}`;
  return rows.length;
}

/** A passage at the other end of a reference. */
export interface Linked {
  segment_id: string;
  document_id: string;
  title: string;
  label: string;
  /** The words that refer: of the passage asked about, for what it refers to; of this one, for what refers to it. */
  said: string;
  /** The chapter or section the words name, where it is more than the passage it begins with: "제3장 등불". */
  part?: string;
  /** Set on a special rule: for some cases or some years it holds in place of what the passage asked about says. */
  special?: true;
}

/** Both ends of the references of one passage. */
export interface Links {
  /** What it refers to, in the order it says so. */
  to: Linked[];
  /** What refers to it: other sources before its own. */
  from: Linked[];
  /** How many refer to it in all. */
  from_total: number;
  /** Places it names in sources the wiki does not hold. */
  elsewhere: string[];
  /** Places it names that the source it names does not have now; not said where there are none. */
  misfits?: Misfit[];
}

interface LinkRow extends Omit<Linked, 'part'> {
  at: string;
  /** The part asked for, and where the passage it begins with stands (part-links.ts). */
  part: string | null;
  headings: string[];
  heads: string;
  audience_id: string;
  level: number;
}

const seen = (viewer: Viewer) => (r: { audience_id: string; level: number }) =>
  canSee(viewer, { required_audiences: [r.audience_id], level: r.level });
/** SQL fragment: the sources (alias `d`) this reader may read. The names the others print are not told either. */
export const mayRead = (viewer: Viewer) =>
  sql`d.audience_id = any(${viewer.audiences}::text[]) and d.level <= ${viewer.clearance}`;
/**
 * SQL fragment: the sources (alias `d`) whose content this reader may know of: theirs, and those the wiki works from
 * for them without showing them (auth/acl.ts, keptAudience). What is made of the latter names no source.
 */
export const mayKnow = (viewer: Viewer) =>
  sql`(d.audience_id = any(${viewer.audiences}::text[]) or readers_of(d.audience_id) = any(${viewer.audiences}::text[])) and d.level <= ${viewer.clearance}`;
/** SQL fragment: what the key of a place ends in for the rule of its file that a name (alias `dn`) is of (segment/rules.ts). */
export const tag = sql`(case when dn.rule > 1 then ' [' || dn.rule || ']' else '' end)`;
type Fragment = ReturnType<typeof sql>;
/** SQL fragments: which rule of its file a place is of, and the place as the rule itself has it. */
export const ruleIn = (place: Fragment) => sql`coalesce(substring(${place} from ' [[]([0-9]+)[]]$'), '1')::int`;
export const bareOf = (place: Fragment) => sql`regexp_replace(${place}, ' [[][0-9]+[]]$', '')`;
/** The heading of the part a reference names, as its source prints it; nothing where the passage is headed by it. */
function partNamed({ part, headings, heads }: LinkRow): string | undefined {
  const heading = part ? headingsOf(part).at(-1) : undefined;
  if (!heading || heading.is(heads)) return undefined;
  return headings.find((h) => heading.is(h));
}
const bare = (row: LinkRow): Linked => {
  const { segment_id, document_id, title, label, said, special } = row;
  const part = partNamed(row);
  return {
    segment_id,
    document_id,
    title,
    label,
    said,
    ...(part ? { part } : {}),
    ...(special ? { special } : {}),
  };
};

/** For each passage given (as each stands in its source's edition in force), both ends of its references, as this reader may read them. */
export async function linksOf(
  viewer: Viewer,
  ids: readonly string[],
  o: { to?: number; from?: number } = {},
): Promise<Map<string, Links>> {
  const out = new Map<string, Links>();
  if (ids.length === 0) return out;
  const [to, from, unheld, unfit] = await Promise.all([
    sql<(LinkRow & { sources: number })[]>`
      with asked as (
        select r.segment_id as at, r.n, r.said, r.place, r.part, r.document_id as own, r.name
        from passage_refs r where r.segment_id = any(${ids as string[]}) and r.place is not null
      ), meant as (
        select a.*, a.own as document_id, a.place as key, 1 as sources from asked a where a.name is null
        union all
        select a.*, dn.document_id, a.place || ${tag} as key, count(*) over (partition by a.at, a.n)::int as sources
        from asked a join document_names dn on dn.name = a.name
      )
      select m.at, m.said, m.part, m.sources, d.id as document_id, d.title, d.audience_id, d.level, vs.segment_id, vs.label,
             vs.path as headings, vs.label as heads
      from meant m join documents d on d.id = m.document_id
      join version_segments vs on vs.version_id = d.current_version_id and vs.key in (m.key, m.key || '#1')
      where vs.segment_id <> m.at
      order by m.at, m.n, vs.ordinal`,
    sql<(LinkRow & { own: boolean })[]>`
      with asked as (
        select vs.segment_id as at, d.id as document_id, regexp_replace(vs.key, '#[0-9]+$', '') as place,
               vs.path as headings, vs.label as heads
        from version_segments vs join documents d on d.current_version_id = vs.version_id
        where vs.segment_id = any(${ids as string[]})
      ), refer as (
        select a.at, a.headings, a.heads, r.segment_id, r.said, r.part, true as own from asked a
          join passage_refs r on r.name is null and r.document_id = a.document_id and r.place = a.place
        union all
        select a.at, a.headings, a.heads, r.segment_id, r.said, r.part, false as own from asked a
          join document_names dn on dn.document_id = a.document_id and greatest(dn.rule, 1) = ${ruleIn(sql`a.place`)}
          join passage_refs r on r.name = dn.name and r.place = ${bareOf(sql`a.place`)}
      )
      select distinct on (x.own, d.authority, d.id, vs.ordinal, x.at) x.at, x.own, x.said, x.part, x.headings, x.heads,
             d.id as document_id, d.title, d.audience_id, d.level, vs.segment_id, vs.label
      from refer x join segments s on s.id = x.segment_id
      join documents d on d.id = s.document_id
      join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
      -- An index says where things are, and an addendum when they change: neither says anything of the place.
      where s.material and s.kind <> 'addendum' and x.segment_id <> x.at
      order by x.own, d.authority desc, d.id, vs.ordinal, x.at`,
    sql<{ at: string; said: string }[]>`
      select r.segment_id as at, r.said from passage_refs r
      -- A source this reader may not read is, to them, one the wiki does not hold. A special rule's heading names none.
      where r.segment_id = any(${ids as string[]}) and r.printed is not null and r.place is not null
        and not exists (select 1 from document_names dn join documents d on d.id = dn.document_id
                        where dn.name = r.name and ${mayRead(viewer)})
      order by r.segment_id, r.n`,
    misfits(viewer, ids),
  ]);
  const may = seen(viewer);
  for (const id of ids) {
    const mine = to.filter((r) => r.at === id && r.sources <= SOURCES_MOST && may(r));
    // A special rule first: whoever reads the general one needs it.
    const theirs = from
      .filter((r) => r.at === id && may(r))
      .map((r) => ({ r, special: r.said === headingOf(r.label) }))
      .sort((a, b) => Number(b.special) - Number(a.special))
      .map(({ r, special }) => (special ? { ...r, special: true as const } : r));
    const once = <T extends LinkRow>(list: T[]) => [...new Map(list.map((r) => [r.segment_id, r])).values()];
    const amiss = unfit.filter((m) => m.segment_id === id);
    const links: Links = {
      to: once(mine)
        .slice(0, o.to ?? 12)
        .map(bare),
      from: once(theirs)
        .slice(0, o.from ?? 12)
        .map(bare),
      from_total: once(theirs).length,
      elsewhere: [...new Set(unheld.filter((r) => r.at === id).map((r) => r.said))],
      ...(amiss.length ? { misfits: amiss } : {}),
    };
    if (links.to.length || links.from.length || links.elsewhere.length || amiss.length) out.set(id, links);
  }
  return out;
}

/** Another source at the other end of a source's references. */
export interface CitedSource {
  document_id: string;
  title: string;
  /** How many of the citing source's passages say so. */
  passages: number;
}

/** What a source cites and what cites it, source by source. */
export interface Citations {
  /** The sources of this wiki it names, most named first. */
  cites: CitedSource[];
  cited_by: CitedSource[];
  /** What it names that the wiki does not hold, as printed. */
  elsewhere: Array<{ name: string; passages: number }>;
  /** Its passages with something at the other end of a reference: the ones `linksOf` answers for. */
  linked: string[];
}

/** A name as its longest form: "공공대출법 시행령" is the decree of the act that sources give that short name to. */
async function inFull(viewer: Viewer): Promise<(name: string, printed: string) => { name: string; printed: string }> {
  const rows = await sql<{ short: string; name: string; printed: string }[]>`
    select g.short, min(g.name) as name, min(g.printed) as printed from names_given g join documents d on d.id = g.document_id
    where ${mayRead(viewer)} group by g.short having count(distinct g.name) = 1`;
  const long = new Map(rows.filter((r) => standsAlone(r.short)).map((r) => [r.short, r]));
  return (name, printed) => {
    const { base, under } = underOf(name);
    const whole = long.get(name) ?? long.get(base);
    if (!whole) return { name, printed };
    const more = long.has(name) ? '' : under;
    return { name: `${whole.name}${more}`, printed: more ? `${whole.printed} ${more}` : whole.printed };
  };
}

/** How a source stands to the others by its own words and theirs, as this reader may read them. */
export async function citationsOf(viewer: Viewer, documentId: string): Promise<Citations> {
  type Row = CitedSource & { audience_id: string; level: number; sources: number };
  const [cites, citedBy, names, linked] = await Promise.all([
    sql<(Row & { name: string })[]>`
      with named as (
        select r.name, count(distinct r.segment_id)::int as passages from passage_refs r
        where r.document_id = ${documentId} and r.name is not null group by r.name
      )
      select n.name, n.passages, d.id as document_id, d.title, d.audience_id, d.level, count(*) over (partition by n.name)::int as sources
      from named n join document_names dn on dn.name = n.name join documents d on d.id = dn.document_id
      where d.id <> ${documentId} and d.current_version_id is not null
      order by n.passages desc, d.title`,
    sql<Row[]>`
      select d.id as document_id, d.title, d.audience_id, d.level, count(distinct r.segment_id)::int as passages, 1 as sources
      from document_names dn join passage_refs r on r.name = dn.name join documents d on d.id = r.document_id
      where dn.document_id = ${documentId} and d.id <> ${documentId}
        and (select count(*) from document_names o where o.name = dn.name) <= ${SOURCES_MOST}
      group by d.id order by passages desc, d.title`,
    sql<{ name: string; printed: string; passages: number }[]>`
      select r.name, mode() within group (order by r.printed) as printed, count(distinct r.segment_id)::int as passages
      from passage_refs r where r.document_id = ${documentId} and r.name is not null
      group by r.name order by passages desc, printed`,
    sql<{ id: string }[]>`
      with here as (
        select vs.segment_id as id, regexp_replace(vs.key, '#[0-9]+$', '') as place
        from version_segments vs join documents d on d.current_version_id = vs.version_id where d.id = ${documentId}
      )
      select distinct h.id from here h where exists (
        select 1 from passage_refs r where r.segment_id = h.id and r.place is not null
          and (r.name is not null or exists (select 1 from here o where o.place = r.place and o.id <> h.id))
      ) or exists (
        select 1 from passage_refs r where r.name is null and r.document_id = ${documentId} and r.place = h.place and r.segment_id <> h.id
      ) or exists (
        select 1 from document_names dn join passage_refs r on r.name = dn.name and r.place = ${bareOf(sql`h.place`)}
          join documents d on d.id = r.document_id
        where dn.document_id = ${documentId} and greatest(dn.rule, 1) = ${ruleIn(sql`h.place`)} and ${mayRead(viewer)}
      )`,
  ]);
  const may = seen(viewer);
  // One source may be named two ways ("열람기본법", its full title): counted together.
  const once = (rows: Row[]): CitedSource[] => {
    const out = new Map<string, CitedSource>();
    for (const r of rows) {
      const held = out.get(r.document_id);
      if (held) held.passages += r.passages;
      else out.set(r.document_id, { document_id: r.document_id, title: r.title, passages: r.passages });
    }
    return [...out.values()].sort(mostFirst);
  };
  const readable = cites.filter(may);
  // What it names that this reader may not read is, to them, what the wiki does not hold.
  const met = new Set(readable.map((r) => r.name));
  const own = new Set(
    (await sql<{ name: string }[]>`select name from document_names where document_id = ${documentId}`).map(
      (r) => r.name,
    ),
  );
  const full = await inFull(viewer);
  const elsewhere = new Map<string, { name: string; passages: number }>();
  for (const n of names) {
    if (met.has(n.name) || own.has(n.name)) continue;
    const { name, printed } = full(n.name, n.printed);
    const held = elsewhere.get(name);
    if (held) held.passages += n.passages;
    else elsewhere.set(name, { name: printed, passages: n.passages });
  }
  return {
    cites: once(readable.filter((r) => r.sources <= SOURCES_MOST)),
    cited_by: once(citedBy.filter(may)),
    elsewhere: [...elsewhere.values()].sort((a, b) => b.passages - a.passages || a.name.localeCompare(b.name)),
    linked: linked.map((l) => l.id),
  };
}

/** Those that cite most first; by name among equals, so that the list stands the same each time it is read. */
const mostFirst = (a: CitedSource, b: CitedSource) => b.passages - a.passages || a.title.localeCompare(b.title);

/** A source that is cited and not held. */
export interface Wanted {
  name: string;
  /** The passages that name it, and how many different places in it they name. */
  passages: number;
  places: number;
  /** The sources that do, those with most such passages first. */
  by: CitedSource[];
}

/** A source whose file has the titles of appendices and not their text. */
export interface Untold {
  document_id: string;
  title: string;
  annexes: Array<{ segment_id: string; label: string }>;
}

/**
 * The appendices the wiki has only the titles of (segment/annex.ts), by their source, those with most first: a law
 * exported from the national database comes without them, each in a file of its own. One whose text was added as a
 * source of its own, under its title, is no longer among them. Counted over the sources this administrator may read.
 */
export async function untoldAnnexes(viewer: Viewer): Promise<Untold[]> {
  const rows = await sql<
    { segment_id: string; text: string; document_id: string; title: string; audience_id: string; level: number }[]
  >`
    select vs.segment_id, s.text, d.id as document_id, d.title, d.audience_id, d.level
    from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where s.kind = 'appendix' and length(s.text) <= ${ANNEX_TITLE_MOST} order by d.id, vs.ordinal`;
  const named = rows.filter((r) => onlyNamed(r.text) && seen(viewer)(r));
  if (named.length === 0) return [];
  const titles = (await sql<{ id: string; title: string }[]>`select id, title from documents`).map((d) => ({
    id: d.id,
    norm: normName(d.title),
  }));
  const by = new Map<string, Untold>();
  for (const r of named) {
    const label = r.text.trim().replace(/\s+/g, ' ');
    // "[별표 5] 필수 기술 분야에 종사하는 사람의 범위(제44조제5항 관련)": what it is called, without its number and its article.
    const called = normName(label.replace(/^[^\]］】>〉]*[\]］】>〉]\s*/, '').replace(/[(（][^)）]*관련[)）]\s*$/, ''));
    if (called.length >= 4 && titles.some((d) => d.id !== r.document_id && d.norm.includes(called))) continue;
    const of = by.get(r.document_id) ?? { document_id: r.document_id, title: r.title, annexes: [] };
    by.set(r.document_id, of);
    of.annexes.push({ segment_id: r.segment_id, label });
  }
  return [...by.values()].sort((a, b) => b.annexes.length - a.annexes.length || a.title.localeCompare(b.title));
}

/**
 * What the wiki's sources send their readers to and the wiki does not hold, the most widely cited first: what is worth
 * adding next. Counted over the sources this administrator may read.
 */
export async function wantedSources(viewer: Viewer, most = 60): Promise<Wanted[]> {
  const rows = await sql<
    {
      name: string;
      printed: string;
      passages: number;
      places: string[];
      document_id: string;
      title: string;
      audience_id: string;
      level: number;
    }[]
  >`
    select r.name, mode() within group (order by r.printed) as printed, count(distinct r.segment_id)::int as passages,
           coalesce(array_agg(distinct r.place) filter (where r.place is not null), '{}') as places,
           d.id as document_id, d.title, d.audience_id, d.level
    from passage_refs r join documents d on d.id = r.document_id
    where r.name is not null and not exists (select 1 from document_names dn where dn.name = r.name)
    group by r.name, d.id`;
  const full = await inFull(viewer);
  const by = new Map<string, { printed: string; places: Set<string>; by: Map<string, CitedSource> }>();
  for (const r of rows.filter(seen(viewer)).sort((a, b) => b.passages - a.passages)) {
    const { name, printed } = full(r.name, r.printed);
    const w = by.get(name) ?? { printed, places: new Set(), by: new Map() };
    by.set(name, w);
    for (const p of r.places) w.places.add(p);
    // One source may name it two ways.
    const from = w.by.get(r.document_id) ?? { document_id: r.document_id, title: r.title, passages: 0 };
    from.passages += r.passages;
    w.by.set(r.document_id, from);
  }
  return [...by.values()]
    .map((w): Wanted => {
      const sources = [...w.by.values()].sort(mostFirst);
      return {
        name: w.printed,
        passages: sources.reduce((n, r) => n + r.passages, 0),
        places: w.places.size,
        by: sources,
      };
    })
    .sort((a, b) => b.by.length - a.by.length || b.passages - a.passages || a.name.localeCompare(b.name))
    .slice(0, most);
}
