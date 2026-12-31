import { isSlidePlace, words } from '../content/index.ts';
import type { Figure, Line, ParsedFile, Records } from '../parse/types.ts';
import { AROUND_CHARS, isRegister, tallyOf } from '../tables/tally.ts';
import { GAP, type Means, PART, SHEETS, type WholeTable, wholeTables } from '../tables/whole.ts';
import { fencesOf } from '../util/code.ts';
import { shortHash } from '../util/ids.ts';
import { linesAbove, overLine, saidAgain } from '../util/items.ts';
import { headRows, rowsAbove } from '../util/table.ts';
import { cleanText, cutLine, estimateTokens, indexLike, normForHash } from '../util/text.ts';
import { UNSPACED } from '../util/unspaced.ts';
import { joinWrapped } from '../util/wrapped.ts';
import {
  type AnnexHead,
  annexHead,
  annexTitle,
  isDeleted,
  onlyCell,
  ruleOfAnnex,
  titlesListed,
  titleUnder,
} from './annex.ts';
import { articleName, byArticles, risingRun } from './articles.ts';
import { byClauses } from './clauses.ts';
import { byContents, numbering, type Outlined } from './contents.ts';
import { effectOfEdition } from './effect.ts';
import {
  ADDENDUM,
  ADDENDUM_INLINE,
  ARTICLE,
  DIVISION,
  HISTORY,
  HISTORY_DATED,
  opensAddendum,
  opensItem,
  PARAGRAPH_START,
  REFERENCE,
  RULE_TYPES,
} from './grammar.ts';
import { listItems } from './listed.ts';
import { isVolume, partNames, saysPart, underParts } from './parts.ts';
import { byQuestions } from './questions.ts';
import { byRank, rankOf } from './ranks.ts';
import { type RuleAt, ruleKey, ruleOf, rulesIn, withoutRule } from './rules.ts';
import { habitOf, spaceOdds } from './spacing.ts';
import { byTurns, type Cut, type CutLine, isRuleLine } from './turns.ts';

/**
 * Turns the lines of a file into segments: the units that articles cite and that
 * are compared between versions.
 *
 * What a document is does not decide how it is cut; its structure does. The headings a
 * file marks (a styled heading, a slide, a sheet) and numbered headings divide it, and a
 * long part is cut into paragraph groups of a readable size. A table is never cut from its
 * caption, its units, its notes or its header row; a code block or a formula is kept whole;
 * footnotes are kept apart from the text.
 *
 * Grammars of particular forms of writing apply where that form is found. The Korean statute
 * grammar is one: where a document has articles (제12조), that part of it is cut at the
 * article, the unit people cite and amendments are written against, with chapters and
 * sections as the path and addenda (부칙) and appendices (별표, 별지) as units of their own.
 * A report that carries a regulation as an annex is cut at its headings up to the regulation
 * and at the articles from there on.
 */

/** `rows`: rows of a long sheet kept to be found (parse/types.ts, Records). */
export type SegmentKind =
  | 'preamble'
  | 'article'
  | 'addendum'
  | 'appendix'
  | 'section'
  | 'figure'
  /** Rows of a register, kept to be found: nothing is written from them. */
  | 'rows'
  /** What a register comes to, counted from all its rows (tables/tally.ts). */
  | 'tally';

export interface SegmentDraft {
  ordinal: number;
  kind: SegmentKind;
  /** Identity that survives edits to the text: "제12조", "별표 1", "부칙 2". */
  key: string;
  /** What a reader sees: "제12조(휴가)". */
  label: string;
  path: string[];
  text: string;
  tokens: number;
  norm_hash: string;
  page_start?: number;
  page_end?: number;
  /** False for units with nothing to write about: deleted articles, empty forms, pictures nobody has described, a register's entries. */
  material: boolean;
  /** For a figure: the picture this segment stands for. */
  media?: { hash: string; mime: string; width: number; height: number };
  /** Working field: pictures found inside this unit, turned into segments of their own before returning. */
  figures?: Array<{ figure: Figure; page?: number }>;
  /** Working field: the label names a place (a page), not a heading, and is no part of a path. */
  untitled?: boolean;
}

export interface DocumentHeader {
  title?: string;
  issuer?: string;
  rule_type?: string;
  rule_no?: string;
  effective_date?: string;
  issued_date?: string;
  revision_kind?: string;
  valid_until?: string;
  /** The enactment that identifies this regulation across all its versions. */
  origin?: string;
  history?: Array<{ rule_no: string; date?: string; kind?: string }>;
}

export interface Segmented {
  header: DocumentHeader;
  segments: SegmentDraft[];
  tokens: number;
  /** The first segment cut by the statute grammar (its ordinal), or null when the document has no articles. */
  statuteFrom: number | null;
  /** Its tables too long to be read, each told by a tally. */
  registers: WholeTable[];
}

const DIVISION_RANK: Record<string, number> = { 편: 0, 장: 1, 절: 2, 관: 3 };

const isHangulish = (ch: string | undefined) => !!ch && /[㄰-㆏가-힣一-鿿]/.test(ch);

function ymd(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

const DATE = /(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?/;

// An entry after the first on the same line: named by what it did, wherever it stands.
const HISTORY_MORE = new RegExp(
  `(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s*([가-힣]{2,14}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\s\\-]+?)\\s*호\\s*[(（]\\s*([^)）]*)[)）]`,
  'g',
);
/**
 * Who issued a rule named "<issuer> <type> 제N호". A word glued to the rule type after other words
 * names the kind of rule, not who issued it: "인사팀 내부지침" is 인사팀's 내부지침, while
 * "가람시훈령" is 가람시's 훈령. `printed` is the name as the source prints it.
 */
export function ruleIssuer(issuer: string, type: string, printed: string): string {
  const words = issuer.trim().split(/\s+/);
  return words.length > 1 && printed.includes(`${words[words.length - 1]}${type}`)
    ? words.slice(0, -1).join(' ')
    : issuer.trim();
}

const TITLE_END = /(훈령|예규|지시|고시|지침|규정|규칙|내규|준칙|요령|기준|세칙|계획|지침서|편람|교범|매뉴얼|안내서)$/;

function parseDate(s: string): string | undefined {
  const full = DATE.exec(s);
  if (full) return ymd(full[1]!, full[2]!, full[3]!);
  // Two-digit years as written in old headers: ’70. 8. 8
  const short = /['’‘`]\s*(\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})/.exec(s);
  if (short)
    return ymd(
      String(Number(short[1]) >= 30 ? 1900 + Number(short[1]) : 2000 + Number(short[1])),
      short[2]!,
      short[3]!,
    );
  return undefined;
}

const squash = (s: string) => s.replace(/\s+/g, '');

/**
 * Reads the title block at the top of a regulation file. Two layouts are common:
 * the national law database export ("[시행 …] [가람시훈령 제N호, …, 일부개정]") and the
 * issuing ministry's own file, which lists every enactment and amendment
 * ("제정 가람시 훈령 제N호(날짜)" … "개정 가람시 훈령 제M호(날짜)") above the title.
 */
/** Leader dots drawn at least this long, and a page at the end, make a line of a table of contents. */
const CONTENTS_DOTS = 6;
/** Entries of a table of contents one after another, at the least, for it to be taken out whole. */
const CONTENTS_RUN = 3;
/** A run of leader dots, as a table of contents sets between a name and its page. A title has none. */
const LEADERS = /[·•.․‥…ㆍ･]{4,}/;

/** The longest top-level heading taken for a document's title: a headline, not a paragraph set as a heading. */
const TITLE_HEADING_MOST = 300;

export function readHeader(lines: Line[], titleHint?: string): DocumentHeader {
  const header: DocumentHeader = {};
  const head = lines.slice(0, 60).map((l) => l.text.trim());
  const joined = head.join('\n');

  // Layout 1: national law database export.
  const eff = /\[\s*시행\s*([^\]]+)\]/.exec(joined);
  if (eff) header.effective_date = parseDate(eff[1] ?? '');
  const prom = /\[\s*([^[\]\n,]{2,40}?)\s*제\s*([\d-]+)\s*호\s*,\s*([^,\]]+)(?:,\s*([^\]]+))?\]/.exec(joined);
  if (prom) {
    const who = (prom[1] ?? '').trim();
    const type = new RegExp(`(${RULE_TYPES})$`).exec(who);
    if (type) {
      header.rule_type = type[1];
      const issuer = who.slice(0, who.length - type[1]!.length).trim();
      if (issuer) header.issuer = issuer;
    } else header.issuer = who;
    header.rule_no = `제${prom[2]}호`;
    header.issued_date = parseDate(prom[3] ?? '');
    const kind = (prom[4] ?? '').trim();
    if (kind) header.revision_kind = kind;
  }

  // Layout 2: enactment/amendment list. The first entry identifies the regulation
  // for its whole life; the last entry is this version. A line may hold several entries, and a
  // cover set out as a table holds them in its cells, in whatever order its columns were read.
  type Entry = { kind?: string; issuer: string; type: string; no: string; date?: string; printed?: string };
  const entriesIn = (t: string): Entry[] => {
    const m = HISTORY.exec(t);
    if (!m) {
      const d = HISTORY_DATED.exec(t);
      if (!d) return [];
      return [
        {
          kind: squash(d[1]!),
          issuer: ruleIssuer(d[3]!, d[4]!, t),
          type: d[4]!,
          no: squash(d[5]!),
          date: parseDate(d[2]!),
          printed: d[3]!.trim(),
        },
      ];
    }
    const out: Entry[] = [
      { kind: squash(m[1] ?? m[5] ?? ''), issuer: m[2]!, type: m[3]!, no: squash(m[4]!), date: parseDate(m[6] ?? '') },
    ];
    // The entries after the first, each named by what it did ("… 제1753호(2014. 12. 31.) 일부 개정 … 제1852호(…)").
    for (const x of t.slice(m[0].length).matchAll(HISTORY_MORE))
      out.push({ kind: squash(x[1]!), issuer: x[2]!, type: x[3]!, no: squash(x[4]!), date: parseDate(x[5] ?? '') });
    return out;
  };
  const cellsOf = (t: string) => (t.startsWith('|') ? t.split('|').map((c) => c.trim()) : [t]);
  const listed: Entry[] = [];
  const consumed = new Set<number>();
  head.forEach((t, i) => {
    if (t.startsWith('|')) {
      for (const c of cellsOf(t)) listed.push(...entriesIn(c));
      return;
    }
    const found = entriesIn(t);
    if (found.length) consumed.add(i);
    listed.push(...found);
  });
  const history = listed.filter((h, i) => listed.findIndex((x) => x.type === h.type && x.no === h.no) === i);
  // Dated throughout, the list is put in the order of its dates: columns read across mix it up.
  if (history.every((h) => h.date)) history.sort((a, b) => a.date!.localeCompare(b.date!));
  if (history.length && !header.rule_no) {
    const first = history[0]!;
    const last = history[history.length - 1]!;
    header.issuer = last.issuer;
    header.rule_type = last.type;
    header.rule_no = `제${last.no}호`;
    header.issued_date = last.date;
    header.revision_kind = history.length === 1 ? first.kind || '제정' : last.kind || '개정';
    header.origin = `${first.printed ?? first.issuer}${first.type} 제${first.no}호`;
    header.history = history.map((h) => ({ rule_no: `제${h.no}호`, date: h.date, kind: h.kind || undefined }));
  }

  // Layout 3: "key : value" pairs used by directives (지시). A PDF may put two on a line.
  const KEYS = '분류|발신|수신|발령일자|시행일자?|유효기간';
  head.forEach((t, i) => {
    const re = new RegExp(`(${KEYS})\\s*[:：]\\s*(.+?)(?=\\s+(?:${KEYS})\\s*[:：]|$)`, 'g');
    let any = false;
    for (const kv of t.matchAll(re)) {
      any = true;
      const k = kv[1]!;
      const v = kv[2]!;
      if (k === '분류' && !header.rule_no) {
        const m = new RegExp(`([가-힣]{2,14}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\s\\-]+?)\\s*호`).exec(v);
        if (m) {
          header.issuer = m[1];
          header.rule_type = m[2];
          header.rule_no = `제${squash(m[3]!)}호`;
        }
      } else if (k === '발령일자' && !header.issued_date) header.issued_date = parseDate(v);
      else if (k.startsWith('시행') && !header.effective_date) header.effective_date = parseDate(v);
      else if (k === '유효기간') header.valid_until = parseDate(v);
    }
    if (any && /^(?:분류|발신|수신|발령일자|시행일자?|유효기간)\s*[:：]/.test(t)) consumed.add(i);
  });

  // Title: prefer a line that ends like a regulation name; otherwise the first
  // substantial line that is not part of the header furniture. A cover set out as a table (a title
  // box beside the enactment history and the contents) is read cell by cell.
  const opensBody = (t: string) => /^목\s*차$/.test(t) || ARTICLE.test(t) || /^제\s*1\s*[장편]/.test(t);
  const stop = head.findIndex((t) => cellsOf(t).some((c) => c && opensBody(c)));
  const upto = stop === -1 ? head.length : stop;
  const furniture = (t: string) =>
    /^(국가법령정보센터|법제처)/.test(t) ||
    (squash(t).length <= 5 && /^[가-힣]+$/.test(squash(t)) && /부$|처$|청$|원$/.test(squash(t))) || // "국 방 부"
    /^[\d\-\s]+[가-힣]?\d*$/.test(t) ||
    /^\d[\d-]*-[가-힣]\d+$/.test(t) || // filing codes
    // An entry of a table of contents ("제 5 장 계약의 체결 및 이행 ······ 27") and a chapter's heading name a part.
    LEADERS.test(t) ||
    DIVISION.test(t);
  const candidates: string[] = [];
  const cells: string[] = [];
  for (let i = 0; i < upto; i++) {
    const t = head[i]!;
    if (!t || consumed.has(i) || t.startsWith('[')) continue;
    if (t.startsWith('|')) {
      for (const c of cellsOf(t))
        if (c.length >= 3 && c.length <= 80 && !furniture(c) && entriesIn(c).length === 0)
          cells.push(c.replace(/\s+/g, ' '));
      continue;
    }
    // Nor is a heading with its number, set in a box or in large print ("Ⅰ 추진 근거", "붙임 2 요약"), what the file is called.
    if (furniture(t) || (lines[i]?.printed && NUMBERED_PART.test(t))) continue;
    // A line longer than a title is prose, unless the file itself says it is the title: its first top-level heading
    // (a news article's headline runs past eighty characters, and the line under it, "Source: …", is no title).
    const headline = lines[i]?.heading === 1 && t.length <= TITLE_HEADING_MOST;
    if (t.length < 3 || (t.length > 80 && !headline)) continue;
    candidates.push(t.replace(/\s+/g, ' '));
  }
  const named = (t: string) => TITLE_END.test(squash(t).replace(/[」』"'”’]+$/, ''));
  // A cell is taken only for a name of a rule, and one longer than a label ("관련 규정" is no title).
  const title =
    candidates.find(named) ?? cells.find((c) => named(c) && squash(c).length >= 5) ?? candidates[0] ?? titleHint;
  header.title = title?.replace(/^[「『"'“‘]+|[」』"'”’]+$/g, '').trim();

  if (!header.effective_date) {
    // On one line: a heading that ends in "시행" ("동부구 세칙 시행") over a line that opens with a date is not a date of effect.
    const m = /시행일?[ \t]*[:：]?[ \t]*(\d{4})[ \t]*[.\-/년][ \t]*(\d{1,2})[ \t]*[.\-/월][ \t]*(\d{1,2})/.exec(joined);
    if (m) header.effective_date = ymd(m[1]!, m[2]!, m[3]!);
  }
  return header;
}

/** A heading that opens with its number, or with what it is put after the text as. */
const NUMBERED_PART =
  /^(?:[Ⅰ-Ⅻ①-⑳]|[IVX]{1,4}[.)]|\d{1,2}(?:-\d{1,2})?[.)]?\s|(?:질문|사례|과제)\s?\d|(?:붙임|별첨|별지|참고|부록)(?=[\s\d]))/u;

/** How long the longest run of leader dots in a line is drawn: "…" is three dots and "‥" two. */
function leaderDots(t: string): number {
  let most = 0;
  // Some are set with a space after each: "Artículo 3. Plazos. . . . . . . . 12".
  for (const m of t.matchAll(/[·.․‥…•ㆍ･](?:\s?[·.․‥…•ㆍ･])*/g))
    most = Math.max(
      most,
      [...m[0]].reduce((n, c) => n + (c === '…' ? 3 : c === '‥' ? 2 : c === ' ' ? 0 : 1), 0),
    );
  return most;
}

/** A line of a table of contents: a run of leader dots, and the page it names at its end ("… 44", "··· 33-3", "··· 1 9"). */
const contentsEntry = (t: string) =>
  leaderDots(t) >= CONTENTS_DOTS && /\d{1,4}(?:\s*[-–]\s*\d{1,4})?\s*$/.test(t) && /\p{L}/u.test(t);
/** One whose name left little room or none for the leaders, told by an entry just before it: "… ···26-69", "… 25-49". */
const SHORT_ENTRY = /(?:[·.․‥…•ㆍ･]{2,}\s*\d{1,4}|[·.․‥…•ㆍ･\s]\d{1,3}\s*[-–]\s*\d{1,4})(?:\s*[-–,]\s*\d{1,4})*$/;
/** A wrapped entry's first line goes on in the next: the next line is its tail, opening without a number of its own. */
const opensEntry = (t: string) => /^(?:제\s*\d+|\d{1,3}[.)]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]|[가나다라마바사아자차카타파하][.)])/.test(t);

