/**
 * The shape of a page, judged without a model: whether its headings earn their place and
 * whether its lead says something the body does not already say in the same words.
 *
 * A writer told to arrange a page "what, who, how, exceptions" makes four headings whether
 * the sources give each a page or a sentence. A heading over one sentence is not a section:
 * the table of contents grows, the reader scrolls past titles, and nothing is easier to find.
 * The writer is told so (content packs, editorial rule 11); what it still gets wrong, and what
 * the checks after it leave behind when they take a line out, is put right here by taking the
 * heading away, when the sentence has a section to go to: one that rests on a passage the
 * sentence rests on too (foldThin). No word changes, so nothing has to be checked again.
 *
 * The same counts are what `cli audit` reports for the whole wiki.
 */
import { isQuoteHeading, words } from '../content/index.ts';
import { aside, BLOCK_LINE } from '../util/code.ts';
import { normName } from '../util/text.ts';
import { support } from './amend.ts';
import { citedIds, MARK, REPEAT_MIN_CHARS, sentencesOf, units } from './markup.ts';

export { sentencesOf };

const CITE = /\[@[a-z0-9_]+\]/g;
const EMBED = /\{\{원문:[a-z0-9_]+\}\}/;
const HEADING = /^(#{2,6})\s+(.*)$/;
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,2}[.)])\s+/;

