/**
 * Amending a published article when its sources change.
 *
 * A wiki page is not rewritten when a regulation is amended: the sentences that
 * rest on the amended clauses are changed, sentences about repealed clauses are
 * struck, sentences about new clauses are added, and everything else stays as it
 * was, to the letter. What changed, when and why is recorded beside the line, the
 * way a statute carries "<개정 2026. 2. 4.>".
 *
 * This file holds the parts that involve no model and no database: applying an
 * editor's line edits to the previous text, and working out which lines of the
 * result deserve a mark.
 */
import { isQuoteHeading } from '../content/index.ts';
import { fencesOf } from '../util/code.ts';
import { randomId } from '../util/ids.ts';
import { normName } from '../util/text.ts';
import { isTombstone, MARK, markIds, marksOf, numberHaystack, sentencesOf, setMark } from './markup.ts';
import { figures, occurs } from './numbers.ts';

export interface SourceChange {
  kind: 'modified' | 'added' | 'removed';
  /**
   * revision: the clause itself was amended, added or repealed.
   * new_source: the clause is not new, but it is new to this article (a document that
   * now mentions the concept, a clause moved under this topic).
   */
  why: 'revision' | 'new_source';
  document_id: string;
  version_id: string | null;
  /** Date and number of the edition that made the change. */
  date: string | null;
  rule_no: string | null;
  from?: { id: string; label: string; text: string };
  to?: { id: string; label: string; text: string };
  /**
   * The text is new to the page but not to the document: the file was read again and cut
   * differently, or a clause came under this topic. The page takes it in; nothing is marked.
   */
  quiet?: boolean;
}

/** What a mark in the body points to. Stored with the revision. */
export interface Amendment {
  id: string;
  kind: 'modified' | 'added' | 'removed';
  why: 'revision' | 'new_source';
  document_id: string;
  version_id: string | null;
  date: string | null;
  rule_no: string | null;
  /** The clause that changed. */
  label: string;
  /** The line as it read before, for 'modified' and 'removed'. */
  before?: string;
}

export interface Edit {
  action: string;
  line?: number | undefined;
  after?: number | undefined;
  text?: string | undefined;
}

const CITE = /\[@([a-z0-9_]+)\]/g;
const citesOf = (line: string) => [...line.matchAll(CITE)].map((m) => m[1]!);
const isHeading = (l: string) => /^#{1,6}\s/.test(l.trim());
export const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isListItem = (l: string) => /^\s*(?:[-*+]|\d{1,2}[.)])\s+/.test(l);

/**
 * The cells of a line written as a table row, closed or not; null when it is not one.
 * Citations and marks left outside the last bar belong to the last cell.
 */
export function rowCells(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith('|') || (t.match(/\|/g)?.length ?? 0) < 2) return null;
  const cut = t.lastIndexOf('|');
  const cells = t
    .slice(1, cut)
    .split('|')
    .map((c) => c.trim());
  const tail = t.slice(cut + 1).trim();
  if (tail) {
    if (/^(?:\[@[a-z0-9_]+\]|\{\{[^}]+\}\}|\s)+$/.test(tail))
      cells[cells.length - 1] = `${cells[cells.length - 1]}${tail}`;
    else cells.push(tail);
  }
  return cells;
}
export const isRuleRow = (cells: string[] | null): boolean =>
  !!cells && cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));

/** A row that, its citations aside, holds nothing but blanks and dashes: the tail of a row whose words are gone. */
const saysNothing = (cells: string[] | null): boolean =>
  !!cells && !isRuleRow(cells) && cells.every((c) => /^[\s\-–—]*$/.test(c.replace(CITE, '')));

/** A row with its citations behind it ("| Haul in | h |[@seg_a]"): no row, as it stands, to anything that reads a table. */
const CITED_BEHIND = /^(\s*\|.*\S)\s*\|\s*((?:\[@[a-z0-9_]+\]\s*)+)$/;

