/**
 * Claims and what supports them.
 *
 * Every line of a page is a claim, and claims differ in what they are:
 *   fact         what a source states as fact or lays down as a rule
 *   opinion      what a source's author thinks: an assessment, a rating, an argument
 *   forecast     what a source expects: an estimate, a target, a projection, a plan's figures
 *   synthesis    what the wiki concludes by setting sources side by side
 *   unconfirmed  what a source itself says is not settled (under review, planned, reported)
 * An opinion or a forecast is written with who said it and when; a synthesis says that it is
 * one and cites every source it compares. The writer is told so (content packs, editorial
 * rules); the verifier reads every line against the passages it cites, says which kind it is,
 * and quotes the words that support it. Those quotes are not taken on trust: each must stand,
 * character for character up to spacing, in the passage it names (`locate`). A line whose
 * verdict is missing (a reply cut short or unreadable) or whose quotes stand nowhere is not
 * verified, and is held back rather than published as if it were.
 *
 * What the verifier found wrong is counted by what went wrong: a passage the line does not rest
 * on was linked to it (retrieval or linking), the right passage was misread (subject, time,
 * conditions, numbers, scope, an opinion turned into fact, causation the source does not state,
 * figures of different authors combined), or no passage says it at all.
 *
 * After the verifier, `gateClaims` applies what code can decide without a model: computed
 * values recomputed (compile/numbers.ts), numbers found in the passages the line cites, numbers
 * resting only on passages whose extraction is in doubt held back, opinions and forecasts that
 * still name neither who nor when given their source's name and date, and personal contact
 * details taken out.
 *
 * What supports a line is stored by the line's wording and the passage (claim_support), so it
 * holds wherever the line stands unchanged: in later revisions, in a proposal, after approval.
 */