/** The words of a line: no citations, marks, list marker, emphasis or uneven spacing. */
const wordsOf = (line: string): string =>
  line.replace(MARK, '').replace(CITE, '').replace(LIST_MARKER, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();

/** Where a sentence ends. "2014. 3. 1." is a date, not three sentences. */
const SENTENCE_END = /(?<![0-9])[.!?。]+(?=\s|$)/g;

/** How many sentences a text holds, by its sentence ends. */
export function sentenceCount(text: string): number {
  const plain = wordsOf(text);
  if (!plain) return 0;
  return Math.max(1, plain.match(SENTENCE_END)?.length ?? 0);
}

/** A sentence as it is compared with another: its letters and digits alone. */
const letters = (sentence: string): string =>
  wordsOf(sentence)
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();

/**
 * A sentence shorter than this (in letters) is a label or a fragment ("다음과 같다."); the same
 * few words in the lead and in the body are not a repeat. Twelve letters is about four Korean words.
 */
export const REPEATED_SENTENCE_MIN_LETTERS = 12;

/**
 * The sentences of a lead that stand, word for word, in the body as well. Spacing, punctuation,
 * citations and list markers do not make two sentences different. Table cells are not sentences.
 */
export function leadSentencesInBody(summary: string, body: string): string[] {
  const lead = sentencesOf(summary).filter((s) => letters(s).length >= REPEATED_SENTENCE_MIN_LETTERS);
  if (lead.length === 0) return [];
  const said = new Set<string>();
  for (const line of body.split('\n')) {
    if (!line.trim() || HEADING.test(line) || line.trim().startsWith('|')) continue;
    for (const s of sentencesOf(line.replace(LIST_MARKER, ''))) said.add(letters(s));
  }
  return lead.filter((s) => said.has(letters(s)));
}

export interface Settled {
  lead: string;
  body: string;
  /** Lead sentences taken out of the body's first paragraph, where the lead already says them. */
  fromBody: number;
  /** Sentences taken out of the lead because the body says them where they belong. */
  fromLead: number;
  /** Repeated sentences left in both places: the lead would have had nothing else to say. */
  left: number;
}

/**
 * What is done when a lead still says, word for word, what the body says, and writing the lead
 * again did not help (write/lead.ts, repairLead). Nothing is reworded; one of the two copies goes:
 *
 * - A sentence that is also the body's first paragraph (the opening, or the first paragraph
 *   under the first heading) goes from the body. The lead stands right above it, at the same
 *   place in the reading, so the reader loses nothing and meets it once.
 * - A sentence that the body says further down, in its section, goes from the lead: that is
 *   where it belongs, with what surrounds it. Only while the lead keeps a sentence with a
 *   citation; a lead with nothing left would be worse than a repeat, and the repeat is left
 *   (counted, so that the audit sees it).
 */
export function settleLeadRepeats(lead: string, body: string): Settled {
  const repeated = new Set(leadSentencesInBody(lead, body).map(letters));
  if (repeated.size === 0) return { lead, body, fromBody: 0, fromLead: 0, left: 0 };
  const lines = body.split('\n');
  // The first paragraph: the first run of written lines, past any headings before it.
  const start = lines.findIndex((l) => l.trim() && !HEADING.test(l));
  let end = start;
  while (end >= 0 && end < lines.length && lines[end]!.trim() && !HEADING.test(lines[end]!)) end++;
  let fromBody = 0;
  const firstSaid = new Set<string>();
  if (start >= 0) {
    for (let i = start; i < end; i++) {
      const line = lines[i]!;
      if (line.trim().startsWith('|') || EMBED.test(line)) continue;
      const marker = LIST_MARKER.exec(line)?.[0] ?? '';
      const kept = sentencesOf(line.slice(marker.length)).filter((s) => {
        if (!repeated.has(letters(s))) return true;
        firstSaid.add(letters(s));
        fromBody++;
        return false;
      });
      lines[i] = kept.length ? `${marker}${kept.join(' ')}` : '\u0000';
    }
  }
  const nextBody = withoutEmptyHeadings(
    lines
      .filter((l) => l !== '\u0000')
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  );
  // What is left repeated is said further down the body.
  const leadSentences = sentencesOf(lead);
  const elsewhere = leadSentences.filter((s) => repeated.has(letters(s)) && !firstSaid.has(letters(s)));
  const rest = leadSentences.filter((s) => !elsewhere.includes(s));
  if (elsewhere.length === 0) return { lead, body: nextBody, fromBody, fromLead: 0, left: 0 };
  if (rest.some((s) => /\[@[a-z0-9_]+\]/.test(s)))
    return { lead: rest.join(' '), body: nextBody, fromBody, fromLead: elsewhere.length, left: 0 };
  return { lead, body: nextBody, fromBody, fromLead: 0, left: elsewhere.length };
}

interface Head {
  /** Index of the heading's line. */
  line: number;
  level: number;
  heading: string;
  /** Index of the first line after what the heading covers. */
  end: number;
}

/** The headings of the written part of a body, each with how far it reaches. The sources quoted under a page are not written. */
function heads(lines: string[]): Head[] {
  const quoteAt = lines.findIndex(isQuoteHeading);
  const stop = quoteAt < 0 ? lines.length : quoteAt;
  const out: Head[] = [];
  for (let i = 0; i < stop; i++) {
    const m = HEADING.exec(lines[i]!);
    if (m) out.push({ line: i, level: m[1]!.length, heading: m[2]!.trim(), end: stop });
  }
  out.forEach((h, k) => {
    const next = out.slice(k + 1).find((x) => x.level <= h.level);
    if (next) h.end = next.line;
  });
  return out;
}

/** Whether a line closes as a sentence does. A name, a place or a figure standing alone in a list does not. */
const isSentence = (text: string): boolean => /[.!?。！？]["'”’」』)\]]*$/.test(wordsOf(text));

/** What a heading has under it: 'thin' is a single sentence and nothing else, 'empty' nothing at all. */
function weigh(lines: string[], h: Head): 'full' | 'thin' | 'empty' {
  const text = lines.slice(h.line + 1, h.end).join('\n');
  if (EMBED.test(text) || text.split('\n').some((l) => BLOCK_LINE.test(l))) return 'full';
  const said = units(text);
  if (said.length === 0) return 'empty';
  // A table is the content of its section however few its rows: its cells are not sentences.
  if (said.some((u) => u.text.startsWith('|'))) return 'full';
  return said.length === 1 && sentenceCount(said[0]!.text) <= 1 ? 'thin' : 'full';
}

export interface Shape {
  /** Headings with something under them. */
  sections: number;
  /** Of those, the ones over a single sentence. */
  thin: number;
  /** The thin ones, for a person looking into it. */
  thinHeadings: string[];
}

/** How many headings a body has and how many of them are over a single sentence. */
export function shapeOf(body: string): Shape {
  const lines = body.split('\n');
  const weighed = heads(lines).map((h) => ({ h, w: weigh(lines, h) }));
  const thin = weighed.filter((x) => x.w === 'thin').map((x) => x.h.heading);
  return { sections: weighed.filter((x) => x.w !== 'empty').length, thin: thin.length, thinHeadings: thin };
}

/** A line that names what comes under it and says nothing itself: words in bold alone, no sentence, no figure, no link. */
const LABEL = /^\s*\*\*([^*\d:：[\]]{1,60})\*\*\s*[:：]?\s*(?:\[@[a-z0-9_]+\]\s*)*$/;
export const isLabel = (line: string): boolean => {
  const said = LABEL.exec(line)?.[1]?.trim();
  return !!said && !words.sentenceEnd.test(said);
};

/**
 * A heading left with nothing under it is taken away: its only sentence went to the lead, a reviewer
 * took its lines out, or the line leading to its detail moved. Taking one away may leave the heading
 * above it with nothing, so this goes on until none is left. Every step that takes lines out of a
 * page ends here: a heading over nothing tells the reader that something is missing. `theirs`: a line a person wrote,
 * which stays. So does a label in bold that stands where a heading would.
 */
export function withoutEmptyHeadings(body: string, theirs: (line: string) => boolean = () => false): string {
  // A remark in a program opens as a heading does ("# once a night"), and stands over what it stands over.
  const code = aside(body, 'blocks');
  let text = code.text;
  for (;;) {
    const lines = text.split('\n');
    // Nothing at all under it: no line of any kind before the next heading of its level or above, or the end. The
    // sources quoted under a page are not written, but their heading goes with the last of them.
    const nothing = (from: number, to: number) => lines.slice(from, to).every((l) => !l.trim());
    const next = (i: number) => {
      const at = lines.findIndex((l, k) => k > i && HEADING.test(l));
      return at < 0 ? lines.length : at;
    };
    const quotes = lines.flatMap((l, line) => (isQuoteHeading(l) ? [{ line, end: next(line) }] : []));
    const labels = lines.flatMap((l, line) => {
      if (!isLabel(l)) return [];
      const at = lines.findIndex((x, k) => k > line && !!x.trim());
      return at < 0 || HEADING.test(lines[at]!) || isLabel(lines[at]!) ? [{ line, end: line + 1 }] : [];
    });
    const empty = new Set(
      [...heads(lines), ...quotes, ...labels].flatMap((h) =>
        !theirs(lines[h.line]!) && nothing(h.line + 1, h.end) ? [h.line] : [],
      ),
    );
    if (empty.size === 0) return code.back(text);
    text = lines
      .filter((_, i) => !empty.has(i))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}

/** The words of a sentence as they are compared: without what stands in brackets, and without punctuation. */
export const tokensOf = (sentence: string): string[] =>
  wordsOf(sentence)
    .replace(/[(（][^()（）]*[)）]/g, '')
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase())
    .filter(Boolean);

/** Letters from which a sentence says of itself what it is about, whatever heading it stands under. */
const CLEAR_OF_HEADING = 30;

/** The words that tie a sentence to the one before it, and say nothing of their own ("다만,", "이 경우", "However,"). */
const OPENER =
  /^(?:(?:다만|단|또한|한편|아울러|그리고|이때|However|Also|Moreover|In addition|In (?:this|that) case)\s*,\s*|(?:다만|또한|이 경우(?:에는)?)\s+)/;
export const withoutOpener = (sentence: string): string => sentence.replace(OPENER, '');

/** Whether a sentence is another with words left out: all its words, in the order they stand there. */
export function holdsInOrder(whole: readonly string[], part: readonly string[]): boolean {
  let at = 0;
  for (const w of whole) if (w === part[at]) at++;
  return part.length > 0 && at === part.length;
}

/**
 * A statement written twice in one page's body stands once. A gap of the page filled with a line it had said already
 * (the same words, a section apart: 10 of 527 pages of a wiki of Korean reports) is read twice by every reader and
 * spends an assistant's context twice. The first copy stays where it is and takes the citations the later one had
 * besides its own, so that nothing it was supported by or carried is lost; the later copy goes, and a heading left
 * over nothing with it. Only written prose is compared: no heading, table row or passage shown whole, and nothing
 * shorter than a sentence (a label set under two headings is no repeat). A page people wrote in is left as it is
 * by the caller. Returns the body and how many lines went.
 *
 * So does a line every sentence of which is one that stands before it, from a passage they share, with words left out:
 * the list made of a paragraph above it ("보직(補職)은 … 갖춘 사람으로 한다." and then "- 보직은 … 갖춘 사람으로 한다.").
 * Under another heading a short line from the same passage stays, repeated or not: "위원의 임기는 2년으로 한다" says it of
 * whichever board its heading names.
 */
export function withoutRepeatedLines(body: string): { body: string; removed: number } {
  const lines = body.split('\n');
  const first = new Map<string, { line: number; under: number }>();
  const drop = new Set<number>();
  const before: Array<{ words: string[]; cites: string[]; line: number; under: number }> = [];
  let under = -1;
  lines.forEach((line, i) => {
    if (HEADING.test(line)) under = i;
    if (!line.trim() || HEADING.test(line) || EMBED.test(line) || /^\s*\|/.test(line)) return;
    const key = wordsOf(line);
    if (key.length < REPEAT_MIN_CHARS) return;
    const cites = citedIds(line);
    const said = sentencesOf(line).map(tokensOf);
    const from = said.map((s) =>
      before.find(
        (b) =>
          (b.under === under || s.join('').length >= CLEAR_OF_HEADING) &&
          b.cites.some((id) => cites.includes(id)) &&
          holdsInOrder(b.words, s),
      ),
    );
    const same = first.get(key);
    const k =
      same &&
      (same.under === under ||
        letters(line).length >= CLEAR_OF_HEADING ||
        !cites.some((id) => citedIds(lines[same.line]!).includes(id)))
        ? same.line
        : from.every((b) => b !== undefined)
          ? from[0]?.line
          : undefined;
    // A line that opens a list stays with what it opens: the same words may open two lists.
    const opens = !LIST_MARKER.test(line) && LIST_MARKER.test(lines.slice(i + 1).find((l) => l.trim()) ?? '');
    if (k === undefined || opens) {
      if (k === undefined) first.set(key, { line: i, under });
      before.push(...said.map((s) => ({ words: s, cites, line: i, under })));
      return;
    }
    const extra = citedIds(line).filter((id) => !citedIds(lines[k]!).includes(id));
    if (extra.length) lines[k] = `${lines[k]!.replace(/\s+$/, '')}${extra.map((id) => `[@${id}]`).join('')}`;
    drop.add(i);
  });
  const kept = lines.filter((_, i) => !drop.has(i));
  const items = itemsOnce(kept);
  const sentences = sentencesOnce(items);
  const removed = drop.size + (kept.length - items.length) + sentences.removed;
  return removed ? { body: withoutEmptyHeadings(sentences.lines.join('\n')), removed } : { body, removed };
}

/** Letters from which an item says something of its own: fewer is a label, or "none". */
const ITEM_REPEAT = 8;

/**
 * An item said twice in one list, or a list left of one line that the paragraph right above it says, from the same
 * passage: too short for the rules of lines, which look a page through, and plain to see where the two stand together.
 * What two lists each say stays in both, and so does what a line opens a list for ("as follows:").
 */
function itemsOnce(lines: readonly string[]): string[] {
  const out: string[] = [];
  /** The items of the list being read, and the last line written above it. */
  let list: Array<{ key: string; at: number; indent: number }> = [];
  let above = '';
  for (const line of lines) {
    if (!line.trim()) {
      out.push(line);
      continue;
    }
    if (!LIST_MARKER.test(line)) {
      list = [];
      above = HEADING.test(line) || EMBED.test(line) || /^\s*\|/.test(line) ? '' : line;
      out.push(line);
      continue;
    }
    // A numbered item is counted by those after it. What stands under two items is said of each.
    const indent = /^\s*/.exec(line)![0].length;
    list = list.filter((x) => x.indent <= indent);
    if (!/^\s*[-*+]\s/.test(line)) {
      out.push(line);
      continue;
    }
    const key = tokensOf(line).join('');
    const cites = citedIds(line);
    const twin = key.length >= ITEM_REPEAT ? list.find((x) => x.key === key && x.indent === indent) : undefined;
    const said = twin ? out[twin.at]! : above;
    const again =
      cites.length > 0 &&
      cites.every((id) => citedIds(said).includes(id)) &&
      (twin !== undefined ||
        (key.length >= ITEM_REPEAT &&
          !/[:：]\s*(?:\[@[a-z0-9_]+\])*\s*$/.test(above) &&
          sentencesOf(above).some((s) => tokensOf(s).join('') === key)));
    if (again) continue;
    list.push({ key, at: out.length, indent });
    out.push(line);
  }
  return out;
}

/** Letters from which a sentence said twice under one heading is a repeat and not a set phrase. */
const SENTENCE_REPEAT = 20;

/** What a sentence without a mark of its own rests on: the next mark of its paragraph, which stands for those before it. */
const restingOn = (parts: readonly string[], at: number): string[] => {
  for (const s of parts.slice(at + 1)) {
    const cites = citedIds(s);
    if (cites.length) return cites;
  }
  return [];
};

/** A numbered item written on in the line of the sentence that opens it: "The office does the following. 2. It keeps the keys." */
const NUMBERED = /^(?:(?:\d{1,3}|[가-하]|[a-z])[.)]\s|[\u2460-\u2473])/;

/**
 * A sentence said twice under one heading, from the same passage, stands once: a review that put one sentence right
 * brought the one after it along, and the paragraph then held it twice. The first copy keeps its place and takes what
 * the later one cited besides.
 *
 * Where either copy has no mark of its own the line is more often one saying in several sentences (a clause with its
 * proviso, an entry of a list of works), and a sentence taken out of it leaves a stump. Such a copy goes only where
 * nothing is left standing on it: it is its whole line, it repeats the sentence right before it, or it is the opening
 * that each numbered item of a passage was written with.
 */
function sentencesOnce(lines: readonly string[]): { lines: string[]; removed: number } {
  const prose = (line: string) => !!line.trim() && !HEADING.test(line) && !EMBED.test(line) && !/^\s*\|/.test(line);
  const held = lines.map((line) => {
    const opens = LIST_MARKER.exec(line)?.[0] ?? /^\s*/.exec(line)![0];
    return { line, opens, parts: prose(line) ? sentencesOf(line.slice(opens.length)) : [], changed: false };
  });
  let removed = 0;
  let said = new Map<string, { of: (typeof held)[number]; at: number }>();
  for (const h of held) {
    if (HEADING.test(h.line)) said = new Map();
    for (const [at, s] of h.parts.entries()) {
      const key = tokensOf(withoutOpener(s)).join('');
      const own = citedIds(s);
      const cites = own.length ? own : restingOn(h.parts, at);
      if (key.length < SENTENCE_REPEAT || !cites.length) continue;
      const first = said.get(key);
      if (!first) {
        said.set(key, { of: h, at });
        continue;
      }
      const marks = citedIds(first.of.parts[first.at]!);
      const had = marks.length ? marks : restingOn(first.of.parts, first.at);
      if (!cites.some((id) => had.includes(id))) continue;
      const alone = h.parts.length === 1;
      const rightAfter = first.of === h && h.parts.slice(first.at + 1, at).every((p) => !p);
      const opening = at === 0 && first.at === 0 && first.of !== h && NUMBERED.test(h.parts[1] ?? '');
      if (!(own.length && marks.length) && !alone && !rightAfter && !opening) continue;
      const extra = own.filter((id) => !had.includes(id));
      if (extra.length) {
        first.of.parts[first.at] += extra.map((id) => `[@${id}]`).join('');
        first.of.changed = true;
      }
      h.parts[at] = '';
      h.changed = true;
      removed++;
    }
  }
  return {
    lines: held.flatMap((h) => {
      if (!h.changed) return [h.line];
      const kept = h.parts.filter(Boolean);
      return kept.length ? [`${h.opens}${kept.join(' ')}`] : [];
    }),
    removed,
  };
}

/** A line whose last word ends a sentence, its citations aside. */
const ENDS_SENTENCE = /[\p{L}\p{N})\]”"'’`][.!?。？！]["”’)]*$/u;

