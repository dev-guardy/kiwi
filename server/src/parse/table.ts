/** Table helpers shared by the formats that can tell where a table's cells are. */
import { picturesIn, withoutPictures } from './cell-pictures.ts';
import type { Line } from './types.ts';

export interface TableCell {
  /** Paragraphs of the cell, in order. */
  paras: string[];
  rowSpan: number;
  colSpan: number;
}

/** A cell where it reaches on the grid: whether this is its first row and its first column. */
interface Place {
  cell: TableCell;
  top: boolean;
  left: boolean;
}

/** The cells on the grid their spans make, each in every place it covers. A place no cell reaches is left undefined. */
function layOut(rows: TableCell[][]): Array<Array<Place | undefined>> {
  const grid: Array<Array<Place | undefined>> = [];
  /** Row `i` of the grid, begun when no cell has reached it yet. */
  const rowAt = (i: number) => {
    grid[i] ??= [];
    return grid[i];
  };
  rows.forEach((row, r) => {
    const line = rowAt(r);
    let c = 0;
    for (const cell of row) {
      while (line[c] !== undefined) c++;
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        const target = rowAt(r + dr);
        for (let dc = 0; dc < cell.colSpan; dc++) target[c + dc] = { cell, top: dr === 0, left: dc === 0 };
      }
      c += cell.colSpan;
    }
  });
  const width = grid.reduce((n, r) => Math.max(n, r.length), 0);
  return grid.map((r) => Array.from({ length: width }, (_, i) => r[i]));
}

const valueOfCell = (cell: TableCell) => cell.paras.join(' ');
/** What a cell says in a place it covers: all of it where it begins, and its label, or "〃" for a long text, in the rest. */
function said(place: Place | undefined): string {
  if (!place) return '';
  const value = valueOfCell(place.cell);
  if (place.top && place.left) return value;
  // A picture is shown once, where its cell starts; the places it also covers repeat only its words.
  const words = withoutPictures(value).trim();
  return words.length <= 30 ? words : '〃';
}

/**
 * Lay rows of cells out on a grid with merged cells expanded: a cell spanning three
 * rows has its text repeated in each of them. A reader, a search index and a
 * language model all handle "교통국 | 동부사업소 | 견인1팀" on every row far better
 * than a value that appears once and silently applies to the rows below it.
 *
 * A short label is repeated in every cell it spans; a long text is given once and
 * the cells it also covers hold "〃".
 */
export const expandCells = (rows: TableCell[][]): string[][] => layOut(rows).map((r) => r.map(said));

/** The cells of a grid's row, each once, in order. */
const cellsOnce = (row: Array<Place | undefined>): Array<Place | undefined> =>
  row.filter((p, i) => !p || i === 0 || row[i - 1]?.cell !== p.cell);

/** Where one cell of a grid's row ends and the next begins, as columns of the grid. */
const endsIn = (row: Array<Place | undefined>): number[] =>
  row.flatMap((p, i) => (i > 0 && (!p || row[i - 1]?.cell !== p.cell) ? [i] : []));

/** A column begins where the cells of one row in this many do. */
const ONE_IN = 4;
/** A head that names more columns than this names a table's, whatever its last cell says. */
const HEADS_NAMED = 3;
/** A form's grid is this many times as wide as its rows have cells. */
const FORM_WIDTH = 1.5;

/** A figure as a bar carries it on its top: "56.8%", "1,200명", "▲3.1". */
const ON_A_BAR = /^[-+△▲▼]?\s?\d[\d,.]*\s?(?:%p?|배|[만억조천]?원?|[명건개점세회])?$/;

/**
 * A bar chart drawn with the cells of a table, as the table it says: the cells under a figure are one, as tall as its
 * bar, and hold what the bar is of. Read row by row, "56.8%" stood over "초등학생", and beside "초등학생" stood the
 * "36.8%" on top of the next bar, which was told as the share of the pupils. Every column holds a figure and under it a
 * label and nothing else, and the figures stand at different heights.
 */
function drawnAsBars(grid: string[][]): string[][] | undefined {
  const bars: Array<{ label: string; figure: string; height: number }> = [];
  for (let c = 0; c < (grid[0]?.length ?? 0); c++) {
    const column = grid.map((r) => (r[c] ?? '').trim());
    const said = [...new Set(column.filter((t) => t && t !== '〃'))];
    if (said.length === 0) continue;
    const [figure, label] = said;
    if (said.length !== 2 || !ON_A_BAR.test(figure!) || ON_A_BAR.test(label!)) return undefined;
    const last = bars.at(-1);
    if (last?.label !== label || last?.figure !== figure)
      bars.push({ label: label!, figure: figure!, height: column.indexOf(figure!) });
  }
  if (bars.length < 2 || new Set(bars.map((b) => b.height)).size < 2) return undefined;
  return [bars.map((b) => b.label), bars.map((b) => b.figure)];
}

