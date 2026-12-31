/**
 * What the items of a numbered text stand under: "3. 순찰 결과 확인" under "② 등대지기의 업무는 다음 각 호와 같다.".
 *
 * An item says what is done and leaves who does it, or when, to the line its list hangs from. Cut from that line it is
 * read as somebody else's: of an article that gives four offices their duties, the duties of the second, given under
 * "…", were told as those of the first. So wherever a text is cut inside a list, or lines of it are given alone, the
 * lines above go with it, as the head of a table goes with its rows (util/table.ts). Pure.
 */
import { fencesOf } from './code.ts';

const LETTERS = '가나다라마바사아자차카타파하';

/**
 * The marks lines open with, each the kind of one list, and how deep it lies where that is the same in every text:
 * "1." holds "가.", which holds "1)". A mark with no depth ("①" heads the "1." of a statute and stands under the "(가)"
 * of a report) lies under whatever list it opens in.
 */
const KINDS: ReadonlyArray<{ kind: string; mark: RegExp; depth?: number; first?: RegExp }> = [
  { kind: '제조', mark: /^제\s?\d{1,3}\s?조(?:의\s?\d{1,2})?(?=[\s(（]|$)/, depth: 0 },
  { kind: '①', mark: /^[①-⑳㉑-㉟]/, first: /^①/ },
  { kind: '1.', mark: /^\d{1,3}(?:의\s?\d{1,2})?\.(?!\d)/, depth: 2, first: /^1\./ },
  { kind: '가.', mark: new RegExp(`^[${LETTERS}]\\.`), depth: 3, first: /^가/ },
  { kind: '□', mark: /^[□■◇◆]/, depth: 3.5 },
  { kind: '1)', mark: /^\d{1,3}\)/, depth: 4, first: /^1\)/ },
  { kind: '가)', mark: new RegExp(`^[${LETTERS}]\\)`), depth: 5, first: /^가/ },
  { kind: '(1)', mark: /^\(\d{1,3}\)/, depth: 6, first: /^\(1\)/ },
  { kind: '(가)', mark: new RegExp(`^\\([${LETTERS}]\\)`), depth: 7, first: /^\(가/ },
  { kind: '㉮', mark: /^[㉮-㉻]/, first: /^㉮/ },
  { kind: '(i)', mark: /^\((?:i{1,3}|iv|vi{0,3}|ix|xi{0,3})\)/, first: /^\(i\)/ },
  { kind: '(a)', mark: /^\([a-z]{1,2}\)/, first: /^\(a\)/ },
  { kind: '(A)', mark: /^\([A-Z]\)/, first: /^\(A\)/ },
  { kind: 'a.', mark: /^[a-z][.)](?=\s)/, first: /^a/ },
  { kind: 'A.', mark: /^[A-Z]\.(?=\s)/, first: /^A/ },
  { kind: '○', mark: /^(?:[○◦●❍]|ㅇ(?=\s))/, depth: 8 },
  { kind: '-', mark: /^[-–•‣▪](?=\s)/, depth: 9 },
  { kind: '·', mark: /^[·∙](?=\s)/, depth: 10 },
];
/** An article whose first paragraph begins on the line of its title: "제49조(특례) ① …". */
const WITH_FIRST = /^제\s?\d{1,3}\s?조(?:의\s?\d{1,2})?\s*(?:[(（][^()（）]*[)）])?\s*①/;
/** Bullets: no number says where a list of them begins. */
const BULLET = 8;
/** A line that says a list follows: "다음 각 호와 같다.", "the following:". */
export const ANNOUNCES = /[:：]\s*$|다음|아래와\s*같|following|as follows|below/i;
/** A sentence that has ended says something of its own, not what the list under it is of. */
const ENDED = /(?:다\.?|[.。!?])$/;
const announces = (line: string, begins: boolean) => ANNOUNCES.test(line) || (begins && !ENDED.test(line));
/** A note to the item above it: no item of its own, and nothing stands under it. */
const NOTE = /^(?:※|\*(?=\s)|[주註]\)|\([주註]\))/;

const kindOf = (line: string) => KINDS.find((k) => k.mark.test(line));

interface Open {
  kind: string;
  depth?: number;
  at: number;
  /** The line that announces the list this is an item of, where that is no item itself. */
  lead?: number;
}

