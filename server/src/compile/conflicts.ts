/**
 * Where two documents say different things about the same matter, a page written from both
 * can only repeat both. This looks for such places in a page drawn from several documents and
 * records them with its revision (meta.conflicts): the two clauses, each quoted to the letter. A
 * finding whose quotes are not in the clauses it names is thrown away. The page then shows the
 * pair to its readers; which of the two governs is for them, or for whoever owns the documents,
 * to say.
 *
 * Found in one reading, most of them were none: of 37 shown in one wiki about 28 told that "1 grade" and "1 grade"
 * disagree, that a rule about private cars goes against one about buses, or set a definition against a sentence that
 * only has the word. So the reading is asked for every place where two documents could answer one question differently,
 * and each pair is then weighed by itself: the question both answer, the answer of each and for whom it holds, and only
 * then whether they go against each other. Asked in either order, twice, every answer must say so. Of those 28, one
 * passed; and differences nobody had been told of came up ("five or more members", "not more than five").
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

/** The way of looking. A page looked at in an older one is looked at again by the patrol. */
export const CONFLICTS_VERSION = 2;
const MOST_WEIGHED = 10;
const MOST_SHOWN = 5;
/** How much of a passage is read for places, and how much round a quote when it is weighed. */
const READ = 1400;
const BEFORE_QUOTE = 500;

const Place = z.object({
  topic: z.string(),
  a: z.object({ s: z.number().int(), quote: z.string() }),
  b: z.object({ s: z.number().int(), quote: z.string() }),
});
// One place written wrongly is no reason to lose the others.
const Conflicts = z.object({
  conflicts: z
    .array(z.unknown())
    .catch([])
    .transform((all) => all.flatMap((x) => Place.safeParse(x).data ?? [])),
});
const Weighed = z.object({ is: z.string().default('') });

const squashed = (t: string) => t.replace(/\s+/g, '');
/** What two quotes are compared by: a full stop or a bracket more is no difference. */
const letters = (t: string) => t.replace(/[^\p{L}\p{N}]+/gu, '');

type Item = { topic: string; a: { segment_id: string; quote: string }; b: { segment_id: string; quote: string } };
interface Passage {
  id: string;
  document_id: string;
  title: string;
  label: string;
  text: string;
}
interface Side {
  passage: Passage;
  quote: string;
}

/** A passage as it stands round the words quoted from it. Pure. */
export function around(text: string, quote: string): string {
  // The words may be spaced otherwise than in the passage: their beginning is looked for with any space between them.
  const start = quote
    .trim()
    .slice(0, 24)
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const at = start[0] ? Math.max(0, text.search(new RegExp(start.join('\\s*')))) : 0;
  const from = Math.max(0, at - BEFORE_QUOTE);
  return text.slice(from, from + READ);
}

/** Whether two passages answer one question so that both cannot hold: asked in either order, twice, and said every time. */
async function apart(topic: string, a: Side, b: Side, taskId: string): Promise<boolean> {
  const { system, side, user } = prompts.conflict.weigh;
  for (const [one, other, temperature] of [
    [a, b, 0],
    [b, a, 0],
    [a, b, 0.4],
    [b, a, 0.4],
  ] as const) {
    const said = [one, other].map((s, i) =>
      side(i === 0 ? 0 : 1, s.passage.title, s.passage.label, around(s.passage.text, s.quote), s.quote),
    );
    const { is } = await chatJson(
      { purpose: 'patrol.weigh', taskId, maxTokens: 500, temperature, system, user: user(topic, said) },
      Weighed,
    );
    if (is.trim() !== 'differ') return false;
  }
  return true;
}

/** Whether pages may be checked now: the check is on, a model is set, the budget is open to all work, nothing is paused. */
export async function mayCheckConflicts(): Promise<boolean> {
  if (config.patrolConflicts <= 0 || !config.llm.model) return false;
  return (await budgetState()).open === 'all' && !(await currentPause());
}

/** Check one revision and record what was found. Returns the number of disagreements recorded. */
export async function checkConflicts(revisionId: string, title: string, taskId: string): Promise<number> {
  const segs = await sql<Passage[]>`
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
      and p.meta->'conflicts'->'v' = ${sql.json(CONFLICTS_VERSION as never)}
    order by p.seq desc limit 1`;
  let items: Item[] = earlier?.items ?? [];
  if (!earlier && new Set(segs.map((s) => s.document_id)).size >= 2) {
    const res = await chatJson(
      {
        purpose: 'patrol.conflicts',
        taskId,
        maxTokens: 3000,
        temperature: 0,
        system: prompts.conflict.system,
        user: prompts.conflict.user(
          title,
          segs.map((s, i) => prompts.conflict.passage(i + 1, s.title, s.label, s.text.slice(0, READ))).join('\n\n'),
        ),
      },
      Conflicts,
    );
    const pairs: Array<{ topic: string; a: Side; b: Side }> = [];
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
      if (letters(qa) === letters(qb)) continue;
      // The same words of one passage set against the same words of the other are one place, whatever it is called.
      if (pairs.some((p) => p.a.quote === qa && p.b.quote === qb)) continue;
      pairs.push({ topic: c.topic.trim().slice(0, 80), a: { passage: a, quote: qa }, b: { passage: b, quote: qb } });
    }
    const weighed = await Promise.all(
      pairs.slice(0, MOST_WEIGHED).map(async (p) => ((await apart(p.topic, p.a, p.b, taskId)) ? [p] : [])),
    );
    items = weighed
      .flat()
      .slice(0, MOST_SHOWN)
      .map((p) => ({
        topic: p.topic,
        a: { segment_id: p.a.passage.id, quote: p.a.quote },
        b: { segment_id: p.b.passage.id, quote: p.b.quote },
      }));
  }
  await sql`update revisions set meta = meta || ${sql.json({ conflicts: { v: CONFLICTS_VERSION, checked_at: new Date().toISOString(), segments: checked, items } } as never)} where id = ${revisionId}`;
  return items.length;
}

/** The current revisions of a concept's pages that draw on two documents or more and have not been checked. */
export async function uncheckedRevisions(topicId: string): Promise<Array<{ revision_id: string; title: string }>> {
  return sql<{ revision_id: string; title: string }[]>`
    select r.id as revision_id, a.title
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    where t.id = ${topicId} and t.kind = 'concept' and a.status = 'published' and cardinality(r.evidence_document_ids) >= 2
      and coalesce((r.meta->'conflicts'->>'v')::int, 0) < ${CONFLICTS_VERSION}`;
}