/**
 * A list of one item that is a sentence, or several, with no other item beside it, is written as the paragraph it is: a
 * line put in for a fact the page left out came as "- …" and stood alone under paragraphs. A single item under a line
 * that opens it ("다음과 같다:") stays, and so does one that is no sentence. `theirs` are lines a person wrote. Pure.
 */
export function withoutLoneItems(body: string, theirs: (line: string) => boolean = () => false): string {
  const code = aside(body, 'blocks');
  const lines = code.text.split('\n');
  const written = (i: number, by: 1 | -1) => {
    for (let k = i + by; k >= 0 && k < lines.length; k += by) if (lines[k]!.trim()) return lines[k]!;
    return '';
  };
  const bare = (line: string) =>
    line
      .replace(MARK, '')
      .replace(/\s*\[@[a-z0-9_]+\]/g, '')
      .trim();
  const opens = (line: string) =>
    !HEADING.test(line) && (/[:：]$/.test(bare(line)) || words.announces.test(bare(line)));
  const item = (line: string) => LIST_MARKER.test(line) || /^\s/.test(code.back(line));
  // A number is alone where no other stands under its heading: what is between two steps may be a table or a paragraph.
  const numbers = lines.map((line) => /^\d{1,2}[.)]\s+/.test(line));
  const counted = (i: number, by: 1 | -1) => {
    for (let k = i + by; k >= 0 && k < lines.length && !HEADING.test(lines[k]!); k += by) if (numbers[k]) return true;
    return false;
  };
  const out = lines.flatMap((line, i) => {
    const marker = /^(?:[-*+]|\d{1,2}[.)])\s+/.exec(line)?.[0];
    if (!marker || theirs(line) || !ENDS_SENTENCE.test(bare(line))) return [line];
    if (numbers[i] && (counted(i, -1) || counted(i, 1))) return [line];
    const [above, below] = [written(i, -1), written(i, 1)];
    if (item(above) || item(below) || (above && opens(above))) return [line];
    return [
      ...(lines[i - 1]?.trim() && !HEADING.test(lines[i - 1]!) ? [''] : []),
      line.slice(marker.length),
      ...(lines[i + 1]?.trim() ? [''] : []),
    ];
  });
  return code.back(out.join('\n'));
}

