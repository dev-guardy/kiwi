/**
 * The code on a page, while the page is written and checked.
 *
 * The checks weigh a page a line at a time: a line that cites nothing goes, one that looks like an item of a list is
 * given the citation of the line above it. Done to a block of code they took its first line away ("spec:", which cites
 * nothing) and put marks among the rest, and a page showed its reader a command that would not run. So a block stands
 * aside, as one line that states nothing, until the page is finished.
 *
 * It is held to more than a line is, and by code. A writer who copies a file of settings out of a passage loses the
 * indents, shortens a remark or adds a setting it thinks is missing. A block that is mostly one of a source's is
 * therefore shown as the source has it, from its first line of it to its last; one put together of lines that all stand
 * in the passages stays as it was written; and one no passage has is not shown. The line that leads to it cites the
 * passage, whatever was written behind the fence, where a citation would keep the block from ending.
 */
import { BLOCK_LINE, codeOf, fencesOf } from '../../util/code.ts';
import { scriptOf } from '../../util/text.ts';
import { support } from '../amend.ts';
import { hasContact } from '../claims.ts';
import { citedIds, sentencesOf } from '../markup.ts';
import { exempt } from './lines.ts';
import type { Ev } from './types.ts';

type Passage = Pick<Ev, 'id' | 'text'> & Partial<Pick<Ev, 'role'>>;

/** A line put on a page by code, and the words of the passage it stands on. */
export interface Put {
  line: string;
  id: string;
  quote: string;
}

/** A paragraph parted to let the code between its sentences. */
export interface Cut {
  line: string;
  parts: string[];
}

export interface PageCode {
  /** A text as it stands, each of its blocks on a line of one token. The same block has the same token wherever it is. */
  hold: (text: string) => string;
  /** The same of what a writer just wrote, whose citations are still the numbers of `sources`: its blocks held to the passages. */
  settle: (text: string, sources: ReadonlyArray<{ id: string }>) => string;
  /** The blocks put back. */
  back: (text: string) => string;
  /** The lines of the block a line keeps the place of; none for any other line. */
  linesOf: (line: string) => string[];
  /** The text with the lines of each block cited to the passages that have them: what of its sources a page carries. */
  told: (text: string) => string;
  /**
   * The text with the line that leads to each block citing a passage the block stands in, where it cites none of them:
   * that a block is a source's is known, whatever the line's own words are. `theirs` are lines a person wrote, left alone.
   */
  led: (text: string, theirs: (line: string) => boolean) => { text: string; put: Put[] };
  /**
   * The text with the blocks of the passages it owes (`owed`) that it leaves out, each after the line that says most of
   * what stands over it in the passage. Asked for what it left out, a writer told of a program instead of showing it
   * ("the container has the command `sleep 1800`").
   */
  completed: (text: string, owed: readonly Passage[]) => { text: string; put: Put[] };
  /**
   * The text with each block behind a paragraph moved up to the sentence that leads to it in its passage. A writer makes
   * one paragraph of five lines of a manual, and stands their three programs in a row beneath it. `cut` are the
   * paragraphs that were parted for it, and what each became; `theirs` are lines a person wrote, left alone.
   */
  placed: (text: string, theirs: (line: string) => boolean) => { text: string; cut: Cut[] };
  /** A line of the page before: its block as the passages have it now, or nothing where none does any more. */
  renewed: (line: string) => string[];
  /** Blocks of a writer that no passage has. */
  dropped: () => number;
}

interface Source {
  id: string;
  lang: string;
  lines: string[];
  /** The words over it in its passage. */
  over: string;
}
interface Block {
  /** With its fences, as it stands on the page. */
  text: string;
  lines: string[];
  lang: string;
}