/**
 * Tables as a renderer needs them: every row closed and as wide as its header, with the
 * rule under the header that makes it one. Rows that have no header to stand under read as
 * a list; a header without a rule or a row is taken out, and one with its rule keeps its place until it is given its rows
 * or goes (compile/whole.ts). A last row broken off mid-cell
 * with no source says nothing that can be kept, nor does a piece of a row left with a dash and
 * a citation; a table whose header was lost before its rule is given an empty one, which the
 * reader does not see (styles.css), so that its rows stay a table. Lines that are already right
 * are not touched.
 */
export function mendTables(written: string[]): string[] {
  const lines = written.map((l) =>
    l.replace(CITED_BEHIND, (_, row: string, marks: string) => `${row} ${marks.replace(/\s+/g, '')} |`),
  );
  const out: string[] = [];
  const code = fencesOf(lines);
  const row = (i: number) => i < lines.length && !code[i] && lines[i]!.trim().startsWith('|');
  for (let i = 0; i < lines.length; ) {
    if (!row(i)) {
      out.push(lines[i++]!);
      continue;
    }
    let run: string[] = [];
    while (row(i)) run.push(lines[i++]!);
    if (run.length > 1 && !isTableRow(run[run.length - 1]!) && citesOf(run[run.length - 1]!).length === 0) run.pop();
    run = run.filter((l) => !saysNothing(rowCells(l)));
    if (run.length === 0) continue;
    const first = rowCells(run[0]!);
    const widths = run.slice(1).map((l) => (isTableRow(l) ? rowCells(l)?.length : undefined));
    if (isRuleRow(first) && widths.length > 0 && widths.every((w) => w === first!.length) && first!.length >= 2)
      run.unshift(`|${Array.from({ length: first!.length }, () => '  ').join('|')}|`);
    const rows = run.map((l) => rowCells(l) ?? [l.trim().replace(/^\|\s*/, '')]);
    if (rows.length === 2 && isRuleRow(rows[1]!)) out.push(...run);
    else if (rows.length >= 3 && isRuleRow(rows[1]!) && !isRuleRow(rows[0]!)) {
      const n = rows[0]!.length;
      rows.forEach((r, k) => {
        if (isTableRow(run[k]!) && r.length === n) out.push(run[k]!);
        else if (k === 1) out.push(`|${Array.from({ length: n }, () => '---').join('|')}|`);
        else
          out.push(
            `| ${[...r.slice(0, n - 1), r.slice(n - 1).join(' '), ...Array.from({ length: Math.max(0, n - r.length) }, () => '')].slice(0, n).join(' | ')} |`,
          );
      });
    } else if (
      rows.length >= 2 &&
      rows[0]!.length >= 2 &&
      citesOf(run[0]!).length === 0 &&
      rows.every((r, k) => isTableRow(run[k]!) && !isRuleRow(r) && r.length === rows[0]!.length)
    ) {
      // Rows as wide as each other under a row that cites nothing: a table written without the rule under its header.
      out.push(run[0]!, `|${Array.from({ length: rows[0]!.length }, () => '---').join('|')}|`, ...run.slice(1));
    } else {
      // A header whose rows are gone names columns and states nothing.
      if (rows.length === 1 && citesOf(run[0]!).length === 0) continue;
      for (const r of rows) {
        const cells = isRuleRow(r) ? [] : r.filter(Boolean);
        if (cells.length) out.push(`- ${cells[0]}${cells.length > 1 ? `: ${cells.slice(1).join(', ')}` : ''}`);
      }
    }
  }
  return out;
}
const listMarker = (l: string) => /^(\s*(?:[-*+]|\d{1,2}[.)])\s+)/.exec(l)?.[1] ?? '';

/** A line reduced to its words: no citations, marks, list marker or spacing. */
export const wording = (line: string) =>
  normName(
    line
      .replace(CITE, '')
      .replace(MARK, '')
      .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, ''),
  );

