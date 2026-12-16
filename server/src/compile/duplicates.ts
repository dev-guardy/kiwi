/**
 * Pages across documents that stand twice.
 *
 * The editors decide on a page from the candidate in front of them (editorial.ts). Two candidates
 * raised from the same sources on different days can each become a page on the same question under
 * other words: one wiki of 59 sources had seven pages setting the same two companies' target prices
 * side by side, none of them finished. The editors are now shown the pages still being written
 * (discover.ts, nearPages); this finds the pairs that exist already.
 *
 * A pair is a candidate when the two rest on the same documents (two or more in common, and at
 * least half of those of the one with fewer) or go by similar names. Whether they are the same page
 * is the model's judgement, given as three answers (the same things, the same items, shown the same
 * way) of which every one must be yes, and told to say no when unsure: pages on different items of
 * the same things (target prices, cash flows), or one following a view through time and one setting
 * authors side by side, are different pages on the same sources. Asked for one verdict on twenty
 * pairs at a time, a small model called two pages comparing the same brokers' target prices for the
 * same two companies different, and a page on target prices the same as one on earnings.
 *
 * `keeps` says which of a pair stays: the one readers already have, then the one more documents
 * speak of, then the older. Joining is mergePages (resolve.ts).
 */

import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { NAME_NEAR } from './resolve.ts';

/** Documents in common that make two pages a candidate pair, and the share of the smaller page's documents they must be. */
export const SHARED_DOCUMENTS_MIN = 2;
export const SHARED_DOCUMENTS_SHARE = 0.5;
/** Pairs to a call: each is three short lines and three answers; more to a call, and a small model answers alike for all. */
const BATCH = 8;
const SUBJECT_SHOWN = 300;

export interface PageOfPair {
  id: string;
  name: string;
  /** Documents it rests on. */
  documents: number;
  /** Whether readers have a published text of it. */
  published: boolean;
  created_at: Date;
}

export interface SamePages {
  a: PageOfPair;
  b: PageOfPair;
  /** Documents both rest on. */
  shared: number;
  /** How alike their names are (trigram similarity). */
  similarity: number;
  /** Whether the model, shown both, called them the same page. */
  same: boolean;
}

/** Whether two pages resting on `shared` documents in common, the smaller on `of`, are a candidate pair. Pure. */
export const restOnSameDocuments = (shared: number, of: number): boolean =>
  shared >= SHARED_DOCUMENTS_MIN && shared >= of * SHARED_DOCUMENTS_SHARE;

/**
 * How a kind of page shows its subject. Two pages that show it differently are two pages whatever
 * they rest on, and are never put to the model: values or findings set side by side, a change
 * followed through time, and each kind of reading matter (and each kind the editors named) its own.
 */
const WAYS: Record<string, string> = {
  comparison: 'side_by_side',
  findings_across_studies: 'side_by_side',
  concept_across_sources: 'side_by_side',
  outlook_over_time: 'through_time',
  change_history: 'through_time',
};
/** Null for a page with no kind: it may be either. Pure. */
export const wayOf = (pageKind: string | null): string | null => (pageKind ? (WAYS[pageKind] ?? pageKind) : null);
const sameWay = (a: string | null, b: string | null): boolean => !wayOf(a) || !wayOf(b) || wayOf(a) === wayOf(b);

/** [the page that stays, the page that goes into it]. Pure. */
export function keeps(a: PageOfPair, b: PageOfPair): [PageOfPair, PageOfPair] {
  const rank = (x: PageOfPair, y: PageOfPair) =>
    Number(y.published) - Number(x.published) ||
    y.documents - x.documents ||
    x.created_at.getTime() - y.created_at.getTime() ||
    (x.id < y.id ? -1 : 1);
  return rank(a, b) <= 0 ? [a, b] : [b, a];
}

const yes = z.boolean().catch(false);
/** The three answers a pair is the same page by: what it deals with, which items, shown which way. One missing or unsure is a no. */
const Reply = z.object({
  pairs: z.array(z.object({ pair: z.number().int(), things: yes, items: yes, way: yes })).catch([]),
});

/**
 * The candidate pairs among the editors' own pages (kind 'synthesis'), each put to the model.
 * Without an answer for a pair it is not the same: nothing is joined on silence.
 */
