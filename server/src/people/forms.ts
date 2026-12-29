/**
 * Other forms of given names: Bill of William, Kate of Katherine, Sasha of Aleksandr (people/names.ts).
 *
 * Lists of nicknames there are, but each is of one language and mostly of one country. A model has read names of all of
 * them, so it is asked, once for each name a source brings, what a person of that name goes by; the answer is kept for good.
 * It is knowledge of names and of nobody: that two entries are one person takes what the sources say of them.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Forms, folded, givenNames } from './names.ts';

const PURPOSE = 'ingest.people';
/** Names put to the model at once, and in one round. */
const BATCH = 60;
const ROUND = 600;
const REPLY_TOKENS = 4000;
const FORMS_MOST = 12;

const Reply = z.object({
  names: z.array(z.object({ name: z.string(), forms: z.array(z.string()).catch([]) })).catch([]),
});

export async function formsKnown(): Promise<Forms> {
  const rows = await sql<{ name: string; forms: string[] }[]>`
    select name, forms from people_name_forms where forms <> '{}'`;
  return new Map(rows.map((r) => [r.name, r.forms]));
}

/** Asks for the forms of names that were not asked about before. What fails is asked for again with the next source. */
export async function learnForms(written: Iterable<string>, taskId?: string): Promise<number> {
  const given = givenNames(written);
  if (!given.length || !config.llm.baseUrl || !config.llm.model) return 0;
  const had = new Set(
    (await sql<{ name: string }[]>`select name from people_name_forms where name = any(${given})`).map((r) => r.name),
  );
  const ask = given.filter((g) => !had.has(g)).slice(0, ROUND);
  const t = prompts.people.forms;
  let learned = 0;
  for (let i = 0; i < ask.length; i += BATCH) {
    const batch = ask.slice(i, i + BATCH);
    try {
      const reply = await chatJson(
        {
          purpose: PURPOSE,
          system: t.system,
          user: t.user(batch),
          maxTokens: REPLY_TOKENS,
          temperature: 0,
          taskId,
        },
        Reply,
      );
      const told = new Map(reply.names.map((n) => [folded(n.name), n.forms.map(folded)]));
      const rows = batch.flatMap((name) => {
        const forms = told.get(name);
        return forms
          ? [{ name, forms: [...new Set(forms)].filter((f) => f.length > 1 && f !== name).slice(0, FORMS_MOST) }]
          : [];
      });
      if (rows.length) await sql`insert into people_name_forms ${sql(rows)} on conflict (name) do nothing`;
      learned += rows.length;
    } catch (e) {
      log.warn('the forms of given names could not be asked for', { names: batch.length, error: errorMessage(e) });
      return learned;
    }
  }
  return learned;
}
