/**
 * The small Markdown the corpus sources are written in, read into blocks that every writer
 * (DOCX, PDF, PPTX) lays out in its own way: headings, paragraphs, tables, page breaks and
 * pictures drawn from text.
 */

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] }
  /** `<!-- page -->`: what follows starts on a new page. */
  | { kind: 'page' }
  /** `<!-- columns 2 -->`: the rest of the page is set in that many columns (a PDF only). */
  | { kind: 'columns'; count: number }
  /** A fenced ```image block: its lines are drawn into a picture instead of being written as text. */
  | { kind: 'image'; lines: string[] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

/** `| --- | --- |` separates a table's header from its rows; it is not a row itself. */
const isRule = (line: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(line.trim());

export function readBlocks(source: string): Block[] {
  const out: Block[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const t = line.trim();
    if (!t) continue;
    const cols = /^<!-- columns (\d) -->$/.exec(t);
    if (cols) {
      out.push({ kind: 'columns', count: Number(cols[1]) });
      continue;
    }
    if (t === '<!-- page -->') {
      out.push({ kind: 'page' });
      continue;
    }
    // Other comments are notes for whoever edits the source.
    if (t.startsWith('<!--')) continue;
    if (t === '```image') {
      const picture: string[] = [];
      while (++i < lines.length && lines[i]!.trim() !== '```') picture.push(lines[i]!.trim());
      out.push({ kind: 'image', lines: picture });
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(t);
    if (h) {
      out.push({ kind: 'heading', level: h[1]!.length as 1 | 2 | 3, text: h[2]!.trim() });
      continue;
    }
    if (t.startsWith('|')) {
      const rows: string[][] = [];
      for (; i < lines.length && lines[i]!.trim().startsWith('|'); i++)
        if (!isRule(lines[i]!)) rows.push(cells(lines[i]!));
      i--;
      out.push({ kind: 'table', rows });
      continue;
    }
    out.push({ kind: 'paragraph', text: t });
  }
  return out;
}

/** Split a source into the parts between lines of three dashes (the slides of a deck). */
export const splitParts = (source: string): string[] =>
  source
    .split(/\n---\n/)
    .map((p) => p.trim())
    .filter(Boolean);

/** Rows of a CSV file. Quoted fields may hold commas; nothing more of the format is needed here. */
export function readCsv(source: string): string[][] {
  const rows: string[][] = [];
  for (const line of source.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    const row: string[] = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          // Two quotes inside a quoted field stand for one.
          field += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') {
        row.push(field);
        field = '';
      } else field += ch;
    }
    row.push(field);
    rows.push(row);
  }
  return rows;
}
