/**
 * What a text says comes next, comes next.
 *
 * The checks weigh a text a line at a time, and what they take out may be all that a line led to: a post kept the head
 * of a table ("직급 | 단축 기간") over none of its rows, and a page "다음 다섯 가지 경우를 든다" over no case at all. The
 * reader is told of something and shown nothing, though the passage the line cites has it word for word.
 *
 * So wherever an agent's text is finished, a table without rows is given them where the cited passage lists them ("1. 4급
 * : 1년" under two columns), or shows that passage, or goes, and its heading with it; and a line that announces a list
 * with none after it is followed by the passage's own, its words as they stand there. What the text says elsewhere is not
 * said again, and a line people wrote is not touched. No model is called: every word put in is a source's.
 *
 * A section that says only that there is nothing ("없음.") goes the same way as one with nothing under it, and a heading
 * holds no citation: the lines under it have their own.
 */
import { words } from '../content/index.ts';
import { isTallyText } from '../tables/tally.ts';
import { aside, BLOCK_LINE } from '../util/code.ts';
import { withoutHistory } from '../util/text.ts';
import { isRuleRow, isTableRow, rowCells, support } from './amend.ts';
import { citedIds, MARK, sentencesOf } from './markup.ts';
import { withoutEmptyHeadings } from './shape.ts';
import { setCites } from './write/lines.ts';

const HEADING = /^#{1,6}\s/;
const EMBED = /\{\{원문:([a-z0-9_]+)\}\}/;
/** A line that is a passage shown whole and nothing else. */
const EMBED_ALONE = /^\s*\{\{원문:([a-z0-9_]+)\}\}\s*$/;
const BLOCK = {
  test: (line: string) => /^\s*(?:[-*+]|\d{1,2}[.)])\s+|^\s*\||^\s*>/.test(line) || BLOCK_LINE.test(line),
};
const CITE = /\[@[a-z0-9_]+\]/g;
const QUOTED = /[“"「『‘][^”"」』’]*[”"」』’]/g;

/** The most items of a list, and letters of them all, set out in the text; a longer one is the passage shown whole. */
const ITEMS_MOST = 20;
const LIST_CHARS = 1600;
/** The same in a comment or an answer in a thread, where a passage is not shown whole. */
const TALK_ITEMS = 8;
const TALK_CHARS = 600;
/** The longest passage shown whole in place of a table that lost its rows. */
const SHOWN_CHARS = 3500;
/** How much of an item one line of the text holds for the text to have said it. */
const SAID = 0.7;
/** The same of the sentences right after the one that announces the list, which are there to say it. */
const SAID_NEXT = 0.5;
/** How much of an announcing sentence the words over a list hold, and by how much more than any other list's, for that list to be the one meant. */
const LED_BY = 0.4;
const LED_MORE = 0.1;
/** How much of a list a text sets out for the rest of it to be missed rather than left out; less where it says the whole comes, or where the items are pairs. */
const MOST_OF = 2 / 3;
const HALF_OF = 1 / 2;
/** How many of a text's own items are the passage's for the two to be the same list. */
const SAME_LIST = 0.8;
/** How much of an item one line holds for the item not to be missed. */
const TOLD = 0.5;

/** A list in a passage: the words over it, and its items with the items under each. */
export interface Listed {
  lead: string;
  items: Array<{ text: string; under: string[] }>;
  /** Whether its items are numbered from one. */
  numbered: boolean;
}

/** The kinds of marks a list's items begin with; an item of another kind than the first stands under the one before it. */
const MARKS: ReadonlyArray<{ kind: string; at: RegExp }> = [
  { kind: 'number', at: /^(\d{1,2})[.)]\s+(?=\S)/ },
  { kind: 'letter', at: /^([가-하]|[a-z])[.)]\s+(?=\S)/ },
  { kind: 'bracket', at: /^[(（](\d{1,2}|[가-하]|[a-z]{1,4})[)）]\s*(?=\S)/ },
  { kind: 'round', at: /^[○◦●▪■□ㅇ]\s*(?=\S)/ },
  { kind: 'dash', at: /^[-–•·*]\s+(?=\S)/ },
];