/** Runs of entries this many lines apart or fewer are one table of contents: its chapters' names stand between them. */
const CONTENTS_GAP = 12;
/** The share of a table's entries that the text names again, under which it is no contents of this text. */
const CONTENTS_AGAIN = 0.3;
/** The title of an index stands within this many lines above its first entry. */
const INDEX_TITLE_WITHIN = 6;
/** What an entry names, without its number and its page: letters and figures, as far as its first line may have wrapped. */
const entryName = (t: string) =>
  t
    .replace(/[·.․‥…•ㆍ･]{2,}.*$/u, '')
    .replace(/^(?:제?\s*\d+\s*[편장절관조]?|[가나다라마바사아자차카타파하])[.)\s]\s*/u, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .slice(0, 18);

/**
 * A table of contents wherever it stands: three entries or more one after another, each a name, leader dots and a page
 * ("18. 시민체육대회에 참가하기 위한 계약직 사서의 근무기간 연장가능성 ……… 44"), with the first lines of entries
 * that wrapped onto a second. Taken out whole: its entries would otherwise be read as headings with nothing under them.
 * A single line with leaders in the text (a total and its figure) stays.
 *
 * What it lists has to be in the text. A book of rulings closes with an index of every ruling of the volumes before
 * it, each with the volume and page it is in, set just as a table of contents is: nothing it names is in this book,
 * and taken out, the book no longer said which volume holds what. Such a table stays, an entry to a line.
 */
function withoutContentsRuns(lines: Line[]): Line[] {
  const entry: boolean[] = [];
  for (const [i, l] of lines.entries()) {
    const t = l.text.trim();
    const near = entry[i - 1] || entry[i - 2];
    const short = !!near && !l.table && SHORT_ENTRY.test(t);
    entry.push(contentsEntry(t) || (short && (/\p{L}/u.test(t) || !entry[i - 1])));
  }
  /** A line of an entry that wrapped, before its last: the entry ends in the next, or in the one after that. */
  const wraps = (k: number, more = 1): boolean =>
    !entry[k] &&
    k + 1 < lines.length &&
    lines[k]!.text.trim().length <= 80 &&
    !opensEntry(lines[k + 1]!.text.trim()) &&
    (entry[k + 1]! || (more > 0 && wraps(k + 1, more - 1)));
  const runs: number[][] = [];
  for (let i = 0; i < lines.length; ) {
    if (!entry[i]) {
      i++;
      continue;
    }
    const run = [i];
    let j = i + 1;
    while (j < lines.length) {
      if (!entry[j] && !wraps(j)) break;
      run.push(j++);
    }
    const entries = run.filter((k) => entry[k]).length;
    if (entries >= CONTENTS_RUN) {
      // An entry wrapped across the run's start: its first line stands just before.
      const first = lines[i]!.text.trim();
      if (
        i > 0 &&
        !opensEntry(first) &&
        lines[i - 1]!.text.trim().length <= 80 &&
        opensEntry(lines[i - 1]!.text.trim())
      )
        run.unshift(i - 1);
      runs.push(run);
    }
    i = j;
  }
  if (runs.length === 0) return lines;
  const tables: number[][][] = [];
  for (const run of runs) {
    const last = tables.at(-1);
    if (last && run[0]! - last.at(-1)!.at(-1)! <= CONTENTS_GAP) last.push(run);
    else tables.push([run]);
  }
  const inRuns = new Set(runs.flat());
  const text = lines
    .filter((_, k) => !inRuns.has(k))
    .map((l) => l.text)
    .join('')
    .replace(/[^\p{L}\p{N}]/gu, '');
  // Every line that is no entry: where the chapters of an index are named over what they list.
  const named = squash(
    lines
      .filter((_, k) => !entry[k])
      .map((l) => l.text)
      .join(''),
  ).replace(/[^\p{L}\p{N}]/gu, '');
  const drop = new Set<number>();
  const kept = new Map<number, Line>();
  for (const table of tables) {
    const names = table.flatMap((run) => run.map((k) => entryName(lines[k]!.text.trim()))).filter((n) => n.length >= 2);
    const again = names.filter((n) => text.includes(n)).length;
    for (const k of table.flat()) drop.add(k);
    if (names.length === 0 || again >= names.length * CONTENTS_AGAIN) continue;
    // An index of what is elsewhere: each entry on a line of its own, its wrapped lines together, its page after it and
    // the dots left out. What a line of it is besides (the page's running head, a chapter's name) is no part of an entry.
    const from = table[0]![0]!;
    const to = table.at(-1)!.at(-1)!;
    const seen = new Map<string, number>();
    const drawn = (t: string) => t.replace(/\d+/g, '#').replace(/\s+/g, '');
    for (let k = from; k <= to; k++)
      if (!entry[k]) seen.set(drawn(lines[k]!.text), (seen.get(drawn(lines[k]!.text)) ?? 0) + 1);
    // Its title, printed over it, heads it: without one it was read as more of the chapter before it.
    for (let k = from - 1; k >= 0 && k >= from - INDEX_TITLE_WITHIN; k--)
      if (/\S\s*(?:목\s*차|색\s*인|차\s*례)$|\b(?:index|contents)$/i.test(lines[k]!.text.trim())) {
        kept.set(k, { ...lines[k]!, heading: 1 });
        break;
      }
    let name = '';
    for (let k = from; k <= to; k++) {
      const t = lines[k]!.text.trim();
      if (!entry[k]) {
        if (/\d\s*$/.test(t) && (seen.get(drawn(t)) ?? 0) >= CONTENTS_RUN) drop.add(k);
        else if (opensEntry(t) || !(drop.has(k) || wraps(k))) {
          drop.delete(k);
          name = '';
        } else {
          drop.add(k);
          name += `${t} `;
        }
        continue;
      }
      const m = /^(.*?)(?:\s*[·.․‥…•ㆍ･][·.․‥…•ㆍ･\s]*|\s+)(\d[\d\s,~–-]*)$/u.exec(t);
      // The index's own chapters, with the pages of this book they begin on.
      const own = !!m && /^\d+$/.test(m[2]!.trim()) && named.includes(entryName(t));
      if (!own)
        kept.set(k, {
          ...lines[k]!,
          text: m ? `${`${name}${m[1]}`.trim()} · ${m[2]!.trim()}` : `${name}${t}`,
          apart: true,
        });
      name = '';
    }
  }
  return lines.flatMap((l, k) => (kept.has(k) ? [kept.get(k)!] : drop.has(k) ? [] : [l]));
}

/** Articles named one after another with nothing said under any, at the least, for them to be a list of the articles. */
const LISTED_RUN = 3;
/** The share of the articles listed that the text prints again further on, at the least, for the list to be its contents. */
const LISTED_AGAIN = 0.8;

/** A line longer than this names nothing: the longest are a name and all the dates it was amended on. */
const NAME_CHARS = 1000;

/** A line that names a part of a regulation and says nothing of it, and the article it names where it names one. */
function namesPart(line: string): { article?: string } | undefined {
  // What a list writes after a name, aside: when it was amended ("제1장 총칙 <개정 2010. 3. 17.>").
  const t = line.trim();
  if (t.length > NAME_CHARS) return undefined;
  const m = ARTICLE.exec(t);
  if (m) {
    const rest = t.slice(m[0].length).replace(/^\s*[<〈［[]?\s*삭\s*제\s*[>〉］\]]?/, '');
    return rest.replace(/[<〈［[][^>〉］\]]*[>〉］\]]/g, '').trim().length <= 2
      ? { article: `${m[1]}-${m[2] ?? 0}` }
      : undefined;
  }
  const name = t.replace(/\s*[<〈［[][^>〉］\]]*[>〉］\]]\s*$/, '');
  return DIVISION.test(name) || ADDENDUM.test(name) || (!!annexHead(name) && name.length <= 40) ? {} : undefined;
}

/**
 * Contents with no title over them and no page after their entries: the name of every article one under another, and
 * then the body, which prints each again with what it says. The national law database puts such a page before every
 * law it exports. Read as the body, each article was its name and nothing more, and what the articles say, coming
 * after the last of them, was kept by the chapter, a dozen articles in one passage called a preamble: asked for one
 * article by its number, the search had a name to give.
 *
 * It is told from a body by what a body cannot do: name article after article with nothing under any, and then print
 * most of them again. A run of deleted articles is printed once.
 */
function withoutListedHeadings(lines: Line[]): Line[] {
  const names = lines.map((l) => (l.table || l.figure ? undefined : namesPart(l.text)));
  for (let i = 0; i < lines.length; ) {
    if (!names[i]) {
      i++;
      continue;
    }
    let end = i;
    while (end < lines.length && (names[end] || !lines[end]!.text.trim())) end++;
    const listed = names.slice(i, end).flatMap((n) => (n?.article ? [n.article] : []));
    if (listed.length >= LISTED_RUN) {
      const after = new Set(
        lines.slice(end).flatMap((l) => {
          const m = ARTICLE.exec(l.text.trim());
          return m ? [`${m[1]}-${m[2] ?? 0}`] : [];
        }),
      );
      const again = listed.filter((a) => after.has(a)).length;
      // An article named here and nowhere further on stays: its name is all the text has of it.
      if (again >= LISTED_RUN && again >= listed.length * LISTED_AGAIN)
        return lines.filter((_, k) => k < i || k >= end || (!!names[k]?.article && !after.has(names[k]!.article!)));
    }
    i = end;
  }
  return lines;
}

/** What a contents entry and the heading it names have in common: the words, without spacing, marks, dates or the page. */
const entryKey = (line: string): string => {
  const t = line
    .trim()
    .replace(/\s*[<〈].*$/, '')
    .replace(/[·.…‥\s]+\d{1,4}$/, '');
  return (ARTICLE.exec(t)?.[0] ?? t).replace(/[^\p{L}\p{N}]/gu, '');
};

/**
 * Drops a table of contents. Its entries look like headings ("제 1 조 목적 5") and
 * would otherwise be cut into empty segments. The body starts where the numbering
 * restarts: the second "제1장", or the second "제1조" when there are no chapters.
 * Nothing the file says once is dropped: an entry goes because the body prints it again.
 */
