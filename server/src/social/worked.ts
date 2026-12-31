/**
 * An example a writer works out for the reader: "A request made on a Friday is counted from the Monday after." The
 * passage gives the rule, not the example, so the verifier finds the rule there and passes the sentence, and a rule
 * that counts the first day was explained by one that leaves it out.
 *
 * Each such sentence is worked out again from the words of its passage before its own answer is weighed. Asked only
 * whether the example is right, a small model says yes; made to set out the days one by one, it never found a right one
 * wrong, and passed the wrong count of days in 2 workings of 16. So it is worked out up to four times, and goes where
 * two of them come to something else than it says.
 */
import { z } from 'zod';
import { citedIds } from '../compile/markup.ts';
import type { Ev } from '../compile/write/types.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { MARKER } from './sentences.ts';

const EXAMPLE =
  /(?:^|[\s,(])(?:예를 들(?:어|면|자면)|예컨대|가령|이를테면|for (?:example|instance)|say,|suppose|imagine)(?=[\s,])/i;
/** What a rule can be worked out on: a figure, a day of the week, a count of days said in words. */
const WORKABLE =
  /\d|[월화수목금토일]요일|하루|이틀|사흘|나흘|열흘|보름|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|thirty) (?:days?|weeks?|months?|years?)\b/i;
/** Examples of one text worked out, at the most, and how much of a rule's passage is read for one. */
const MOST = 8;
const PASSAGE_CHARS = 6000;
const WORKINGS = [0, 0.4, 0.4, 0.4];
/** Workings that come to something else than an example says, for it to go. */
const DIFFER = 2;

const bare = (s: string) =>
  s
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(MARKER, '')
    .replace(/\*\*/g, '')
    .trim();

/** Whether a sentence gives an example with something in it to work out. Pure. */
export const givesExample = (sentence: string): boolean => {
  const s = bare(sentence);
  return !/^(?:#|>|\||\{\{)/.test(s) && EXAMPLE.test(s) && WORKABLE.test(s);
};

/** The passages an example rests on: those it cites, or the ones cited last before it under its heading. Pure. */
export function ruleOf(units: ReadonlyArray<string | null>, at: number): string[] {
  for (let i = at; i >= 0; i--) {
    const u = units[i];
    if (!u) continue;
    if (/^#{1,6}\s/.test(u)) return [];
    const ids = citedIds(u);
    if (ids.length) return ids;
  }
  return [];
}

const Worked = z.object({ worked: z.string().default(''), says: z.string().default(''), is: z.string().default('') });

/** The sentences of a text without the examples that come to something else than their rule does. A failed call takes none. */
export async function workedRight(
  units: ReadonlyArray<string | null>,
  ev: readonly Ev[],
  taskId: string,
): Promise<Array<string | null>> {
  const next = [...units];
  const texts = new Map(ev.map((e) => [e.id, e.text]));
  const at = units
    .flatMap((u, i) =>
      u && givesExample(u) ? [{ i, rule: ruleOf(units, i).flatMap((id) => texts.get(id) ?? []) }] : [],
    )
    .filter((x) => x.rule.length)
    .slice(0, MOST);
  const { system, user } = prompts.social.worked;
  await mapLimit(at, 4, async ({ i, rule }) => {
    const before = units.slice(Math.max(0, i - 2), i).flatMap((u) => (u && !/^#/.test(u) ? [bare(u)] : []));
    const ask = user(
      rule.map((t) => truncate(t, PASSAGE_CHARS)),
      bare(units[i]!),
      before.join(' '),
    );
    try {
      let differ = 0;
      for (const [k, temperature] of WORKINGS.entries()) {
        // Too few are left for it to go.
        if (differ + WORKINGS.length - k < DIFFER) return;
        const reply = await chatJson(
          { purpose: 'social.borne', taskId, maxTokens: 1200, temperature, system, user: ask },
          Worked,
        );
        if (/differs/i.test(reply.is) && reply.worked.trim() && reply.says.trim()) differ++;
        if (differ === DIFFER) {
          next[i] = null;
          return;
        }
      }
    } catch (e) {
      log.warn('an example not worked out', { error: errorMessage(e) });
    }
  });
  return next;
}
