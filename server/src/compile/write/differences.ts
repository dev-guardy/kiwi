/**
 * A section on what sources say differently, over sources that do not.
 *
 * A page on a subject across sources is asked to set two that conflict side by side, and to have no such section where
 * they agree. A small model wrote one all the same: of 58 in one wiki, about 40 told that one rule book "treats the matter
 * from another angle", that a decree is more detailed than its act, or that nothing conflicts. A reader who looks for
 * what to beware of learns to pass over the heading.
 *
 * So each is asked about by itself, in the way that proved to hold: the question both sources answer, the answer of each,
 * and only then whether the two go against each other. Asked twice, one yes keeps it, and so do two answers with other
 * figures in them. What goes is what the page cites elsewhere; a sentence resting on a passage only this section had stays,
 * under a heading that promises less. A section with a person's words in it is not touched.
 */
import { z } from 'zod';
import { prompts, words } from '../../content/index.ts';
import { chatJson } from '../../llm/client.ts';
import { type Leaning, leaning, unjoined } from '../../social/lean.ts';
import { errorMessage, log } from '../../util/log.ts';
import { citedIds, sentencesOf } from '../markup.ts';

const TIMES = [0, 0.4];
const Answer = z.object({
  question: z.string().nullable().default(''),
  one: z.string().nullable().default(''),
  other: z.string().nullable().default(''),
  is: z.string().default(''),
});

interface Section {
  from: number;
  to: number;
  level: string;
}

/** The sections of a page headed as what sources say differently, by their lines. Pure. */
export function differenceSections(lines: readonly string[]): Section[] {
  return lines.flatMap((line, from) => {
    const [, level = '', name = ''] = /^(#{2,6})\s+(.*?)\s*$/.exec(line) ?? [];
    if (name !== words.heading.differences) return [];
    const end = lines.findIndex((l, i) => i > from && (/^(#{1,6})\s/.exec(l)?.[1]?.length ?? 9) <= level.length);
    return [{ from, to: end < 0 ? lines.length : end, level }];
  });
}

/**
 * What a section says that rests on a passage cited nowhere else on the page: whole sentences, tables as they stand. A
 * sentence resting on two sources sets one beside the other, which is what the section had no cause to do; and one that
 * points at a sentence that went tells nothing without it. Pure.
 */
export function onlyHere(
  section: readonly string[],
  elsewhere: ReadonlySet<string>,
  documentOf: (id: string) => string | undefined = () => undefined,
): string[] {
  const fresh = (text: string) => citedIds(text).some((id) => !elsewhere.has(id));
  // The head of a table goes with its rows: a table stays when one of its rows does.
  const tables = section.filter((l) => /^\s*\|/.test(l));
  const keepsTable = tables.some(fresh);
  const kept = section.flatMap((line) => {
    if (/^\s*\|/.test(line)) return keepsTable ? [line] : [];
    if (!line.trim()) return [line];
    if (/^#{1,6}\s/.test(line) || !fresh(line)) return [];
    const marker = /^\s*(?:[-*+]|\d{1,2}[.)])\s+/.exec(line)?.[0] ?? '';
    const said: string[] = [];
    let gone = true;
    for (const s of sentencesOf(line.slice(marker.length))) {
      const sources = new Set(citedIds(s).flatMap((id) => documentOf(id) ?? []));
      const leans: Leaning | null = gone ? leaning(s, false) : null;
      gone = !fresh(s) || sources.size > 1 || leans === 'points' || leans === 'answers';
      if (!gone) said.push(leans ? unjoined(s) : s);
    }
    return said.length ? [marker + said.join(' ')] : [];
  });
  return kept.some((l) => l.trim()) ? kept : [];
}

/** Every figure of an answer, whatever it counts: "7 kinds" against "20 years" is a difference to a reader too. */
const figuresOf = (answer: string | null | undefined): string[] => (answer ?? '').match(/\d+(?:[.,]\d+)*/g) ?? [];

async function differ(title: string, section: string, taskId: string): Promise<boolean> {
  const { system, user } = prompts.differs;
  for (const temperature of TIMES) {
    const a = await chatJson(
      {
        purpose: 'compile.differs',
        taskId,
        maxTokens: 500,
        temperature,
        system,
        user: user(title, section.replace(/\s*\[@[a-z0-9_]+\]/g, '')),
      },
      Answer,
    );
    if (!/beside|same/i.test(a.is)) return true;
    const [one, other] = [figuresOf(a.one), figuresOf(a.other)];
    if (/beside/i.test(a.is) && one.length && other.length && one.join() !== other.join()) return true;
  }
  return false;
}

/** The page without the sections that promise a difference and have none. A model that cannot be asked leaves them. */
export async function withoutNoDifference(
  body: string,
  o: {
    title: string;
    taskId: string;
    theirs?: (line: string) => boolean;
    documentOf?: (id: string) => string | undefined;
  },
): Promise<string> {
  const lines = body.split('\n');
  const out = new Map<number, string[]>();
  const sections = differenceSections(lines);
  for (const s of sections) {
    const inner = lines.slice(s.from + 1, s.to);
    if (inner.some((l) => l.trim() && o.theirs?.(l))) continue;
    try {
      if (await differ(o.title, inner.join('\n').trim(), o.taskId)) continue;
    } catch (e) {
      log.warn('a section on differences not weighed', { title: o.title, error: errorMessage(e) });
      continue;
    }
    const elsewhere = new Set(citedIds([...lines.slice(0, s.from), ...lines.slice(s.to)].join('\n')));
    const kept = onlyHere(inner, elsewhere, o.documentOf);
    out.set(s.from, kept.length ? [`${s.level} ${words.heading.otherMatters}`, ...kept] : []);
  }
  if (!out.size) return body;
  const next: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const s = sections.find((x) => x.from === i && out.has(i));
    if (s) next.push(...out.get(i)!);
    else next.push(lines[i]!);
    i = s ? s.to : i + 1;
  }
  return next
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
