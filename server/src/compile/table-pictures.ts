/**
 * Pictures put back in the tables a page copied (parse/cell-pictures.ts).
 *
 * A passage keeps the picture that stood in a cell of its table as a token: a column of portraits beside
 * names, a flag beside a country, a product beside its price. No model is shown the tokens (llm/client.ts):
 * a model reads their digits as figures, drops the column, or writes the token out as a sentence. So a page's
 * table is written without them, as a person retyping the table would write it, and its pictures are given
 * back when the page is read. Each row of the page's table that was copied from a row of a cited passage with
 * a picture gets that picture: in the column the page keeps for it, or in a column put back where the passage
 * had it. The page's words are not touched.
 *
 * Rows are matched by their words, only against the passages the table cites, each passage row to one page
 * row at most; a page row that two passage rows match equally well gets no picture. Pure, and applying it to a
 * page that has its pictures changes nothing.
 */
import { picturesIn, withoutPictures } from '../parse/cell-pictures.ts';
import { citedIds } from './markup.ts';
import { isTableRow, isTableRule } from './write/lines.ts';

/** A row of a passage's table with pictures: the words it is known by, and where its pictures stand (none in some rows). */
interface PictureRow {
  /** The row's cells as words compared (pictureless, flattened), those long enough to tell rows apart. */
  words: string[];
  /** Each cell with pictures: its column, its tokens, and the words beside them in the cell. */
  cells: Array<{ col: number; tokens: string[]; words: string }>;
  /** The head of its table, cell by cell, as written ('' where the table has none). */
  head: string[];
  /** The pictures, by digits: which row this is ('' for a row without one). */
  key: string;
}

const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