/** Words a line may end on before a colon that lead into a verb: what follows goes on in the same sentence. */
const GOES_ON = /\b(?:by|to)\s*:\s*$/i;

/**
 * A list of one item under a line that opens it, set in that line: "you can keep them tidy by:" over a single point is
 * what the checks left of three. For what agents write in their own voice; a page keeps such a list as its source has
 * it. Pure.
 */
export function withoutLedItem(body: string): string {
  const code = aside(body, 'blocks');
  const lines = code.text.split('\n');
  const isItem = (line: string | undefined) => !!line && LIST_MARKER.test(line);
  const next = (i: number) => lines.findIndex((l, k) => k > i && l.trim());
  const gone = new Set<number>();
  const out = lines.map((line, i) => {
    const at = next(i);
    if (!line.trim() || isItem(line) || HEADING.test(line) || !/[:：]\s*$/.test(line) || !isItem(lines[at]))
      return line;
    const after = next(at);
    if (after >= 0 && (isItem(lines[after]) || /^\s/.test(lines[after]!))) return line;
    const item = lines[at]!.replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '').trim();
    for (let k = i + 1; k <= at; k++) gone.add(k);
    return GOES_ON.test(line)
      ? `${line.replace(/\s*:\s*$/, '')} ${item.replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase())}`
      : `${line.trimEnd()} ${item}`;
  });
  return code.back(out.filter((_, i) => !gone.has(i)).join('\n'));
}