function stripContents(given: Line[], slides = false): Line[] {
  const input = withoutContentsRuns(given);
  // Entries with a page number or dot leaders are contents lines wherever they are.
  const entry = (t: string) =>
    /^(?:제\s*\d+\s*[조장절편관]|부\s*칙|별표|별지|[[［【<〈]\s*별[표지])/.test(t) &&
    (/(?<![·.…‥])[·.…‥]{4,}\s*\d{0,4}$/.test(t) ||
      /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*[(（][^)）]*[)）]\s+\d{1,3}$/.test(t) ||
      /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s+[^()（）]{1,40}\s\d{1,3}$/.test(t) ||
      /^제\s*\d+\s*[장절편관]\s.{1,40}\s\d{1,3}$/.test(t));
  const leader = /(?<![·.…‥])[·.…‥]{6,}\s*\d{1,4}$/; // the tail of a wrapped entry
  const lines = input.filter((l) => {
    const t = l.text.trim();
    return !entry(t) && !leader.test(t);
  });

  // After an explicit "목 차" marker, entries may carry no page number at all
  // ("제 1 조 목적"). The contents end where prose begins: the first article heading
  // followed by text, or the first ordinary sentence.
  const toc = lines.findIndex((l, i) => i < 150 && /^목\s*차$/.test(l.text.trim()));
  if (toc === -1) return withoutListedHeadings(lines);
  // Contents set with leaders and pages are gone already, as a run (withoutContentsRuns). What is left of them under
  // the marker are the headings they named without a page ("제 2 장 위험관리 제도의 수립 및 운영"), each printed again
  // in the body: they go while what follows is printed again further on. The body's own headings are printed once.
  const marker = given.indexOf(lines[toc]!);
  /**
   * Where the body begins, its headings with it: those right over its first words, each of a larger part than the one
   * under it ("제1장 총칙", then "제1조(목적)"). They are the body's own, though a later regulation of the same file prints
   * them again as the body prints what contents list: an article's, and any that the contents have named before it.
   */
  const withHeadings = (body: number): number => {
    const listed = (k: number) =>
      given.slice(marker + 1, given.indexOf(lines[k]!)).some((l) => entryKey(l.text) === entryKey(lines[k]!.text));
    let from = body;
    let under = partRank(lines[body]?.text ?? '') ?? PARTS.length;
    while (from - 1 > toc) {
      const rank = partRank(lines[from - 1]!.text);
      if (rank === undefined || rank >= under || (PARTS[rank] !== '조' && !listed(from - 1))) break;
      under = rank;
      from--;
    }
    return from;
  };
  if (given.slice(marker + 1, marker + 6).some((l) => contentsEntry(l.text.trim()))) {
    // The leftovers are the run of division headings under the marker, as far as the last of them printed again
    // further on (a heading worded otherwise in the body does not end the run); a book whose body begins under the
    // marker with a chapter printed once keeps it. Only headings go: a text printed twice over keeps its body.
    // An article is known by its number and its name, whatever the body writes after them on the same line.
    const lastAt = new Map<string, number>();
    for (const [i, l] of lines.entries()) lastAt.set(entryKey(l.text), i);
    // A division, an addendum, an appendix, or an article named and nothing more ("제1조 (목적)"), as contents list them.
    const division = (line: string) => {
      // Its page, where contents give one after a mark or two ("제50조(…) · 17"), aside.
      const t = line.replace(/[·.…‥\s]+\d{1,4}$/, '');
      const article = ARTICLE.exec(t);
      return DIVISION.test(t) || ADDENDUM.test(t) || !!annexHead(t) || (!!article && t.length - article[0].length <= 2);
    };
    let end = toc;
    let k = toc + 1;
    for (; k < lines.length && division(lines[k]!.text.trim()); k++)
      if ((lastAt.get(entryKey(lines[k]!.text)) ?? -1) > k) end = k;
    let from = Math.min(end + 1, withHeadings(k));
    // The headings that open the body ("제1장 총칙") sit just above its first article, printed again in a copy of it.
    if (from < lines.length && ARTICLE.test(lines[from]!.text.trim()))
      while (from - 1 > toc && /^제\s*1\s*(?:장|절|편|관)(?!\s*의)/.test(lines[from - 1]!.text.trim())) from--;
    return [...lines.slice(0, toc), ...lines.slice(from)];
  }
  const headingLike = (t: string) =>
    /^(?:제\s*\d+\s*(?:조|장|절|편|관)|부\s*칙|[[［【<〈]?\s*별[표지]|\d{1,4}$)/.test(t);
  const prose = (t: string) => {
    const m = ARTICLE.exec(t);
    if (m) return t.length - m[0].length >= 8;
    return !headingLike(t) && t.length >= 30;
  };
  let body = lines.findIndex((l, i) => i > toc && prose(l.text.trim()));
  // Text set in short lines (slides, a report in clipped phrases) may come to no such sentence for pages: its body has
  // begun where the first entry is printed again, or, on slides, where the slide of the contents ends.
  const first = lines.findIndex((l, i) => i > toc && !l.figure && entryKey(l.text).length >= 2);
  if (first !== -1) {
    const again = lines.findIndex((l, i) => i > first && entryKey(l.text) === entryKey(lines[first]!.text));
    if (again !== -1 && (body === -1 || again < body)) body = again;
  }
  if (slides) {
    const next = lines.findIndex((l, i) => i > toc && l.page !== lines[toc]!.page);
    if (next !== -1 && (body === -1 || next < body)) body = next;
  }
  if (body === -1) return lines.filter((_, i) => i !== toc);
  body = withHeadings(body);
  // Only what the text prints again further on is an entry. A line printed once is all the file says of it, and stays,
  // wherever the body was taken to begin: a page number alone is no such line.
  const last = new Map<string, number>();
  for (const [i, l] of lines.entries()) last.set(entryKey(l.text), i);
  const entryAgain = (i: number) => {
    const t = lines[i]!.text.trim();
    return /^\d{0,4}$/.test(t) || (last.get(entryKey(t)) ?? -1) > i || (headingLike(t) && numberedAgain(lines, i));
  };
  return lines.filter((l, i) => i !== toc && (i < toc || i >= body || !!l.figure || !entryAgain(i)));
}

/** The numbered parts of a regulation, the largest first, and the place among them of the one a line opens. */
const PARTS = '편장절관조';
function partRank(line: string): number | undefined {
  const part = /^제\s*\d+\s*([편장절관조])/.exec(line.trim())?.[1];
  return part ? PARTS.indexOf(part) : undefined;
}

/** Whether a numbered heading ("제3장 보칙") is numbered again further on, under a title worded another way. */
function numberedAgain(lines: Line[], at: number): boolean {
  const number = (t: string) => /^제\s*(\d+)\s*(조|장|절|편|관)(?:\s*의\s*(\d+))?/.exec(t.trim())?.slice(1).join('-');
  const n = number(lines[at]!.text);
  // What has no number of its own ("부칙", "별표") is known by its words.
  return n !== undefined && lines.some((l, i) => i > at && number(l.text) === n);
}

const PARTICLE_START =
  /^(?:은|는|이|가|을|를|의|에|와|과|도|로|으로|에서|에게|부터|까지|하여|한다|하고|하며|되는|된다)(?=[\s,.)」』]|$)/;

/** The ends of two lines of a script written without spaces between words, a figure inside such a line among them. */
const UNSPACED_END = new RegExp(`[${UNSPACED}][\\d０-９]{0,4}$`, 'u');
const UNSPACED_START = new RegExp(`^[\\d０-９]{0,4}[${UNSPACED}]`, 'u');

/** Whether a line opens with a particle or an ending, which belongs to the word on the line before (wrapGlue). */
export const opensWithParticle = (text: string): boolean => PARTICLE_START.test(text);
const WORD_END = /[은는을를의에와과고며면여및,.;:)\]」』”"]$/;
/** What stands against the word after it, and what stands against the word before: brackets, stops, and dots between words. */
const OPENING = /[([{「『｢《〈“‘·‧･⋅ㆍ]$/;
const CLOSING = /^[,.;:)\]}」』｣》〉”’%·‧･⋅ㆍ]/;

/**
 * How to join two visual lines of a wrapped paragraph. Korean is typeset without
 * hyphenation and PDF text carries no reliable space at line ends, so whether the
 * break fell inside a word has to be inferred: from what the document itself writes
 * where no line breaks it, and else from what letters Korean writes a space between
 * (spacing.ts); a number is followed directly by its counter ("제2" + "항"). A Latin
 * word broken after its hyphen goes on without a space ("high-" + "level" is
 * "high-level", never "high- level"): whether the hyphen was the word's own or the
 * typesetter's, a space would split the word in two. Japanese, Chinese, Thai and their
 * neighbours write no spaces between words at all.
 */
export function wrapGlue(prev: string, next: string, trailingSpace?: boolean, written?: Written): '' | ' ' {
  if (/\p{Script=Latin}-$/u.test(prev) && /^\p{Ll}/u.test(next)) return '';
  if (/\p{Lu}{2}-$/u.test(prev) && /^\p{Lu}{2}/u.test(next)) return '';
  if (UNSPACED_END.test(prev) && UNSPACED_START.test(next) && !HANGUL.test(prev + next)) return '';
  if (trailingSpace) return ' ';
  const a = prev[prev.length - 1];
  const b = next[0];
  if (!a || !b) return '';
  if (HANGUL.test(a) && HANGUL.test(b)) {
    if (namesInRows(prev, next)) return ' ';
    if (written) {
      // What the document writes elsewhere decides: the two halves as one word ("정년퇴직" + "일이", as "정년퇴직일이"
      // stands elsewhere), or the two as words one after the other ("조직으로 둘").
      const left = bareWord(prev.slice(prev.lastIndexOf(' ') + 1));
      const right = bareWord(next.split(' ', 1)[0]!);
      const together = written.words.has(left + right);
      // A letter alone is no word to go by: forms set a label's letters apart ("범 위").
      const apart = [...left].length >= 2 && written.pairs.has(`${left} ${right}`);
      if (together !== apart) return together ? '' : ' ';
    }
    return spaceOdds(prev, next) + (written?.habit ?? 0) > 0 ? ' ' : '';
  }
  if (CLOSING.test(next) || OPENING.test(prev)) return '';
  if (isHangulish(b) && PARTICLE_START.test(next)) return '';
  if (WORD_END.test(prev)) return ' ';
  if (/\d/.test(a) && isHangulish(b)) return '';
  // The number of a part goes on from its first letter ("제" + "19조").
  if (a === '제' && /^\d+\s*(?:조|항|호|장|절|편|관|목|차|회|기)/.test(next)) return '';
  if (isHangulish(a) && isHangulish(b)) return '';
  return ' ';
}

/** Names set in rows ("가온별 한누리 나래솔" over "다솜결 …"): words all of one length, which no sentence has in a row. */
function namesInRows(prev: string, next: string): boolean {
  const all = [...prev.split(' ').slice(-3), ...next.split(' ').slice(0, 3)];
  return all.length === 6 && all.every((w) => /^[가-힣]{2,4}$/.test(w) && w.length === all[0]!.length);
}

/** A word without the marks around it: quotes, brackets, punctuation. */
const bareWord = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * What a document writes where no line breaks it, from each line's words but its first and its last (which may be the
 * halves of a word a break cut) and every word of a table's row: the words, and the pairs of words written one after
 * the other. And where it breaks its lines: anywhere, or between words only (spacing.ts, habitOf).
 */
export interface Written {
  words: Set<string>;
  pairs: Set<string>;
  habit: number;
}

const HANGUL = /[가-힣]/;
const inKorean = (line: string, next: string) =>
  HANGUL.test(line.trimEnd().at(-1) ?? '') && HANGUL.test(next.trimStart()[0] ?? '');

function wordsWritten(lines: readonly Line[]): Written {
  const written: Written = { words: new Set(), pairs: new Set(), habit: 0 };
  const breaks: number[] = [];
  for (const [i, l] of lines.entries()) {
    if (l.figure || !l.text) continue;
    const next = lines[i + 1];
    if (l.full && !l.trailingSpace && !l.table && next && !next.table && !next.figure && inKorean(l.text, next.text))
      breaks.push(spaceOdds(l.text.trimEnd(), next.text.trimStart()));
    const all = l.text.split(/\s+/).map(bareWord);
    // A space is a space wherever it stands on the line: every two words side by side are a pair.
    for (let i = 1; i < all.length; i++) if (all[i - 1] && all[i]) written.pairs.add(`${all[i - 1]} ${all[i]}`);
    const whole = l.table ? all : all.slice(1, -1);
    for (const w of whole) if (w) written.words.add(w);
  }
  written.habit = habitOf(breaks);
  return written;
}

interface Para extends Cut {
  text: string;
  page?: number;
  heading?: number;
  /** A row of a table, as "| a | b |". */
  table?: boolean;
  /** The first row of its table. */
  begins?: boolean;
  /** Code between its fences, all its lines in one text (parse/types.ts). */
  code?: boolean;
  /** An item of a list the file marks as one, and how many others it lies in (parse/types.ts). */
  nested?: number;
  /** Printed this many times larger than the body text (PDF). */
  scale?: number;
  /** A picture at this place. `text` is its caption and is not part of the unit's text. */
  figure?: Figure;
}

/**
 * Rejoin visual lines into paragraphs. Only PDF needs this; other formats already
 * give one line per paragraph. A line continues the previous one when the previous
 * visual line reached the right margin and this one does not open a new unit.
 */
/** Whether a line ends in three figures or more, as a row of a table does. */
function endsInFigures(text: string): boolean {
  const words = text.trim().split(/\s+/);
  let n = 0;
  for (let i = words.length - 1; i >= 0 && FIGURE.test(words[i]!); i--) n++;
  return n >= 3;
}

/** The caption a document gives a table or a figure: "표 1. 분기별 실적 추이", "그림 3 수출 비중", "Exhibit 2: Revenue by region". */
const CAPTION =
  /^(?:표|그림|도표|차트|Table|Figure|Fig\.|Exhibit|Chart)\s*\d{1,3}(?:[-.]\d{1,2})?\s*[.:：]?\s+\S.{0,70}$/i;
/** A table's or a figure's source or note, printed under it: "자료: …", "주: …", "Source: …". */
const SOURCE_NOTE = /^(?:자료|출처|주|Source|Sources|Note|Notes)\s*[:：]/i;

/** Two runs of a line set far apart, as the PDF parser writes them (parse/pdf.ts). */
const SPREAD = /\S {2,}\S/;

/** The letters Korean documents number items with, in their order: "가.", "나.", … "하.". */
const LETTERS = '가나다라마바사아자차카타파하';
const LETTER_ITEM = /^([가나다라마바사아자차카타파하])(?:[.)]\s|\.(?=[가-힣「『‘“]))/;

/** A line that ends in a year and a month, the day still to come: "…(대법원 1992. 7.". */
const DATE_TO_MONTH = /(?:^|\D)(?:19|20)\d{2}\s*\.\s*\d{1,2}\s*\.\s*$/;
/** A line printed this many times larger than the body text is a heading's. */
const HEADING_SCALE = 1.15;
/** How wide a word is set, in the letters of a Hangul face: a Latin letter, a figure or a mark takes about half. */
const lettersWide = (word: string) => [...word].reduce((n, c) => n + (isHangulish(c) ? 1 : 0.55), 0);
/** How the first words of a text under its heading begin: a capital, a quotation mark, an item's bracket. */
const OPENS_TEXT = /^[(\p{Lu}“"'‘]/u;
/** A heading wrapped over lines holds this many characters at the most, all its lines together. */
const HEADING_LONGEST = 120;

function toParagraphs(
  lines: CutLine[],
  startsUnit: (text: string) => boolean,
  bySize = false,
  written?: Written,
): Para[] {
  const out: Para[] = [];
  let prev: Line | undefined;
  let lastLetter = -1;
  for (const line of lines) {
    const text = line.text.trim();
    if (line.figure) {
      // A picture ends the paragraph before it and never joins the one after.
      out.push({ text, page: line.page, figure: line.figure });
      prev = undefined;
      continue;
    }
    if (!text) continue;
    if (line.code) {
      out.push({ text, page: line.page, code: true });
      prev = undefined;
      continue;
    }
    const last = out[out.length - 1];
    // A line printed at another size is not the rest of the line above it: a heading under a full line of text.
    // (Not in the statute grammar, which finds its units by their numbers, and whose segments must stay as they were cut.)
    const resized = bySize && Math.abs((line.scale ?? 1) - (prev?.scale ?? 1)) >= 0.25;
    // A line that ends in a run of figures is a row of a table printed without rules ("매출액 1,462 1,503 1,720"):
    // the line under it is the next row, not the rest of a sentence.
    const row = bySize && !!prev && endsInFigures(prev.text);
    // "다." opens an item only after "나.": a sentence wrapped after its stem ("상향 조정했" / "다. 도킹 …") is not a list.
    const letter = LETTER_ITEM.exec(text);
    const inTurn = !letter || LETTERS.indexOf(letter[1]!) === 0 || LETTERS.indexOf(letter[1]!) === lastLetter + 1;
    // A date broken after its month ("(대법원 1992. 7." / "28. 선고 …") goes on with its day: no item opens there.
    const dayOfDate = !!prev && DATE_TO_MONTH.test(prev.text) && /^\d{1,2}\.\s/.test(text);
    const opens = PARAGRAPH_START.test(text) && inTurn && !dayOfDate;
    // A line set as runs far apart ("COMPANY UPDATE    가람전자", a label and its value) reaches the margin without
    // being wrapped: a wrapped line is one run. The PDF parser marks such a gap with two spaces.
    const spread = !!prev && (SPREAD.test(prev.text) || SPREAD.test(text));
    // A section's heading that fills its column ends with its own full stop, and the text begins under it: "§ 7.31 Who
    // keeps the log." over "(a) The keeper of the lamps …".
    const headEnds = !!last && SECTION_HEADING.test(last.text) && /[.\]]$/.test(last.text) && OPENS_TEXT.test(text);
    const continues =
      !!last &&
      !!prev?.full &&
      !headEnds &&
      !line.heading &&
      !line.apart &&
      !line.table &&
      !resized &&
      !row &&
      !spread &&
      (!startsUnit(text) || dayOfDate) &&
      !opens;
    // A heading printed larger than the text and wrapped where its measure ends goes on in a line of its own size that
    // opens nothing ("1.군 보건의료기관이 ‘공공보건의료기관’에" / "해당하는지 여부"): its lines stop short of the margin,
    // as a heading's do, and are one heading.
    const headingGoesOn =
      bySize &&
      !!prev &&
      !!last &&
      !last.table &&
      (prev.scale ?? 1) >= HEADING_SCALE &&
      // It wrapped: the word this line opens with would not have fitted in the room left on the line above. Only a
      // heading the text numbers or marks goes on so: a label and its value, an item of a list, a line that ends in a
      // figure, are rows of a box.
      prev.room !== undefined &&
      startsUnit(last.text) &&
      !spread &&
      !/\d[\d,.%)]*$/.test(prev.text) &&
      lettersWide(text.split(' ', 1)[0]!) > prev.room &&
      Math.abs((line.scale ?? 1) - (prev.scale ?? 1)) < 0.05 &&
      !line.table &&
      !line.apart &&
      !startsUnit(text) &&
      !opens &&
      last.text.length + text.length <= HEADING_LONGEST;
    if (letter && inTurn) lastLetter = LETTERS.indexOf(letter[1]!);
    if ((continues || headingGoesOn) && last) {
      // A heading that left a letter's room or more and still went on below broke where a word ends: a setting that
      // breaks anywhere would have filled the room with the word's next letters.
      const glue =
        headingGoesOn && !continues && (prev?.room ?? 0) >= 1
          ? ' '
          : wrapGlue(last.text, text, prev?.trailingSpace, written);
      last.text = joinWrapped(last.text, text, glue, (w) => !!written?.words.has(w));
    } else
      out.push({
        text,
        page: line.page,
        heading: line.heading,
        ...(line.table ? { table: true } : {}),
        ...(line.begins ? { begins: true } : {}),
        ...(line.scale ? { scale: line.scale } : {}),
        ...(line.called ? { called: line.called } : {}),
        ...(line.plain ? { plain: true } : {}),
        ...(line.leads ? { leads: true } : {}),
        ...(line.clause ? { clause: true } : {}),
        ...(line.nested === undefined ? {} : { nested: line.nested }),
      });
    prev = line;
  }
  return out;
}

