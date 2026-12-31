/**
 * What a proposal changes, in the two forms a reviewer needs it in.
 *
 * Hunks: the text cut where it differs from the page, so that a person can take some changes and
 * leave others (approve in part). The cut is made here, once, and the app draws the same hunks it
 * sends back by number: what is published is put together from the stored texts, never from text
 * the browser sent.
 *
 * Claims: the statements the proposal adds and takes away, one sentence each, with the passages
 * each cites. A sentence is known by its words (without citations, marks or list markers), so a
 * claim that merely moved, or whose citation was pointed at a newer edition, is neither added nor
 * removed. Claims are also how a rejection is remembered beyond the very same inputs: the claims
 * a rejected proposal added (or removed) are kept with it, and a later proposal that changes
 * nothing but those is the same change again (proposals.ts).
 */
import { fencesOf } from '../util/code.ts';
import { shortHash } from '../util/ids.ts';
import { isTombstone, MARK, sentencesOf as sentences } from './markup.ts';

export interface PageText {
  title: string;
  summary: string;
  body: string;
}

export type HunkPart = 'title' | 'summary' | 'body';

/** A run of the text: the same on both sides, or changed (`before` empty: added; `after` empty: removed). */
export interface Hunk {
  /** Its number, counted over the whole proposal; changed hunks are taken by it. */
  i: number;
  part: HunkPart;
  kind: 'same' | 'change';
  before: string;
  after: string;
}

/** Past this many line pairs a body is not compared line by line: what lies between the common start and end is one change. */
const MAX_CELLS = 4_000_000;

type Op = { kind: 'same' | 'del' | 'add'; line: string };

/** The lines of `a` and `b` as kept, removed and added: the longest common subsequence, after the common start and end are set aside. */
export function lineDiff(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: Op[] = a.slice(0, start).map((line) => ({ kind: 'same', line }));
  const tail: Op[] = a.slice(endA).map((line) => ({ kind: 'same', line }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  if (x.length * y.length > MAX_CELLS)
    return [
      ...head,
      ...x.map((line) => ({ kind: 'del' as const, line })),
      ...y.map((line) => ({ kind: 'add' as const, line })),
      ...tail,
    ];
  // lcs[i][j]: the longest common run of x[i..] and y[j..].
  const w = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      lcs[i * w + j] =
        x[i] === y[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  const mid: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      mid.push({ kind: 'same', line: x[i++]! });
      j++;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) mid.push({ kind: 'del', line: x[i++]! });
    else mid.push({ kind: 'add', line: y[j++]! });
  }
  while (i < x.length) mid.push({ kind: 'del', line: x[i++]! });
  while (j < y.length) mid.push({ kind: 'add', line: y[j++]! });
  return [...head, ...mid, ...tail];
}

/**
 * The body cut into hunks. A blank line that stands alone between two changes joins them: a
 * paragraph rewritten line by line is one change to take or leave, not three.
 */
function bodyHunks(before: string, after: string): Array<Omit<Hunk, 'i' | 'part'>> {
  const ops = lineDiff(before.split('\n'), after.split('\n'));
  const out: Array<{ kind: 'same' | 'change'; before: string[]; after: string[] }> = [];
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k]!;
    const kind = op.kind === 'same' ? 'same' : 'change';
    // A blank kept line between two changes is part of the change around it.
    const bridge =
      op.kind === 'same' &&
      op.line.trim() === '' &&
      out.at(-1)?.kind === 'change' &&
      ops[k + 1] &&
      ops[k + 1]!.kind !== 'same';
    const last = out.at(-1);
    if (bridge) {
      last!.before.push(op.line);
      last!.after.push(op.line);
      continue;
    }
    if (!last || last.kind !== kind) out.push({ kind, before: [], after: [] });
    const cur = out.at(-1)!;
    if (op.kind !== 'add') cur.before.push(op.line);
    if (op.kind !== 'del') cur.after.push(op.line);
  }
  return out.map((h) => ({ kind: h.kind, before: h.before.join('\n'), after: h.after.join('\n') }));
}

/** The proposal against the page, as hunks; against nothing (a page not written yet), one hunk of each part. */
export function hunksOf(before: PageText | null, after: PageText): Hunk[] {
  const out: Hunk[] = [];
  const push = (part: HunkPart, h: Omit<Hunk, 'i' | 'part'>) => out.push({ i: out.length, part, ...h });
  const b = before ?? { title: '', summary: '', body: '' };
  push('title', { kind: b.title === after.title ? 'same' : 'change', before: b.title, after: after.title });
  push('summary', { kind: b.summary === after.summary ? 'same' : 'change', before: b.summary, after: after.summary });
  for (const h of bodyHunks(b.body, after.body)) push('body', h);
  return out;
}

