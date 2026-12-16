/**
 * Planning a document again, when what its plan made cannot carry it.
 *
 * A document is planned once, when it comes in; afterwards only what a new edition adds is placed among its
 * pages. A plan made under an earlier rule stays as it was, and two things in it the rule for pages
 * (page-rule.ts) no longer allows leave much of a document on no page:
 *
 *   - an overview that holds more than one page carries: it can only summarise what it holds (an earlier
 *     rule left it up to 9,800 tokens, of which it said a tenth);
 *   - a section page planned from more than one page carries (OVERSIZED): its writer cannot say all of it,
 *     and what it leaves out ends up quoted whole under it.
 *
 * `replan` queues the plan of such a document again (plan.ts, planTask with `replan`). The document is
 * planned whole, as when it came in, and each block of the new plan keeps the section page it shares most
 * with, so that pages keep their addresses, histories and links; a page divided keeps the name of the part
 * it now holds, and answers to its old one too. A page a person wrote in or locked stays as it is, and so does
 * a page the new plan does not keep: the agents do not withdraw pages (fold.ts proposes that to a person).
 */
import { sql } from '../db.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, collectionOf } from '../tasks/schedule.ts';
import { confirmedAside } from './memo.ts';
import { asideSegments } from './page-rule.ts';
import { OVERSIZED, overviewHold } from './plan.ts';
import { markCoverageStale } from './stale.ts';

export interface ToReplan {
  document_id: string;
  title: string;
  /** Tokens its overview holds of passages with something to say that are not about the document itself. */
  held: number;
  /** Its section pages planned from more than one page carries. */
  oversized: number;
}

/** The tokens a document's overview holds of passages with something to say, without those about the document itself. */
export async function heldTokens(documentId: string): Promise<number> {
  const aside = new Set([
    ...((await confirmedAside([documentId])).get(documentId) ?? []),
    ...(await asideSegments(documentId)),
  ]);
  const rows = await sql<{ id: string; tokens: number }[]>`
    select s.id, s.tokens from topics t join topic_evidence te on te.topic_id = t.id and te.origin <> 'context'
    join segments s on s.id = te.segment_id
    join documents d on d.id = t.document_id join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where t.kind = 'doc' and t.status = 'active' and t.document_id = ${documentId} and s.material`;
  return rows.filter((r) => !aside.has(r.id)).reduce((n, r) => n + r.tokens, 0);
}

/** How many of each document's section pages were planned from more than one page carries (OVERSIZED). */
export async function oversizedPages(documentIds: string[]): Promise<Map<string, number>> {
  if (documentIds.length === 0) return new Map();
  const most = Math.floor(overviewHold() * OVERSIZED);
  const rows = await sql<{ document_id: string; n: number }[]>`
    select document_id, count(*)::int as n from (
      select t.document_id, t.id from topics t join topic_evidence te on te.topic_id = t.id and te.origin <> 'context' join segments s on s.id = te.segment_id
      where t.kind = 'section' and t.status = 'active' and t.document_id = any(${documentIds})
      group by t.document_id, t.id having sum(s.tokens) > ${most}
    ) x group by document_id`;
  return new Map(rows.map((r) => [r.document_id, r.n]));
}

/** The documents whose plan cannot carry them: an overview holding more than one page carries, or section pages planned from more. Most held first. */
export async function toReplan(): Promise<ToReplan[]> {
  const hold = overviewHold();
  const docs = await sql<
    { id: string; title: string }[]
  >`select id, title from documents where current_version_id is not null order by id`;
  const oversized = await oversizedPages(docs.map((d) => d.id));
  const out: ToReplan[] = [];
  for (const d of docs) {
    const held = await heldTokens(d.id);
    const over = oversized.get(d.id) ?? 0;
    if (held > hold || over > 0) out.push({ document_id: d.id, title: d.title, held, oversized: over });
  }
  return out.sort((a, b) => b.held - a.held || b.oversized - a.oversized);
}

/** Queue a document to be planned again: as an order of the operator, or in the band given (the patrol's upkeep). */
export async function replan(documentId: string, priority: number = BAND.order): Promise<void> {
  await markCoverageStale([documentId]);
  await enqueue('plan', documentId, { documentId, replan: true }, { priority, scope: await collectionOf(documentId) });
}