/** The lists a passage sets out, in order: items a line each, two at the least, numbered ones from one up. Pure. */
export function listsIn(text: string): Listed[] {
  const lines = withoutHistory(text)
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim());
  const out: Listed[] = [];
  let open: (Listed & { kind: string }) | undefined;
  let before = '';
  const close = () => {
    // Items that end in a colon are the fields of a form, left for whoever fills it in.
    if (open && open.items.length >= 2 && !open.items.some((i) => /[:：]$/.test(i.text) && !i.under.length))
      out.push({ lead: open.lead, items: open.items, numbered: open.numbered });
    open = undefined;
  };
  for (const line of lines) {
    if (!line) continue;
    const mark = MARKS.map((m) => ({ kind: m.kind, m: m.at.exec(line) })).find((x) => x.m);
    if (!mark?.m) {
      close();
      before = line;
      continue;
    }
    const said = line.slice(mark.m[0].length).trim();
    if (open && mark.kind !== open.kind) {
      open.items[open.items.length - 1]!.under.push(line);
      continue;
    }
    const n = mark.kind === 'number' ? Number(mark.m[1]) : undefined;
    if (open && n !== undefined && n !== open.items.length + 1) close();
    if (!open) {
      // A list that goes on from the passage before it has lost its first items: it is not the whole of one.
      if (n !== undefined && n !== 1) {
        before = line;
        continue;
      }
      open = { lead: before, items: [], numbered: n !== undefined, kind: mark.kind };
    }
    open.items.push({ text: said, under: [] });
  }
  close();
  return out;
}

const bareOf = (line: string): string =>
  line
    .replace(MARK, '')
    .replace(CITE, '')
    .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
    .trim();

/** The last sentence of a line that says a list comes, if one does, and what the line goes on to say after it. */
function announcing(line: string): { said: string; rest: string } | undefined {
  const sentences = sentencesOf(bareOf(line));
  for (let i = sentences.length - 1; i >= 0; i--) {
    // What it quotes says what another text says next.
    const own = sentences[i]!.replace(QUOTED, ' ');
    if (words.announces.test(own) || words.leadIn.test(own))
      // What follows a colon in it is the list, in the sentence itself.
      return {
        said: sentences[i]!,
        rest: [/[:：]\s*(\S.{9,})$/.exec(sentences[i]!)?.[1] ?? '', ...sentences.slice(i + 1)].join(' ').trim(),
      };
  }
  return undefined;
}

/** Whether some line of the text holds this item. */
const saidIn = (item: string, lines: readonly string[]): boolean => lines.some((l) => support(item, l) >= SAID);
/** Whether the sentences after the one that announces a list go on to say it, in words of their own. */
const goesOn = (items: readonly string[], rest: string): boolean =>
  !!rest && items.reduce((sum, i) => sum + support(i, rest), 0) >= items.length * SAID_NEXT;

/** The one list of these passages the words mean: the only one there is, or the one whose lead says most of them, plainly. */
function listMeant(said: string, ids: readonly string[], textOf: (id: string) => string | undefined) {
  const all = ids.flatMap((id) => listsIn(textOf(id) ?? '').map((list) => ({ id, list })));
  if (all.length < 2) return all[0];
  const ranked = all.map((x) => ({ ...x, by: support(said, x.list.lead) })).sort((a, b) => b.by - a.by);
  const [first, second] = ranked;
  return first!.by >= LED_BY && first!.by - second!.by >= LED_MORE ? first : undefined;
}

/** A line put in a text, and the words of the passage it is. */
export interface Put {
  line: string;
  id: string;
  quote: string;
}

/** A list as the text sets it out, each line cited to its passage. */
function setOut(id: string, list: Listed): Put[] {
  return list.items.flatMap((item, k) => [
    { line: setCites(`${list.numbered ? `${k + 1}.` : '-'} ${item.text}`, [id]), id, quote: item.text },
    ...item.under.map((u) => {
      const quote = u.replace(/^[-–•·*○◦●▪■□ㅇ]\s*/, '');
      return { line: setCites(`   - ${quote}`, [id]), id, quote };
    }),
  ]);
}