/**
 * How much of what a line says can be found in a source text: the share of its word
 * bigrams (and whole numbers) that occur there, 0 to 1. Spacing in the source is
 * ignored, so "기록물 관리 책임자" supports "기록물관리책임자".
 *
 * This is not a judgment of truth. It answers one narrow question well: of two texts,
 * the clause as it was and the clause as it is, which one does this line come from?
 */
export function support(line: string, source: string): number {
  const hay = source.replace(/[^\p{L}\p{N}]+/gu, '');
  const words = line
    .replace(CITE, ' ')
    .replace(MARK, ' ')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let total = 0;
  let found = 0;
  for (const w of words) {
    if (/^\d+$/.test(w)) {
      // A number is right or wrong as a whole, and matters more than a syllable pair.
      total += 2;
      if (new RegExp(`(?<!\\d)${w}(?!\\d)`).test(hay)) found += 2;
      continue;
    }
    for (let i = 0; i < w.length - 1; i++) {
      total++;
      if (hay.includes(w.slice(i, i + 2))) found++;
    }
  }
  return total === 0 ? 1 : found / total;
}

/**
 * A line that was written from the clause as it was and finds little in the clause as
 * it is: what it says was taken out by the amendment.
 */
export function lostSupport(line: string, was: string, now: string): boolean {
  const before = support(line, was);
  const after = support(line, now);
  return after < 0.5 && before - after >= 0.3;
}

/**
 * The figures of a line that an amendment took out: stated by the clause as it was, and by
 * nothing the line cites as it is now. However much of the line's wording the new text still
 * holds, a line stating one says what its sources no longer say ("50분" of a clause that now
 * reads "35분"), and is not to be kept with its citation moved to the new text.
 */
export function figuresTakenOut(line: string, was: string, now: string): string[] {
  const before = numberHaystack([was]);
  const after = numberHaystack([now]);
  return figures(line).filter((n) => occurs(n, before) && !occurs(n, after));
}

/**
 * What of an amended page's lead still holds, when the editor gave no new one: the sentences
 * whose clauses still say them, cited as the clauses are now. A sentence is dropped when it
 * rests only on amended or repealed clauses and reads like what they no longer say, or when it
 * states a figure an amended clause it cites no longer states (figuresTakenOut): its citation is
 * not moved to a text that says otherwise. The body says what became of it (applyEdits), and
 * the page's lead is found again from there. `textOf` as for applyEdits.
 */
export function keptLead(lead: string, changes: SourceChange[], textOf: (id: string) => string | undefined): string {
  const amended = new Map(
    changes
      .filter((c) => c.from)
      .map((c) => [
        c.from!.id,
        {
          was: c.from!.text,
          now: c.kind === 'modified' ? (c.to?.text ?? '') : '',
          to: c.kind === 'modified' ? c.to?.id : undefined,
        },
      ]),
  );
  return sentencesOf(lead)
    .filter((sentence) => {
      const ids = [...new Set(citesOf(sentence))];
      const touched = ids.filter((id) => amended.has(id));
      if (touched.length === 0) return true;
      const was = touched.map((id) => amended.get(id)!.was).join('\n');
      const now = touched.map((id) => amended.get(id)!.now).join('\n');
      if (touched.length === ids.length && (!now.trim() || lostSupport(sentence, was, now))) return false;
      const others = ids.filter((id) => !amended.has(id)).map(textOf);
      return !(
        now.trim() &&
        others.every((t) => t !== undefined) &&
        figuresTakenOut(sentence, was, [now, ...others].join('\n')).length > 0
      );
    })
    .join(' ')
    .replace(CITE, (m, id: string) => (amended.has(id) ? (amended.get(id)!.to ? `[@${amended.get(id)!.to}]` : '') : m));
}

const amendmentOf = (c: SourceChange, kind: Amendment['kind'], before?: string): Amendment => ({
  id: randomId('am'),
  kind,
  why: c.why,
  document_id: c.document_id,
  version_id: c.version_id,
  date: c.date,
  rule_no: c.rule_no,
  label: (c.to ?? c.from)?.label ?? '',
  ...(before ? { before } : {}),
});

