/**
 * Two versions of a text set against each other the way a reviewer reads them: section with
 * section, paragraph with paragraph, sentence with sentence, and only inside a changed sentence
 * word with word. A sentence the two share is a sentence the same; a paragraph that now says
 * something else altogether is one removed and one added, not a puzzle of fragments. Where the
 * text shows what kind of change it is (one number for another, a citation gone, a sentence that
 * moved, the same words in another form), the change is named; where it does not, nothing is said.
 *
 * Pure and free of the app: a page's two revisions are compared from their stored text
 * (`comparePages`), a source's two versions passage by passage (`comparePassages`), and
 * components/TextDiff.tsx draws either.
 */
import { diffArrays } from 'diff';

/** A piece of text: a word, a number, a space, any other sign, a table's cell rule, or a citation or quotation of a passage (`t` its id). */
export interface Token {
  k: 'word' | 'num' | 'space' | 'sign' | 'rule' | 'cite' | 'quote';
  t: string;
}

interface Sentence {
  tokens: Token[];
  /** What it says: its words, numbers and citations, spaces closed up. */
  key: string;
}

/** A heading, a paragraph, a list item or a table row. */
interface Block {
  kind: 'heading' | 'para' | 'item' | 'row';
  /** What sets it off: a heading's level ("##"), a list item's marker ("-", "1."), a quoted paragraph's ">". */
  mark: string;
  sentences: Sentence[];
  key: string;
  /** How it is written: its line with the markup that changes only the look (emphasis, links, markers). */
  look: string;
}

interface Section {
  heading: Block | null;
  blocks: Block[];
}

/** The kinds of change the text itself shows. */
export type Kind = 'citeGone' | 'number' | 'citeRenewed' | 'citeNew' | 'moved' | 'format';
const KIND_ORDER: Kind[] = ['citeGone', 'number', 'citeRenewed', 'citeNew', 'moved', 'format'];

export interface Run {
  op: 'same' | 'del' | 'ins';
  tokens: Token[];
}

export interface SentenceDiff {
  /** `edit`: in both, its words compared; `del`/`ins`: only in the old or the new text. */
  op: 'same' | 'edit' | 'del' | 'ins';
  runs: Run[];
  key: string;
  kinds: Kind[];
  /** Citations the sentence lost that its paragraph no longer has anywhere (`citeGone`). */
  gone: string[];
  /** Citations taken out and put in (for the paragraph to judge). */
  out: string[];
  in: string[];
}

export interface BlockDiff {
  op: 'same' | 'edit' | 'del' | 'ins';
  old: Block | null;
  new: Block | null;
  sentences: SentenceDiff[];
  /** Kinds said of the whole paragraph: the same words in another form, or the paragraph moved. */
  kinds: Kind[];
}

export interface SectionDiff {
  op: 'same' | 'edit' | 'del' | 'ins';
  /** Null for what comes before the first heading (`part` says what it is). */
  heading: BlockDiff | null;
  blocks: BlockDiff[];
  part?: 'lead' | 'title';
}

// ───────── reading ─────────

/** Page markup that is bookkeeping, not text: amendment marks and the working behind a computed number. */
const AMEND = /\{\{(?:개정|신설|삭제):[a-z0-9_]+\}\}/g;
const CALC = /\{\{계산:[^}]*\}\}/g;
/** A line that stands for one removed with its source: not text either (util.ts stripMarkup). */
const TOMBSTONE = /^\s*(?:(?:[-*+]|\d{1,2}[.)])\s+)?\{\{삭제:[a-z0-9_]+\}\}\s*$/;
const MARKS = /\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g;
const PIECES = /(\d+(?:[.,]\d+)*)|([\p{L}\p{M}]+)|(\s+)|(│)|([\s\S])/gu;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}[\s|:-]*$/;

function pieces(text: string, out: Token[]): void {
  for (const m of text.matchAll(PIECES))
    out.push({ k: m[1] ? 'num' : m[2] ? 'word' : m[3] ? 'space' : m[4] ? 'rule' : 'sign', t: m[0] });
}

