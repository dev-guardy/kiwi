/**
 * The parts of an article: its paragraphs ("제2항"), the items of a paragraph ("제3호") and the clauses of an item
 * ("가목"), and an article of an addendum ("부칙 제2조").
 *
 * A place is cited down to the paragraph, and asked for so. An article is kept as one passage, so that much is read off
 * its text: what the part says, for whoever asked for it, and whether it has such a part at all. A paragraph that was
 * renumbered away is asked for and cited for years, and taken on trust, the words of another article that also has a
 * second paragraph were given for it.
 *
 * That an article lacks a part is only said where its text shows it: paragraphs are marked ①, ②, ③ in their order, and
 * items by their numbers at the start of lines. Where the marks cannot be seen nothing is said. Pure.
 */
import { ITEM_LETTERS } from './grammar.ts';

/** A part of a place, as asked for or cited. */
export interface PartSaid {
  /** Of an addendum: its article, "제2조". */
  article?: string;
  paragraph?: number;
  /** "3", "3의2". */
  item?: string;
  /** "가". */
  clause?: string;
}

/** Words that begin so and are no paragraph, item or clause: "항목", "호봉", "호실", "목적". */
const PART = new RegExp(
  `^\\s*(?:제?\\s*(\\d{1,2})\\s*항(?![목공해구])|([①-⑳➀-➉]))?\\s*(?:제?\\s*(\\d{1,3})\\s*호(?:\\s*의\\s*(\\d{1,2}))?(?![봉실차선텔기]|\\s*서식))?\\s*(?:([${ITEM_LETTERS}])\\s*목(?![적록차표]))?`,
);

/** The number a circled one stands for, in either of the two sets that are written. */
const circled = (c: string): number => {
  const at = c.codePointAt(0)!;
  return at >= 0x2780 ? at - 0x2780 + 1 : at - 0x2460 + 1;
};

/** The part named at the start of `words` ("제2항제3호", "2항 3호 가목", "②"), and how much of them says so; none when they name none. */
export function partAt(words: string): { part: PartSaid; length: number } | undefined {
  const m = PART.exec(words);
  if (!m || (!m[1] && !m[2] && !m[3] && !m[5])) return undefined;
  const paragraph = m[1] ? Number(m[1]) : m[2] ? circled(m[2]) : undefined;
  return {
    part: {
      ...(paragraph ? { paragraph } : {}),
      ...(m[3] ? { item: `${Number(m[3])}${m[4] ? `의${Number(m[4])}` : ''}` } : {}),
      ...(m[5] ? { clause: m[5] } : {}),
    },
    length: m[0].trimEnd().length,
  };
}

/** A part as it is cited: "제2항제3호가목". */
export function partName(p: PartSaid): string {
  const item = p.item?.split('의');
  return [
    p.article ? `${p.article} ` : '',
    p.paragraph ? `제${p.paragraph}항` : '',
    item ? `제${item[0]}호${item[1] ? `의${item[1]}` : ''}` : '',
    p.clause ? `${p.clause}목` : '',
  ]
    .join('')
    .trim();
}

/** Where a paragraph may begin: at a line's start, or after the end of a sentence or a heading. */
const BEGINS = /(?:^|\n|[.)）>〉\]］])\s*$/;

/**
 * Where each paragraph of an article begins, in order; none in one that is not divided. Where a line begins with ② and
 * no ① stands anywhere, the mark of the first was left out, and what comes before is the first.
 */
function paragraphs(text: string): number[] {
  const out: number[] = !marked(text, 1) && /\n\s*[②➁]/.test(text) ? [0] : [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (!/[①-⑳➀-➉]/.test(c) || circled(c) !== out.length + 1) continue;
    if (BEGINS.test(text.slice(Math.max(0, i - 4), i))) out.push(i);
  }
  return out;
}

/** Whether the mark of a paragraph stands anywhere in a text, though not where one begins. */
const marked = (text: string, n: number): boolean =>
  [0x2460, 0x2780].some((first) => text.includes(String.fromCodePoint(first + n - 1)));

/** A number, or a letter by its place in 가, 나, 다: what heads stand in the order of. */
const inOrder = (name: string): number => Number(/\d+/.exec(name)?.[0] ?? ITEM_LETTERS.indexOf(name));

/**
 * The stretch of lines that `opens` finds the head of, up to the next line that opens another. One that is not there is
 * `past` where it would come after the last of them: a gap among them may be a head that stands in the middle of a line.
 */
function lined(text: string, opens: RegExp, wanted: string): { text?: string; past: boolean } {
  const heads = [...text.matchAll(opens)].map((m) => ({
    at: m.index + m[0].length - m[0].trimStart().length,
    name: m[1]!.replace(/\s+/g, ''),
  }));
  const k = heads.findIndex((h) => h.name === wanted);
  if (k >= 0) return { text: text.slice(heads[k]!.at, heads[k + 1]?.at ?? text.length).trim(), past: false };
  return { past: heads.length > 0 && heads.every((h) => inOrder(h.name) < inOrder(wanted)) };
}

const ARTICLES = /(?:^|\n)\s*(제\s*\d+\s*조(?:\s*의\s*\d+)?)(?=\s*[(（]|\s+)/g;
const ITEMS = /(?:^|\n)\s*(\d{1,3}(?:\s*의\s*\d{1,2})?)\s*\.(?!\d)/g;
const CLAUSES = new RegExp(`(?:^|\\n)\\s*([${ITEM_LETTERS}])\\s*\\.`, 'g');

export type PartRead =
  /** What the part says. */
  | { text: string }
  /** The text has no such part: `lacks` is as much of it as is not there, `of` how many paragraphs an article has. */
  | { lacks: string; of?: number };

/** What a part of a place says, read off the place's text; undefined where the text does not show it either way. */
export function partOf(text: string, part: PartSaid): PartRead | undefined {
  let scope = text;
  if (part.article) {
    const found = lined(scope, ARTICLES, part.article);
    if (!found.text) return found.past ? { lacks: part.article } : undefined;
    scope = found.text;
  }
  const marks = paragraphs(scope);
  if (part.paragraph) {
    const at = marks[part.paragraph - 1];
    if (at !== undefined) scope = scope.slice(at, marks[part.paragraph] ?? scope.length).trim();
    // An article that is not divided is its own first paragraph.
    else if (marks.length > 0 || part.paragraph > 1)
      return marked(scope, part.paragraph) ? undefined : { lacks: `제${part.paragraph}항`, of: marks.length };
  }
  if (part.item) {
    const found = lined(scope, ITEMS, part.item);
    if (!found.text) return found.past ? { lacks: partName({ item: part.item }), of: marks.length } : undefined;
    scope = found.text;
  }
  if (part.clause) {
    const found = lined(scope, CLAUSES, part.clause);
    if (!found.text) return found.past ? { lacks: `${part.clause}목`, of: marks.length } : undefined;
    scope = found.text;
  }
  return scope === text && !part.paragraph ? undefined : { text: scope };
}

/** Whether an article's text is only that it was deleted: "제27조 삭제 <2011. 5. 24.>". */
export const isDeleted = (text: string): boolean =>
  /^\s*제\s*\d+\s*조(?:\s*의\s*\d+)?\s*(?:[(（][^)）]*[)）])?\s*[<〈［[(（]?\s*삭\s*제\s*(?:[>〉］\])）]|[<〈［[(（]|$)/.test(
    text,
  );