/** A list cut where `kind` changes from one to the next. */
function runsBy<T>(items: readonly T[], kind: (item: T) => boolean): T[][] {
  const runs: T[][] = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (last && kind(last[0]!) === kind(item)) last.push(item);
    else runs.push([item]);
  }
  return runs;
}

/** What a passage is known by: its letters and figures, and not the fences around its code. */
const wordsOf = (text: string): string => normForHash(text.replace(/^(?:`{3,}|~{3,}).*$/gm, ''));

function make(
  ordinal: number,
  kind: SegmentKind,
  key: string,
  label: string,
  path: string[],
  paras: Para[],
): SegmentDraft {
  // A table right under another is told from it by the empty line between them: each has a head of its own.
  const shown = paras.filter((p) => !p.figure);
  const lines = (some: Para[]) =>
    cleanText(some.map((p, i) => (p.begins && some[i - 1]?.table ? `\n${p.text}` : p.text)).join('\n'));
  // Code keeps its lines and their indents; the text around it is cleaned as ever.
  const text = shown.some((p) => p.code)
    ? runsBy(shown, (p) => !!p.code)
        .map((run) => (run[0]!.code ? run.map((p) => p.text).join('\n') : lines(run)))
        .filter(Boolean)
        .join('\n')
    : lines(shown);
  const pages = paras.map((p) => p.page).filter((p): p is number => typeof p === 'number');
  const figures = paras.flatMap((p) => (p.figure ? [{ figure: p.figure, page: p.page }] : []));
  const body = wordsOf(text);
  // An index says where things are and nothing of them: it is searched, and nothing is written from it.
  const material = !(body.length < 40 && /삭제/.test(body)) && body.length >= 8 && !indexLike(text);
  return {
    ordinal,
    kind,
    key,
    label,
    path: [...path],
    text,
    tokens: estimateTokens(text),
    norm_hash: shortHash(body, 32),
    page_start: pages.length ? Math.min(...pages) : undefined,
    page_end: pages.length ? Math.max(...pages) : undefined,
    material,
    ...(figures.length ? { figures } : {}),
  };
}

/**
 * How a figure's text is stored: a marker and the caption on the first line, what was read in
 * the picture below it, then the letters found in it under a line of their own. The markers
 * are syntax, like {{원문:…}}: the same in every content language, and the client takes them
 * off before showing the text.
 */
const FIGURE_MARK = '[그림]';
const FIGURE_LETTERS = '그림 속 글자:';

/** What a figure says, as text: the caption its document gives it and what a vision model read in it. */
export function figureText(f: Figure): string {
  const parts = [`${FIGURE_MARK}${f.caption ? ` ${f.caption}` : ''}`];
  if (f.words) parts.push(f.words);
  if (f.reading?.description) parts.push(f.reading.description);
  if (f.reading?.text) parts.push(`${FIGURE_LETTERS}\n${f.reading.text}`);
  return parts.join('\n');
}

export const isFigureText = (text: string): boolean => text.startsWith(FIGURE_MARK);

/**
 * A stored figure text with a new reading of its picture in place of the one it was made with: the caption and the words
 * its document gives stay. Null when the reading it was made with is not found in it, which leaves it to the next
 * reading of its file. Pure.
 */
export function figureTextReread(
  text: string,
  was: { description?: string; text?: string },
  now: NonNullable<Figure['reading']>,
): string | null {
  if (!isFigureText(text)) return null;
  const from = was.description ? `\n${was.description}` : was.text ? `\n${FIGURE_LETTERS}` : '';
  const at = from ? text.indexOf(from) : text.length;
  if (at < 0) return null;
  return [text.slice(0, at), now.description, now.text && `${FIGURE_LETTERS}\n${now.text}`].filter(Boolean).join('\n');
}

export const withoutFigureMark = (text: string): string =>
  isFigureText(text) ? text.slice(FIGURE_MARK.length).trimStart() : text;

/** A line cut out of a stored figure text, as a result shows it: without either marker, whose words the reader's search may have marked. */
export const figureSnippet = (html: string): string =>
  html
    .replace(/^\[(?:<mark>)?그림(?:<\/mark>)?\]\s*/, '')
    .replace(/(^|\n)(?:<mark>)?그림(?:<\/mark>)? 속 (?:<mark>)?글자(?:<\/mark>)?:\s*/g, '$1');

/** The caption and description of a stored figure text, without the letters read off the picture. */
export const figureDescription = (text: string): string =>
  withoutFigureMark(text).split(`\n${FIGURE_LETTERS}`)[0]!.trim();

/** The words printed in a figure, as a vision model copied them, and those its description quotes ('제도개선'): what the picture says in letters. */
export function figureWords(text: string): string[] {
  if (!isFigureText(text)) return [];
  const [description, letters = ''] = withoutFigureMark(text).split(`\n${FIGURE_LETTERS}`);
  const quoted = [...description!.matchAll(/['‘"“「『]([^'’"”」』\n]{2,80})['’"”」』]/g)].map((m) => m[1]!);
  return [...letters.split('\n'), ...quoted].map((w) => w.trim()).filter(Boolean);
}

/** A stored figure text as a model or an assistant reads it: the markers in the content language. */
export const figureForReader = (text: string): string =>
  isFigureText(text)
    ? text.replace(FIGURE_MARK, words.figure.mark).replace(`\n${FIGURE_LETTERS}`, `\n${words.figure.letters}`)
    : text;

/** The headings a picture is kept with, the nearest ones: a book goes five deep before the unit itself (편, 장, 절). */
const FIGURE_PATH = 6;

/** Turn the pictures found inside units into segments that follow the unit they were in. */
function withFigures(segments: SegmentDraft[]): SegmentDraft[] {
  const out: SegmentDraft[] = [];
  for (const { figures, untitled, ...seg } of segments) {
    // A unit that held nothing but pictures is only their anchor.
    if (seg.text.trim() || !figures?.length) out.push(seg);
    let n = 0;
    for (const { figure, page } of figures ?? []) {
      if (figure.reading?.kind === 'decoration') continue;
      n++;
      const text = figureText(figure);
      const caption = figure.caption && figure.caption.length <= 60 ? figure.caption : undefined;
      out.push({
        ordinal: 0,
        kind: 'figure',
        key: `그림:${figure.hash.slice(0, 16)}`,
        label: caption
          ? words.segment.figure(caption)
          : words.segment.figureOf(seg.label, (figures?.length ?? 0) > 1 ? n : undefined),
        // A picture sits under the headings of its unit; a unit named by its page has none of its own.
        path: (untitled ? seg.path : [...seg.path, seg.label]).slice(-FIGURE_PATH),
        text,
        tokens: estimateTokens(text),
        // The picture is the identity: the same picture in the next edition is the same segment, whatever is said about it.
        norm_hash: shortHash(`figure:${figure.hash}`, 32),
        page_start: page,
        page_end: page,
        // Nothing can be written from a picture that has neither a caption nor a reading.
        material: !!(figure.caption || figure.reading?.description || figure.reading?.text),
        media: { hash: figure.hash, mime: figure.mime, width: figure.width, height: figure.height },
      });
    }
  }
  return out;
}

/** Split an oversized unit at clause (항) boundaries so no segment exceeds the budget. */
function splitLong(seg: SegmentDraft, maxTokens: number): SegmentDraft[] {
  if (seg.tokens <= maxTokens) return [seg];
  // One line may be longer than a passage: a cell of a sheet holds up to 32,767 letters, an answer of several pages
  // among them. It is cut where its sentences end, and each piece may open a passage.
  const lines: string[] = [];
  const pieces = new Set<number>();
  /** The pieces of a row, but for its first: they stand in the table still. */
  const ofRow = new Set<number>();
  for (const line of seg.text.split('\n')) {
    const tokens = estimateTokens(line);
    if (tokens <= maxTokens) {
      lines.push(line);
      continue;
    }
    for (const [k, piece] of cutLine(line, Math.floor((maxTokens * line.length) / tokens)).entries()) {
      if (k) pieces.add(lines.length);
      if (k && line.startsWith('| ')) ofRow.add(lines.length);
      lines.push(piece);
    }
  }
  const groups: string[][] = [];
  let cur: string[] = [];
  let curTokens = 0;
  // A list that is cut says again what its items stand under (util/items.ts).
  const above = linesAbove(lines);
  // A table that is cut keeps in every part what its rows are read under: its head, and the row that names their section (util/table.ts).
  let tableHead = 0;
  let tableAt = 0;
  let tableEnd = 0;
  let inTable = false;
  // Code that is cut is code in every part: closed where one ends, and opened again as the next begins.
  const code = fencesOf(lines);
  const isRow = (at: number) => !code[at] && (ofRow.has(at) || !!lines[at]?.startsWith('| '));
  // What a row's head is read from: a piece of a row is neither a head nor the name of a section, whatever it says.
  const asRow = (line: string, at: number) => (ofRow.has(at) ? '|  |  |' : line);
  lines.forEach((line, at) => {
    const t = estimateTokens(line);
    const row = isRow(at);
    if (row && !inTable) {
      tableEnd = at;
      while (isRow(tableEnd)) tableEnd++;
      tableHead = headRows(lines.slice(at, tableEnd).map((l, k) => asRow(l, at + k)));
      tableAt = at;
    }
    // A head is never cut in two: its rows say together what the columns are.
    const inHead = row && at > tableAt && at - tableAt < tableHead;
    const block = code[at];
    if (block) {
      // It is cut between its parts: after an empty line, or before one that is not set in.
      const parts = at > block.from && at < block.to && !!line && (!lines[at - 1] || /^\S/.test(line));
      const goesOver = curTokens + t > maxTokens && at < block.to;
      if (cur.length && goesOver && (at === block.from || parts || curTokens > maxTokens * 1.5)) {
        const inside = at > block.from;
        if (inside) cur.push(lines[block.to]!);
        groups.push(cur);
        cur = inside ? [block.opens] : [];
        curTokens = 0;
      }
      cur.push(line);
      curTokens += t;
      inTable = false;
      return;
    }
    const boundary = (row && !inHead) || pieces.has(at) || /^(?:[①-⑳㉑-㉟]|\d{1,2}\.\s)/.test(line);
    if (cur.length && curTokens + t > maxTokens && (boundary || (curTokens > maxTokens * 1.5 && !inHead))) {
      // Cut under the head of a table that has only just begun: the head goes with its rows, not after what came before it.
      const table = lines.slice(tableAt, tableEnd).map((l, k) => asRow(l, tableAt + k));
      const carried = row
        ? at > tableAt
          ? rowsAbove(table, at - tableAt).map((k) => table[k]!)
          : []
        : overLine(lines, at, above).map((k) => saidAgain(lines[k]!));
      const justBegun = row && carried.length > 0 && at - tableAt === carried.length && cur.length > carried.length;
      if (justBegun) cur.splice(cur.length - carried.length);
      groups.push(cur);
      cur = [...carried];
      curTokens = carried.reduce((n, h) => n + estimateTokens(h), 0);
    }
    cur.push(line);
    curTokens += t;
    inTable = row;
  });
  if (cur.length) groups.push(cur);
  if (groups.length <= 1) return [seg];
  return groups.map((g, i) => {
    const text = (i === 0 ? '' : `${words.segment.continued(seg.label)}\n`) + g.join('\n').trimEnd();
    return {
      ...seg,
      // Pictures stay with the last part: they follow the text they illustrate.
      figures: i === groups.length - 1 ? seg.figures : undefined,
      key: `${seg.key}#${i + 1}`,
      label: `${seg.label} (${i + 1}/${groups.length})`,
      text,
      tokens: estimateTokens(text),
      norm_hash: shortHash(wordsOf(text), 32),
    };
  });
}

/**
 * Which lines are real article headings. Body text can begin a line with a
 * reference ("제15조(휴가)에 따라"), and one misread number must not derail the
 * rest. Real headings form the longest increasing run of article numbers, so we
 * take the longest increasing subsequence of the candidates.
 */
function articleHeadings(paras: Para[], end: number): Map<number, { n: number; sub: number; title?: string }> {
  const cands: Array<{ i: number; n: number; sub: number; title?: string }> = [];
  for (let i = 0; i < end; i++) {
    const t = paras[i]!.text;
    const m = ARTICLE.exec(t);
    if (!m || REFERENCE.test(t)) continue;
    cands.push({ i, n: Number(m[1]), sub: m[2] ? Number(m[2]) : 0, title: m[3]?.trim() });
  }
  const out = new Map<number, { n: number; sub: number; title?: string }>();
  for (const k of risingRun(cands.map((c) => c.n * 1000 + c.sub))) {
    const c = cands[k]!;
    out.set(c.i, { n: c.n, sub: c.sub, title: c.title });
  }
  return out;
}

