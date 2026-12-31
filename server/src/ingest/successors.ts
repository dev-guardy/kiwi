/**
 * Where a passage went when its file was read again. Reading a file again (a reader that reads more, a
 * converter installed, a vision model back) cuts it into passages anew: a passage whose text is unchanged
 * keeps its id, but one whose text came out different (a running header no longer in it, a table set as
 * rows, a slide's text no longer run into the next, a slide read from its text instead of its picture) is
 * a new passage. The old one is then in no edition, and the pages that cite it would name it as it was read
 * before ("슬라이드 1"), on pages that no longer hold it. Its successor is the passage of the new reading that
 * holds most of its text; citations are shown there (passage_now(), migration 041), and the revisions keep
 * the ids they were written with.
 */
import { sql, type Tx } from '../db.ts';
import { figureWords, isFigureText } from '../segment/segmenter.ts';
import { fencesOf } from '../util/code.ts';
import { headRows, rowCells } from '../util/table.ts';
import { normForHash } from '../util/text.ts';

/**
 * Runs of eight letters or digits, line by line, a shorter line with a letter in it whole. Runs this long are rarely met twice by
 * chance, where shorter ones are everywhere ("2026", "tion", the figures every table shares). Lines moved,
 * spaces and table rules do not count.
 */
export function shingles(lines: string[], n = 8): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of lines) {
    const t = normForHash(line);
    // A line shorter than a run counts whole, unless it is only figures: an axis's "100" is on every chart.
    const runs =
      t.length <= n
        ? /\p{L}/u.test(t)
          ? [t]
          : []
        : Array.from({ length: t.length - n + 1 }, (_, i) => t.slice(i, i + n));
    for (const g of runs) out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** How much of what `a` counts `b` holds, from 0 to 1. */
export function heldIn(a: Map<string, number>, b: Map<string, number>): number {
  let all = 0;
  let held = 0;
  for (const [g, k] of a) {
    all += k;
    held += Math.min(k, b.get(g) ?? 0);
  }
  return all ? held / all : 0;
}

/** Lines that came to be the rows of one table before it says what they did not: one or two may stand in a frame. */
const ROWS_SET_OUT = 3;
/** Rows two readings of a table share for the two to be the same table. */
const ROWS_SHARED = 2;

/** The tables of a passage: the names of their columns, and their rows, each by its letters and figures. */
function tablesIn(text: string): Array<{ names: Set<string>; rows: string[] }> {
  const tables: string[][] = [];
  let open = false;
  for (const line of text.split('\n')) {
    const row = /^\s*\|.*\|\s*$/.test(line);
    if (row && !open) tables.push([]);
    open = row;
    if (row && !/^[\s|:–-]*$/.test(line)) tables.at(-1)!.push(line);
  }
  return tables.map((lines) => {
    const head = headRows(lines);
    return {
      names: new Set(
        lines
          .slice(0, head)
          .flatMap(rowCells)
          .filter((c) => /\p{L}/u.test(c))
          .map(normForHash),
      ),
      rows: lines.slice(head).map((l) => normForHash(rowCells(l).join(' '))),
    };
  });
}

/** How many lines of code a passage shows. */
const codeLines = (text: string): number => fencesOf(text.split('\n')).filter(Boolean).length;

/**
 * Whether a passage read again shows as code what stood in it as lines of text, or says of its rows what it did not, in the same words: lines of text that are the rows of
 * a table now, or rows under names of columns that the reading before did not give them ("처분 | 처분", and now "경고 |
 * 주의" under it). A page written from that reading told as well as it could which column a mark or a figure stood in, or
 * left it out; its words are found again whole, so nothing else would have it written again. Pure.
 */
export function setOutAnew(before: string, after: string): 'table_read' | 'code_read' | undefined {
  if (before === after) return undefined;
  if (!codeLines(before) && codeLines(after) >= ROWS_SET_OUT) return 'code_read';
  if (!after.includes('|')) return undefined;
  const had = tablesIn(before);
  const lines = normForHash(
    before
      .split('\n')
      .filter((l) => !/^\s*\|/.test(l))
      .join(' '),
  );
  const anew = tablesIn(after).some((t) => {
    if (t.rows.filter((row) => row.length > 1 && lines.includes(row)).length >= ROWS_SET_OUT) return true;
    const same = had.find((b) => b.rows.filter((row) => t.rows.includes(row)).length >= ROWS_SHARED);
    return !!same && [...t.names].some((name) => !same.names.has(name));
  });
  return anew ? 'table_read' : undefined;
}

/** The share of an old passage's text a passage of the new reading must hold to be its successor. */
export const HELD = 0.7;
/** Or this much, where no other passage holds a third as much: a passage read with lines that are no longer in it ("슬라이드 4"). */
export const HELD_ALONE = 0.5;
/** A picture is followed by the words printed in it, which are few: nearly all of them must be found. */
export const HELD_PICTURE = 0.8;
/** Fewer letters than this printed in a picture say too little to tell where it went. */
const PICTURE_LETTERS = 8;

export interface Passage {
  id: string;
  text: string;
  /** The pages it stood on, where known: a successor is looked for on them first. */
  page_start?: number | null;
  page_end?: number | null;
}

const overlaps = (a: Passage, b: Passage) =>
  a.page_start == null ||
  b.page_start == null ||
  (a.page_start <= (b.page_end ?? b.page_start) && b.page_start <= (a.page_end ?? a.page_start));

/**
 * For each old passage, the passage of the new reading holding most of its text, where one holds enough:
 * on the pages it stood on where those are known and hold one. A passage cut in two goes to the part holding
 * most of it, and cut evenly to neither, since what a page cited it for may stand in either part; passages
 * joined go to the passage they joined. A picture goes where the words printed in it are, as when a slide
 * once read from its picture is read from its text.
 */
export function successorsOf(
  old: Passage[],
  now: Passage[],
): Array<{ segment_id: string; successor_id: string; share: number }> {
  const grams = now.map((n) => ({ n, g: shingles(n.text.split('\n')) }));
  const out: Array<{ segment_id: string; successor_id: string; share: number }> = [];
  for (const o of old) {
    const picture = isFigureText(o.text);
    const said = picture ? figureWords(o.text) : o.text.split('\n');
    if (picture && normForHash(said.join('')).length < PICTURE_LETTERS) continue;
    const og = shingles(said);
    const best = (pool: typeof grams) => {
      const [first, second] = pool
        .map((c) => ({ id: c.n.id, share: heldIn(og, c.g) }))
        .sort((a, b) => b.share - a.share);
      if (!first) return undefined;
      const enough = picture
        ? first.share >= HELD_PICTURE
        : first.share >= HELD || (first.share >= HELD_ALONE && (second?.share ?? 0) * 3 <= first.share);
      return enough ? first : undefined;
    };
    const found = best(grams.filter((c) => overlaps(o, c.n))) ?? best(grams);
    if (found) out.push({ segment_id: o.id, successor_id: found.id, share: Math.round(found.share * 1000) / 1000 });
  }
  return out;
}

/**
 * Record the successors of the passages an edition's earlier readings made that its reading now has not,
 * matched against that reading. Run after each reading is linked (link-task.ts), with the pages the
 * reading before put them on, and by `cli successors` for readings made before successors were recorded.
 * Each is matched afresh, so a passage read again twice goes straight to the passage that holds it now.
 */
export async function recordSuccessors(
  tx: Tx,
  versionId: string,
  pagesBefore: Map<string, { page_start: number | null; page_end: number | null }> = new Map(),
): Promise<number> {
  const gone = await tx<Passage[]>`
    select s.id, s.text from segments s
    where s.created_version_id = ${versionId}
      and not exists (select 1 from version_segments vs where vs.segment_id = s.id)`;
  if (!gone.length) return 0;
  const now = await tx<Passage[]>`
    select s.id, s.text, vs.page_start, vs.page_end from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${versionId}`;
  const found = successorsOf(
    gone.map((g) => ({ ...g, ...pagesBefore.get(g.id) })),
    now,
  );
  await tx`delete from passage_successors where segment_id = any(${gone.map((g) => g.id)})`;
  for (const f of found) {
    await tx`insert into passage_successors (segment_id, successor_id, version_id, share) values (${f.segment_id}, ${f.successor_id}, ${versionId}, ${f.share})`;
  }
  return found.length;
}

/**
 * Where these passages stand now: each read again since its page was written, and so in no edition, under the passage
 * of the new reading that holds its text (passage_now(), migration 041). Only those that moved are returned. A page
 * written again from its last revision cites them so (compile/markup.ts, citingNow): its lines then rest on passages
 * the writer is shown, where they would otherwise lose their citations as if the source had dropped them.
 */
export async function passagesNow(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<{ id: string; now: string }[]>`
    select s.id, passage_now(s.id) as now from segments s where s.id = any(${ids as string[]})`;
  return new Map(rows.filter((r) => r.now !== r.id).map((r) => [r.id, r.now]));
}