const TOKEN = /^(\s*)\uE010(\d+)\uE011(.*)$/;
const FENCE_OPENS = /^(\s*)(?:(?:[-*+]|\d{1,2}[.)])\s+)?(`{3,}|~{3,})([^`]*)$/;
/** The citations a writer puts to a line: "[S3]", "[S3, S7]". */
const LOCAL = /\s*\[@?S\d+[^\][\n]{0,40}\]/g;
const CITES = /\s*\[@[a-z0-9_]+\]/g;
/** Words written on behind the end of a block, and its citation: "```[S5] This will not work:". */
const GOES_ON = /^([ \t]*(?:`{3,}|~{3,})[ \t]*(?:\[@?[a-zS][^\][\n]{0,40}\][ \t]*)+)(?=\S)/gm;
/** "…", "# ...", "// …": where a writer left lines out. */
const LEFT_OUT = /^\s*(?:#|\/\/|--|;|\/\*|<!--)?\s*(?:\.{3}|…)\s*(?:\*\/|-->)?\s*$/;
/** An address that is nobody's: those kept for examples, and the one a repository is fetched by. */
const NOBODY = /[\w.+%-]+@(?:[\w-]+\.)*(?:example(?:\.(?:com|org|net|edu))?|test|invalid|localhost)\b|\bgit@[\w.-]+/gi;

/** How much of a writer's block one of a source's has to hold for it to be that one. */
const MOSTLY = 0.6;
/** How many times the lines a writer took a source's block may run to between them; past it the writer picked lines. */
const PICKED = 2;
const PICKED_LINES = 6;
/** The longest block put on a page by code, in lines, and the longest line put over it. */
const LONGEST = 80;
const LEAD_LONGEST = 200;
/** How much of the line over a block one of the page's says for it to lead to the block there too. */
const TOLD = 0.6;
/** How much of a sentence that line says for the sentence to be out of it. */
const OUT_OF = 0.8;
/** How much of a program a block out of another source shows for the two to be one. */
const ALIKE = 0.8;

const close = (line: string): string => line.replace(/\s+/g, '');
const written = (lines: readonly string[]): number => lines.filter((l) => l.trim()).length;
const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;

/** Lines without the indent they share, nor the empty ones around them. */
function dedented(lines: readonly string[]): string[] {
  const from = lines.findIndex((l) => l.trim());
  const to = lines.findLastIndex((l) => l.trim());
  const own = lines.slice(Math.max(0, from), to + 1).map((l) => l.trimEnd());
  const least = Math.min(...own.filter(Boolean).map(indentOf));
  return own.map((l) => l.slice(least));
}

/** The lines of `a` found in `b`, in order: for each its place there, or -1. The longest such run of pairs. */
function aligned(a: readonly string[], b: readonly string[]): number[] {
  const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let k = b.length - 1; k >= 0; k--)
      best[i]![k] = a[i] && a[i] === b[k] ? best[i + 1]![k + 1]! + 1 : Math.max(best[i + 1]![k]!, best[i]![k + 1]!);
  const out: number[] = [];
  for (let i = 0, k = 0; i < a.length; i++) {
    while (k < b.length && a[i] !== b[k] && best[i]![k + 1] === best[i]![k] && best[i]![k]! > best[i + 1]![k]!) k++;
    if (k < b.length && a[i] && a[i] === b[k] && best[i]![k] === best[i + 1]![k + 1]! + 1) out.push(k++);
    else out.push(-1);
  }
  return out;
}

/** The blocks of code in the passages, each with the passage it stands in. */
const blocksIn = (passages: readonly Passage[]): Source[] =>
  passages.flatMap((p) => {
    const lines = p.text.split('\n');
    const code = fencesOf(lines);
    return [...new Set(code)].flatMap((f) => {
      if (!f) return [];
      // Past other code, and what the page of a manual shows it to come to.
      const over = lines.findLast((l, i) => i > 0 && i < f.from && !code[i] && l.trim() && !/^\s*\|/.test(l)) ?? '';
      const lang = codeOf(`${f.opens}\n\`\`\``).lang;
      return [{ id: p.id, lang, lines: lines.slice(f.from + 1, f.to), over }];
    });
  });

/**
 * How far a line leads to what stands under the words `over` in a passage: whether a sentence of it is out of them, and
 * how much of them one says. A sentence at a time, since a paragraph long enough has most letters of anything.
 */
function saysOf(over: string, line: string): number {
  if (!over) return 0;
  return Math.max(
    0,
    ...sentencesOf(line)
      .filter((s) => /\p{L}{2}/u.test(s))
      .map((s) => (support(s, over) >= OUT_OF ? 1 : 0) + support(over, s)),
  );
}

/** A program letter by letter, but for the indent all of it has. */
const exactly = (lines: readonly string[]): string => dedented(lines).join('\n');

/**
 * `now` are the passages the page is written from, those that may be shown word for word; `before` the clauses as they
 * read when the page before was written.
 */
