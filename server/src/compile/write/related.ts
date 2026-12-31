/**
 * The sources listed at the end of a page on one subject.
 *
 * A passage taken for the page that the page then says nothing of is listed there, so that nothing taken is dropped
 * without a word. Most of such passages are unsaid for a good reason: a rule on handing over a post names "business
 * trips" once among other causes of absence, a purchasing rule cites the act the page is about. Of 36 listed in one wiki 20
 * told a reader who followed them nothing of the subject. So each is asked about by itself, in the way the mentions are
 * (compile/mention-gate.ts): what it tells of the subject, and then whether it is about it, only touches it or has the
 * name. Only what is about the subject both times stands in the list.
 *
 * A page that is amended keeps the list it had, which was once made without the question and got a second one under it.
 * All of its lines are looked at together, and there is one list.
 */
import { z } from 'zod';
import { prompts, words } from '../../content/index.ts';
import { chatJson } from '../../llm/client.ts';
import { mapLimit } from '../../util/concurrency.ts';
import { errorMessage, log } from '../../util/log.ts';
import { citedIds } from '../markup.ts';

const TIMES = [0, 0.4];
const AT_ONCE = 4;
const SHOWN = 1800;
const Answer = z.object({ is: z.string().default('') });

export interface Listed {
  /** The source's title and the place in it. */
  name: string;
  text: string;
}

const isHead = (line: string) => line.trim() === `## ${words.heading.related}`;

/** The page without its lists of related sources, the lines they held, and whatever else stood under their headings. Pure. */
export function takenApart(body: string): { body: string; listed: string[]; rest: string[] } {
  const out: string[] = [];
  const listed: string[] = [];
  const rest: string[] = [];
  let inside = false;
  for (const line of body.split('\n')) {
    if (/^#{1,2}\s/.test(line)) inside = isHead(line);
    if (!inside) out.push(line);
    else if (isHead(line)) continue;
    else if (/^- /.test(line) && citedIds(line).length === 1) listed.push(line);
    else rest.push(line);
  }
  return {
    body: out.join('\n').trim(),
    listed,
    rest: rest.join('\n').trim() ? rest.join('\n').trim().split('\n') : [],
  };
}

async function about(title: string, passage: Listed, taskId: string): Promise<boolean> {
  const { system, user } = prompts.related;
  for (const temperature of TIMES) {
    const { is } = await chatJson(
      {
        purpose: 'compile.related',
        taskId,
        maxTokens: 250,
        temperature,
        system,
        user: user(title, passage.name, passage.text.slice(0, SHOWN)),
      },
      Answer,
    );
    if (/name|touches/i.test(is)) return false;
  }
  return true;
}

/** The page with one list of the sources that tell of its subject: those it had, and the new ones. */
export async function withRelated(
  body: string,
  fresh: readonly string[],
  o: {
    title: string;
    taskId: string;
    passage: (id: string) => Listed | undefined;
    theirs?: (line: string) => boolean;
  },
): Promise<string> {
  const had = takenApart(body);
  const seen = new Set<string>();
  const lines = [...had.listed, ...fresh].filter((l) => {
    const id = citedIds(l)[0]!;
    return seen.has(id) ? false : seen.add(id);
  });
  const keeps = await mapLimit(lines, AT_ONCE, async (line) => {
    const passage = o.passage(citedIds(line)[0]!);
    if (!passage || o.theirs?.(line)) return true;
    // One that cannot be asked about stays: nothing goes because a model did not answer.
    return about(o.title, passage, o.taskId).catch((e) => {
      log.warn('a related source not weighed', { title: o.title, source: passage.name, error: errorMessage(e) });
      return true;
    });
  });
  const list = lines.filter((_, i) => keeps[i]);
  if (!list.length && !had.rest.length) return had.body;
  const under = [had.rest.join('\n'), list.join('\n')].filter(Boolean).join('\n\n');
  return `${had.body}\n\n## ${words.heading.related}\n\n${under}`;
}
