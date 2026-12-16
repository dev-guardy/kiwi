/**
 * Three texts put together line by line: what an edit started from (`base`), the edit (`mine`) and
 * the page as it is now (`theirs`). A page's lines are its paragraphs, list items and table rows, so
 * a line is the unit a person recognises.
 *
 * Where only one side changed a stretch of lines, that side is taken; where both changed it the same
 * way, once; where both changed it differently, it is a conflict for a person to settle. Nothing is
 * dropped: every conflict keeps both sides until someone picks.
 *
 * No imports: the server's tests run it as it is (server/test/merge3.test.ts).
 */

export type Block =
  | { kind: 'same'; lines: string[] }
  /** Changed on one side, or on both alike ('both'): `lines` is what the merge has. */
  | { kind: 'mine' | 'theirs' | 'both'; base: string[]; lines: string[] }
  | { kind: 'conflict'; base: string[]; mine: string[]; theirs: string[] };

/** How a conflict was settled: one side, both (mine first), or words of the person's own. */
export type Choice = 'mine' | 'theirs' | 'both' | { text: string };

/** Above this many cells the middle of two texts is not aligned line by line: it counts as one change. */
const MAX_CELLS = 16_000_000;

/** Pairs [i, j] of lines a[i] === b[j] on a longest common subsequence, in order. */
export function matches(a: string[], b: string[]): Array<[number, number]> {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: Array<[number, number]> = [];
  for (let i = 0; i < start; i++) out.push([i, i]);
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n * m <= MAX_CELLS) {
    // Lengths of the common subsequence of the suffixes, row by row.
    const w = m + 1;
    const len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        len[i * w + j] =
          a[start + i] === b[start + j]
            ? len[(i + 1) * w + j + 1]! + 1
            : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        out.push([start + i, start + j]);
        i++;
        j++;
      } else if (len[(i + 1) * w + j]! >= len[i * w + j + 1]!) i++;
      else j++;
    }
  }
  for (let k = 0; k < a.length - endA; k++) out.push([endA + k, endB + k]);
  return out;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The three texts as blocks, in order. */
export function merge3(base: string[], mine: string[], theirs: string[]): Block[] {
  const toMine = new Map(matches(base, mine));
  const toTheirs = new Map(matches(base, theirs));
  const blocks: Block[] = [];
  const push = (b: Block) => {
    const last = blocks.at(-1);
    if (b.kind === 'same' && last?.kind === 'same') last.lines.push(...b.lines);
    else if (b.kind !== 'same' || b.lines.length) blocks.push(b);
  };
  let i = 0;
  let j = 0;
  let k = 0;
  const chunk = (i1: number, j1: number, k1: number) => {
    const b = base.slice(i, i1);
    const x = mine.slice(j, j1);
    const y = theirs.slice(k, k1);
    if (b.length || x.length || y.length) {
      if (same(x, b)) push(same(y, b) ? { kind: 'same', lines: b } : { kind: 'theirs', base: b, lines: y });
      else if (same(y, b)) push({ kind: 'mine', base: b, lines: x });
      else if (same(x, y)) push({ kind: 'both', base: b, lines: x });
      else push({ kind: 'conflict', base: b, mine: x, theirs: y });
    }
  };
  // A line of the base that both sides kept, after where each side stands, is ground both agree on.
  for (let at = 0; at < base.length; at++) {
    const jm = toMine.get(at);
    const kt = toTheirs.get(at);
    if (jm === undefined || kt === undefined || jm < j || kt < k) continue;
    chunk(at, jm, kt);
    push({ kind: 'same', lines: [base[at]!] });
    i = at + 1;
    j = jm + 1;
    k = kt + 1;
  }
  chunk(base.length, mine.length, theirs.length);
  return blocks;
}

/** The merged lines, with each conflict settled as chosen (by its index in `blocks`). `open`: conflicts left unsettled, written as mine. */
export function resolve(blocks: Block[], choices: ReadonlyMap<number, Choice>): { lines: string[]; open: number } {
  const lines: string[] = [];
  let open = 0;
  for (const [n, b] of blocks.entries()) {
    if (b.kind !== 'conflict') {
      lines.push(...b.lines);
      continue;
    }
    const c = choices.get(n);
    if (!c) open++;
    if (typeof c === 'object') lines.push(...(c.text ? c.text.split('\n') : []));
    else if (c === 'theirs') lines.push(...b.theirs);
    else if (c === 'both') lines.push(...b.mine, ...b.theirs.filter((l) => !b.mine.includes(l)));
    else lines.push(...b.mine);
  }
  return { lines, open };
}

/** A single value (the lead paragraph) put together the same way: one block. */
export function merge1(base: string, mine: string, theirs: string): Block {
  if (mine === base)
    return theirs === base ? { kind: 'same', lines: [base] } : { kind: 'theirs', base: [base], lines: [theirs] };
  if (theirs === base || theirs === mine)
    return { kind: theirs === mine ? 'both' : 'mine', base: [base], lines: [mine] };
  return { kind: 'conflict', base: [base], mine: [mine], theirs: [theirs] };
}

export const conflicts = (blocks: Block[]) => blocks.filter((b) => b.kind === 'conflict').length;
