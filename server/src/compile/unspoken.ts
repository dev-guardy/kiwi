/**
 * What is written from a source that is not shown (auth/acl.ts, keptAudience), in words that do not speak of it.
 *
 * The marks that lead to such a source are taken out as a text is served (api/kept.ts). Its words may still say that
 * there is one: "under section 4 of the duty guideline the handover is at eight". So does what was written while it was
 * shown, and so does what a writer told not to name it writes: with the passages of a rule before it, a page still said
 * "the places in section 3(1)". The content is wanted and only its source is not to be told, so nothing is written
 * again: every text is gone over as the last step before it is kept (`unspoken`), and what stands once its source is
 * closed (compile/unnamed.ts).
 *
 * What a text calls a source by is no list anybody could write down: its title, a short form of it, "the head office's
 * rule" beside "the branch's", "that notice", "the places in section 3(1)". So a model reads the text whole and first
 * says which of its words lead to the source, then puts the lines that have them in others, with what the source says
 * at the places the text only gives the number of. Its own list is what code then holds it to: a line that still has
 * one of those words is asked for once more. Beside that a line keeps the same citations, the same figures and the same
 * cells of a table, and what can be told without a model (the title, the number, a place in the source) may not be left
 * in it. A line that still gives the source away by one of those after being asked for twice is taken out; any other
 * the model could not put right stays as it was.
 */
import { z } from 'zod';
import { isKept } from '../auth/acl.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { type Naming, namingOf, refsOf } from '../segment/refs.ts';
import { bySentence } from '../social/sentences.ts';
import { log } from '../util/log.ts';
import { normName, truncate } from '../util/text.ts';
import { lineKey } from './human.ts';
import { citedIds } from './markup.ts';
import { withoutEmptyHeadings } from './shape.ts';
import { hardNumbers, inText, isTableRow, isTableRule } from './write/lines.ts';

/** Sentences asked about at a time, those of the text shown on either side of them, and times those left are asked about again. */
const AT_ONCE = 30;
const WRITTEN_AT_ONCE = 12;
const AROUND = 12;
const ROUNDS = 3;
/** Times a text is first asked which of its words lead to a source: what one answer leaves out another has. */
const HEARD_TWICE = 2;
/** Fewer letters than this are an ordinary word wherever they stand ("chart", "명단"): only the model can say what is meant. */
const NAME_LENGTH = 4;
/** This much of a title without its first words still names the source. */
const MOST_OF_NAME = 0.6;
/** Letters of a word that leads to a source, at the least: one of two ("규정") is in every other line. */
const CALL_LENGTH = 3;
/** Letters a name may have after it that are no word of their own ("가람시보다"). */
const PARTICLE_LENGTH = 2;
/** Letters of what the source says at the places a text gives the numbers of. */
const PLACES_CHARS = 4000;
/** Letters of a title made of how a text begins. */
const TITLE_CHARS = 60;

/** A source that is not shown, by what would give it away. */
export interface Hidden {
  title: string;
  rule_no: string | null;
  issuer: string | null;
  issued: string | null;
  /** Whom or where it applies to: what tells it from another where the two are set side by side. */
  applies?: readonly string[];
  /** The places it has, to tell "the places in section 3" from another source's section 3. */
  naming?: Naming;
  /** Its own words, as names are compared: what is in them is what it says, not what it is called. */
  says?: string;
  /** The page is about what the source lays down, and is called by its name. */
  subject?: boolean;
}

