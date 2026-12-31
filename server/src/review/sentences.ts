/**
 * Finding one claim of a text again, and changing or taking out just that sentence.
 *
 * A claim is known by its key (compile/change.ts, claimKey): its words without citations, marks
 * or spacing. A reviewer's fix names a claim; the sentence is found here by cutting lines into
 * sentences exactly as change.ts does, so the claims found are the claims counted. Pure.
 */
import { support } from '../compile/amend.ts';
import { type Claim, claimKey, plain } from '../compile/change.ts';
import { locate as wordsIn } from '../compile/claims.ts';
import { citedIds, MARK, sentencesOf, setMark } from '../compile/markup.ts';
import { exempt, hardNumbers, inText, isTableRow, isTableRule } from '../compile/write/lines.ts';
import { type Place, placeOf } from '../compile/write/place.ts';
import { isDetailLine } from '../content/index.ts';
import { fencesOf } from '../util/code.ts';

export interface Located {
  where: 'summary' | 'body';
  /** The line of the body (0 for the summary). */
  line: number;
  /** The sentence as it is written, citations included. */
  raw: string;
}

/** The sentences of a line, as every part of the pipeline cuts them (compile/shape.ts): each with the citations after it. */
export const sentences = (line: string): string[] => sentencesOf(line, { marksApart: true });

export function locate(text: { summary: string; body: string }, key: string): Located | null {
  for (const s of sentences(text.summary)) if (claimKey(s) === key) return { where: 'summary', line: 0, raw: s };
  const lines = text.body.split('\n');
  const code = fencesOf(lines);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t || code[i] || /^#{1,6}\s/.test(t)) continue;
    for (const s of sentences(t)) if (claimKey(s) === key) return { where: 'body', line: i, raw: s };
  }
  return null;
}

type Text = { summary: string; body: string };

/** Whether a claim says something a review can weigh: not a pointer to another page, nor a lead-in or a label that cites nothing. */
export function saysSomething(text: Text, claim: Pick<Claim, 'key' | 'cites'>): boolean {
  const at = locate(text, claim.key);
  if (at?.where !== 'body') return true;
  const lines = text.body.split('\n');
  return !isDetailLine(lines[at.line]!) && (claim.cites.length > 0 || !exempt(at.raw, lines[at.line + 1]));
}

/**
 * A claim as it is put to a reader of its passages. A sentence is its words; a table row is given its columns' names,
 * without which its cells say nothing ("경고: ◉"), and the cells left empty are left out.
 */
export function inWords(text: Text, claim: Pick<Claim, 'key' | 'text'>): string {
  const at = locate(text, claim.key);
  if (at?.where !== 'body') return claim.text;
  const lines = text.body.split('\n');
  if (!isTableRow(lines[at.line]!)) return claim.text;
  let rule = at.line - 1;
  while (rule > 0 && isTableRow(lines[rule]!) && !isTableRule(lines[rule]!)) rule--;
  if (rule < 1 || !isTableRule(lines[rule]!)) return claim.text;
  const heads = cellsOf(lines[rule - 1]!);
  return cellsOf(lines[at.line]!)
    .map((c, k) => (c && heads[k] ? `${heads[k]}: ${c}` : c))
    .filter(Boolean)
    .join(' / ');
}
const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|(?![^[]*\]\])/)
    .map(plain);

/** A claim as the page writes it, with the citations it stands on, for the verifier: a table row whole, a list item without its marker. */
export function asWritten(text: Text, claim: Pick<Claim, 'key' | 'cites'>): string | null {
  const at = locate(text, claim.key);
  if (!at) return null;
  const line = at.where === 'body' ? text.body.split('\n')[at.line]!.trim() : '';
  if (isTableRow(line)) return line;
  const raw = at.raw.replace(LIST_MARKER, '').trim();
  return citedIds(raw).length ? raw : `${raw}${claim.cites.map((id) => `[@${id}]`).join('')}`;
}