/**
 * A lead for a page that has none: its first written line that cites something and is no table row,
 * without its list marker. A page says in a sentence what it is about, whatever became of the lead
 * it had; the same words standing in the body too is the lesser fault. Empty when the body has no
 * such line.
 */
export function leadFromBody(body: string): string {
  const first = units(body).find((u) => u.cites.length > 0 && !/^\s*\|.*\|\s*$/.test(u.text));
  return first ? first.text.replace(LIST_MARKER, '').trim() : '';
}

export interface Folded {
  body: string;
  /** The headings taken away. */
  folded: string[];
  /** The main sections ("## ") that now end with a sentence that had a heading of its own; '' is the opening of the page. */
  into: string[];
}

/**
 * Take away the headings that stand over a single sentence, where the sentence has a home: a
 * section that cites a passage the sentence cites. Without that test a sentence ended up under
 * whatever section came before it: on a page about duty rosters, a line on auditors' benefits
 * from another document read as part of "appointing the duty officer", and on an overview the
 * line on trip logs read as part of "requesting a vehicle" (revisions rev_jw4g17tghgb4z4ph and
 * rev_kj7563ajw0gmpaq3 of the development wiki). A heading over one sentence is a blemish; a
 * sentence under the wrong heading says something false about the document.
 *
 * In order of preference, a thin heading's sentence
 *   1. opens the page, when the heading is the first thing on it;
 *   2. stays where it is, as the end of the text above it, when that text shares a passage with it; a sub-heading's,
 *      where that text has a sub-heading of its own, goes up to the section both are parts of instead. One passage held
 *      the duties of a whole team, so that four of its sub-headings shared it with a fifth, and what each of the team
 *      does was read under "Year-end tax settlement";
 *   3. moves to the start of the next section of the same level, when that one shares a passage
 *      with it and is not itself a single sentence;
 *   4. keeps its heading.
 *
 * What is no sentence keeps its heading too. "- the riverside path the mayor has named" says something under
 * "Exceptions: no waiting time" and nothing at all without it.
 */