/** The items of a list as rows of so many cells, where each is written so ("4급 : 1년" is two). */
function asRows(id: string, list: Listed, width: number): Put[] | undefined {
  if (width !== 2 || list.items.some((i) => i.under.length > 0)) return undefined;
  const rows = list.items.map((i) => /^([^:：]{1,120}?)\s*[:：]\s*(\S.*)$/.exec(i.text));
  if (rows.some((m) => !m)) return undefined;
  return rows.map((m) => ({
    line: setCites(`| ${m![1]} | ${m![2]!.replaceAll('|', '/')} |`, [id]),
    id,
    quote: m![0],
  }));
}

/** An item a rule no longer has: "삭제 <2024. 6. 12.>", "[deleted]". */
const REPEALED = /^[<〈[(]?\s*(?:삭\s*제|deleted|repealed)(?![가-힣a-z])/i;
const TOP_ITEM = /^([-*+]|\d{1,2}[.)])\s+(?=\S)/;

/**
 * A list or a table of pairs set out from a passage with some of its items missing, given those: "4급: 1년" and
 * "9급: 6개월" stood alone under "the years needed", the two grades between them taken out by a check. Only where the text's items
 * are that one passage's, in its order, and are most of them. Returns the lines that go where each item is missed; none
 * when the block is no such list, or lacks nothing.
 */
function missedIn(
  block: { from: number; to: number; table: boolean },
  lines: readonly string[],
  announced: boolean,
  textOf: (id: string) => string | undefined,
): { at: Map<number, Put[]>; renumber: boolean } | undefined {
  const own: number[] = [];
  for (let i = block.from; i < block.to; i++)
    if (block.table ? isTableRow(lines[i]!) : TOP_ITEM.test(lines[i]!)) own.push(i);
  const ids = [...new Set(own.flatMap((i) => citedIds(lines[i]!)))];
  if (own.length < 2 || ids.length !== 1) return undefined;
  const id = ids[0]!;
  for (const list of listsIn(textOf(id) ?? '')) {
    const rows = asRows(id, list, 2);
    if (block.table && !rows) continue;
    // Each of the text's items is one of the passage's: the one it holds most of.
    const places: Array<number | undefined> = list.items.map(() => undefined);
    for (const i of own) {
      const by = list.items.map((item) => support(item.text, lines[i]!));
      const best = by.indexOf(Math.max(...by));
      if (by[best]! >= SAID && places[best] === undefined) places[best] = i;
    }
    const kept = places.filter((p): p is number => p !== undefined);
    const others = lines.filter((_, i) => !kept.includes(i));
    const live = list.items.filter((i) => !REPEALED.test(i.text)).length;
    if (kept.some((p, k) => k > 0 && p < kept[k - 1]!)) continue;
    if (kept.length < 2 || kept.length < own.length * SAME_LIST) continue;
    if (kept.length < live * (announced || rows ? HALF_OF : MOST_OF)) continue;
    const numbered = !block.table && own.every((i) => /^\d/.test(lines[i]!));
    // Items that kept the passage's numbers, gaps and all, are given the ones between; others are numbered again.
    const theirs = numbered && places.every((p, k) => p === undefined || Number.parseInt(lines[p]!, 10) === k + 1);
    const at = new Map<number, Put[]>();
    let after = kept[0]! - 1;
    list.items.forEach((item, k) => {
      if (places[k] !== undefined) {
        after = places[k]!;
        while (!block.table && after + 1 < block.to && /^\s+\S/.test(lines[after + 1]!)) after++;
        return;
      }
      if (REPEALED.test(item.text) || others.some((l) => support(item.text, l) >= TOLD)) return;
      const [first, ...under] = setOut(id, { ...list, items: [item] });
      const mark = numbered ? `${k + 1}. ` : lines[own[0]!]!.slice(0, 2);
      const put = rows ? { ...rows[k]! } : { ...first! };
      if (!block.table) put.line = mark + first!.line.replace(TOP_ITEM, '');
      at.set(after, [...(at.get(after) ?? []), put, ...(block.table ? [] : under)]);
    });
    return at.size ? { at, renumber: numbered && !theirs } : undefined;
  }
  return undefined;
}

/** What a text was given back, for whoever keeps count. */
export interface Whole {
  body: string;
  /** Lines put in, word for word from the passage each cites. */
  added: Put[];
  /** Tables given rows, shown by their passage, or taken out; lists set out or shown. */
  tables: number;
  lists: number;
}

interface WholeOptions {
  textOf: (id: string) => string | undefined;
  theirs?: (line: string) => boolean;
  embeds?: boolean;
  shows?: (id: string) => boolean;
}

/** The lines without those that are all a section says and say there is nothing, and with headings that cite nothing. */
function withoutNothing(lines: readonly string[], theirs: (line: string) => boolean): string[] {
  const cited = new Set(lines.filter((l) => !HEADING.test(l)).flatMap(citedIds));
  const saying = lines.flatMap((l, i) => (l.trim() ? [i] : []));
  const gone = new Set(
    saying.filter((i, k) => {
      const before = saying[k - 1];
      const after = saying[k + 1];
      return (
        !theirs(lines[i]!) &&
        words.nothing.test(bareOf(lines[i]!)) &&
        before !== undefined &&
        HEADING.test(lines[before]!) &&
        (after === undefined || HEADING.test(lines[after]!))
      );
    }),
  );
  return lines
    .filter((_, i) => !gone.has(i))
    .map((l) =>
      HEADING.test(l) && !theirs(l) && citedIds(l).every((id) => cited.has(id)) ? l.replace(CITE, '').trimEnd() : l,
    );
}

/**
 * A passage shown whole stands on a line of its own; written at the end of a sentence or as an item of a list, it was
 * left out of the page, and the form or the picture the sentence points at with it (2026-12-28). Each is put under (or
 * over) the words it was written with, once in the page. A mark after it that only names it again goes.
 */
export function shownApart(lines: string[], theirs: (line: string) => boolean = () => false): string[] {
  const alone = new Set(lines.flatMap((l) => EMBED_ALONE.exec(l)?.[1] ?? []));
  return lines.flatMap((line) => {
    if (!EMBED.test(line) || EMBED_ALONE.test(line) || /^\s*(?:\||>|#{1,6}\s)/.test(line) || theirs(line))
      return [line];
    const out: string[] = [];
    let before = '';
    for (const part of line.split(/(\{\{원문:[a-z0-9_]+\}\})/)) {
      const id = EMBED.exec(part)?.[1];
      if (id) {
        if (!alone.has(id)) out.push('', part, '');
        alone.add(id);
        before = id;
        continue;
      }
      const text = before ? part.replace(new RegExp(`^(?:\\s*\\[@${before}\\])+`), '') : part;
      if (/[\p{L}\p{N}]/u.test(text.replace(CITE, ''))) out.push(out.length ? text.trim() : text.trimEnd());
    }
    return out;
  });
}

/**
 * The text with every table and list it speaks of. `textOf` gives a passage's words by its id; `theirs` tells the lines
 * people wrote. `embeds` is false where a passage is not shown whole (a comment, an answer in a thread), and `shows` says
 * which may not be, wherever they stand (one that gives telephone numbers). Pure.
 */
export function withWhole(body: string, o: WholeOptions): Whole {
  // A line of a program announces nothing ("spec:"), and its remarks are no headings.
  const code = aside(body, 'blocks');
  const whole = wholeOf(code.text, o);
  return { ...whole, body: code.back(whole.body) };
}

function wholeOf(body: string, o: WholeOptions): Whole {
  const embeds = o.embeds !== false;
  /** What a long table comes to is counted, not written: its lines are no list of the source (tables/tally.ts). */
  const counted = (id: string) => isTallyText(o.textOf(id) ?? '');
  const textOf = (id: string): string | undefined => (counted(id) ? undefined : o.textOf(id));
  const showable = (id: string, most: number) =>
    (o.shows?.(id) ?? true) && !counted(id) && (textOf(id) ?? '').length <= most;
  const theirs = o.theirs ?? (() => false);
  const added: Whole['added'] = [];
  let tables = 0;
  let lists = 0;
  const said = withoutNothing(body.split('\n'), theirs);
  const lines = embeds ? shownApart(said, theirs) : said;
  const shown = new Set(lines.flatMap((l) => EMBED.exec(l)?.[1] ?? []));
  const show = (id: string): string[] => {
    shown.add(id);
    return ['', `{{원문:${id}}}`, ''];
  };
  const put = (rows: Put[]): string[] => {
    added.push(...rows);
    return rows.map((r) => r.line);
  };
  /** The nearest line of prose before or after a place, in the same section. */
  const near = (from: number, step: number): string | undefined => {
    for (let k = from; k >= 0 && k < lines.length && !HEADING.test(lines[k]!); k += step)
      if (lines[k]!.trim()) return /^\s*\|/.test(lines[k]!) || EMBED.test(lines[k]!) ? undefined : lines[k];
    return undefined;
  };
  /** The list the words mean, as the text is to have it: its items, or its passage; nothing where the text says it already. */
  const listFor = (said: string, ids: string[], rest = ''): string[] | undefined => {
    const meant = listMeant(said, ids, textOf);
    if (!meant || shown.has(meant.id)) return undefined;
    const { id, list } = meant;
    const items = list.items.map((i) => i.text);
    if (goesOn(items, rest) || items.filter((i) => saidIn(i, lines)).length * 2 >= items.length) return undefined;
    const all = [...items, ...list.items.flatMap((i) => i.under)];
    if (all.length <= (embeds ? ITEMS_MOST : TALK_ITEMS) && all.join('').length <= (embeds ? LIST_CHARS : TALK_CHARS))
      return put(setOut(id, list));
    return embeds && showable(id, SHOWN_CHARS * 2) ? show(id) : undefined;
  };

  const depthOf = (l: string): number => /^#{1,6}(?=\s)/.exec(l)?.[0].length ?? 0;
  /** How deep the heading is that a line stands under. */
  const under = (i: number): number => {
    for (let k = i; k >= 0; k--) if (depthOf(lines[k]!)) return depthOf(lines[k]!);
    return 0;
  };
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // A table that has lost its rows: a head with the rule under it, or the rule alone.
    const head = isTableRow(line) && !isRuleRow(rowCells(line)) && isRuleRow(rowCells(lines[i + 1] ?? ''));
    const rule = head ? i + 1 : isRuleRow(rowCells(line)) && !isTableRow(lines[i - 1] ?? '') ? i : -1;
    if (rule >= 0 && !isTableRow(lines[rule + 1] ?? '') && !theirs(line)) {
      tables++;
      const width = rowCells(lines[rule]!)!.length;
      // Its rows written as lines, a dot between the cells: an earlier change put them so.
      let end = rule + 1;
      const written: string[] = [];
      for (; end < lines.length && lines[end]!.trim(); end++) {
        const cells = lines[end]!.replace(CITE, '').trim().split(' · ');
        if (cells.length !== width) break;
        written.push(setCites(`| ${cells.join(' | ')} |`, citedIds(lines[end]!)));
      }
      if (head && written.length) {
        out.push(line, lines[rule]!, ...written);
        i = end - 1;
        continue;
      }
      const above = near(i - 1, -1);
      const by = above && citedIds(above).length ? above : (near(rule + 1, 1) ?? '');
      const ids = [...new Set(citedIds(by))];
      const meant = head ? listMeant(bareOf(by), ids, textOf) : undefined;
      const rows = meant && asRows(meant.id, meant.list, width);
      if (rows) out.push(line, lines[rule]!, ...put(rows));
      else if (head) {
        const tabled = ids.find((id) => {
          const text = textOf(id) ?? '';
          const own = text.split('\n').filter((l) => isTableRow(l));
          return own.length >= 3 && own.join('').length * 2 >= text.length && showable(id, SHOWN_CHARS);
        });
        if (tabled && embeds && !shown.has(tabled)) out.push(...show(tabled));
        // What the line over it announces is set out there, below.
        else if (!(by === above && announcing(by))) out.push(...(listFor(bareOf(by), ids) ?? []));
      }
      i = rule;
      continue;
    }
    out.push(line);
    if (!line.trim() || HEADING.test(line) || /^\s*\|/.test(line) || EMBED.test(line) || theirs(line)) continue;
    const coming = announcing(line);
    if (!coming) continue;
    let next = i + 1;
    while (next < lines.length && !lines[next]!.trim()) next++;
    // A table without its rows is no list, nor is a rule alone.
    const table = /^\s*\|/.test(lines[next] ?? '');
    const lost =
      table && !lines.slice(next, next + 3).some((l, k) => k > 0 && isTableRow(l) && !isRuleRow(rowCells(l)));
    if (next < lines.length && !lost && (BLOCK.test(lines[next]!) || EMBED.test(lines[next]!))) continue;
    if (lost && isRuleRow(rowCells(lines[next + 1] ?? '')) && rowsOf(line, rowCells(lines[next]!)!.length)) continue;
    const ids = [...new Set(citedIds(line))];
    const list = listFor(coming.said, ids, coming.rest);
    if (list) {
      lists++;
      out.push('', ...list, '');
      continue;
    }
    if (coming.rest) continue;
    // Nothing at all after it, or only the next heading (one below its own opens what it announces): its passages say
    // what it leads to, and one that cites none leads nowhere.
    if (next < lines.length && !HEADING.test(lines[next]!)) continue;
    if (next < lines.length && depthOf(lines[next]!) > under(i)) continue;
    if (!ids.length) {
      if (words.leadIn.test(bareOf(line))) out.pop();
    } else if (embeds) {
      const left = ids.filter((id) => !shown.has(id) && showable(id, SHOWN_CHARS * 2));
      if (left.length && (words.leadIn.test(bareOf(line)) || ids.length === 1)) {
        lists++;
        out.push(...left.flatMap(show));
      }
      // What it leads to is not for a page: it goes with it.
      else if (!left.length && ids.every((id) => o.shows?.(id) === false) && words.leadIn.test(bareOf(line))) out.pop();
    }
  }
  /** The lines with the items their lists and tables lost (missedIn). */
  function filled(from: string[]): string[] {
    const done: string[] = [];
    for (let i = 0; i < from.length; i++) {
      const table = isRuleRow(rowCells(from[i]!)) && rowCells(from[i]!)?.length === 2;
      if (!table && !TOP_ITEM.test(from[i]!)) {
        done.push(from[i]!);
        continue;
      }
      const start = table ? i + 1 : i;
      let end = start;
      const goesOnAt = (l: string | undefined) => !!l && (table ? isTableRow(l) : TOP_ITEM.test(l) || /^\s+\S/.test(l));
      while (end < from.length && (goesOnAt(from[end]) || (!table && !from[end]!.trim() && goesOnAt(from[end + 1]))))
        end++;
      const block = from.slice(start, end);
      let above = i - 1;
      while (above >= 0 && (!from[above]!.trim() || (table && isTableRow(from[above]!)))) above--;
      const lead = from[above] ?? '';
      const missed =
        end > start && !block.some(theirs) && !citedIds(block.join('')).some((id) => shown.has(id))
          ? missedIn({ from: start, to: end, table }, from, !HEADING.test(lead) && !!announcing(lead), textOf)
          : undefined;
      if (table) done.push(from[i]!);
      if (missed) lists++;
      let n = 0;
      for (let k = start - 1; k < end; k++) {
        const group = [...(k >= start ? [from[k]!] : []), ...put(missed?.at.get(k) ?? [])];
        for (const l of group) done.push(missed?.renumber && TOP_ITEM.test(l) ? l.replace(/^\d{1,2}/, String(++n)) : l);
      }
      i = Math.max(end, start) - 1;
    }
    return done;
  }
  /** Whether the list a line means stands as rows of a table so wide. */
  function rowsOf(line: string, width: number): boolean {
    const meant = listMeant(bareOf(line), [...new Set(citedIds(line))], textOf);
    return !!meant && !!asRows(meant.id, meant.list, width);
  }
  const text = (embeds ? filled(out) : out).join('\n');
  // A heading whose last line went with its source ("관련 원문" over a source since removed) goes, whether or not
  // anything else was to be put right.
  const done = withoutEmptyHeadings(text === body ? body : text.replace(/\n{3,}/g, '\n\n').trim(), theirs);
  return done === body ? { body, added: [], tables: 0, lists: 0 } : { body: done, added, tables, lists };
}
