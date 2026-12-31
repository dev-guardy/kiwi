/**
 * A heading that asks is answered under it. The writer sets its headings before it knows what each section will come
 * to, and the checks take lines out afterwards: "Can the promotion be taken back?" stood over the rule on whom the
 * paragraph applies to, and one question in seven over the sections of a wiki's posts was left as open as it was asked.
 *
 * What the section says is right and stays; it is the heading that gives way. The model copies the words that answer it
 * before it says whether any do, is asked twice, and then names what the section does tell: with a question where the
 * post is a row of questions, which is held to the section as the first one was, and with a phrase everywhere else.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { aside } from '../util/code.ts';
import { mapLimit } from '../util/concurrency.ts';
import { withoutDashes } from '../util/dashes.ts';
import { errorMessage, log } from '../util/log.ts';

const LANES = 6;
/** How often a heading is asked for before the first one stays. */
const TIMES = 3;
/** The most letters of a heading. */
const MOST = 60;
/** How much of a section is read. */
const READ = 3000;

const ASKS = /[?？]\s*$/;
/** A heading is read by itself in the list of a post's headings: one that points back names nothing there. */
const POINTS = /^(?:[이그저]\s|(?:이것|그것|this|that|these|those|it|they)(?![a-z]))/i;
const Judged = z.object({ is: z.string().catch('').default('') });
const Named = z.object({ heading: z.string().catch('').default('') });

/** The headings of a text that ask something, by the number of their part, and what stands under each. Pure. */
export function askedIn(parts: readonly string[]): Array<{ at: number; mark: string; heading: string; under: string }> {
  return parts.flatMap((part, at) => {
    const [first = '', ...rest] = part.split('\n');
    const m = /^(#{2,4}\s+)(.*\S)\s*$/.exec(first);
    const under = rest.join('\n').trim();
    return m && ASKS.test(m[2]!) && under ? [{ at, mark: m[1]!, heading: m[2]!, under }] : [];
  });
}

/** A post whose every heading that asks stands over its answer. A call that fails leaves it as it was. */
export async function headingsAnswered(
  text: string,
  o: { title: string; questions: boolean; taskId: string },
): Promise<string> {
  const code = aside(text);
  const parts = code.text.split(/\n(?=#{2,4}\s)/);
  const p = prompts.social.sections;
  const taken = new Set(
    parts.map((x) =>
      x
        .split('\n', 1)[0]!
        .replace(/^#+\s+/, '')
        .trim(),
    ),
  );
  const ask = <T>(system: string, user: string, temperature: number, schema: z.ZodType<T>) =>
    chatJson({ purpose: 'social.sections', taskId: o.taskId, maxTokens: 700, temperature, system, user }, schema);
  const beside = async (heading: string, under: string, temperature: number) =>
    /beside/i.test((await ask(p.answered, p.under(heading, under), temperature, Judged)).is);
  try {
    const anew = await mapLimit(askedIn(parts), LANES, async ({ at, mark, heading, under }) => {
      // A picture or a table shown whole is not in the words that are read, and may be the answer.
      if (under.includes('{{')) return;
      const said = code
        .back(under)
        .replace(/\[@[a-z0-9_]+\]/g, '')
        .slice(0, READ);
      if (!(await beside(heading, said, 0)) || !(await beside(heading, said, 0.5))) return;
      for (let i = 0; i < TIMES; i++) {
        const reply = await ask(p.headed(o.questions), p.tells(o.title, said), 0.2 + i * 0.3, Named);
        const next = withoutDashes(reply.heading.replace(/^#+\s*/, '').trim()).replace(/(?<![.])[.。]$/, '');
        if (
          next.length < 2 ||
          next.length > MOST ||
          taken.has(next) ||
          POINTS.test(next) ||
          ASKS.test(next) !== o.questions
        )
          continue;
        if (o.questions && (await beside(next, said, 0))) continue;
        taken.add(next);
        return { at, line: `${mark}${next}` };
      }
      return;
    });
    for (const a of anew) if (a) parts[a.at] = [a.line, ...parts[a.at]!.split('\n').slice(1)].join('\n');
  } catch (e) {
    log.warn('the headings of a post not held to its sections', { error: errorMessage(e) });
    return text;
  }
  return code.back(parts.join('\n'));
}
