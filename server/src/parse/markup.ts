/**
 * Other ways of writing what Markdown writes: reStructuredText, AsciiDoc and Org, which manuals are kept in, and
 * notebooks (Jupyter), which hold Markdown and programs in turns. Each is put in Markdown and read as that is
 * (parse/markdown.ts), so that its headings are headings, its tables tables, and its marks are not read as words.
 *
 * What a program would fetch or compute (an included file, a list of contents, a substitution from elsewhere) is not
 * here to be read, and its line goes.
 */

import { words } from '../content/index.ts';
import { decodeText, looksBinary, splitLines } from './encoding.ts';
import { parseMarkdown } from './markdown.ts';
import { type ParsedFile, UnsupportedFormat } from './types.ts';

/** What begins a line of its own in Markdown: an item, a heading, a row, a quotation, a tag, a rule. */
const OWN_LINE = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\||>|<|---|```|\[[^\]]+\]\s)/;

/** The lines of a paragraph put together: where they break is the editor's doing in all of these. */
function flowing(lines: string[]): string[] {
  const out: string[] = [];
  let fence = '';
  for (const l of lines) {
    const mark = /^\s*(`{3,})/.exec(l)?.[1];
    if (mark) fence = fence ? (mark.length >= fence.length ? '' : fence) : mark;
    const last = out.at(-1);
    // A number that ends a line's words ("a value of" / "20. This") begins no list: one stands after an empty line, or an item.
    const begins = /^\s*\d+[.)]\s/.test(l) ? /^\s*(?:\d+[.)]|[-*+])\s/.test(last ?? '') : OWN_LINE.test(l);
    const goesOn =
      !fence && !mark && !!last?.trim() && !!l.trim() && !begins && !/ {2}$|^#|^\||^\s*```|^---$|^</.test(last);
    if (goesOn) out[out.length - 1] = `${last} ${l.trim()}`;
    else out.push(l);
  }
  return out;
}

const read = async (lines: string[], format: string): Promise<ParsedFile> => ({
  ...(await parseMarkdown(new TextEncoder().encode(flowing(lines).join('\n')))),
  format,
});

/** "<commit>" is a word in these, and a tag in Markdown; within a program's words it is itself in both. */
const bare = (l: string): string =>
  l.replace(/(`+)[^`]+\1|<(?=[\p{L}/!?])(?!https?:|mailto:|<)/gu, (m, tick: string | undefined) => (tick ? m : '\\<'));

const linesOf = (data: Uint8Array): string[] => {
  if (looksBinary(data)) throw new UnsupportedFormat('notText', words.parse.notText);
  return splitLines(decodeText(data).replace(/^\uFEFF/, ''));
};

/** A row of a Markdown table; a bar in a cell is not one between cells. */
const row = (cells: string[]) =>
  `| ${cells
    .map((c) =>
      c
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/(?<!\\)\|/g, '\\|'),
    )
    .join(' | ')} |`;
/** A table with its first row as its head, as Markdown must have one. */
function table(rows: string[][]): string[] {
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width) return [];
  const full = rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')]);
  return ['', row(full[0]!), row(Array<string>(width).fill('---')), ...full.slice(1).map(row), ''];
}
const heading = (level: number, text: string) => ['', `${'#'.repeat(Math.min(6, Math.max(1, level)))} ${text}`, ''];
const indentOf = (l: string) => l.length - l.trimStart().length;
/** The lines after `i` set in from it, with the empty ones among them, and where they end. */
function block(lines: string[], i: number, indent: number): { body: string[]; end: number } {
  let end = i;
  for (let j = i; j < lines.length; j++) {
    if (!lines[j]!.trim()) continue;
    if (indentOf(lines[j]!) <= indent) break;
    end = j + 1;
  }
  const own = lines.slice(i, end);
  const least = Math.min(...own.filter((l) => l.trim()).map(indentOf));
  return { body: own.map((l) => l.slice(least)), end };
}

// ───────────────────────── reStructuredText ─────────────────────────