/**
 * Show the figures an article draws on. A figure that is cited but not shown is put
 * after the block of text that first cites it: a reader told what a picture says
 * should be given the picture.
 */
export function embedFigures(lines: string[], figureIds: Set<string>, limit = 8): string[] {
  const shown = new Set(lines.flatMap((l) => [...l.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => m[1]!)));
  const out = [...lines];
  let added = 0;
  for (const id of figureIds) {
    if (shown.has(id) || added >= limit) continue;
    const at = out.findIndex((l) => l.includes(`[@${id}]`) && !isTombstone(l));
    if (at === -1) continue;
    // To the end of the paragraph, list or table the citing line is part of.
    let end = at;
    while (
      end + 1 < out.length &&
      out[end + 1]!.trim() &&
      !isHeading(out[end + 1]!) &&
      (isListItem(out[end + 1]!) || isTableRow(out[end + 1]!)) &&
      (isListItem(out[at]!) || isTableRow(out[at]!))
    )
      end++;
    // Figures that follow the same block keep the order the document has them in.
    while (out[end + 1] === '' && /^\{\{원문:[a-z0-9_]+\}\}$/.test(out[end + 2] ?? '')) end += 2;
    out.splice(end + 1, 0, '', `{{원문:${id}}}`, ...(out[end + 1]?.trim() ? [''] : []));
    shown.add(id);
    added++;
  }
  return out;
}

/** Sections appended by the pipeline to quote sources verbatim; they are rebuilt on every pass. */
export function withoutQuoteSection(body: string): string {
  const lines = body.split('\n');
  const at = lines.findIndex(isQuoteHeading);
  return (at < 0 ? lines : lines.slice(0, at)).join('\n').trimEnd();
}

export interface Applied {
  lines: string[];
  /** Wording of a rewritten line → the line it replaced. */
  hints: Map<string, string>;
  /** Amendments created here: the tombstones. */
  amendments: Amendment[];
  /**
   * `unsupported`: lines taken out here, not by the editor, because the amended clause no longer says them;
   * `outdated` of them for a figure the amendment took out, `shown` the amended clauses shown in their place.
   */
  stats: {
    replaced: number;
    kept: number;
    deleted: number;
    inserted: number;
    ignored: number;
    unsupported: number;
    locked?: number;
    outdated?: number;
    shown?: number;
  };
}

/**
 * Apply an editor's edits to the previous body.
 *
 * The editor is trusted with little. A line that cites only unchanged sources cannot
 * be edited. A line that cites an amended clause and gets no usable edit keeps its
 * words and is pointed at the amended clause; the verifier then checks it against the
 * new text. A line left with no source is struck, and so is a line whose words came
 * from a part of the clause that the amendment took out: neither the editor nor the
 * verifier is relied on to notice a paragraph that is no longer there. Nor a changed
 * figure, which the editor is asked to state as it now is, with the earlier value and the
 * date of the change beside it ("35분(2026-09-01 개정 전에는 50분)"): a line the editor left
 * stating a value the clause no longer states is taken out, not struck through, and the
 * clause as it now reads is shown in its place in its own words, so that what the line
 * spoke of is still on the page, as the edition in force says it.
 *
 * `resolve` turns the editor's text into stored form ([S3] → [@seg]) and returns ''
 * when nothing usable is left. `textOf` gives the text of a cited passage that did not
 * change: a figure found there is not one the amendment took out.
 *
 * `locked` names the lines a person wrote. Those keep their words whatever the editor
 * proposes and whatever became of their sources: a citation follows its clause to the
 * amended text, a citation of a repealed clause goes, the line stays.
 */