export async function findSamePages(
  o: { pairs?: number; skip?: (a: string, b: string) => boolean; taskId?: string } = {},
): Promise<SamePages[]> {
  const rows = await sql<
    {
      a: string;
      a_name: string;
      a_kind: string | null;
      a_subject: string;
      a_docs: number;
      a_published: boolean;
      a_at: Date;
      b: string;
      b_name: string;
      b_kind: string | null;
      b_subject: string;
      b_docs: number;
      b_published: boolean;
      b_at: Date;
      shared: number;
      sim: number;
    }[]
  >`
    with own as (
      select distinct te.topic_id, te.document_id from topic_evidence te join topics t on t.id = te.topic_id
      where t.kind = 'synthesis' and t.status = 'active'
    ), n as (select topic_id, count(*)::int as n from own group by topic_id),
    common as (
      select x.topic_id as a, y.topic_id as b, count(*)::int as shared
      from own x join own y on y.document_id = x.document_id and y.topic_id > x.topic_id group by 1, 2
    ), named as (
      select x.id as a, y.id as b, similarity(x.name_norm, y.name_norm)::float as sim
      from topics x join topics y on y.id > x.id and y.name_norm % x.name_norm
      where x.kind = 'synthesis' and x.status = 'active' and y.kind = 'synthesis' and y.status = 'active'
    ), page as (
      select t.id, t.name, t.page_kind, t.descriptor, t.created_at, coalesce(n.n, 0) as docs,
             exists (select 1 from articles x where x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null) as published,
             (select left(x.summary, ${SUBJECT_SHOWN}) from articles x where x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null
              order by cardinality(x.required_audiences), x.level limit 1) as lead
      from topics t left join n on n.topic_id = t.id where t.kind = 'synthesis' and t.status = 'active'
    )
    select pa.id as a, pa.name as a_name, pa.page_kind as a_kind, coalesce(nullif(pa.descriptor, ''), pa.lead, '') as a_subject,
           pa.docs as a_docs, pa.published as a_published, pa.created_at as a_at,
           pb.id as b, pb.name as b_name, pb.page_kind as b_kind, coalesce(nullif(pb.descriptor, ''), pb.lead, '') as b_subject,
           pb.docs as b_docs, pb.published as b_published, pb.created_at as b_at,
           coalesce(c.shared, 0) as shared, coalesce(m.sim, 0) as sim
    from (select a, b from common union select a, b from named) p
    join page pa on pa.id = p.a join page pb on pb.id = p.b
    left join common c on c.a = p.a and c.b = p.b left join named m on m.a = p.a and m.b = p.b
    order by shared desc, sim desc, p.a, p.b`;
  const asked = rows
    .filter(
      (p) =>
        sameWay(p.a_kind, p.b_kind) &&
        (p.sim >= NAME_NEAR || restOnSameDocuments(p.shared, Math.min(p.a_docs, p.b_docs))) &&
        !o.skip?.(p.a, p.b),
    )
    .slice(0, o.pairs ?? Infinity);
  const kindWords = (kind: string | null) => (kind ? (prompts.synthesis.kindNames[kind] ?? kind) : '');
  type Row = (typeof asked)[number];
  /** The pairs of `list` the model calls the same page, each shown with its two pages in the order `turned` gives. */
  const judged = async (list: Row[], turned: boolean): Promise<Set<Row>> => {
    const yes = new Set<Row>();
    for (let i = 0; i < list.length; i += BATCH) {
      const batch = list.slice(i, i + BATCH);
      const blocks = batch.map((p, k) => {
        const a = { title: p.a_name, kind: kindWords(p.a_kind), subject: p.a_subject, documents: p.a_docs };
        const b = { title: p.b_name, kind: kindWords(p.b_kind), subject: p.b_subject, documents: p.b_docs };
        return prompts.synthesis.same.pair(k + 1, turned ? b : a, turned ? a : b, p.shared);
      });
      const reply = await chatJson(
        {
          purpose: 'compile.resolve',
          taskId: o.taskId,
          maxTokens: 1200,
          system: prompts.synthesis.same.system,
          user: blocks.join('\n\n'),
        },
        Reply,
      );
      for (const d of reply.pairs) if (d.things && d.items && d.way && batch[d.pair - 1]) yes.add(batch[d.pair - 1]!);
    }
    return yes;
  };
  // Joining cannot be taken back by the next round, and a small model does not answer the same way twice: a pair is
  // the same page only when it is called so twice, the second time among other pairs and with its pages the other
  // way round.
  const first = await judged(asked, false);
  const again = first.size ? await judged([...first].reverse(), true) : first;
  const out: SamePages[] = asked.map((p) => ({
    a: { id: p.a, name: p.a_name, documents: p.a_docs, published: p.a_published, created_at: p.a_at },
    b: { id: p.b, name: p.b_name, documents: p.b_docs, published: p.b_published, created_at: p.b_at },
    shared: p.shared,
    similarity: p.sim,
    same: first.has(p) && again.has(p),
  }));
  return out;
}