function segmentRegulation(paras: Para[], maxTokens: number): SegmentDraft[] {
  const out: SegmentDraft[] = [];
  let ordinal = 0;
  const push = (seg: SegmentDraft) => {
    for (const s of splitLong(seg, maxTokens)) out.push({ ...s, ordinal: ordinal++ });
  };

  const isAddendum = (t: string) => opensAddendum(t) || ADDENDUM_INLINE.test(t);
  const firstAddendum = paras.findIndex((p) => isAddendum(p.text));
  const bodyEnd = firstAddendum === -1 ? paras.length : firstAddendum;
  const headings = articleHeadings(paras, bodyEnd);
  const lastHeading = headings.size ? Math.max(...headings.keys()) : -1;

  const divisions: Array<{ rank: number; text: string }> = [];
  let buf: Para[] = [];
  let state: { kind: SegmentKind; key: string; label: string } = { kind: 'preamble', key: '머리', label: '머리말' };
  let addenda = 0;
  let tail = false; // inside addenda/appendices: no more article headings
  const appendixSeen = new Map<string, number>();
  /** What the lists of the appendices call each (annex.ts). */
  const listed = new Map<string, string>();
  let inList = false; // in the list of the appendices
  const pathNow = () => divisions.map((d) => d.text);
  let pathAtStart: string[] = [];
  let preambles = 0;

  const flush = () => {
    if (buf.length) {
      const seg = make(0, state.kind, state.key, state.label, pathAtStart, buf);
      if (inList) for (const [key, title] of titlesListed(seg.text)) listed.set(key, title);
      push(seg);
    }
    buf = [];
  };
  const start = (kind: SegmentKind, key: string, label: string, first: Para) => {
    flush();
    state = { kind, key, label };
    pathAtStart = kind === 'article' ? pathNow() : [];
    buf = [first];
  };

  const annexes = new Map(
    paras.flatMap((p, i) => {
      if (i <= lastHeading || p.figure || (p.table && !p.begins)) return [];
      // A form drawn as one table has its number in the first cell of it: the only thing its first row says.
      const head = annexHead(p.table ? onlyCell(p.text) : p.text);
      return head && !(p.table && head.bare) ? [[i, head] as const] : [];
    }),
  );
  /** Whether nothing stands under an appendix's number here, and the same number stands over something further on. */
  const listedOnly = (i: number, key: string): boolean => {
    let next = i + 1;
    while (next < paras.length && !paras[next]!.text.trim() && !paras[next]!.figure) next++;
    return annexes.has(next) && [...annexes].some(([k, h]) => k > i && h.key === key);
  };
  /** What an appendix goes by: its number, and what the list, its own line or the lines under it call it. */
  const labelOf = (head: AnnexHead, i: number, line: string): string => {
    if (head.list) return head.mark;
    if (/[\p{L}]{2}/u.test(head.title.replace(/[<〈[(（][^>〉\])）]*[>〉\])）]/g, '')) || isDeleted(line)) {
      const own = `${head.mark} ${head.title}`.replace(/\s+/g, ' ');
      return own.length <= 80 ? own : head.key;
    }
    const under = function* () {
      for (let k = i + 1; k < paras.length && !annexes.has(k); k++) if (!paras[k]!.figure) yield paras[k]!.text;
    };
    const title = listed.get(head.key) ?? titleUnder(under());
    return title ? `${head.mark} ${title}` : head.mark;
  };

  paras.forEach((p, i) => {
    const t = p.text;
    // A caption is not a heading, whatever it looks like.
    if (p.figure) {
      buf.push(p);
      return;
    }

    if (i >= bodyEnd && isAddendum(t)) {
      // The word over all of them ("부칙", and under it "부칙 <제3호, …>") heads a list and says nothing.
      if (/^부\s*칙$/.test(t) && paras[i + 1] && isAddendum(paras[i + 1]!.text)) {
        tail = true;
        return;
      }
      addenda++;
      tail = true;
      const tag = ADDENDUM_INLINE.test(t) ? '' : t.replace(/^부\s*칙\s*/, '').trim();
      start('addendum', `부칙 ${addenda}`, tag ? `부칙 ${tag}` : `부칙 ${addenda}`, p);
      return;
    }

    // Appendices come after the articles. Before that, "별표 1" at a line start is a reference.
    if (i > lastHeading) {
      const head = annexes.get(i);
      // A line inside a form may begin as one does ("붙임. 보안대책 1부"): an appendix has its number or its brackets.
      if (head && !(head.bare && state.kind === 'appendix' && !inList)) {
        tail = true;
        // An entry of the list is the list's: its number comes again, over the appendix itself.
        const entry = !head.list && listedOnly(i, head.key);
        if (entry && inList) {
          buf.push(p);
          return;
        }
        const name = entry ? `${head.key.slice(0, 2)} 목차` : head.key;
        const n = (appendixSeen.get(name) ?? 0) + 1;
        appendixSeen.set(name, n);
        start('appendix', n === 1 ? name : `${name} (${n})`, name, p);
        inList = !!head.list || entry;
        if (!entry) state.label = labelOf(head, i, t);
        return;
      }
    }

    if (tail) {
      buf.push(p);
      return;
    }

    const dv = DIVISION.exec(t);
    if (dv && t.length <= 70 && !/[.。]$/.test(t) && !headings.has(i)) {
      const rank = DIVISION_RANK[dv[2]!] ?? 1;
      flush();
      while (divisions.length && divisions[divisions.length - 1]!.rank >= rank) divisions.pop();
      divisions.push({ rank, text: t.replace(/\s+/g, ' ') });
      preambles++;
      state = { kind: 'preamble', key: `머리 ${preambles}`, label: divisions[divisions.length - 1]!.text };
      pathAtStart = pathNow().slice(0, -1);
      return;
    }

    const h = headings.get(i);
    if (h) {
      const key = `제${h.n}조${h.sub ? `의${h.sub}` : ''}`;
      start('article', key, h.title ? `${key}(${h.title})` : key, p);
      return;
    }
    buf.push(p);
  });
  flush();
  return out;
}

/**
 * What a file of several rules says of itself above the first of them: its own title and date. The number, the date and
 * the name of the first rule are that rule's: taken for the file's, a book of rules went by the name of its first, and
 * was read as an edition of it.
 */
function headerOfBook(lines: Line[], first: RuleAt, titleHint?: string): DocumentHeader {
  const name = first.name && squash(first.name);
  const at = name ? lines.findIndex((l) => squash(l.text).includes(name)) : -1;
  return at > 0 ? readHeader(lines.slice(0, at), titleHint) : { ...(titleHint ? { title: titleHint } : {}) };
}

/** The passages of a text laid down in articles: of one rule, or of each of those the file holds, under its name (rules.ts). */
function segmentRules(paras: Para[], rules: RuleAt[], maxTokens: number): SegmentDraft[] {
  if (rules.length === 0) return segmentRegulation(paras, maxTokens);
  return rules.flatMap(({ from, name }, k) =>
    segmentRegulation(paras.slice(from, rules[k + 1]?.from), maxTokens).map((s) => ({
      ...s,
      key: ruleKey(s.key, k + 1),
      ...(name ? { label: `${name} ${s.label}`, path: [name, ...s.path] } : {}),
    })),
  );
}

