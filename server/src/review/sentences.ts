/**
 * Finding one claim of a text again, and changing or taking out just that sentence.
 *
 * A claim is known by its key (compile/change.ts, claimKey): its words without citations, marks
 * or spacing. A reviewer's fix names a claim; the sentence is found here by cutting lines into
 * sentences exactly as change.ts does, so the claims found are the claims counted. Pure.
 */
import { type Claim, claimKey, plain } from '../compile/change.ts';
import { locate as wordsIn } from '../compile/claims.ts';
import { citedIds, MARK, sentencesOf, setMark } from '../compile/markup.ts';
import { exempt, isTableRow, isTableRule } from '../compile/write/lines.ts';
import { isDetailLine } from '../content/index.ts';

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
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t || /^#{1,6}\s/.test(t)) continue;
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

/**
 * The text with one claim's sentence replaced, or taken out (`by` null). A line left with nothing
 * but its list marker goes too. Null when the claim is not in the text.
 *
 * The line keeps its shape: its indentation and list marker, and its amendment mark while the line
 * stands. The citations of the sentence go with it, also those written after the mark; the new
 * sentence brings its own. A table row goes whole, and only another row takes its place.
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
    const words = `${line.slice(0, k)}${marker}${by ?? ''}${tail ? '' : after}`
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
