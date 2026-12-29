/**
 * The same question in the words its answer may stand in, asked for once the sources that were found do not answer it.
 *
 * People ask in the words they have: "the paper on glass that salt eats" where the list of references says "chloride
 * corrosion of marine glazing", "how late may I come in" where the rule says "flexible working hours". The
 * vectors bring most of such pairs together, and the rest came back as "there is nothing about this" with the passage in
 * the wiki. The model that has just found nothing knows what it was shown, and says what else to look for.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { withinTime } from '../util/within-time.ts';
import { askOf } from './asked.ts';

/** As many other ways to ask as are searched. */
const WAYS = 2;
/** The names of the sources found are shown to the model, this many of them: what they are written in says what to ask in. */
const TITLES = 8;
/** Longer than this and whoever asked is better served by the word that there is nothing. */
const WAITED_MS = 6000;

const Reply = z.object({ searches: z.array(z.string()).max(6) });

/**
 * Other searches for what `question` asks, or none where the model has none to offer or does not say in time. `written`:
 * what the sources are written in, by name: asked in another language, it is looked for in theirs.
 */
export async function otherWords(
  question: string,
  searched: string[],
  titles: string[],
  written: string[] = [],
): Promise<string[]> {
  try {
    const reply = await withinTime(
      chatJson(
        {
          purpose: 'search.plan',
          system: prompts.elsewhere.system,
          user: prompts.elsewhere.user(question, [...new Set(titles)].slice(0, TITLES), written),
          maxTokens: 200,
          temperature: 0.2,
        },
        Reply,
      ),
      WAITED_MS,
    );
    const known = new Set([question, ...searched].map(normForHash));
    return (reply?.searches ?? [])
      .map((s) => askOf(s))
      .filter((s) => {
        const key = normForHash(s);
        if (!key || known.has(key)) return false;
        known.add(key);
        return true;
      })
      .slice(0, WAYS);
  } catch (e) {
    log.debug('no other words for a question', { error: errorMessage(e) });
    return [];
  }
}