const RULE = /^([!-/:-@[-`{-~])\1{2,}\s*$/;
/** Directives whose text is part of what the page says, and those that show a program. */
const SAYS =
  /^(?:note|warning|important|tip|hint|caution|danger|attention|error|admonition|seealso|versionadded|versionchanged|deprecated|topic|sidebar|rubric|centered|epigraph|pull-quote|highlights|glossary|container|only|tab|dropdown|figure|image)$/;
const SHOWS =
  /^(?:code|code-block|sourcecode|literalinclude|parsed-literal|math|doctest|testcode|testoutput|prompt|highlight-block|productionlist)$/;

const rstInline = (l: string): string =>
  bare(l)
    // What is escaped is a sign as it is, and an escaped space is none.
    .replace(/\\ /g, '')
    .replace(/\[([#\w*-]+)\]_(?!\w)/g, ' [$1]')
    .replace(/``(.+?)``/g, (_m, c: string) => `\`${c}\``)
    .replace(/:[\w:+.-]+:`([^`<]+?)\s*<[^`>]*>`/g, '$1')
    .replace(/:[\w:+.-]+:`[~!]?([^`]+)`/g, '`$1`')
    .replace(/`([^`<]+?)\s*<(https?:[^`>]+)>`__?/g, '[$1]($2)')
    .replace(/`([^`<]+?)\s*<[^`>]+>`__?/g, '$1')
    .replace(/`([^`]+)`__?(?!\w)/g, '$1')
    .replace(/(?<=\p{L})_(?=[\s.,;:)]|$)/gu, '')
    .replace(/\|([\w][\w .-]*)\|/g, '$1');

/** A table drawn with "+---+" or ruled with "=== ===": its cells, a cell of several lines put together. */
function rstTable(lines: string[], i: number): { rows: string[][]; end: number } | undefined {
  const at = indentOf(lines[i]!);
  if (/^\s*\+(?:[-=]+\+)+\s*$/.test(lines[i]!)) {
    const rows: string[][] = [];
    const cuts = [...lines[i]!.slice(at)].flatMap((c, k) => (c === '+' ? [k] : []));
    let open: string[] | undefined;
    let j = i + 1;
    for (; j < lines.length && /^\s*[+|]/.test(lines[j]!); j++) {
      const l = lines[j]!.slice(at);
      if (/^\+[-=+]*$/.test(l.trim()) || /^\+[-=]+\+/.test(l)) {
        if (open) rows.push(open);
        open = undefined;
        continue;
      }
      const cells = cuts.slice(1).map((c, k) => l.slice(cuts[k]! + 1, c).trim());
      open = open ? open.map((c, k) => [c, cells[k]].filter(Boolean).join(' ')) : cells;
    }
    if (open) rows.push(open);
    return { rows, end: j };
  }
  if (/^\s*={2,}(?:\s+={2,})+\s*$/.test(lines[i]!)) {
    const starts = [...lines[i]!.matchAll(/={2,}/g)].map((m) => m.index);
    const rows: string[][] = [];
    let rules = 1;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j]!;
      if (/^\s*={2,}(?:\s+={2,})*\s*$/.test(l)) {
        // The third rule closes the table; a table without a head has two, and an empty line after the second.
        if (++rules === 3 || !lines[j + 1]?.trim()) {
          j++;
          break;
        }
        continue;
      }
      if (/^\s*-{2,}(?:\s+-{2,})*\s*$/.test(l) || !l.trim()) continue;
      const cells = starts.map((s, k) => l.slice(s, starts[k + 1]).trim());
      if (cells[0] || !rows.length) rows.push(cells);
      else rows[rows.length - 1] = rows.at(-1)!.map((c, k) => [c, cells[k]].filter(Boolean).join(' '));
    }
    return { rows, end: j };
  }
  return undefined;
}

