/**
 * Numbers on a page: the ones it computes, and the ones it may not state.
 *
 * A page may state four kinds of number, and they are kept apart:
 *   - the value a source prints, copied as printed and found in a passage the line cites;
 *   - the value as extracted, which is the same thing unless the extraction is in doubt: a
 *     number that stands only in a row of bare numbers of a passage flagged as having lost its
 *     table, its cells or its characters (parse/quality.ts, compile/trust.ts) is not the sole
 *     basis of a published number;
 *   - a normalised value (thousands separators, dotted dates, signs): only ever used to look
 *     a number up, never written;
 *   - a computed value: a difference, a ratio, a rate of change the writer worked out. It is
 *     written followed by a mark holding its formula, `185억 원{{계산:1,824-1,639}}`, in which
 *     every input is a number of the passages the line cites. The result is computed again
 *     here and a line whose result does not follow from its formula is not published.
 *
 * Inputs from two documents may be compared (a difference or a ratio of two values), never
 * combined into one figure: a sum or an average of different authors' numbers is a number no
 * source stated, presented as if one had.
 */

import { numberRuns, numbersWithoutTable } from '../parse/quality.ts';
import { withoutTimes } from '../search/values.ts';
import { otherTongue } from '../util/tongue.ts';
import { COMPUTED_MARK as COMPUTED, factualNumbers, numberHaystack, sentencesOf } from './markup.ts';
import { wordNumbers } from './spelled.ts';
import { countsIn, MEASURE, writtenOtherwise } from './stated.ts';

/** A computed value as the page states it. */
export interface Computed {
  /** The value written before the mark, as written ("185", "10.1", "-13.5"). */
  value: string;
  /** What follows the value up to the mark: its unit ("억 원", "%"). */
  unit: string;
  formula: string;
  /** The numbers the formula reads, without thousands separators; constants (10, 100, 1000 …, single digits) left out. */
  inputs: string[];
  /** The whole of "value unit{{계산:formula}}" as it stands in the line. */
  whole: string;
}

const VALUE_BEFORE = /([-−]?\d[\d,]*(?:\.\d+)?)((?:\s?[^\s\d{}()[\].,;:!?|]{1,4}){0,2})\s*$/;
const NUMBER_TOKEN = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
/**
 * A power of ten in a formula converts a unit (×100 for a percentage, ÷10,000 for 억 → 조), and a
 * single digit counts (an average of two, a rate of change less one): neither is a figure.
 */
const CONSTANT = /^(?:10*|\d)$/;

/** The computed values of a line, in order. A mark with no number before it is returned with an empty value. */
export function computedIn(text: string): Computed[] {
  const out: Computed[] = [];
  for (const m of text.matchAll(COMPUTED)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const v = VALUE_BEFORE.exec(before);
    const formula = m[1]!.trim();
    out.push({
      value: v ? v[1]!.replace(/,/g, '').replace('−', '-') : '',
      unit: v ? v[2]!.trim() : '',
      formula,
      inputs: inputsOf(formula),
      whole: v ? `${v[0]}${m[0]}` : m[0],
    });
  }
  return out;
}

export const inputsOf = (formula: string): string[] =>
  [...formula.matchAll(NUMBER_TOKEN)].map((m) => m[0].replace(/,/g, '')).filter((n) => !CONSTANT.test(n));

/**
 * The value of a formula of numbers, + − × ÷ (also * and /) and brackets; undefined when it is
 * anything else or divides by zero. Read by a small parser, never by `eval`.
 */
export function evaluate(formula: string): number | undefined {
  const tokens = formula
    .replace(/[−–]/g, '-')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|[-+*/()]|\S/g);
  if (!tokens) return undefined;
  let at = 0;
  const peek = () => tokens[at];
  const expr = (): number | undefined => {
    let left = term();
    while (left !== undefined && (peek() === '+' || peek() === '-')) {
      const op = tokens[at++];
      const right = term();
      left = right === undefined ? undefined : op === '+' ? left + right : left - right;
    }
    return left;
  };
  const term = (): number | undefined => {
    let left = factor();
    while (left !== undefined && (peek() === '*' || peek() === '/')) {
      const op = tokens[at++];
      const right = factor();
      if (right === undefined || (op === '/' && right === 0)) return undefined;
      left = op === '*' ? left * right : left / right;
    }
    return left;
  };
  const factor = (): number | undefined => {
    const t = tokens[at++];
    if (t === undefined) return undefined;
    if (t === '-') {
      const f = factor();
      return f === undefined ? undefined : -f;
    }
    if (t === '(') {
      const inner = expr();
      return tokens[at++] === ')' ? inner : undefined;
    }
    return /^\d/.test(t) ? Number(t.replace(/,/g, '')) : undefined;
  };
  const value = expr();
  return at === tokens.length && value !== undefined && Number.isFinite(value) ? value : undefined;
}

