/**
 * The clauses of an agreement, a licence or a set of terms, as English writes them: numbered one after the other, and
 * each with its name run into the line its text begins on ("7. Limitation of Liability. In no event shall …"). A name
 * printed so stands on no line of its own and was no heading, so the passages of an agreement went by the title over
 * all of them, or by none, and who looked for the clause on liability was shown one of four that said the same of
 * themselves. Each clause opens a passage and goes by its number and its name. Pure.
 */
import { estimateTokens } from '../util/text.ts';
import type { CutLine } from './turns.ts';

const NUMBERED = /^((?:Section|Article|Clause)\s+)?(\d{1,2}(?:\.\d{1,2}){1,2}(?=\.?\s)|\d{1,2}(?=\.\s))\.?\s+(?=\S)/;
/** A name and the text after it: "Term and Termination. This …", "FEES: …", "(목적) 이 약관은 …". */
const NAMED = /^([\p{Lu}“"][^.:;?!]{2,90})[.:](?=\s+(?:[\p{Lu}\p{N}“"‘'([]|\p{Ll}[.)]\s)|\s*$)/u;
const NAMED_KO = /^[(（]([^()（）]{2,30})[)）](?=\s*\S)/;
/** Clauses a text has at the least, and the share of those numbered in a row that have a name. */
const CLAUSES_LEAST = 4;
const HAVE_NAMES = 0.7;
/** A clause says this much, in tokens, taken all together: shorter ones are the items of a list. */
const CLAUSE_SAYS = 45;
const CLAUSE_LEAST = 22;
/** The last of a row has all that follows it: no more of it is counted than this. */
const CLAUSE_MOST = 600;
const NAME_WORDS = 12;
/** A clause without a name goes by how it begins, up to this many letters. */
const BEGINS = 60;

/** Whether words are set as a name is: every one of four letters or more with a capital, and no initial of a person's. */
function setAsName(name: string): boolean {
  const words = name.split(/[\s/,]+/).filter((w) => /\p{L}/u.test(w));
  if (
    !words.length ||
    words.length > NAME_WORDS ||
    !/^[^\p{L}]*\p{Script=Latin}[\p{Script=Latin}'’-]*[^\p{L}]*$/u.test(words[0]!)
  )
    return false;
  if (/[가-힣]/.test(name)) return false;
  if (words.some((w) => /^\p{Lu}$/u.test(w) && w !== 'A' && w !== 'I')) return false;
  return words.every((w) => !/^\p{Ll}[\p{L}-]{3,}/u.test(w) || /^(?:with|from|upon|into|over|under)$/.test(w));
}

interface Clause {
  at: number;
  /** The clause before it in its row, by number and by the list it is an item of. */
  row: string;
  n: number;
  /** Whether its row is one of several of the same kind: the parts of one clause, beside those of the next. */
  part: boolean;
  name?: string;
  /** "Section 8. The Congress shall …": it says that it is one, and needs no name to be known for it. */
  said?: boolean;
}

/** The clause a line opens, if it does: numbered, and with a name where one is run into it or stands alone. */
function clauseAt(l: CutLine, at: number): Clause | undefined {
  const text = l.text.trim();
  const mark = l.table || l.figure || l.heading ? null : NUMBERED.exec(text);
  if (!mark) return undefined;
  const numbers = mark[2]!.split('.').map(Number);
  const rest = text.slice(mark[0].length);
  const run = NAMED.exec(rest)?.[1] ?? (rest.length <= BEGINS && !/[,;]$/.test(rest) ? rest : '');
  const own = setAsName(run) ? run.trim() : NAMED_KO.exec(rest)?.[1];
  const inside = l.nested ?? 0;
  return {
    at,
    row: `${inside}:${mark[1] ? mark[1].trim() : numbers.length}:${numbers.slice(0, -1).join('.')}`,
    n: numbers.at(-1)!,
    part: numbers.length > 1 || inside > 0 || !!mark[1],
    ...(own ? { name: `${text.slice(0, mark[0].length)}${own}` } : {}),
    ...(mark[1] ? { said: true } : {}),
  };
}

/** The lines with each clause marked as what opens a part, by its name; as they are where the text has none. */
export function byClauses(lines: CutLine[]): CutLine[] {
  const before: number[] = [0];
  for (const l of lines) before.push(before.at(-1)! + estimateTokens(l.text));
  const open = new Map<string, Clause[]>();
  const runs: Clause[][] = [];
  for (const [at, l] of lines.entries()) {
    const c = clauseAt(l, at);
    if (!c) continue;
    const run = open.get(c.row);
    if (run && run.at(-1)!.n + 1 === c.n) run.push(c);
    else if (c.n === 1) {
      const begun = [c];
      open.set(c.row, begun);
      runs.push(begun);
    }
  }
  // A row of items inside a clause is numbered from 1 as the clauses are: each is told by itself. The parts of the
  // clauses ("7.1", "7.2") are told all together, for one clause may have two of them and the next none.
  const haveNames = runs.filter((run) => run.filter((c) => c.name || c.said).length >= run.length * HAVE_NAMES);
  const kind = (run: Clause[]) => run[0]!.row.split(':').slice(0, 2).join(':');
  const kinds = new Set(haveNames.filter((run) => run[0]!.part).map(kind));
  const rows = [
    ...haveNames.filter((run) => !run[0]!.part),
    ...[...kinds].map((k) => haveNames.filter((run) => run[0]!.part && kind(run) === k).flat()),
  ];
  const heads = lines.flatMap((l, i) => (l.heading ? [i] : []));
  const called = new Map<number, string>();
  for (const row of rows) {
    if (row.filter((c) => c.name || c.said).length < CLAUSES_LEAST) continue;
    const sizes = row.map((c, k) => {
      const next = row[k + 1]?.at ?? lines.length;
      const to = Math.min(next, heads.find((h) => h > c.at) ?? lines.length);
      return Math.min(CLAUSE_MOST, before[to]! - before[c.at]!);
    });
    if (sizes.reduce((n, x) => n + x, 0) < row.length * CLAUSE_SAYS) continue;
    // Names one under another and nothing under them: contents, or a list of what there is.
    if (sizes.filter((x) => x < CLAUSE_LEAST).length > row.length / 2) continue;
    for (const c of row) {
      const text = lines[c.at]!.text.replace(/\s+/g, ' ').trim();
      called.set(c.at, c.name ?? (text.length > BEGINS ? `${text.slice(0, BEGINS).trimEnd()}…` : text));
    }
  }
  if (!called.size) return lines;
  return lines.map((l, i) => {
    const name = called.get(i);
    return name ? { ...l, apart: true, clause: true, called: name.replace(/\s+/g, ' ') } : l;
  });
}