export function applyEdits(
  prior: string[],
  edits: Edit[],
  changes: SourceChange[],
  resolve: (text: string) => string,
  tombstonesToDrop: Set<string>,
  locked: (line: string) => boolean = () => false,
  textOf: (id: string) => string | undefined = () => undefined,
): Applied {
  const modified = new Map(changes.filter((c) => c.kind === 'modified' && c.from && c.to).map((c) => [c.from!.id, c]));
  const removed = new Map(changes.filter((c) => c.kind === 'removed' && c.from).map((c) => [c.from!.id, c]));
  const byLine = new Map<number, Edit>();
  const inserts = new Map<number, string[]>();
  for (const e of edits) {
    if (e.action === 'insert') {
      const after = Math.max(0, Math.min(prior.length, Math.round(e.after ?? e.line ?? prior.length)));
      if (e.text?.trim()) inserts.set(after, [...(inserts.get(after) ?? []), e.text]);
    } else if (typeof e.line === 'number' && !byLine.has(e.line)) byLine.set(e.line, e);
  }

  const out: string[] = [];
  const hints = new Map<string, string>();
  const amendments: Amendment[] = [];
  const stats: Applied['stats'] = { replaced: 0, kept: 0, deleted: 0, inserted: 0, ignored: 0, unsupported: 0 };
  const repoint = (line: string) =>
    line.replace(CITE, (m, id: string) =>
      modified.has(id) ? `[@${modified.get(id)!.to!.id}]` : removed.has(id) ? '' : m,
    );

  const insertAfter = (n: number) => {
    for (const text of inserts.get(n) ?? []) {
      let added = resolve(text)
        .split('\n')
        .map((l) => l.trimEnd());
      while (added.length && !added[0]!.trim()) added.shift();
      while (added.length && !added[added.length - 1]!.trim()) added.pop();
      if (added.length === 0) continue;
      // A table is one block: a line set down inside it has to be a row of it, or wait until it ends.
      const anchor = n > 0 ? prior[n - 1] : undefined;
      const next = prior[n];
      const columns = anchor && isTableRow(anchor) ? (rowCells(anchor)?.length ?? 0) : 0;
      const rows = added.map(rowCells);
      const allRows = rows.every((r) => r !== null);
      let joined = false;
      if (columns > 0) {
        if (next && isTableRow(next) && isRuleRow(rowCells(next))) {
          inserts.set(n + 1, [...(inserts.get(n + 1) ?? []), text]); // between a header and its rule: after the rule
          continue;
        }
        joined = allRows && rows.every((r) => isRuleRow(r) || r!.length === columns);
        if (joined) added = rows.filter((r) => !isRuleRow(r)).map((r) => `| ${r!.join(' | ')} |`);
        else if (next && isTableRow(next)) {
          let end = n;
          while (end < prior.length && isTableRow(prior[end]!)) end++;
          inserts.set(end, [...(inserts.get(end) ?? []), text]);
          continue;
        }
      }
      if (allRows && !joined) {
        // Rows that bring their own header are a table; rows without one read as a list.
        const whole = rows.length >= 3 && isRuleRow(rows[1]!) && rows.every((r) => r!.length === rows[0]!.length);
        added = whole
          ? rows.map((r) => `| ${r!.join(' | ')} |`)
          : rows
              .filter((r) => !isRuleRow(r))
              .map(
                (r) =>
                  `- ${r![0]}${r!.length > 1 && r!.slice(1).some(Boolean) ? `: ${r!.slice(1).filter(Boolean).join(', ')}` : ''}`,
              );
      }
      if (added.length === 0) continue;
      // A paragraph or heading set against its neighbours would merge with them.
      const block = (l: string | undefined) => !!l && (isListItem(l) || isTableRow(l));
      const same = (a: string | undefined, b: string | undefined) =>
        block(a) && block(b) && isTableRow(a!) === isTableRow(b!);
      if (out.length && out[out.length - 1]!.trim() && !same(out[out.length - 1], added[0])) out.push('');
      out.push(...added);
      if (next?.trim() && !same(next, added[added.length - 1])) out.push('');
      stats.inserted += added.filter((l) => l.trim() && !isHeading(l)).length;
    }
  };

  const strike = (line: string, c: SourceChange) => {
    stats.deleted++;
    // A struck row would break its table in two; a row simply goes.
    if (isTableRow(line)) return;
    const a = amendmentOf(c, 'removed', line.replace(MARK, '').trim());
    amendments.push(a);
    out.push(`${listMarker(line)}{{삭제:${a.id}}}`);
  };

  // Amended clauses shown in their own words where a line was taken out for a figure they no longer
  // state: once each, and after a table rather than inside it.
  const inPlace = new Set(
    prior.flatMap((l) =>
      [...l.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => modified.get(m[1]!)?.to?.id ?? m[1]!),
    ),
  );
  let owed: string[] = [];
  const show = () => {
    for (const id of owed) {
      out.push('', `{{원문:${id}}}`, '');
      stats.shown = (stats.shown ?? 0) + 1;
    }
    owed = [];
  };

  insertAfter(0);
  prior.forEach((line, i) => {
    const n = i + 1;
    const edit = byLine.get(n);
    if (owed.length && !isTableRow(line)) show();
    if (isTombstone(line)) {
      // The edition that struck this line has itself been superseded.
      const id = [...line.matchAll(MARK)][0]?.[2];
      if (!id || !tombstonesToDrop.has(id)) out.push(line);
      insertAfter(n);
      return;
    }
    // A source shown in place (a quoted clause, a figure) follows its source: gone with it, or pointed at what replaced it.
    const shown = /^\s*\{\{원문:([a-z0-9_]+)\}\}\s*$/.exec(line)?.[1];
    if (shown) {
      if (modified.has(shown)) out.push(`{{원문:${modified.get(shown)!.to!.id}}}`);
      else if (!removed.has(shown)) out.push(line);
      insertAfter(n);
      return;
    }
    if (line.trim() && locked(line)) {
      if (edit) stats.ignored++;
      out.push(repoint(line));
      stats.locked = (stats.locked ?? 0) + 1;
      insertAfter(n);
      return;
    }
    const cited = citesOf(line);
    const touched = cited.filter((id) => modified.has(id) || removed.has(id));
    const first = touched.map((id) => modified.get(id) ?? removed.get(id)!)[0];
    const editable = touched.length > 0 || (cited.length === 0 && line.trim() !== '');

    if (edit && !editable) stats.ignored++;
    if (edit?.action === 'replace' && editable) {
      const text =
        resolve(edit.text ?? '')
          .split('\n')
          .find((l) => l.trim()) ?? '';
      const ok =
        !!text.trim() && isHeading(text) === isHeading(line) && (touched.length === 0 || citesOf(text).length > 0);
      if (ok) {
        const marker = listMarker(line);
        const next = marker && !isListItem(text) ? marker + text.trim() : text;
        if (wording(next) !== wording(line)) hints.set(wording(next), line.replace(MARK, '').trim());
        out.push(next);
        stats.replaced++;
        insertAfter(n);
        return;
      }
    }
    if (touched.length === 0) {
      out.push(line);
      insertAfter(n);
      return;
    }
    if (edit?.action === 'delete') {
      strike(line, first!);
      insertAfter(n);
      return;
    }
    const was = touched.map((id) => (modified.get(id) ?? removed.get(id))!.from!.text).join('\n');
    const now = touched.flatMap((id) => (modified.has(id) ? [modified.get(id)!.to!.text] : [])).join('\n');
    // Every source of this line changed, and the line reads like what was removed, not like what remains.
    if (touched.length === cited.length && now && lostSupport(line, was, now)) {
      stats.unsupported++;
      strike(line, first!);
      insertAfter(n);
      return;
    }
    // A figure the amended clause stated and states no longer. (When a passage the line also cites
    // cannot be read here, the figure may be that passage's: the line is left to the verifier.)
    const others = cited.filter((id) => !touched.includes(id)).map(textOf);
    if (
      now &&
      others.every((t) => t !== undefined) &&
      figuresTakenOut(line, was, [now, ...others].join('\n')).length > 0
    ) {
      // Not struck: a value that no longer holds is not shown as one. The clause speaks for itself.
      stats.unsupported++;
      stats.outdated = (stats.outdated ?? 0) + 1;
      for (const id of touched) {
        const to = modified.get(id)?.to?.id;
        if (to && !inPlace.has(to)) {
          inPlace.add(to);
          owed.push(to);
        }
      }
      if (!isTableRow(line)) show();
      insertAfter(n);
      return;
    }
    // Keep the words; cite what the sources are now.
    const repointed = repoint(line);
    if (citesOf(repointed).length === 0) strike(line, first!);
    else {
      out.push(repointed);
      stats.kept++;
    }
    insertAfter(n);
  });
  show();
  return { lines: out, hints, amendments, stats };
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) out.set(s.slice(i, i + 2), (out.get(s.slice(i, i + 2)) ?? 0) + 1);
  return out;
}

