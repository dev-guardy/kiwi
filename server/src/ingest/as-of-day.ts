/**
 * Whether the day a document's figures are said to be of is one of theirs. A document prints more dates than the one it
 * was issued on, and the model that reads it (profile.ts) puts one left over where there is room for one: a court's ruling
 * was shown on every one of its pages as of the day the case had been argued, five months before it was decided.
 *
 * Asked only where a document has a day of issue and another it is as of, which few have, and by itself: what the day is
 * there, after the words it stands in. One on which something took place is no day the document is as of.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import type { StoredProfile } from './profile-check.ts';

const Reply = z.object({ words: z.string().nullable().catch('').default(''), is: z.string().catch('').default('') });
/** So much of a passage tells what its dates are. */
const LOOKED_AT = 4000;

/** Whether the day a profile gives as its figures' is that of something that took place. False where it cannot be told. */
export async function asOfAnEvent(
  dates: StoredProfile['dates'],
  segments: ReadonlyArray<{ ordinal: number; text: string }>,
  o: { purpose: string; taskId?: string | number | undefined },
): Promise<boolean> {
  const day = dates.as_of?.value;
  if (!day || !dates.issued || day === dates.issued.value) return false;
  const passages = segments.filter((s) => dates.as_of!.segments.includes(s.ordinal));
  if (!passages.length) return false;
  const p = prompts.profile.day;
  try {
    const reply = await chatJson(
      {
        purpose: o.purpose,
        taskId: o.taskId,
        maxTokens: 300,
        temperature: 0,
        system: p.system,
        user: p.user(day, passages.map((s) => s.text.slice(0, LOOKED_AT)).join('\n\n')),
      },
      Reply,
    );
    return !!reply.words?.trim() && /event/i.test(reply.is);
  } catch (e) {
    log.warn('what a day is in a document was not told', { error: errorMessage(e).slice(0, 200) });
    return false;
  }
}
