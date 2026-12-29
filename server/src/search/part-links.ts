/**
 * The parts of sources that passages name by their English numbers ("Section 5.6.4", "Article 17 of Regulation (EU)
 * 2016/679"; segment/part-refs.ts), joined to the passages that begin them.
 *
 * An article of a Korean rule is the key of its passage, so its references meet when they are asked for
 * (search/linked.ts). A part under a heading is not: "5.6.4. Quoted strings", "Section 5.6.4" and "§ 5.6.4" head the
 * same one. It is looked for among the headings of the source when the passage that names it is read, and again when the
 * source named comes in or has a new edition. What is stored as the place is then the key of the passage found, and the
 * number as it was asked for stays beside it.
 */
import { sql, type Tx } from '../db.ts';
import { type Headed, type PartRef, partFinder, partNaming, partRefs, type Sought } from '../segment/part-refs.ts';

/** A reference as passage_refs has it. */
export interface PartRow {
  segment_id: string;
  n: number;
  document_id: string;
  name: string | null;
  printed: string | null;
  place: string | null;
  said: string;
  part: string;
}

type Passage = Headed & { id: string; kind: string; text: string };

/** A long passage is cut into pieces "…#1", "…#2": a reference is to all of them. */
const whole = (key: string) => key.replace(/#\d+$/, '');
/** What was asked for, as one string: the part, and the one it stands in where that is said ("Schedule 1/Clause 4"). */
const asked = (r: PartRef) => (r.inside ? `${r.inside}/${r.place}` : r.place);
const askedAgain = (part: string): Sought => {
  const [place, inside] = part.split('/').reverse();
  return { place: place!, ...(inside ? { inside } : {}) };
};
/**
 * A number no two sources share by chance: "§ 164.502" of a source that has a § 164.502 is its own, whatever code the
 * text says it is of.
 */
const OWN_NUMBER = /^Section \d{2,4}\.\d{1,4}/;

/**
 * A supplement by which a law changed another, or an earlier edition of itself: "附則（令和三年五月一九日法律第三七号）",
 * "Disposición final cuarta. Modificación de la Ley 14/1986". The articles it speaks of are not those of this text.
 */
const AMENDS =
  /^附\s*[則则].*第[\d〇零一二三四五六七八九十百千]+[号號]|^Disposici[oó]n\s+(?:final|adicional).*\bModificaci[oó]n\s+de/iu;

type Finder = (ref: Sought) => Headed | undefined;
/** The sources that go by these names, by name: what finds a part in the first of them that has it. */
async function findersOf(names: readonly string[]): Promise<Map<string, Finder>> {
  if (names.length === 0) return new Map();
  const rows = await sql<(Headed & { name: string; document_id: string })[]>`
    select dn.name, d.id as document_id, vs.key, vs.label, vs.path
    from document_names dn join documents d on d.id = dn.document_id
    join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where dn.name = any(${names as string[]}) and s.kind <> 'figure' order by dn.name, d.id, vs.ordinal`;
  const by = new Map<string, Map<string, Headed[]>>();
  for (const r of rows) {
    const of = by.get(r.name) ?? by.set(r.name, new Map()).get(r.name)!;
    (of.get(r.document_id) ?? of.set(r.document_id, []).get(r.document_id)!).push(r);
  }
  return new Map(
    [...by].map(([name, of]): [string, Finder] => {
      const finders = [...of.values()].map((passages) => partFinder(passages));
      return [name, (ref) => finders.reduce<Headed | undefined>((found, find) => found ?? find(ref), undefined)];
    }),
  );
}

/** What the passages of a source name by such numbers. `first`: how many references each has already. */
export async function partRows(
  source: { id: string; names: readonly string[]; held: ReadonlySet<string> },
  passages: readonly Passage[],
  first: ReadonlyMap<string, number>,
): Promise<PartRow[]> {
  const naming = partNaming(
    new Set(source.names),
    passages.map((p) => p.text),
    source.held,
  );
  const read = passages
    .map((p) => {
      const refs = partRefs(p.text, naming, { rule: p.kind === 'article' });
      return { p, refs: [p.label, ...p.path].some((h) => AMENDS.test(h)) ? refs.filter((r) => r.of) : refs };
    })
    .filter((x) => x.refs.length);
  const named = new Set(read.flatMap(({ refs }) => refs.flatMap((r) => (r.of ? [r.of.name] : []))));
  const find = partFinder(passages);
  const others = await findersOf([...named].filter((n) => source.held.has(n)));
  return read.flatMap(({ p, refs }) => {
    const rows = new Map<string, Omit<PartRow, 'n'>>();
    for (const r of refs) {
      const own = !r.of || (OWN_NUMBER.test(r.place) && !others.has(r.of.name)) ? find(r, p) : undefined;
      // A number its source heads no part by is no reference; nor is a part's own number in its text.
      if (!own && !r.of) continue;
      if (own && whole(own.key) === whole(p.key)) continue;
      const there = own ?? others.get(r.of!.name)?.(r);
      const place = there ? whole(there.key) : asked(r);
      const name = own ? null : r.of!.name;
      if (rows.has(`${name} ${place}`)) continue;
      rows.set(`${name} ${place}`, {
        segment_id: p.id,
        document_id: source.id,
        name,
        printed: own ? null : r.of!.printed,
        place,
        said: r.said.replace(/\s+/g, ' ').slice(0, 200),
        part: asked(r),
      });
    }
    return [...rows.values()].map((r, i) => ({ ...r, n: (first.get(p.id) ?? 0) + i }));
  });
}

/** What other sources name in this one by such numbers, found among its passages as they are now. */
export async function settleParts(
  tx: Tx,
  source: { id: string; names: readonly string[] },
  passages: readonly Headed[],
): Promise<void> {
  if (source.names.length === 0) return;
  const parts = await tx<{ name: string; part: string }[]>`
    select distinct name, part from passage_refs
    where name = any(${source.names as string[]}) and part is not null and document_id <> ${source.id}`;
  if (parts.length === 0) return;
  const find = partFinder(passages);
  const found = parts.map(({ name, part }) => {
    const there = find(askedAgain(part));
    return { name, part, place: there ? whole(there.key) : part };
  });
  await tx`
    update passage_refs r set place = f.place
    from unnest(${found.map((f) => f.name)}::text[], ${found.map((f) => f.part)}::text[], ${found.map((f) => f.place)}::text[]) as f(name, part, place)
    where r.name = f.name and r.part = f.part and r.document_id <> ${source.id} and r.place is distinct from f.place`;
}