import { z } from 'zod';
import { prompts, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { profilesOf } from '../ingest/profile.ts';
import { extractJson, modelFor } from '../llm/client.ts';
import { withoutPictures } from '../parse/cell-pictures.ts';
import { isTallyText } from '../tables/tally.ts';
import { decimalComma, inPageNotation } from '../util/notation.ts';
import { normName, scriptOf } from '../util/text.ts';
import { lineKey } from './human.ts';
import { citedIds, factualNumbers, numberHaystack, sentencesOf, units } from './markup.ts';
import {
  type CitedPassage,
  computedProblems,
  countsUnsaid,
  holderOf,
  missingFigures,
  occurs,
  untrustedFigures,
} from './numbers.ts';
import { PROMPT_VERSION } from './prompts.ts';

export const CLAIM_KINDS = ['fact', 'opinion', 'forecast', 'synthesis', 'unconfirmed'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

/** What the verifier may say is wrong with a line: the checks of the owner's spec, one word each. */
export const PROBLEMS = [
  'wrong_passage',
  'subject',
  'time',
  'condition',
  'number',
  'not_stated',
  'opinion_as_fact',
  'scope',
  'causation',
  'blend',
  'unmarked_synthesis',
] as const;
export type Problem = (typeof PROBLEMS)[number];

/**
 * Which kind of defect a problem is. A line that is right but rests on the wrong passage is a
 * defect of retrieval and linking; a line that says something other than its passage is one of
 * reading; a line no passage supports was not read from the sources at all.
 */
export type Defect = 'linking' | 'misread' | 'unsupported';
export const DEFECT_OF: Record<Problem, Defect> = {
  wrong_passage: 'linking',
  not_stated: 'unsupported',
  subject: 'misread',
  time: 'misread',
  condition: 'misread',
  number: 'misread',
  opinion_as_fact: 'misread',
  scope: 'misread',
  causation: 'misread',
  blend: 'misread',
  unmarked_synthesis: 'misread',
};

/** The longest quote kept, and the longest reason: the reply is bounded per line, never free prose. */
export const QUOTE_MAX = 300;
export const WHY_MAX = 120;

/** A quote within QUOTE_MAX, cut where a word ends: one cut inside a word showed as "… current and/or tar". Pure. */
export function clippedQuote(quote: string): string {
  if (quote.length <= QUOTE_MAX) return quote;
  const cut = quote.lastIndexOf(' ', QUOTE_MAX);
  return cut >= QUOTE_MAX * 0.6 ? quote.slice(0, cut).trimEnd() : quote.slice(0, QUOTE_MAX);
}

// ───────────────────────── the verifier's reply ─────────────────────────

const Num = z.union([z.number(), z.string()]);
// Models echo the labels they were shown ("L3", "S2") where a number was asked for, and write
// null for a field they leave empty: both are read rather than costing the line its verdict.
export const VerifyReply = z.object({
  lines: z
    .array(
      z.object({
        line: Num,
        verdict: z.string(),
        kind: z.string().nullish(),
        problem: z.string().nullish(),
        quotes: z.array(z.object({ s: Num, quote: z.string().nullish() })).nullish(),
        cites: z.array(Num).nullish(),
        text: z.string().nullish(),
        why: z.string().nullish(),
      }),
    )
    .default([]),
});

export interface Verdict {
  verdict: 'ok' | 'cite' | 'fix' | 'drop';
  kind: ClaimKind;
  problem: Problem | null;
  /** Source numbers as the verifier was shown them ([S3] is 3). */
  quotes: Array<{ n: number; quote: string }>;
  cites: number[];
  text: string;
  why: string;
}

const sourceNumber = (x: string | number) => Number(String(x).replace(/\D/g, ''));
/** A line number as the reply gives it (3, "3", "L3", "L0 (요약)"); undefined when it holds none. */
const lineNumber = (x: string | number): number | undefined => {
  const digits = /\d+/.exec(String(x));
  return digits ? Number(digits[0]) : undefined;
};

/** The verdicts of a reply by line number (0 is the lead). A line given twice keeps its first; an unknown verdict counts as none. */
export function readVerdicts(reply: z.infer<typeof VerifyReply>): Map<number, Verdict> {
  const out = new Map<number, Verdict>();
  for (const l of reply.lines) {
    const line = lineNumber(l.line);
    const verdict = l.verdict.trim().toLowerCase();
    if (line === undefined || out.has(line) || !['ok', 'cite', 'fix', 'drop'].includes(verdict)) continue;
    const kind = (l.kind ?? '').trim().toLowerCase();
    const problem = (l.problem ?? '').trim().toLowerCase();
    out.set(line, {
      verdict: verdict as Verdict['verdict'],
      kind: (CLAIM_KINDS as readonly string[]).includes(kind) ? (kind as ClaimKind) : 'fact',
      problem: (PROBLEMS as readonly string[]).includes(problem) ? (problem as Problem) : null,
      quotes: (l.quotes ?? [])
        .map((q) => ({ n: sourceNumber(q.s), quote: clippedQuote(q.quote ?? '') }))
        .filter((q) => q.n > 0 && q.quote.trim()),
      cites: (l.cites ?? []).map(sourceNumber).filter((n) => n > 0),
      text: l.text ?? '',
      why: (l.why ?? '').slice(0, WHY_MAX),
    });
  }
  return out;
}

/** The letters before a quotation mark that tell it is the one a line was broken off at. */
const BEFORE_QUOTE = 4;

/**
 * Whether a corrected line stops where the line it corrects opens a quotation ('… 단서에서 "그 사람에게 …"' put right as
 * '… 단서에서'). A model held to JSON that writes a quotation mark without its backslash has closed the string: the
 * rest of its sentence is gone, and the reply reads as sound. Such a line is no answer. Pure.
 */
export function brokenAtQuote(corrected: string, line: string): boolean {
  const said = corrected.replace(/\s*\[(?:@[a-z0-9_]+|S\d+)\]/g, '').trim();
  if (said.length < BEFORE_QUOTE || /[.!?。？！"”’」』|]$/.test(said)) return false;
  const at = line.lastIndexOf(said.slice(-BEFORE_QUOTE));
  return at !== -1 && /^\s*["“”]/.test(line.slice(at + BEFORE_QUOTE));
}

const VerifyLine = VerifyReply.shape.lines.unwrap().element;

/**
 * The verdicts in a verifier's reply, also when the reply is cut short or broken off: every entry
 * of the list that is complete is read, and what comes after the last one is not. A reply that
 * stopped half-way through has still judged the lines before; only the rest is asked again.
 */
export function verdictsIn(text: string): Map<number, Verdict> {
  const whole = (() => {
    try {
      return VerifyReply.parse(extractJson(text));
    } catch {
      return undefined;
    }
  })();
  if (whole) return readVerdicts(whole);
  const lines: Array<z.infer<typeof VerifyLine>> = [];
  const list = text.indexOf('[', Math.max(0, text.indexOf('"lines"')));
  if (list === -1) return new Map();
  // The entries of the list, one object at a time, with strings skipped so that a brace quoted in a passage does not count.
  let depth = 0;
  let from = -1;
  let quoted = false;
  for (let i = list + 1; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === '{') {
      if (depth++ === 0) from = i;
    } else if (c === '}' && depth > 0 && --depth === 0) {
      try {
        const line = VerifyLine.safeParse(JSON.parse(text.slice(from, i + 1)));
        if (line.success) lines.push(line.data);
      } catch {
        /* an entry the model garbled: that line is asked again */
      }
    } else if (c === ']' && depth === 0) break;
  }
  return readVerdicts({ lines });
}

/** The defect a verdict reports, if any. */
export function defectOf(v: Pick<Verdict, 'verdict' | 'problem'>): Defect | null {
  if (v.verdict === 'ok') return null;
  if (v.verdict === 'cite') return 'linking';
  if (v.problem) return DEFECT_OF[v.problem];
  return v.verdict === 'drop' ? 'unsupported' : 'misread';
}

// ───────────────────────── quotes ─────────────────────────

export interface Span {
  start: number;
  end: number;
}

/**
 * Marks that are written several ways for the same thing, each as the one way it is compared in. A model quoting a
 * passage writes the marks it usually writes: "'24년" for "’24년", "~" for "∼", "·" for "•" or "ㆍ", "%" for "％". Of
 * 28 quotes a verifier gave for Korean government and industry reports that were not found, most differed from their
 * passage in such a mark alone. Letters and digits are never made alike: a word that differs is a word that differs.
 */
const SAME_MARK: Record<string, string> = {
  '’': "'",
  '‘': "'",
  '‛': "'",
  '′': "'",
  '`': "'",
  '´': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '″': '"',
  '«': '"',
  '»': '"',
  '「': '"',
  '」': '"',
  '『': '"',
  '』': '"',
  '∼': '~',
  '〜': '~',
  '～': '~',
  '–': '-',
  '—': '-',
  '−': '-',
  '‐': '-',
  '‑': '-',
  '‒': '-',
  '―': '-',
  '•': '·',
  '・': '·',
  '‧': '·',
  '∙': '·',
  '⋅': '·',
  ㆍ: '·',
  '●': '·',
  '◦': '·',
  '〈': '<',
  '〉': '>',
  '《': '<',
  '》': '>',
};
/** A character as it is compared: one way for marks written several ways, and full-width letters, digits and marks as half-width. */
const compared = (c: string): string => {
  const code = c.charCodeAt(0);
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0);
  return SAME_MARK[c] ?? c;
};

/** What divides words or the cells of a table, compared as one space: a model quoting a table row leaves out its bars. */
const DIVIDES = /[\s|]/;

/** Text with its whitespace evened out and its marks compared alike, and where each of its characters was in the original. */
function evened(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    if (DIVIDES.test(text[i]!)) {
      space = out.length > 0;
      continue;
    }
    if (space) {
      out += ' ';
      at.push(i - 1);
      space = false;
    }
    out += compared(text[i]!);
    at.push(i);
  }
  return { text: out, at };
}

/** The shortest piece of a quote that is evidence of anything. */
const PIECE_MIN = 2;

/**
 * A page set in two columns, or with a box of figures beside its prose, is often read with the
 * two interleaved: "도킹 사업의 현재가치는 1.2조원", "상용 Company Data\n화까지". A model quoting
 * the prose gives it whole, and the quote is then not one stretch of the passage. It is still
 * found when it stands in a few long stretches, in order, close together, with nothing between
 * them that could change what they say: the stretches are long (a word or two cannot be picked
 * from here and there), never broken beside a digit (no number put together from two), and what
 * lies between holds no negation or exception ("임명하지 아니한다" does not give "임명한다").
 *
 * Columns read line by line run into each other at every line: "…눈을 비비거나 눈을\n사시는
 * 수술을꼭해야하나요?\n깜빡이는 것이 … 눈부심, 결\n사시라고 … 아닙니다만 비수 막충혈, 눈곱 …". A quote
 * of one column then breaks at each line, and what lies between is the other column, negations
 * and all. Such breaks are taken when the quote breaks so again and again, as columns do and an
 * omission does not: each skips across a line break, between whole words, with no negation in
 * the words at either edge of what it skips and no line opening with an exception ("다만 …").
 * One break across a line is held to the rule of breaks between words. Of 34 quotes a verifier
 * gave and code did not find, in Korean reports and leaflets, most were of columns read so.
 */
const STRETCH_FIRST = 3;
const STRETCH_MIN = 6;
const BETWEEN_MAX = 80;
const BREAKS_MAX = 3;
/** Breaks across lines, of a quote that runs down a column read with another: how far each, how many at most, and how many at least. */
const ACROSS_MAX = 240;
const ACROSS_BREAKS_MAX = 16;
const ACROSS_BREAKS_MIN = 2;
/** The shortest quote looked for in stretches. */
const STRETCHED_MIN = 12;
const NEGATION = /아니|않|못|없|말라|금지|제외|다만|단서|\bnot\b|n't|\bno\b|\bnever\b|\bexcept/i;
/** A line that qualifies the one before it. */
const EXCEPTION_LINE = /^\s*(?:[-•·*]\s*)?(?:다만|단[,\s]|단서|except\b|unless\b|provided\b|however\b)/i;

/** Whether what a break skips may be another column: it crosses a line, between whole words, and says no "not" at its edges. */
function acrossColumns(text: string, end: number, begin: number): boolean {
  const skipped = text.slice(end, begin);
  if (
    !skipped.includes('\n') ||
    (end < text.length && !/\s/.test(text[end]!)) ||
    (begin > 0 && !/\s/.test(text[begin - 1]!))
  )
    return false;
  const words = skipped.trim().split(/\s+/).filter(Boolean);
  if (words.length && (NEGATION.test(words[0]!) || NEGATION.test(words[words.length - 1]!))) return false;
  return !skipped.split('\n').some((l) => EXCEPTION_LINE.test(l));
}

/**
 * Where `piece` stands in the evened text `hay` as a few stretches (start and end of each), from `from` on: of
 * the ways it does, the one in fewest stretches ("눈썹이 찌르게" is not begun in "속눈썹이"). `text` is the passage
 * as stored, which still has its line breaks.
 */
function stretches(
  piece: string,
  hay: { text: string; at: number[] },
  text: string,
  from: number,
): Array<[number, number]> | undefined {
  if (piece.length < STRETCHED_MIN) return undefined;
  const h = hay.text;
  const head = piece.slice(0, STRETCH_FIRST);
  let best: Array<[number, number]> | undefined;
  for (let start = h.indexOf(head, from); start !== -1; start = h.indexOf(head, start + 1)) {
    const found = stretchesFrom(piece, hay, text, start);
    if (found && (!best || found.length < best.length)) best = found;
    if (best?.length === 2) break;
  }
  return best;
}

/** The stretches `piece` stands in, the first beginning at `start` in `hay`, or undefined. */
function stretchesFrom(
  piece: string,
  hay: { text: string; at: number[] },
  text: string,
  start: number,
): Array<[number, number]> | undefined {
  const h = hay.text;
  const found: Array<[number, number]> = [];
  let i = 0;
  let j = start;
  let between = 0;
  let across = 0;
  let crossing = 0;
  for (;;) {
    let n = 0;
    while (i + n < piece.length && h[j + n] === piece[i + n]) n++;
    if (n < (found.length === 0 ? STRETCH_FIRST : STRETCH_MIN)) return undefined;
    found.push([j, j + n]);
    i += n;
    j += n;
    // Breaks across lines stand only where the quote breaks so again: one is held to the rule of breaks between words.
    if (i === piece.length) return across > 0 && crossing < ACROSS_BREAKS_MIN ? undefined : found;
    if (/\d/.test(piece[i - 1]!) || /\d/.test(piece[i]!)) return undefined;
    // Where the stretch ends in the stored text: after its last letter, not after a space it took in.
    let last = j - 1;
    while (last > found[found.length - 1]![0] && h[last] === ' ') last--;
    const end = hay.at[last]! + 1;
    const next = piece.slice(i, i + STRETCH_MIN).trimStart();
    let resume = -1;
    for (let r = h.indexOf(next, j + 1); r !== -1 && r - j <= ACROSS_MAX; r = h.indexOf(next, r + 1)) {
      const begin = hay.at[r]!;
      const crosses = text.slice(end, begin).includes('\n');
      if (r - j <= BETWEEN_MAX && between < BREAKS_MAX && !NEGATION.test(h.slice(j, r))) {
        between++;
        if (crosses) crossing++;
        resume = r;
        break;
      }
      if (across < ACROSS_BREAKS_MAX && acrossColumns(text, end, begin)) {
        across++;
        crossing++;
        resume = r;
        break;
      }
    }
    if (resume === -1) return undefined;
    // A space of the quote at the break is the break's.
    if (piece[i] === ' ') i++;
    j = resume;
  }
}

/** Text without any whitespace, and where each of its characters was in the original. */
function bare(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (DIVIDES.test(text[i]!)) continue;
    out += compared(text[i]!);
    at.push(i);
  }
  return { text: out, at };
}

/**
 * The fewest characters, without spaces, a piece of a quote must have to be looked for with its spacing
 * ignored: fewer, and words run together could be found where other words meet.
 */
const SPACELESS_MIN = 8;

/**
 * A quote found with its spacing ignored. A file read from a PDF often lost spaces between words ("5년
 * 6개월동안 … 암으로입원하였던"); a model quoting it puts them back, as it was asked to read the passage, and its
 * quote is the passage's words all the same. Every piece must be long enough (SPACELESS_MIN) and found in order.
 */
function locateSpaceless(pieces: string[], text: string): Span[] | undefined {
  const hay = bare(text);
  const spans: Span[] = [];
  let from = 0;
  for (const piece of pieces) {
    const p = bare(piece).text;
    if (p.length < SPACELESS_MIN) return undefined;
    const i = hay.text.indexOf(p, from);
    if (i === -1) return undefined;
    spans.push({ start: hay.at[i]!, end: hay.at[i + p.length - 1]! + 1 });
    from = i + p.length;
  }
  return spans;
}

/**
 * Where a quote stands in a text, compared with spacing evened out (a passage keeps the line
 * breaks of its file; a model quotes it on one line). A quote shortened with an ellipsis is
 * looked for piece by piece, in order. A piece not found as one stretch may be found in a few
 * (`stretches`), when the passage was read with other text interleaved. A quote not found so is
 * looked for with its spacing ignored (`locateSpaceless`). Undefined when any piece is not there:
 * a quote is the passage's own words or it is not a quote.
 */
export function locate(quote: string, text: string): Span[] | undefined {
  const cleaned = quote
    .replace(/\[S\d+\]/g, ' ')
    .trim()
    .replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, '');
  const pieces = cleaned
    .split(/\s*(?:…|\.{3})\s*/)
    .map((p) => evened(p).text)
    .filter((p) => p.length >= PIECE_MIN);
  if (pieces.length === 0) return undefined;
  return locateSpaced(pieces, text) ?? locateSpaceless(pieces, text);
}

