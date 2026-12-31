/**
 * Whose papers an answer or a post may rest on. A search for "who pays for the valve" finds the lease that says who pays
 * for repairs, and the lease is of other people in another town: every sentence written from it stands in a passage, and
 * all of it is wrong here. A law, a manual or a study holds for whoever reads it; a contract, minutes, a letter or a
 * household's accounts hold for their own parties.
 *
 * So a document is first asked for whom it holds, by itself: asked together with a question, a small model calls a law
 * "of others" whenever the question names another body than the law's. Where what is written about came from such a paper,
 * the others are held to it by the names of their parties alone: shown the text of two papers, the model gives the one
 * the parties of the other. Everything is asked twice before anything is left out. Beside a question on what a law says,
 * one contract is an example, and nothing is asked.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { profileLine, profilesOf } from '../ingest/profile.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import type { Shown } from './material.ts';

/** How many documents are asked about at once. */
const LANES = 4;
/** The beginning of a document says whose it is: its first passages, and how much of each. */
const PASSAGES = 3;
const PASSAGE_CHARS = 500;
/** How much of what is written about says what it is. */
const MATTER_CHARS = 400;

const Reply = z.object({
  of: z
    .union([z.string(), z.array(z.string()).transform((a) => a.join(', '))])
    .catch('')
    .default(''),
  is: z.string().catch('').default(''),
});

interface Row {
  id: string;
  version: string;
  title: string;
  /** Whether it was asked for whom it holds, and whose affairs it is of where it holds for them alone. */
  asked: boolean;
  whose: string | null;
}

/** What a text is about: its question or title, and the documents it came from. */
export interface Matter {
  text: string;
  from: readonly string[];
}

/** The reply to a question put twice, where `word` was chosen both times; undefined where it was not. */
async function twice(system: string, user: string, word: string, taskId: string) {
  let last: z.infer<typeof Reply> | undefined;
  for (const temperature of [0, 0.4]) {
    last = await chatJson({ purpose: 'social.whose', taskId, maxTokens: 500, temperature, system, user }, Reply);
    if (last.is.trim().toLowerCase() !== word) return undefined;
  }
  return last;
}

/** Whose affairs a paper is of, where it holds for them alone ('' where it does not say); null where for anybody. */
async function partiesOf(row: Row, taskId: string): Promise<string | null> {
  if (row.asked) return row.whose;
  const p = prompts.social.whose;
  const [head] = await sql<{ texts: string[] }[]>`
    select array(select g.text from version_segments vs join segments g on g.id = vs.segment_id
                 where vs.version_id = ${row.version} order by vs.ordinal limit ${PASSAGES}) as texts`;
  const known = (await profilesOf([row.id])).get(row.id);
  const beginning = (head?.texts ?? []).map((t) => truncate(t, PASSAGE_CHARS)).join('\n…\n');
  const text = [known ? profileLine(known) : '', beginning].filter(Boolean).join('\n');
  const own = await twice(p.reach, p.paper(row.title, text), 'own', taskId);
  const whose = own ? own.of.trim() : null;
  // Kept with the profile: a document read again is asked again.
  await sql`update document_profiles set profile = profile || ${sql.json({ whose })} where version_id = ${row.version}`;
  return whose;
}

/** Those of these documents that hold for their own parties alone, with the names of these. */
async function ownPapers(ids: readonly string[], taskId: string): Promise<Array<Row & { of: string }>> {
  if (!ids.length) return [];
  // One without a profile is not asked about: nothing is known of it yet.
  const rows = await sql<Row[]>`
    select d.id, p.version_id as version, d.title, p.profile ? 'whose' as asked, p.profile->>'whose' as whose
    from documents d join document_profiles p on p.version_id = d.current_version_id where d.id = any(${[...ids]})`;
  const read = await mapLimit(rows, LANES, async (row) => {
    const of = await partiesOf(row, taskId).catch((e) => {
      log.warn('social: a paper not told whose', { document: row.id, error: errorMessage(e) });
      return null;
    });
    return of === null ? undefined : { ...row, of };
  });
  return read.filter((r) => r !== undefined);
}

/**
 * Of these documents, those that settle or record the affairs of other people than the matter is about. One the matter
 * came from is never among them, nor one that does not say whose it is. None where the matter is of nobody's own.
 */
export async function papersOfOthers(matter: Matter, ids: readonly string[], taskId: string): Promise<Set<string>> {
  const asked = [...new Set(ids)].filter((id) => !matter.from.includes(id));
  if (!asked.length) return new Set();
  const sources = await ownPapers(matter.from, taskId);
  if (!sources.length) return new Set();
  const p = prompts.social.whose;
  const a = {
    title: sources.map((s) => s.title).join(' / '),
    of: sources
      .map((s) => s.of)
      .filter(Boolean)
      .join(' / '),
  };
  const judged = await mapLimit(await ownPapers(asked, taskId), LANES, async (b) => {
    if (!b.of) return undefined;
    const others = await twice(p.tied, p.pair(truncate(matter.text, MATTER_CHARS), a, b), 'others', taskId).catch(
      (e) => {
        log.warn('social: a paper not held to the matter', { document: b.id, error: errorMessage(e) });
        return undefined;
      },
    );
    return others && b;
  });
  const others = judged.filter((b) => b !== undefined);
  if (others.length) log.info("social: other people's papers left out", { titles: others.map((o) => o.title) });
  return new Set(others.map((o) => o.id));
}

/** What a writer is shown, without the papers of people the matter is not about. */
export async function withoutOthersPapers(shown: Shown, matter: Matter, taskId: string): Promise<Shown> {
  const others = await papersOfOthers(matter, [...shown.docs.keys()], taskId);
  if (!others.size) return shown;
  return {
    ev: shown.ev.filter((e) => !others.has(e.document_id)),
    docs: new Map([...shown.docs].filter(([id]) => !others.has(id))),
  };
}