/**
 * The rows of a table as they are written: each the cells of the grid (expandCells), but
 *
 * - a cell as wide as the table is written once. It is the table's title, a section of it or a note in it, and stands
 *   under no column: "| 이용 신청서 |", not the title sixteen times over. One that is wider than half the table and has
 *   nothing beside it is a title too, drawn a little short, and is written in the first column alone;
 * - a column is one where cells of the first row, or of a good part of the rows, begin. A grid has more: a box drawn a
 *   little narrower in one row made two columns of one, and every other row said its cell twice;
 * - a form has no columns: its rows are laid out each on its own, and where the cells of one end is nothing to the
 *   others. Its cells are written once each ("접수번호 | 접수일 | 처리기간", which came to ten across the grid). Told by
 *   its rows not fitting the columns there are, or by a first row that names none, with fields left empty.
 *
 * Rows that say nothing are left out. `flat`: the rows are to be read one after another and not as a grid, so that a cell
 * over several columns is written in the first of them alone.
 */
export function tableRows(cells: TableCell[][], flat = false): string[][] {
  const bars = drawnAsBars(expandCells(cells));
  if (bars) return bars;
  const grid = layOut(sideBySide(cells));
  const whole = asWritten(grid, flat);
  return whole.form ? whole.rows : apartByColumns(grid).flatMap((part) => asWritten(part, flat).rows);
}

/** A row that has this many places where one cell ends and the next begins says where its columns are. */
const EDGES_TOLD = 2;

/**
 * The rows of a grid taken apart where the columns over a line are nothing to the ones under it: no cell reaches over the
 * line, and none of the cells under it begins where one over it does. The boxes at the top of a form ("Form no. | Checked
 * on | By") and the head of the list under them share a frame and nothing else, and laid out together the first said
 * "Form no." in each column of the list. A form keeps its rows together: each is laid out on its own as it is.
 */
function apartByColumns(grid: Array<Array<Place | undefined>>): Array<Array<Array<Place | undefined>>> {
  const out: Array<Array<Array<Place | undefined>>> = [[]];
  let over: number[] | undefined;
  grid.forEach((row, r) => {
    const edges = endsIn(row);
    const told = edges.length >= EDGES_TOLD;
    const reachedInto = row.some((p, i) => p && r > 0 && grid[r - 1]![i]?.cell === p.cell);
    if (told && over && !reachedInto && !edges.some((at) => over!.includes(at))) out.push([]);
    if (told) over = edges;
    out.at(-1)!.push(row);
  });
  return out;
}

/** Whether a row is a title drawn a little short of the table: from its first column over more than half of them, with nothing beside it. */
function isShortTitle(row: Array<Place | undefined>, once: Array<Place | undefined>): boolean {
  const [title, ...rest] = once;
  if (!title?.top || title.cell.rowSpan > 1 || !valueOfCell(title.cell).trim()) return false;
  return title.cell.colSpan * 2 > row.length && rest.every((p) => !p || !valueOfCell(p.cell).trim());
}