/** Dice similarity of two wordings, 0 to 1. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const x = bigrams(a);
  const y = bigrams(b);
  let shared = 0;
  let total = 0;
  for (const [g, n] of x) {
    shared += Math.min(n, y.get(g) ?? 0);
    total += n;
  }
  for (const n of y.values()) total += n;
  return total ? (2 * shared) / total : 0;
}

/**
 * Mark the lines of the new body that differ from the previous one because a source
 * changed. A line that reads as before carries no new mark, whatever it cites now:
 * a clause can be amended in a part the line does not speak of.
 *
 * `hints` gives the earlier wording where the editor replaced a line. Lines that
 * arrived another way (a verifier's correction, a line added for coverage, a full
 * rewrite) are matched to the nearest earlier line that cited the amended clause.
 */
export function markAmendments(
  prior: string[],
  lines: string[],
  changes: SourceChange[],
  hints: Map<string, string>,
): { lines: string[]; amendments: Amendment[] } {
  const byTo = new Map(changes.filter((c) => c.to && c.kind !== 'removed').map((c) => [c.to!.id, c]));
  if (byTo.size === 0) return { lines, amendments: [] };
  const priorWordings = new Set(prior.map(wording));
  const nowWordings = new Set(lines.map(wording));
  // Earlier lines that are gone, by the clause they cited: candidates for "this is what it said before".
  const vanished = new Map<string, string[]>();
  for (const p of prior) {
    if (!p.trim() || isHeading(p) || isTombstone(p) || nowWordings.has(wording(p))) continue;
    for (const id of citesOf(p)) vanished.set(id, [...(vanished.get(id) ?? []), p]);
  }
  const used = new Set<string>();
  const amendments: Amendment[] = [];
  const out = lines.map((line) => {
    if (
      !line.trim() ||
      isHeading(line) ||
      isTombstone(line) ||
      /^\s*\{\{원문:/.test(line) ||
      /^\s*\|?\s*:?-{2,}/.test(line)
    )
      return line;
    const w = wording(line);
    if (w.length < 4 || priorWordings.has(w)) return line;
    const cs = citesOf(line)
      .map((id) => byTo.get(id))
      .filter((c): c is SourceChange => !!c);
    const change = cs.find((c) => c.kind === 'modified') ?? cs.find((c) => !c.quiet);
    if (!change) return line;
    let before: string | undefined;
    if (change.kind === 'modified') {
      before = hints.get(w);
      if (!before) {
        const best = (vanished.get(change.from!.id) ?? [])
          .filter((p) => !used.has(p))
          .map((p) => ({ p, sim: similarity(wording(p), w) }))
          .sort((a, b) => b.sim - a.sim)[0];
        if (best && best.sim >= 0.3) before = best.p.replace(MARK, '').trim();
      }
      if (before) used.add(before);
    }
    const a = amendmentOf(change, change.kind === 'modified' ? 'modified' : 'added', before);
    amendments.push(a);
    return setMark(line, `{{${a.kind === 'modified' ? '개정' : '신설'}:${a.id}}}`);
  });
  return { lines: out, amendments };
}

const headingKey = (l: string) =>
  normName(
    l
      .replace(/^\s*#+\s*/, '')
      .replace(CITE, '')
      .replace(MARK, ''),
  );
const headingLevel = (l: string) => /^\s*(#+)/.exec(l)?.[1]?.length ?? 0;

/** A line with no words of its own: a bullet, citations, nothing else. */
export const isHollow = (l: string) =>
  !!l.trim() && /^\s*(?:(?:[-*+]|\d{1,2}[.)])\s*)?(?:\[@[a-z0-9_]+\]\s*)*$/.test(l);

/** The text without its amendment trail: no marks, no struck-out lines, and nothing left hollow by taking them out. */
export function withoutMarks(lines: string[]): string[] {
  return lines
    .filter((l) => !isTombstone(l))
    .map((l) => l.replace(MARK, ''))
    .filter((l) => !isHollow(l));
}

/**
 * Carry the amendment trail of the previous revision over to a body written anew.
 *
 * A page is written afresh when the writer itself changes (a new model, new instructions)
 * though no source has. Its readers should not lose, on that day, the record of what the
 * last amendment changed. A mark moves to the new line that cites the same clause and
 * says most nearly the same thing; a struck line returns to the section it was struck
 * from. A mark that finds no such line is dropped: better no mark than one on the wrong line.
 */
export function carryMarks(
  prior: string[],
  lines: string[],
  keepTombstone: (id: string) => boolean = () => true,
): string[] {
  const out = [...lines];
  const taken = new Set<number>();
  for (const p of prior) {
    if (isTombstone(p)) continue;
    const mark = marksOf(p)[0];
    const cites = new Set(citesOf(p));
    if (!mark || cites.size === 0) continue;
    const w = wording(p);
    let best = -1;
    let bestSim = 0.3;
    out.forEach((l, i) => {
      if (
        taken.has(i) ||
        !l.trim() ||
        isHeading(l) ||
        isTombstone(l) ||
        /^\s*\{\{원문:/.test(l) ||
        /^\s*\|?\s*:?-{2,}/.test(l) ||
        marksOf(l).length
      )
        return;
      if (!citesOf(l).some((c) => cites.has(c))) return;
      const sim = similarity(wording(l), w);
      if (sim > bestSim) {
        best = i;
        bestSim = sim;
      }
    });
    if (best >= 0) {
      out[best] = setMark(out[best]!, mark);
      taken.add(best);
    }
  }

  let heading = '';
  const stones: Array<{ heading: string; line: string }> = [];
  for (const p of prior) {
    if (isHeading(p)) heading = p;
    else if (isTombstone(p) && markIds(p).every(keepTombstone)) stones.push({ heading, line: p.trimEnd() });
  }
  for (const s of stones) {
    if (out.some((l) => l.trim() === s.line.trim())) continue;
    const at = s.heading ? out.findIndex((l) => isHeading(l) && headingKey(l) === headingKey(s.heading)) : -1;
    // The end of that section; with no such section any more, the end of the text the writer wrote.
    let end = out.length;
    if (at >= 0) {
      end = at + 1;
      while (end < out.length && !(isHeading(out[end]!) && headingLevel(out[end]!) <= headingLevel(out[at]!))) end++;
    } else {
      const quote = out.findIndex(isQuoteHeading);
      if (quote >= 0) end = quote;
    }
    while (end > 0 && !out[end - 1]!.trim()) end--;
    const before = out[end - 1];
    const joins = !!before && isListItem(before) && isListItem(s.line);
    out.splice(end, 0, ...(before?.trim() && !joins ? [''] : []), s.line, ...(out[end]?.trim() ? [''] : []));
  }
  return out;
}
