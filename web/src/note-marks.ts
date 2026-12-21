/**
 * The note numbers in a source's text: a number set small and raised after a word, as a transcript of a picture writes
 * one ("한 것이다[1,2].") and a printed encyclopedia page comes out with one ("…이다.[3]"), or a Markdown note's mark
 * ("[^2]"), or a figure and a parenthesis set against the word it annotates, as Korean print sets its notes ("것임19).",
 * "인바,16)17)18)"). They are figures alone in square brackets, right after what they annotate. A bracket at the start of a line
 * is the note itself ("[1] 출처…"), one with words in it is part of the text ("[별표 1]"), and one followed by a
 * parenthesis is a link's text ("[1](…)"): none of those is a mark. Nor is a figure after a period or a comma that
 * follows a figure: that is a date's day or a number's last digits ("('72. 7.14)", "(1,234)").
 */
const NOTE_MARK =
  /(?<=[^\s[\]])\[\^?(\d{1,3}(?:\s?[,，–-]\s?\d{1,3})*)\](?!\()|(?<=[\p{L}」』"”’)]|[^\d\s][.,;])(\d{1,3})\)(?=\d{1,3}\)|[\s.,;:]|$)/gu;

/** A run of a source's text: words, or a note mark's numbers ("1,2"). */
export type NotePart = { words: string } | { note: string };

/** Text taken apart at its note marks, in order. Text with none comes back as one run of words. Pure. */
export function noteMarks(text: string): NotePart[] {
  const out: NotePart[] = [];
  let at = 0;
  for (const m of text.matchAll(NOTE_MARK)) {
    if (m.index > at) out.push({ words: text.slice(at, m.index) });
    out.push({ note: (m[1] ?? m[2])!.replace(/\s+/g, '') });
    at = m.index + m[0].length;
  }
  if (at < text.length || out.length === 0) out.push({ words: text.slice(at) });
  return out;
}