/** What a page says a label by, where the label stands over a heading of this page: the heading. */
function labelled(lines: string[]): string[] {
  const names = new Map<string, string>();
  for (const [i, l] of lines.entries()) {
    const label = /^\.\.\s+_`?([^:`]+)`?:\s*$/.exec(l)?.[1];
    if (!label) continue;
    let j = i + 1;
    while (j < lines.length && (!lines[j]!.trim() || /^\.\.\s+_/.test(lines[j]!) || RULE.test(lines[j]!))) j++;
    if (lines[j] && RULE.test(lines[j + 1] ?? '')) names.set(label.toLowerCase(), lines[j]!.trim().replace(/`/g, ''));
  }
  return names.size
    ? lines.map((l) =>
        l.replace(/:(?:ref|numref):`([^`<]+)`/g, (m, to: string) => names.get(to.trim().toLowerCase()) ?? m),
      )
    : lines;
}

const SINCE: Record<string, string> = {
  versionadded: 'Added in',
  versionchanged: 'Changed in',
  deprecated: 'Deprecated since',
};

export function rstToMarkdown(lines: string[]): string[] {
  const out: string[] = [];
  /** The signs that rule headings, in the order they are first met: each is a level below the one before it. */
  const levels: string[] = [];
  const levelOf = (sign: string) => {
    if (!levels.includes(sign)) levels.push(sign);
    return levels.indexOf(sign) + 1;
  };
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    const next = lines[i + 1];
    // A heading: a rule under it, or over and under it.
    if (RULE.test(l) && next?.trim() && lines[i + 2]?.trim() === l.trim()) {
      out.push(...heading(levelOf(`${l[0]}${l[0]}`), rstInline(next.trim())));
      i += 3;
      continue;
    }
    if (
      l.trim() &&
      indentOf(l) === 0 &&
      next &&
      RULE.test(next) &&
      next.trim().length >= Math.min(l.trim().length, 4)
    ) {
      out.push(...heading(levelOf(next[0]!), rstInline(l.trim())));
      i += 2;
      continue;
    }
    const drawn = rstTable(lines, i);
    if (drawn) {
      out.push(...table(drawn.rows.map((r) => r.map(rstInline))));
      i = drawn.end;
      continue;
    }
    const directive = /^(\s*)\.\.\s+(?:\|[^|]+\|\s+)?([\w:-]+)::\s*(.*)$/.exec(l);
    if (directive) {
      const [, pad, name = '', arg = ''] = directive;
      const { body, end } = block(lines, i + 1, pad!.length);
      let k = 0;
      const options: string[] = [];
      while (k < body.length && /^:[\w-]+:/.test(body[k]!)) options.push(body[k++]!);
      const rest = body.slice(k);
      const kind = name.toLowerCase();
      if (kind === 'list-table') {
        const rows: string[][] = [];
        for (const b of rest) {
          const first = /^\*\s+-\s?(.*)$/.exec(b);
          const cell = /^\s+-\s?(.*)$/.exec(b);
          if (first) rows.push([first[1]!]);
          else if (cell && rows.length) rows.at(-1)!.push(cell[1]!);
          else if (b.trim() && rows.length) rows.at(-1)!.push(`${rows.at(-1)!.pop() ?? ''} ${b.trim()}`);
        }
        out.push(arg, ...table(rows.map((r) => r.map(rstInline))));
      } else if (kind === 'csv-table') {
        const cells = (b: string) =>
          [...b.matchAll(/\s*(?:"((?:[^"]|"")*)"|([^,]*))(?:,|$)/g)].map((m) => m[1] ?? m[2] ?? '').slice(0, -1);
        const head = options.map((o) => /^:header:\s*(.*)$/.exec(o)?.[1]).find(Boolean);
        out.push(
          arg,
          ...table(
            [...(head ? [cells(head)] : []), ...rest.filter((b) => b.trim()).map(cells)].map((r) => r.map(rstInline)),
          ),
        );
      } else if (kind === 'table') out.push(arg, ...rstToMarkdown(rest));
      else if (SHOWS.test(kind)) out.push('', `\`\`\`${/^[\w+-]+$/.test(arg) ? arg : ''}`, ...rest, '```', '');
      else if (kind === 'image' || kind === 'figure') {
        const alt = options.map((o) => /^:alt:\s*(.*)$/.exec(o)?.[1]).find(Boolean);
        out.push('', ...(alt ? [alt] : []), ...rstToMarkdown(rest), '');
      } else if (SAYS.test(kind)) {
        const since = SINCE[kind];
        const said = rstInline(since ? `${since} ${arg}${rest.length ? ':' : ''}` : arg);
        out.push('', ...(arg ? (since ? [said] : [said, '']) : []), ...rstToMarkdown(rest), '');
      } else if (/^(?:py|js|c|cpp|rst|std|http)?:?[\w-]+$/.test(kind) && /[([.]/.test(arg)) {
        // What a program offers, by its name, and what is said of it.
        out.push('', `\`${arg}\``, '', ...rstToMarkdown(rest), '');
      }
      i = end;
      continue;
    }
    // A footnote says something; a target, a substitution and a remark to the writer do not.
    const note = /^\.\.\s+\[([^\]]+)\]\s+(.*)$/.exec(l);
    if (note) {
      out.push(`[${note[1]}] ${rstInline(note[2]!)}`);
      i++;
      continue;
    }
    if (/^\s*\.\.(?:\s|$)/.test(l)) {
      i = Math.max(i + 1, block(lines, i + 1, indentOf(l)).end);
      continue;
    }
    if (RULE.test(l) && !lines[i - 1]?.trim() && !next?.trim()) {
      out.push('', '---', '');
      i++;
      continue;
    }
    // "::" at a line's end: what is set in after it is a program, or what a screen shows.
    const shows = /^(.*?)(:?):\s*$/.exec(l);
    if (/::\s*$/.test(l) && shows) {
      const { body, end } = block(lines, i + 1, indentOf(l));
      const said = l.replace(/::\s*$/, '').trimEnd();
      if (said.trim()) out.push(`${rstInline(said)}:`);
      if (body.length) out.push('', '```', ...body, '```', '');
      i = Math.max(end, i + 1);
      continue;
    }
    // A term, and what it is set in under it.
    if (
      l.trim() &&
      next?.trim() &&
      indentOf(next) > indentOf(l) &&
      !OWN_LINE.test(l) &&
      !lines[i - 1]?.trim() &&
      !/^\s*[:|]/.test(l)
    ) {
      const { body, end } = block(lines, i + 1, indentOf(l));
      const [first = '', ...rest] = rstToMarkdown(body);
      out.push(`${rstInline(l.trim())}${/[:.,;!?]$/.test(l.trim()) ? '' : ':'} ${first}`.trimEnd(), ...rest, '');
      i = end;
      continue;
    }
    const field = /^:([\w][\w -]*):\s+(.*)$/.exec(l);
    if (field) {
      out.push(`${field[1]}: ${rstInline(field[2]!)}  `);
      i++;
      continue;
    }
    out.push(
      rstInline(l)
        .replace(/^(\s*)#\.\s/, '$11. ')
        .replace(/^(\s*)\|\s(.*)$/, '$1$2  '),
    );
    i++;
  }
  return out;
}