function locateSpaced(pieces: string[], text: string): Span[] | undefined {
  const hay = evened(text);
  const spans: Span[] = [];
  let from = 0;
  for (const p of pieces) {
    const i = hay.text.indexOf(p, from);
    const found: Array<[number, number]> | undefined = i === -1 ? stretches(p, hay, text, from) : [[i, i + p.length]];
    if (!found) return undefined;
    for (const [a, b] of found) {
      // A stretch begins after a space evened out when the interleaved text ended in one: the space is not quoted.
      const start = hay.text[a] === ' ' ? a + 1 : a;
      const end = hay.text[b - 1] === ' ' ? b - 1 : b;
      if (end > start) spans.push({ start: hay.at[start]!, end: hay.at[end - 1]! + 1 });
    }
    from = found[found.length - 1]![1];
  }
  return spans;
}

/** The words and numbers of a text, one after another, and where each stands. */
const WORDS_OF = /\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
const asWord = (w: string) => w.toLowerCase().replace(/’/g, "'");
/** A quote of fewer words than this is looked for as written, and no other way. */
const ALIGNED_MIN = 6;
/** How many of a quote's words must stand in the passage, in their order. */
const ALIGNED_SHARE = 0.85;
/** What may stand between two of them that the quote leaves out: a reference, a running head, a mark of its own. */
const BETWEEN_WORDS = 12;
/** The words left out in all, for each word quoted. */
const LEFT_OUT = 0.6;

/**
 * The stretch of a text whose words are a quote's, one after another, where neither its letters nor its spacing are
 * the same: a model quoting a sentence leaves out the reference in the middle of it, writes `<SEP>` without its marks or
 * straightens a dash, and a file read from a PDF has a word cut at the end of a line. Every number of the quote must be
 * there, and what either leaves out may be no negation: with one word more or less the sentence would say the opposite.
 * What is kept as the quote is the passage's stretch, not the model's wording. Pure.
 */
export function locateByWords(quote: string, text: string): Span | undefined {
  const said = [...quote.matchAll(WORDS_OF)].map((m) => asWord(m[0]));
  if (said.length < ALIGNED_MIN) return undefined;
  // A word cut at the end of a line is one word: "the weight as-⏎signed".
  const held: Array<{ w: string; start: number; end: number }> = [];
  for (const m of text.matchAll(WORDS_OF)) {
    const before = held.at(-1);
    if (before && /^[-\u00ad\u2010]\s*\n\s*$/.test(text.slice(before.end, m.index)) && /^\p{Ll}/u.test(m[0])) {
      before.w += asWord(m[0]);
      before.end = m.index + m[0].length;
    } else held.push({ w: asWord(m[0]), start: m.index, end: m.index + m[0].length });
  }
  // The longest run of the quote's words in order, each at most BETWEEN_WORDS after the one before it.
  const best = said.map(() => new Map<number, { n: number; from?: [number, number] }>());
  let top: { i: number; at: number; n: number } | undefined;
  const places = new Map<string, number[]>();
  held.forEach((h, at) => {
    places.set(h.w, [...(places.get(h.w) ?? []), at]);
  });
  said.forEach((w, i) => {
    for (const at of places.get(w) ?? []) {
      let here: { n: number; from?: [number, number] } = { n: 1 };
      for (let k = i - 1; k >= Math.max(0, i - 4); k--)
        for (let b = at - 1; b >= Math.max(0, at - 1 - BETWEEN_WORDS); b--) {
          const x = best[k]!.get(b);
          if (x && x.n + 1 > here.n) here = { n: x.n + 1, from: [k, b] };
        }
      best[i]!.set(at, here);
      if (!top || here.n > top.n) top = { i, at, n: here.n };
    }
  });
  if (!top || top.n < said.length * ALIGNED_SHARE) return undefined;
  const quoted = new Set<number>();
  const taken = new Set<number>();
  for (let x: [number, number] | undefined = [top.i, top.at]; x; x = best[x[0]]!.get(x[1])!.from) {
    quoted.add(x[0]);
    taken.add(x[1]);
  }
  const first = Math.min(...taken);
  const [start, end] = [held[first]!.start, held[top.at]!.end];
  const leftOut = held.slice(first, top.at + 1).filter((_, k) => !taken.has(first + k));
  if (leftOut.length > said.length * LEFT_OUT || leftOut.some((h) => NEGATION.test(h.w))) return undefined;
  if (said.some((w, i) => !quoted.has(i) && (/\p{N}/u.test(w) || NEGATION.test(w)))) return undefined;
  return { start, end };
}

/** A passage as the verifier was shown it. */
export interface Shown {
  id: string;
  label: string;
  text: string;
  /** What the model read, when that differs from the stored text (a picture's reading, a diff excerpt). */
  shown: string;
}

export interface Quote {
  segment_id: string;
  quote: string;
  /** Offsets into the passage's stored text; absent when the words were found only in its label or what was shown of it. */
  start?: number;
  end?: number;
}

/**
 * The verdict's quotes that stand in passages the line cites, one entry per piece found. A quote is looked for in
 * the passage it names and, not found there, in the other passages the line cites (`among`): a model quoting two
 * passages for one line gives one the other's number now and then ("피고 A의 위 주장은 결국 받아들일 수없다" named as
 * passage 1, standing in passage 2). Wherever it is found, it is the passage's own words.
 */
export function validQuotes(
  quotes: Verdict['quotes'],
  cited: Set<string>,
  passage: (n: number) => Shown | undefined,
  among: Shown[] = [],
): Quote[] {
  const out: Quote[] = [];
  const found = (q: Verdict['quotes'][number], p: Shown): boolean => {
    const spans = locate(q.quote, p.text);
    if (spans) {
      for (const s of spans)
        out.push({ segment_id: p.id, quote: p.text.slice(s.start, s.end), start: s.start, end: s.end });
      return true;
    }
    if (locate(q.quote, `${p.label}\n${p.shown}`)) {
      out.push({ segment_id: p.id, quote: q.quote.trim() });
      return true;
    }
    const near = locateByWords(q.quote, p.text);
    if (near) out.push({ segment_id: p.id, quote: p.text.slice(near.start, near.end), ...near });
    return !!near;
  };
  for (const q of quotes) {
    const named = passage(q.n);
    if (named && cited.has(named.id) && found(q, named)) continue;
    for (const p of among) if (p.id !== named?.id && cited.has(p.id) && found(q, p)) break;
  }
  return out;
}