/** Rows of a grid as they are written (tableRows), and whether they are a form's. */
function asWritten(grid: Array<Array<Place | undefined>>, flat: boolean): { rows: string[][]; form: boolean } {
  const rows = grid.map((row) => ({ row, once: cellsOnce(row) }));
  const across = rows.filter(({ once }) => once.length > 1);
  const begins = new Map<number, number>();
  for (const { row } of across) for (const at of endsIn(row)) begins.set(at, (begins.get(at) ?? 0) + 1);
  const first = across[0];
  const columns = [
    0,
    ...[...begins]
      .filter(([at, n]) => n * ONE_IN >= across.length || (first && endsIn(first.row).includes(at)))
      .map(([at]) => at)
      .sort((a, b) => a - b),
  ];
  const width = rows[0]?.row.length ?? 0;
  /**
   * What stands in each column of a row: the cells that begin in it, else the one that goes on through it. A cell that
   * begins behind another in its column and goes on into the next was drawn a little wide, and stands in the next.
   */
  const inColumns = (row: Array<Place | undefined>): Place[][] => {
    const standing = columns.map((from, k) => {
      const to = columns[k + 1] ?? width;
      const places = row
        .slice(from, to)
        .filter((p, i, all): p is Place => !!p && all[i - 1]?.cell !== p.cell && !!valueOfCell(p.cell).trim());
      const own = places.length === 1 ? places : places.filter((p) => p.left && row[to]?.cell !== p.cell);
      return { places, own: own.length ? own : places.slice(0, 1) };
    });
    // One that neither column has as its own stays where it begins.
    const placed = new Set(standing.flatMap(({ own }) => own.map((p) => p.cell)));
    const seen = new Set<TableCell>();
    return standing.map(({ places, own }) =>
      places
        .filter((p) => own.includes(p) || (p.left && !placed.has(p.cell)))
        .map((p) => {
          const left = !seen.has(p.cell);
          seen.add(p.cell);
          return { ...p, left };
        }),
    );
  };
  const crowded = across.filter(({ row }) => inColumns(row).some((c) => c.length > 1)).length;
  const cellsIn = across.reduce((n, { once }) => n + once.length, 0);
  // A narrow column left without a name at the end of a head that names all others is no field to fill in.
  const heads = first?.once.slice(1).map((p) => !!p && !!valueOfCell(p.cell).trim()) ?? [];
  const unnamed = heads.slice(0, heads.length > HEADS_NAMED ? -1 : undefined).includes(false);
  const form = crowded * ONE_IN > across.length || (!!unnamed && columns.length * across.length > FORM_WIDTH * cellsIn);
  const written = rows
    .map(({ row, once }) => {
      if (once.length > 1 && !form) {
        const first = flat || isShortTitle(row, once);
        return inColumns(row).map((own) => together(first ? own.filter((p) => p.left) : own));
      }
      const fields = once.map((p) => said(p && { ...p, left: true }));
      // Fields left to be filled in at the end of a form's row are one.
      while (fields.length > 2 && !fields.at(-1) && !fields.at(-2)) fields.pop();
      return fields;
    })
    .filter((row) => row.some((c) => c && c !== '〃'));
  return { rows: written, form };
}