/** Whether a wording speaks of a passage by the number it was shown under ("S1 says …"), which the sentence it replaces did not. */
export const namesPassage = (wording: string, before: string): boolean =>
  [...wording.matchAll(/(?<![\p{L}\p{N}[])S\d{1,3}(?![\p{Lu}\p{N}\]])/gu)].some((m) => !before.includes(m[0]));

/** A list item's marker, which the first sentence of the item is written with and its key leaves out. */
const LIST_MARKER = /^(?:[-*+]|\d{1,2}[.)])\s+/;
/**
 * What is left of a line after its last sentence when that line carries an amendment mark: the
 * mark sits between the words and their citations (markup.ts, setMark), so the citations after it
 * are that sentence's.
 */
const MARKED_TAIL = new RegExp(`^\\s*(${MARK.source})((?:\\s*\\[@[a-z0-9_]+\\])*)\\s*$`);

/** What a Korean sentence is about, where it opens with that: "항만본부는", "등대 관리 지침은", not "올해에는" nor "본부의 등대는". */
const OPENS_WITH = /^((?:[^\s,]+ ){0,4}[^\s,]*[\p{L}\p{N})\]」])(은|는) /u;
const NO_SUBJECT = /(?:에|에서|에게|으로|로|까지|부터|면|때|서|고|지만|다)$/;
const JOINED_WORD = /(?:의|을|를|에|과|와|은|는|이|가|한|된|할|며|고)$/;
/** A word that is, or may be, what a sentence is about ("등대가", "본부는"); also "있는", so that a sentence is left as it is where it is not plain. */
const HAS_SUBJECT = /(?:^|\s)\S*[\p{L}\p{N})\]」](?:은|는|이|가|께서|도)(?=[\s,]|$)/u;
/** A sentence that turns on the one before it is not made to open with that one's subject. */
const TURNS = /^(?:다만|그러나|하지만|반면|이에|이때|이 경우|따라서|그러므로|이는|이를)/;
const NAME_IS = /^((?:The )?\p{Lu}[\p{L}\p{N}.&'’-]*(?: \p{Lu}[\p{L}\p{N}.&'’-]*){0,5}) \p{Ll}/u;

/**
 * A sentence as it stands once the one before it, which opened the line, is taken out. What the two are about was often
 * said in the first alone: "… 반도체 기업이다. DRAM을 만든다." was left with "DRAM을 만든다.", and "It keeps the lamps."
 * with nobody it could mean. It is given that subject where it plainly has none of its own. Pure.
 */
export function withSubject(sentence: string, gone: string): string {
  const said = plain(gone);
  const topic = OPENS_WITH.exec(said);
  if (topic) {
    const words = topic[1]!.split(' ');
    if (NO_SUBJECT.test(topic[1]!) || words.slice(0, -1).some((w) => JOINED_WORD.test(w))) return sentence;
    if (HAS_SUBJECT.test(plain(sentence)) || TURNS.test(sentence)) return sentence;
    return `${topic[1]}${topic[2]} ${sentence}`;
  }
  const name = NAME_IS.exec(said)?.[1];
  return name ? sentence.replace(/^(?:It|They|He|She)(?= )/, name).replace(/^Its(?= )/, `${name}'s`) : sentence;
}

/**
 * The text with one claim's sentence replaced, or taken out (`by` null). A line left with nothing
 * but its list marker goes too. Null when the claim is not in the text.
 *
 * The line keeps its shape: its indentation and list marker, and its amendment mark while the line
 * stands. The citations of the sentence go with it, also those written after the mark; the new
 * sentence brings its own. A sentence before it that cites nothing rested on those citations too
 * (compile/change.ts, sentencesOf), and keeps them. A table row goes whole, and only another row takes its place.
 */