export function foldThin(body: string): Folded {
  const lines = body.split('\n');
  const all = heads(lines);
  // A heading whose one sentence is under a sub-heading is not taken away: the sub-heading would be left without its parent.
  const thin = all.filter(
    (h) =>
      weigh(lines, h) === 'thin' &&
      !all.some((x) => x.line > h.line && x.line < h.end) &&
      isSentence(units(lines.slice(h.line + 1, h.end).join('\n'))[0]!.text),
  );
  if (thin.length === 0) return { body, folded: [], into: [] };
  const opening = all[0]!.line;
  /** The text under a heading before the next heading of any level; the opening of the page for none. */
  const ownText = (h: Head | undefined): string =>
    (h ? lines.slice(h.line + 1, all.find((x) => x.line > h.line)?.line ?? h.end) : lines.slice(0, opening)).join('\n');
  /** The main section a line is in; '' for the opening. */
  const mainAt = (line: number): string => all.filter((x) => x.level === 2 && x.line <= line).pop()?.heading ?? '';

  /** The heading a sub-heading is a part of. */
  const parentOf = (h: Head): Head | undefined => all.filter((x) => x.line < h.line && x.level < h.level).pop();

  const plans: Array<{ h: Head; to: 'here' | 'up' | Head }> = [];
  for (const h of thin) {
    const said = new Set(citedIds(lines.slice(h.line + 1, h.end).join('\n')));
    const shares = (text: string) => citedIds(text).some((id) => said.has(id));
    const above = all.filter((x) => x.line < h.line).pop();
    const next = all.find((x) => x.line === h.end);
    if (h.line === opening && !ownText(undefined).trim()) plans.push({ h, to: 'here' });
    // A heading left with the source's own words shown under it names another matter: nothing is told there to go on from.
    else if (units(ownText(above)).length && shares(ownText(above))) {
      // The heading its text would be read under, those taken away above it left aside.
      const over = all.filter((x) => x.line < h.line && !plans.some((p) => p.h === x)).pop();
      plans.push({ h, to: over && over.level >= h.level && parentOf(h) ? 'up' : 'here' });
    } else if (next && next.level === h.level && weigh(lines, next) === 'full' && shares(ownText(next)))
      plans.push({ h, to: next });
  }
  if (plans.length === 0) return { body, folded: [], into: [] };

  const gone = new Set<number>();
  /** What is written before a line, by its place. */
  const before = new Map<number, string[]>();
  for (const { h, to } of plans) {
    gone.add(h.line);
    if (to === 'here') continue;
    for (let i = h.line + 1; i < h.end; i++) gone.add(i);
    const under = to === 'up' ? parentOf(h)! : to;
    const at = to === 'up' ? all.find((x) => x.line > under.line)!.line : under.line + 1;
    const sentence = lines.slice(h.line + 1, h.end).filter((l) => l.trim());
    before.set(at, [...(before.get(at) ?? []), '', ...sentence, '']);
  }
  const out = lines.flatMap((l, i) => [...(before.get(i) ?? []), ...(gone.has(i) ? [] : [l])]);
  const into = new Set(
    plans.map(({ h, to }) => (to === 'here' ? mainAt(h.line - 1) : mainAt(to === 'up' ? parentOf(h)!.line : to.line))),
  );
  return {
    body: out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    folded: plans.map((p) => p.h.heading),
    into: [...into],
  };
}

