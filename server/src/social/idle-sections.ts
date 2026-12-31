/**
 * The sections of a post nobody misses. A writer given forty passages finds a use for most of them: a post on who has to
 * stand duty goes on to the committee for lost property, since the same officers sit on it. And one given two passages
 * and a form that asks for five questions answers the first of them again under the fourth.
 *
 * Each section is put to a model by itself, which writes down what the title is about and what the section is about
 * before it says how the one stands to the other. Asked what the section tells and whether that answers the title, it
 * took out 13 of 19 sections a reader needs (the day a term is counted from, in a post on how the term is set); set
 * side by side first, none of them, and 15 of 28 nobody does. Of those that stay, each is asked what it tells that the
 * ones over it have not. A section goes where the model says so twice, and never so that fewer than two are left: a post
 * with one section is another post.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { aside } from '../util/code.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { sentencesOf } from './sentences.ts';

const LANES = 6;
/** How much of a section is read, and of the post over it. */
const READ = 2500;
const READ_OVER = 9000;
/** The sections a post keeps, at the least. */
const LEFT = 2;

const Judged = z.object({ is: z.string().default('') });
const HEADED = /^##\s/;

/** Whether the model says `kind` of something twice, the second time less sure of itself. */
async function twice(kind: RegExp, system: string, user: string, taskId: string): Promise<boolean> {
  for (const temperature of [0, 0.5]) {
    const { is } = await chatJson(
      { purpose: 'social.sections', taskId, maxTokens: 400, temperature, system, user },
      Judged,
    );
    if (!kind.test(is)) return false;
  }
  return true;
}

/** Whether a section is a question under a heading and nothing more: the checks took its answer. Pure. */
export function onlyAsks(part: string): boolean {
  const lines = part
    .split('\n')
    .slice(1)
    .filter((l) => l.trim());
  return (
    lines.length > 0 &&
    lines.every((l) => !/^\s*\||\{\{|\uE010/.test(l) && sentencesOf(l).every((s) => /[?？]["'”’]?$/.test(s.trim())))
  );
}

/** The words of a title that name a thing: no ending of a question, no short word of another alphabet. */
const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) =>
    (/\p{Script=Hangul}/u.test(w) ? /..(?<!요)$/ : /..../).test(w),
  );

/**
 * Whether a section's heading takes up two words of the title. A title that says two things ("Before you lose one: who
 * keeps the store?") was read by the model for its second, and the section on losing one was "another matter". Pure.
 */
export function takesUpTitle(title: string, heading: string): boolean {
  const own = wordsOf(heading);
  const same = (a: string, b: string) => {
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    const [least, whole] = /\p{Script=Hangul}/u.test(a) ? [2, 3] : [4, 6];
    return n >= whole || (n >= least && n >= Math.min(a.length, b.length) - 1);
  };
  return new Set(wordsOf(title).filter((t) => own.some((w) => same(t, w)))).size >= 2;
}

/** Statements with a citation from which a section stays, whatever it is about: it tells a reader something they can look up. */
const FOUNDED = 3;
const CITED = /(?:\[@[a-z0-9_]+\])+/g;

/** A post without its sections that are beside its title or tell again what stands over them. A call that fails leaves it as it was. */
export async function withoutIdleSections(
  text: string,
  o: { title: string; dek: string; taskId: string },
): Promise<string> {
  const code = aside(text);
  let parts = code.text.split(/\n(?=##\s)/);
  const said = (part: string) => code.back(part).replace(/\[@[a-z0-9_]+\]|\{\{[^{}]*\}\}/g, '');
  /** Those that may go, gone: of more than may, the last, the writer's order being its own weighing. */
  const without = async (goes: (i: number) => Promise<boolean>): Promise<void> => {
    const sections = parts.flatMap((p, i) => (HEADED.test(p) ? [i] : []));
    if (sections.length <= LEFT) return;
    const judged = await mapLimit(sections, LANES, goes);
    const idle = sections.filter((_, k) => judged[k]).slice(-(sections.length - LEFT));
    parts = parts.filter((_, i) => !idle.includes(i));
  };
  const { beside, about, again, after } = prompts.social.sections;
  try {
    await without(async (i) => onlyAsks(parts[i]!));
    await without(async (i) => {
      if ((parts[i]!.match(CITED)?.length ?? 0) >= FOUNDED) return false;
      if (takesUpTitle(o.title, code.back(parts[i]!.split('\n', 1)[0]!))) return false;
      return twice(/other|nothing/i, beside, about(o.title, o.dek, said(parts[i]!).slice(0, READ)), o.taskId);
    });
    // A picture or a table shown whole is not in the words that are read, and tells what they do not.
    await without(async (i) => {
      const over = parts.slice(0, i).map(said).join('\n');
      if (!over.trim() || parts[i]!.includes('{{')) return false;
      return twice(/again/i, again, after(o.title, over.slice(0, READ_OVER), said(parts[i]!).slice(0, READ)), o.taskId);
    });
  } catch (e) {
    log.warn('a post’s sections not weighed', { error: errorMessage(e) });
    return text;
  }
  return code.back(parts.join('\n')).trimEnd();
}