// Numbering that opens a part of a document: "제2장 …", "Ⅱ. …", "3. …", "3.1 …", and the divisions English
// rules are written in ("Chapter 2 …", "Article 3 (Leave)", "Section 4. …").
const GENERIC_HEADING =
  /^(?:제\s*\d+\s*(?:[장절편]|부(?=\s))|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+\.|[IVX]{1,4}\.\s|\d{1,2}\.(?:\s|(?=[가-힣「『‘“]))|\d{1,2}(?:\.\d{1,2}){1,3}\.?\s|[□■◆●]\s?|(?:Chapter|Part|Article|Section|Clause|Annex|Appendix|Schedule|CHAPTER|PART|ARTICLE|SECTION|ANNEX|APPENDIX|SCHEDULE)\s+(?=(?:\d+(?:\.\d+)*|[IVXLC]+|[A-Z])(?:[\s.:(—–-]|$)))(.{1,60})$/;

/**
 * A section as statutes in English head it: "SEC. 104. LAMPS ON THE PIER.", "Sec. 12. Fees.", "§ 7.31 Who keeps the log". The
 * dot at its end is its own, and it may run over two lines. A section somebody cites goes on in small letters ("§706
 * (emphasis added). Pp. 26–29."), as a heading does only where all it says is in brackets: "§ 31 (repealed)".
 */
const SECTION_HEADING =
  /^(?:SEC\.|Sec\.|§{1,2})\s?\d[\dA-Za-z.:-]*\s+(?:(?!["“'‘([]*\p{Ll})[\p{Lu}“"'‘(].{1,170}|\([^()]{2,60}\))$/u;

/** A figure standing alone, with at most a unit or a mark: "40", "2.2배", "500,000원", "403.9만", "-3.5%", "4.0%p", "2026F", "▲3.1". */
const FIGURE = /^[-+(▲▼△▽]?\d[\d.,]*(?:%p?|배|x|bp|[만억조천]?원|[만억조천]|[FE])?\)?$/i;
const figuresIn = (text: string) => text.split(/\s+/).filter((t) => FIGURE.test(t)).length;
/** A line opening with a value, not a section number: no section is numbered from 0 or with a trailing zero ("0.9", "26.0", "3.00"). */
const VALUE_FIRST = /^(?:0\.\d|\d+\.\d*0\s)/;

/**
 * A heading recognised by its numbering. What follows the number must hold words: a line of
 * figures ("7.9 100", "0.50 0.32": the ticks of a chart's axis, a row of a table that lost its
 * rules) is not a heading, however it begins.
 */
function numberedHeading(text: string): boolean {
  const m = GENERIC_HEADING.exec(text);
  // "2.5 P/B 2.2배 500,000원 40" opens with what looks like a section number, but is a chart's
  // axis and its labels: a heading's words after its number hold a figure or none, not several.
  // Nor is a note that gives an address on the web ("2. https://harbour.example/lamps").
  return (
    !!m && /\p{L}/u.test(m[1]!) && !/^\(?https?:/i.test(m[1]!.trim()) && figuresIn(m[1]!) < 2 && !VALUE_FIRST.test(text)
  );
}

/** An item of a list, by how it ends: "3. Your income was more than the larger of:", "4. Support, and", "2. 등대 또는". */
const GOES_ON = /(?:[;,]|[A-Za-z)]\s*:|\s(?:and|or|및|또는))$/;
/** A line that closes a bracket it did not open is the end of a sentence begun above it: "(see / Schedule 2 (Form 7).)". */
const unbalanced = (t: string): boolean => {
  let open = 0;
  // The bracket of a number ("1)", "가)") closes nothing.
  for (const c of t.replace(/^[\p{L}\d]{1,3}[)）]/u, '')) {
    if (c === '(' || c === '（') open++;
    if ((c === ')' || c === '）') && --open < 0) return true;
  }
  return false;
};

/** The number of an item numbered "N." ("14. 해당 대출연도의 …", "3.단시간근무자"): what tells its place among the others. */
const itemNumber = (t: string): number | undefined => {
  const m = /^(\d{1,2})\.(?!\d)/.exec(t.trim());
  return m ? Number(m[1]) : undefined;
};
/** The numbers a heading opens with: [15, 1] of "15.1 …", [12] of "12. …". */
const headingNumbers = (t: string): number[] | undefined =>
  /^\d{1,2}(?:\.\d{1,2})*(?=[.\s]|$)/.exec(t.trim())?.[0].split('.').map(Number);
/** How deep a heading recognised by its numbering lies: "3.1", a box bullet, an article or a section come under what is above them, "3.1.2" under "3.1". */
const numberedLevel = (t: string) =>
  /^\d{1,2}(?:\.\d{1,2}){2,}/.test(t)
    ? /^[\d.]+/.exec(t)![0].split('.').filter(Boolean).length + 1
    : /^\d{1,2}\.\d/.test(t) || /^[□■◆●]/.test(t) || /^(?:article|section|clause)\s/i.test(t) || SECTION_HEADING.test(t)
      ? 3
      : 2;

const SENTENCE_END = /(?:[.。!?]|다\.?)[⁰¹²³⁴-⁹⁺⁻⁽⁾,]*$/;
/** What stands under a table: a note (주:, 주1)), its source (자료:, Source:), or a mark explained (*, ※, †, ¹). */
const TABLE_NOTE =
  /^(?:(?:주|註)\s*\d{0,2}\s*[:：)]|(?:자료|출처|비고|Source|Sources|Note|Notes)\s*[:：]|[*※†‡¹²³⁴⁵⁶⁷⁸⁹])/i;
/** A fence that opens and closes a code block or a display formula. */
const FENCE = /^(?:```|~~~|\$\$\s*$)/;
/** A footnote's definition, as Markdown writes one: "[^1]: …". */
const FOOTNOTE = /^\[\^[^\]\s]{1,20}\]:\s/;

/**
 * Paragraphs that go together whatever their length: a table with the caption and units above it
 * and the notes below it, a code block or a formula from fence to fence. Everything else is a
 * paragraph on its own. Footnote definitions are taken out and returned apart.
 */
function blocksOf(paras: Para[], isHeading: (p: Para) => boolean): { blocks: Para[][]; footnotes: Para[] } {
  const blocks: Para[][] = [];
  const footnotes: Para[] = [];
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!;
    if (!p.figure && FOOTNOTE.test(p.text)) {
      footnotes.push(p);
      continue;
    }
    if (!p.figure && !p.code && FENCE.test(p.text)) {
      const open = p.text.slice(0, 3);
      let end = i + 1;
      while (end < paras.length && !paras[end]!.text.startsWith(open)) end++;
      blocks.push(paras.slice(i, Math.min(end + 1, paras.length)));
      i = end;
      continue;
    }
    if (!p.table) {
      blocks.push([p]);
      continue;
    }
    let end = i;
    while (end + 1 < paras.length && paras[end + 1]!.table && !paras[end + 1]!.begins && !paras[end + 1]!.figure) end++;
    const block = paras.slice(i, end + 1);
    // The caption and the units right above it: short lines that are neither a sentence nor a heading.
    for (let k = 0; k < 2; k++) {
      const prev = blocks[blocks.length - 1];
      const q = prev?.length === 1 ? prev[0]! : undefined;
      if (!q || q.figure || q.table || q.text.length > 80 || SENTENCE_END.test(q.text) || isHeading(q)) break;
      blocks.pop();
      block.unshift(q);
    }
    // The notes right under it.
    while (
      end + 1 < paras.length &&
      block.length &&
      TABLE_NOTE.test(paras[end + 1]!.text) &&
      paras[end + 1]!.text.length <= 300 &&
      !paras[end + 1]!.figure
    ) {
      block.push(paras[++end]!);
    }
    blocks.push(block);
    i = end;
  }
  return { blocks, footnotes };
}

const letters = (text: string) => text.match(/\p{L}/gu)?.length ?? 0;

/** A line of figures with a few words: a chart's axis and its caption run together ("2.5 P/B 2.2배 40 60 3.0"). */
function mostlyFigures(text: string): boolean {
  const figures = figuresIn(text);
  return figures >= 3 || (figures >= 2 && figures * 2 > text.split(/\s+/).filter(Boolean).length);
}

/**
 * Lines a PDF prints as headings without marking them: printed at least a fifth larger than the
 * text that follows them on the page (which may be small print, as notes are), short, worded, not a sentence and not a run of figures, and followed by
 * text (a chart's caption is followed by the figures on its axes, and names no passage). A heading
 * printed over two lines is one heading ("이 리포트를" / "읽어야 하는 이유"). They name the passages
 * under them; they do not cut the text, so that segments stay what they were before the reader
 * knew the print size. Each is given with the words it names a passage by.
 */
function printedHeadings(paras: Para[]): Map<Para, string> {
  const out = new Map<Para, string>();
  const candidate = (p: Para | undefined): p is Para & { scale: number } =>
    !!p &&
    !!p.scale &&
    p.scale >= 1.2 &&
    !p.figure &&
    !p.table &&
    !p.heading &&
    p.text.length <= 60 &&
    /\p{L}/u.test(p.text) &&
    !/^[•◼■□▪▶►◆◇●○∙·\-–—*※]/.test(p.text) &&
    !SENTENCE_END.test(p.text) &&
    !mostlyFigures(p.text) &&
    !VALUE_FIRST.test(p.text);
  paras.forEach((p, i) => {
    if (!candidate(p)) return;
    const after = paras.slice(i + 1, i + 7).filter((q) => q.page === p.page && !q.figure);
    // Text under it: lines of words, or the rows of a table it is the title of ("포괄손익계산서" over "매출액 1,462 …").
    if (after.filter((q) => q.table || letters(q.text) >= 15 || endsInFigures(q.text)).length < 2) return;
    const sizes = after
      .filter((q) => !q.table)
      .map((q) => q.scale ?? 1)
      .sort((a, b) => a - b);
    const median = sizes[Math.floor(sizes.length / 2)] ?? 1;
    // A fifth larger than the text under it: the usual step from a heading to its text. Sizes are known to a tenth.
    if (p.scale < median * 1.2) return;
    const text = p.text.replace(/\s+/g, ' ');
    // The line right above in about the same print size on the same page is the heading's first line. A banner of
    // two words may be printed around a small logo ("COMPANY" / [logo] / "UPDATE"): one word each, it is still one.
    const skip =
      paras[i - 1]?.figure &&
      paras[i - 1]!.page === p.page &&
      !/\s/.test(text) &&
      !/\s/.test(paras[i - 2]?.text.trim() ?? ' ');
    const above = paras[i - (skip ? 2 : 1)];
    if (
      candidate(above) &&
      above.page === p.page &&
      Math.abs(above.scale - p.scale) <= Math.max(above.scale, p.scale) * 0.15 &&
      `${above.text} ${text}`.length <= 80
    ) {
      out.delete(above);
      out.set(p, `${above.text.replace(/\s+/g, ' ')} ${text}`);
      return;
    }
    out.set(p, text);
  });
  return out;
}

/** The label of a passage that no heading opens: the heading printed above it, if any, and its pages. */
function placeLabel(printed: string | undefined, paras: Para[], part: number): string {
  const pages = paras.map((p) => p.page).filter((n): n is number => typeof n === 'number');
  const where = pages.length ? words.segment.pages(Math.min(...pages), Math.max(...pages)) : undefined;
  if (printed && where) return words.segment.under(printed, where);
  return printed ?? where ?? words.segment.body(part);
}

/** A part is not cut for the sake of so few tokens at its end: they would be a passage that says nothing alone. */
const TAIL_LEAST = 120;
/** Headings with nothing under them that go on into the passage of the next one, in tokens. */
const HEADS_MOST = 200;

/**
 * `slides`: the file is a deck. A slide is the unit a reader thinks in, so numbering inside one does
 * not divide it; only its length can. `listed`: how the parts are numbered that the contents of the text list
 * (contents.ts): those are marked, and another line numbered so ("1. 행사 개요" in a sample letter) heads nothing.
 * `parts`: the part each page says it is of (parts.ts), by page from 1: no passage goes on from one into another.
 */
function segmentGeneric(
  paras: Para[],
  maxTokens: number,
  slides = false,
  listed?: ReadonlySet<string>,
  parts?: ReadonlyArray<string | null>,
): SegmentDraft[] {
  const out: SegmentDraft[] = [];
  let ordinal = 0;
  const partOf = (p: Para | undefined) => (p?.page && parts?.[p.page - 1]) || null;
  let partBefore = partOf(paras[0]);
  const path: Array<{
    level: number;
    text: string;
    given?: boolean;
    n?: number;
    numbers?: number[];
    /** The numbers it opens with, whoever says it is a heading. */
    count?: number[];
    division?: boolean;
    nested?: number;
  }> = [];
  let buf: Para[] = [];
  let tokens = 0;
  let part = 0;
  /** Whether what is gathered is headings and nothing under any of them. */
  let headsOnly = false;
  const target = Math.min(maxTokens, 700);
  const printed = printedHeadings(paras);
  // A heading printed three times or more in the file is a banner over each of its parts ("COMPANY UPDATE" over every
  // company's note), not the name of one. A passage it would name is named by the title printed on its first page.
  const bannerKey = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const timesPrinted = new Map<string, number>();
  for (const h of printed.values()) timesPrinted.set(bannerKey(h), (timesPrinted.get(bannerKey(h)) ?? 0) + 1);
  const banner = (h: string | undefined) => !!h && (timesPrinted.get(bannerKey(h)) ?? 0) >= 3;
  const index = new Map(paras.map((p, i) => [p, i]));
  /** The largest heading printed on the page a passage starts on, from where it starts, that is no banner. */
  const pageTitle = (first: Para): string | undefined => {
    let best: Para | undefined;
    for (let i = index.get(first) ?? paras.length; i < paras.length && paras[i]!.page === first.page; i++) {
      const p = paras[i]!;
      if (printed.has(p) && !banner(printed.get(p)) && (!best || (p.scale ?? 0) > (best.scale ?? 0))) best = p;
    }
    return best && printed.get(best);
  };
  /** The last heading printed but not marked, and the one in force when the passage being gathered began. */
  let lastPrinted: string | undefined;
  let printedAtStart: string | undefined;

  const push = (seg: SegmentDraft) => {
    for (const s of splitLong(seg, maxTokens)) out.push({ ...s, ordinal: ordinal++ });
  };
  const flush = () => {
    if (!buf.length) return;
    part++;
    const heading = path[path.length - 1]?.text;
    // A passage is named by the heading it starts under, as a citation names where it begins: the heading printed
    // at its top, before any of its text, or else the one in force from before it. Of the headings printed
    // together, the largest: a report's title over the banner above it ("SECTOR UPDATE").
    const largest = (ps: Para[]) =>
      ps
        .filter((p) => printed.has(p))
        .reduce<Para | undefined>((a, p) => (!a || (p.scale ?? 0) > (a.scale ?? 0) ? p : a), undefined);
    // A table's or a figure's caption at the top names it too ("표 1. 분기별 실적 추이"), and the source note
    // left over from the one before ("자료: …") is not yet the passage's text.
    const opening = (p: Para) => printed.has(p) || CAPTION.test(p.text) || SOURCE_NOTE.test(p.text);
    const body = buf.findIndex(
      (p) => !opening(p) && (!!p.figure || !!p.table || letters(p.text) >= 15 || endsInFigures(p.text)),
    );
    const top = body === -1 ? buf : buf.slice(0, body);
    const lead = largest(top);
    const caption = top.find((p) => !p.figure && CAPTION.test(p.text));
    const found = lead
      ? printed.get(lead)
      : caption
        ? caption.text.replace(/\s+/g, ' ')
        : (printedAtStart ??
          (() => {
            const l = largest(buf);
            return l && printed.get(l);
          })());
    // Without one it goes by the part it is of: "Opinion of the Court (p. 12)", not the name of the court over each opinion.
    const named = banner(found) ? (pageTitle(buf[0]!) ?? partOf(buf[0]) ?? found) : found;
    const label = heading ?? placeLabel(named, buf, part);
    const seg = make(
      0,
      'section',
      `${path.map((p) => p.text).join(' > ') || '본문'}#${part}`,
      label,
      path.slice(0, -1).map((p) => p.text),
      buf,
    );
    push(heading ? seg : { ...seg, untitled: true });
    buf = [];
    tokens = 0;
    headsOnly = false;
  };
  const add = (block: Para[]) => {
    if (!buf.length) printedAtStart = lastPrinted;
    if (!block.every((p) => p.leads)) headsOnly = false;
    for (const p of block) {
      buf.push(p);
      tokens += p.figure ? 0 : estimateTokens(p.text);
      if (printed.has(p)) lastPrinted = printed.get(p);
    }
  };
  // A line numbered like a subsection ("2.7 북미 OEM") heads a passage only when text follows it:
  // on a chart the same form is a value and its label, followed by more values.
  const followedByText = new Set(
    paras.filter((_, i) => paras.slice(i + 1, i + 4).some((q) => !q.figure && !q.table && letters(q.text) >= 15)),
  );
  // A heading printed larger than the text may run long, wrapped over lines (a ruling named by its whole question, not a point of a summary set off by "■");
  // one printed at the text's size is short, or it is a sentence that happens to open with a number.
  const items = listItems(paras);
  // Where the file marks its headings and its lists, an item of a list is what it says it is.
  const marks = paras.some((p) => p.heading);
  const numberedLine = (p: Para) => {
    if (marks && p.nested !== undefined) return false;
    const large = (p.scale ?? 1) >= HEADING_SCALE;
    if (p.plain || GOES_ON.test(p.text) || unbalanced(p.text)) return false;
    if (SECTION_HEADING.test(p.text)) return true;
    return (
      p.text.length <= (large && !SET_OFF.test(p.text) ? HEADING_LONGEST : 60) &&
      !/[.다]$/.test(p.text) &&
      !listed?.has(numbering(p.text).style) &&
      numberedHeading(large ? p.text.slice(0, 60) : p.text) &&
      (!/^\d+\.\d+\s/.test(p.text) || followedByText.has(p))
    );
  };
  const isHeading = (p: Para) => !!p.heading || !!p.clause || (numberedLine(p) && !items.has(p));
  // The chapters and the parts a text that is no regulation heads ("제 2 장 인 사"), each kind under the one that holds
  // it, and all above the items numbered in them.
  const divisions = [...new Set(paras.filter(isHeading).map((p) => rankOf(p.text)))]
    .filter((r) => r >= 0)
    .sort((a, b) => a - b);
  const { blocks, footnotes } = blocksOf(paras, isHeading);

  // How much is left of the part from each block on: up to the next heading, or the page of another part.
  const rest = new Array<number>(blocks.length + 1).fill(0);
  for (let i = blocks.length - 1; i >= 0; i--) {
    const ends = isHeading(blocks[i + 1]?.[0] ?? { text: '' }) || partOf(blocks[i + 1]?.[0]) !== partOf(blocks[i]![0]);
    const own = blocks[i]!.reduce((n, p) => n + (p.figure ? 0 : estimateTokens(p.text)), 0);
    rest[i] = own + (ends ? 0 : rest[i + 1]!);
  }

  // A slide with no title of its own is headed "슬라이드 N" by the parser: a place, not a name.
  for (const [at, block] of blocks.entries()) {
    const under = partOf(block[0]);
    if (under !== partBefore) {
      flush();
      // What was printed over the last part, and the headings numbered in it, say nothing of this one.
      lastPrinted = undefined;
      const above = path.map((h) => h.text);
      const own = above.findIndex((h) => !isVolume(h));
      if (under && own !== -1 && !saysPart(above, under)) path.splice(own);
      partBefore = under;
    }
    const size = block.reduce((n, p) => n + (p.figure ? 0 : estimateTokens(p.text)), 0);
    // The paragraph before ends with a colon: what follows is what it announces, and is not cut from it.
    const announced = /[:：]$/.test(buf[buf.length - 1]?.text ?? '');
    if (block.length > 1) {
      if (tokens + size > target && buf.length > 1 && !announced) flush();
      add(block);
      continue;
    }
    const p = block[0]!;
    if (p.figure) {
      add(block);
      continue;
    }
    const explicit = p.heading;
    const numbered = !explicit && isHeading(p);
    if (explicit || numbered) {
      const top = path[path.length - 1];
      // The first line of an untitled slide that reads like a heading is that slide's title: "슬라이드 4 · Ⅰ. 서론".
      if (numbered && top?.given && isSlidePlace(top.text) && buf.length === 1) {
        top.text = `${top.text} · ${p.text.replace(/\s+/g, ' ')}`;
        add(block);
        continue;
      }
      if (numbered && slides && top) {
        if (tokens + size > target && buf.length > 1) flush();
        add(block);
        continue;
      }
      // Whether the heading in force had text under it: a run of headings with none between them is a list of them
      // (contents printed at the top of a page), and a "1." after it starts the text, not a part of the last heading.
      const textUnder = part > 0 || (buf.length > 1 && !headsOnly);
      // A heading with nothing under it says only that something is there: the page a chapter opens with, the entries
      // of its own contents. It goes on into the passage of the next, where its words are read with a text. A slide
      // stays the unit it is, and a long run of headings is a list, which stands for itself.
      const above: boolean = !slides && headsOnly && tokens + (p.clause ? 0 : size) <= HEADS_MOST;
      if (!above) flush();
      // A heading the file itself marks (a slide, a styled heading) outranks one recognised by its numbering,
      // which opens a part within it and does not end it.
      const given = [...path].reverse().find((h) => h.given);
      const division = !explicit && divisions.includes(rankOf(p.text));
      const n = explicit || division ? undefined : itemNumber(p.text);
      let level = explicit ?? (division ? divisions.indexOf(rankOf(p.text)) + 1 : numberedLevel(p.text));
      if (!explicit && given) level = Math.max(level, given.level + 1);
      // Items of a list in another are numbered from 1 again in each: where they lie is known, and not told by number.
      if (p.nested) level += p.nested;
      else if (!explicit && !division) {
        // Items numbered "1.", "2.", … go by their numbers: one that goes on from an item above is its sibling, and a
        // run that starts again at 1 under an item lies within it ("14. …" holding "1. 문제의 제기", "2. …", "3. 결론",
        // then "15. …" beside "14."). A chapter above them holds them all.
        const chapter = [...path].reverse().find((h) => h.division);
        if (chapter) level = Math.max(level, chapter.level + 1);
        if (n !== undefined) {
          const numbered = [...path].reverse().filter((h) => h.n !== undefined && !h.nested);
          const before = numbered.find((h) => h.n! + 1 === n);
          if (before) level = before.level;
          else if (n === 1 && numbered[0] && textUnder) level = numbered[0].level + 1;
        }
      }
      // "15.1" is no part of "12. …", nor "3.2.1" of "2.4": the chapter it is in had no heading that was read as one.
      const numbers = explicit || division ? undefined : headingNumbers(p.text);
      const other = (h: (typeof path)[number]) =>
        !!numbers && numbers.length > 1 && !!h.numbers && h.numbers.some((x, i) => numbers[i] !== x);
      const astray = path.findIndex(other);
      if (astray !== -1) path.splice(astray);
      // "3.3.2" lies in "3.3" whatever stood between them: a heading without a number inside "3.3.1" ended with it.
      const count = headingNumbers(p.text);
      // "6." after a "5." the file marks as a heading is its sibling, though nothing marks it.
      const beside =
        !explicit && !p.nested && count
          ? path.findLast(
              (h) =>
                h.given &&
                h.count?.length === count.length &&
                h.count.every((x, i) => (i === count.length - 1 ? x + 1 : x) === count[i]),
            )
          : undefined;
      if (beside) level = beside.level;
      const holder = path.findLastIndex(
        (h) => !!count && !!h.count && h.count.length < count.length && h.count.every((x, i) => count[i] === x),
      );
      if (
        !explicit &&
        holder !== -1 &&
        path.slice(holder + 1).every((h) => !h.count || h.count.length >= count!.length)
      ) {
        path.splice(holder + 1);
        level = path[holder]!.level + 1;
      }
      while (path.length && path[path.length - 1]!.level >= level) path.pop();
      path.push({
        level,
        ...(numbers ? { numbers } : {}),
        ...(count ? { count } : {}),
        text: nameOf(p),
        given: !!explicit,
        ...(n === undefined ? {} : { n }),
        ...(division ? { division } : {}),
        ...(p.nested ? { nested: p.nested } : {}),
      });
      part = 0;
      // A clause says something on the line that names it.
      const heads: boolean = (!buf.length || above) && !(p.clause && p.text.length > (p.called?.length ?? 0) + 2);
      add(block);
      headsOnly = heads;
      continue;
    }
    if (tokens + size > target && buf.length > 1 && !announced && rest[at]! >= TAIL_LEAST) flush();
    add(block);
  }
  flush();
  // Footnotes are read apart from the text they annotate, as one unit at the end.
  if (footnotes.length) push(make(0, 'section', 'notes', words.segment.notes, [], footnotes));
  return out;
}

