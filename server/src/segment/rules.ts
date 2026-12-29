/**
 * A file that holds several rules one after another, each laid down in articles of its own: a company's rules bound as
 * one book ("사내 규정집"), an act printed with its decree. Where each begins and what it is called, and the keys its
 * passages go by.
 *
 * Read as one rule, the second "제1조" headed nothing, since the articles of one rule only go up: every rule after the
 * first was read on as text of the first one's last addendum or appendix. Its articles could not be asked for, and what
 * the search found of them stood under the name of an appendix that has nothing to do with it.
 *
 * A rule begins at its first article where the numbers begin again: headed by its purpose, or under a line that is the
 * name of a rule. The articles of an addendum begin again as well, and so do those of a form of contract that stands in
 * an appendix: neither is headed so. Pure.
 */
import { annexHead } from './annex.ts';
import {
  ADDENDUM,
  ADDENDUM_INLINE,
  ARTICLE,
  DIVISION,
  HISTORY,
  HISTORY_DATED,
  opensItem,
  REFERENCE,
} from './grammar.ts';

/** What a rule's name ends in. */
const KINDS =
  '시행규칙|시행세칙|시행령|법률|(?<!방)법|규칙|세칙|훈령|예규|규정|지침|준칙|통칙|내규|강령|직제|조례|정관|규약|회칙|학칙|약관|요령|기준';
/** A line that is the name of a rule, whatever number it has in the book and whatever date or mark follows it. */
const NAME = new RegExp(
  `^(?:제\\s*\\d+\\s*[편장부]\\s+|\\d{1,3}(?:-\\d{1,3})?\\s*[.)]\\s*|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+\\s*[.)]?\\s*|[□■◆●○]\\s*)?(\\p{L}.{0,58}?(?:${KINDS}))(?:\\s*(?:[(（[［<〈].*|(?:제정|개정|시행|전부|일부|전문)(?![가-힣]).*|\\d{4}\\s*[.년].*))?$`,
  'u',
);
/** A line that says when a rule was made, whatever its name ends in. */
const MADE = /^(?:[[［(（]\s*)?(?:제\s*정|개\s*정|시\s*행|일부|전부|전문|타법|소관|담당)/;
/** Lines read back from a first article for the name of its rule, at the most: its dates, who is in charge, its first chapter stand between. */
const NAME_WITHIN = 10;
/** A line longer than this, or one that ends as a sentence does, belongs to what comes before the rule. */
const LINE_MOST = 70;
const SENTENCE = /(?:다|요|음|함|임)\s*[.。]\s*$/;
/** What the first article of an addendum lays down. */
const OF_ADDENDUM = /시행|경과|적용\s*례|유효|개정|폐지/;

interface Read {
  text: string;
  table?: boolean;
  figure?: unknown;
}

export interface RuleAt {
  /** The line it begins at: its name, else its first chapter or article. */
  from: number;
  /** Its name as printed; not said where no line is one. */
  name?: string;
}

const isAnnex = (t: string) => !!annexHead(t);

/** The name of a rule that a line is. */
function nameIn(line: string): string | undefined {
  const t = line.trim();
  if (t.length > LINE_MOST || MADE.test(t) || HISTORY.test(t) || HISTORY_DATED.test(t) || SENTENCE.test(t))
    return undefined;
  if (ARTICLE.test(t) || ADDENDUM.test(t) || isAnnex(t)) return undefined;
  return NAME.exec(t)?.[1]?.replace(/\s+/g, ' ').trim();
}

/** Where the rule whose first article is at `first` begins, no further back than `least`. */
function beginning(paras: readonly Read[], first: number, least: number): RuleAt {
  let from = first;
  let near = true;
  for (let k = first - 1, seen = 0; k >= least && seen < NAME_WITHIN; k--) {
    const p = paras[k]!;
    const t = p.text.trim();
    if (!t || p.figure) continue;
    seen++;
    if (p.table) break;
    const name = nameIn(t);
    if (name) return { from: k, name };
    const chapter = DIVISION.test(t);
    if (!chapter && (t.length > LINE_MOST || SENTENCE.test(t) || opensItem(t) || ARTICLE.test(t))) break;
    if (ADDENDUM.test(t) || ADDENDUM_INLINE.test(t) || isAnnex(t)) break;
    // With no name over it, a rule begins at the chapters right above its first article.
    if (chapter && near) from = k;
    else near = false;
  }
  return { from };
}

/** The rules a text holds, in order, the first from its start; none where it holds one, or none. */
export function rulesIn(paras: readonly Read[]): RuleAt[] {
  const heads = paras.flatMap((p, i) => {
    const m = p.table || p.figure || REFERENCE.test(p.text) ? null : ARTICLE.exec(p.text);
    return m ? [{ i, n: Number(m[1]), sub: m[2] ? Number(m[2]) : 0, title: m[3]?.trim() ?? '' }] : [];
  });
  const out: RuleAt[] = [];
  /** The first article of the rule being read, among the headings. */
  let first = -1;
  heads.forEach((h, k) => {
    if (h.n !== 1 || h.sub) return;
    if (first === -1) {
      first = k;
      out.push({ ...beginning(paras, h.i, 0), from: 0 });
      return;
    }
    const next = heads[k + 1];
    if (k - first < 2 || !next || !(next.n === 2 || (next.n === 1 && next.sub))) return;
    const above = heads[k - 1]!.i;
    const at = beginning(paras, h.i, above + 1);
    const purpose = /^목\s*적/.test(h.title);
    // In an appendix, the articles of a form or a contract: a rule of its own only under a name.
    const annexed = paras.slice(above + 1, at.from).some((p) => !p.table && isAnnex(p.text.trim()));
    if (at.name ? !purpose && OF_ADDENDUM.test(h.title) : !purpose || annexed) return;
    first = k;
    out.push(at);
  });
  return out.length > 1 ? out : [];
}

/**
 * The key of a passage of the nth rule of a file: "제3조 [2]", "별표 1 [2]#1". Those of the first are as they are in a
 * file of one, so that a place asked for by its number alone is found as ever.
 */
export const ruleKey = (key: string, n: number): string =>
  n > 1 ? key.replace(/(#\d+)?$/, (part) => ` [${n}]${part}`) : key;
/** Which rule of its file a key is of: 1 where it does not say. */
export const ruleOf = (key: string): number => Number(/ \[(\d+)\](?:#\d+)?$/.exec(key)?.[1] ?? 1);
/** A key without the rule it is of: what the place is called in the rule itself. */
export const withoutRule = (key: string): string => key.replace(/ \[\d+\](?=(?:#\d+)?$)/, '');