/** What a model puts between the things it takes from a table or a list: a bar, a tab, a line, a stroke, dots. */
const PARTED = /\s*(?:[|\t\n;…]|\.{3}|\s\/\s)\s*/;
/** Between the sentences and the paragraphs of a rule quoted one after another: "…둔다. ② 위원은 …". */
const SENTENCES = /(?<=[가-힣)\]]\.)\s+|\s+(?=[①-⑳㉠-㉻])/;
/** A paragraph a quote says it is of, which stands in the passage as its own number: "제10조제1항 각급기관은 …". */
const OF_PLACE = /^제\d+조(?:의\d+)?(?:제\d+항)?(?:제\d+호)?\s+/;
const FIGURE = /\d[\d,]*(?:\.\d+)?/g;
const WORD = /\p{L}+/gu;
/** How a sentence ends: its words are looked for as they stand, one after another. */
const SENTENCE = /(?:다|요|까|함|됨|음|[.!?])["')\]]*$/;
/** The share of a quote's letters that may stand in no word of the passage: a cell cut in two ("중립" as "중 … 립"). */
const WORDS_ASTRAY = 0.2;
/** Places of a passage kept for one quote at the most. */
const PLACES = 6;

/**
 * A quote put together from places of a passage, found by what it is made of. A row of twelve years is quoted by the two
 * the line speaks of ("매출액 | 230,341"), a slide of boxes as "종 전 개별사업 위주 지원 / 변 경 패키지 지원", a rule by its first,
 * second and fourth paragraphs: no stretch of the passage is the quote, though all of it is there. Of 82 lines held on 55
 * pages for want of a quote, the quotes of two in three were such, and what they told was missing from the page.
 *
 * Sentences stand as written or not at all, since taken apart they could be made to say what the passage does not; one
 * that is there supports the line as it would alone. What is no sentence stands where each figure of it is in the passage
 * as a figure of its own, and its words among the passage's. Whether the values were put together rightly is what the
 * verifier judged, reading the passage, as it is of a row (rowSupport). Pure.
 */
export function quoteInParts(quote: string, p: Shown): Quote[] | undefined {
  const parts = quote
    .split(PARTED)
    .flatMap((x) => x.split(SENTENCES))
    .map((x) => x.trim())
    .filter((x) => /[\p{L}\d]/u.test(x));
  const text = `${p.label}\n${p.shown}\n${p.text}`;
  const hay = bare(text).text.toLowerCase();
  const stands = (part: string) => hay.includes(bare(part).text.toLowerCase());
  const places: Quote[] = [];
  const place = (start: number, end: number) => {
    if (places.length < PLACES && !places.some((o) => o.start! <= start && end <= o.end!))
      places.push({ segment_id: p.id, quote: p.text.slice(start, end), start, end });
  };
  const sentences = parts.filter((x) => SENTENCE.test(x) && (x.match(WORD) ?? []).length > 2);
  if (sentences.length) {
    const found = sentences.map((x) => (stands(x) ? x : x.replace(OF_PLACE, ''))).filter(stands);
    if (parts.length < 2 && found.every((x) => x === parts[0])) return undefined;
    for (const x of found) for (const at of locate(x, p.text) ?? []) place(at.start, at.end);
    return places.length ? places : undefined;
  }
  const figures = quote.match(FIGURE) ?? [];
  if (parts.length < 2 && figures.length === 0) return undefined;
  const even = (f: string) => f.replace(/,/g, '');
  const there = new Set((text.match(FIGURE) ?? []).map(even));
  if (!figures.every((f) => there.has(even(f)))) return undefined;
  const words = new Set((text.match(WORD) ?? []).map((w) => w.toLowerCase()));
  let letters = 0;
  let astray = 0;
  for (const part of parts) {
    // Written without its spaces it is there as one piece, or each of its words is.
    const whole = stands(part);
    for (const w of part.match(WORD) ?? []) {
      letters += w.length;
      if (whole || words.has(w.toLowerCase())) continue;
      if (NEGATION.test(w)) return undefined;
      astray += w.length;
    }
  }
  if (letters + figures.length < SPACELESS_MIN / 2 || astray > letters * WORDS_ASTRAY) return undefined;
  for (const part of parts) {
    const spans = locate(part, p.text);
    for (const x of spans ?? []) place(x.start, x.end);
    // The line of the passage a figure of the part stands on.
    for (const f of spans ? [] : (part.match(FIGURE) ?? [])) {
      const at = p.text.search(new RegExp(`(?<![\\d,.])${f.replace(/[.]/g, '\\.')}(?![\\d,]*\\d)`));
      if (at < 0) continue;
      const end = p.text.indexOf('\n', at);
      place(p.text.lastIndexOf('\n', at) + 1, end < 0 ? p.text.length : end);
    }
  }
  return places.length ? places : [{ segment_id: p.id, quote: quote.trim() }];
}

/** The fewest letters a cell of a table row holds for its words to be looked for (shorter: a unit, a mark). */
const CELL_WORDS_MIN = 2;

/** How much of a passage's line the cells of a row hold for the row to be that line set in cells. */
const ROW_IS_LINE = 0.8;

/**
 * The line of a passage that a table row is, set in cells: "1. 4급 : 1년" as "| 4급 | 1년 |". Its cells stand there in
 * their order, with the line's figures and no other, and leave next to nothing of it unsaid. Such a row is the source's
 * own words and stands, whatever a reader of it says: a verifier took the four rows of one table away, and a post was
 * published with their head over nothing. Undefined when no line is the row. Pure.
 */
export function rowAsWritten(row: string, passages: Array<{ id: string; text: string }>): Quote | undefined {
  const cells = cellsOfRow(row).map((c) => normName(c));
  if (cells.length < 2 || cells.some((c) => !c)) return undefined;
  const digits = (t: string) => (t.match(/\d+/g) ?? []).join(' ');
  const figures = digits(cellsOfRow(row).join(' '));
  const letters = cells.join('').length;
  for (const p of passages)
    for (const line of p.text.split('\n')) {
      const bare = line.replace(/^\s*(?:\d{1,2}[.)]|[가-하][.)]|[-–•·*○◦●▪■□ㅇ])\s*(?=\S)/, '').trim();
      const said = normName(bare);
      if (!said || letters < said.length * ROW_IS_LINE || digits(bare) !== figures) continue;
      let at = 0;
      if (
        cells.every((c) => {
          const k = said.indexOf(c, at);
          at = k + c.length;
          return k >= 0;
        })
      )
        return { segment_id: p.id, quote: bare };
    }
  return undefined;
}

/** What a line of a source or of a page begins with before its sentence: a list item's mark, an article's name, a paragraph's number. */
const LINE_HEAD =
  /^\s*(?:(?:[-*+–•·○◦●▪■□ㅇ]|\d{1,2}[.)]|[가-하][.)])\s+(?=\S)|제\d+조(?:의\d+)?\s?\([^)]*\)\s*|[①-⑳]\s*)/;
const withoutHead = (line: string): string => {
  const rest = line.replace(LINE_HEAD, '');
  return rest === line ? line.trim() : withoutHead(rest);
};
/** The least a sentence has, in letters, for its words to be found by themselves. */
const AS_WRITTEN_MIN = 14;

/**
 * The support of a line that says a passage's own sentences: each of its sentences is one of the passage, whole, from
 * its first word to its stop. Asked of a list of three such items, the verifier found two of them "in no passage". Part
 * of a sentence is not enough ("the gate stays shut" of "nobody says that the gate stays shut"), nor is a heading,
 * which ends in no stop: it names what comes and says none of it.
 */