/** Below this much prose before its first article, a document is a regulation from its first line (title block, history, chapters). */
const PROSE_LINES = 6;
const PROSE_CHARS = 600;

/**
 * Where the statute grammar applies: -1 when the document has no articles, 0 when it is a
 * regulation from its first line, otherwise the line where the regulation inside it begins.
 *
 * A regulation opens with its title block, its amendment history and its chapter headings, and
 * then its articles. A document whose first article comes after a body of prose of its own (a
 * report with a regulation attached) is cut at its headings up to the title of that regulation
 * and at the articles from there on. The regulation runs to the end of the document.
 */
function statuteStart(lines: Line[]): number {
  const starts = lines.flatMap((l, i) => (ARTICLE.test(l.text.trim()) ? [i] : []));
  if (!starts.length && openingAppendix(lines) && asHeadings(lines).filter((l) => l.heading).length <= HEADS_OF_ONE)
    return 0;
  if (starts.length === 2 && shortRule(lines, starts)) return 0;
  if (starts.length < 3) return -1;
  // A regulation numbers its own articles in order: most steps from one to the next go up by one (제4조, 제5조) or to
  // an article put in between (제5조의2). Articles a text quotes as it reasons (제20조, then 제46조, then 제6조, as a
  // book of rulings does) stand in no order, and the text stays a text.
  const numbers = starts
    .filter((i) => !REFERENCE.test(lines[i]!.text.trim()))
    .map((i) => Number(ARTICLE.exec(lines[i]!.text.trim())![1]));
  let inOrder = 0;
  for (let k = 1; k < numbers.length; k++)
    if (numbers[k] === numbers[k - 1]! + 1 || numbers[k] === numbers[k - 1]) inOrder++;
  if (numbers.length < 3 || inOrder < (numbers.length - 1) * ARTICLES_IN_ORDER) return -1;
  const first = starts.find((i) => !REFERENCE.test(lines[i]!.text.trim())) ?? starts[0]!;
  let prose = 0;
  let chars = 0;
  for (let i = 0; i < first; i++) {
    const l = lines[i]!;
    const t = l.text.trim();
    if (l.table || l.figure || t.length < 40 || HISTORY.test(t) || HISTORY_DATED.test(t) || DIVISION.test(t)) continue;
    prose++;
    chars += t.length;
  }
  if (prose < PROSE_LINES || chars < PROSE_CHARS) return 0;
  // The regulation begins at its own title and chapter headings just above its first article.
  let at = first;
  while (at > 0 && at > first - 4) {
    const l = lines[at - 1]!;
    const t = l.text.trim();
    if (l.table || l.figure || !t || t.length > 60 || SENTENCE_END.test(t)) break;
    at--;
  }
  return at;
}

/** What of a rule is given out in a file of its own: its tables and its forms. What is attached to a letter (붙임) is a document. */
const OWN_FILE = /^(?:별표|별지|서식)/;

/**
 * The line of a rule's appendix given out by itself, as the national law database gives out each table and each form:
 * its number is the first thing the file prints, in brackets, on a line or in the only cell of a table's first row.
 */
function openingAppendix(lines: Line[]): string | undefined {
  const first = lines.find((l) => !l.figure && l.text.trim());
  const row = first?.text.trim().split('\n', 1)[0] ?? '';
  const line = first?.table ? onlyCell(row) : row;
  const head = annexHead(line);
  return head && !head.list && OWN_FILE.test(head.key) && /^[[［【〔<〈]/.test(head.mark) ? line : undefined;
}

/** What such a file is called: "도서관법 시행규칙 [별지 제3호서식] 열람 신청서". */
function titleOfAppendix(lines: Line[]): string | undefined {
  const opening = openingAppendix(lines);
  if (!opening) return undefined;
  const head = annexHead(opening)!;
  const rows = lines.filter((l) => !l.figure).flatMap((l) => l.text.split('\n'));
  const at = rows.findIndex((r) => (r.trim().startsWith('|') ? onlyCell(r) : r.trim()) === opening);
  return [ruleOfAnnex(opening), head.mark, annexTitle(`${head.mark} ${head.title}`) || titleUnder(rows.slice(at + 1))]
    .filter(Boolean)
    .join(' ');
}

/** Headings of its own a file that opens with an appendix may print and still be that one appendix. */
const HEADS_OF_ONE = 2;

/** Articles a rule printed in a book has at the least: fewer are quoted from one. */
const PRINTED_RULE = 5;

/** The rule a part of a book prints whole: where it begins, its title above its first article; -1 where it only quotes some. */
function printedRule(lines: Line[]): number {
  const starts = lines.flatMap((l, i) => {
    const m = l.table || REFERENCE.test(l.text.trim()) ? null : ARTICLE.exec(l.text.trim());
    return m ? [{ i, n: Number(m[1]) }] : [];
  });
  const k = starts.findIndex((s, j) => s.n === 1 && starts[j + 1]?.n === 2 && starts[j + 2]?.n === 3);
  if (k === -1 || starts.length - k < PRINTED_RULE) return -1;
  let at = starts[k]!.i;
  for (const first = at; at > 0 && at > first - 4; at--) {
    const above = lines[at - 1]!;
    const t = above.text.trim();
    if (above.table || above.figure || above.heading || !t || t.length > 60 || SENTENCE_END.test(t)) break;
  }
  return at;
}

/** A book as runs of lines read alike: its own text, and the rules it prints whole, each up to the next part. */
function runsOf(lines: Line[], heads: ReadonlySet<Line>): Array<{ rule: boolean; lines: Line[] }> {
  const out: Array<{ rule: boolean; lines: Line[] }> = [];
  const put = (rule: boolean, more: Line[]) => {
    const last = out.at(-1);
    if (!more.length) return;
    if (last && !rule && !last.rule) last.lines.push(...more);
    else out.push({ rule, lines: [...more] });
  };
  for (let i = 0; i < lines.length; ) {
    let end = i + 1;
    while (end < lines.length && !heads.has(lines[end]!)) end++;
    const part = lines.slice(i, end);
    const rule = printedRule(part);
    put(false, rule === -1 ? part : part.slice(0, rule));
    if (rule !== -1) put(true, part.slice(rule));
    i = end;
  }
  return out;
}

/** Whether all the articles stand in one of the parts a text lists: a rule printed in a booklet. A rule has them throughout. */
function inOnePart({ lines, heads }: Outlined): boolean {
  const part = new Set(heads);
  const holding = new Set<number>();
  let at = -1;
  for (const l of lines) {
    if (part.has(l)) at++;
    else if (!l.table && ARTICLE.test(l.text.trim())) holding.add(at);
  }
  return holding.size === 1 && !holding.has(-1);
}

/** A rule of two articles only: the first and the second, each with its heading, and no more above them than a title and its dates. */
function shortRule(lines: Line[], starts: number[]): boolean {
  const HEADED_NO = /^제\s*([12])\s*조\s*[(（][^)）\n]{1,60}[)）]/;
  const above = lines.slice(0, starts[0]).filter((l) => l.text.trim());
  return (
    starts.every((at, i) => {
      const t = lines[at]!.text.trim();
      return HEADED_NO.exec(t)?.[1] === String(i + 1) && !REFERENCE.test(t);
    }) &&
    !above.some((l) => ADDENDUM.test(l.text.trim())) &&
    above.length <= PROSE_LINES &&
    above.every((l) => !l.table && !l.figure && l.text.trim().length <= 60 && !SENTENCE_END.test(l.text.trim()))
  );
}

/** A note printed at the foot of a page opens with its mark: "16)", "(3)", "*", "※", "주1)", a raised figure. */
const NOTE_OPENS = /^(?:\d{1,3}\)|\(\d{1,3}\)|[*※†‡]|주\s*\d{0,2}\)|[¹²³⁴⁵⁶⁷⁸⁹⁰]+)/;
/** The short stroke between a page's text and its notes, drawn with dashes: "——————". */
const NOTES_UNDER = /^[─━―—]{3,12}$/;
/** Small print: notes are set this many times the body's size or smaller. */
const SMALL_PRINT = 0.9;

/**
 * The notes under a short stroke at the foot of a page, and the text without the stroke, which tells nothing: what
 * stands under it to the end of the page is notes, whatever size it is printed at.
 */
function notesUnderStroke(lines: Line[]): { lines: Line[]; notes: ReadonlySet<Line> } {
  const out: Line[] = [];
  const notes = new Set<Line>();
  let noted: number | undefined;
  for (const [i, l] of lines.entries()) {
    const next = lines[i + 1];
    if (l.page !== noted) noted = undefined;
    if (l.page && NOTES_UNDER.test(l.text.trim()) && next?.page === l.page && NOTE_OPENS.test(next.text.trim())) {
      noted = l.page;
      continue;
    }
    // The first of them opens a paragraph of its own.
    const line = noted && lines[i - 1] && NOTES_UNDER.test(lines[i - 1]!.text.trim()) ? { ...l, apart: true } : l;
    if (noted && !l.table && !l.figure) notes.add(line);
    out.push(line);
  }
  return { lines: out, notes };
}

/**
 * What stands in the middle of a paragraph in print order, put after it: the notes printed at the foot of a page, and
 * a picture set between two lines of a sentence, on the same page or on a page of its own. A sentence that runs over
 * the page's end goes on at the top of the next page, below the notes, or on the page after a chart that takes a page
 * ("…업무배제를 이유" / "16) 직위해제처분은 …" / "로 직위해제한 후 …"): read as printed, they cut it in two. Where
 * the line before them runs to the margin without ending a sentence, and the text after them goes on with it (text at
 * the text's size that opens nothing of its own: no heading, item or clause), they are moved to where that paragraph
 * ends. Notes or a picture under a paragraph that ended stay where they are.
 */
function asidesAfterTheirParagraph(lines: Line[], written?: Written): Line[] {
  const { lines: out, notes } = notesUnderStroke(lines);
  // A picture is moved only where the break is plainly inside a sentence: the line after it opens with a particle or
  // an ending, the two halves are a word the document writes whole, or a Latin word goes on. A chart's title above
  // it, or a caption, runs to the margin as well, and is no sentence the text below goes on with.
  const inside = (a: string, b: string) => {
    const left = bareWord(a.slice(a.lastIndexOf(' ') + 1));
    const right = bareWord(b.split(' ', 1)[0]!);
    return PARTICLE_START.test(b) || !!written?.words.has(left + right) || (/\p{Ll}$/u.test(a) && /^\p{Ll}/u.test(b));
  };
  const small = (l: Line) => notes.has(l) || (!!l.scale && l.scale <= SMALL_PRINT && !l.table && !l.figure);
  // The notes at a page's foot: small print opening with a note's mark, and only small print after it on the page.
  const footNotes = (i: number) => {
    const page = out[i]!.page;
    if (page === undefined || !small(out[i]!) || !NOTE_OPENS.test(out[i]!.text.trim())) return false;
    for (let k = i + 1; k < out.length && out[k]!.page === page; k++)
      if (!small(out[k]!) && !out[k]!.figure) return false;
    return true;
  };
  const goesOn = (l: Line | undefined, scale?: number) =>
    !!l &&
    (!l.scale || l.scale === scale) &&
    !l.heading &&
    !l.table &&
    !l.figure &&
    !l.apart &&
    !opensItem(l.text) &&
    !numberedHeading(l.text) &&
    !ARTICLE.test(l.text.trim()) &&
    !DIVISION.test(l.text.trim());
  for (let i = 1; i < out.length; i++) {
    if (!out[i]!.figure && !footNotes(i)) continue;
    // The run of what stands between: pictures, and the notes and small print around them.
    let end = i;
    while (end + 1 < out.length && (out[end + 1]!.figure || small(out[end + 1]!))) end++;
    const above = out[i - 1]!;
    const after = out[end + 1];
    // Under a stroke, notes may be printed at the size of the text over them.
    const size = notes.has(out[i]!) ? above.scale : undefined;
    if (
      above.figure ||
      above.table ||
      !above.full ||
      SENTENCE_END.test(above.text.trim()) ||
      !goesOn(after, size) ||
      (!footNotes(i) && !inside(above.text.trim(), after!.text.trim()))
    ) {
      i = end;
      continue;
    }
    // Where that paragraph ends: its first line that stops short of the margin.
    let to = end + 1;
    while (to + 1 < out.length && out[to]!.full && goesOn(out[to + 1], size) && out[to + 1]!.page !== undefined) to++;
    const aside = out.splice(i, end - i + 1);
    out.splice(to - aside.length + 1, 0, ...aside);
    i = to;
  }
  return out;
}

/** A table's head is this many rows at the most, where it is printed again over the rest of the table on a new page. */
const HEAD_ROWS_MOST = 3;

/**
 * A table that runs over a page prints its head again at the top of the next: read on, the head stands again among
 * the rows ("| 부서명(국) | 비공개 대상 정보 | 비공개 사유 |" in the middle of the list). Where the rows on a new page
 * open with the table's first rows as they are, those are taken out; rows the same as the head elsewhere stay.
 */