/**
 * Whether the value written is what the formula gives, to the precision it is written in
 * ("10.1" stands for anything from 10.05 to 10.15). The direction of a change is said in words
 * ("185억 원 낮다"), so the sign is not compared.
 */
export function agrees(c: Pick<Computed, 'value' | 'formula'>): 'ok' | 'wrong' | 'invalid' {
  const result = evaluate(c.formula);
  if (result === undefined || c.value === '' || inputsOf(c.formula).length === 0) return 'invalid';
  const decimals = /\.(\d+)$/.exec(c.value)?.[1]?.length ?? 0;
  const tolerance = 0.5 * 10 ** -decimals + 1e-9 * Math.abs(result);
  return Math.abs(Math.abs(result) - Math.abs(Number(c.value))) <= tolerance ? 'ok' : 'wrong';
}

/** Whether a number stands in a text prepared by `numberHaystack`, as a number of its own. */
export const occurs = (n: string, haystack: string): boolean =>
  new RegExp(`(?<![\\d.])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\d])`).test(haystack);

/**
 * The line as its sources are asked about it: every computed value replaced by its inputs, each
 * with the value's unit. The result of a computation is in no source and is checked by `agrees`;
 * its inputs are, and are looked up like any number the line states.
 */
export const asInputs = (text: string): string =>
  computedIn(text).reduce((t, c) => t.replace(c.whole, ` ${c.inputs.map((n) => `${n}${c.unit}`).join(' ')} `), text);

/** A passage a line cites, as the checks of its numbers need it. */
export interface CitedPassage {
  id: string;
  document_id: string;
  /** Label and text: where its numbers are looked up. */
  text: string;
  /** Its numbers or table structure were not read reliably (compile/trust.ts, parse/quality.ts). */
  untrusted?: boolean;
  /** Whether its source writes decimals with a comma, where the source says so (util/notation.ts). */
  comma?: boolean;
}

/** Its numbers as they are looked up, read once for all the lines that ask. */
const lookedIn = new WeakMap<CitedPassage, string>();
function hayOf(p: CitedPassage): string {
  const known = lookedIn.get(p) ?? numberHaystack([p.text], p.comma);
  lookedIn.set(p, known);
  return known;
}

/** What is wrong with the computed values of a line, if anything. */
export interface ComputedProblem {
  computed: Computed;
  why: 'wrong' | 'invalid' | 'ungrounded' | 'blend';
}

/**
 * Check every computed value of a line against the passages it cites: the result follows from
 * the formula, every input is a number of a cited passage, and inputs drawn from different
 * documents are only compared (two of them, no sum), never combined.
 */
export function computedProblems(text: string, cited: CitedPassage[]): ComputedProblem[] {
  const out: ComputedProblem[] = [];
  const hay = cited.map((p) => ({ p, h: hayOf(p) }));
  for (const c of computedIn(text)) {
    const verdict = agrees(c);
    if (verdict !== 'ok') {
      out.push({ computed: c, why: verdict });
      continue;
    }
    const holders = c.inputs.map((n) => new Set(hay.filter((x) => occurs(n, x.h)).map((x) => x.p.document_id)));
    if (holders.some((h) => h.size === 0)) {
      out.push({ computed: c, why: 'ungrounded' });
      continue;
    }
    // One document holds every input: a computation within one source.
    const common = [...holders[0]!].filter((d) => holders.every((h) => h.has(d)));
    if (common.length === 0 && (c.inputs.length > 2 || /\+/.test(c.formula))) out.push({ computed: c, why: 'blend' });
  }
  return out;
}

/**
 * The figures of a line a reader takes as data, with computed values read as their inputs:
 * numbers of two digits or more and decimals, but not years, which a page repeats from its
 * sources' dates rather than from their tables.
 */
export const figures = (text: string): string[] =>
  // Other marks carry ids, and an id is not a quantity.
  factualNumbers(asInputs(text).replace(/\{\{[^}]*\}\}/g, ' ')).filter(
    (n) => !/^(?:19|20)\d{2}$/.test(n) && (n.length > 1 || n.includes('.')),
  );

/**
 * What of a flagged passage was still read as sentences: its lines without the rows of bare
 * numbers a table left behind (parse/quality.ts). A number a sentence states ("견인 건수는 77% 늘었다")
 * was read with what it is the number of; one from a row of numbers was not.
 */
