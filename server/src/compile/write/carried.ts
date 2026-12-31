/**
 * Whether a page carries its passages: how much of each the lines that cite it hold (linesCarried), which
 * passages it still owes (findGaps), and the patch that writes in what was left out.
 */

import { isQuoteHeading, prompts, words } from '../../content/index.ts';
import { chat } from '../../llm/client.ts';
import { withoutListed } from '../../people/listed.ts';
import { isTallyText } from '../../tables/tally.ts';
import { fencesOf } from '../../util/code.ts';
import { decimalComma, withPoints } from '../../util/notation.ts';
import { rowCells } from '../../util/table.ts';
import { bigrams, normName, scriptOf, withoutHistory } from '../../util/text.ts';
import { otherTongue } from '../../util/tongue.ts';
import { lessContact, withoutContactLines } from '../claims.ts';
import {
  citedIds,
  joinSections,
  localizeCitations,
  numberHaystack,
  resolveIn,
  type Section,
  sections,
} from '../markup.ts';
import { writtenOtherwise } from '../stated.ts';
import type { Gap } from './calls.ts';
import { CITE, hardNumbers, inText, isTableRow, isTableRule } from './lines.ts';
import type { PageCode } from './page-code.ts';
import type { Ev } from './types.ts';

/**
 * Line-level coverage of the required segments.
 *
 * Citing a segment once does not mean its content was carried over: a writer can
 * cite 제6조 and leave out the deadline in its first paragraph. So each line of a
 * source segment (a paragraph, an item, a table row) is compared with the article
 * lines that cite the segment. A line counts as reflected when most of its
 * character pairs occur there and none of its figures is absent.
 */
/**
 * A passage that is its own heading and nothing else ("5. Site requirements", whose clauses are passages of their
 * own): there is nothing in it for a page to carry, and nothing to show of it word for word.
 */
export const onlyItsName = (e: Pick<Ev, 'text' | 'label'>): boolean => {
  const lines = e.text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length === 0 || (lines.length === 1 && normName(lines[0]!) === normName(e.label));
};

/**
 * The lines of a text with the passages each is told from: those it cites; for the head of a table those its rows cite,
 * which names their columns and cites nothing itself; and for a line of code those of the line that leads to the block.
 * Counted without its head, a table of keys and what they do was asked for again, head and rows, and stood twice. Pure.
 */
export function citedLines(text: string): Array<{ line: string; ids: string[] }> {
  const lines = text.split('\n');
  const code = fencesOf(lines);
  let led: string[] = [];
  return lines.map((line, i) => {
    if (code[i]) return { line, ids: led };
    const own = citedIds(line);
    if (line.trim()) led = own;
    if (own.length || !isTableRow(line) || !isTableRule(lines[i + 1] ?? '')) return { line, ids: own };
    const rows: string[] = [];
    for (let k = i + 2; k < lines.length && isTableRow(lines[k]!); k++) rows.push(...citedIds(lines[k]!));
    return { line, ids: [...new Set(rows)] };
  });
}

/** What a text says of each passage, by its id, and the passages it shows whole. Pure. */
function saidOf(text: string): { said: Map<string, string>; quoted: Set<string> } {
  const said = new Map<string, string>();
  for (const { line, ids } of citedLines(text)) for (const id of ids) said.set(id, `${said.get(id) ?? ''}\n${line}`);
  return { said, quoted: new Set([...text.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => m[1]!)) };
}