export function lineAsWritten(line: string, passages: Array<{ id: string; text: string }>): Quote[] | undefined {
  const plain = (t: string) => normName(t.replace(/\*\*|`/g, ''));
  const said = sentencesOf(withoutHead(line.replace(/\[@[a-z0-9_]+\]/g, '')));
  if (!said.length || said.some((s) => plain(s).length < AS_WRITTEN_MIN)) return undefined;
  for (const p of passages) {
    const own = new Map<string, string>();
    const take = (text: string, item = false) => {
      for (const s of [text, ...sentencesOf(text)]) {
        const bare = withoutHead(s);
        if (item || /[.!?。！？]["'”’)\]]*$/.test(bare)) own.set(plain(bare), bare);
      }
    };
    // A sentence may run on over the lines of a page read as it was printed.
    take(p.text.replace(/\s*\n\s*/g, ' '));
    for (const raw of p.text.split('\n')) take(raw.trim(), withoutHead(raw) !== raw.trim());
    const quotes = said.flatMap((s) => own.get(plain(s)) ?? []);
    if (quotes.length === said.length) return quotes.map((quote) => ({ segment_id: p.id, quote }));
  }
  return undefined;
}

/** The cells of a row that hold anything, without its citations and the pictures code put in them. */
const cellsOfRow = (row: string): string[] =>
  // A cell's picture is the passage's, put there by code (compile/table-pictures.ts): no word of the row.
  withoutPictures(row)
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
    .filter(Boolean);

/**
 * The support of a table row the verifier passed, found cell by cell in the passages it cites, when no quote of
 * the verifier is found there. A writer sets a table out as rows: one value of each kind for each item, where the
 * source read its cells run together ("| 139,503 105,247 134,704 |" under three columns of bodies) or its values in
 * one run per column. No stretch of such a passage is the row, and the verifier, asked for one, quotes the row as
 * the page writes it, or two values from far apart; every such row was held and the passage shown whole in its
 * place, the run-together table the writer had set right (on six Korean pages, all 58 quotes not found). A row is
 * supported when every number in it stands in the passages it cites (inText, as for every line) and every cell of
 * words stands in one of them, spacing and punctuation aside; which value goes with which item is what the verifier
 * judged, reading the passage. A cell in another script than the passages (a label the page translated) is not
 * looked for. What code counted of a passage stands for it as well. Undefined when some cell is not there. Pure.
 */
export function rowSupport(row: string, passages: TablePassage[]): Quote[] | undefined {
  const cells = cellsOfRow(row);
  if (cells.length < 2 || passages.length === 0) return undefined;
  const hay = new Map(passages.map((p) => [p, numberHaystack([p.text, p.counted ?? ''], p.comma)]));
  const haystack = [...hay.values()].join('\n');
  const quotes: Quote[] = [];
  for (const cell of cells) {
    const numbers = factualNumbers(cell);
    if (numbers.some((n) => !new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(haystack)))
      return undefined;
    const words = normName(cell.replace(/[\d,.%△▲▼+\-−]+/g, ' '));
    if (words.length < CELL_WORDS_MIN) {
      const at = passages.find((p) => numbers.length && numbers.every((n) => hay.get(p)!.includes(n)));
      if (at) quotes.push({ segment_id: at.id, quote: cell });
      continue;
    }
    const script = scriptOf(cell);
    // With its figures too: "제2작업장" is in no passage as "제작업장".
    const whole = normName(cell);
    const home = passages.find((p) => {
      const text = normName(p.text);
      return text.includes(words) || text.includes(whole);
    });
    if (home) {
      const spans = locate(cell, home.text);
      quotes.push(
        spans?.length === 1
          ? {
              segment_id: home.id,
              quote: home.text.slice(spans[0]!.start, spans[0]!.end),
              start: spans[0]!.start,
              end: spans[0]!.end,
            }
          : { segment_id: home.id, quote: cell },
      );
      continue;
    }
    if (script && passages.every((p) => scriptOf(p.text) && scriptOf(p.text) !== script)) continue;
    // A long list is told by what it comes to, and its smaller departments are named in the count alone.
    const counted = passages.find((p) => p.counted && normName(p.counted).includes(words));
    if (!counted) return undefined;
    quotes.push({ segment_id: counted.id, quote: cell });
  }
  return quotes.length ? quotes : undefined;
}

/** What a row of a table, or a line of a tally, gives a name to: a column, a kind, the thing it is about. */
const namesIn = (line: string): string[] =>
  line
    .split(/[|:·,()/]/)
    .filter((c) => /\p{L}/u.test(c))
    .map(normName)
    .filter((n) => n.length >= CELL_WORDS_MIN);

/** How many lines of a table stand for a sentence at the most. */
const TABLE_LINES = 6;
/** Things of a table a sentence without a figure names at least, for the table to be what it tells of. */
const NAMED_LEAST = 3;

/** A passage whose table a sentence may tell of, and what code counted of the table (compile/write/evidence.ts). */
export interface TablePassage {
  id: string;
  text: string;
  counted?: string;
  /** What is known of its document beside its passages: its title, its date. */
  about?: string[];
  /** Whether its source writes decimals with a comma, where that is known (util/notation.ts). */
  comma?: boolean;
}

/**
 * The support of a sentence the verifier passed that tells what a table says as a whole, when no quote of the verifier is
 * found there. Such a sentence takes a value from each of several rows ("전체 3,200건이고 처리 완료율은 80.0%, 평균은 15.24일이다"),
 * or names what the rows are of ("가온점, 누리점 등 12개 매장"), and no stretch of the passage is it: on eleven spreadsheets, seven of the
 * nine lines held were right, the ones that say what the table is among them, and the whole table was shown in their place.
 * It is supported when every number in it stands in the table or in what was counted of it, each of three figures or more on a line
 * that has a name the sentence says as well, and when the sentence names two things of the table at least, or three where it
 * gives no number. Whether it tells them right is what the verifier judged. Pure.
 */
export function tableSupport(line: string, passages: TablePassage[]): Quote[] | undefined {
  const text = line.replace(/\[@[a-z0-9_]+\]/g, ' ');
  const said = normName(text);
  const numbers = factualNumbers(text);
  for (const p of passages) {
    const tally = isTallyText(p.text);
    const rows = p.text.split('\n').filter((l) => l.startsWith('|')).length;
    if (!tally && rows < 3) continue;
    const lines: Array<{ start: number; end: number; hay: string; names: string[]; bare: boolean }> = [];
    let start = 0;
    const comma = p.comma ?? decimalComma(p.text);
    for (const l of p.text.split('\n')) {
      // What stands around a table heads all of it: its title, its unit, the first line of a tally.
      const bare = !l.startsWith('|') && (!tally || start === 0);
      lines.push({
        start,
        end: start + l.length,
        hay: numberHaystack([l], comma),
        names: namesIn(l).filter((n) => said.includes(n)),
        bare,
      });
      start += l.length + 1;
    }
    const counted = numberHaystack([p.counted ?? '', ...(p.about ?? [])]);
    const standing = (n: string) => lines.filter((l) => occurs(n, l.hay) && (l.bare || l.names.length > 0));
    // A day, a month, a year and a count of a few stand on many lines, and say nothing of which.
    const small = (n: string) => /^(?:\d{1,2}|(?:19|20)\d{2})$/.test(n);
    const found = (n: string) =>
      occurs(n, counted) || (small(n) ? lines.some((l) => occurs(n, l.hay)) : standing(n).length > 0);
    if (!numbers.every(found)) continue;
    const named = lines.filter((l) => !l.bare && l.names.length > 0);
    if (new Set(named.flatMap((l) => l.names)).size < (numbers.length ? NAMED_LEAST - 1 : NAMED_LEAST)) continue;
    const holding = [...new Set(numbers.filter((n) => !small(n)).flatMap((n) => standing(n).slice(0, 1)))];
    const told = new Set<string>();
    const naming = named.filter((l) => {
      const news = l.names.filter((n) => !told.has(n));
      for (const n of news) told.add(n);
      return news.length > 0;
    });
    return (holding.length ? holding : naming)
      .slice(0, TABLE_LINES)
      .map((l) => ({ segment_id: p.id, quote: p.text.slice(l.start, l.end), start: l.start, end: l.end }));
  }
  return undefined;
}

/**
 * The support of a line the verifier passed by quoting what code counted ("The whole list: 32 people"), which is no text
 * of the source: it stands on what was counted, the table the passage opens with. Its numbers are looked up apart. Pure.
 */
export function countedSupport(quotes: readonly string[], passages: TablePassage[]): Quote[] | undefined {
  const said = quotes.map(normName).filter((q) => q.length >= CELL_WORDS_MIN);
  for (const p of passages) {
    const told = (p.counted ?? '').split('\n').slice(1).map(normName).filter(Boolean);
    if (!told.some((t) => said.some((q) => t.includes(q) || q.includes(t)))) continue;
    const line = p.text.split('\n').find((l) => l.startsWith('|')) ?? p.text.split('\n')[0]!;
    const start = p.text.indexOf(line);
    return [{ segment_id: p.id, quote: line, start, end: start + line.length }];
  }
  return undefined;
}

/**
 * Whether every quote standing for a line is no more than the title of the source it was taken
 * from. A title names what a document is about and states none of it: a line that rests on a
 * title alone was written from the title, not from what the source says. (Found by the demo's
 * evaluation: a line added to cover a research note's cover block, a duty to park at the dock
 * that no source states, was passed on the words of the note's title.)
 */
export function titleOnly(quotes: Quote[], titleOf: (segmentId: string) => string | undefined): boolean {
  return (
    quotes.length > 0 &&
    quotes.every((q) => {
      const quote = normName(q.quote);
      const title = titleOf(q.segment_id);
      return quote.length > 0 && !!title && normName(title).includes(quote);
    })
  );
}

// ───────────────────────── what is kept of a verdict ─────────────────────────

/** What supports one line, as stored. */
export interface LineSupport {
  key: string;
  kind: ClaimKind;
  verdict: 'ok' | 'cite' | 'fix';
  quotes: Quote[];
}

export interface ClaimStats {
  checked: number;
  ok: number;
  cite: number;
  fix: number;
  drop: number;
  /** Lines held back for want of a usable verdict: the reply was cut short, unreadable, or silent on them. */
  unverified: number;
  /** Lines held back because none of their quotes stands in a passage they cite. */
  unquoted: number;
  /** Citations taken off verified lines: nothing was quoted from those passages. */
  cites_unquoted: number;
  linking: number;
  misread: number;
  unsupported: number;
  problems: Partial<Record<Problem, number>>;
  kinds: Partial<Record<ClaimKind, number>>;
  /** Tokens the verifier wrote, and how many lines it gave a usable verdict on. */
  completion_tokens: number;
  failed: boolean;
}

export const emptyStats = (): ClaimStats => ({
  checked: 0,
  ok: 0,
  cite: 0,
  fix: 0,
  drop: 0,
  unverified: 0,
  unquoted: 0,
  cites_unquoted: 0,
  linking: 0,
  misread: 0,
  unsupported: 0,
  problems: {},
  kinds: {},
  completion_tokens: 0,
  failed: false,
});

/** Count one verdict. */
export function tally(stats: ClaimStats, v: Verdict): void {
  stats[v.verdict]++;
  const defect = defectOf(v);
  if (defect) stats[defect]++;
  if (v.verdict !== 'ok' && v.problem) stats.problems[v.problem] = (stats.problems[v.problem] ?? 0) + 1;
  if (v.verdict !== 'drop') stats.kinds[v.kind] = (stats.kinds[v.kind] ?? 0) + 1;
}

export function addStats(into: ClaimStats, more: ClaimStats): ClaimStats {
  for (const k of [
    'checked',
    'ok',
    'cite',
    'fix',
    'drop',
    'unverified',
    'unquoted',
    'cites_unquoted',
    'linking',
    'misread',
    'unsupported',
    'completion_tokens',
  ] as const)
    into[k] += more[k];
  for (const [k, n] of Object.entries(more.problems))
    into.problems[k as Problem] = (into.problems[k as Problem] ?? 0) + n!;
  for (const [k, n] of Object.entries(more.kinds)) into.kinds[k as ClaimKind] = (into.kinds[k as ClaimKind] ?? 0) + n!;
  into.failed ||= more.failed;
  return into;
}

/** A line taken out of the page, and why: kept with the revision so that a person can see what the checks cost. */
export interface Held {
  why:
    | 'unverified'
    | 'unquoted'
    | 'title_only'
    | 'untrusted_number'
    | 'number_not_cited'
    | 'computed_wrong'
    | 'computed_ungrounded'
    | 'blend'
    | 'contact';
  line: string;
  numbers?: string[];
  /** The passages the figures were found in, by their labels: for a figure read unreliably, where it was read from. */
  passage?: string;
}

type HeldStats = { verify?: Partial<ClaimStats>; claims?: Partial<GateStats> & { held_lines?: Held[] } };

/**
 * Whether a draft is held for a person instead of published: the verifier could not be asked at
 * all; or at least four of the lines checked failed (dropped by the verifier, held back
 * unverified or unquoted, or taken out by code for a number no cited passage holds or a wrong
 * computation) and they are at least half of what was checked; or the lead, the page's core
 * statement, rests on figures read unreliably. A line whose figures were read unreliably is taken
 * out of the page rather than held with it: the page publishes without the line and shows the
 * passage itself where the line was its only coverage. Lighter losses publish what survived,
 * flagged for review as before (write/publish.ts, draftOf).
 */
export function claimsHeld(stats: HeldStats | Record<string, unknown>): { held: boolean; count: number } {
  const s = stats as HeldStats;
  const checked = s.verify?.checked ?? 0;
  const count =
    (s.verify?.drop ?? 0) + (s.verify?.unverified ?? 0) + (s.verify?.unquoted ?? 0) + (s.claims?.dropped ?? 0);
  return {
    held: !!s.verify?.failed || (checked > 0 && count >= 4 && count >= checked * 0.5) || !!s.claims?.lead_untrusted,
    count,
  };
}

/** Why a draft was held, as a reviewer reads it (compile/proposals.ts reasons): which lines, which figures, read from where, and why. */
export function heldReason(stats: HeldStats | Record<string, unknown>): Record<string, unknown> {
  const s = stats as HeldStats;
  const { count } = claimsHeld(s);
  return {
    type: 'claims_held',
    count,
    note: words.claims.held(count, !!s.claims?.lead_untrusted),
    lines: (s.claims?.held_lines ?? []).slice(0, 12).map((h) => ({ ...h, reason: words.claims.why[h.why] })),
  };
}

// ───────────────────────── what code decides after the verifier ─────────────────────────

/** Who stated what a document holds, and when: what an opinion or forecast drawn from it is attributed to. */
export interface Attribution {
  /** The organisation that issued it, then its authors: any of them named in the line attributes it. */
  names: string[];
  /** The date its content is from (as of, else issued), YYYY-MM-DD or YYYY-MM. */
  date?: string;
}

/** What is known of who issued and wrote each document and when. */
export async function attributionsOf(
  docs: Map<string, { issuer?: string | null; issued?: string | null }>,
): Promise<Map<string, Attribution>> {
  const profiles = await profilesOf([...docs.keys()]);
  const out = new Map<string, Attribution>();
  for (const [id, d] of docs) {
    const p = profiles.get(id);
    const names = [p?.issuer?.value, d.issuer, ...(p?.authors?.value ?? [])].filter(
      (x): x is string => !!x && x.trim().length >= 2,
    );
    const date = p?.dates.as_of?.value ?? p?.dates.issued?.value ?? d.issued ?? undefined;
    out.set(id, { names: [...new Set(names.map((n) => n.trim()))], ...(date ? { date } : {}) });
  }
  return out;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Whether a text says when a statement dated `date` was made: its year and, when the date has
 * one, its month, written together as a date ("2026년 3월", "2026. 3. 27.", "2026-03", "March
 * 2026", "27 Mar 2026"). The year alone does not tell apart two notes a firm wrote in one year,
 * and a year that is part of a period ("FY2026", "2026E") is what a forecast is about, not when
 * it was made: "Ninefold Research는 FY2026 매출 전망을 낮췄다" passed for dated. A date that
 * cannot be read is not held against the text.
 */
export function whenSaid(date: string, context: string): boolean {
  const m = /^(\d{4})(?:-(\d{2}))?/.exec(date);
  if (!m) return true;
  const year = `(?<![A-Za-z\\d])(?:${m[1]}|['’]${m[1]!.slice(2)})(?![A-Za-z\\d])`;
  if (!m[2]) return new RegExp(year).test(context);
  const month = Number(m[2]);
  const name = `${MONTHS[month - 1]}[a-z]*\\.?`;
  return [
    `${year}\\s*(?:년\\s*0?${month}\\s*월|[.\\-/]\\s*0?${month}(?!\\d))`,
    `(?<![A-Za-z])${name}\\s+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?${year}`,
  ].some((p) => new RegExp(p, 'iu').test(context));
}

/** Whether a line, the heading above it or the page's title names who stated it and when (whenSaid). */
export function attributed(context: string, sources: Attribution[]): boolean | undefined {
  const known = sources.filter((s) => s.names.length);
  if (known.length === 0) return undefined;
  const norm = normName(context);
  return known.some((s) => s.names.some((n) => norm.includes(normName(n))) && (!s.date || whenSaid(s.date, context)));
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
/** As numbers are written in Korea and Japan and in London; in the rest of Britain ("0113 496 0201", "07700 900001"); and in North America ("(202) 555-0143"). */
const PHONE = new RegExp(
  [
    String.raw`(?<![\d.])(?:\+\s?\d{1,3}[-.\s]?)?\(?0\d{1,2}\)?[-.\s]?\d{3,4}[-.\s]\d{4}(?!\d)`,
    String.raw`(?<![\d.,-])\(?0\d{3,4}\)?\s\d{3}\s?\d{3,4}(?![\d-])`,
    String.raw`(?<![\d.,-])(?:\+?1[-.\s])?(?:\([2-9]\d{2}\)\s?|[2-9]\d{2}[-.])\d{3}[-.]\d{4}(?![\d-])`,
  ].join('|'),
);
/**
 * A number without an area code given as somebody's line ("작성관의 연락처는 700-4185이다"), as
 * offices give their extensions. A bare 700-4185 can be a rule number or a range as well, so it
 * counts only after the word that announces it.
 */
const LOCAL_PHONE =
  /(?:\b(?:tel|phone|fax|mobile)\b|전화|연락처|팩스)(?:\s*번호)?\s*(?:[은는이가]|[.:：])?\s*\d{3,4}-\d{4}(?!\d)/i;
/** The words that announce a contact detail ("Tel.", "이메일:"), taken out with it. */
const LABEL = /(?:\b(?:tel|phone|fax|e-?mail|mobile)\b|전화|이메일|연락처|팩스)\s*[.:：]?\s*/;
// A number may be given as a range of lines ("02-1234-5678~9"): the range goes with it.
const CONTACT = new RegExp(
  `(?:${LABEL.source})?(?:${EMAIL.source}|(?:${PHONE.source})(?:\\s*~\\s*\\d{1,4})?)|${LOCAL_PHONE.source}`,
  'gi',
);
/** The marker that opens a list item, kept when the item's first sentence goes. */
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const CITES = /\[@[a-z0-9_]+\]/g;

/** Whether a text holds a personal contact detail: an e-mail address or a telephone number. */
export const hasContact = (text: string): boolean => EMAIL.test(text) || PHONE.test(text) || LOCAL_PHONE.test(text);

/** Brackets that hold contact details and nothing else ("담당(전화 700-4185)이며"): the sentence reads on without them. */
const withoutContactBrackets = (text: string): string =>
  text.replace(/\s*\(([^()]*)\)/g, (all, inner: string) =>
    hasContact(inner) && !/[\p{L}\p{N}]/u.test(inner.replace(CONTACT, '')) ? '' : all,
  );

/** What an item of a list gives the number of ("- Reception: 020 7946 1000"); nothing where it says only that it is one ("- 전화번호: …"). */
function numberOf(item: string): string | undefined {
  const of = /^(.*\S)\s*[:：]\s*$/.exec(item.replace(CITES, '').replace(CONTACT, ''))?.[1];
  return of && !new RegExp(LABEL.source, 'i').test(of) ? of : undefined;
}

/**
 * A line without the contact details it holds. Details in brackets of their own go with the
 * brackets, and an item that gives a number is left as what the number is of. A sentence that still
 * holds one goes whole, since taking the detail out of it leaves "전화번호는 이다"; its citations move to the end of the line, where a citation may stand for the
 * whole line. A table row loses the details from its cells.
 */
export function withoutContact(line: string): string {
  const row = /^\s*\|/.test(line);
  let out: string;
  if (row) out = line.replace(CONTACT, '').replace(/☎\s*/g, '');
  else {
    const item = ITEM.exec(line)?.[0] ?? '';
    const kept: string[] = [];
    const moved: string[] = [];
    const of = item && numberOf(line.slice(item.length));
    if (of) return `${item}${of}${(line.match(CITES) ?? []).join('')}`;
    for (const sentence of sentencesOf(line.slice(item.length))) {
      const s = withoutContactBrackets(sentence);
      if (hasContact(s)) moved.push(...(s.match(CITES) ?? []));
      else kept.push(s);
    }
    const rest = kept.join(' ');
    out = `${item}${rest}${[...new Set(moved)].filter((c) => !rest.includes(c)).join('')}`;
  }
  return (
    out
      .replace(/\(\s*[,/|·]?\s*\)/g, '')
      .replace(/\|\s*[,/·]\s*/g, '| ')
      // Separators left dangling; in a table row the bars are the cells' and stay.
      .replace(row ? /\s*[,/·](?=\s*(?:[,/·|]|\[@|$))/g : /\s*[,/|·](?=\s*(?:[,/|·]|\[@|$))/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+(\[@)/g, '$1')
      .trimEnd()
  );
}

/** A passage as it may be put on a page: its lines without the contact details in them, those that say nothing else left out. */
export const withoutContactLines = (text: string): string =>
  text
    .split('\n')
    .flatMap((line) => {
      if (!hasContact(line)) return [line];
      const rest = withoutContact(line);
      return /[\p{L}\p{N}]{2,}/u.test(rest.replace(ITEM, '')) ? [rest] : [];
    })
    .join('\n');

/** What of a line a page may be asked to carry: all but the contact details it would lose again. */
export const lessContact = (line: string): string => line.replace(CONTACT, '');

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}[\s|:-]*$/;
/**
 * A table without the columns that taking the contact details out left empty: "Email", over nothing in any row. What an
 * emptied cell cites stands in the last cell of its row. Pure.
 */
export function withoutEmptied(lines: string[], keep: (index: number) => boolean = () => false): string[] {
  const out = [...lines];
  for (let from = 0; from < lines.length; from++) {
    if (!TABLE_ROW.test(lines[from]!) || !TABLE_RULE.test(lines[from + 1] ?? '')) continue;
    let end = from + 2;
    while (end < lines.length && TABLE_ROW.test(lines[end]!)) end++;
    const at = Array.from({ length: end - from }, (_, k) => from + k);
    const cells = new Map(
      at.map(
        (i) =>
          [
            i,
            lines[i]!.trim()
              .slice(1, -1)
              .split(/(?<!\\)\|/),
          ] as const,
      ),
    );
    const [head, , ...rows] = at.map((i) => cells.get(i)!);
    const empty = head!.flatMap((_, k) =>
      k > 0 && rows.length && rows.every((r) => !(r[k] ?? '').replace(CITES, '').trim()) ? [k] : [],
    );
    if (empty.length && !at.some(keep) && rows.every((r) => r.length === head!.length))
      for (const i of at) {
        const row = cells.get(i)!;
        const left = row.filter((_, k) => !empty.includes(k));
        const cites = empty.flatMap((k) => row[k]!.match(CITES) ?? []).filter((c) => !left.join('').includes(c));
        if (cites.length) left.push(`${left.pop()!.trimEnd()} ${[...new Set(cites)].join('')} `);
        out[i] = `|${left.join('|')}|`;
      }
    from = end - 1;
  }
  return out;
}

/** How a line needs to be read by `gateClaims`. */
/** A line is not given a passage for its figures beyond this many. */
const MOST_CITED = 6;

export interface GateInput {
  body: string;
  summary: string;
  title: string;
  /** The page's passages: id, document, label and text, with their extraction flags. */
  passages: Map<string, CitedPassage & { label: string }>;
  /** What is known of each document's author and date, and what may be said of it beside its passages (title, date). */
  attributions: Map<string, Attribution>;
  about: Map<string, string[]>;
  /** What the verifier said of the lines it checked in this pass, by their wording. */
  claimed: Map<string, LineSupport>;
  /** Lines not to touch: carried over as published, or written by people. */
  keep: (index: number, line: string) => boolean;
  /** The lead is a person's. */
  keepSummary?: boolean;
}

export interface GateStats {
  /** Lines taken out because a figure stands only where it was read unreliably. */
  untrusted: number;
  /** The lead was one of them: the page's core statement rests on such figures. */
  lead_untrusted: boolean;
  /** Lines taken out for a figure no cited passage holds, or a computation that does not hold. */
  dropped: number;
  attributed_by_rule: number;
  attribution_unknown: number;
  contacts_removed: number;
}

export interface Gated {
  body: string;
  summary: string;
  /** Lines reworded here, from their wording before to after: what supports them is the same. */
  rekeyed: Map<string, string>;
  held: Held[];
  stats: GateStats;
}

/**
 * Put a note at the end of a line's last sentence, inside it: before its full stop and before the
 * citations on either side of the stop ("…전망했다(나인폴드, 2026. 4.)[@a]." and "…전망했다(나인폴드,
 * 2026. 4.).[@a]"). Put after them, the note stood outside the sentence it is part of: "…것이다[@a].
 * (나인폴드, 2026. 4.)" read as a line of its own. The pack's note brings its own spacing.
 */
export const beforeCites = (line: string, note: string): string => {
  const m = /((?:\s*\[@[a-z0-9_]+\])*)\s*([.。!?]?)((?:\s*\[@[a-z0-9_]+\])*)\s*$/.exec(line)!;
  const head = line.slice(0, m.index).trimEnd();
  return `${head}${note}${m[1]!.replace(/\s+/g, '')}${m[2]}${m[3]!.replace(/\s+/g, '')}`;
};

/**
 * The checks code can make of the lines the verifier passed. Each line is judged against the
 * passages it cites; a line that fails is taken out and recorded (`held`), and an opinion or a
 * forecast that names neither who nor when gets its source's name and date added to it. Who and
 * when may be said by the line, the page's title or lead, or a line before it under the same
 * heading: a reader reads on from there, and the note on every line of a page about one report
 * repeated what its lead had said (290 lines of 20,600 in a wiki of Korean reports).
 */
export function gateClaims(i: GateInput): Gated {
  const stats: GateStats = {
    untrusted: 0,
    lead_untrusted: false,
    dropped: 0,
    attributed_by_rule: 0,
    attribution_unknown: 0,
    contacts_removed: 0,
  };
  const held: Held[] = [];
  const rekeyed = new Map<string, string>();
  const lines = i.body.split('\n');
  const headingAt = (n: number) => {
    for (let k = n; k >= 0; k--) {
      const m = /^#{2,6}\s+(.*)$/.exec(lines[k] ?? '');
      if (m) return m[1]!;
    }
    return '';
  };

  // What a reader of a line has read before it: the title and the lead of the page, its heading and the lines above it under that heading.
  const plainOf = (t: string) => t.replace(/\[@[a-z0-9_]+\]/g, '');
  const page = `${i.title}\n${plainOf(i.summary)}`;
  let above: string[] = [];

  /** The line as it may stand, or null when it may not stand at all. */
  const judge = (text: string, heading: string): string | null => {
    const cites = citedIds(text);
    const cited = cites.map((id) => i.passages.get(id)).filter((p): p is CitedPassage & { label: string } => !!p);
    const plain = text.replace(/\[@[a-z0-9_]+\]/g, '');
    if (hasContact(plain)) {
      const cleaned = withoutContact(text);
      stats.contacts_removed++;
      if (!/[\p{L}\p{N}]{2,}/u.test(cleaned.replace(/\[@[a-z0-9_]+\]/g, '').replace(/^\s*[-*+]\s*/, ''))) {
        held.push({ why: 'contact', line: plain.slice(0, 200) });
        return null;
      }
      text = cleaned;
    }
    if (cited.length === 0) return text;
    text = inPageNotation(text, cited);
    const computed = computedProblems(text, cited);
    if (computed.length) {
      const why = computed[0]!.why;
      held.push({
        why:
          why === 'wrong' || why === 'invalid'
            ? 'computed_wrong'
            : why === 'ungrounded'
              ? 'computed_ungrounded'
              : 'blend',
        line: plain.slice(0, 200),
        numbers: computed.map((c) => `${c.computed.value}=${c.computed.formula}`),
      });
      stats.dropped++;
      return null;
    }
    const shaky = untrustedFigures(text, cited);
    if (shaky.length) {
      held.push({
        why: 'untrusted_number',
        line: plain.slice(0, 200),
        numbers: shaky.slice(0, 6),
        passage: cited
          .filter((p) => p.untrusted)
          .map((p) => p.label)
          .join(', ')
          .slice(0, 200),
      });
      stats.untrusted++;
      return null;
    }
    const about = [...new Set(cited.map((p) => p.document_id))].flatMap((d) => i.about.get(d) ?? []);
    let missing = missingFigures(text, cited, about);
    // Found in another passage of the same sources, said of the same thing: the line cites that one as well.
    while (missing.length) {
      const sources = new Set(cited.map((p) => p.document_id));
      const beside = holderOf(
        text,
        missing,
        [...i.passages.values()].filter((p) => sources.has(p.document_id) && !cited.some((c) => c.id === p.id)),
      );
      const left = beside ? missingFigures(text, [...cited, beside], about) : missing;
      if (!beside || left.length >= missing.length || cited.length >= MOST_CITED) break;
      cited.push(i.passages.get(beside.id)!);
      text = text.replace(/(\[@[a-z0-9_]+\])(?![\s\S]*\[@)/, `$1[@${beside.id}]`);
      missing = left;
    }
    if (missing.length) {
      held.push({ why: 'number_not_cited', line: plain.slice(0, 200), numbers: missing.slice(0, 6) });
      stats.dropped++;
      return null;
    }
    const kind = i.claimed.get(lineKey(text))?.kind;
    if (kind === 'opinion' || kind === 'forecast') {
      const sources = [...new Set(cited.map((p) => p.document_id))]
        .map((d) => i.attributions.get(d))
        .filter((a): a is Attribution => !!a);
      const ok = attributed(`${page}\n${heading}\n${above.join('\n')}\n${plain}`, sources);
      if (ok === undefined) stats.attribution_unknown++;
      else if (!ok && !/^\s*\|/.test(text)) {
        const s = sources.find((x) => x.names.length)!;
        text = beforeCites(text, words.claims.attribution(s.names[0]!, s.date));
        stats.attributed_by_rule++;
      }
    }
    return text;
  };

  const out: string[] = [];
  /** Lines of `out` that people wrote, or that stand as published. */
  const theirs = new Set<number>();
  lines.forEach((line, n) => {
    if (/^#{2,6}\s/.test(line)) above = [];
    const unit = units(line)[0];
    if (!unit || i.keep(n, line)) {
      if (unit) theirs.add(out.length);
      out.push(line);
      above.push(plainOf(line));
      return;
    }
    const before = lineKey(line);
    const after = judge(line, headingAt(n));
    if (after === null) return;
    if (after !== line) rekeyed.set(before, lineKey(after));
    out.push(after);
    above.push(plainOf(after));
  });
  above = [];
  let summary = i.summary;
  if (!i.keepSummary && summary) {
    const before = stats.untrusted;
    const judged = judge(summary, '');
    if (stats.untrusted > before) stats.lead_untrusted = true;
    if (judged === null) summary = '';
    else {
      if (judged !== summary) rekeyed.set(lineKey(summary), lineKey(judged));
      summary = judged;
    }
  }
  const body = stats.contacts_removed ? withoutEmptied(out, (n) => theirs.has(n)) : out;
  const now = new Map(out.flatMap((l, n) => (body[n] === l ? [] : [[lineKey(l), lineKey(body[n]!)] as const])));
  for (const [from, to] of rekeyed) if (now.has(to)) rekeyed.set(from, now.get(to)!);
  for (const [from, to] of now) if (!rekeyed.has(from)) rekeyed.set(from, to);
  return { body: body.join('\n'), summary, rekeyed, held, stats };
}

/** The verifier's records under the wording lines have after `gateClaims` reworded them. */
export function rekey(claimed: Map<string, LineSupport>, rekeyed: Map<string, string>): void {
  for (const [from, to] of rekeyed) {
    const s = claimed.get(from);
    if (s && !claimed.has(to)) claimed.set(to, { ...s, key: to });
  }
}

/**
 * An embedded passage that holds a contact detail is not shown on the page, nor the bold label
 * above it: the page would print the analyst's e-mail word for word.
 */
export function withoutContactEmbeds(
  body: string,
  textOf: (id: string) => string | undefined,
): { body: string; removed: number } {
  const lines = body.split('\n');
  const drop = new Set<number>();
  lines.forEach((l, n) => {
    const m = /^\s*(?:[-*+]\s+)?\{\{원문:([a-z0-9_]+)\}\}\s*$/.exec(l);
    if (!m || !hasContact(textOf(m[1]!) ?? '')) return;
    drop.add(n);
    let k = n - 1;
    while (k >= 0 && !lines[k]!.trim()) k--;
    if (k >= 0 && /^\*\*[^*]+\*\*$/.test(lines[k]!.trim())) drop.add(k);
  });
  if (drop.size === 0) return { body, removed: 0 };
  return {
    body: lines
      .filter((_, n) => !drop.has(n))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd(),
    removed: drop.size,
  };
}

// ───────────────────────── stored support ─────────────────────────

/** What supports each line of the final text: the verifier's records whose line still stands, for the passages it still cites. */
export function finalSupport(
  summary: string,
  body: string,
  claimed: Map<string, LineSupport>,
): Array<LineSupport & { segment_id: string }> {
  const out: Array<LineSupport & { segment_id: string }> = [];
  const seen = new Set<string>();
  for (const line of [summary, ...body.split('\n')]) {
    const key = lineKey(line);
    const s = key ? claimed.get(key) : undefined;
    if (!s) continue;
    const cites = new Set(citedIds(line));
    for (const id of new Set(s.quotes.map((q) => q.segment_id))) {
      if (!cites.has(id) || seen.has(`${key}\n${id}`)) continue;
      seen.add(`${key}\n${id}`);
      out.push({ ...s, key, segment_id: id, quotes: s.quotes.filter((q) => q.segment_id === id) });
    }
  }
  return out;
}

/** Keep what supports the lines of a page. A line already recorded with the same passage gets the newer verdict. */
export async function storeSupport(rows: Array<LineSupport & { segment_id: string }>): Promise<void> {
  if (rows.length === 0) return;
  const model = modelFor('verify');
  const data = rows.map((r) => ({
    claim_key: r.key,
    segment_id: r.segment_id,
    quotes: r.quotes.map(({ quote, start, end }) => ({ quote, ...(start !== undefined ? { start, end } : {}) })),
    kind: r.kind,
    verdict: r.verdict,
  }));
  await sql`
    insert into claim_support (claim_key, segment_id, quotes, kind, verdict, model, prompt_version)
    select x.claim_key, x.segment_id, x.quotes, x.kind, x.verdict, ${model}, ${PROMPT_VERSION}
    from jsonb_to_recordset(${sql.json(data as never)}) as x(claim_key text, segment_id text, quotes jsonb, kind text, verdict text)
    where exists (select 1 from segments s where s.id = x.segment_id)
    on conflict (claim_key, segment_id) do update set quotes = excluded.quotes, kind = excluded.kind, verdict = excluded.verdict,
      model = excluded.model, prompt_version = excluded.prompt_version, created_at = now()`;
}

/** One citation mark's supporting words, as a page is served (the reader's source panel highlights them). */
export interface MarkQuote {
  segment_id: string;
  /** Index of the citation mark in `summary + "\n" + body`, counting from 0. */
  mark: number;
  start: number;
  end: number;
  quote: string;
}

/**
 * For each citation mark of a page, the words that support its line and what kind of claim the
 * line is. Marks whose line no verifier quoted for (a person's line, a page written before
 * quotes were kept) have neither: the reader is shown the passage whole.
 */
export async function pageClaims(
  summary: string,
  body: string,
): Promise<{ quotes: MarkQuote[]; claims: Array<{ mark: number; kind: ClaimKind }> }> {
  const marks: Array<{ mark: number; key: string; segment_id: string }> = [];
  let mark = 0;
  for (const line of [summary, ...body.split('\n')]) {
    const key = lineKey(line);
    for (const m of line.matchAll(/\[@([a-z0-9_]+)\]/g)) marks.push({ mark: mark++, key, segment_id: m[1]! });
  }
  const keyed = marks.filter((m) => m.key);
  if (keyed.length === 0) return { quotes: [], claims: [] };
  type Row = {
    claim_key: string;
    segment_id: string;
    quotes: Array<{ quote: string; start?: number; end?: number }>;
    kind: ClaimKind;
  };
  const rows = await sql<Row[]>`
    select claim_key, segment_id, quotes, kind from claim_support
    where claim_key = any(${[...new Set(keyed.map((m) => m.key))]}) and segment_id = any(${[...new Set(keyed.map((m) => m.segment_id))]})`.catch(
    (e: { code?: string }) => {
      // A database not yet migrated (032_claims.sql) has nothing to say about support: the reader shows passages whole.
      if (e.code === '42P01') return [] as Row[];
      throw e;
    },
  );
  const byPair = new Map(rows.map((r) => [`${r.claim_key}\n${r.segment_id}`, r]));
  const kindOf = new Map(rows.map((r) => [r.claim_key, r.kind]));
  // A synthesis is what the wiki concludes by setting sources side by side. A line that brings together passages of one
  // source restates that source: the reader is shown it as what the source lays down, not told that the AI compared.
  const synthesized = [...kindOf].filter(([, kind]) => kind === 'synthesis').map(([key]) => key);
  if (synthesized.length) {
    const ids = [...new Set(keyed.filter((m) => kindOf.get(m.key) === 'synthesis').map((m) => m.segment_id))];
    const docOf = new Map(
      (
        await sql<{ id: string; document_id: string }[]>`select id, document_id from segments where id = any(${ids})`
      ).map((r) => [r.id, r.document_id]),
    );
    for (const key of synthesized) {
      const sources = new Set(keyed.filter((m) => m.key === key).map((m) => docOf.get(m.segment_id) ?? m.segment_id));
      if (sources.size < 2) kindOf.set(key, 'fact');
    }
  }
  const quotes: MarkQuote[] = [];
  const claims: Array<{ mark: number; kind: ClaimKind }> = [];
  for (const m of keyed) {
    const kind = kindOf.get(m.key);
    if (kind) claims.push({ mark: m.mark, kind });
    for (const q of byPair.get(`${m.key}\n${m.segment_id}`)?.quotes ?? []) {
      if (q.start !== undefined && q.end !== undefined)
        quotes.push({ segment_id: m.segment_id, mark: m.mark, start: q.start, end: q.end, quote: q.quote });
    }
  }
  return { quotes, claims };
}

/** Said to the verifier after a line: what code found about its numbers, so that the model does not compare digits itself. */
export function numbersNote(text: string, cited: CitedPassage[], about: string[]): string {
  const shaky = untrustedFigures(text, cited);
  if (shaky.length) return ` ${prompts.verify.untrustedNumbers(shaky.join(', '))}`;
  const missing = missingFigures(text, cited, about);
  if (missing.length) return ` ${prompts.verify.numbersNotFound(missing.join(', '))}`;
  const miscounted = countsUnsaid(text, cited, about);
  if (miscounted.length) return ` ${prompts.verify.countsUnsaid(miscounted.join(', '))}`;
  const computed = computedProblems(text, cited);
  if (computed.length)
    return ` ${prompts.verify.computedWrong(computed.map((c) => `${c.computed.value} ≠ ${c.computed.formula}`).join(', '))}`;
  return '';
}