const prose = (text: string): string =>
  text
    .split('\n')
    .filter((l) => !numbersWithoutTable(l))
    .map((l) => numberRuns(l).reduce((x, run) => x.replace(run, ' '), l))
    .join('\n');

/**
 * The figures of a line that rest only on what was read unreliably: every cited passage that
 * holds the number is flagged (a table read as a run of numbers, a scan read poorly), and holds
 * it only in a row of bare numbers, not in a sentence. Such a number may be right; nobody can
 * tell from the passage which cell it was.
 */
export function untrustedFigures(text: string, cited: CitedPassage[]): string[] {
  if (!cited.some((p) => p.untrusted)) return [];
  const hay = cited.map((p) => ({
    whole: hayOf(p),
    read: p.untrusted ? numberHaystack([prose(p.text)], p.comma) : hayOf(p),
  }));
  return figures(text).filter((n) => {
    const holders = hay.filter((x) => occurs(n, x.whole));
    return holders.length > 0 && holders.every((x) => !occurs(n, x.read));
  });
}

/** What a count is said with: "13개 지점", "7곳", "12 stores", "20 US cities". */
const COUNTED =
  /^(?:\s?(?:개|곳|명|건|가지|종|팀|대|점|편|권|항목)|\s(?:[A-Z]{2,3}\s|(?:non-)?[A-Z][\w-]*\s)?([a-zA-Z]{3,}))/;
/** What follows a number of a sentence that says how many there are of something, and not how much or how long. */
const saidAsCount = (text: string, n: string): boolean => {
  const at = new RegExp(`(?<![\\d.,])${n}(?![\\d.,]\\d|\\d)`).exec(text);
  const counted = at && COUNTED.exec(text.slice(at.index + n.length));
  return !!counted && !(counted[1] && MEASURE.test(counted[1].toLowerCase()));
};
/** Whether a number is how many things its own sentence lists: the reader has them there to count. */
const countsItsList = (text: string, n: string): boolean =>
  sentencesOf(text).some((s) => saidAsCount(s, n) && s.split(/[,、]\s/).length === Number(n));

/**
 * Whether a count a text gives is what counting in these passages comes to, or one they write out in words: "직원 5명" over
 * a table of five, "6개" for "six bays". No figure of theirs says it, and it is no invention.
 */
export function countedIn(passages: readonly string[]): (text: string, n: string) => boolean {
  let known: Set<number> | undefined;
  return (text, n) => {
    if (!saidAsCount(text, n)) return false;
    known ??= new Set(passages.flatMap((p) => [...countsIn(p, true), ...wordNumbers(p)]));
    return known.has(Number(n));
  };
}