export function findGaps(body: string, summary: string, required: Ev[]): Gap[] {
  const { said, quoted } = saidOf(`${summary}\n${body}`);
  const gaps: Gap[] = [];
  for (const e of required) {
    if (quoted.has(e.id) || onlyItsName(e)) continue;
    // One of telephone numbers alone, or of people, has nothing in it a page may hold.
    if (onlyItsName({ label: e.label, text: withoutContactLines(withoutListed(e.text, e.lists)) })) continue;
    const text = said.get(e.id);
    if (!text) {
      gaps.push({ ev: e, lines: [], covered: 0, ...(e.talk ? { brief: true as const } : {}) });
      continue;
    }
    // Messages are told by what they came to (prompts.evidence.talks): their lines, and the logs pasted between them, are not owed.
    if (e.talk) continue;
    // What a register comes to is told by what in it is worth telling (prompts.evidence.tallies), not line by line.
    if (isTallyText(e.text)) continue;
    const c = linesCarried(withoutListed(e.text, e.lists), text, e.comma);
    if (c.missing.length) gaps.push({ ev: e, lines: c.missing, covered: c.total ? 1 - c.lost / c.total : 1 });
  }
  return gaps;
}

/** Letters beyond its heading and the name of its page that a section of an overview has to have to say something. */
const SAYS_SOMETHING = 24;