/** What stands in one column of a row: a label drawn in two boxes is one, and two figures are kept from running together ("12 / 18"). */
function together(own: Place[]): string {
  const cells = own.map(said).filter(Boolean);
  return cells.join(cells.length > 1 && cells.every((c) => /^[-+(]?\d/.test(c)) ? ' / ' : ' ');
}

/** A cell that holds a figure, a code or a date and little else. */
const FIGURE = /^(?=.{1,24}$)(?=.*\d)[^가-힣]*(?:[가-힣]{1,3}[^가-힣]*)?$/;
/** What a comparison of an old text and a new one writes where one has nothing the other has, or says the same. */
const COMPARED = /^[<〈(（]\s*(?:신\s*설|삭\s*제|생\s*략|좌\s*동|현행과\s*같음)\s*[>〉)）]$/;
/** As many paragraphs side by side as are no accident. */
const ROWS_IN_CELLS = 3;
/** The end of a span of time or of a range, on a line of its own under where it begins ("2026.4.1." over "~ 2026.9.30."). */
const OF_A_RANGE = /^[~∼–-]\s*\d|[~∼]$/;

/** Whether a cell holds figures only, each on a line of its own, and no range that takes two. */
const figuresIn = (c: TableCell): boolean => c.paras.every((p) => FIGURE.test(p) && !OF_A_RANGE.test(p.trim()));

/** A line that says more of the one over it: a unit under a name, a share under its count. */
const OF_THE_ONE_OVER = /^\s*[(（[]/;

/** A row of two in one: what the two are called over each other in its first cell, and their figures in every other cell that has any. */
function inPairs(row: TableCell[]): boolean {
  const [label, ...rest] = row;
  const filled = rest.filter((c) => c.paras.length > 0);
  return (
    label?.paras.length === 2 &&
    !figuresIn(label) &&
    !OF_THE_ONE_OVER.test(label.paras[1]!) &&
    !filled.every((c) => OF_THE_ONE_OVER.test(c.paras[1] ?? '')) &&
    row.every((c) => c.rowSpan === 1) &&
    filled.length > 0 &&
    filled.every((c) => c.paras.length === 2) &&
    filled.filter(figuresIn).length > 0 &&
    filled.every((c) => figuresIn(c) || c.paras.some((p) => FIGURE.test(p)))
  );
}

/**
 * A row whose first cell opens with the name of what the lines under it are of ("수심(m) / 최고 / 최저" beside "12.4 /
 * 9.8"): the name has no figures of its own, so that the cells beside it are a line short. They are given it, empty.
 */
function groupApart(row: TableCell[]): TableCell[] {
  const [label, ...rest] = row;
  const n = (label?.paras.length ?? 0) - 1;
  const filled = rest.filter((c) => c.paras.length > 0);
  if (n < 2 || !filled.length || !filled.every((c) => c.paras.length === n) || !filled.some(figuresIn)) return row;
  if (row.some((c) => c.rowSpan !== 1)) return row;
  return [label!, ...rest.map((c) => (c.paras.length ? { ...c, paras: ['', ...c.paras] } : c))];
}

/**
 * Rows a table keeps inside one: lists typed side by side in neighbouring cells, one paragraph to a line ("화물구역 /
 * 선실 / 기관구역" beside "60 / 95 / 85"), told by each cell of the row that holds more than one paragraph holding as many,
 * and one of them holding only figures, or the marks of an old text set beside a new one. Each line is made the row it
 * is read as, so that a value stands beside what it is the value of.
 */
function sideBySide(given: TableCell[][]): TableCell[][] {
  const rows = given.map(groupApart);
  const lines = rows.map((row) => {
    if (inPairs(row)) return 2;
    const many = row.filter((c) => c.paras.length > 1);
    const n = many[0]?.paras.length ?? 1;
    const lists =
      n >= ROWS_IN_CELLS &&
      many.length > 1 &&
      row.every((c) => c.rowSpan === 1) &&
      many.every((c) => c.paras.length === n) &&
      many.some((c) => c.paras.every((p) => !p || FIGURE.test(p)) || c.paras.some((p) => COMPARED.test(p)));
    return lists ? n : 1;
  });
  if (lines.every((n) => n === 1)) return rows;
  return rows.flatMap((row, r) => {
    const n = lines[r]!;
    // A cell that reaches down over a row now several reaches over each of them.
    const grown = row.map((c) => {
      let rowSpan = 0;
      for (let k = 0; k < c.rowSpan; k++) rowSpan += lines[r + k] ?? 1;
      return { ...c, rowSpan };
    });
    if (n === 1) return [grown];
    return Array.from({ length: n }, (_, k) =>
      grown.flatMap((c) => (c.paras.length > 1 ? [{ ...c, paras: [c.paras[k]!], rowSpan: 1 }] : k === 0 ? [c] : [])),
    );
  });
}

/**
 * Whether each row holds one thing at most: a box drawn round text, not a table. Nothing in it stands beside
 * anything else (a frame round a note, a banner whose emblem leaves its cell empty beside the title, a list set in
 * rulings), so its rows are the lines of text they hold. `rows` gives what each cell holds, '' for nothing.
 */
export const oneThingEach = (rows: string[][]): boolean =>
  rows.every((row) => new Set(row.map((c) => c.trim()).filter((c) => c && c !== '〃')).size <= 1);

/**
 * What numbers a title set in a ruled box: "Ⅰ", "2", "3-1", "제2장", "질문 4", "붙임", "참고 2". Korean offices set the headings
 * of a plan or a notice so, the number in one cell and the name in the next.
 */
const TITLE_NUMBER =
  /^(?:(?:(?:붙\s*임|별\s*첨|참\s*고|\p{L}{1,4})\s?)?\d{1,2}(?:-\d{1,2})?|[Ⅰ-Ⅻ]|[IVX]{1,4}|제\s?\d{1,2}\s?[편장절관과]|붙\s*임|별\s*첨|별\s*지|참\s*고|부\s*록)[.)]?$/u;
/** What is put after the text it belongs to, under a name of its own. */
export const APPENDED = /^[[(<〈【]?\s*(?:붙\s*임|별\s*첨|별\s*지|참\s*고|부\s*록)(?=[\s\d\])>〉】]|$)/u;
/** A title in a box is this long at the most. */
const TITLE_LONGEST = 80;

/**
 * The title a table is when it holds a number and a name side by side and nothing else ("| Ⅰ | | 추진 근거 |"), with the cell
 * the name is in: a heading, and not a row of values. `rows` gives the text of each cell.
 */
export function titleInRow<C>(rows: C[][], said: (cell: C) => string): { text: string; name: C } | undefined {
  const cells = rows.flat().filter((c) => said(c).trim());
  if (cells.length !== 2 || !rows.some((r) => r.includes(cells[0]!) && r.includes(cells[1]!))) return undefined;
  const [number, name] = cells.map((c) => said(c).trim()) as [string, string];
  if (!TITLE_NUMBER.test(number) || name.length > TITLE_LONGEST || picturesIn(name).length) return undefined;
  if ((name.match(/\p{L}/gu)?.length ?? 0) < 2 || /(?:[.。]|[가-힣]다)$/u.test(name)) return undefined;
  // "붙 임", its letters set apart to fill the box.
  const close = number.replace(/^(\p{Script=Hangul})\s+(?=\p{Script=Hangul})/u, '$1');
  return { text: `${close} ${name}`.replace(/\s+/g, ' '), name: cells[1]! };
}

/** The one thing each row of a box drawn round text holds (oneThingEach), its rows of nothing left out. */
export const boxedLines = (rows: string[][]): string[] =>
  rows.flatMap((row) => row.map((c) => c.trim()).find((c) => c && c !== '〃') ?? []);

/** How wide a grid of cells is: its widest row. */
const widthOf = (rows: Spanning[][]): number =>
  rows.reduce(
    (n, row) =>
      Math.max(
        n,
        row.reduce((w, c) => w + c.colSpan, 0),
      ),
    0,
  );

/**
 * A table taken apart at the rows that are one cell across it holding a table of their own: that cell is a box drawn
 * round what it holds, which is read as it stands, and not a row of the table round it. The rows between such boxes stay
 * tables. `holds` says whether a cell holds a table.
 */
export function apartAtBoxes<C extends Spanning>(rows: C[][], holds: (cell: C) => boolean): C[][][] {
  const width = widthOf(rows);
  const box = (row: C[]) => row.length === 1 && row[0]!.colSpan >= width && row[0]!.rowSpan === 1 && holds(row[0]!);
  const out: C[][][] = [];
  let open = false;
  for (const row of rows) {
    if (box(row)) {
      out.push([row]);
      open = false;
    } else if (open) out.at(-1)!.push(row);
    else {
      out.push([row]);
      open = true;
    }
  }
  return out;
}

/** The rows of cells, as far as their widths and heights go. */
type Spanning = { rowSpan: number; colSpan: number };

/**
 * Tables set one under another in one grid, each under a title as wide as the grid and with a head of its own ("1. Main
 * library | Room | Paper | Film", "2. Branches | Room | Paper"): where their columns end is nothing to one another, and told by
 * the columns of all, each said its cells two and three times. A head is known by its first cell, which stands first in
 * the first row that is not a title and again in a row under a later title. One that has the same columns goes on.
 */
export function apartAtHeads<C extends Spanning>(rows: C[][], said: (cell: C) => string): C[][][] {
  const width = widthOf(rows);
  const isTitle = (row: C[] | undefined) => row?.length === 1 && row[0]!.colSpan >= width && row[0]!.rowSpan === 1;
  const columns = (row: C[]) => row.map((c) => c.colSpan).join(' ');
  let head = rows.find((row) => row.length > 0 && !isTitle(row));
  const name = head && said(head[0]!).trim();
  if (!head || !name) return [rows];
  const out: C[][][] = [[]];
  rows.forEach((row, r) => {
    const isHead = row !== head && isTitle(rows[r - 1]) && row.length > 1 && said(row[0]!).trim() === name;
    if (isHead && columns(row) !== columns(head!)) {
      head = row;
      out.push([out.at(-1)!.pop()!]);
    }
    out.at(-1)!.push(row);
  });
  return out.filter((part) => part.length > 0);
}

/** The tables a grid of cells holds (apartAtHeads), each by its rows as they are written (tableRows). */
export const tablesOf = (cells: TableCell[][]): string[][][] =>
  apartAtHeads(cells, valueOfCell).map((part) => tableRows(part));

/** A table set inside a cell of another, in its cell's text: its rows, one after another. */
export const inCell = (cells: TableCell[][]): string =>
  tableRows(cells, true)
    .map((row) => row.filter(Boolean).join(' / '))
    .join(' ; ');

/** The rows of a table as lines, the first marked as where the table begins. */
export const rowLines = (rows: string[], page?: number): Line[] =>
  rows.map((text, i) => ({
    text,
    table: true,
    ...(i === 0 ? { begins: true } : {}),
    ...(page === undefined ? {} : { page }),
  }));

/** A table row as one line of text. The same form is used in articles. */
export const rowLine = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`;