/** Figures that go together as a telephone number does, however they are set apart: "+47 555 01 001", "010-5550-0102". */
const RUN = /(?<![\d.,])\+?\(?\d[\d\s().-]{6,20}\d(?![\d.,]*\d)/g;
const digits = (said: string): string => said.replace(/\D/g, '');
/** A line without the telephone numbers its passages hold: "+47 555 01 001" is not 47,555 of anything. */
const lessPhones = (text: string, cited: readonly CitedPassage[]): string => {
  let known: Set<string> | undefined;
  return text.replace(RUN, (said) => {
    if (digits(said).length < 8) return said;
    known ??= new Set(cited.flatMap((p) => [...p.text.matchAll(RUN)].map((m) => digits(m[0]))));
    return known.has(digits(said)) ? ' ' : said;
  });
};

/**
 * The figures of a line that none of the passages it cites, nor what is known of their documents, holds: but for a count
 * of what the line itself lists, or the passages do, and for one they write another way (stated.ts, writtenOtherwise).
 */
export function missingFigures(text: string, cited: CitedPassage[], about: string[] = []): string[] {
  const hay = [...cited.map(hayOf), numberHaystack(about)].join('\n');
  const counted = countedIn(cited.map((p) => p.text));
  const otherwise = writtenOtherwise([...cited, ...about.map((a) => ({ text: a }))]);
  return figures(lessPhones(text, cited)).filter(
    (n) => !occurs(n, hay) && !countsItsList(text, n) && !counted(text, n) && !otherwise(asInputs(text), n),
  );
}

/** Every place of a figure in a text, with the word before it and the one after: what the figure is said of. */
const placesOf = (text: string, figure: string): Array<{ before?: string; after?: string }> =>
  [...text.matchAll(new RegExp(`(?<![\\d.])${figure.replace('.', '\\.')}(?![\\d]|\\.\\d)`, 'g'))].map((m) => ({
    before: /(\p{L}+)[^\p{L}\p{N}.]{0,3}$/u.exec(text.slice(Math.max(0, m.index - 30), m.index))?.[1],
    after: /^[^\p{L}\p{N}.]{0,3}(\p{L}+)/u.exec(text.slice(m.index + figure.length, m.index + figure.length + 30))?.[1],
  }));
/** A word that names something: capitalised, or of a length no particle or preposition has, or of a script without either. */
const NAMING = /^(?:\p{Lu}|\p{L}{5,}|\p{Lo})/u;
/** A figure hardly any two passages of a source share by chance: "17.5", "3,380". */
const PARTICULAR = /\.\d*[1-9]|^\d{4,}/;

/** What a passage writes another way, read once for all the lines that ask. */
const otherwiseIn = new WeakMap<CitedPassage, ReturnType<typeof writtenOtherwise>>();
const saysOtherwise = (p: CitedPassage): ReturnType<typeof writtenOtherwise> => {
  const known = otherwiseIn.get(p) ?? writtenOtherwise([p]);
  otherwiseIn.set(p, known);
  return known;
};

/**
 * Of passages a line does not cite, the one that holds most of the figures its own do not, said of the same thing: the
 * head of a table whose rows go on in the next passage ("S&P 500"), the paragraph that gives a ruling its number. The
 * figure is no invention then, and the line wants that passage beside the others.
 *
 * The same thing is told by the word before or after the figure, and where the source is in another language or says it
 * in other words by the figure itself: one that stands in two places by no chance, or two of the line's in one place ("17.5 km of
 * tunnels, 44 wells and 88 pumps"). What the passage says of them the verifier reads after this.
 */
export function holderOf(
  text: string,
  figuresLeft: readonly string[],
  others: readonly CitedPassage[],
): CitedPassage | undefined {
  const bare = asInputs(text).replace(/\[@[a-z0-9_]+\]/g, ' ');
  const line = numberHaystack([bare]);
  const said = figuresLeft.map((n) => ({ n, places: placesOf(line, n) }));
  const all = [...new Set([...figures(text), ...figuresLeft])];
  const same = (a: string | undefined, b: string | undefined) => !!a && a === b && NAMING.test(a);
  let best: { p: CitedPassage; score: number } | undefined;
  for (const p of others) {
    if (p.untrusted) continue;
    const hay = hayOf(p);
    const named = said.filter(({ n, places }) => {
      const there = placesOf(hay, n);
      return places.some((x) => there.some((y) => same(x.before, y.before) || same(x.after, y.after)));
    }).length;
    const holds = (n: string) => occurs(n, hay) || saysOtherwise(p)(bare, n);
    const held = figuresLeft.filter(holds);
    if (!held.length) continue;
    const together = all.filter(holds).length;
    const byItself = (n: string) => PARTICULAR.test(n) || (n.length > 2 && otherTongue(bare, p.text));
    if (!named && together < 2 && !held.some(byItself)) continue;
    // What is named first, then how much of what is missing, then how much of the line stands there.
    const score = named * 10_000 + held.length * 100 + together;
    if (score > (best?.score ?? 0)) best = { p, score };
  }
  return best?.p;
}

/**
 * The counts a line gives that its passages do not: a model asked for a summary counts what it read, and miscounts
 * ("10개의 일정" over a table of nine). Such a number passes for one of the source wherever a date or an hour has it
 * ("10:00", "2027. 10. 29."), so it is looked for among the numbers that are of neither; and what is not there is counted:
 * the items, the rows and what a sentence names. Of 15,808 cited lines of one wiki seven are left. The verifier is told,
 * and counts again: ten for nine was put right five times of five, and nine for nine left alone.
 */
export function countsUnsaid(text: string, cited: CitedPassage[], about: string[] = []): string[] {
  const line = withoutTimes(text.replace(/\[@[a-z0-9_]+\]/g, ''));
  const counts = figuresOf(line).filter((n) => saidAsCount(line, n) && !countsItsList(text, n));
  if (!counts.length) return [];
  const hay = [
    ...cited.map((p) => numberHaystack([withoutTimes(p.text)], p.comma)),
    numberHaystack(about.map(withoutTimes)),
  ].join('\n');
  const counted = countedIn(cited.map((p) => p.text));
  return counts.filter((n) => !occurs(n, hay) && !counted(line, n));
}
/** The whole numbers of a line, of one figure as well. */
const figuresOf = (text: string): string[] =>
  factualNumbers(text.replace(/\{\{[^}]*\}\}/g, ' ')).filter((n) => /^\d{1,4}$/.test(n) && !/^(?:19|20)\d{2}$/.test(n));