/** The changed hunks' numbers. */
export const changedHunks = (hunks: Hunk[]): number[] => hunks.filter((h) => h.kind === 'change').map((h) => h.i);

/**
 * The page with the changes taken and the rest as it was. A body that loses every line it had is
 * not a page; the caller checks for that. Runs of blank lines left where a hunk was dropped are closed up.
 */
export function compose(hunks: Hunk[], take: Set<number>): PageText {
  const pick = (h: Hunk) => (h.kind === 'same' || take.has(h.i) ? h.after : h.before);
  const of = (part: HunkPart) => hunks.filter((h) => h.part === part);
  const body = of('body')
    .map(pick)
    .filter((s, k, all) => s !== '' || (k > 0 && k < all.length - 1))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title: of('title').map(pick).join(''), summary: of('summary').map(pick).join(''), body };
}

// ───────────────────────── claims ─────────────────────────

export interface Claim {
  /** Its identity: the words, without citations, marks, list markers or spacing. */
  key: string;
  /** The sentence as a person reads it: markup taken out, citations kept apart in `cites`. */
  text: string;
  /** Passages it cites: its own, or, when it has none, those that close its line (one citation often covers the sentences before it). */
  cites: string[];
}

const CITE = /\[@([a-z0-9_]+)\]/g;
const EMBED_LINE = /^\s*(?:[-*+]\s+)?\{\{원문:[^}]+\}\}\s*$/;

/** Words a reader reads: wiki links shown by their text, emphasis and table pipes gone. */
export const plain = (s: string) =>
  s
    .replace(MARK, '')
    .replace(CITE, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/^ · | · $/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A sentence's key: lower-cased words and digits only, so spacing and punctuation do not make a new claim. */
export const claimKey = (sentence: string): string => {
  const words = plain(sentence)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
  return words ? shortHash(words, 16) : '';
};

/** Sentences of one line (shape.ts), each with the citations that follow it. */
function sentencesOf(line: string): Array<{ raw: string; cites: string[] }> {
  const out = sentences(line, { marksApart: true }).map((raw) => ({
    raw,
    cites: [...raw.matchAll(CITE)].map((c) => c[1]!),
  }));
  // A sentence with no citation of its own leans on the next one in its line that has some.
  for (let k = out.length - 2; k >= 0; k--) if (out[k]!.cites.length === 0) out[k]!.cites = out[k + 1]!.cites;
  return out;
}

/** The claims of a text (lead and body): every sentence that says something. Headings, embeds, table rules, code and struck lines say nothing here. */
export function claimsOf(t: Pick<PageText, 'summary' | 'body'>): Claim[] {
  const out: Claim[] = [];
  const seen = new Set<string>();
  const lines = [t.summary, ...t.body.split('\n')];
  const code = fencesOf(lines);
  for (const [at, line] of lines.entries()) {
    if (code[at]) continue;
    const s = line.trim();
    if (!s || /^#{1,6}\s/.test(s) || /^\|?\s*:?-{2,}/.test(s) || EMBED_LINE.test(s) || isTombstone(s) || /^>/.test(s))
      continue;
    // The bold line above a passage shown whole names it (compile/write/build.ts).
    if (/^\*\*[^*]+\*\*$/.test(s) && EMBED_LINE.test(lines.slice(at + 1).find((l) => l.trim()) ?? '')) continue;
    for (const { raw, cites } of sentencesOf(s)) {
      const text = plain(raw);
      const key = claimKey(raw);
      // A label ("비고", "해당 없음") is not a claim; neither is the same sentence twice.
      if (!key || text.replace(/[^\p{L}\p{N}]/gu, '').length < 6 || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, text, cites: [...new Set(cites)] });
    }
  }
  return out;
}

/** What the proposal adds and takes away, claim by claim. Against no page, every claim is added. */
export function claimChange(
  before: Pick<PageText, 'summary' | 'body'> | null,
  after: Pick<PageText, 'summary' | 'body'>,
): { added: Claim[]; removed: Claim[] } {
  const was = before ? claimsOf(before) : [];
  const now = claimsOf(after);
  const wasKeys = new Set(was.map((c) => c.key));
  const nowKeys = new Set(now.map((c) => c.key));
  return { added: now.filter((c) => !wasKeys.has(c.key)), removed: was.filter((c) => !nowKeys.has(c.key)) };
}

/** The most claims kept with a rejection: enough to know the change again, not a copy of the page. */
export const CLAIMS_KEPT = 200;