export function pageCode(now: readonly Passage[], before: readonly Passage[] = []): PageCode {
  const passages = [...now.filter((p) => p.role !== 'old'), ...now.filter((p) => p.role === 'old')];
  const sources = blocksIn(passages);
  const older = blocksIn(before);
  const closeLines = passages.map((p) => ({ id: p.id, all: close(p.text), lines: p.text.split('\n') }));
  const blocks: Block[] = [];
  const at = new Map<string, number>();
  let lost = 0;

  const keep = (block: Block): string => {
    if (!at.has(block.text)) at.set(block.text, blocks.push(block) - 1);
    return `\uE010${at.get(block.text)}\uE011`;
  };
  const made = (lines: readonly string[], lang: string): Block => {
    const own = dedented(lines);
    const longest = Math.max(2, ...own.map((l) => /`{3,}/.exec(l)?.[0].length ?? 0));
    const fence = '`'.repeat(longest + 1);
    return { text: [`${fence}${lang}`, ...own, fence].join('\n'), lines: own, lang };
  };
  const blockAt = (line: string): Block | undefined => blocks[Number(TOKEN.exec(line)?.[2] ?? -1)];

  /** The passages that have these lines between them, the one with most of them first; undefined where one is in none. */
  const holders = (lines: readonly string[]): string[] | undefined => {
    let left = [...new Set(lines.filter((l) => l.trim() && !LEFT_OUT.test(l)).map(close))];
    const out: string[] = [];
    while (left.length) {
      const [best] = closeLines
        .map((p) => ({ id: p.id, has: left.filter((l) => p.all.includes(l)) }))
        .sort((a, b) => b.has.length - a.has.length);
      if (!best?.has.length) return undefined;
      out.push(best.id);
      left = left.filter((l) => !best.has.includes(l));
    }
    return out.length ? out : undefined;
  };

  /** The block of a source these lines are, as far as they are one, and the part of it they take. */
  const taken = (lines: readonly string[], whole: boolean): { of: Source; lines: string[] } | undefined => {
    const mine = lines.map(close);
    const count = written(lines);
    // Two of a source's may differ in their empty lines alone: "this works", "this does not".
    const empty = (all: readonly string[]) => all.length - written(all);
    const off = (of: Source) => Math.abs(empty(of.lines) - empty(lines));
    let best: { of: Source; places: number[]; found: number } | undefined;
    for (const of of sources) {
      const has = new Set(of.lines.map(close));
      if (mine.filter((l) => l && has.has(l)).length < count * MOSTLY) continue;
      const places = aligned(mine, of.lines.map(close));
      const found = places.filter((k) => k >= 0).length;
      if (found < count * MOSTLY) continue;
      if (!best || found > best.found || (found === best.found && off(of) < off(best.of))) best = { of, places, found };
    }
    if (!best) return undefined;
    if (whole) return { of: best.of, lines: best.of.lines };
    const { of, places } = best;
    const matched = places.filter((k) => k >= 0);
    // Lines it has otherwise before the first of them or after the last stand in the source otherwise as well.
    const above = written(lines.slice(0, places.indexOf(matched[0]!)));
    const below = written(lines.slice(places.lastIndexOf(matched.at(-1)!) + 1));
    const run = of.lines.slice(Math.max(0, matched[0]! - above), matched.at(-1)! + 1 + below);
    if (written(run) <= count * PICKED + PICKED_LINES) return { of, lines: run };
    return {
      of,
      lines: places.flatMap((k, i) => (k >= 0 ? [of.lines[k]!] : LEFT_OUT.test(lines[i]!) ? [lines[i]!] : [])),
    };
  };

  const origins = new Map<Block, Source | undefined>();
  const originOf = (block: Block): Source | undefined => {
    if (!origins.has(block)) origins.set(block, taken(block.lines, false)?.of);
    return origins.get(block);
  };

  /**
   * Whether blocks on a page show a program of a passage. Three manifests beside one another have most of their lines
   * in common, so a block speaks for the one it was taken from, and for others by the lines that one does not have.
   */
  const shows = (on: readonly Block[], program: Source): boolean => {
    const count = written(program.lines);
    const whole = `\n${exactly(program.lines)}\n`;
    const told = new Set<string>();
    for (const b of on) {
      if (`\n${exactly(b.lines)}\n`.includes(whole)) return true;
      const of = originOf(b);
      const has = new Set(b.lines.map(close));
      const shared = program.lines.filter((l) => l.trim() && has.has(close(l))).length;
      if (of && of.id !== program.id && shared >= count * ALIKE) return true;
      const others = new Set(of && exactly(of.lines) !== exactly(program.lines) ? of.lines.map(close) : []);
      for (const l of has) if (!others.has(l)) told.add(l);
    }
    return program.lines.filter((l) => l.trim() && told.has(close(l))).length * 2 >= count;
  };

  /** The sentence of a paragraph a block belongs behind, by the words over it in its passage; -1 where none says them. */
  const behind = (block: Block, sentences: readonly string[]): number => {
    const over = originOf(block)?.over;
    if (!over) return -1;
    const says = sentences.map((s) => saysOf(over, s));
    const most = Math.max(...says);
    // The last that is out of them: the one the passage goes from to its program.
    const last = says.findLastIndex((n) => n >= 1);
    return last >= 0 ? last : most >= TOLD ? says.indexOf(most) : -1;
  };

  /** A line put together by a writer, with the spaces of the passage it is a line of. */
  const spaced = (line: string): string => {
    const own = close(line);
    for (const p of closeLines) {
      const same = own && p.all.includes(own) ? p.lines.find((l) => close(l) === own) : undefined;
      if (same) return ' '.repeat(indentOf(line)) + same.trim();
    }
    return line;
  };
  const nobodys = (line: string) => !hasContact(line.replace(NOBODY, ' '));

  /** A writer's block as the page may show it, with the passages it stands in. */
  const settled = (
    lines: readonly string[],
    lang: string,
    whole = false,
  ): { block: Block; ids: string[] } | undefined => {
    // The writer cites as it goes, inside a block too; a line that has such marks in its source keeps them.
    const own = lines.map((l) => (holders([l]) ? l : l.replace(LOCAL, '')));
    if (!written(own)) return undefined;
    const source = taken(own, whole);
    if (source) {
      const shown = source.lines.filter(nobodys);
      return written(shown) ? { block: made(shown, source.of.lang || lang), ids: [source.of.id] } : undefined;
    }
    const ids = holders(own);
    return ids && { block: made(own.filter(nobodys).map(spaced), lang), ids };
  };

  /** Whether a line may lead to a block and cite its passage: words, and no row, heading or passage shown whole. */
  const leads = (line: string) => !!line.trim() && !/^\s*(?:#{1,6}\s|\||>|\{\{)/.test(line) && !BLOCK_LINE.test(line);

  /**
   * Each block of a text, made what `change` says; `undefined` takes it out. A fence nothing closes is no block. What a
   * block is to be cited with goes to the line that leads to it, or to the one after it.
   */
  const each = (
    text: string,
    change: (lines: string[], lang: string, whole: string[]) => { token: string; cites?: string } | undefined,
    apart = false,
  ): string => {
    if (!/```|~~~/.test(text)) return text;
    const lines = text.replace(GOES_ON, '$1\n\n').split('\n');
    const out: string[] = [];
    let owed = '';
    // A line that states nothing needs no source to be weighed against, and is given it when the page is done (led).
    const cite = (line: string, marks: string) =>
      /\[@?S\d|\[@/.test(line) || exempt(line, undefined) ? line : `${line.trimEnd()}${marks}`;
    for (let i = 0; i < lines.length; i++) {
      const [, indent, fence, told] = FENCE_OPENS.exec(lines[i]!) ?? [];
      // A citation behind a fence would keep it from ending the block.
      const ends = (l: string) => {
        const bare = l.replace(LOCAL, '').replace(CITES, '').trim();
        return !!fence && bare.startsWith(fence) && !bare.replaceAll(fence[0]!, '');
      };
      const to = fence ? lines.findIndex((l, k) => k > i && ends(l)) : -1;
      if (to < 0) {
        const line = lines[i]!;
        if (/^\s*#{1,6}\s/.test(line)) owed = '';
        out.push(owed && leads(line) ? cite(line, owed) : line);
        if (leads(line)) owed = '';
        continue;
      }
      const block = lines.slice(i, to + 1);
      const put = change(
        block.slice(1, -1).map((l) => l.slice(Math.min(indent!.length, indentOf(l)))),
        /^[\w+#-]+/.exec(told!.trim())?.[0] ?? '',
        [...block.slice(0, -1), block.at(-1)!.replace(LOCAL, '').replace(CITES, '').trimEnd()],
      );
      const behind = (block.at(-1)!.match(CITES) ?? []).join('');
      i = to;
      if (!put) continue;
      const cites = put.cites ?? behind;
      if (cites) {
        const above = out.findLastIndex((l) => l.trim());
        if (above >= 0 && leads(out[above]!)) out[above] = cite(out[above]!, cites);
        else owed = cites;
      }
      if (apart && out.at(-1)?.trim()) out.push('');
      out.push(`${indent}${put.token}`);
      if (apart && lines[i + 1]?.trim()) out.push('');
    }
    return out.join('\n');
  };

  return {
    hold: (text) => each(text, (lines, lang, whole) => ({ token: keep({ text: whole.join('\n'), lines, lang }) })),
    settle: (text, of) => {
      const number = new Map(of.map((e, i) => [e.id, i + 1]));
      return each(
        text,
        (lines, lang) => {
          const s = settled(lines, lang);
          if (!s) {
            if (written(lines)) lost++;
            return undefined;
          }
          const cites = s.ids.flatMap((id) => (number.has(id) ? [`[S${number.get(id)}]`] : [])).join('');
          return { token: keep(s.block), cites };
        },
        true,
      );
    },
    back: (text) => {
      if (!text.includes('\uE010')) return text;
      const lines = text.split('\n');
      return lines
        .map((line, i) => {
          const block = blockAt(line);
          if (!block) return line;
          // In an item it is set in as the item's words are; the item gone, it would be read as text set in.
          const above = lines.slice(0, i).findLast((l) => l.trim()) ?? '';
          const inItem = /^\s*(?:[-*+]|\d{1,2}[.)])\s|^\s{2,}\S/.test(above);
          const indent = inItem ? TOKEN.exec(line)![1]! : '';
          const own = block.text.split('\n');
          const has = indentOf(own[0]!);
          return own.map((l) => (l.trim() ? indent + l.slice(Math.min(has, indentOf(l))) : l)).join('\n');
        })
        .join('\n');
    },
    linesOf: (line) => blockAt(line)?.lines ?? [],
    told: (text) =>
      text
        .split('\n')
        .flatMap((line) => {
          const block = blockAt(line);
          if (!block) return [line];
          const marks = (holders(block.lines) ?? []).map((id) => `[@${id}]`).join('');
          return block.lines.filter((l) => l.trim()).map((l) => `${l} ${marks}`);
        })
        .join('\n'),
    led: (text, theirs) => {
      const lines = text.split('\n');
      const put: Put[] = [];
      lines.forEach((line, i) => {
        const block = blockAt(line);
        const ids = block && holders(block.lines);
        if (!ids) return;
        // The line above it, past other blocks of the same line; or else the one right after it.
        let k = i - 1;
        while (k >= 0 && (!lines[k]!.trim() || blockAt(lines[k]!))) k--;
        if (k < 0 || !leads(lines[k]!)) k = lines.findIndex((l, n) => n > i && !!l.trim());
        if (k < 0 || !leads(lines[k]!) || theirs(lines[k]!)) return;
        if (citedIds(lines[k]!).some((id) => ids.includes(id))) return;
        lines[k] = `${lines[k]!.trimEnd()}${ids
          .slice(0, 3)
          .map((id) => `[@${id}]`)
          .join('')}`;
        const has = closeLines.find((p) => p.id === ids[0]);
        const quote = has?.lines.find((l) => block.lines.some((b) => b.trim() && close(b) === close(l)));
        if (quote) put.push({ line: lines[k]!, id: ids[0]!, quote: quote.trim() });
      });
      return { text: lines.join('\n'), put };
    },
    completed: (text, owed) => {
      const lines = text.split('\n');
      const put: Put[] = [];
      const script = scriptOf(text);
      for (const p of owed) {
        if (!passages.some((x) => x.id === p.id)) continue;
        for (const source of sources.filter((x) => x.id === p.id)) {
          const program = source.lines.filter(nobodys);
          const count = written(program);
          if (!count || count > LONGEST) continue;
          const on = lines.flatMap((l) => blockAt(l) ?? []);
          if (shows(on, { ...source, lines: program })) continue;
          const block = keep(made(program, source.lang));
          // The writer showed a line or two of it: they become the whole.
          const part = lines.findIndex((l) => {
            const b = blockAt(l);
            const of = b && originOf(b);
            return !!of && exactly(of.lines) === exactly(source.lines);
          });
          if (part >= 0) {
            lines[part] = `${TOKEN.exec(lines[part]!)![1]}${block}`;
            continue;
          }
          // A command or two may be told in a sentence.
          const said = count > 2 ? '' : close(lines.join(' '));
          if (said && program.every((l) => said.includes(close(l)))) continue;
          const citing = lines.flatMap((l, i) => (!blockAt(l) && citedIds(l).includes(p.id) ? [i] : []));
          if (!citing.length) continue;
          const { over } = source;
          const says = citing.map((i) => saysOf(over, lines[i]!));
          const best = citing[says.indexOf(Math.max(...says))]!;
          const told = !!over && Math.max(...says) >= TOLD;
          let at = told ? best : citing.at(-1)!;
          const item = /^\s*(?:[-*+]|\d{1,2}[.)])\s+/.exec(lines[at]!)?.[0].length ?? 0;
          if (/^\s*\|/.test(lines[at]!)) while (/^\s*\|/.test(lines[at + 1] ?? '')) at++;
          // After the blocks that stand there already, which the same line leads to.
          for (let k = at + 1; k < lines.length && (!lines[k]!.trim() || blockAt(lines[k]!)); k++)
            if (lines[k]!.trim()) at = k;
          const lead =
            !told &&
            /[:：]\s*$/.test(over) &&
            over.length <= LEAD_LONGEST &&
            scriptOf(over) === script &&
            !/\[\[|\{\{/.test(over) &&
            !hasContact(over)
              ? `${over.replace(/^\s*(?:[-*+•]|\d{1,2}[.)])\s+/, '').trim()}[@${p.id}]`
              : '';
          if (lead) put.push({ line: lead, id: p.id, quote: over.trim() });
          const set = ' '.repeat(item);
          const gap = lines[at + 1]?.trim() ? [''] : [];
          lines.splice(at + 1, 0, ...(lead ? ['', set + lead] : []), '', set + block, ...gap);
        }
      }
      return { text: lines.join('\n'), put };
    },
    placed: (text, theirs) => {
      const lines = text.split('\n');
      const out: string[] = [];
      const cut: Cut[] = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        out.push(line);
        let to = i + 1;
        while (to < lines.length && (!lines[to]!.trim() || blockAt(lines[to]!))) to++;
        const under = lines.slice(i + 1, to).filter((l) => l.trim());
        if (!under.length || !leads(line) || /^\s*(?:[-*+]|\d{1,2}[.)])\s/.test(line) || theirs(line)) continue;
        const sentences = sentencesOf(line);
        const last = sentences.length - 1;
        // A block that says nothing of its place stays with the one above it.
        let near = last;
        const after = under.map((l) => {
          const k = behind(blockAt(l)!, sentences);
          near = k >= 0 ? k : near;
          return near;
        });
        if (after.every((k) => k === last)) continue;
        const marks = [...line.matchAll(CITES)].length
          ? (/(?:\s*\[@[a-z0-9_]+\])+\s*$/.exec(line)?.[0].trim() ?? '')
          : '';
        const parts: string[] = [];
        out.pop();
        for (let from = 0, k = 0; k <= last; k++) {
          const here = under.filter((_, n) => after[n] === k);
          if (!here.length && k < last) continue;
          const words = sentences.slice(from, k + 1).join(' ');
          parts.push(/\[@/.test(words) ? words : `${words}${marks}`);
          out.push(parts.at(-1)!, '', ...here.flatMap((l) => [l, '']));
          from = k + 1;
        }
        cut.push({ line, parts });
        if (to >= lines.length) out.pop();
        i = to - 1;
      }
      return { text: out.join('\n'), cut };
    },
    renewed: (line) => {
      const block = blockAt(line);
      if (!block || holders(block.lines)) return [line];
      const own = block.lines.map(close).filter(Boolean).join('\n');
      const whole = older.some((s) => s.lines.map(close).filter(Boolean).join('\n') === own);
      const s = settled(block.lines, block.lang, whole);
      if (!s) lost++;
      return s ? [`${TOKEN.exec(line)![1]}${keep(s.block)}`] : [];
    },
    dropped: () => lost,
  };
}
