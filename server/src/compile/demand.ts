/**
 * Whether words readers keep searching for are the subject of a page, and which passages belong on it.
 *
 * A term searched often enough that no page is named after becomes a concept (patrol.ts, demand). Counting the
 * documents that write it is not enough to say so. "Article 27" stands in every rule book and is another article in
 * each; "inspection" is done to records, to cars and to complaints. Pages were made of both, a list of what happens
 * to be numbered 27, and links from other pages led there. So the places where the sources use the words are shown to
 * a model, which says what they stand for and then whether that is one thing. It is asked twice, and only two answers
 * that agree make a page.
 *
 * What it said they stand for is the concept's description, which a concept from the planner has from the start: the
 * model that matches concepts, the one that admits mentions and the writer all go by it.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { truncate } from '../util/text.ts';
import { around, conceptLine, saysOf } from './mention-gate.ts';

/** A place where a source uses the words. */
export interface Use {
  segmentId: string;
  documentId: string;
}

const Answer = z.object({ what: z.string().default(''), is: z.string().default('') });

/** Places shown, one from each source as far as there are, and how much of each. */
const PLACES = 10;
const SHOWN = 260;
/** The second time the question is put a little differently to the model: an answer that holds is given again. */
const TIMES = [0, 0.5];
const AT_ONCE = 6;

/** The first use of every source, then the second of every source, and so on. */
export function inTurn(uses: readonly Use[]): Use[] {
  const seen = new Map<string, number>();
  return uses
    .map((u, i) => {
      const turn = seen.get(u.documentId) ?? 0;
      seen.set(u.documentId, turn + 1);
      return { u, i, turn };
    })
    .sort((a, b) => a.turn - b.turn || a.i - b.i)
    .map((x) => x.u);
}

/**
 * What the words stand for and the places that say something of it, or null when they are not one subject.
 * Throws when the model cannot be asked: nothing is decided then.
 */
export async function subjectAsked(
  term: string,
  uses: readonly Use[],
  taskId?: string | number,
): Promise<{ what: string; uses: Use[] } | null> {
  const rows = new Map(
    (
      await sql<{ id: string; text: string; label: string; title: string }[]>`
        select s.id, s.text, s.label, d.title from segments s join documents d on d.id = s.document_id
        where s.id = any(${uses.map((u) => u.segmentId)})`
    ).map((r) => [r.id, r]),
  );
  const place = (u: Use, shown?: number) => {
    const r = rows.get(u.segmentId);
    return {
      document: [r?.title ?? '', r?.label ?? ''].filter(Boolean).join(' › '),
      passage: around(r?.text ?? '', [term], shown),
    };
  };
  const user = prompts.asked.user(
    term,
    inTurn(uses)
      .slice(0, PLACES)
      .map((u) => place(u, SHOWN)),
  );
  const said = await mapLimit(TIMES, TIMES.length, (temperature) =>
    chatJson(
      { purpose: 'compile.mention', taskId, system: prompts.asked.system, maxTokens: 300, temperature, user },
      Answer,
    ),
  );
  const what = said[0]!.what.trim();
  if (!what || said.some((s) => s.is !== 'subject')) return null;
  const concept = conceptLine(term, what);
  const kept = await mapLimit(uses, AT_ONCE, async (u) => {
    const { document, passage } = place(u);
    return (await saysOf({ concept, conceptDocs: '', passageDoc: document, passage }, taskId))?.about ? [u] : [];
  });
  return { what: truncate(what, 400), uses: kept.flat() };
}
