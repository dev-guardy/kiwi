/**
 * What other sources say where a page's own passages lead: the decree that sets what an article leaves to it, the
 * directive that applies the article, the act a directive carries out.
 *
 * A page of one source used to be written from that source alone. "The period is set by presidential decree" was then
 * all a reader learned of the period, with the decree in the same wiki. The sources say themselves which place of
 * which other source they mean (segment/refs.ts), so no guess joins them: the passages named, and those that name one
 * of the page's own, are read with the page, marked as another source's, owed nothing, and cited where they are used.
 * An amendment of one reaches the page as of any passage it cites (compile/plan.ts).
 *
 * Few and short: they are there to finish the page's own sentences, not to bring a second subject into it.
 */
import { sql } from '../../db.ts';
import { bareOf, ruleIn, tag } from '../../search/linked.ts';
import { readableWith } from '../corrections.ts';
import { asEv, docInfos, type SegRow, withCaseYears } from './evidence.ts';
import type { DocInfo, Ev } from './types.ts';

/** Passages of other sources read with a page, their tokens in all, and how many of one source. */
const LINKED_MOST = 5;
const LINKED_TOKENS = 1800;
const LINKED_OF_ONE = 3;
/** A passage longer than this is a chapter, not the clause meant. */
const LINKED_LONG = 1000;

export interface LinkedRow extends SegRow {
  /** The page's own passage it is joined to, and whether that one names it (`to`) or is named by it (`from`). */
  at: string;
  way: 'to' | 'from';
  /** The words that refer. */
  said: string;
  authority: number;
}

/**
 * Which of the passages found are read: those the page's own name before those that name them, the text of a rule
 * before an account of one, the more of the page's passages they are joined to first; within the room. Pure.
 */
export function chooseLinked<T extends LinkedRow>(rows: T[]): T[] {
  const joined = new Map<string, { row: T; to: boolean; at: Set<string> }>();
  for (const r of rows) {
    const j = joined.get(r.id) ?? { row: r, to: false, at: new Set<string>() };
    if (r.way === 'to' && !j.to) [j.row, j.to] = [r, true];
    j.at.add(r.at);
    joined.set(r.id, j);
  }
  const rule = (r: SegRow) => (r.kind === 'article' ? 0 : r.kind === 'appendix' ? 1 : 2);
  const ranked = [...joined.values()].sort(
    (a, b) =>
      Number(b.to) - Number(a.to) ||
      rule(a.row) - rule(b.row) ||
      b.at.size - a.at.size ||
      b.row.authority - a.row.authority ||
      a.row.tokens - b.row.tokens ||
      (a.row.id < b.row.id ? -1 : 1),
  );
  const out: T[] = [];
  const ofOne = new Map<string, number>();
  let left = LINKED_TOKENS;
  for (const { row } of ranked) {
    const n = ofOne.get(row.document_id) ?? 0;
    if (out.length >= LINKED_MOST || n >= LINKED_OF_ONE || row.tokens > Math.min(left, LINKED_LONG)) continue;
    out.push(row);
    ofOne.set(row.document_id, n + 1);
    left -= row.tokens;
  }
  return out.sort((a, b) =>
    a.document_id === b.document_id ? a.ordinal - b.ordinal : a.document_id < b.document_id ? -1 : 1,
  );
}

/** The passages of other sources a page's own lead to, of those every reader of the page may read. */
export async function linkedEvidence(
  ev: Ev[],
  readers: { required_audiences: string[]; level: number },
): Promise<{ ev: Ev[]; docs: Map<string, DocInfo> }> {
  const own = ev
    .filter((e) => e.role === 'current' && !e.context && !e.corrects && e.kind !== 'figure')
    .map((e) => e.id);
  if (own.length === 0) return { ev: [], docs: new Map() };
  const rows = await sql<(LinkedRow & { audience_id: string; level: number; open: boolean })[]>`
    with mine as (
      select vs.segment_id as at, d.id as document_id, regexp_replace(vs.key, '#[0-9]+$', '') as place
      from version_segments vs join documents d on d.current_version_id = vs.version_id
      where vs.segment_id = any(${own})
    ), named as (
      -- A name two sources go by names neither of them surely.
      select r.segment_id as at, r.said, r.place || min(${tag}) as place, min(dn.document_id) as document_id
      from passage_refs r join document_names dn on dn.name = r.name
      join documents saying on saying.id = r.document_id
      join documents called on called.id = dn.document_id and called.space_id is not distinct from saying.space_id
      where r.segment_id = any(${own}) and r.place is not null
      group by r.segment_id, r.n, r.said, r.place having count(*) = 1
    ), joined as (
      select n.at, 'to' as way, n.said, vs.segment_id, d.id as document_id
      from named n join documents d on d.id = n.document_id
      join version_segments vs on vs.version_id = d.current_version_id and vs.key in (n.place, n.place || '#1')
      union
      select m.at, 'from' as way, r.said, r.segment_id, r.document_id
      from mine m join document_names dn on dn.document_id = m.document_id and greatest(dn.rule, 1) = ${ruleIn(sql`m.place`)}
      join passage_refs r on r.name = dn.name and r.place = ${bareOf(sql`m.place`)}
    )
    select j.at, j.way, j.said, s.id, d.id as document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal,
           d.authority, readers_of(d.audience_id) as audience_id, d.level, ('all' = any(a.principals)) as open
    from joined j join segments s on s.id = j.segment_id
    join documents d on d.id = j.document_id join audiences a on a.id = readers_of(d.audience_id)
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where s.material and s.kind not in ('addendum', 'figure')
      and d.id not in (select document_id from mine) and not (s.id = any(${ev.map((e) => e.id)}))
    order by d.id, vs.ordinal, j.at`;
  const chosen = chooseLinked(rows.filter((r) => readableWith(r, readers)));
  const docs = await docInfos([...new Set(chosen.map((r) => r.document_id))]);
  return {
    ev: await withCaseYears(
      chosen.map((r) => ({ ...asEv(r), linked: { way: r.way, said: r.said } })),
      docs,
    ),
    docs,
  };
}