// ───────────────────────── AsciiDoc ─────────────────────────

const adocInline = (l: string): string =>
  bare(l)
    .replace(/image::?[^[\s]+\[([^\],]*)[^\]]*\]/g, '$1')
    .replace(/(?:link:|(?=https?:))([^\s[\]]+)\[([^\]]*)\]/g, (_m, to: string, shown: string) => {
      const said = shown.replace(/,?\s*(?:window|role|opts)=.*$/, '').replace(/\^$/, '');
      return /^https?:/.test(to) ? `[${said || to}](${to})` : said;
    })
    .replace(/<<([^,>]+)(?:,\s*([^>]+))?>>/g, (_m, to: string, shown?: string) => shown ?? to)
    .replace(/xref:([^[\s]+)\[([^\]]*)\]/g, (_m, to: string, shown: string) => shown || to)
    .replace(/(?:kbd|btn|menu):\S*?\[([^\]]*)\]/g, '$1')
    .replace(/footnote:\w*\[([^\]]*)\]/g, ' ($1)')
    .replace(/\[\[[^\]]+\]\]|\[#[^\]]+\](?=#)/g, '')
    .replace(/`\+?([^`]+?)\+?`/g, '`$1`')
    .replace(/(?<![*\w])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![*\w])/g, '**$1**')
    .replace(/\s\+$/, '  ');

/** What is told of, and what is told of it: "-e, --edit:: Open the message first". */
const TERM = /^(\S.*?)::+(?:\s+(.*))?$/;

export function adocToMarkdown(lines: string[]): string[] {
  const out: string[] = [];
  const named = new Map<string, string>();
  const fill = (l: string) => l.replace(/\{([\w-]+)\}/g, (m, n: string) => named.get(n) ?? m);
  let shown = '';
  for (let i = 0; i < lines.length; i++) {
    const l = fill(lines[i]!);
    const attribute = /^:!?([\w-]+)!?:\s*(.*)$/.exec(l);
    if (attribute) {
      named.set(attribute[1]!, attribute[2]!);
      continue;
    }
    if (/^\/\/\/\/+\s*$/.test(l)) {
      while (++i < lines.length && !/^\/\/\/\/+\s*$/.test(lines[i]!));
      continue;
    }
    if (/^\/\/(?!\/)|^(?:include|ifdef|ifndef|ifeval|endif|toc)::/.test(l)) continue;
    // The older way of a title: a rule under it, as long as it is.
    const under = lines[i + 1] ?? '';
    const level = ['=', '-', '~', '^', '+'].indexOf(under[0] ?? '') + 1;
    const rules = /^([=~^+-])\1+\s*$/.test(under) && Math.abs(under.trim().length - l.trim().length) <= 2;
    if (level && rules && /[\p{L}\p{N}]/u.test(l) && !lines[i - 1]?.replace(/^\[.*\]\s*$/, '').trim()) {
      out.push(...heading(level, adocInline(l.trim())));
      i++;
      continue;
    }
    const head = /^(={1,6})\s+(\S.*)$/.exec(l);
    if (head) {
      out.push(...heading(head[1]!.length, adocInline(head[2]!)));
      continue;
    }
    const fence = /^(-{4,}|\.{4,}|```.*)\s*$/.exec(l);
    if (fence) {
      const body: string[] = [];
      const closes = fence[1]!.startsWith('```') ? '```' : fence[1]!;
      while (++i < lines.length && lines[i]!.trim() !== closes) body.push(lines[i]!.replace(/\s*<\d+>\s*$/, ''));
      out.push('', `\`\`\`${shown}`, ...body, '```', '');
      shown = '';
      continue;
    }
    if (/^[|,:!]={3,}\s*$/.test(l)) {
      const cells: string[] = [];
      let width = 0;
      const body: string[] = [];
      while (++i < lines.length && !/^[|,:!]={3,}\s*$/.test(lines[i]!)) body.push(fill(lines[i]!));
      for (const b of body) {
        const parts = b.split(/(?:^|\s+|(?<=\s))(?:\d*(?:\.\d+)?[+*])?[<^>.]*[aehlmsd]?\|/);
        if (!/\|/.test(b)) {
          if (b.trim() && cells.length) cells[cells.length - 1] = `${cells.at(-1)} ${b.trim()}`;
          continue;
        }
        const own = parts.slice(1);
        // The head stands on one line: as many cells as it has, every row has.
        if (!width) width = own.length;
        if (parts[0]?.trim() && cells.length) cells[cells.length - 1] = `${cells.at(-1)} ${parts[0].trim()}`;
        cells.push(...own.map((c) => c.trim()));
      }
      const rows: string[][] = [];
      for (let k = 0; k < cells.length; k += Math.max(1, width)) rows.push(cells.slice(k, k + Math.max(1, width)));
      out.push(...table(rows.map((r) => r.map(adocInline))));
      continue;
    }
    // What a block is ("[source,java]", "[NOTE]"), and the signs around one, say nothing of their own.
    const attrs = /^\[([^\]]*)\]\s*$/.exec(l);
    if (attrs) {
      shown = /^source\s*,\s*([\w+-]+)/.exec(attrs[1]!)?.[1] ?? '';
      continue;
    }
    if (/^(?:={4,}|\*{4,}|_{4,}|-{2}|\+{4,}|\+)\s*$/.test(l)) {
      out.push('');
      continue;
    }
    const titled = /^\.([^\s.].*)$/.exec(l);
    const item = /^(\*{1,5}|\.{1,5}|-)\s+(\S.*)$/.exec(l);
    if (item && !titled) {
      const depth = item[1] === '-' ? 1 : item[1]!.length;
      out.push(`${'   '.repeat(depth - 1)}${item[1]![0] === '.' ? '1.' : '-'} ${adocInline(item[2]!)}`);
      continue;
    }
    const term = TERM.exec(l);
    if (titled) out.push('', adocInline(titled[1]!), '');
    else if (term) {
      // Several names of one thing, one under the other, are said together: "-e, --edit: …".
      const names = [term[1]!];
      let said = term[2] ?? '';
      while (!said) {
        const more = TERM.exec(lines[i + 1] ?? '');
        if (!more) break;
        names.push(more[1]!);
        said = more[2] ?? '';
        i++;
      }
      out.push('', `${names.map(adocInline).join(', ')}: ${adocInline(said)}`.trimEnd());
    } else out.push(adocInline(l));
  }
  return out;
}

