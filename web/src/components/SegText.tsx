import { type CSSProperties, Fragment, type ReactNode } from 'react';
import { type Aside, aside, closed } from '../code';
import { useT } from '../i18n';
import { withinRule } from '../item-names';
import { noteMarks } from '../note-marks';
import { withoutPlace } from '../passage';
import { PICTURE, pictureUrl, withoutPictures } from '../pictures';
import { at } from '../space';
import { keepTogether } from '../typeset';
import { CodeBlock } from './CodeBlock';
import { TableWrap } from './ui';

/**
 * Source text as it reads in the original: clauses, numbered items and tables.
 *
 * Table rows arrive as "| a | b |" lines, with merged cells written out in every
 * row and column they cover. Equal neighbours are joined again here, so a table
 * reads as it does on paper instead of repeating "동부" down forty rows.
 */

interface Cell {
  text: string;
  rowSpan: number;
  colSpan: number;
}

const squash = (s: string) => s.replace(/\s+/g, '');

/** A cell that holds a figure and nothing else ("1,270,020", "-9.8", "45.8%", "(3.2)", "2026F"): set to the right, as figures are. */
const FIGURE = /^[-+▲▼△▽]?\(?[-+]?\d[\d,]*(?:\.\d+)?\)?(?:%p?|배|x|[FE])?$/;

/** A text longer than this is written once and marked "〃" where its cell goes on (the server's parse/table.ts). */
const WRITTEN_ONCE = 30;

/** A table's title is a line; a row of one cell with more in it is a note. */
const TITLE_LONGEST = 120;

/** Joins equal cells across a row: a heading that spans columns is written once. */
function joinColumns(row: string[]): Cell[] {
  const out: Cell[] = [];
  for (const text of row) {
    const last = out[out.length - 1];
    if (last && text && (text === '〃' ? last.text.length > WRITTEN_ONCE : squash(last.text) === squash(text)))
      last.colSpan++;
    else out.push({ text, rowSpan: 1, colSpan: 1 });
  }
  return out;
}

/**
 * Joins equal cells down the leading columns. A cell joins the one above only if
 * every column to its left joined too, so "제1지점" under 동부 and "제1지점"
 * under 서부 stay apart. Only short labels are joined: prose that happens to
 * repeat is content, not a merged cell. A long text is written once and marked
 * where its cell goes on, and is one cell again.
 */