function withoutRepeatedHeads(lines: Line[]): Line[] {
  const drop = new Set<number>();
  const same = (a: Line, b: Line) => squash(a.text) === squash(b.text);
  for (let i = 0; i < lines.length; ) {
    if (!lines[i]!.table) {
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < lines.length && lines[end + 1]!.table && !lines[end + 1]!.begins) end++;
    for (let k = i + 1; k <= end; k++) {
      if (lines[k]!.page === lines[k - 1]!.page || !same(lines[k]!, lines[i]!)) continue;
      // The head as far as it is printed again: its first row, and the rows under it that repeat too.
      let n = 1;
      while (n < HEAD_ROWS_MOST && k + n <= end && i + n < k && same(lines[k + n]!, lines[i + n]!)) n++;
      for (let j = 0; j < n; j++) drop.add(k + j);
    }
    i = end + 1;
  }
  return drop.size ? lines.filter((_, k) => !drop.has(k)) : lines;
}

/** Rows kept to be found stand together up to this many tokens: what one entry of the search index holds (search/parts.ts). */
const ROWS_TOKENS = 600;
/**
 * Once half full, a run ends after a row whose own words say so (one row in this many). A row put into next month's
 * register then changes the run it is in and not every run below it: the rest are the passages they were, with
 * their ids, their citations and their vectors.
 */
const ROWS_END_IN = 6;

/** Whether a row ends the run it is in, by its words alone (FNV-1a). */
function endsRun(text: string): boolean {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) % ROWS_END_IN === 0;
}

/**
 * The rows of a long sheet that are kept to be found, as passages: a run of rows under the row that names their
 * columns, named by the sheet and the rows' numbers in it. They are searched, cited and opened like any other passage,
 * and nothing is written from them (`material`): a register is looked up, not told.
 */
function recordPassages(records: Records): SegmentDraft[] {
  const out: SegmentDraft[] = [];
  const headTokens = records.head.reduce((n, h) => n + estimateTokens(h), 0);
  let run: Records['rows'] = [];
  let tokens = headTokens;
  const flush = () => {
    if (!run.length) return;
    const [from, to] = [run[0]!.r, run[run.length - 1]!.r];
    const seg = make(
      0,
      'rows',
      `rows:${records.page ?? 0}:${from}${records.columns ? `:${records.columns}` : ''}`,
      words.parse.sheetRows(records.name, from, to, records.columns),
      [],
      [...records.head, ...run.map((row) => row.text)].map((text) => ({ text, page: records.page })),
    );
    out.push({ ...seg, material: false });
    run = [];
    tokens = headTokens;
  };
  for (const row of records.rows) {
    const t = estimateTokens(row.text);
    if (run.length && tokens + t > ROWS_TOKENS) flush();
    run.push(row);
    tokens += t;
    if (tokens >= ROWS_TOKENS / 2 && endsRun(row.text)) flush();
  }
  flush();
  return out;
}

/**
 * A spreadsheet's passages with the tally of each register before its rows (tables/tally.ts), and those rows set aside to be
 * found: nothing is written from them. A passage with more in it than rows (another table, a page of text) stays as it is.
 */
function withTallies(
  cut: SegmentDraft[],
  means: ReadonlyMap<string, Means> = new Map(),
): { cut: SegmentDraft[]; registers: WholeTable[] } {
  const tables = wholeTables(
    cut.map((s, i) => ({ segment_id: String(i), label: s.label, page: s.page_start ?? null, text: s.text })),
    words.parse.rowsLeftOut,
  );
  const registers = tables.filter(isRegister);
  if (!registers.length) return { cut, registers };
  for (const c of registers.flatMap((t) => t.columns)) if (means.has(c.name)) c.means = means.get(c.name)!;
  const mixed = new Set(tables.filter((t) => !registers.includes(t)).flatMap((t) => [...t.passages]));
  const out = cut.map((s) => [s]);
  const aroundOf = (i: number) => {
    // Its first line is the name of its sheet, or says that the sheet goes on.
    const name = cut[i]!.label.replace(PART, '');
    const lines = cut[i]!.text.split('\n').map((l) => l.trim());
    if (lines[0] === name || lines[0] === words.segment.continued(name)) lines.shift();
    return lines.filter((l) => l && !l.startsWith('|') && !GAP.test(l));
  };
  registers.forEach((t, n) => {
    const at = [...t.passages].map(Number).sort((a, b) => a - b);
    const around: string[] = [];
    for (const i of at) {
      const said = aroundOf(i);
      if (mixed.has(String(i)) || said.join('\n').length > AROUND_CHARS) continue;
      out[i] = out[i]!.map((s) => (s === cut[i] ? { ...s, kind: 'rows', material: false } : s));
      around.push(...said.filter((l) => !around.includes(l)));
    }
    const first = cut[at[0]!]!;
    const seg = make(
      0,
      'tally',
      `tally:${first.page_start ?? 0}${n && registers[n - 1]!.sheet === t.sheet ? `:${n}` : ''}`,
      words.parse.tally.label(t.sheet || t.title),
      first.path,
      [{ text: tallyOf(t, around, words.parse.tally), page: first.page_start }],
    );
    out[at[0]!]!.unshift({ ...seg, material: true });
  });
  return { cut: out.flat(), registers };
}

/** The share of steps between a regulation's articles that go up by one, at the least. */
const ARTICLES_IN_ORDER = 0.5;

const statuteUnit = (t: string) =>
  ARTICLE.test(t) || DIVISION.test(t) || ADDENDUM.test(t) || (!!annexHead(t) && !/^(?:별|서|붙)/.test(t));
const genericUnit = (t: string) => (numberedHeading(t) && t.length <= 60) || SECTION_HEADING.test(t);

/** A mark a heading is set off by, and no part of its name: "□ 추진 배경", "• 家給人足". */
const SET_OFF = /^[□■◆◇●○◎▣▶▷•▪❍]\s*(?=\S{2})/u;
/** What a heading calls what is under it. */
const nameOf = (p: { text: string; called?: string; clause?: boolean }): string =>
  p.called ?? (p.clause ? articleName(p.text) : p.text.replace(/\s+/g, ' ').replace(SET_OFF, ''));

/** An article's number with nothing after it on its line, and the line under it that belongs on the same one. */
const NUMBER_ALONE = /^제\s*\d+\s*조(?:\s*의\s*\d+)?$/;
const REST_OF_HEAD = /^(?:[(（][^)）]{1,80}[)）]|[<〈［[]?\s*삭\s*제(?=$|\s|[>〉］\]<〈［[(（]))/;

/** A part's number and no name: "CHAPTER IV.", "Part 2:", "제3장". */
const PART_ALONE = /^(?:\p{L}+\.?\s+(?:\d{1,3}|[IVXLC]{1,7})|제\s*\d{1,3}\s*[편부장절])\s*[.:]?$/iu;

/**
 * Article heads that take two lines, on one: "제27조" over "삭제 <2011. 5. 24.>", as a page of the law or a file made
 * from one sets them, the number being a heading and what is left of the article its text. A number alone heads
 * nothing (it is as often the end of a sentence), so the article and its notice went to the end of the article before.
 * And a chapter whose number and name are two headings of one kind ("CHAPTER IV" over "THE LAMPS"): the name ended the
 * chapter, and nothing under it said which it was of.
 */
function headsOnOneLine(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    const head = out.at(-1);
    const t = l.text.trim();
    if (head && !head.table && !l.table && NUMBER_ALONE.test(head.text.trim()) && REST_OF_HEAD.test(t))
      out[out.length - 1] = {
        ...l,
        ...(head.page === undefined ? {} : { page: head.page }),
        ...(head.heading === undefined ? {} : { heading: head.heading }),
        text: `${head.text.trim()}${/^[(（]/.test(t) ? '' : ' '}${t}`,
      };
    else if (
      head?.heading &&
      l.heading === head.heading &&
      PART_ALONE.test(head.text.trim()) &&
      rankOf(head.text) >= 0 &&
      rankOf(t) < 0 &&
      !numbering(t).number
    )
      out[out.length - 1] = {
        ...l,
        ...(head.page === undefined ? {} : { page: head.page }),
        text: `${head.text.trim()} ${t}`,
      };
    else out.push(l);
  }
  return out;
}

/** The headings a PDF prints (parse/pdf-outline.ts) as headings, where the file marks none itself. */
const asHeadings = (lines: Line[]): Line[] =>
  lines.some((l) => l.heading) ? lines : lines.map((l) => (l.printed ? { ...l, heading: l.printed } : l));

/** Of the parts a book's contents list, this share is printed as headings, for its other headings to be told by their print too. */
const PRINTED_SO = 0.6;

/**
 * A book cut by its contents, with the headings it prints and its contents leave out. Contents of one page name the
 * chapters of a guide and none of the thirty parts they fall into, each under a line in large letters.
 */
function withPrinted(book: Outlined): Outlined {
  const both = book.heads.filter((h) => h.printed);
  if (both.length < book.heads.length * PRINTED_SO || !book.lines.some((l) => l.printed && !l.heading)) return book;
  // How deep the contents say a part lies is as deep as its print says: of the listed ones of one depth, the outermost.
  const level = new Map<number, number>();
  for (const h of both) level.set(h.heading!, Math.min(level.get(h.heading!) ?? h.printed!, h.printed!));
  const at = new Map<Line, Line>();
  const lines = book.lines.map((l) => {
    const heading = l.printed ?? (l.heading && (level.get(l.heading) ?? l.heading));
    if (!heading || heading === l.heading) return l;
    const head = { ...l, heading };
    at.set(l, head);
    return head;
  });
  return { ...book, lines, heads: book.heads.map((h) => at.get(h) ?? h) };
}

/** The lines of a text with what opens its parts marked where no heading does: a question asked, a clause that has a name. */
const partsOf = (lines: CutLine[], slides: boolean): CutLine[] => {
  const asked = byQuestions(lines);
  return asked === lines && !slides ? byClauses(lines) : asked;
};

export function segmentFile(
  parsed: ParsedFile,
  /** `means`: what the columns of figures of its registers are, by their names (tables/meant.ts). */
  opts: { maxTokens?: number; means?: ReadonlyMap<string, Means> } = {},
): Segmented {
  const maxTokens = opts.maxTokens ?? 1800;
  const pageParts = partNames(parsed.pageParts);
  const header = readHeader(parsed.lines, parsed.titleHint);
  const slides = /^pptx?$/.test(parsed.format);
  // "TÍTULO I. …", "CAPÍTULO II. …" come round as speakers do: what is a rule by its articles is no minutes.
  const said = slides || byArticles(parsed.lines) ? undefined : byTurns(parsed.lines);
  const read = said ?? headsOnOneLine(parsed.lines.filter((l) => l.table || l.figure || !isRuleLine(l.text)));
  const plain = said ?? stripContents(read, slides);
  // A book is cut by its own contents where they hold (contents.ts); a rule by its articles, whatever chapters it
  // lists; anything else by the look of its headings.
  const listed = slides || said ? undefined : byContents(read);
  const outlined = listed && withPrinted(listed);
  // A rule in another language than Korean, by its articles as well.
  const articles = slides || said ? undefined : statuteStart(plain) === -1 ? byArticles(plain) : undefined;
  const book = outlined && !articles && (statuteStart(plain) !== 0 || inOnePart(outlined)) ? outlined : undefined;
  // The index at the end of a book is none of its contents: it stays, an entry to a line, as in any other text.
  const stripped = book ? withoutContentsRuns(book.lines) : (articles ?? plain);
  // A page breaks its lines where it ends, and so may a text without marks (parse/text.ts); the words it writes whole
  // decide how a break is joined.
  const written = parsed.lines.some((l) => l.full) ? wordsWritten(stripped) : undefined;
  const lines = withoutRepeatedHeads(asidesAfterTheirParagraph(stripped, written));
  const from = book || said ? -1 : statuteStart(lines);
  const runs = book
    ? runsOf(lines, new Set(book.heads))
    : [
        { rule: false, lines: from === -1 ? lines : lines.slice(0, from) },
        { rule: true, lines: from === -1 ? [] : lines.slice(from) },
      ];
  let rules: RuleAt[] = [];
  let held = 0;
  const parts = runs.flatMap((run): Array<SegmentDraft & { statute?: boolean }> => {
    if (!run.lines.length) return [];
    if (!run.rule)
      return segmentGeneric(
        toParagraphs(
          articles ? run.lines : partsOf(book ? run.lines : byRank(asHeadings(run.lines)), slides),
          genericUnit,
          true,
          written,
        ),
        maxTokens,
        slides,
        book?.styles,
        pageParts,
      );
    const paras = toParagraphs(run.lines, statuteUnit, false, written);
    const found = rulesIn(paras);
    if (!book) rules = found;
    // Every rule a book prints has articles of its own: they go by the rule, as those of a file of several rules do.
    const before = held;
    held += Math.max(1, found.length);
    return segmentRules(paras, found, maxTokens).map((s) => ({
      ...s,
      ...(before ? { key: ruleKey(withoutRule(s.key), ruleOf(s.key) + before) } : {}),
      statute: true,
    }));
  });
  // Identical text can legitimately appear twice (two empty forms). Keep the first of each rule.
  const seen = new Map<string, number>();
  const cut = [...parts];
  // The rows kept to be found follow the rest of their sheet.
  for (const records of parsed.records ?? []) {
    const last = cut.findLastIndex((s) => s.page_start === records.page);
    cut.splice(last === -1 ? cut.length : last + 1, 0, ...recordPassages(records));
  }
  const whole = SHEETS.includes(parsed.format) ? withTallies(cut, opts.means) : { cut, registers: [] };
  const unique = withFigures(whole.cut)
    .flatMap((s) => {
      const rule = ruleOf(s.key);
      const before = seen.get(s.norm_hash);
      if (before === rule) return [];
      if (before === undefined) {
        seen.set(s.norm_hash, rule);
        return [s];
      }
      // Two rules of a file may say the same in an article: each has its own.
      const own = shortHash(`${s.path[0] ?? rule}\n${s.norm_hash}`, 32);
      if (seen.has(own)) return [];
      seen.set(own, rule);
      return [{ ...s, norm_hash: own }];
    })
    .map((s, i) => ({ ...s, ordinal: i }));
  const statuteFrom = unique.findIndex((s) => (s as { statute?: boolean }).statute);
  const segments = underParts(
    unique.map(({ statute: _s, ...s }: SegmentDraft & { statute?: boolean }) => s),
    pageParts,
  );
  // A list of amendments at the top says when each was issued; when the last takes effect, its own addendum says.
  if (!rules.length) header.effective_date ??= effectOfEdition(header, segments);
  // A table or a form given out by itself is known by the rule it is of and its number, and prints them in small letters.
  if (!rules.length && !header.rule_no) header.title = titleOfAppendix(parsed.lines) ?? header.title;
  return {
    header: rules.length ? headerOfBook(lines, rules[0]!, parsed.titleHint) : header,
    segments,
    tokens: segments.reduce((n, s) => n + s.tokens, 0),
    statuteFrom: statuteFrom === -1 ? null : statuteFrom,
    registers: whole.registers,
  };
}
