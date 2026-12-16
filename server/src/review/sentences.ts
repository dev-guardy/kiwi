/**
 * Finding one claim of a text again, and changing or taking out just that sentence.
 *
 * A claim is known by its key (compile/change.ts, claimKey): its words without citations, marks
 * or spacing. A reviewer's fix names a claim; the sentence is found here by cutting lines into
 * sentences exactly as change.ts does, so the claims found are the claims counted. Pure.
 */
import { claimKey } from '../compile/change.ts';
import { MARK, sentencesOf, setMark } from '../compile/markup.ts';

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
 * sentence brings its own.
 */
export function replaceClaim(
  text: { summary: string; body: string },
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
  const changed = swap(lines[at.line]!);
  if (/^\s*(?:[-*+]|\d{1,2}[.)])?\s*$/.test(changed)) lines.splice(at.line, 1);
  else lines[at.line] = changed;
  return { summary: text.summary, body: lines.join('\n'), line: at.line, where: 'body' };
}