export function replaceClaim(
  text: Text,
  key: string,
  by: string | null,
): { summary: string; body: string; line: number; where: 'summary' | 'body' } | null {
  const at = locate(text, key);
  if (!at) return null;
  const swap = (line: string) => {
    const k = line.indexOf(at.raw);
    if (k < 0) return line;
    const marker = LIST_MARKER.exec(at.raw)?.[0] ?? '';
    const after = line.slice(k + at.raw.length);
    const tail = MARKED_TAIL.exec(after);
    const indent = /^\s*/.exec(line)![0];
    const before = line.slice(0, k);
    const leaning = sentences(before.replace(LIST_MARKER, '')).at(-1);
    const its = citedIds(at.raw).length ? citedIds(at.raw) : citedIds(tail?.[2] ?? '');
    const brought = citedIds(by ?? '');
    const kept =
      leaning && citedIds(leaning).length === 0 && !its.every((id) => brought.includes(id))
        ? before.replace(/\s*$/, (space) => `${its.map((id) => `[@${id}]`).join('')}${space}`)
        : before;
    const rest = tail ? '' : after;
    const alone = by === null && !leaning && rest.trim() ? withSubject(rest.trimStart(), at.raw) : rest;
    const words = `${kept}${marker}${by ?? ''}${alone}`
      .slice(indent.length)
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+$/, '');
    const next = `${indent}${words}`;
    return tail && !/^\s*(?:[-*+]|\d{1,2}[.)])?\s*$/.test(next) ? setMark(next, tail[1]!) : next;
  };
  if (at.where === 'summary') return { summary: swap(text.summary).trim(), body: text.body, line: 0, where: 'summary' };
  const lines = text.body.split('\n');
  const row = isTableRow(lines[at.line]!);
  if (row && by !== null && (!isTableRow(by) || cellsOf(by).length !== cellsOf(lines[at.line]!).length)) return null;
  const changed = row ? (by ?? '') : swap(lines[at.line]!);
  if (/^\s*(?:[-*+]|\d{1,2}[.)])?\s*$/.test(changed)) lines.splice(at.line, 1);
  else lines[at.line] = changed;
  return { summary: text.summary, body: lines.join('\n'), line: at.line, where: 'body' };
}

/**
 * Whether a line is a passage's own words, in one stretch, in a passage it cites: that it is not there is then no
 * question for a model. A table row is not (its cells are set out by the page), nor a line that leaves words out
 * ("…"), which may be the ones that turn it. Pure.
 */
export function wordForWord(line: string, passages: ReadonlyMap<string, string>): boolean {
  const said = plain(line);
  if (isTableRow(line) || /…|\.{3}/.test(said)) return false;
  return citedIds(line).some((id) => passages.has(id) && wordsIn(said, passages.get(id)!)?.length === 1);
}

/** How much of a condition one sentence says for it to tell the condition. */
const TELLS = 0.85;

/**
 * Whether the condition a sentence is said to leave out is told all the same: in the sentence itself, in its paragraph or
 * in the line before or after it, or, of a sentence of the lead, anywhere on the page. A page says a rule in one sentence
 * and its exception in the next; read one by one, each lacks the other. Pure.
 */
export function toldBeside(text: Text, claim: Pick<Claim, 'key'>, condition: string): boolean {
  const at = locate(text, claim.key);
  if (!at || (condition.match(/[\p{L}\p{N}]/gu) ?? []).length < 8) return false;
  const lines = text.body.split('\n').filter((l) => l.trim());
  const raw = at.where === 'body' ? text.body.split('\n')[at.line]! : '';
  const k = lines.indexOf(raw);
  const near = at.where === 'summary' ? [text.summary, ...lines] : lines.slice(Math.max(0, k - 1), k + 2);
  return near
    .filter((l) => !/^\s*(?:#{1,6}\s|\{\{)/.test(l))
    .flatMap(sentences)
    .some((s) => support(condition, plain(s)) >= TELLS && hardNumbers(condition).every((n) => inText(n, plain(s))));
}

/** Where on the page a claim of its body stands (compile/write/place.ts); null for one of the lead. */
export function placeIn(text: Text, claim: Pick<Claim, 'key'>): Place | null {
  const at = locate(text, claim.key);
  return at?.where === 'body' ? placeOf(text.body.split('\n'), at.line) : null;
}