/**
 * The page without a first heading that says its title again: "## Contacts of the head office" under the title "Contacts
 * of the head office", with the whole page below it. What it stood over opens the page, and its sub-headings are the
 * sections. So does an only section that has the title with something after it ("…: Jan 2027", the sheet the table is
 * on). A page whose lead or opening stands before that heading is no different: the title is above them both. Pure.
 */
export function withoutTitle(body: string, title: string): string {
  const lines = body.split('\n');
  const all = heads(lines);
  const [first] = all;
  const name = normName(title);
  if (!first || !name) return body;
  const only = all.filter((h) => h.level <= first.level).length === 1;
  if (normName(first.heading) !== name && !(only && normName(first.heading).startsWith(name))) return body;
  return lines
    .flatMap((l, i) =>
      i === first.line ? [] : [i > first.line && i < first.end && /^#{3,}\s/.test(l) ? l.slice(1) : l],
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * How much of a list item a row of a table must say, in its words and numbers (amend.ts, support),
 * for the item to be the row said again. Measured on the 568 pages of the development wiki: of the
 * list items citing only what a row of their section cites, the 49 at 0.75 or more all said the row
 * again; below it, items that say a row again in more words are mixed with items that add to it, and
 * are left as they are.
 */
export const ROW_SAID_AGAIN = 0.75;

/** Letters of a Latin word from which it says something of its own: "the" and "for" need not be in the row. */
const OWN_WORD = 4;
/** Whether the first two letters of each word of `item` stand in `row`, whatever ends it: two names that share the rest are two names. */
function beginsAlike(item: string, row: string): boolean {
  const has = row.toLowerCase();
  const own = item.toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  return own.every((w) => (/^\p{Script=Latin}+$/u.test(w) && w.length < OWN_WORD) || has.includes(w.slice(0, 2)));
}

/**
 * List items that say again what a row of a table in the same section says, citing nothing the row
 * does not cite: the reader would read each fact twice (a table of 일직 and 숙직 with their hours,
 * and below it the same hours as two bullets). The table stays; the items go. Lines for which
 * `keep` holds (a person's) stay. A list is said together, so it is judged together: where the rows
 * say no more than half of its items, it is a list of something else (who heads each division, over a
 * table of who heads each team), and one item gone from it would be a fact lost.
 */
export function rowsSaidAgain(
  body: string,
  keep: (line: string) => boolean = () => false,
): { body: string; dropped: string[] } {
  const lines = body.split('\n');
  const drop = new Set<number>();
  let start = 0;
  const flush = (end: number) => {
    const rows = lines.slice(start, end).filter((l) => /^\s*\|/.test(l) && citedIds(l).length > 0);
    if (rows.length === 0) return;
    const said = (line: string): boolean => {
      const cites = citedIds(line);
      const words = wordsOf(line);
      if (cites.length === 0 || !words || keep(line)) return false;
      return rows.some((r) => {
        const row = r.replace(CITE, ' ');
        return (
          cites.every((id) => citedIds(r).includes(id)) &&
          support(words, row) >= ROW_SAID_AGAIN &&
          beginsAlike(words, row)
        );
      });
    };
    let list: number[] = [];
    const judge = () => {
      const again = list.filter((i) => said(lines[i]!));
      if (again.length * 2 > list.length) for (const i of again) drop.add(i);
      list = [];
    };
    for (let i = start; i < end; i++) {
      if (LIST_MARKER.test(lines[i]!)) list.push(i);
      else if (lines[i]!.trim()) judge();
    }
    judge();
  };
  lines.forEach((l, i) => {
    if (HEADING.test(l)) {
      flush(i);
      start = i + 1;
    }
  });
  flush(lines.length);
  if (drop.size === 0) return { body, dropped: [] };
  return { body: lines.filter((_, i) => !drop.has(i)).join('\n'), dropped: [...drop].map((i) => lines[i]!) };
}