function joinRows(rows: string[][]): Array<Array<Cell | null>> {
  const grid: Array<Array<Cell | null>> = rows.map((r) => r.map((text) => ({ text, rowSpan: 1, colSpan: 1 })));
  const width = Math.max(0, ...rows.map((r) => r.length));
  // A long text that goes on across the row: its marks are its cell's, unless they stand under a text that goes on down.
  for (let y = 0; y < rows.length; y++) {
    let from: Cell | null = null;
    for (const [x, text] of rows[y]!.entries()) {
      const down = (rows[y - 1]?.[x] ?? '').length > WRITTEN_ONCE || rows[y - 1]?.[x] === '〃';
      if (text === '〃' && from && !(down && rows[y - 1]!.length === rows[y]!.length)) {
        from.colSpan++;
        grid[y]![x] = null;
      } else from = text.length > WRITTEN_ONCE ? grid[y]![x]! : null;
    }
    // A title or a section of the table is one cell as wide as it is, and the last cell of a form's row ends where the form does.
    const last = grid[y]!.findLast((c) => c !== null);
    if (last) last.colSpan += width - rows[y]!.length;
  }
  // A long text that goes on down: the marks under it are its cell's, as wide as it is.
  const taken = new Set<string>();
  const long: Array<Cell | null> = Array.from({ length: width }, () => null);
  for (let y = 0; y < rows.length; y++) {
    const same = y > 0 && rows[y]!.length === rows[y - 1]!.length;
    for (let x = 0; x < rows[y]!.length; ) {
      const cell = grid[y]![x];
      const over = same ? long[x] : null;
      const wide = over ? rows[y]!.slice(x, x + over.colSpan) : [];
      if (over && wide.every((t) => t === '〃')) {
        over.rowSpan++;
        for (let k = x; k < x + wide.length; k++) {
          grid[y]![k] = null;
          taken.add(`${y}:${k}`);
        }
      } else {
        long[x] = cell && cell.text.length > WRITTEN_ONCE ? cell : null;
        for (let k = x + 1; k < x + (cell?.colSpan ?? 1); k++) long[k] = null;
      }
      x += over && wide.every((t) => t === '〃') ? wide.length : Math.max(1, cell?.colSpan ?? 1);
    }
  }
  const anchor: Array<Cell | null> = Array.from({ length: width }, () => null);
  for (let y = 0; y < rows.length; y++) {
    let joined = true;
    for (let x = 0; x < width - 1; x++) {
      if (taken.has(`${y}:${x}`)) continue;
      const cell = grid[y]![x];
      const above = anchor[x];
      const same =
        joined &&
        !!cell &&
        !!above &&
        y > 0 &&
        rows[y]!.length === rows[y - 1]!.length &&
        cell.text.length <= 24 &&
        cell.text !== '' &&
        cell.text !== '〃' &&
        squash(cell.text) === squash(above.text);
      if (same) {
        above!.rowSpan++;
        grid[y]![x] = null;
      } else {
        anchor[x] = cell ?? null;
        joined = false;
      }
    }
  }
  return grid;
}

