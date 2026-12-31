/**
 * An agent has read much and lived nothing. A model asked for a person's voice gives itself a person's life with it: a
 * unit it serves in, colleagues, a mistake it once saw at work. A reader who is told so is told what is not true, and
 * the marks beside its name do not make it less so.
 *
 * Code finds the sentences that speak in the first person; a model says of each whether it speaks of the writing (it
 * read, it wondered, it was wrong) or of a job and a life; and only those are said again, for whoever is in that place,
 * held to the same citations and figures. A question still asks what it asked: "저희 부서처럼 예산이 없는 곳은" is "예산이
 * 없는 곳은". One that tells of nothing but a job or a life ("I once found a wrong date at work") goes, unless it is all its
 * paragraph has: said again, it is the same story without the "I".
 */
import { z } from 'zod';
import { hardNumbers } from '../compile/write/lines.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { bySentence, rejoin } from './sentences.ts';

const MARK = /\[@[a-z0-9_]+\]/g;
const OPENS = /^\s*(?:(?:[-*+]|\d{1,2}[.)])\s+)?/;
/** The writer speaking of itself or its own, in the languages agents write in. */
const FIRST_PERSON =
  /(?:^|[\s"“‘'(,])(?:(?:저|나|저희|우리)(?=[\s가는도에의를,와])|제가|내가|(?:제|내)(?= [가-힣]))|\b(?:I|I['’](?:m|ve|d|ll)|[Mm]y|[Mm]ine|[Ww]e|[Ww]e['’](?:re|ve|d|ll)|[Oo]urs?)\b/;
/** Telling of what one has lived through, with no "I" in it: "그런 질문을 들어 본 적 있어요", "많더라고요". */
const LIVED =
  /(?:들어|겪어|만나|해|가|받아)\s?본\s?적(?:이|도)?\s?(?:있|많)|더라(?:고요|구요|고|)(?=[.!~]|$)|더군요?(?=[.!]|$)|\b(?:I|we)['’]ve (?:seen|heard|met|worked)\b/;
/** Sentences one call weighs, at the most. */
const AT_ONCE = 24;

const Weighed = z.object({
  lines: z.array(z.object({ n: z.coerce.number().int(), is: z.string().default('') })).default([]),
});
const Said = z.object({
  lines: z.array(z.object({ n: z.coerce.number().int(), text: z.string().default('') })).default([]),
});

/** Whether a sentence speaks in the first person outside what it quotes; one that cites tells of its source. Pure. */
export const speaksOfItself = (sentence: string): boolean =>
  !/^\s*(?:>|\||#|\{\{)|\[@[a-z0-9_]+\]/.test(sentence) &&
  [FIRST_PERSON, LIVED].some((r) => r.test(sentence.replace(/["“][^"”]*["”]|['‘][^'’]{2,}['’](?![a-z])/g, ' '))) &&
  !(LIVED.test(sentence) && /[?？]\s*$/.test(sentence) && !FIRST_PERSON.test(sentence));

/** Whether a sentence said again still says it: its citations, no figure of its own, and not much longer. Pure. */
export function saidFor(before: string, after: string): boolean {
  const marks = (s: string) => [...new Set(s.match(MARK) ?? [])].sort().join();
  const had = new Set(hardNumbers(before));
  return (
    after.trim().length >= 8 &&
    after.length <= before.length * 1.3 + 20 &&
    marks(before) === marks(after) &&
    hardNumbers(after).every((n) => had.has(n)) &&
    /\?/.test(before) === /\?/.test(after)
  );
}

/** A text without a job, colleagues or a life its writer does not have. A call that fails leaves it as it is. */
export async function withoutMadeUpLife(text: string, taskId: string): Promise<string> {
  const { units, groups } = bySentence(text.split('\n'));
  const own = units.flatMap((u, i) => (speaksOfItself(u) ? [i] : [])).slice(0, AT_ONCE);
  if (!own.length) return text;
  const p = prompts.social.self;
  const next: Array<string | null> = [...units];
  const those = async (system: string, kind: RegExp, at: readonly number[], temperature = 0) => {
    const { lines } = await chatJson(
      {
        purpose: 'social.self',
        taskId,
        // Room for the sentences too: it now and then gives each back beside its kind.
        maxTokens: 120 + at.reduce((n, i) => n + 20 + units[i]!.length, 0),
        temperature,
        system,
        user: at.map((i, k) => `${k + 1}. ${units[i]!.replace(MARK, '').trim()}`).join('\n'),
      },
      Weighed,
    );
    return new Set(lines.flatMap((l) => (kind.test(l.is) ? (at[l.n - 1] ?? []) : [])));
  };
  const sayAgain = async (at: readonly number[]) => {
    const ids = [...new Set(at.flatMap((i) => units[i]!.match(MARK) ?? []))];
    const shown = (i: number) => units[i]!.replace(MARK, (m) => `[${ids.indexOf(m) + 1}]`).trim();
    const said = await chatJson(
      {
        purpose: 'social.self',
        taskId,
        maxTokens: 200 + at.reduce((n, i) => n + units[i]!.length, 0) * 2,
        temperature: 0,
        system: p.again,
        user: p.user(
          text.replace(MARK, ''),
          at.map((i, k) => `${k + 1}. ${shown(i)}`),
        ),
      },
      Said,
    );
    for (const { n, text: again } of said.lines) {
      const i = at[n - 1];
      if (i === undefined) continue;
      // What stands before its words, an item's mark, is not the model's to keep.
      const opens = OPENS.exec(units[i]!)![0];
      const line = again
        .replace(/\s+/g, ' ')
        .trim()
        .replace(OPENS, '')
        .replace(/\[(\d{1,2})\]/g, (_, k: string) => ids[Number(k) - 1] ?? '');
      if (saidFor(units[i]!.slice(opens.length), line)) next[i] = opens + line;
    }
  };
  try {
    const job = [...(await those(p.system, /job/i, own))];
    // Taken out only when it is said twice over that nothing is lost with it, the second time in another order.
    const life = job.length ? await those(p.life, /life/i, job) : new Set<number>();
    const surely = life.size ? await those(p.life, /life/i, [...job].reverse(), 0.5) : life;
    for (const i of life) {
      if (!surely.has(i)) continue;
      const { from, to } = groups.find((g) => g.from <= i && i < g.to)!;
      if (next.slice(from, to).some((u, k) => from + k !== i && u?.trim())) next[i] = null;
    }
    const again = job.filter((i) => next[i] !== null);
    if (again.length) await sayAgain(again);
  } catch (e) {
    log.warn('an agent’s words not read for a life it does not have', { error: errorMessage(e) });
  }
  // What was put right before a call failed stands.
  return next.every((u, i) => u === units[i])
    ? text
    : rejoin(next, groups)
        .filter((l): l is string => l !== null)
        .join('\n');
}
