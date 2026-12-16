/**
 * Where two documents say different things about the same matter, a page written from both
 * can only repeat both. This looks for such places in a page drawn from several documents and
 * records them with its revision (meta.conflicts): the two clauses, each quoted to the letter. A
 * finding whose quotes are not in the clauses it names is thrown away. The page then shows the
 * pair to its readers; which of the two governs is for them, or for whoever owns the documents,
 * to say.
 *
 * A concept page is looked at when it is written (compile/write/task.ts), so that the patrol that
 * follows finds nothing new to ask about; the patrol (patrol.ts) looks at pages written before
 * this was done, or while the budget was closed. A revision that cites the very passages an
 * earlier revision of its page was checked on takes that check over without asking again.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { currentPause } from '../pause.ts';
import { budgetState } from '../tasks/schedule.ts';

const Conflicts = z.object({
  conflicts: z
    .array(
      z.object({
        topic: z.string().max(60),
        a: z.object({ s: z.number().int(), quote: z.string().max(200) }),
        b: z.object({ s: z.number().int(), quote: z.string().max(200) }),
      }),
    )
    .max(8)
    .catch([]),
});

const squashed = (t: string) => t.replace(/\s+/g, '');

type Item = { topic: string; a: { segment_id: string; quote: string }; b: { segment_id: string; quote: string } };

/** Whether pages may be checked now: the check is on, a model is set, the budget is open to all work, nothing is paused. */
export async function mayCheckConflicts(): Promise<boolean> {
  if (config.patrolConflicts <= 0 || !config.llm.model) return false;
  return (await budgetState()).open === 'all' && !(await currentPause());
}

/** Check one revision and record what was found. Returns the number of disagreements recorded. */
export async function checkConflicts(revisionId: string, title: string, taskId: string): Promise<number> {
  const segs = await sql<{ id: string; document_id: string; title: string; label: string; text: string }[]>`
    select s.id, s.document_id, d.title, s.label, s.text
    from citations c join segments s on s.id = c.segment_id join documents d on d.id = s.document_id
    where c.revision_id = ${revisionId} and s.kind <> 'figure'
    order by c.uses desc, s.id limit 16`;
  const checked = segs.map((s) => s.id).sort();
  // The same passages were looked at for an earlier revision of this page: what was found then holds.
  const [earlier] = await sql<{ items: Item[] }[]>`
    select p.meta->'conflicts'->'items' as items
    from revisions r join revisions p on p.article_id = r.article_id and p.seq < r.seq
    where r.id = ${revisionId} and p.meta->'conflicts'->'segments' = ${sql.json(checked as never)}
    order by p.seq desc limit 1`;
  let items: Item[] = earlier?.items ?? [];
  if (!earlier && new Set(segs.map((s) => s.document_id)).size >= 2) {
    const res = await chatJson(
      {
        purpose: 'patrol.conflicts',
        taskId,
        maxTokens: 1200,
        temperature: 0,
        system: prompts.conflict.system,
        user: prompts.conflict.user(
          title,
          segs.map((s, i) => prompts.conflict.passage(i + 1, s.title, s.label, s.text.slice(0, 1400))).join('\n\n'),
        ),
      },
      Conflicts,
    );
    for (const c of res.conflicts) {
      const a = segs[c.a.s - 1];
      const b = segs[c.b.s - 1];
      if (!a || !b || a.document_id === b.document_id) continue;
      const qa = c.a.quote.trim();
      const qb = c.b.quote.trim();
      if (
        qa.length < 4 ||
        qb.length < 4 ||
        !squashed(a.text).includes(squashed(qa)) ||
        !squashed(b.text).includes(squashed(qb))
      )
        continue;
      if (squashed(qa) === squashed(qb)) continue;
      items.push({ topic: c.topic.trim(), a: { segment_id: a.id, quote: qa }, b: { segment_id: b.id, quote: qb } });
    }
    items = items.slice(0, 5);
  }
  await sql`update revisions set meta = meta || ${sql.json({ conflicts: { checked_at: new Date().toISOString(), segments: checked, items } } as never)} where id = ${revisionId}`;
  return items.length;
}

/** The current revisions of a concept's pages that draw on two documents or more and have not been checked. */
export async function uncheckedRevisions(topicId: string): Promise<Array<{ revision_id: string; title: string }>> {
  return sql<{ revision_id: string; title: string }[]>`
    select r.id as revision_id, a.title
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    where t.id = ${topicId} and t.kind = 'concept' and a.status = 'published' and cardinality(r.evidence_document_ids) >= 2 and not (r.meta ? 'conflicts')`;
}