// ───────────────────────── Org ─────────────────────────

const orgInline = (l: string): string =>
  bare(l)
    .replace(/\[\[([^\]]+)\]\[([^\]]+)\]\]/g, (_m, to: string, shown: string) =>
      /^https?:/.test(to) ? `[${shown}](${to})` : shown,
    )
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/(?<![\w=~])[=~]([^\s=~][^=~\n]*?)[=~](?![\w=~])/g, '`$1`')
    .replace(/(?<![\w*])\*([^\s*][^*\n]*?)\*(?![\w*])/g, '**$1**');

export function orgToMarkdown(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const begins = /^\s*#\+begin_(\w+)\s*(\S*)/i.exec(l);
    if (begins) {
      const body: string[] = [];
      while (++i < lines.length && !/^\s*#\+end_/i.test(lines[i]!)) body.push(lines[i]!);
      if (/^(?:src|example|export|verse)$/i.test(begins[1]!)) out.push('', `\`\`\`${begins[2]}`, ...body, '```', '');
      else out.push('', ...orgToMarkdown(body), '');
      continue;
    }
    const title = /^#\+title:\s*(.+)$/i.exec(l);
    if (title) {
      out.push(...heading(1, orgInline(title[1]!)));
      continue;
    }
    if (/^\s*#(?:\+|\s|$)/.test(l)) continue;
    if (/^\s*:(?:PROPERTIES|LOGBOOK):\s*$/i.test(l)) {
      while (++i < lines.length && !/^\s*:END:\s*$/i.test(lines[i]!));
      continue;
    }
    const head = /^(\*+)\s+(?:(TODO|DONE)\s+)?(?:\[#\w\]\s+)?(.+?)(?:\s+:[\w@:]+:)?\s*$/.exec(l);
    if (head) {
      out.push(...heading(head[1]!.length, `${orgInline(head[3]!)}${head[2] ? ` (${head[2]})` : ''}`));
      continue;
    }
    if (/^\s*\|/.test(l)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]!); i++)
        if (!/^\s*\|[-+]+\|?\s*$/.test(lines[i]!))
          rows.push(
            lines[i]!.trim()
              .replace(/^\||\|$/g, '')
              .split('|'),
          );
      i--;
      out.push(...table(rows.map((r) => r.map(orgInline))));
      continue;
    }
    out.push(orgInline(l));
  }
  return out;
}