/** The letters of a text as they are counted: a word of an alphabet runs to twice the letters of one written in syllables. */
const weight = (word: string): number => {
  const letters = normName(word);
  return /[\u1100-\u11ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(letters) ? letters.length : letters.length / 2;
};

/**
 * An overview without the sections that say a page's name and nothing of what it sets out ("This part covers matters
 * of early return", "Early return is governed by these rules"): asked for forty sections at once, a writer came to
 * write the middle ones so, and a mention was all the overview owed (build). `standsFor` are the passages that stand
 * for pages. Told by what is there and by no list of phrases: nothing much beyond the words of its heading, no figure,
 * and no line of the passages it cites. `put` brings back what a section said where nothing better came. Pure.
 */
export function withoutBareNames(
  body: string,
  standsFor: ReadonlyMap<string, Pick<Ev, 'text'>>,
  title: string,
): { body: string; bare: string[]; put: (later: string) => string } {
  const secs = sections(body);
  const was = new Map<string, string>();
  const bare: string[] = [];
  for (const s of secs) {
    const lines = s.text.split('\n').filter((l) => l.trim());
    const ids = [...new Set(citedIds(s.text))];
    if (!s.heading || !ids.length || !ids.every((id) => standsFor.has(id))) continue;
    if (lines.some((l) => isTableRow(l) || l.includes('{{') || /^#{3,}\s/.test(l))) continue;
    if (hardNumbers(s.text, false).length) continue;
    const named = bigrams(normName(`${s.heading} ${title}`));
    const beyond = lines.map((l) =>
      l
        .replace(CITE, '')
        .split(/[\s·,()「」『』“”‘’"']+/)
        .filter((w) => {
          const pairs = [...bigrams(normName(w)).keys()];
          return !pairs.length || pairs.filter((g) => named.has(g)).length < pairs.length / 2;
        })
        .reduce((n, w) => n + weight(w), 0),
    );
    if (Math.max(...beyond) > SAYS_SOMETHING) continue;
    if (ids.some((id) => linesCarried(standsFor.get(id)!.text, s.text).carried > 0)) continue;
    was.set(s.heading, s.text);
    bare.push(...ids);
    s.text = '';
  }
  return {
    body: was.size ? joinSections(secs) : body,
    bare,
    put: (later) => {
      const now = sections(later);
      for (const s of now) if (!s.text && was.has(s.heading)) s.text = was.get(s.heading)!;
      return was.size ? joinSections(now) : later;
    },
  };
}

/**
 * Of the lines of the passages a page owes (`required`), how many it carries: what the page is measured by
 * when it is published (stats.carried), and what a rewrite made to carry more is held to (publishTask).
 */
export function carriedBy(
  body: string,
  summary: string,
  required: Array<Pick<Ev, 'id' | 'text' | 'lists' | 'talk' | 'comma'>>,
): { lines: number; carried: number } {
  const { said, quoted } = saidOf(`${summary}\n${body}`);
  let lines = 0;
  let carried = 0;
  for (const e of required) {
    if (e.talk || isTallyText(e.text)) continue;
    // A passage shown whole is carried word for word.
    const c = linesCarried(withoutListed(e.text, e.lists), quoted.has(e.id) ? e.text : (said.get(e.id) ?? ''), e.comma);
    lines += c.lines;
    carried += c.carried;
  }
  return { lines, carried };
}

/** A passage the lines citing it hold less of than this is shown word for word under the page (build). */
export const SHOWN_BELOW = 0.5;

/**
 * A page without the passages shown under it that its own lines say: those put there when more was counted as left
 * out than was (withoutHistory). The heading goes with the last of them. Pure.
 */
export function withoutSaidQuotes(body: string, summary: string, textOf: (id: string) => string | undefined): string {
  const lines = body.split('\n');
  const at = lines.findIndex(isQuoteHeading);
  if (at < 0) return body;
  const own = `${summary}\n${lines.slice(0, at).join('\n')}`.split('\n').filter((l) => !l.includes('{{원문:'));
  const out = lines.filter((line, i) => {
    const id = i > at ? /^\s*\{\{원문:([a-z0-9_]+)\}\}\s*$/.exec(line)?.[1] : undefined;
    const text = id && textOf(id);
    if (!text) return true;
    const c = linesCarried(text, own.filter((l) => l.includes(`[@${id}]`)).join('\n'));
    return c.lines === 0 || 1 - c.lost / c.total < SHOWN_BELOW;
  });
  if (out.length === lines.length) return body;
  const kept = out.slice(at + 1).some((l) => l.trim()) ? out : out.slice(0, at);
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}

/**
 * How many times what a page leaves out is asked for. A second request is made only when the first brought
 * some of it in and left some out. What two requests do not bring in is not asked for a third time: a passage
 * still mostly left out is shown word for word under the page instead.
 */
export const COVER_ROUNDS = 2;

/** How much the gaps of a page come to: each passage counts for the share of it left out. */
export const lostIn = (gaps: Gap[]): number => gaps.reduce((n, g) => n + (1 - g.covered), 0);

/** A line of a source shorter than this, without spacing and punctuation, says too little to be looked for. */
const CARRIED_LINE_MIN = 12;
/** When a paragraph of a recording or of captions was said ("[1:04:30] …"): where to listen, and nothing a page owes. */
const SAID_AT = /^\[(?:\d{1,3}:)?\d{1,2}:\d{2}\]\s*/;
/** What a form has printed at its foot, "210mm×297mm[백상지(80g/㎡)]": the paper it is run off on, and nothing a page owes. */
const PAPER =
  /\d{3}\s*(?:mm|㎜)\s*[×xX]\s*\d{3}\s*(?:mm|㎜)\s*(?:\[[^\]|]*\]|\((?:[^()|]|\([^()|]*\))*\))(?<=\d\s*g\s*[/‧·]\s*(?:㎡|m²|m2)[^|]{0,24})/g;
/** The share of a source line's pairs of characters the lines citing it must hold for it to count as carried. */
const CARRIED_PAIRS = 0.5;

export interface Carried {
  /** Lines of the source long enough to be looked for, and how many of them are carried. */
  lines: number;
  carried: number;
  /** The same by length (characters without spacing and punctuation): all, and what is not carried. */
  total: number;
  lost: number;
  /** The lines not carried, as the source writes them. */
  missing: string[];
  /** Of those lines, the rows of a table: all, and those carried. */
  rows: number;
  rowsCarried: number;
  /** The source's figures a reader acts on (hardNumbers), and those found in the citing lines. */
  figures: number;
  figuresCarried: number;
}

/** A date as a table writes it ("2027. 1. 8.") and as a sentence does ("2027년 1월 8일"), written one way. */
const sameDates = (t: string): string =>
  t.replace(/((?:19|20)\d{2})\s*[.년]\s*(\d{1,2})\s*[.월]\s*(\d{1,2})\s*[.일]?/g, '$1.$2.$3.');

/**
 * Whether a line names the columns of the table under it: its first row, with no figure in it, over a rule or, where the
 * passage has none, over a column of figures. Pure.
 */
function namesColumns(lines: readonly string[], at: number): boolean {
  const line = lines[at]!;
  if (!isTableRow(line) || /\d/.test(line) || isTableRow(lines[at - 1] ?? '')) return false;
  if (isTableRule(lines[at + 1] ?? '')) return true;
  const under: string[][] = [];
  for (let i = at + 1; i < lines.length && isTableRow(lines[i]!); i++) under.push(rowCells(lines[i]!));
  return rowCells(line).some(
    (name, c) => !!name && under.filter((r) => /\d/.test(r[c] ?? '')).length * 2 > under.length,
  );
}

/**
 * How much of a passage the lines that cite it carry: a line of the passage (a paragraph, an item, a table
 * row) is carried when most of its pairs of characters occur in those lines and none of its figures is
 * absent from them. `citing` is the text of every line that cites the passage. When the passage was amended is
 * no part of what it says (withoutHistory), nor is a telephone number or an address, which no page may hold.
 *
 * A line written in another script than the page (a Korean rule on an English page, an English table on a
 * Korean one), or in another language, shares no pairs of characters with it however faithfully it was carried over, so it is looked
 * for by its figures alone, and one without a figure is not looked for at all: before, every line of a
 * source in another language counted as left out, and the page ended by showing all its sources whole. Pure.
 */
export function linesCarried(source: string, citing: string, comma = decimalComma(source)): Carried {
  const told = citing.replace(CITE, '');
  const have = bigrams(normName(sameDates(told)));
  const plain = numberHaystack([told]);
  const written = scriptOf(told);
  const abroad = otherTongue(source, told);
  const otherwise = writtenOtherwise([{ text: told }]);
  const out: Carried = {
    lines: 0,
    carried: 0,
    total: 0,
    lost: 0,
    missing: [],
    rows: 0,
    rowsCarried: 0,
    figures: 0,
    figuresCarried: 0,
  };
  const figures = new Set<string>();
  const figuresLost = new Set<string>();
  const spoken = withoutHistory(source).split('\n');
  for (const [i, said] of spoken.entries()) {
    const line = lessContact(said.replace(SAID_AT, '').replace(PAPER, '')).trimEnd();
    // Nor are the names of a table's columns owed: a page that sets its rows out in sentences has no head to put them
    // in. A first row with a figure in it may be one of the others.
    if (isTableRule(line) || namesColumns(spoken, i)) continue;
    const norm = normName(sameDates(line).replace(/〃/g, ''));
    if (norm.length < CARRIED_LINE_MIN) continue;
    const own = withPoints(line, comma);
    const numbers = hardNumbers(own, false);
    const lost = numbers.filter((n) => !inText(n, plain) && !otherwise(own, n));
    for (const n of numbers) figures.add(n);
    for (const n of lost) figuresLost.add(n);
    const script = scriptOf(line);
    const sameScript = !abroad && (!written || !script || script === written);
    if (!sameScript && numbers.length === 0) continue;
    const row = isTableRow(line);
    out.lines++;
    out.total += norm.length;
    if (row) out.rows++;
    let hit = 0;
    let all = 0;
    if (sameScript) {
      for (const [g, n] of bigrams(norm)) {
        all += n;
        if (have.has(g)) hit += n;
      }
    }
    const worded = !sameScript || all === 0 || hit / all >= CARRIED_PAIRS;
    if (worded && !lost.length) {
      out.carried++;
      if (row) out.rowsCarried++;
      continue;
    }
    out.missing.push(line);
    out.lost += norm.length;
  }
  out.figures = figures.size;
  out.figuresCarried = figures.size - figuresLost.size;
  return out;
}

/**
 * Add `extra` to a section. Where the addition comes under a sub-heading the
 * section already has, its lines join that sub-section instead of opening a
 * second one with the same name at the end.
 */
function mergeUnderSubheadings(text: string, extra: string): string {
  const split = (t: string) => {
    const blocks: Array<{ heading: string; lines: string[] }> = [{ heading: '', lines: [] }];
    for (const line of t.split('\n')) {
      const m = /^#{3,4}\s+(.*)$/.exec(line);
      if (m) blocks.push({ heading: line, lines: [] });
      else blocks[blocks.length - 1]!.lines.push(line);
    }
    return blocks;
  };
  const key = (h: string) => normName(h.replace(/^#+\s*/, '').replace(CITE, ''));
  const have = split(text);
  for (const b of split(extra)) {
    const body = b.lines.join('\n').trim();
    if (!body) continue;
    const target = b.heading ? have.find((h) => h.heading && key(h.heading) === key(b.heading)) : undefined;
    if (target) target.lines = [...target.lines.join('\n').trimEnd().split('\n'), '', body, ''];
    else if (b.heading) have.push({ heading: b.heading, lines: ['', body] });
    else have.push({ heading: '', lines: ['', body] });
  }
  return have
    .map((b) => (b.heading ? `${b.heading}\n${b.lines.join('\n')}` : b.lines.join('\n')))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Whether a line names the subject of its page: the name or another name of it, or a word of a name of several words
 * (four letters or more: "Wang" for Gary Wang). A line added to a page on one subject says something of it, and names
 * it (editorial rule 6); one that names nothing of it was added for its source's other matters. Pure.
 */
export function namesSubject(line: string, names: string[]): boolean {
  const text = normName(line.replace(CITE, ''));
  return names.some((name) => {
    const whole = normName(name);
    if (whole && text.includes(whole)) return true;
    const parts = name.split(/[\s\-–·,()]+/).filter((w) => w.length >= 4 && /\p{Lu}/u.test(w[0]!));
    return parts.length > 1 && parts.some((w) => text.includes(normName(w)));
  });
}

/**
 * The additions of a reply, each its section and its text. In a reply that ran out of room the last is cut inside a
 * line: the lines before it are whole, and stand. Without them a long table that nearly fit was left out altogether. Pure.
 */
export const addsIn = (reply: string, truncated = false): RegExpMatchArray[] => {
  const cut = truncated && reply.lastIndexOf('<add') > reply.lastIndexOf('</add>');
  const text = cut ? `${reply.slice(0, reply.lastIndexOf('\n') + 1)}</add>` : reply;
  return [...text.matchAll(/<add\s+section="([^"]*)"\s*>([\s\S]*?)<\/add>/g)];
};

/**
 * A passage with the lines a page left out marked in it, as the patch is asked for them (prompts.patch). Given by
 * themselves they had lost what they stand under: rows without the head of their table, and the fields of three printed
 * forms, whose names the page did have, were all written down as the fields of a fourth. Pure.
 */
export function markedIn(text: string, missing: readonly string[]): string {
  const left = new Set(missing);
  return withoutHistory(text)
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => (left.has(l.replace(SAID_AT, '')) ? `▶ ${l}` : `  ${l}`))
    .join('\n');
}

/**
 * What is added to a page without the tables, and the rows of them, that the page has already: asked for one line of a
 * passage, a model gives its table again, and a page showed each of its tables twice. `lines` are the page's. Pure.
 */
export function withoutRowsHad(added: string, lines: readonly string[]): string {
  const key = (l: string) => normName(l.replace(CITE, ''));
  const had = new Set(lines.filter((l) => isTableRow(l) && !isTableRule(l)).map(key));
  const own = added.split('\n');
  const out: string[] = [];
  for (let i = 0; i < own.length; ) {
    if (!isTableRow(own[i]!)) {
      out.push(own[i++]!);
      continue;
    }
    const from = i;
    while (i < own.length && isTableRow(own[i]!)) i++;
    const run = own.slice(from, i);
    const head = run.findIndex(isTableRule) + 1;
    const rows = run.slice(head).filter((l) => !had.has(key(l)));
    if (rows.length) out.push(...run.slice(0, head), ...rows);
  }
  return out.join('\n');
}

/**
 * The section of a page an addition is for, by the name a reply gave. What stands before the first heading is offered
 * under a name of its own (prompts.patch.opening), and that name is no heading: two pages had come to have a section
 * called "(opening)". Pure.
 */
export function placeFor(secs: Section[], named: string): Section {
  const [heading, opening] = [named.trim().replace(/^#+\s*/, ''), normName(prompts.patch.opening)];
  const atTop = normName(heading) === opening;
  const found = secs.find((s) => (atTop ? !s.heading : s.heading && normName(s.heading) === normName(heading)));
  if (found) return found;
  const made = { heading: (!atTop && heading) || words.heading.otherMatters, text: '' };
  // The name may be one the page has already.
  const same = secs.find((s) => s.heading === made.heading);
  if (!same) secs.push(made);
  return same ?? made;
}

/** Ask for lines covering what the article left out, and place them. Returns the lines that were added. */
export async function patchCoverage(
  body: string,
  gaps: Gap[],
  ev: Ev[],
  taskId: string,
  /** The blocks of code of the page, which `body` has a line of one token for. */
  code: Pick<PageCode, 'back' | 'settle' | 'linesOf'>,
  subject?: { name: string; aliases: string[] },
): Promise<{ body: string; added: Set<string> }> {
  const numberOf = new Map(ev.map((e, i) => [e.id, i + 1]));
  const secs = sections(body);
  const wanted = gaps.map((g) => {
    const head = `[S${numberOf.get(g.ev.id)}] ${g.ev.label}`;
    if (g.lines.length) return `${head} — ${prompts.patch.linesMissing}\n${markedIn(g.ev.text, g.lines)}`;
    // On a page on one subject a source is owed what it says of the subject, if anything: not all of it.
    const asked = subject
      ? prompts.patch.ofSubject(subject.name)
      : g.brief
        ? prompts.patch.namedOnly
        : prompts.patch.allMissing;
    return `${head} — ${asked}\n${g.ev.shown}`;
  });
  const res = await chat({
    purpose: 'compile.patch',
    taskId,
    system: prompts.patch.system,
    maxTokens: 6000,
    temperature: 0.2,
    user: prompts.patch.user(
      secs.map((s) => s.heading || prompts.patch.opening),
      localizeCitations(code.back(body), (id) => numberOf.get(id)),
      wanted.join('\n\n'),
      subject?.name,
    ),
  });
  const names = subject ? [subject.name, ...subject.aliases] : [];
  const added = new Set<string>();
  for (const m of addsIn(res.text, res.truncated)) {
    let text = resolveIn(code.settle(m[2]!.trim(), ev), ev).text.trim();
    const isCode = (l: string) => code.linesOf(l).length > 0;
    // On a page on one subject, a line that names nothing of it was written for its source's other matters (namesSubject).
    // Code goes with the line that leads to it.
    if (subject) {
      let led = false;
      text = text
        .split('\n')
        .filter((l) => {
          if (!l.trim()) return true;
          if (!isCode(l)) led = /^\s*\|/.test(l) || namesSubject(l, names);
          return led;
        })
        .join('\n')
        .trim();
    }
    text = withoutRowsHad(text, body.split('\n')).trim();
    if (!text || (citedIds(text).length === 0 && !text.split('\n').some(isCode))) continue;
    const place = placeFor(secs, m[1]!);
    place.text = mergeUnderSubheadings(place.text, text);
    for (const l of text.split('\n')) if (l.trim()) added.add(l);
  }
  return { body: added.size ? joinSections(secs) : body, added };
}
