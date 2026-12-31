/**
 * Editing what the writer returned, line by line: citations kept and inherited, figures checked against the
 * sources, embedded tables and pictures placed, the text tidied; and the comparisons of two texts.
 */

import { words } from '../../content/index.ts';
import { PICTURE } from '../../parse/cell-pictures.ts';
import { BLOCK_LINE } from '../../util/code.ts';
import { isHollow, mendTables } from '../amend.ts';
import { citedIds, isTombstone, MARK, marksOf, REPEAT_MIN_CHARS, sentencesOf, spreadDates } from '../markup.ts';
import { missingFigures } from '../numbers.ts';
import { isLabel } from '../shape.ts';
import type { Built, Prior } from './types.ts';
import { type UnitsOf, unitRow } from './unit-rows.ts';

export const CITE = /\[@[a-z0-9_]+\]/g;

// Units of every language pages are written in: a quantity is one whichever language states it.
const HARD_NUMBER =
  /(\d[\d,]*(?:\.\d+)?)\s*(?:일|개월|월|년|시간|분|초|원|만\s*원|천\s*원|억|%|퍼센트|세|명|인|회|배|호|조|항|급|점|㎞|km|매|부|주|건|차|(?:days?|weeks?|months?|years?|hours?|minutes?|seconds?|percent|times|people|persons?|members?|copies|dollars?|euros?|pounds?|won|miles?|kg|prozent|pour ?cent|por ?cien?to|per ?cento|jahren?|monaten?|wochen?|tagen?|stunden?|ans|années?|mois|semaines?|jours?|heures?|meses|horas|anni|mesi|giorni)\b)|(\d{4,}(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)|[$€£₩]\s?(\d[\d,]*(?:\.\d+)?)/gi;

/** Numbers with a unit, or long numbers: the kind a reader acts on. */
export function hardNumbers(text: string, references = true): string[] {
  // Markup carries ids, and an id is not a quantity.
  let cleaned = spreadDates(
    text
      .replace(CITE, ' ')
      .replace(/\{\{[^}]*\}\}/g, ' ')
      .replace(/^\s*(?:\d{1,2}[.)]|[-*+])\s+/, ' '),
  );
  // "제4조제2항" and "Article 4.2" point at another clause; they are not quantities.
  if (!references)
    cleaned = cleaned
      .replace(/제?\s*\d+\s*(?:조(?:의\s*\d+)?|항|호|장|절)/g, ' ')
      .replace(
        /\b(?:articles?|sections?|clauses?|paragraphs?|chapters?|parts?|annex(?:es)?|appendix|schedules?)\s+\d+(?:\.\d+)*/gi,
        ' ',
      );
  return [...new Set([...cleaned.matchAll(HARD_NUMBER)].map((m) => (m[1] ?? m[2] ?? m[3])!.replace(/,/g, '')))];
}

export const inText = (n: string, haystack: string) => {
  if (new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?!\\d)`).test(haystack)) return true;
  // A year the source writes short ("'18년", "(18년)", "18년도") and the article writes out ("2018년") is the same year.
  const y = /^(?:19|20)(\d{2})$/.exec(n);
  return (
    !!y && new RegExp(`['’‘′\`]\\s?${y[1]}(?!\\d)|\\(\\s?${y[1]}\\s?년|(?<![\\d.,])${y[1]}\\s?년도`).test(haystack)
  );
};

export const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
export const isTableRule = (l: string) => /^\s*\|?\s*:?-{2,}[\s|:-]*$/.test(l);