function Table({ rows: all, mark, head: given }: { rows: string[][]; mark: (s: string) => ReactNode; head?: boolean }) {
  const width = Math.max(...all.map((r) => r.length));
  // Rows of one cell over the rest are the table's title; what names its columns comes under them.
  const untitled = width > 1 ? all.findIndex((r) => r.length > 1 || r[0]!.length > TITLE_LONGEST) : 0;
  const titles = all.slice(0, untitled).map((r) => r[0]!);
  const rows = all.slice(untitled);
  const [head, ...body] = rows;
  const headed = given ?? (body.length > 0 && head!.every((c) => c.length <= 24));
  const grid = joinRows(headed ? body : rows);
  // A column of figures is headed on the right, over its figures.
  const figures = (x: number) => {
    const cells = body.map((r) => r[x] ?? '').filter((c) => c && c !== '-');
    return cells.length > 0 && cells.filter((c) => FIGURE.test(c)).length >= cells.length * 0.6;
  };
  // Two statements printed side by side: a column of names between columns of figures starts the second, and is ruled off.
  const side = (x: number) => x > 0 && x < width - 1 && !figures(x) && figures(x - 1) && figures(x + 1);
  let at = 0;
  const heads = headed
    ? joinColumns(head!).map((c) => {
        const x = at;
        at += c.colSpan;
        return { ...c, num: c.colSpan === 1 && figures(x), side: c.colSpan === 1 && side(x) };
      })
    : [];
  if (heads.length) heads.at(-1)!.colSpan += width - at;
  return (
    <TableWrap>
      <table className="seg-table">
        {(headed || titles.length > 0) && (
          <thead>
            {titles.map((title, k) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a title is known by its row
              <tr key={k}>
                <th colSpan={width}>{mark(title)}</th>
              </tr>
            ))}
            {headed && (
              <tr>
                {heads.map((c, k) => (
                  <th
                    // biome-ignore lint/suspicious/noArrayIndexKey: a heading is known by its column
                    key={k}
                    colSpan={c.colSpan}
                    className={[c.num ? 'num' : '', c.side ? 'side' : ''].join(' ').trim() || undefined}
                  >
                    {mark(c.text)}
                  </th>
                ))}
              </tr>
            )}
          </thead>
        )}
        <tbody>
          {grid.map((r, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is known by its place in the table
            <tr key={k}>
              {r.map((c, j) =>
                c ? (
                  <td
                    // biome-ignore lint/suspicious/noArrayIndexKey: a cell is known by its column
                    key={j}
                    rowSpan={c.rowSpan}
                    colSpan={c.colSpan}
                    className={
                      [
                        c.text === '〃' ? 'ditto' : '',
                        c.rowSpan > 1 && c.text.length <= WRITTEN_ONCE ? 'span' : '',
                        withoutPictures(c.text).length <= 12 ? 'short' : '',
                        c.text !== withoutPictures(c.text) ? 'pictured' : '',
                        FIGURE_CELL(c.text) ? 'num' : '',
                        side(j) ? 'side' : '',
                        // Beside a cell that began rows above, or above none: its own edge, not the table's.
                        r.findLastIndex((o) => o !== null) === j && j + c.colSpan < width ? 'inner' : '',
                        c.rowSpan > 1 && k + c.rowSpan === grid.length ? 'foot' : '',
                      ]
                        .join(' ')
                        .trim() || undefined
                    }
                  >
                    {itemsOf(c.text).map((item, n, all) =>
                      all.length > 1 ? (
                        // biome-ignore lint/suspicious/noArrayIndexKey: the items of one cell, in order
                        <span key={n} className="seg-item">
                          {mark(item)}
                        </span>
                      ) : (
                        mark(item)
                      ),
                    )}
                  </td>
                ) : null,
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/**
 * A figure: the picture as it is in the document, the caption the document gives it,
 * and under it what the vision model read in the picture. The reading is marked as
 * such, because it is the one part of a source that the source's author did not write.
 */
export function Figure({
  id,
  media,
  text,
  mark,
  compact,
}: {
  id: string;
  media: { width: number; height: number };
  text: string;
  mark?: (s: string) => ReactNode;
  compact?: boolean;
}) {
  const t = useT();
  const [first = '', ...rest] = text.split('\n');
  const caption = first.replace(/^\[그림\]\s*/, '').trim();
  const reading = rest.join('\n').trim();
  const src = at(`/api/media/${id}`);
  // Shown at the width of a column of text; the link opens the picture as stored.
  return (
    <figure className={`seg-figure${compact ? ' compact' : ''}`}>
      <a href={src} target="_blank" rel="noreferrer" title={t('figure.open')}>
        <img
          src={`${src}?w=760`}
          srcSet={`${src}?w=760 760w, ${src} ${media.width}w`}
          sizes="(max-width: 800px) 100vw, 760px"
          width={media.width}
          height={media.height}
          loading="lazy"
          decoding="async"
          alt={caption || t('figure.alt')}
        />
      </a>
      {caption && <figcaption>{mark ? mark(caption) : caption}</figcaption>}
      {reading && (
        <details className="figure-reading" open={!compact}>
          <summary>{t('figure.reading')}</summary>
          <SegText text={reading.replace(/^그림 속 글자:\n?/m, '')} mark={mark} />
        </details>
      )}
    </figure>
  );
}

// The lines a reading writes for what is not prose (see the server's content words: deck.chart, deck.notes).
const CHART = /^\[(?:차트|Chart)\]\s*(.*)$/;
const CHART_NOTE = /^(?:차트에 적힌 (?:수치|글)|Figures written on the chart|Written on the chart):\s*/;
const NOTES = /^(?:발표자 노트|Speaker notes):\s*/;
/**
 * A list item: the mark a document sets before it, then a space. "*" and "※" open notes, not items.
 * A mark from a symbol font (Wingdings) comes out of a PDF as a private-use character, often with
 * no space after it; it cannot be drawn as it is, and is shown as a square.
 */
const BULLET = /^(?:([-–—•∙◦○●□■◆◇▶▷►▸▪▫·ㅇ])\s+|([\uE000-\uF8FF])\s*)(?=\S)/;
/**
 * Items a source sets one under the other, run into one line where a cell or a column was read as one: "▪ … ▪ …" with
 * the same mark, each on a line of its own again. A dash between words is no mark of an item.
 */
function itemsOf(text: string): string[] {
  const mark = /^([•∙◦○●□■◆◇▶▷►▸▪▫])\s+\S/.exec(text)?.[1];
  return mark ? text.split(new RegExp(`\\s+(?=${mark}\\s+\\S)`)) : [text];
}

/**
 * "가." to "하.", the letters Korean documents number their items with, and no other syllable ("미. DAU과정").
 * A letter opens an item only in turn ("다." after "나."): a sentence wrapped after its stem starts "다." too.
 */
const LETTERS = '가나다라마바사아자차카타파하';
const LETTER_ITEM = /^([가나다라마바사아자차카타파하])\.\s/;
/** A list item that goes on: its line ends with a comma, so the next line is more of the same item. */
const GOES_ON = /[,，、·]$/;
/** What a table or a chart says of itself: its unit, its source, a note under it. */
const NOTE =
  /^(?:[*※]|(?:주|자료|출처|단위)\s*\d*\s*[:：)]|\(\s*(?:단위|주)\s*[:：]|(?:Sources?|Notes?|Units?)\s*[:：])/i;
/** A short line, as labels stacked down a slide or a sidebar are: not a sentence. */
const SHORT = (s: string) => s.length <= 24 && !/[.。다요]$/.test(s);

/** A caption a document gives a table or a figure: "표 1. 분기별 실적 추이", "Exhibit 2: Revenue". */
const CAPTION =
  /^(?:표|그림|도표|차트|Table|Figure|Fig\.|Exhibit|Chart)\s*\d{1,3}(?:[-.]\d{1,2})?\s*[.:：]?\s+\S.{0,80}$/i;
/** A cell of a row of figures: a figure, or the dash or "n/a" a table prints where there is none. */
const FIGURE_CELL = (w: string) => FIGURE.test(w) || /^(?:[-–—]|n\/?a)$/i.test(w);
/** A period a table is headed by: "2026", "2026F", "1Q26", "4Q25E", "FY24". */
const PERIOD = /^(?:(?:19|20)\d{2}[FEPA]?|[1-4][QH]\d{2}[FEPA]?|FY\d{2,4}[FEPA]?)$/i;

/** A line read as a row: the words before its last three figures or more, and those figures. */
function figureRow(line: string): string[] | undefined {
  const words = line.trim().split(/\s+/);
  let n = 0;
  while (n < words.length && FIGURE_CELL(words[words.length - 1 - n]!)) n++;
  if (n < 3) return undefined;
  const cells = words.slice(words.length - n);
  // Dashes alone are no row: a rule drawn with hyphens.
  if (!cells.some((w) => /\d/.test(w))) return undefined;
  return [words.slice(0, words.length - n).join(' '), ...cells];
}

/** What the reading adds to a chart's name when the chart draws a table beside it (deck.chartOfTable). */
const OF_TABLE = /\s*(\((?:옆 표와 같은 수치|the figures of the table beside it)\))$/;

/** A chart's name, and the note that it repeats a table, quieter than the name. */
function ChartTitle({ title, mark }: { title: string; mark: (s: string) => ReactNode }) {
  const note = OF_TABLE.exec(title);
  const name = note ? title.slice(0, note.index) : title;
  return (
    <>
      {name && <span className="seg-chart-title">{mark(name)}</span>}
      {note && <span className="seg-chart-note">{note[1]}</span>}
    </>
  );
}

type Block =
  | { kind: 'table'; rows: string[][]; head?: boolean }
  | { kind: 'chart'; title: string; rows: string[][]; notes: string[] }
  | { kind: 'notes'; lines: string[] }
  | { kind: 'code'; code: string; lang: string }
  | { kind: 'line'; text: string; cls?: string; mark?: string; depth?: number };

const rowsOf = (lines: string[], i: number): [string[][], number] => {
  const rows: string[][] = [];
  while (i < lines.length && lines[i]!.startsWith('| ')) {
    // A cell never holds "|" (the parser writes it as "/"), and an empty one has lost its spaces ("| 2015년 | | 53,675 |").
    rows.push(
      lines[i]!.replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim()),
    );
    i++;
  }
  return [rows, i];
};

/**
 * The lines of a passage as blocks to set. A list item's depth is read from its mark: the
 * first mark met opens the list, a new one goes a level in, and a mark met before goes back
 * to its level, as "□ … ○ … - …" nest in a Korean report and "- … ◦ … ▪ …" in a deck.
 * `held`: the code set aside, each piece a line of its own.
 */
function blocksOf(lines: string[], held: Aside): Block[] {
  const out: Block[] = [];
  let marks: string[] = [];
  let lastLetter = -1;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    const code = held.block(line);
    if (code) {
      out.push({ kind: 'code', code: code.code, lang: code.lang });
      marks = [];
      i++;
      continue;
    }
    if (line.startsWith('| ')) {
      const [rows, next] = rowsOf(lines, i);
      out.push({ kind: 'table', rows });
      marks = [];
      i = next;
      continue;
    }
    const chart = CHART.exec(line);
    if (chart) {
      const [rows, next] = rowsOf(lines, i + 1);
      i = next;
      const notes: string[] = [];
      while (i < lines.length && CHART_NOTE.test(lines[i]!)) notes.push(lines[i++]!);
      out.push({ kind: 'chart', title: chart[1]!.trim(), rows, notes });
      marks = [];
      continue;
    }
    if (NOTES.test(line)) {
      const said: string[] = [];
      while (i < lines.length && NOTES.test(lines[i]!)) said.push(lines[i++]!.replace(NOTES, ''));
      out.push({ kind: 'notes', lines: said.filter(Boolean) });
      continue;
    }
    // Three rows of figures or more, each with as many figures: a table printed without rules, as statements
    // are ("매출액 300,871 333,606 676,440"). Set as a table; a first row of periods is its head.
    const first = figureRow(line);
    if (first) {
      const rows = [first];
      let j = i + 1;
      for (let r = figureRow(lines[j] ?? ''); r && r.length === first.length; r = figureRow(lines[++j] ?? ''))
        rows.push(r);
      if (rows.length >= 3) {
        const head = first.slice(1).every((c) => PERIOD.test(c));
        out.push({ kind: 'table', rows, head });
        marks = [];
        i = j;
        continue;
      }
    }
    i++;
    const bullet = BULLET.exec(line);
    if (bullet) {
      const mark = (bullet[1] ?? bullet[2]!).replace(/[–—]/, '-');
      const at = marks.indexOf(mark);
      if (at === -1) marks.push(mark);
      else marks = marks.slice(0, at + 1);
      const shown = bullet[2] ? '▪' : mark === '-' ? '–' : mark;
      out.push({
        kind: 'line',
        text: line.slice(bullet[0].length),
        cls: 'bl',
        mark: shown,
        depth: Math.min(marks.length - 1, 3),
      });
      continue;
    }
    const before = out[out.length - 1];
    const letter = LETTER_ITEM.exec(line);
    const k = letter ? LETTERS.indexOf(letter[1]!) : -1;
    const lettered = k === 0 || (k > 0 && k === lastLetter + 1);
    if (lettered) lastLetter = k;
    const numbered = /^[①-⑳㉑-㉟]/.test(line) || /^\d{1,2}\.\s/.test(line) || lettered;
    // The rest of an item the line above left open with a comma: under the item's text, not back at the margin.
    if (
      before?.kind === 'line' &&
      before.cls === 'bl' &&
      GOES_ON.test(before.text) &&
      !numbered &&
      !NOTE.test(line) &&
      !CAPTION.test(line)
    ) {
      out.push({ kind: 'line', text: line, cls: 'bl', mark: '', depth: before.depth });
      continue;
    }
    const cls = /^[①-⑳㉑-㉟]/.test(line)
      ? 'clause'
      : /^\d{1,2}\.\s/.test(line)
        ? 'item'
        : lettered
          ? 'subitem'
          : NOTE.test(line) || CHART_NOTE.test(line)
            ? 'note'
            : CAPTION.test(line)
              ? 'caption'
              : undefined;
    out.push({ kind: 'line', text: line, cls });
  }
  // Three short lines or more in a row read as one list of labels, set close together.
  for (let i = 0; i < out.length; ) {
    let j = i;
    while (
      j < out.length &&
      out[j]!.kind === 'line' &&
      !(out[j] as { cls?: string }).cls &&
      SHORT((out[j] as { text: string }).text)
    )
      j++;
    if (j - i >= 3) for (let k = i; k < j; k++) (out[k] as { cls?: string }).cls = 'tight';
    i = Math.max(j, i + 1);
  }
  return out;
}

/** The label taken off the first line when the line opens with it (spaces aside); the line goes if nothing else was on it. */
function withoutLabel(lines: string[], label: string): string[] {
  const named = withoutPlace(label);
  const left = afterName(lines, named);
  return left ?? afterName(lines, withinRule(named)) ?? lines;
}

/** The lines past `name`, where the first of them opens with it. */
function afterName(lines: string[], name: string): string[] | undefined {
  const first = lines[0];
  const want = squash(name);
  if (first === undefined || !want) return undefined;
  let i = 0;
  let seen = 0;
  while (i < first.length && seen < want.length) {
    const ch = first[i]!;
    if (!/\s/.test(ch)) {
      if (ch !== want[seen]) break;
      seen++;
    }
    i++;
  }
  if (seen !== want.length) return undefined;
  const rest = first.slice(i).trim();
  return rest ? [rest, ...lines.slice(1)] : lines.slice(1);
}

/**
 * A passage's text, set as the source set it: lists at their depth, tables, a chart with its
 * figures, the speaker's notes apart, a unit or a source in small print. `label` is the
 * passage's own heading, already shown by the caller: it is taken off the first line, and the
 * line goes only if nothing else was on it. A clause such as "제6조(선정절차) ① 각 부서장은 …"
 * keeps its first paragraph.
 */
/** Whether a passage holds anything besides its own name: one that is only its heading has nothing to show. */
export const holdsMoreThanName = (seg: { text: string; label?: string | null }): boolean =>
  (seg.label ? withoutLabel(seg.text.split('\n'), seg.label) : seg.text.split('\n')).some((l) => l.trim());

/** Whether a passage opens with this name on a line of its own, as a heading stands: not with one its first sentence goes on from. */
export const opensWith = (text: string, name: string): boolean => {
  const lines = text.split('\n');
  return !!squash(name) && withoutLabel(lines, name).length < lines.length;
};

/** A picture that stood in a table cell, from the passage that holds it: nothing without the passage. */
export function CellPicture({ segment, picture }: { segment?: string; picture: string }) {
  if (!segment) return null;
  return <img className="cell-picture" src={pictureUrl(segment, picture)} alt="" loading="lazy" decoding="async" />;
}

/** Text with the pictures its tokens name drawn where they stand, from `segment`; the words between are `mark`ed. */
export function withPictures(text: string, segment: string | undefined, mark: (s: string) => ReactNode): ReactNode {
  if (!text.includes('{{')) return mark(text);
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(PICTURE)) {
    const words = text.slice(at, m.index).trim();
    if (words) out.push(<span key={`w${at}`}>{mark(words)}</span>);
    out.push(<CellPicture key={`p${m.index}`} segment={segment} picture={m[1]!.toLowerCase()} />);
    at = m.index + m[0].length;
  }
  const rest = text.slice(at).trim();
  if (rest) out.push(<span key={`w${at}`}>{mark(rest)}</span>);
  return out.length ? out : mark(text);
}

/** Text with its note numbers set small and raised, as they stand in the original; the words between are `mark`ed. */
function withNoteMarks(text: string, mark: (s: string) => ReactNode): ReactNode {
  const parts = noteMarks(text);
  if (parts.length === 1 && 'words' in parts[0]!) return mark(text);
  return parts.map((p, k) =>
    'note' in p ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the runs of one line of text, in order
      <sup key={k} className="seg-note">
        {p.note}
      </sup>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the runs of one line of text, in order
      <span key={k}>{mark(p.words)}</span>
    ),
  );
}

/** `id`: the passage the text is, whose pictures it shows where its table cells held them. */
export function SegText({
  text,
  label,
  mark,
  id,
}: {
  text: string;
  label?: string;
  mark?: (s: string) => ReactNode;
  id?: string;
}) {
  const t = useT();
  const held = aside(closed(text));
  const all = held.text.split('\n').map((l) => (held.block(l) ? l : held.back(l)));
  const lines = (label ? withoutLabel(all, label) : all).flatMap(itemsOf);
  // What a line's end must not part (20%면) is kept in the runs left as they are; marked words are drawn by who marks them.
  const given = (s: string): ReactNode => {
    const drawn = mark ? mark(s) : s;
    if (typeof drawn === 'string') return keepTogether(drawn);
    if (!Array.isArray(drawn)) return drawn;
    return drawn.map((part, i) =>
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one line, in order
      typeof part === 'string' ? <Fragment key={`t${i}`}>{keepTogether(part)}</Fragment> : part,
    );
  };
  const plainMark = (s: string) => withNoteMarks(s, given);
  const m = (s: string) => withPictures(s, id, plainMark);
  return (
    <div className="seg-text">
      {blocksOf(lines, held).map((b, i) => {
        // biome-ignore-start lint/suspicious/noArrayIndexKey: the blocks of one passage's text and the lines in them, in order; none holds state that belongs to its place (a table's frame measures itself again)
        if (b.kind === 'table') return <Table key={i} rows={b.rows} mark={m} head={b.head} />;
        if (b.kind === 'code')
          return (
            <CodeBlock key={i}>
              <code className={b.lang ? `language-${b.lang}` : undefined}>{mark ? mark(b.code) : b.code}</code>
            </CodeBlock>
          );
        if (b.kind === 'chart')
          return (
            <figure key={i} className="seg-chart">
              <figcaption>
                <span className="chip">{t('seg.chart')}</span>
                {b.title && <ChartTitle title={b.title} mark={m} />}
              </figcaption>
              {b.rows.length > 0 && <Table rows={b.rows} mark={m} />}
              {b.notes.map((n, k) => (
                <p key={k} className="note">
                  {m(n)}
                </p>
              ))}
            </figure>
          );
        if (b.kind === 'notes')
          return (
            <aside key={i} className="seg-notes">
              <span className="seg-notes-label">{t('seg.notes')}</span>
              {b.lines.map((l, k) => (
                <p key={k}>{m(l)}</p>
              ))}
            </aside>
          );
        if (b.cls === 'bl')
          return (
            <p
              key={i}
              className={b.mark ? 'bl' : 'bl cont'}
              style={b.depth ? ({ '--depth': b.depth } as CSSProperties) : undefined}
            >
              <span className="bl-mark" aria-hidden="true">
                {b.mark}
              </span>
              <span>{m(b.text)}</span>
            </p>
          );
        return (
          <p key={i} className={b.cls}>
            {m(b.text)}
          </p>
        );
        // biome-ignore-end lint/suspicious/noArrayIndexKey: the blocks of one passage's text and the lines in them
      })}
    </div>
  );
}