/**
 * A page's stored line without its bookkeeping, and with its citations placed as the page places
 * them (ArticleBody.tsx toMarkdown): after the full stop, against the word before them. Two
 * wordings that differ only there read the same.
 */
const placed = (line: string): string =>
  line
    .replace(AMEND, '')
    .replace(CALC, '')
    .replace(
      /((?:[ \t]*\[@[a-z0-9_]+\])+)[ \t]*([.,])(?=\s|$|\|)/g,
      (_, marks: string, stop: string) => `${stop}${marks.replace(/[ \t]+/g, '')}`,
    )
    .replace(/([^\s|])[ \t]+(?=\[@[a-z0-9_]+\])/g, '$1');

/** A line as it reads, in pieces. With `markup`, a page's stored line: citations are kept, each one piece. */
function tokensOf(line: string, markup: boolean): Token[] {
  const out: Token[] = [];
  if (!markup) {
    pieces(line, out);
    return out;
  }
  const text = placed(line);
  const plain = (s: string) =>
    pieces(
      s
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/\*\*|__|`/g, ''),
      out,
    );
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    plain(text.slice(at, m.index));
    out.push(m[1] ? { k: 'cite', t: m[1] } : { k: 'quote', t: m[2]! });
    at = m.index + m[0].length;
  }
  plain(text.slice(at));
  return out;
}

const textOf = (x: Token): string =>
  x.k === 'space' ? ' ' : x.k === 'cite' ? `[@${x.t}]` : x.k === 'quote' ? `{{원문:${x.t}}}` : x.t;
const keyOf = (tokens: Token[]): string => tokens.map(textOf).join('').trim();

const STOPS = new Set(['.', '!', '?', '。', '…']);
const CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '」', '』', '》', '〉']);

/**
 * A paragraph's sentences. A stop ends one when a space follows it (after its closing marks and
 * citations); not after a number, so "2026. 3. 2." is a date and "1." a numbered point.
 */
function sentencesOf(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  let cur: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const x = tokens[i]!;
    cur.push(x);
    const before = cur.at(-2);
    if (x.k !== 'sign' || !STOPS.has(x.t) || !before || before.k === 'num' || before.k === 'space') continue;
    let j = i + 1;
    const tail = (y: Token | undefined) =>
      !!y && (y.k === 'cite' || (y.k === 'sign' && (CLOSERS.has(y.t) || STOPS.has(y.t))));
    while (tail(tokens[j])) cur.push(tokens[j++]!);
    if (j < tokens.length && tokens[j]!.k !== 'space') {
      i = j - 1;
      continue;
    }
    while (tokens[j]?.k === 'space') cur.push(tokens[j++]!);
    out.push(cur);
    cur = [];
    i = j - 1;
  }
  if (cur.length) out.push(cur);
  return out;
}

function blockOf(kind: Block['kind'], mark: string, content: string, line: string, markup: boolean): Block {
  const tokens = tokensOf(content, markup);
  const sentences = (kind === 'para' || kind === 'item' ? sentencesOf(tokens) : [tokens])
    .map((s) => ({ tokens: s, key: keyOf(s) }))
    .filter((s) => s.key);
  return {
    kind,
    mark,
    sentences,
    // A heading is not a paragraph of the same words, nor a table row; a list item may be (a format change).
    key: `${kind === 'heading' ? 'h' : kind === 'row' ? 'r' : 'p'}|${sentences.map((s) => s.key).join(' ')}`,
    // A list renumbered because an item was put in above is not a change of the items below it.
    look: `${kind}|${(markup ? placed(line) : line)
      .replace(/^(\s*)\d{1,3}([.)])/, (_, space: string, stop: string) => `${space}1${stop}`)
      .replace(/\s+/g, ' ')
      .trim()}`,
  };
}

/** A table row as it reads: its cells with a rule between them. */
const cells = (line: string): string =>
  line
    .trim()
    .replace(/^\|\s*|\s*\|$/g, '')
    .split(/\s*\|\s*/)
    .join(' │ ');

/** A page's stored text (its lead, a blank line, its body) as sections, each under its heading. */
function pageSections(text: string): Section[] {
  const sections: Section[] = [{ heading: null, blocks: [] }];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim() || TABLE_RULE.test(line) || TOMBSTONE.test(line)) continue;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      sections.push({ heading: blockOf('heading', h[1]!, h[2]!, line, true), blocks: [] });
      continue;
    }
    const at = sections.at(-1)!;
    const item = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    const quote = /^\s*>\s?(.*)$/.exec(line);
    const block = TABLE_ROW.test(line)
      ? blockOf('row', '', cells(line), line, true)
      : item
        ? blockOf('item', item[1]!, item[2]!, line, true)
        : quote
          ? blockOf('para', '>', quote[1]!, line, true)
          : blockOf('para', '', line, line, true);
    if (block.sentences.length) at.blocks.push(block);
  }
  return sections[0]!.blocks.length ? sections : sections.slice(1);
}

/** A source's passage: its label as the heading, its lines as paragraphs (the label is not repeated when the text starts with it). */
function passageSection(p: { label: string; text: string }): Section {
  const label = p.label.trim();
  const text = label && p.text.startsWith(label) ? p.text.slice(label.length) : p.text;
  const blocks: Block[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim() || TABLE_RULE.test(line)) continue;
    const block = TABLE_ROW.test(line)
      ? blockOf('row', '', cells(line), line, false)
      : blockOf('para', '', line.trim(), line, false);
    if (block.sentences.length) blocks.push(block);
  }
  return { heading: label ? blockOf('heading', '', label, label, false) : null, blocks };
}

// ───────── likeness ─────────

/** Letter pairs of a text's words and numbers (a short word stands as itself): what two wordings have in common, Korean endings and all. */
const gramCache = new WeakMap<object, Map<string, number>>();
function grams(owner: object, tokens: Token[]): Map<string, number> {
  let m = gramCache.get(owner);
  if (m) return m;
  m = new Map();
  for (const x of tokens) {
    if (x.k !== 'word' && x.k !== 'num') continue;
    const w = x.t.toLowerCase();
    if (w.length < 2) m.set(w, (m.get(w) ?? 0) + 1);
    else
      for (let i = 0; i + 1 < w.length; i++) {
        const g = w.slice(i, i + 2);
        m.set(g, (m.get(g) ?? 0) + 1);
      }
  }
  gramCache.set(owner, m);
  return m;
}

/** How alike two bags of letter pairs are, from 0 to 1 (Dice). */
function likeness(a: Map<string, number>, b: Map<string, number>): number {
  let na = 0;
  let nb = 0;
  let common = 0;
  for (const v of a.values()) na += v;
  for (const v of b.values()) nb += v;
  if (na + nb === 0) return 0;
  for (const [g, v] of a) common += Math.min(v, b.get(g) ?? 0);
  return (2 * common) / (na + nb);
}

const blockTokens = (b: Block) => b.sentences.flatMap((s) => s.tokens);
const sentenceLike = (a: Sentence, b: Sentence) => likeness(grams(a, a.tokens), grams(b, b.tokens));
/** Two paragraphs are alike by their letters, and at least alike enough to pair when one of their sentences is the same. */
const blockLike = (a: Block, b: Block) => {
  if (a.kind === 'heading' || b.kind === 'heading' || (a.kind === 'row') !== (b.kind === 'row')) return 0;
  const like = likeness(grams(a, blockTokens(a)), grams(b, blockTokens(b)));
  const keys = new Set(a.sentences.filter((s) => said(s.tokens) >= MOVED_LEAST).map((s) => s.key));
  return b.sentences.some((s) => keys.has(s.key)) ? Math.max(like, BLOCK_LIKE) : like;
};
const sectionLike = (a: Section, b: Section) =>
  Math.max(
    a.heading && b.heading
      ? likeness(grams(a.heading, blockTokens(a.heading)), grams(b.heading, blockTokens(b.heading)))
      : 0,
    likeness(grams(a, a.blocks.flatMap(blockTokens)), grams(b, b.blocks.flatMap(blockTokens))),
  );

/** Sentences paired from about this alike; paragraphs a little less, since a paragraph keeps its other sentences. */
const SENTENCE_LIKE = 0.5;
const BLOCK_LIKE = 0.45;
const SECTION_LIKE = 0.5;
/** A pair whose words are less than this share unchanged is shown as removed and added, not as a word puzzle. */
const KEPT_SHARE = 0.4;
/** A sentence of at least this many letters is one to recognise elsewhere: kept in a paragraph, or moved. */
const MOVED_LEAST = 8;

// ───────── alignment ─────────

type Gap<T> = { a: T[]; b: T[] };

/** The longest run of equal keys the two lists share, in order, with what lies between as gaps. */
function anchored<T>(a: T[], b: T[], key: (x: T) => string): Array<[T, T] | Gap<T>> {
  const out: Array<[T, T] | Gap<T>> = [];
  let gap: Gap<T> = { a: [], b: [] };
  const flush = () => {
    if (gap.a.length || gap.b.length) out.push(gap);
    gap = { a: [], b: [] };
  };
  let i = 0;
  let j = 0;
  for (const p of diffArrays(a.map(key), b.map(key))) {
    const n = p.value.length;
    if (p.removed) {
      gap.a.push(...a.slice(i, i + n));
      i += n;
    } else if (p.added) {
      gap.b.push(...b.slice(j, j + n));
      j += n;
    } else {
      flush();
      for (let k = 0; k < n; k++) out.push([a[i + k]!, b[j + k]!]);
      i += n;
      j += n;
    }
  }
  flush();
  return out;
}

/** Above this many candidate pairs in one gap, nothing in it is paired: the two are too unlike to puzzle over. */
const MAX_PAIRS = 10_000;

/**
 * The pairing of two runs that keeps their order and is most alike in all, from pairs at least
 * `least` alike; what is left is removed (old) or added (new), each where it stood.
 */
function pairUp<T>(a: T[], b: T[], like: (x: T, y: T) => number, least: number): Array<[T | null, T | null]> {
  const n = a.length;
  const m = b.length;
  if (!n || !m || n * m > MAX_PAIRS)
    return [...a.map((x): [T, null] => [x, null]), ...b.map((y): [null, T] => [null, y])];
  const s = a.map((x) =>
    b.map((y) => {
      const v = like(x, y);
      return v >= least ? v : 0;
    }),
  );
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const here = s[i]![j]!;
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, here ? here + best[i + 1]![j + 1]! : 0);
    }
  const out: Array<[T | null, T | null]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const here = s[i]![j]!;
    if (here && best[i]![j] === here + best[i + 1]![j + 1]!) out.push([a[i++]!, b[j++]!]);
    else if (best[i]![j] === best[i + 1]![j]) out.push([a[i++]!, null]);
    else out.push([null, b[j++]!]);
  }
  while (i < n) out.push([a[i++]!, null]);
  while (j < m) out.push([null, b[j++]!]);
  return out;
}

// ───────── words ─────────

type Group = { same: Token[] } | { del: Token[]; ins: Token[] };
const wordKey = (x: Token) => (x.k === 'space' ? ' ' : `${x.k}:${x.t}`);
const size = (tokens: Token[]) => tokens.reduce((n, x) => n + (x.k === 'cite' || x.k === 'quote' ? 2 : x.t.length), 0);
/** Letters, digits and citations: what a sentence says, without its spaces and signs. */
const said = (tokens: Token[]) =>
  tokens.reduce(
    (n, x) => n + (x.k === 'word' || x.k === 'num' ? x.t.length : x.k === 'cite' || x.k === 'quote' ? 2 : 0),
    0,
  );
const isChange = (g: Group | undefined): g is { del: Token[]; ins: Token[] } => !!g && 'del' in g;

/** Two sentences word by word, in runs of the same and the changed. */
function wordGroups(a: Token[], b: Token[]): Group[] {
  const groups: Group[] = [];
  const change = () => {
    const last = groups.at(-1);
    if (isChange(last)) return last;
    const g = { del: [] as Token[], ins: [] as Token[] };
    groups.push(g);
    return g;
  };
  let i = 0;
  let j = 0;
  for (const p of diffArrays(a.map(wordKey), b.map(wordKey))) {
    const n = p.value.length;
    if (p.removed) {
      change().del.push(...a.slice(i, i + n));
      i += n;
    } else if (p.added) {
      change().ins.push(...b.slice(j, j + n));
      j += n;
    } else {
      groups.push({ same: b.slice(j, j + n) });
      i += n;
      j += n;
    }
  }
  // A few same letters between two changes are part of one change, so that a rewritten phrase reads
  // as one and not as a comb of fragments: the equality shorter than the edits on both sides of it,
  // or only spaces and signs (diff-match-patch's semantic cleanup). A citation is never folded in.
  for (let k = 1; k + 1 < groups.length; k++) {
    const l = groups[k - 1];
    const e = groups[k]!;
    const r = groups[k + 1];
    if (!isChange(l) || isChange(e) || !isChange(r)) continue;
    if (e.same.some((x) => x.k === 'cite' || x.k === 'quote' || x.k === 'rule')) continue;
    const filler = e.same.every((x) => x.k === 'space' || x.k === 'sign');
    const n = size(e.same);
    if (!filler && (n > Math.max(size(l.del), size(l.ins)) || n > Math.max(size(r.del), size(r.ins)))) continue;
    groups.splice(k - 1, 3, { del: [...l.del, ...e.same, ...r.del], ins: [...l.ins, ...e.same, ...r.ins] });
    k = 0;
  }
  // Spaces alone are not a change (a sentence that now has another after it ends in one).
  return groups.map((g) =>
    isChange(g) && [...g.del, ...g.ins].every((x) => x.k === 'space') ? { same: g.ins.length ? g.ins : g.del } : g,
  );
}

const cites = (tokens: Token[]) => tokens.filter((x) => x.k === 'cite').map((x) => x.t);

function same(s: Sentence): SentenceDiff {
  return { op: 'same', runs: [{ op: 'same', tokens: s.tokens }], key: s.key, kinds: [], gone: [], out: [], in: [] };
}
function only(op: 'del' | 'ins', s: Sentence): SentenceDiff {
  return { op, runs: [{ op, tokens: s.tokens }], key: s.key, kinds: [], gone: [], out: [], in: [] };
}

/** A sentence in both texts, word by word; null when too little of it is left to be the same sentence. */
function edited(a: Sentence, b: Sentence): SentenceDiff | null {
  const groups = wordGroups(a.tokens, b.tokens);
  const kept = groups.reduce((n, g) => n + (isChange(g) ? 0 : said(g.same)), 0);
  const whole = Math.max(said(a.tokens), said(b.tokens));
  if (whole > 0 && kept / whole < KEPT_SHARE) return null;
  const runs: Run[] = [];
  const kinds: Kind[] = [];
  const out = new Set<string>();
  const put = new Set<string>();
  for (const g of groups) {
    if (!isChange(g)) {
      runs.push({ op: 'same', tokens: g.same });
      continue;
    }
    if (g.del.length) runs.push({ op: 'del', tokens: g.del });
    if (g.ins.length) runs.push({ op: 'ins', tokens: g.ins });
    // One number for another: a figure, a date, an article's number.
    if (g.del.some((x) => x.k === 'num') && g.ins.some((x) => x.k === 'num') && !kinds.includes('number'))
      kinds.push('number');
    for (const id of cites(g.del)) out.add(id);
    for (const id of cites(g.ins)) put.add(id);
  }
  return {
    op: 'edit',
    runs,
    key: b.key,
    kinds,
    gone: [],
    out: [...out].filter((id) => !put.has(id)),
    in: [...put].filter((id) => !out.has(id)),
  };
}

function sentenceDiffs(a: Sentence[], b: Sentence[]): SentenceDiff[] {
  const out: SentenceDiff[] = [];
  for (const part of anchored(a, b, (s) => s.key)) {
    if (Array.isArray(part)) {
      out.push(same(part[1]));
      continue;
    }
    for (const [x, y] of pairUp(part.a, part.b, sentenceLike, SENTENCE_LIKE)) {
      const e = x && y ? edited(x, y) : null;
      if (e) out.push(e);
      else {
        if (x) out.push(only('del', x));
        if (y) out.push(only('ins', y));
      }
    }
  }
  return out;
}

// ───────── paragraphs and sections ─────────

/** Says which passage a citation is of, the same for a passage in an older and a newer version of its source. */
export type PassageOf = (id: string) => string | undefined;

const blockOnly = (op: 'del' | 'ins', b: Block): BlockDiff => ({
  op,
  old: op === 'del' ? b : null,
  new: op === 'ins' ? b : null,
  sentences: b.sentences.map((s) => only(op, s)),
  kinds: [],
});

/**
 * Which citations the paragraph lost and gained. A citation that left one sentence for another of
 * the same paragraph is neither; one that now points to the same passage in the newer version of its
 * source is renewed, not lost.
 */
function judgeCitations(a: Block, b: Block, sentences: SentenceDiff[], passage?: PassageOf): void {
  const before = new Set(a.sentences.flatMap((s) => cites(s.tokens)));
  const after = new Set(b.sentences.flatMap((s) => cites(s.tokens)));
  const edits = sentences.filter((s) => s.op === 'edit');
  // Renewed: a citation swapped for the same passage in a newer version of its source, in the same
  // sentence first, then anywhere in the paragraph.
  const renewed = new Map<SentenceDiff, Set<string>>();
  const renew = (s: SentenceDiff, id: string) => renewed.set(s, new Set([...(renewed.get(s) ?? []), id]));
  const isRenewed = (s: SentenceDiff, id: string) => !!renewed.get(s)?.has(id);
  const lost = () =>
    edits.flatMap((s) => s.out.filter((id) => !isRenewed(s, id) && !after.has(id)).map((id) => ({ s, id })));
  const gained = () =>
    edits.flatMap((s) => s.in.filter((id) => !isRenewed(s, id) && !before.has(id)).map((id) => ({ s, id })));
  if (passage) {
    for (const s of edits)
      for (const o of s.out) {
        const p = passage(o);
        const n = p && s.in.find((x) => !isRenewed(s, x) && passage(x) === p);
        if (!n || isRenewed(s, o)) continue;
        renew(s, o);
        renew(s, n);
      }
    const taken = gained();
    for (const l of lost()) {
      const p = passage(l.id);
      const g = p && taken.find((x) => !isRenewed(x.s, x.id) && passage(x.id) === p);
      if (!g) continue;
      renew(l.s, l.id);
      renew(g.s, g.id);
    }
  }
  const gone = lost();
  const fresh = gained();
  for (const s of edits) {
    s.gone = gone.filter((x) => x.s === s).map((x) => x.id);
    if (s.gone.length) s.kinds.push('citeGone');
    if (renewed.has(s)) s.kinds.push('citeRenewed');
    if (fresh.some((x) => x.s === s)) s.kinds.push('citeNew');
    s.kinds.sort((x, y) => KIND_ORDER.indexOf(x) - KIND_ORDER.indexOf(y));
  }
}

/** Two paragraphs taken for one: the same, the same in another form, edited, or (sharing nothing) one removed and one added. */
function blockDiffs(a: Block, b: Block, passage?: PassageOf): BlockDiff[] {
  if (a.key === b.key)
    return [
      {
        op: 'same',
        old: a,
        new: b,
        sentences: b.sentences.map(same),
        kinds: a.look !== b.look ? ['format'] : [],
      },
    ];
  const sentences = sentenceDiffs(a.sentences, b.sentences);
  if (!sentences.some((s) => s.op === 'same' || s.op === 'edit')) return [blockOnly('del', a), blockOnly('ins', b)];
  judgeCitations(a, b, sentences, passage);
  return [{ op: 'edit', old: a, new: b, sentences, kinds: [] }];
}

/** A heading in both versions: as for a paragraph, but always one row, however much of it changed. */
function headingDiff(a: Block, b: Block): BlockDiff {
  const [d] = blockDiffs(a, b);
  if (d && (d.op === 'same' || d.op === 'edit') && d.sentences.length) return d;
  const s = { op: 'edit' as const, key: b.key, kinds: [], gone: [], out: [], in: [] };
  const runs: Run[] = [
    { op: 'del', tokens: a.sentences.flatMap((x) => x.tokens) },
    { op: 'ins', tokens: b.sentences.flatMap((x) => x.tokens) },
  ];
  return { op: 'edit', old: a, new: b, sentences: [{ ...s, runs }], kinds: [] };
}

const changedBlock = (d: BlockDiff) => d.op !== 'same' || d.kinds.length > 0;

function sectionDiff(a: Section | null, b: Section | null, passage?: PassageOf): SectionDiff {
  if (!a || !b) {
    const s = (a ?? b)!;
    const op = a ? 'del' : 'ins';
    return { op, heading: s.heading && blockOnly(op, s.heading), blocks: s.blocks.map((x) => blockOnly(op, x)) };
  }
  const heading =
    a.heading && b.heading
      ? headingDiff(a.heading, b.heading)
      : (a.heading && blockOnly('del', a.heading)) || (b.heading && blockOnly('ins', b.heading));
  const blocks: BlockDiff[] = [];
  for (const part of anchored(a.blocks, b.blocks, (x) => x.key)) {
    if (Array.isArray(part)) blocks.push(...blockDiffs(part[0], part[1], passage));
    else
      for (const [x, y] of pairUp(part.a, part.b, blockLike, BLOCK_LIKE))
        blocks.push(...(x && y ? blockDiffs(x, y, passage) : [blockOnly(x ? 'del' : 'ins', (x ?? y)!)]));
  }
  const changed = (heading && changedBlock(heading)) || blocks.some(changedBlock);
  return { op: changed ? 'edit' : 'same', heading, blocks };
}

/** A sentence taken out in one place and put in at another is moved, not removed and added; so is a paragraph or a heading. */
function markMoves(sections: SectionDiff[]): void {
  const lists = { del: new Map<string, SentenceDiff[]>(), ins: new Map<string, SentenceDiff[]>() };
  const headings = { del: new Map<string, BlockDiff[]>(), ins: new Map<string, BlockDiff[]>() };
  const add = <T>(map: Map<string, T[]>, key: string, x: T) => map.set(key, [...(map.get(key) ?? []), x]);
  for (const s of sections) {
    if (s.heading && (s.heading.op === 'del' || s.heading.op === 'ins'))
      add(headings[s.heading.op], (s.heading.old ?? s.heading.new)!.key, s.heading);
    for (const b of s.blocks)
      for (const d of b.sentences)
        if ((d.op === 'del' || d.op === 'ins') && said(d.runs[0]!.tokens) >= MOVED_LEAST) add(lists[d.op], d.key, d);
  }
  for (const [key, out] of lists.del) {
    const into = lists.ins.get(key) ?? [];
    for (let k = 0; k < Math.min(out.length, into.length); k++) {
      out[k]!.kinds.push('moved');
      into[k]!.kinds.push('moved');
    }
  }
  for (const [key, out] of headings.del) {
    const into = headings.ins.get(key) ?? [];
    for (let k = 0; k < Math.min(out.length, into.length); k++) {
      out[k]!.kinds.push('moved');
      into[k]!.kinds.push('moved');
    }
  }
  // A paragraph all of whose sentences moved moved as a whole: said once, of the paragraph.
  for (const s of sections)
    for (const b of s.blocks)
      if (
        (b.op === 'del' || b.op === 'ins') &&
        b.sentences.length &&
        b.sentences.every((d) => d.kinds.includes('moved'))
      )
        b.kinds.push('moved');
}

/**
 * A page's two revisions, from their stored text (lead, a blank line, body): sections paired by
 * their headings (or, renamed, by what they say), then paragraphs, sentences and words. Citations
 * are compared as the passages they point to; `passage` tells a passage's newer version.
 */
export function comparePages(before: string, after: string, passage?: PassageOf): SectionDiff[] {
  const a = pageSections(before);
  const b = pageSections(after);
  const key = (s: Section) => (s.heading ? s.heading.key : '');
  const out: SectionDiff[] = [];
  for (const part of anchored(a, b, key)) {
    if (Array.isArray(part)) out.push(sectionDiff(part[0], part[1], passage));
    else for (const [x, y] of pairUp(part.a, part.b, sectionLike, SECTION_LIKE)) out.push(sectionDiff(x, y, passage));
  }
  if (out[0] && !out[0].heading) out[0].part = 'lead';
  markMoves(out);
  return out;
}

/** A page's two titles, as a section of its own; null when they are the same. */
export function compareTitles(before: string, after: string): SectionDiff | null {
  if (before === after) return null;
  const a = blockOf('para', '', before, before, false);
  const b = blockOf('para', '', after, after, false);
  return { op: 'edit', heading: null, blocks: [headingDiff(a, b)], part: 'title' };
}

/** One passage of a source in two versions; either may be missing (added, removed). */
export interface Passage {
  label: string;
  text: string;
}

/** A source's two versions, passage by passage as the server paired them. */
export function comparePassages(rows: Array<{ old: Passage | null; new: Passage | null }>): SectionDiff[] {
  const out = rows.map((r) => sectionDiff(r.old && passageSection(r.old), r.new && passageSection(r.new)));
  markMoves(out);
  return out;
}

/** The citations of texts in the order they first appear: one number per passage across both versions. */
export function citationOrder(...texts: string[]): string[] {
  const seen = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(/\[@([a-z0-9_]+)\]/g)) seen.add(m[1]!);
  return [...seen];
}

// ───────── what to show ─────────

export interface Row {
  section: number;
  /** The section's heading row (`d` null for a lead without one), or one of its paragraphs. */
  heading: boolean;
  d: BlockDiff | null;
  changed: boolean;
}

/** Every row of a comparison, heading by heading. */
export function rowsOf(sections: SectionDiff[]): Row[] {
  const rows: Row[] = [];
  sections.forEach((s, i) => {
    if (s.heading || s.part)
      rows.push({ section: i, heading: true, d: s.heading, changed: !!s.heading && changedBlock(s.heading) });
    for (const b of s.blocks) rows.push({ section: i, heading: false, d: b, changed: changedBlock(b) });
  });
  return rows;
}

/** A stretch of rows, shown or folded away. */
export interface Stretch {
  at: number;
  rows: Row[];
  folded: boolean;
  /** How many paragraphs (or, folding whole sections, sections) are in it. */
  count: number;
}

/**
 * Rows in stretches: the changes with `around` paragraphs either side and the heading of every
 * section that changed are shown; between them, unchanged stretches are folded. `sections`: whole
 * unchanged sections are folded and every changed section shown entire. A fold that would hide
 * fewer than two is not made.
 */
export function stretches(rows: Row[], how: 'paragraphs' | 'sections' | 'none', around = 1): Stretch[] {
  const changed = new Set(rows.filter((r) => r.changed).map((r) => r.section));
  const near = (i: number) => {
    for (let k = 1; k <= around; k++)
      for (const j of [i - k, i + k]) {
        const o = rows[j];
        if (o && o.section === rows[i]!.section && !o.heading && o.changed) return true;
      }
    return false;
  };
  const shown = rows.map(
    (r, i) => how === 'none' || (changed.has(r.section) && (how === 'sections' || r.changed || r.heading || near(i))),
  );
  const out: Stretch[] = [];
  rows.forEach((r, i) => {
    const last = out.at(-1);
    if (last && last.folded === !shown[i]) last.rows.push(r);
    else out.push({ at: i, rows: [r], folded: !shown[i], count: 0 });
  });
  for (const s of out)
    s.count = how === 'sections' ? new Set(s.rows.map((r) => r.section)).size : s.rows.filter((r) => !r.heading).length;
  // A fold of fewer than two is no saving: those rows are shown.
  return out.map((s) => (s.folded && s.count < 2 ? { ...s, folded: false } : s));
}

/** Whether anything at all differs. */
export const differs = (sections: SectionDiff[]): boolean => sections.some((s) => s.op !== 'same');