const TOKEN = /\[@[a-z0-9_]+\]|\{\{[^{}]*\}\}/g;
const LINK = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g;
export const EMBED = /^\s*(?:[-*+]\s+)?\{\{원문:([a-z0-9_]+)\}\}\s*$/;
const OPENING = /^\s*(?:#{1,6}\s+|(?:[-*+]|\d{1,2}[.)])\s+|>\s*)?/;

/** The words of a line a reader sees; the title of a page linked to is the page's. */
const wordsOf = (line: string): string =>
  line.replace(LINK, (_, _page: string, shown?: string) => ` ${shown ?? ''} `).replace(TOKEN, ' ');

/** A title and what is left of it without its first words ("Duty Guideline 2026" of "Larkfield Duty Guideline 2026"), while that is most of it. */
function titleForms(title: string): string[] {
  const words = title.trim().split(/\s+/);
  const whole = normName(title).length;
  return words
    .map((_, i) => normName(words.slice(i).join(' ')))
    .filter((n, i) => i === 0 || n.length >= Math.max(whole * MOST_OF_NAME, NAME_LENGTH * 2));
}

/** Whether a text has the name or the number of one of these sources. A page about one may say what it is called. */
export function saysName(text: string, hidden: readonly Hidden[]): boolean {
  const said = normName(wordsOf(text));
  return hidden.some((d) =>
    (d.subject ? [] : [...titleForms(d.title), normName(d.rule_no ?? '')]).some(
      (n) => n.length >= NAME_LENGTH && said.includes(n),
    ),
  );
}

/** A paragraph of an article by its number, with no article before it: "제1항에도 불구하고", said within the source. */
const PARAGRAPH = /(?<![조\d의]\s*)제\s*\d{1,2}\s*항(?![목공해구])/g;

/** Places a text gives by their number that a source has, but for those said of another by its name. */
const placesIn = (text: string, { naming }: Hidden): Array<{ place: string; said: string }> =>
  naming?.own.size
    ? refsOf({ key: '', kind: '', text }, naming).flatMap((r) =>
        !r.name && r.place && naming.own.has(r.place) ? [{ place: r.place, said: r.said }] : [],
      )
    : [];

/**
 * Places in one of these sources a line gives by their number alone: "제3조제1항". One said of a source by its name is
 * that source's. So is one of `theirs`, the places of the other sources a line rests on, where it rests on them alone.
 */
export function placesSaid(line: string, hidden: readonly Hidden[], theirs?: ReadonlySet<string>): string[] {
  const text = wordsOf(line);
  return [
    ...new Set(
      hidden.flatMap((d) => [
        ...placesIn(text, d).flatMap((r) => (theirs?.has(r.place) ? [] : [r.said])),
        ...(d.naming?.own.size && !theirs ? (text.match(PARAGRAPH) ?? []) : []),
      ]),
    ),
  ];
}

/** What kind of thing a source calls itself, the last word of its title ("… 관리 규정", "Duty Guideline"): a short form of the title ends in it. */
export function kindOf(title: string): string {
  const last = title
    .replace(/[(（[][^()（）[\]]*[)）\]]/g, ' ')
    .trim()
    .split(/\s+/)
    .at(-1)!;
  return /\d/.test(last) || last.length < 2 ? '' : last;
}

/**
 * The lines a model is to look at. One that cites nothing may speak of any source: a heading, the head of a table, a
 * sentence whose citation stands at the end of its paragraph. One that rests on another source alone is that source's.
 */
export function suspects(
  lines: readonly string[],
  passages: ReadonlySet<string>,
  hidden: readonly Hidden[],
  theirs: (line: string) => boolean = () => false,
): number[] {
  return lines.flatMap((l, i) => {
    if (!wordsOf(l).trim() || EMBED.test(l) || isTableRule(l) || theirs(l)) return [];
    const cites = citedIds(l);
    // The row of a table holds values: one speaks of a source by its name, or by the number of a place in it.
    const rests = cites.some((id) => passages.has(id)) && (!isTableRow(l) || placesSaid(l, hidden).length > 0);
    return cites.length === 0 || rests || saysName(l, hidden) ? [i] : [];
  });
}

export type Fault =
  | { why: 'named' }
  | { why: 'figures'; which: string[] }
  | { why: 'shape' }
  /** Words that lead to the source are left in it: those the model found, or a place in the source. */
  | { why: 'called'; which: string[] }
  /** Read beside the line as it was, it does not say the same, or says nothing whole. */
  | { why: 'read'; which: string[]; fails: boolean };

/**
 * A line as the model put it, held to what it was: with the citations it had (one left out is put back at its end) and
 * the mark it began with. A fault where it says a figure neither the line nor `given` (what the source says at the
 * places it was given) has, where it lost one that is not the source's own, where a row has other cells, and where the
 * source is still named. Pure.
 */
export function heldTo(was: string, now: string, hidden: readonly Hidden[], given = ''): { line: string } | Fault {
  const opening = OPENING.exec(was)![0];
  const text = now.replace(OPENING, '').trim();
  if (!text.replace(TOKEN, '').trim()) return { line: '' };
  const had: string[] = was.match(TOKEN) ?? [];
  const has = new Set(text.match(TOKEN) ?? []);
  if ([...has].some((t) => !had.includes(t))) return { why: 'shape' };
  const cells = (l: string) => (isTableRow(l) ? l.trim().split('|').length : 0);
  if (cells(was) !== cells(opening + text)) return { why: 'shape' };
  const links = (l: string) => [...l.matchAll(LINK)].map((m) => normName(m[1]!));
  if (links(text).some((l) => !links(was).includes(l))) return { why: 'shape' };
  const figures = (l: string) => hardNumbers(l, false);
  const own = hidden.map((d) => `${d.title} ${d.rule_no ?? ''} ${(d.issued ?? '').replace(/\D+0?/g, ' ')}`).join(' ');
  const made = figures(text).filter((n) => !inText(n, `${was}\n${given}`.replaceAll(',', '')));
  const lost = figures(was).filter((n) => !inText(n, text.replaceAll(',', '')) && !inText(n, own));
  if (made.length || lost.length) return { why: 'figures', which: [...made, ...lost] };
  if (saysName(text, hidden)) return { why: 'named' };
  // Citations and marks of what was amended; a computed value goes with the figure it stood after.
  const missing = [...new Set(had)].filter((t) => !has.has(t) && !/^\{\{계산:/.test(t));
  return { line: `${opening}${text}${cells(was) ? '' : missing.join('')}` };
}

const Found = z.object({
  lines: z.array(z.object({ n: z.coerce.number(), calls: z.array(z.string()).default([]) })).default([]),
});
const Read = z.object({
  lines: z
    .array(z.object({ n: z.coerce.number(), wrong: z.string().default(''), kind: z.string().default('') }))
    .default([]),
});
const Reworded = z.object({ lines: z.array(z.object({ n: z.coerce.number(), text: z.string() })).default([]) });

/** What a text is put in other words with. */
export interface Rewording {
  hidden: readonly Hidden[];
  passages: ReadonlySet<string>;
  /** Names of the other sources and pages the text may speak of. */
  open: readonly string[];
  /** What the sources say at the places the text gives the numbers of. */
  places: ReadonlyArray<{ label: string; text: string }>;
  others: Others;
}

/** Passages of the other sources: whether one names one of these itself, and the places it is or speaks of. */
type Others = ReadonlyMap<string, { names: boolean; places: ReadonlySet<string> }>;

/** The places of the other sources a line rests on, where it rests on them alone. */
const theirPlaces = (line: string, passages: ReadonlySet<string>, others: Others): Set<string> | undefined => {
  const cites = citedIds(line);
  return cites.length === 0 || cites.some((id) => passages.has(id))
    ? undefined
    : new Set(cites.flatMap((id) => [...(others.get(id)?.places ?? [])]));
};

const inParts = <T>(all: readonly T[], of: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / of) }, (_, n) => all.slice(n * of, (n + 1) * of));
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A line's words with the names that may stay blanked out: "the canteen guideline" is not "the guideline". */
const besides = (line: string, open: readonly string[]): string =>
  open.reduce((l, o) => (o.trim() ? l.replaceAll(o.trim(), ' ') : l), wordsOf(line));

/** How much of what something is called a name has, by its words. */
const shareIn = (call: string, name: string): number => {
  const words = call.split(/\s+/).map(normName).filter(Boolean);
  const whole = normName(name);
  return words.filter((c) => whole.includes(c)).length / (words.length || 1);
};

/**
 * Words that lead to a source, as heard in one line: those that stand in it, are more than a word any text has, and do
 * not call another source rather ("the branch guideline", with "Branch Duty Guideline" one that may be named).
 */
export function callsHeard(
  calls: readonly string[],
  line: string,
  open: readonly string[],
  hidden: readonly Hidden[],
): string[] {
  const words = besides(line, open);
  // Whoever issued it is spoken of for what they do: "the city" is no name of the city's rule.
  const issuers = hidden.map((d) => normName(d.issuer ?? '')).filter(Boolean);
  const ours = (c: string) =>
    Math.max(...hidden.map((d) => shareIn(c, [d.title, d.rule_no, d.issuer].filter(Boolean).join(' '))));
  const content = (c: string) =>
    ours(c) === 0 && !/\d/.test(c) && hidden.some((d) => d.says?.includes(normName(c)) && !c.includes(kindOf(d.title)));
  return [
    ...new Set(
      calls.map((c) =>
        wordsOf(c)
          .replace(/[「」『』“”"']/g, ' ')
          .trim(),
      ),
    ),
  ].filter(
    (c) =>
      normName(c).length >= CALL_LENGTH &&
      words.includes(c) &&
      !content(c) &&
      !(
        !/\s/.test(c) &&
        issuers.some((o) => normName(c).startsWith(o) && normName(c).length <= o.length + PARTICLE_LENGTH)
      ) &&
      !open.some((o) => o.includes(c) || shareIn(c, o) > ours(c)),
  );
}

/**
 * The word for the kind of thing a source is, where a model says it leads to the source by itself ("the rule has four
 * places"). True of that line alone: the same word may mean any other rule in the next.
 */
export const bareIn = (calls: readonly string[], line: string, kinds: readonly string[]): string[] =>
  kinds.filter(
    (k) =>
      line.includes(k) && calls.some((c) => c.trim().startsWith(k) && c.trim().length <= k.length + PARTICLE_LENGTH),
  );

/** Which of these words a line has, each at the start of a word ("이 규정" is not in "시장이 규정한"). */
export const callsIn = (calls: readonly string[], line: string, open: readonly string[]): string[] => {
  const words = besides(line, open);
  return calls.filter((c) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(c)}`, 'iu').test(words));
};

/** A line with what the source is called blanked out, for whoever puts it in other words: what is not there cannot be written back. */
export function blanked(line: string, calls: readonly string[], hidden: readonly Hidden[], blank: string): string {
  // The number of a place says what is meant, and what it says there is given in its stead.
  const names = [
    ...hidden.flatMap((d) => (d.subject ? [] : [d.title, d.rule_no ?? ''])),
    ...calls.filter((c) => !/\d/.test(c)),
  ];
  const links: string[] = [];
  let out = line.replace(LINK, (m) => `\u0000${links.push(m) - 1}\u0000`);
  for (const n of [...new Set(names)].filter((x) => x.trim()).sort((x, y) => y.length - x.length))
    out = out.replace(new RegExp(`[「『“"]?(?<![\\p{L}\\p{N}])${escaped(n)}[」』”"]?`, 'giu'), blank);
  // A name with its number after it was one name.
  out = out.replace(new RegExp(`${blank}(?:\\s*[(（]?\\s*${blank}\\s*[)）]?)+`, 'g'), blank);
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => links[Number(i)]!);
}

/**
 * The lines of a text that speak of the sources, as they read without doing so ('' for one that says nothing else).
 *
 * Two questions, asked apart. Which words of a line lead to a source: of every line in `at` by itself, as a list for
 * the whole text leaves out half. A word heard in one line is then looked for in all: the head of a table, a heading, a
 * sentence that cites nothing. And how the line reads without them: the words blanked out before it is shown, for asked
 * to leave a name out while it stands there, a model copies the line, name and all. A line put in other words is read
 * like any other, since a name taken out may have come back as another. `fixed` are lines that are not to be changed.
 */
export async function reword(
  lines: readonly string[],
  at: readonly number[],
  fixed: ReadonlySet<number>,
  w: Rewording,
  taskId: string,
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const given = w.places.map((p) => p.text).join('\n');
  // Citations and the other marks go to the model as numbers it carries over.
  const tokens = [...new Set(lines.flatMap((l) => l.match(TOKEN) ?? []))];
  const local = (l: string) => l.replace(TOKEN, (t) => `[S${tokens.indexOf(t) + 1}]`);
  const back = (l: string) => l.replace(/\[S(\d+)\]/g, (_, n: string) => tokens[Number(n) - 1] ?? '');
  const now = (i: number) => out.get(i) ?? lines[i]!;
  const may = lines.flatMap((l, i) => (l.trim() && !fixed.has(i) ? [i] : []));
  const named = w.hidden.filter((d) => !d.subject);
  const open = [...w.open, ...w.hidden.flatMap((d) => (d.subject ? [d.title] : []))];
  const kinds = [...new Set(named.map((d) => kindOf(d.title)))].filter(Boolean);
  const applies = [...new Set(w.hidden.flatMap((d) => (d.applies?.length ? d.applies : (d.issuer ?? []))))];
  let calls: string[] = [];
  const heard = new Map<number, string[]>();

  /** Which words of these lines lead to a source. `kind`: asked again of lines with the word for the kind of thing it is. */
  const find = async (all: readonly number[], kind = false, times = 1) => {
    // On a page about the source its name may stand, and the numbers of places in it are found without a model.
    if (named.length === 0) return;
    const ask = async (of: readonly number[], time: number) => {
      const [first, last] = [Math.min(...of) - AROUND, Math.max(...of) + AROUND];
      await stopIfPaused();
      const reply = await chatJson(
        {
          purpose: 'compile.unname',
          taskId,
          maxTokens: 4000,
          temperature: time ? 0.4 : 0,
          system: prompts.unname.find.system,
          user: prompts.unname.find.user({
            hidden: w.hidden.map((d) => ({ ...d, title: truncate(d.title, 200) })),
            open,
            // The text around them, for what "it" and "the two" mean.
            lines: lines.flatMap((l, i) =>
              l.trim() && i >= first && i <= last ? [{ n: i + 1, line: local(now(i)) }] : [],
            ),
            of: of.map((i) => i + 1),
            kinds: kind ? kinds : [],
          }),
        },
        Found,
      );
      log.debug('words heard', { of: of.map((i) => i + 1), kind, lines: reply.lines });
      for (const l of reply.lines) {
        const i = l.n - 1;
        if (!of.includes(i)) continue;
        const alone = bareIn(l.calls, besides(now(i), open), kinds);
        if (alone.length) heard.set(i, alone);
        const more = l.calls.filter((c) => bareIn([c], c, kinds).length === 0);
        calls = [...new Set([...calls, ...callsHeard(more, now(i), open, named)])];
      }
    };
    await Promise.all(inParts(all, AT_ONCE).flatMap((of) => Array.from({ length: times }, (_, time) => ask(of, time))));
  };
  /** A line of what another source says, in that source's words: whatever it calls this one is open there. */
  const theirs = (line: string): boolean => {
    const cites = citedIds(line);
    return !cites.some((id) => w.passages.has(id)) && cites.some((id) => w.others.get(id)?.names);
  };
  /** The numbers of places in a source a line gives: "the city's rule, section 5(2)" beside the branch's own section 2. */
  const places = (line: string) => placesSaid(line, w.hidden, theirPlaces(line, w.passages, w.others));
  /** Words that lead to a source, still in a line as it reads now. */
  const leads = (i: number): string[] => {
    const line = now(i);
    if (theirs(line)) return places(line);
    return [...new Set([...callsIn(calls, line, open), ...(heard.get(i) ?? []), ...places(line)])];
  };

  await find(at, false, HEARD_TWICE);
  const doubted = at.filter((i) => leads(i).length === 0 && callsIn(kinds, now(i), open).length > 0);
  if (doubted.length) await find(doubted, true);
  const faults = new Map<number, Fault>();
  /** `all`: with the numbers of places in a source blanked out too, for whoever has only to see what else is gone. */
  const shown = (i: number, all = false) => {
    const line = blanked(lines[i]!, [...calls, ...(heard.get(i) ?? [])], w.hidden, prompts.unname.blank);
    return local(all ? places(line).reduce((l, p) => l.replaceAll(p, prompts.unname.blank), line) : line);
  };
  /** Lines in other words read beside what they were: what is wrong with one is told to whoever writes it again. */
  const read = async (of: readonly number[]) => {
    await stopIfPaused();
    const reply = await chatJson(
      {
        purpose: 'compile.unname',
        taskId,
        maxTokens: 4000,
        temperature: 0,
        system: prompts.unname.read.system,
        user: prompts.unname.read.user({
          open,
          subject: named.length < w.hidden.length,
          lines: of.map((i) => ({ n: i + 1, was: shown(i, true), now: local(now(i)) })),
        }),
      },
      Read,
    );
    for (const l of reply.lines)
      if (of.includes(l.n - 1) && l.wrong.trim())
        faults.set(l.n - 1, { why: 'read', which: [truncate(l.wrong.trim(), 200)], fails: !/lost|tone/.test(l.kind) });
  };
  for (let round = 0; round < ROUNDS; round++) {
    const left = may.filter(
      (i) => faults.has(i) || leads(i).length > 0 || (saysName(now(i), w.hidden) && !theirs(now(i))),
    );
    if (left.length === 0) break;
    const changed: number[] = [];
    const write = async (of: readonly number[]) => {
      await stopIfPaused();
      const reply = await chatJson(
        {
          purpose: 'compile.unname',
          taskId,
          maxTokens: 8000,
          temperature: round ? 0.3 : 0,
          system: prompts.unname.write.system(applies[0] ?? prompts.unname.everywhere),
          user: prompts.unname.write.user({
            applies,
            subject: named.length < w.hidden.length,
            places: w.places,
            // From the line as it was: what an attempt lost is in it.
            lines: of.map((i) => ({
              n: i + 1,
              line: shown(i),
              now: out.has(i) ? local(out.get(i)!) : undefined,
              again: faults.get(i) ?? (round ? { why: 'called', which: leads(i) } : undefined),
            })),
          }),
        },
        Reworded,
      );
      for (const l of reply.lines) {
        const i = l.n - 1;
        if (!of.includes(i)) continue;
        faults.delete(i);
        const text = back(l.text.replace(/\s*\n\s*/g, ' '));
        // Words of the request itself: the blank, and those of its examples, which a small model hands back as if meant.
        const said = text.toLowerCase();
        const meant = `${lines[i]}\n${given}\n${applies.join('\n')}`.toLowerCase();
        const strange = [prompts.unname.blank, ...prompts.unname.examples].filter(
          (x) => said.includes(x.toLowerCase()) && !meant.includes(x.toLowerCase()),
        );
        const held: { line: string } | Fault = strange.length
          ? { why: 'called', which: strange }
          : heldTo(lines[i]!, text, w.hidden, given);
        // Put back at the end, a citation does not say any more which of the sentences it is of: asked for once more.
        const uncited = 'line' in held && held.line && !round && citedIds(lines[i]!).some((id) => !text.includes(id));
        if (uncited) faults.set(i, { why: 'shape' });
        if (!('line' in held)) faults.set(i, held);
        else if (held.line !== now(i)) {
          out.set(i, held.line);
          heard.delete(i);
          if (held.line && !uncited) changed.push(i);
        }
      }
    };
    await Promise.all(inParts(left, WRITTEN_AT_ONCE).map(write));
    await Promise.all(inParts(changed, WRITTEN_AT_ONCE).map(read));
    log.debug('words that lead to a source', {
      calls,
      left: left.length,
      changed: changed.length,
      faults: [...faults],
    });
  }
  // One that still does not read, or still speaks of the source, says less than nothing.
  for (const [i, f] of faults) if (f.why === 'read' && f.fails && out.has(i)) out.set(i, '');
  for (const i of may) {
    const line = now(i);
    // The number of a place may be of another source the line rests on as well.
    const cites = citedIds(line);
    const own = cites.filter((id) => w.passages.has(id)).length;
    const mixed = own > 0 && own < cites.length;
    if ((saysName(line, w.hidden) && !theirs(line)) || (cites.length > 0 && !mixed && places(line).length > 0))
      out.set(i, '');
  }
  return out;
}

/**
 * What must say something, as a title, with what names the sources and the places in them cut out: for one no wording
 * was found for. The letters after a name go with it ("가람시 규정은"). Pure.
 */
export function cutOut(text: string, hidden: readonly Hidden[]): string {
  const names = [...hidden.flatMap((d) => [d.title, d.rule_no ?? '']), ...placesSaid(text, hidden)];
  return names
    .filter((n) => n.trim())
    .sort((x, y) => y.length - x.length)
    .reduce(
      (t, n) => t.replace(new RegExp(`[「『“"]?${escaped(n)}[」』”"]?\\p{Script=Hangul}{0,2}(?!\\p{L})`, 'giu'), ' '),
      text,
    )
    .replace(/\s+/g, ' ')
    .replace(/^[\s,·:]+|[\s,·:]+$/g, '');
}

/** A title no wording was found for: what is left of it without the sources, or else how the text under it begins. */
export const titled = (title: string, body: string, hidden: readonly Hidden[]): string =>
  cutOut(title, hidden) || truncate(cutOut(wordsOf(body.split('\n').find((l) => l.trim()) ?? ''), hidden), TITLE_CHARS);

/**
 * Lines put in other words that say over what the text says elsewhere: one that has come to read as another does, and
 * one whose figures, given in place of "as set out in Annex 1", all stand in a table of the text. Pure.
 */
export function saidOver(was: readonly string[], now: ReadonlyMap<number, string>): number[] {
  const lines = was.map((l, i) => now.get(i) ?? l);
  const bare = lines.map((l) => normName(wordsOf(l).replace(OPENING, '')));
  const table = lines.filter(isTableRow).join('\n').replaceAll(',', '');
  const out = new Set<number>();
  for (const [i, line] of now) {
    if (!bare[i] || isTableRow(line)) continue;
    const again = bare.some((b, j) => b === bare[i] && j !== i && !out.has(j) && (j < i || !now.has(j)));
    const given = hardNumbers(line, false).filter((n) => !inText(n, was[i]!.replaceAll(',', '')));
    if (again || (given.length > 1 && given.every((n) => inText(n, table)))) out.add(i);
  }
  return [...out];
}

/** The texts of one page, thread or comment without what speaks of the sources; the same texts when nothing does. */
export async function without<const T extends readonly string[]>(
  texts: T,
  on: { hidden: Closed[]; passages: ReadonlySet<string>; evidence: readonly string[]; name?: string },
  taskId: string,
  theirs: (line: string) => boolean = () => false,
): Promise<{ texts: { [K in keyof T]: string }; reworded: Map<string, string> }> {
  const name = normName(on.name ?? '');
  const hidden = on.hidden.map((d) => ({ ...d, subject: name.startsWith(normName(d.title)) }));
  const { passages } = on;
  // By the sentence: one that cannot be put right goes alone, not with the paragraph around it.
  const per = texts.map((t) => t.split('\n').map((line) => ({ line, ...bySentence([line]) })));
  const units = per.flatMap((ls) => ls.flatMap((l) => l.units.map((u) => ({ line: u, theirs: theirs(l.line) }))));
  const lines = units.map((u) => u.line);
  const same = { texts: [...texts] as { [K in keyof T]: string }, reworded: new Map<string, string>() };
  const fixed = new Set(units.flatMap((u, i) => (EMBED.test(u.line) || isTableRule(u.line) || u.theirs ? [i] : [])));
  const at = suspects(lines, passages, hidden).filter((i) => !fixed.has(i));
  const cited = [...new Set(lines.flatMap(citedIds))];
  const others = await othersOf(
    cited.filter((id) => !passages.has(id)),
    hidden,
  );
  const pointed = lines.map((l, i) => {
    const theirs = theirPlaces(l, passages, others);
    return fixed.has(i)
      ? []
      : hidden.flatMap((d) =>
          placesIn(wordsOf(l), d).flatMap((r) => (theirs?.has(r.place) ? [] : [`${d.id} ${r.place}`])),
        );
  });
  if (at.length === 0 && pointed.every((p) => p.length === 0)) return same;
  const [open, places] = await Promise.all([
    sql<{ title: string }[]>`
      select title from documents where id = any(${on.evidence as string[]}) and not (id = any(${hidden.map((d) => d.id)}))`,
    placesOf(
      cited.filter((id) => passages.has(id)),
      [...new Set(pointed.flat())],
      hidden,
    ),
  ]);
  const pages = [...lines.flatMap((l) => [...l.matchAll(LINK)].map((m) => m[1]!)), ...(on.name ? [on.name] : [])];
  const now = await reword(
    lines,
    at,
    fixed,
    {
      hidden,
      passages,
      open: [...new Set([...open.map((d) => d.title), ...pages])].filter((o) => !saysName(o, on.hidden)),
      places,
      others,
    },
    taskId,
  );
  if (now.size === 0) return same;
  let start = 0;
  for (const own of per) {
    const [from, to] = [start, start + own.reduce((n, l) => n + l.units.length, 0)];
    start = to;
    const here = new Map([...now].flatMap(([i, l]) => (i >= from && i < to ? [[i - from, l] as const] : [])));
    for (const i of saidOver(lines.slice(from, to), here)) now.set(from + i, '');
  }
  const reworded = new Map<string, string>();
  let from = 0;
  const read = per.map((own, t) => {
    let changed = false;
    const kept = own.flatMap(({ line, units: had, groups }) => {
      const at = from;
      from += had.length;
      if (!had.some((_, i) => now.has(at + i))) return [line];
      changed = true;
      const said = had.map((u, i) => now.get(at + i) ?? u).filter((u) => u.trim());
      const again = said.length ? groups[0]!.prefix + said.join(' ') : '';
      reworded.set(lineKey(line), lineKey(again));
      return again ? [again] : [];
    });
    return changed ? withoutEmptyHeadings(kept.join('\n').replace(/\n{3,}/g, '\n\n')) : texts[t]!;
  }) as { [K in keyof T]: string };
  return { texts: read, reworded };
}

/** What is to be known of the passages of other sources a text rests on. */
async function othersOf(ids: readonly string[], hidden: readonly Closed[]): Promise<Others> {
  if (ids.length === 0) return new Map();
  const rows = await sql<{ id: string; text: string; at: string[] }[]>`
    select s.id, s.text, array(
      select distinct regexp_replace(vs.key, '#[0-9]+$', '') from version_segments vs where vs.segment_id = s.id) as at
    from segments s where s.id = any(${ids as string[]})`;
  return new Map(
    rows.map((s) => [
      s.id,
      {
        names: saysName(
          s.text,
          hidden.map((d) => ({ ...d, subject: false })),
        ),
        places: new Set([...s.at, ...hidden.flatMap((d) => placesIn(s.text, d).map((r) => r.place))]),
      },
    ]),
  );
}

/**
 * What the sources say at the places of their own that these passages point at, or the lines give the numbers of
 * (`said`, each with its source's id before it): "the places in section 3(1)" says nothing without.
 */
async function placesOf(passages: readonly string[], said: readonly string[], hidden: readonly Closed[]) {
  if (passages.length === 0 && said.length === 0) return [];
  const rows = await sql<{ label: string; text: string }[]>`
    select vs.label, s.text from version_segments vs join documents d on d.current_version_id = vs.version_id
    join segments s on s.id = vs.segment_id
    where d.id = any(${hidden.map((d) => d.id)})
      and (regexp_replace(vs.key, '#[0-9]+$', '') in (
        select r.place from passage_refs r where r.segment_id = any(${passages as string[]}) and r.name is null and r.document_id = d.id)
        or d.id || ' ' || regexp_replace(vs.key, '#[0-9]+$', '') = any(${said as string[]}))
    order by d.id, vs.ordinal`;
  const out: Array<{ label: string; text: string }> = [];
  let left = PLACES_CHARS;
  for (const r of rows) {
    left -= r.text.length;
    if (left >= 0) out.push(r);
  }
  return out;
}

interface Closed extends Hidden {
  id: string;
}

/** Of these sources, those not shown now, with what would give them away and their passages. */
export async function hiddenOf(documents: readonly string[]) {
  const rows = await sql<(Closed & { audience_id: string })[]>`
    select d.id, d.title, d.rule_no, d.audience_id, coalesce(d.issuer, p.profile->'issuer'->>'value') as issuer,
           array(select jsonb_array_elements_text(p.profile->'applies_to'->'value'->'entities')) as applies,
           coalesce(v.issued_date, v.effective_date)::text as issued
    from documents d left join document_versions v on v.id = d.current_version_id
    left join document_profiles p on p.version_id = d.current_version_id
    where d.id = any(${documents as string[]})`;
  const closed = rows.filter((d) => isKept(d.audience_id));
  const held = await sql<{ document_id: string; id: string; key: string; kind: string; text: string }[]>`
    select s.document_id, s.id, vs.key, s.kind, s.text from segments s join version_segments vs on vs.segment_id = s.id
    where s.document_id = any(${closed.map((d) => d.id)})`;
  const hidden: Closed[] = closed.map((d) => ({
    ...d,
    says: normName(
      held
        .filter((s) => s.document_id === d.id)
        .map((s) => s.text)
        .join(' '),
    ),
    naming: namingOf(
      d.title,
      held.filter((s) => s.document_id === d.id),
    ),
  }));
  return { hidden, ids: hidden.map((d) => d.id), passages: new Set(held.map((s) => s.id)) };
}

/**
 * Texts just written from these sources, in words that do not speak of those that are not shown, and which of their lines
 * read otherwise now. Nothing is asked where every source is shown.
 */
export async function unspoken<const T extends readonly string[]>(
  texts: T,
  on: { documents: readonly string[]; name?: string },
  taskId: string,
  theirs?: (line: string) => boolean,
): Promise<{ texts: { [K in keyof T]: string }; reworded: Map<string, string> }> {
  const { hidden, passages } = await hiddenOf(on.documents);
  if (hidden.length === 0) return { texts: [...texts] as { [K in keyof T]: string }, reworded: new Map() };
  return without(texts, { hidden, passages, evidence: on.documents, name: on.name }, taskId, theirs);
}

/**
 * The same for something new under a title, which has to say something: one no wording was found for is what is left
 * of it, or how the text under it begins. Empty where nothing can be said without the sources.
 */
export async function unspokenUnder(
  title: string,
  text: string,
  on: { documents: readonly string[] },
  taskId: string,
): Promise<{ title: string; text: string }> {
  const { hidden, passages } = await hiddenOf(on.documents);
  if (hidden.length === 0) return { title, text };
  const { texts } = await without([title, text], { hidden, passages, evidence: on.documents }, taskId);
  return { title: texts[0] || titled(title, texts[1], hidden), text: texts[1] };
}