/** For each line that is an item, the lines it stands under, from the outermost; nothing for any other line. */
export function linesAbove(lines: readonly string[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let open: Open[] = [];
  /** The last line that is no item, where nothing has come after it. */
  let loose: number | undefined;
  const above = (list: Open[]) => list.flatMap((o) => (o.lead === undefined ? [o.at] : [o.lead, o.at]));
  // A dash in code is none of the list the code stands in.
  const code = fencesOf(lines);
  for (const [at, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || code[at]) continue;
    if (line.startsWith('|')) {
      loose = undefined;
      continue;
    }
    if (NOTE.test(line)) {
      if (open.length) out.set(at, above(open));
      loose = undefined;
      continue;
    }
    let found = kindOf(line);
    // "(i)" after "(h)" is a letter, not a number.
    const letters = open.find((o) => o.kind === '(a)');
    if (found?.kind === '(i)' && letters && followsLetter(lines[letters.at]!.trim(), line))
      found = KINDS.find((k) => k.kind === '(a)');
    if (!found) {
      loose = at;
      continue;
    }
    // The first paragraph of the article is what the line is, for what comes under it: "②" is no part of it.
    if (WITH_FIRST.test(line)) {
      open = [{ kind: '①', at }];
      loose = undefined;
      continue;
    }
    const { kind, depth, first } = found;
    const begins = first ? first.test(line) : false;
    const lead = loose !== undefined && announces(lines[loose]!.trim(), begins) ? loose : undefined;
    const same = open.findIndex((o) => o.kind === kind);
    if (same !== -1) {
      const before = open[same]!;
      const own = begins || lead !== undefined ? lead : before.lead;
      open = [...open.slice(0, same), { kind, depth, at, ...(own === undefined ? {} : { lead: own }) }];
    } else {
      // What lies as deep as this or deeper has ended; so has every list of bullets, where a number follows it.
      const ended = open.findIndex(
        (o) => o.depth !== undefined && (depth === undefined ? o.depth >= BULLET : o.depth >= depth),
      );
      if (ended !== -1) open = open.slice(0, ended);
      // One that goes on from nothing seen ("②" where no "①" stood on a line of its own) is under no list in sight.
      if (depth === undefined && first && !begins) open = open.filter((o) => o.kind === '제조');
      open.push({ kind, depth, at, ...(lead === undefined ? {} : { lead }) });
    }
    const own = open.at(-1)!;
    const under = [...above(open.slice(0, -1)), ...(own.lead === undefined ? [] : [own.lead])];
    if (under.length) out.set(at, under);
    loose = undefined;
  }
  return out;
}

const followsLetter = (before: string, line: string): boolean =>
  before.charCodeAt(1) + 1 === line.charCodeAt(1) && line[2] === ')';

/** An article's number and title, and nothing else: every passage of it is given under them. */
const TITLE = /^제\s?\d{1,3}\s?조(?:의\s?\d{1,2})?\s*(?:[(（][^()（）]*[)）])?\s*(?:\((?:계속|continued)\))?$/;

/** The lines that have to be said again where a text is cut before its line `at`. */
export const overLine = (
  lines: readonly string[],
  at: number,
  above: ReadonlyMap<number, number[]> = linesAbove(lines),
): number[] => (above.get(at) ?? []).filter((k) => !TITLE.test(lines[k]!.trim()));

/** A line said again is no longer than this, in characters. */
const SAID_AGAIN = 240;

/** A line as it is said again over what stands under it: a long one by how it opens, which says whose it is, and how it ends, which says what follows. */
export function saidAgain(line: string): string {
  const t = line.trim();
  if (t.length <= SAID_AGAIN) return t;
  // Between words: a citation has no space in it, and is left out whole.
  const opens = t.slice(0, SAID_AGAIN / 3).replace(/\s\S*$/, '');
  const ends = t.slice((-SAID_AGAIN * 2) / 3).replace(/^\S*\s/, '');
  return `${opens} … ${ends}`;
}

/** Of the lines a piece of a text opens with, how many are said again from the piece before it. */
export function saidBefore(lines: readonly string[], before: readonly string[]): number {
  for (let n = Math.min(SAID_MOST, lines.length - 1); n > 0; n--) {
    const all = [...before, ...lines.slice(n)];
    const over = overLine(all, before.length);
    if (over.length === n && over.every((k, i) => saidAgain(all[k]!) === lines[i]!.trim())) return n;
  }
  return 0;
}
/** Lists stand in lists, but not this deep: four of them, each with a line that announces it. */
const SAID_MOST = 8;

/** What heads every piece of a passage after its first: its label, and that it goes on (content/, `continued`). */
const GOES_ON = /\((?:계속|continued)\)\s*$/;

/** Two pieces of one passage as one text: the second without what was said again at its head. */
export function joinedPieces(before: string, piece: string): string {
  const lines = piece.split('\n');
  const own = GOES_ON.test(lines[0]!) ? lines.slice(1) : lines;
  return [before, ...own.slice(saidBefore(own, before.split('\n')))].join('\n');
}
