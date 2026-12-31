/**
 * Whether what an answer says to the question is its sources' word. The checks before this one hold a text sentence by
 * sentence (ground.ts, borne.ts), and an answer can pass them all and still guess at the one thing that was asked: every
 * fact in it stands in a passage, and "so the group's own budget pays" stands on none of them. Such an answer reads as the
 * surest of its thread, and was the one the asker chose.
 *
 * The model says what was asked, what the answer says to exactly that, and copies the words that settle it, and only
 * then what the answer is. One that guesses is asked about once more with every passage before it, not only those it
 * cites: a guess on what it cites may be told by what it left out. An answer that says the sources do not tell is a good
 * answer and stays. A post is held to its title in the same way (blog.ts), and there it is not enough: a title that asks
 * why, over a post that says no source tells why, promised something.
 */
import { z } from 'zod';
import { citedIds, localizeCitations } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';

/** 'told': a passage says it. 'follows': anybody comes to it from one. 'unsaid': it says the sources do not tell. */
export type Settled = 'told' | 'follows' | 'unsaid' | 'guess';

const Reply = z.object({
  asks: z.string().catch('').default(''),
  answer: z.string().catch('').default(''),
  words: z.string().nullable().catch('').default(''),
  is: z.string().catch('').default(''),
});
const Said = z.object({ answer: z.string().default('') });

const kindOf = (is: string): Settled | undefined =>
  (['guess', 'unsaid', 'follows', 'told'] as const).find((k) => is.toLowerCase().includes(k));

type Evidence = { ev: readonly Ev[]; docs: ReadonlyMap<string, DocInfo> };

/** What the answer to a question rests on, asked for twice where it guesses. Undefined where nothing could be told. */
export async function settled(
  question: string,
  text: string,
  shown: Evidence,
  taskId: string,
): Promise<Settled | undefined> {
  const p = prompts.social.settled;
  const cited = new Set(citedIds(text));
  const own = shown.ev.filter((e) => cited.has(e.id));
  const answer = text.replace(/\[@[a-z0-9_]+\]|\{\{[^{}]*\}\}/g, '').trim();
  if (!answer || !shown.ev.length) return undefined;
  const put = async (ev: readonly Ev[], temperature: number) => {
    // Each whole: what stands at the end of a long table is nowhere in one cut short, and the answer a guess.
    const passages = ev.map((e, i) => `${i + 1}. (${shown.docs.get(e.document_id)?.title ?? ''}) ${e.text}`);
    const reply = await chatJson(
      {
        purpose: 'social.settled',
        taskId,
        maxTokens: 900,
        temperature,
        system: p.system,
        user: p.user(question, passages, answer),
      },
      Reply,
    );
    const is = kindOf(reply.is);
    // Words were asked for before the kind: told by no words at all, it is told by nothing.
    return (is === 'told' || is === 'follows') && !reply.words?.trim() ? 'guess' : is;
  };
  try {
    // Now and then a reply runs on in blanks till it is cut off: asked again a little warmer it does not.
    const first = await put(own.length ? own : shown.ev, 0).catch(() => put(own.length ? own : shown.ev, 0.4));
    if (first !== 'guess') return first;
    return await put([...own, ...shown.ev.filter((e) => !cited.has(e.id))], 0.4);
  } catch (e) {
    log.warn('an answer not held to what was asked', { error: errorMessage(e) });
    return undefined;
  }
}

/**
 * An answer that guessed, said again as far as the sources go: what they have on the question, and that they leave it
 * open. As the model writes it, with the passages by number; the caller holds it to them. Empty where it has nothing.
 */
export async function asFarAsSourcesGo(
  question: string,
  text: string,
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  o: { voice: string; taskId: string },
): Promise<string> {
  const p = prompts.social.settled;
  const numberOf = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
  const reply = await chatJson(
    {
      purpose: 'social.settled',
      taskId: o.taskId,
      maxTokens: 1200,
      temperature: 0.2,
      system: p.again(o.voice),
      user: p.said(
        question,
        renderEvidence(shown.ev, shown.docs),
        localizeCitations(text, (id) => numberOf.get(id)),
      ),
    },
    Said,
  );
  return reply.answer.trim();
}