/** Lines that state nothing by themselves and so need no citation. */
export function exempt(text: string, next: string | undefined): boolean {
  const plain = text.replace(CITE, '').trim();
  if (isTableRow(plain) && next !== undefined && isTableRule(next)) return true; // table header
  if (isLabel(text)) return true; // names the table or list under it: taken out as uncited, it left two tables unnamed
  const bare = plain
    .replace(/[*_`]/g, '')
    .replace(/^(?:[-*+]|\d{1,2}[.)])\s+/, '')
    .trim();
  const numbers = hardNumbers(bare).length > 0;
  if (/\[\[/.test(plain) && !numbers && bare.length < 120) return true; // pointer to another article
  if (/[:：]$/.test(bare) && bare.length <= 80 && !numbers) return true; // lead-in to a list
  if (bare.length <= 24 && !words.sentenceEnd.test(bare) && !/\d/.test(bare)) return true; // label
  return false;
}

const LIST_ITEM = /^(\s*)(?:[-*+]|\d{1,2}[.)])\s+/;

/**
 * Items that go with the items beside them. A list that cites nothing loses to the checks every item that states
 * something, and one as short as a label stays, being exempt: of the places where a dock may not stand, "on tactile
 * paving" was left alone under "Where a dock goes". So where an item citing nothing was taken out (`gone`), those of the
 * same list that cite nothing either go too: not one with items of its own, nor one that points to a page. Pure.
 */
export function goneWithTheirList(lines: readonly string[], gone: ReadonlySet<number>): number[] {
  const out = new Set<number>();
  const indent = (i: number) => LIST_ITEM.exec(lines[i] ?? '')?.[1]?.length;
  const bare = (i: number) => !/\[@|\[\[|\{\{/.test(lines[i]!);
  for (const at of gone) {
    const depth = indent(at);
    if (depth === undefined || !bare(at)) continue;
    for (const step of [-1, 1])
      for (let i = at + step; i >= 0 && i < lines.length; i += step) {
        if (!lines[i]!.trim()) continue;
        const d = indent(i);
        if (d === undefined || d < depth) break;
        if (d > depth || gone.has(i) || !bare(i)) continue;
        let below = i + 1;
        while (below < lines.length && !lines[below]!.trim()) below++;
        if ((indent(below) ?? -1) <= depth) out.add(i);
      }
  }
  return [...out].sort((a, b) => a - b);
}

export function setCites(line: string, ids: string[]): string {
  const bare = line.replace(CITE, '').replace(/\s+$/, '');
  const marks = [...new Set(ids)].map((id) => `[@${id}]`).join('');
  if (isTableRow(bare)) return bare.replace(/\s*\|\s*$/, ` ${marks} |`);
  return `${bare}${marks}`;
}

/** The stop a sentence closes on, before its citations or after them, with the quotes or brackets that close with it. */
const STOP = /([.!?…。！？])(["'”’」』)）]*)((?:\s*\[@[a-z0-9_]+\])*)\s*$/;

/**
 * A line put right, closed as the one it stands for was: a model gives "… must be shared out" back without the stop,
 * and the sentence after it then runs on from it. Pure.
 */
export function closedAs(original: string, line: string): string {
  const was = STOP.exec(original);
  if (!was || STOP.test(line) || !/[\p{L}\p{N}%)\]”’」』]\s*$/u.test(line)) return line;
  const stop = was[1] === '。' ? '。' : '.';
  const marks = /(?:\s*\[@[a-z0-9_]+\])+\s*$/.exec(line);
  return marks ? `${line.slice(0, marks.index)}${stop}${marks[0]}` : `${line.trimEnd()}${stop}`;
}

/** The most passages one row of a table is cited to by its cells: a row drawn from more is no row of one comparison. */
const ACROSS_MAX = 8;

/**
 * Give uncited table rows and list items the citation their block evidently
 * carries. Writers often cite a table once, under it or in the sentence that
 * introduces it. The inherited citation is a proposal: the verifier still checks
 * each row against the segment, and a row it cannot support is removed.
 */
export function inheritCites(
  lines: string[],
  passages: ReadonlyArray<UnitsOf & { document_id?: string; comma?: boolean }> = [],
): string[] {
  const out = [...lines];
  // Cells compared with spacing, thousands separators and emphasis evened out.
  const flat = (t: string) =>
    t
      .replace(PICTURE, '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s,*_`]/g, '');
  const held = passages.map((p) => ({ id: p.id, text: flat(p.text), doc: p.document_id ?? p.id }));
  /** The first passage that holds every cell of a row, word for word: where the row was copied from. */
  const holderOf = (row: string): string | undefined => {
    const cells = row.replace(CITE, '').split('|').slice(1, -1).map(flat).filter(Boolean);
    if (cells.length < 2 || cells.join('').length < 6) return undefined;
    return held.find((p) => cells.every((c) => p.text.includes(c)))?.id;
  };
  /** The one passage that has every figure of these rows; of rows without figures, the only passage there is. */
  const passageOf = (rows: string[]): string | undefined => {
    if (passages.length > 1 && !rows.some((r) => /\d{2}/.test(r))) return undefined;
    // Not of a list of people: how many a unit has is looked up by its name (unit-rows.ts).
    const all = passages.filter(
      (p) =>
        !p.units && rows.every((r) => missingFigures(r, [{ ...p, document_id: p.document_id ?? p.id }]).length === 0),
    );
    return all.length === 1 ? all[0]!.id : undefined;
  };
  /** A row's cells as written, in their columns (an empty cell keeps its place). */
  const cellsOf = (row: string): string[] => row.replace(CITE, '').split('|').slice(1, -1).map(flat);
  /**
   * The passages that between them state the cells of rows no single passage holds: for a comparison of
   * sources ("| 목표주가 | 260,000원 | 330,000원 |" under a column for each firm), which the writer cannot cite
   * cell by cell and the verifier dropped whole for want of a number (12 of 26 lines of one such page, its
   * table). A cell is looked for as written. The first cell of a row is its label, and a cell of words
   * found nowhere is the writer's ("유지", "해당 없음"): neither is evidence, and neither stops the row. A
   * cell with a figure that no passage states does: the row is left uncited, for the verifier to drop.
   * Where several passages state a cell (two firms with the same target), the one of the document its
   * column draws on most is taken, so that a column cites one source down the table. A proposal like every
   * inherited citation: the verifier still judges each row against what it cites.
   */
  const acrossPassages = (rows: Array<{ at: number; cells: string[] }>): Map<number, string[]> => {
    const found = new Map<number, string[]>();
    if (held.length < 2 || rows.length === 0) return found;
    // A figure is found whole: "30" is not stated by a passage that says "330,000".
    const states = (text: string, cell: string): boolean => {
      for (let at = text.indexOf(cell); at >= 0; at = text.indexOf(cell, at + 1)) {
        const before = text[at - 1] ?? '';
        const after = text[at + cell.length] ?? '';
        if (/\d/.test(cell[0]!) && /[\d.]/.test(before)) continue;
        if (/\d/.test(cell[cell.length - 1]!) && /\d/.test(after)) continue;
        return true;
      }
      return false;
    };
    const holders = (cell: string) => (cell.length >= 2 ? held.filter((p) => states(p.text, cell)) : []);
    // The document each column draws on most, over all the rows.
    const columnDoc = new Map<number, string>();
    const width = Math.max(...rows.map((r) => r.cells.length));
    for (let c = 1; c < width; c++) {
      const tally = new Map<string, number>();
      for (const row of rows)
        for (const doc of new Set(holders(row.cells[c] ?? '').map((p) => p.doc)))
          tally.set(doc, (tally.get(doc) ?? 0) + 1);
      const ranked = [...tally].sort((a, b) => b[1] - a[1]);
      if (ranked[0] && ranked[0][1] > (ranked[1]?.[1] ?? 0)) columnDoc.set(c, ranked[0][0]);
    }
    for (const row of rows) {
      const ids: string[] = [];
      let stands = true;
      row.cells.forEach((cell, c) => {
        if (c === 0 || !cell) return;
        const at = holders(cell);
        if (at.length === 0) {
          if (/\d/.test(cell)) stands = false;
          return;
        }
        ids.push((at.find((p) => p.doc === columnDoc.get(c)) ?? at[0]!).id);
      });
      const cited = [...new Set(ids)];
      if (stands && cited.length >= 1 && cited.length <= ACROSS_MAX) found.set(row.at, cited);
    }
    return found;
  };
  /** Whether a line is one that states something: no heading, no row, no passage shown whole, no code. */
  const statement = (l: string) => !!l.trim() && !/^\s*(?:#|\||\{\{|>|\$\$)/.test(l) && !BLOCK_LINE.test(l);
  const citesOf = (l: string | undefined) => [...(l ?? '').matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => m[1]!);
  const onlyCites = (l: string) => /^\s*(?:\[@[a-z0-9_]+\]\s*)+$/.test(l);
  const neighbour = (from: number, step: number) => {
    for (let k = from; k >= 0 && k < out.length; k += step) if (out[k]!.trim()) return k;
    return -1;
  };
  let code = false;
  for (let i = 0; i < out.length; ) {
    if (isTableRow(out[i]!) && i + 1 < out.length && isTableRule(out[i + 1]!)) {
      let end = i + 2;
      while (end < out.length && isTableRow(out[end]!)) end++;
      const rows = Array.from({ length: end - i - 2 }, (_, k) => i + 2 + k);
      const inTable = [...new Set(rows.flatMap((r) => citesOf(out[r])))];
      const after = neighbour(end, 1);
      const before = neighbour(i - 1, -1);
      const lineOf = (k: number) => (k >= 0 && !/^#/.test(out[k]!) && !isTableRow(out[k]!) ? citesOf(out[k]) : []);
      // The rows' own citation, the line of citations under the table, the sentence that introduces
      // it, or the sentence after it ("the rows are from [S1]"): whichever is there, in that order.
      const fallback =
        inTable.length === 1
          ? inTable
          : after >= 0 && onlyCites(out[after]!)
            ? citesOf(out[after])
            : lineOf(before).length
              ? lineOf(before)
              : lineOf(after);
      if (fallback.length) for (const r of rows) if (citesOf(out[r]).length === 0) out[r] = setCites(out[r]!, fallback);
      // A table cited nowhere near it, under a heading of its own: each row cites the passage of the
      // page that holds all its cells. The verifier dropped such rows for want of a citation number,
      // and a spreadsheet's page lost its whole table.
      for (const r of rows) {
        if (citesOf(out[r]).length) continue;
        const holder = holderOf(out[r]!) ?? unitRow(out[r]!, passages)?.id;
        if (holder) out[r] = setCites(out[r]!, [holder]);
      }
      // A table that sets sources side by side (a column or a row to each) has no passage that holds a whole
      // row: each cell is cited to the passage that states it.
      const across = acrossPassages(
        rows.filter((r) => citesOf(out[r]).length === 0).map((r) => ({ at: r, cells: cellsOf(out[r]!) })),
      );
      for (const [r, ids] of across) out[r] = setCites(out[r]!, ids);
      // Rows put in the page's words ("Hafenstraße 4, new rent (neue Miete)") or in its notation are held nowhere word
      // for word: they are the passage's that has all their figures.
      const left = rows.filter((r) => citesOf(out[r]).length === 0);
      const holds = left.length ? passageOf(left.map((r) => cellsOf(out[r]!).join(' | '))) : undefined;
      if (holds) for (const r of left) out[r] = setCites(out[r]!, [holds]);
      i = end;
      continue;
    }
    // A list under a cited lead-in, or among cited siblings.
    if (
      /^\s*(?:[-*+]|\d{1,2}[.)])\s+/.test(out[i]!) &&
      citesOf(out[i]).length === 0 &&
      out[i]!.replace(/[*_`\s-]/g, '').length >= 6
    ) {
      const prev = neighbour(i - 1, -1);
      const prevCites = prev >= 0 && !/^#/.test(out[prev]!) && !isTableRow(out[prev]!) ? citesOf(out[prev]) : [];
      if (prevCites.length && prevCites.length <= 2) out[i] = setCites(out[i]!, prevCites);
    }
    if (/^\s*(?:```|~~~)/.test(out[i]!)) code = !code;
    // Of a source of one passage there is nothing else a statement could rest on.
    if (
      passages.length === 1 &&
      !code &&
      statement(out[i]!) &&
      citesOf(out[i]).length === 0 &&
      !exempt(out[i]!, out[i + 1])
    )
      out[i] = setCites(out[i]!, [passages[0]!.id]);
    i++;
  }
  return out;
}

/**
 * A source embedded inside a sentence. The token is told to stand on a line of its own, where
 * the passage is shown whole; inside a sentence the writer meant either to show it after the
 * sentence or to name it ("{{원문:S1}}에 따른다"). So a token at the end of its line moves
 * under it, one that opens its line and stands apart from the words after it moves over them
 * (the line break left out: "{{원문:S1}} 운영본부장은 …"), and one with words after it
 * becomes the name of its passage, which the line then cites. Done to a draft, to what a
 * patch adds, and to a stored page as it is read (api/views.ts), so no token stands as text.
 */
export function placeEmbeds(lines: string[], labelOf: (id: string) => string | undefined): string[] {
  const token = /\{\{원문:([a-z0-9_]+)\}\}/g;
  return lines.flatMap((line) => {
    // Tokens opening the line, each apart from what follows: shown above it.
    const opening = /^\s*((?:\{\{원문:[a-z0-9_]+\}\}\s+)+)(?=\S)/.exec(line);
    if (opening && line.slice(opening[0].length).replace(token, '').replace(CITE, '').trim()) {
      const shown = [...opening[1]!.matchAll(token)].flatMap((m) => [m[0], '']);
      return [...shown, ...placeEmbeds([line.slice(opening[0].length)], labelOf)];
    }
    const ids = [...line.matchAll(token)].map((m) => m[1]!);
    if (
      ids.length === 0 ||
      line
        .replace(token, '')
        .replace(/^\s*[-*+]\s+/, '')
        .trim() === ''
    )
      return [line];
    const below: string[] = [];
    let text = line.replace(token, (whole, id: string, at: number) => {
      const rest = line
        .slice(at + whole.length)
        .replace(token, '')
        .replace(CITE, '')
        .trim();
      if (rest !== '') return labelOf(id) ?? '';
      below.push('', whole);
      return '';
    });
    for (const id of ids)
      if (!below.includes(`{{원문:${id}}}`) && !text.includes(`[@${id}]`))
        text = setCites(text, [...citedIds(text), id]);
    return [text.replace(/[ \t]{2,}/g, ' ').trimEnd(), ...below];
  });
}

/**
 * A passage shown whole is shown once on a page, where it is first shown: a second box of the same words tells the
 * reader nothing (a writer showed a roster's passage under two of its headings). Done to a built page and to a
 * stored page as it is read (api/views.ts).
 */
export function showOnce(lines: string[]): string[] {
  const shown = new Set<string>();
  return lines.filter((l) => {
    const id = /^\s*\{\{원문:([a-z0-9_]+)\}\}\s*$/.exec(l)?.[1];
    if (!id) return true;
    if (shown.has(id)) return false;
    shown.add(id);
    return true;
  });
}

/** The lines of a stored body as a writer may see them: no amendment marks, no struck lines. */
export const stripMarksKeepLines = (body: string): string[] =>
  body
    .split('\n')
    .filter((l) => !isTombstone(l))
    .map((l) => l.replace(MARK, ''));

/**
 * The page before, as the writer is shown it: without the lines whose passages are gone (it must not see retired text),
 * and without what only those lines filled. A table's column names over none of its rows, and a label over nothing, are a
 * form asking to be filled in: given a table read badly the first time, the writer kept its four wrong column names, put
 * the right marks under them, and left two more tables as empty as it found them. Nothing where no cited line is left.
 */
export function standingOf(body: string, held: (id: string) => boolean): string {
  const lines = stripMarksKeepLines(body).filter((l) => citedIds(l).every(held));
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    if (!isTableRow(lines[i]!)) {
      out.push(lines[i++]!);
      continue;
    }
    const from = i;
    while (i < lines.length && isTableRow(lines[i]!)) i++;
    const run = lines.slice(from, i);
    if (run.length > (run[1] !== undefined && isTableRule(run[1]) ? 2 : 1)) out.push(...run);
  }
  const written = out.map((l) => !!l.trim());
  const kept = out.filter((l, i) => {
    if (!isLabel(l)) return true;
    const next = written.indexOf(true, i + 1);
    return next >= 0 && !/^#/.test(out[next]!) && !isLabel(out[next]!);
  });
  return kept.some((l) => citedIds(l).length > 0) ? kept.join('\n') : '';
}

/**
 * Remove what says nothing: headings left without content, tables left without rows, and a
 * statement that already stands earlier in the page. The last is what keeps a page from growing
 * with every rewrite, when a line added to cover a source is added again beside a carried copy of itself.
 */
export function tidy(body: string): string {
  // A line that is nothing but citation marks (or an empty bullet) supported a line that is gone.
  let lines = mendTables(body.split('\n').filter((l) => !isHollow(l)))
    // A source number written out beside its own citation ("S3 [S3]") is the writer's working notation, not text.
    .map((l) => l.replace(/(^|[^A-Za-z0-9[])S\d+(?:\s*[,，]\s*S\d+)*\s*(?=\[@)/g, '$1'))
    // An embedded source stands by itself; as a list item it would be drawn inside a bullet.
    .map((l) => l.replace(/^\s*[-*+]\s+(\{\{원문:[^}]+\}\})\s*$/, '$1'))
    // A table row written as a list item ("- | 교통국 | 견인사업소 …") reads as the list item it is.
    .map((l) => {
      const row = /^(\s*[-*+]\s+)\|(.*)$/.exec(l);
      if (!row) return l;
      const cells = row[2]!
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      return `${row[1]}${cells[0] ?? ''}${cells.length > 1 ? `: ${cells.slice(1).join(', ')}` : ''}`;
    });
  const said = new Set<string>();
  lines = lines.filter((l) => {
    // Rows belong to their table and marked lines to their amendment; a short line is a label that may recur.
    if (isTableRow(l) || /^#{1,6}\s/.test(l) || marksOf(l).length > 0) return true;
    const statement = wordsOf(l);
    if (statement.length < REPEAT_MIN_CHARS) return true;
    if (said.has(statement)) return false;
    said.add(statement);
    return true;
  });
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < lines.length; i++) {
      const h = /^(#{2,6})\s/.exec(lines[i]!);
      if (h) {
        let j = i + 1;
        while (j < lines.length && !lines[j]!.trim()) j++;
        const next = j < lines.length ? /^(#{2,6})\s/.exec(lines[j]!) : null;
        if (j >= lines.length || (next && next[1]!.length <= h[1]!.length)) {
          lines.splice(i, 1);
          changed = true;
          break;
        }
      } else if (
        isTableRow(lines[i]!) &&
        i + 1 < lines.length &&
        isTableRule(lines[i + 1]!) &&
        !(i + 2 < lines.length && isTableRow(lines[i + 2]!))
      ) {
        lines.splice(i, 2);
        changed = true;
        break;
      }
    }
  }
  lines = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n');
  return lines.join('\n').trim();
}

/** Index of every body line that lies in a section carried over from the previous revision. */
export function linesOfHeadings(lines: string[], headings: Set<string>): Set<number> {
  const out = new Set<number>();
  let inside = false;
  lines.forEach((l, i) => {
    const m = /^##\s+(.*)$/.exec(l);
    if (m) inside = headings.has(m[1]!.trim());
    else if (inside) out.add(i);
  });
  return out;
}

/**
 * A line without those of its sentences that may not stand, or null when none is left. The other sentences of a
 * paragraph are as true as they were: an article on rent of four sentences went as a whole because the last one gave
 * a rate its source writes in characters. What the removed sentences cited stays with the paragraph where one citation
 * at its end stood for all of it. A row of a table is one statement.
 */
export function withoutSentences(line: string, may: (sentence: string) => boolean): string | null {
  if (/^\s*\|/.test(line)) return may(line) ? line : null;
  const lead = /^\s*(?:(?:[-*+]|\d{1,2}[.)])\s+)?/.exec(line)![0];
  const sentences = sentencesOf(line.slice(lead.length));
  const kept = sentences.filter(may);
  if (kept.length === sentences.length) return line;
  if (!kept.length) return null;
  const cited = new Set(citedIds(kept.join(' ')));
  // The last sentence kept is covered by the citations that closed the paragraph after it.
  const uncovered = !citedIds(kept.at(-1)!).length;
  const after = sentences.slice(sentences.lastIndexOf(kept.at(-1)!) + 1);
  const closing = uncovered ? citedIds(after.find((s) => citedIds(s).length) ?? '').filter((id) => !cited.has(id)) : [];
  return `${lead}${kept.join(' ')}${closing.map((id) => `[@${id}]`).join('')}`;
}

/** The words of a line or a lead: no citations, no amendment marks, no list marker, spacing evened out. */
export const wordsOf = (text: string) =>
  text
    .replace(MARK, '')
    .replace(CITE, '')
    .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether what was built says exactly what the standing revision says, from the same passages. */
export function sameText(
  prior: Pick<Prior, 'title' | 'summary' | 'body' | 'evidence_segment_ids'>,
  built: Pick<Built, 'title' | 'summary' | 'body' | 'ev'>,
): boolean {
  if (prior.body !== built.body || (prior.summary ?? '').trim() !== built.summary.trim() || prior.title !== built.title)
    return false;
  const before = new Set(prior.evidence_segment_ids ?? []);
  return before.size === built.ev.length && built.ev.every((e) => before.has(e.id));
}

/**
 * Whether what was built says, word for word and under the same names, what the standing revision
 * says, whatever passages it was read from. A pass that read more passages and moved no word has
 * nothing to show in the history: a revision noted "자료 2건 반영" over an unchanged text says
 * sources were taken in when none of them changed the page.
 */
export function sameWords(
  prior: Pick<Prior, 'title' | 'summary' | 'body' | 'meta'>,
  built: Pick<Built, 'title' | 'summary' | 'body' | 'aliases'>,
): boolean {
  if (prior.body !== built.body || (prior.summary ?? '').trim() !== built.summary.trim() || prior.title !== built.title)
    return false;
  const names = new Set(prior.meta?.aliases ?? []);
  return names.size === new Set(built.aliases).size && built.aliases.every((n) => names.has(n));
}