// ───────────────────────── notebooks ─────────────────────────

interface Notebook {
  metadata?: { kernelspec?: { language?: string }; language_info?: { name?: string }; title?: string };
  cells?: Cell[];
  worksheets?: Array<{ cells?: Cell[] }>;
}
interface Cell {
  cell_type?: string;
  source?: string | string[];
  input?: string | string[];
  level?: number;
  outputs?: Array<{ text?: string | string[]; data?: Record<string, string | string[]> } & Record<string, unknown>>;
}
/** Lines kept of what one cell printed: a run of a program can print without end. */
const PRINTED = 40;

function notebookToMarkdown(data: Uint8Array): string {
  const book = JSON.parse(decodeText(data)) as Notebook;
  const joined = (v: unknown): string => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '');
  const language = book.metadata?.language_info?.name ?? book.metadata?.kernelspec?.language ?? '';
  const fenced = (said: string, of = '') => `\n\`\`\`\`${of}\n${said.replace(/\n+$/, '')}\n\`\`\`\`\n`;
  const out: string[] = [];
  for (const c of book.cells ?? book.worksheets?.flatMap((w) => w.cells ?? []) ?? []) {
    const said = joined(c.source ?? c.input);
    if (c.cell_type === 'heading') out.push(`\n${'#'.repeat(Math.min(6, c.level ?? 1))} ${said}\n`);
    else if (c.cell_type === 'code') {
      if (said.trim()) out.push(fenced(said, language));
      for (const o of c.outputs ?? []) {
        const picture = ['image/png', 'image/jpeg'].find((m) => o.data?.[m] ?? o[m.slice(6)]);
        const html = joined(o.data?.['text/html'] ?? o.html);
        const plain = joined(o.text ?? o.data?.['text/plain']);
        if (picture) {
          out.push(
            `\n<img src="data:${picture};base64,${joined(o.data?.[picture] ?? o[picture.slice(6)]).replace(/\s/g, '')}" alt="">\n`,
          );
        } else if (/<table\b/i.test(html))
          out.push(`\n<div>${(/<table[\s\S]*<\/table>/i.exec(html)?.[0] ?? '').replace(/\n\s*/g, '')}</div>\n`);
        else if (plain.trim()) {
          const lines = plain.replace(/\n+$/, '').split('\n');
          out.push(fenced(lines.length > PRINTED ? [...lines.slice(0, PRINTED), '…'].join('\n') : lines.join('\n')));
        }
      }
    } else out.push(`\n${said}\n`);
  }
  return out.join('\n');
}

export const parseRst = async (data: Uint8Array) => read(rstToMarkdown(labelled(linesOf(data))), 'rst');
export const parseAdoc = async (data: Uint8Array) => read(adocToMarkdown(linesOf(data)), 'adoc');
export const parseOrg = async (data: Uint8Array) => read(orgToMarkdown(linesOf(data)), 'org');
export const parseNotebook = async (data: Uint8Array): Promise<ParsedFile> => ({
  ...(await parseMarkdown(new TextEncoder().encode(notebookToMarkdown(data)))),
  format: 'ipynb',
});