/** A cell's words as compared: no pictures, citations, footnote numbers, spacing or punctuation. */
const flat = (cell: string): string =>
  withoutPictures(cell)
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\[\d{1,3}\]/g, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s,.·*_`'"()[\]]/g, '');

const token = (digits: string) => `{{그림:${digits}}}`;

/**
 * The rows of a passage's tables that hold pictures, every row of them: a page row is matched against the rows
 * without a picture too, so that a row a post held with another runs on in ("겸 통합방위본부장") is that row, and not
 * the row above it with the photograph.
 */
export function pictureRows(text: string): PictureRow[] {
  const out: PictureRow[] = [];
  let table: PictureRow[] = [];
  let head: string[] | undefined;
  const close = () => {
    if (table.some((r) => r.cells.length)) out.push(...table);
    table = [];
    head = undefined;
  };
  for (const line of text.split('\n')) {
    if (!isTableRow(line)) {
      close();
      continue;
    }
    if (isTableRule(line)) continue;
    const cells = cellsOf(line);
    const pictured = picturesIn(line).length > 0;
    // The first row of a table is its head, unless it holds a picture: then the table has no head that can be told.
    if (!head) {
      head = pictured ? cells.map(() => '') : cells;
      if (!pictured) continue;
    }
    const at = cells.flatMap((c, col) => {
      const digits = picturesIn(c);
      return digits.length ? [{ col, tokens: digits.map(token), words: withoutPictures(c).trim() }] : [];
    });
    table.push({
      words: [...new Set(cells.map(flat).filter((w) => w.length >= 2))],
      cells: at,
      head,
      key: at.flatMap((c) => c.tokens).join(' '),
    });
  }
  close();
  return out;
}

interface Match {
  /** The passage row's words the page row says. */
  found: number;
  /** Their length: how much of the passage row it says. */
  score: number;
  /** Every word of the passage row, as a row of more than one word, or a one-word row's word as a cell of its own. */
  full: boolean;
}

/** How a page's row (its cells flattened) says a passage's row. */
function matchOf(row: PictureRow, cells: string[]): Match {
  // A page cell says a passage cell when it holds it ("합동참모의장 겸 통합방위본부장" holds "합동참모의장"), or is most
  // of it (a footnote or a rank left out); a short word inside a long cell ("대장") says nothing of which row it is.
  const found = row.words.filter((w) =>
    cells.some((c) => c.length >= 2 && (c.includes(w) || (w.includes(c) && c.length * 2 >= w.length))),
  );
  const full =
    found.length > 0 &&
    found.length === row.words.length &&
    (row.words.length >= 2 || cells.some((c) => c === row.words[0]));
  return { found: found.length, score: found.reduce((n, w) => n + w.length, 0), full };
}

/**
 * The page's body with the pictures of the passages its tables cite put back in its tables' rows.
 * `passages` are the cited passages with their text as it is now (api/views.ts, segmentsByIds).
 */
export function placeCellPictures(body: string, passages: ReadonlyArray<{ id: string; text: string }>): string {
  const rowsOf = new Map<string, PictureRow[]>();
  for (const p of passages) {
    if (!picturesIn(p.text).length) continue;
    const rows = pictureRows(p.text);
    if (rows.length) rowsOf.set(p.id, rows);
  }
  if (rowsOf.size === 0) return body;
  const lines = body.split('\n');
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!isTableRow(lines[i]!) || isTableRule(lines[i]!) || !isTableRule(lines[i + 1]!)) continue;
    let end = i + 2;
    while (end < lines.length && isTableRow(lines[end]!)) end++;
    const placed = placeInTable(lines.slice(i, end), rowsOf);
    if (placed) lines.splice(i, end - i, ...placed);
    i = end - 1;
  }
  return lines.join('\n');
}

/** One table of a page (head, rule, rows) with its pictures put in, or undefined when it gets none. */
function placeInTable(table: string[], rowsOf: Map<string, PictureRow[]>): string[] | undefined {
  const sources = [...new Set(table.flatMap((l) => citedIds(l)))].flatMap((id) => rowsOf.get(id) ?? []);
  if (sources.length === 0) return undefined;
  const grid = table.map(cellsOf);
  const head = grid[0]!;
  const body = grid.slice(2);
  const shown = new Set(table.flatMap((l) => picturesIn(l)));

  // Pictures not shown yet, of passage rows that can be told apart: two rows of the same words are no one row.
  const sameWords = (a: PictureRow, b: PictureRow) => a.words.join('\u0001') === b.words.join('\u0001');
  const placeable = sources.filter(
    (s) =>
      s.cells.length &&
      !s.cells.every((c) => c.tokens.every((t) => shown.has(picturesIn(t)[0]!))) &&
      !sources.some((o) => o !== s && o.cells.length && sameWords(o, s)),
  );
  if (placeable.length === 0) return undefined;
  const matches = body.map((cells) => {
    const flats = cells.map(flat);
    return sources.map((source) => ({ source, ...matchOf(source, flats) }));
  });
  const chosen: Array<{ row: number; source: PictureRow }> = [];
  const rowTaken = new Set<number>();
  const sourceTaken = new Set<string>();
  // A passage row the page says in full: its picture goes to the page row that says most of it. A page row that
  // joined two passage rows ("합동참모의장 겸 통합방위본부장") says both, and gets the picture either has.
  for (const s of placeable) {
    let best = -1;
    let top = 0;
    matches.forEach((m, row) => {
      const x = m.find((y) => y.source === s)!;
      if (x.full && x.score > top) {
        best = row;
        top = x.score;
      }
    });
    if (best < 0) continue;
    chosen.push({ row: best, source: s });
    rowTaken.add(best);
    sourceTaken.add(s.key);
  }
  // A page row that says no passage row in full (a column left out, a word changed): the passage row it says most
  // of, of two words or more and half its words, where no other says as much. If that row has no picture, neither
  // has the page row.
  matches.forEach((m, row) => {
    if (rowTaken.has(row) || m.some((x) => x.full)) return;
    const scored = m
      .filter(
        (x) => x.score > 0 && x.found >= Math.min(2, x.source.words.length) && x.found * 2 >= x.source.words.length,
      )
      .sort((a, b) => b.score - a.score);
    const [first, second] = scored;
    if (!first || (second && second.score === first.score && second.source !== first.source)) return;
    if (!placeable.includes(first.source) || sourceTaken.has(first.source.key)) return;
    chosen.push({ row, source: first.source });
    rowTaken.add(row);
    sourceTaken.add(first.source.key);
  });
  if (chosen.length === 0) return undefined;

  const width = () => head.length;
  const headFlat = () => head.map(flat);
  /** Columns put in for a passage's picture column, by that column's head (or place) in the passage. */
  const madeFor = new Map<string, number>();
  const insertColumn = (at: number, label: string) => {
    head.splice(at, 0, label);
    grid[1]!.splice(at, 0, '---');
    for (const r of body) r.splice(at, 0, '');
    for (const [k, v] of madeFor) if (v >= at) madeFor.set(k, v + 1);
  };
  /** The page column a passage's picture-only column goes to: one the page keeps for it, or one put back. */
  const columnFor = (source: PictureRow, col: number): number => {
    const name = flat(source.head[col] ?? '');
    const key = name || `#${col}`;
    if (madeFor.has(key)) return madeFor.get(key)!;
    const heads = headFlat();
    let at = name ? heads.indexOf(name) : -1;
    // A column the page kept with nothing in it, where the passage had its pictures, is theirs (its head may be in
    // the page's language): after the same column, or at the same place.
    const before = flat(source.head[col - 1] ?? '');
    if (at < 0)
      at = heads.findIndex(
        (_, c) => c > 0 && (c === col || (!!before && heads[c - 1] === before)) && body.every((r) => !flat(r[c] ?? '')),
      );
    if (at < 0) {
      const after = flat(source.head[col + 1] ?? '');
      const b = before ? heads.indexOf(before) : -1;
      const a = after ? heads.indexOf(after) : -1;
      const place = b >= 0 ? b + 1 : a >= 0 ? a : Math.min(col, width());
      // The passage's head where the page's head is in its words; none where the page put its heads in other words.
      const sameWords = heads.some((h) => h && source.head.some((s) => flat(s) === h));
      insertColumn(place, sameWords ? withoutPictures(source.head[col] ?? '').trim() : '');
      at = place;
    }
    madeFor.set(key, at);
    return at;
  };

  for (const { row, source } of chosen) {
    for (const cell of source.cells) {
      const cells = body[row]!;
      const fresh = cell.tokens.filter((t) => !shown.has(picturesIn(t)[0]!));
      if (fresh.length === 0) continue;
      // A picture beside words in its cell goes to the page's cell with those words.
      const words = flat(cell.words);
      let at = words ? cells.findIndex((c) => flat(c).includes(words)) : -1;
      if (at < 0) at = columnFor(source, cell.col);
      const now = cells[at]?.trim() ?? '';
      cells[at] = [...fresh, now].filter(Boolean).join(' ');
      for (const t of fresh) shown.add(picturesIn(t)[0]!);
    }
  }
  return grid.map((cells) => `| ${cells.join(' | ')} |`);
}
