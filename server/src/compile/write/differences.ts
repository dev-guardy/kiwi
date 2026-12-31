/**
 * A section on what sources say differently, over sources that do not.
 *
 * A page on a subject across sources is asked to set two that conflict side by side, and to have no such section where
 * they agree. A small model wrote one all the same: of 58 in one wiki, about 40 told that one rule book "treats the matter
 * from another angle", that a decree is more detailed than its act, or that nothing conflicts. A reader who looks for
 * what to beware of learns to pass over the heading.
 *
 * So each part of it is asked about by itself, in the way that proved to hold: the question both sources answer, the answer
 * of each and for whom it holds, and only then what the two are to each other. With "one is more detailed", "each is right
 * for its own case" and "one does not answer" to choose from, 11 of 17 such parts were told from the real ones, where the
 * choice between "differ" and "beside" had let all of them through. Asked twice, one yes keeps a part. What goes is what the
 * page cites elsewhere; a sentence resting on a passage only this part had stays, under a heading that promises less. A
 * section with a person's words in it is not touched.
 */
import { z } from 'zod';
import { prompts, words } from '../../content/index.ts';
import { chatJson } from '../../llm/client.ts';
import { type Leaning, leaning, unjoined } from '../../social/lean.ts';
import { errorMessage, log } from '../../util/log.ts';
import { citedIds, sentencesOf } from '../markup.ts';

const TIMES = [0, 0.4];
const Answer = z.object({ is: z.string().default('') });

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

/**
 * The parts of a section, each telling of one matter: a paragraph, a table, an item of a list. A line that cites nothing (a
 * heading, "the two differ in this:") goes with what follows it, and the line that leads to other pages with what it
 * follows. Pure.
 */
export function partsOf(section: readonly string[]): string[][] {
  const chunks: string[][] = [];
  let open = false;
  for (const line of section) {
    if (!line.trim()) {
      open = false;
      continue;
    }
    if (open && !(ITEM.test(line) && citedIds(chunks.at(-1)!.join('\n')).length)) chunks.at(-1)!.push(line);
    else chunks.push([line]);
    open = true;
  }
  const parts: string[][] = [];
  let ahead: string[] = [];
  for (const chunk of chunks) {
    if (citedIds(chunk.join('\n')).length) {
      parts.push([...ahead, ...chunk]);
      ahead = [];
    } else if (parts.length && !ahead.length && chunk[0]!.startsWith(`${words.more}:`))
      parts.at(-1)!.push('', ...chunk);
    else ahead.push(...chunk, ...(/^#{1,6}\s/.test(chunk[0]!) && chunk.length === 1 ? [''] : []));
  }
  if (ahead.length && parts.length) parts.at(-1)!.push('', ...ahead);
  else if (ahead.length) parts.push(ahead);
  return parts;
}

const ITEM = /^(?:[-*+]|\d{1,2}[.)])\s/;

/** Parts put together again: a blank line between them, and none between the items of a list. */
const together = (parts: ReadonlyArray<readonly string[]>): string[] =>
  parts.flatMap((p, i) => (i > 0 && ITEM.test(p[0]!) && ITEM.test(parts[i - 1]![0]!) ? p : ['', ...p]));

async function differ(title: string, part: string, taskId: string): Promise<boolean> {
  const { system, user } = prompts.differs;
  for (const temperature of TIMES) {
    const a = await chatJson(
      {
        purpose: 'compile.differs',
        taskId,
        maxTokens: 500,
        temperature,
        system,
        user: user(title, part.replace(/\s*\[@[a-z0-9_]+\]/g, '')),
      },
      Answer,
    );
    // An answer none of the kinds is taken for a difference: nothing goes on the strength of it.
    if (!/unanswered|other_case|same|more/i.test(a.is)) return true;
  }
  return false;
}

/** The page without the parts of such sections that have no difference to tell of. A model that cannot be asked leaves them. */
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
    const parts = partsOf(inner);
    let stands: boolean[];
    try {
      stands = await Promise.all(parts.map((p) => differ(o.title, p.join('\n').trim(), o.taskId)));
    } catch (e) {
      log.warn('a section on differences not weighed', { title: o.title, error: errorMessage(e) });
      continue;
    }
    if (stands.every(Boolean)) continue;
    const told = parts.filter((_, i) => stands[i]);
    const elsewhere = new Set(citedIds([...lines.slice(0, s.from), ...told.flat(), ...lines.slice(s.to)].join('\n')));
    const kept = parts
      .map((p, i) => (stands[i] ? [] : onlyHere(p, elsewhere, o.documentOf)))
      .filter((left) => left.length);
    out.set(s.from, [
      ...(told.length ? [lines[s.from]!, ...together(told), ''] : []),
      ...(kept.length ? [`${s.level} ${words.heading.otherMatters}`, ...together(kept), ''] : []),
    ]);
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
