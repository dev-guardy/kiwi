/**
 * A title that is text of the document. A cutting of a newspaper opens with the words under its picture, and the model
 * that reads a source (profile.ts) gave them as the title it gives itself: two sentences and "[Photo: …]" stood for it on
 * every list, where the headline of the article is not in the cutting at all.
 *
 * Asked only of one that holds one whole sentence after another, which few titles do, and by itself: what the words are in
 * the document, and what it is about. A headline of two sentences stays ("The pump stopped. We found out why.").
 */
import { z } from 'zod';
import { sentencesOf } from '../compile/markup.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { titleShaped } from './cover.ts';
import { plainlyDescribed } from './profile-check.ts';

const Kind = z.object({ is: z.string().catch('').default('') });
const Name = z.object({ name: z.string().nullable().catch('').default('') });
/** So much of the opening tells what its first words are and what it is about. */
const LOOKED_AT = 3000;
/** The longest name asked for, with some room over it. */
const NAME_MOST = 80;
/** Letters that make a sentence of what ends in a stop: "No. 12. Mooring" has none. */
const SENTENCE_LEAST = 12;

/** Whether a title holds one whole sentence after another. Pure. */
export function runsOn(title: string): boolean {
  const parts = sentencesOf(title);
  const whole = parts.filter(
    (s) => /[.!?。！？…]["'”’」』)]*$/.test(s) && (s.match(/\p{L}/gu)?.length ?? 0) >= SENTENCE_LEAST,
  );
  return parts.length > 1 && whole.length > 0;
}

/** What to call a document whose title is text of it. Undefined where the title is its headline, or nobody can tell. */
export async function calledInstead(
  title: string,
  segments: ReadonlyArray<{ text: string }>,
  o: { purpose: string; taskId?: string | number | undefined },
): Promise<string | undefined> {
  const opening = segments
    .map((s) => s.text)
    .join('\n\n')
    .slice(0, LOOKED_AT);
  const p = prompts.profile.runOn;
  const ask = <T>(user: string, schema: z.ZodType<T>) =>
    chatJson({ purpose: o.purpose, taskId: o.taskId, maxTokens: 300, temperature: 0, system: p.system, user }, schema);
  try {
    // Twice, and both times none of its headline: a headline of two sentences is taken for text now and then.
    for (let i = 0; i < 2; i++)
      if (!/caption|text/i.test((await ask(p.user(title, opening), Kind)).is)) return undefined;
    // Asked without the words: shown them, the model gives a part of them again.
    const rest = opening.replace(title, '').trim();
    const said = (await ask(p.name(rest || opening), Name)).name?.trim() ?? '';
    const name = plainlyDescribed(said, [opening]);
    return name && titleShaped(name, NAME_MOST) && !runsOn(name) ? name : undefined;
  } catch (e) {
    log.warn('whether a title is one was not told', { error: errorMessage(e).slice(0, 200) });
    return undefined;
  }
}
