import { isSlidePlace, words } from '../content/index.ts';
import type { Figure, Line, ParsedFile } from '../parse/types.ts';
import { shortHash } from '../util/ids.ts';
import { headRows } from '../util/table.ts';
import { cleanText, estimateTokens, indexLike, normForHash } from '../util/text.ts';
import { APPENDIX, speaksOfAnnex } from './annex.ts';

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

export type SegmentKind = 'preamble' | 'article' | 'addendum' | 'appendix' | 'section' | 'figure';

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
  /** False for units with nothing to write about: deleted articles, empty forms, pictures nobody has described. */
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
}

// An article is named by its title in brackets, or is a deleted one, which keeps its number and nothing else: "제14조 삭제
// <2011. 5. 24.>", "제14조 <삭제>".
const ARTICLE = /^제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*(?:[(（]\s*([^)）]{1,80})\s*[)）]|(?=\s*[<〈［[]?\s*삭\s*제))/;
const DIVISION = /^제\s*(\d+)\s*(편|장|절|관)(?:\s*의\s*\d+)?(?:\s+|$)(.{0,60})$/;
const ADDENDUM = /^부\s*칙(?:\s*[<〈(（[].*)?$/;
// The heading and its only sentence on one line, as short internal rules are often typed: "부칙 이 내규는 … 시행한다."
const ADDENDUM_INLINE = /^부\s*칙\s+(?:[①1]\s*)?이\s+[가-힣]{2,6}[은는]\s.{4,}/;
// An item's number or letter is followed by a space, or set straight against the Hangul after it, as a PDF that
// prints no space after its marks has it ("3.단시간근무자", "가.자료보존본부장").
const PARAGRAPH_START =
  /^(?:[①-⑳㉑-㉟]|\(\d{1,2}\)|\d{1,2}\.(?:\s|(?=[가-힣「『‘“]))|\d{1,2}\)\s|[가나다라마바사아자차카타파하]\.(?:\s|(?=[가-힣「『‘“]))|[가나다라마바사아자차카타파하]\)\s|[-•∙◦○●□■◆◇▶※*]\s?|<[^>]{2,40}>$)/;

/** Whether a line opens an item or a paragraph of its own (a number, a letter, a mark): never the rest of the line above. */
export const opensItem = (text: string): boolean => PARAGRAPH_START.test(text.trim());
const DIVISION_RANK: Record<string, number> = { 편: 0, 장: 1, 절: 2, 관: 3 };

const isHangulish = (ch: string | undefined) => !!ch && /[㄰-㆏가-힣一-鿿]/.test(ch);

function ymd(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

const DATE = /(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?/;

const RULE_TYPES = '훈령|예규|지시|고시|지침|규정|규칙|내규|세칙|준칙|공고|대통령령|총리령|부령|법률';
const HISTORY = new RegExp(
  `^(?:(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s*)?([가-힣]{2,14}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\s\\-]+?)\\s*호\\s*[(（]\\s*(?:(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s*)?([^)）]*)[)）]`,
);
// An entry after the first on the same line: named by what it did, wherever it stands.
const HISTORY_MORE = new RegExp(
  `(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s*([가-힣]{2,14}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\s\\-]+?)\\s*호\\s*[(（]\\s*([^)）]*)[)）]`,
  'g',
);
// The same list written date first, as internal guidelines often do: "개정 2026. 12. 1. 인사팀 내부지침 제9호".
const HISTORY_DATED = new RegExp(
  `^(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s+(\\d{4}\\s*\\.\\s*\\d{1,2}\\s*\\.\\s*\\d{1,2}\\s*\\.?)\\s+([가-힣][가-힣 ]{1,18}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\-]+)\\s*호\\s*$`,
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
    if (furniture(t)) continue;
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

/** How long the longest run of leader dots in a line is drawn: "…" is three dots and "‥" two. */
function leaderDots(t: string): number {
  let most = 0;
  for (const m of t.matchAll(/[·.․‥…•ㆍ･]+/g))
    most = Math.max(
      most,
      [...m[0]].reduce((n, c) => n + (c === '…' ? 3 : c === '‥' ? 2 : 1), 0),
    );
  return most;
}

/** A line of a table of contents: a run of leader dots, and the page it names at its end ("… 44", "··· 33-3", "··· 1 9"). */
const contentsEntry = (t: string) =>
  leaderDots(t) >= CONTENTS_DOTS && /\d{1,4}(?:\s*[-–]\s*\d{1,4})?\s*$/.test(t) && /\p{L}/u.test(t);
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
    .replace(/^(?:제?\s*\d+\s*[편장절관조]?|[가-하])[.)\s]\s*/u, '')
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
  const runs: number[][] = [];
  for (let i = 0; i < lines.length; ) {
    if (!contentsEntry(lines[i]!.text.trim())) {
      i++;
      continue;
    }
    const run = [i];
    let j = i + 1;
    while (j < lines.length) {
      const t = lines[j]!.text.trim();
      if (contentsEntry(t)) run.push(j++);
      // The first line of an entry that wrapped: the line after it is that entry's tail.
      else if (
        j + 1 < lines.length &&
        t.length <= 80 &&
        contentsEntry(lines[j + 1]!.text.trim()) &&
        !opensEntry(lines[j + 1]!.text.trim())
      )
        run.push(j++);
      else break;
    }
    const entries = run.filter((k) => contentsEntry(lines[k]!.text.trim())).length;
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
      .filter((l) => !contentsEntry(l.text.trim()))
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
      if (!contentsEntry(lines[k]!.text.trim()))
        seen.set(drawn(lines[k]!.text), (seen.get(drawn(lines[k]!.text)) ?? 0) + 1);
    // Its title, printed over it, heads it: without one it was read as more of the chapter before it.
    for (let k = from - 1; k >= 0 && k >= from - INDEX_TITLE_WITHIN; k--)
      if (/\S\s*(?:목\s*차|색\s*인|차\s*례)$|\b(?:index|contents)$/i.test(lines[k]!.text.trim())) {
        kept.set(k, { ...lines[k]!, heading: 1 });
        break;
      }
    let name = '';
    for (let k = from; k <= to; k++) {
      const t = lines[k]!.text.trim();
      if (!contentsEntry(t)) {
        if (/\d\s*$/.test(t) && (seen.get(drawn(t)) ?? 0) >= CONTENTS_RUN) drop.add(k);
        else if (opensEntry(t) || !drop.has(k)) {
          drop.delete(k);
          name = '';
        } else name += `${t} `;
        continue;
      }
      const m = /^(.*?)\s*[·.․‥…•ㆍ･][·.․‥…•ㆍ･\s]*(\d[\d\s,~–-]*)$/u.exec(t);
      // The index's own chapters, with the pages of this book they begin on.
      const own = !!m && /^\d+$/.test(m[2]!.trim()) && named.includes(entryName(t));
      if (!own)
        kept.set(k, { ...lines[k]!, text: m ? `${name}${m[1]} · ${m[2]!.trim()}` : `${name}${t}`, apart: true });
      name = '';
    }
  }
  return lines.flatMap((l, k) => (kept.has(k) ? [kept.get(k)!] : drop.has(k) ? [] : [l]));
}

/** Articles named one after another with nothing said under any, at the least, for them to be a list of the articles. */
const LISTED_RUN = 3;
/** The share of the articles listed that the text prints again further on, at the least, for the list to be its contents. */
const LISTED_AGAIN = 0.8;

/** A line that names a part of a regulation and says nothing of it, and the article it names where it names one. */
function namesPart(line: string): { article?: string } | undefined {
  // What a list writes after a name, aside: when it was amended ("제1장 총칙 <개정 2010. 3. 17.>").
  const t = line.trim();
  const m = ARTICLE.exec(t);
  if (m) {
    const rest = t.slice(m[0].length).replace(/^\s*[<〈［[]?\s*삭\s*제\s*[>〉］\]]?/, '');
    return rest.replace(/[<〈［[][^>〉］\]]*[>〉］\]]/g, '').trim().length <= 2
      ? { article: `${m[1]}-${m[2] ?? 0}` }
      : undefined;
  }
  const name = t.replace(/\s*[<〈［[][^>〉］\]]*[>〉］\]]\s*$/, '');
  return DIVISION.test(name) || ADDENDUM.test(name) || (APPENDIX.test(name) && name.length <= 40) ? {} : undefined;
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

/**
 * Drops a table of contents. Its entries look like headings ("제 1 조 목적 5") and
 * would otherwise be cut into empty segments. The body starts where the numbering
 * restarts: the second "제1장", or the second "제1조" when there are no chapters.
 */
function stripContents(given: Line[]): Line[] {
  const input = withoutContentsRuns(given);
  // Entries with a page number or dot leaders are contents lines wherever they are.
  const entry = (t: string) =>
    /^(?:제\s*\d+\s*[조장절편관]|부\s*칙|별표|별지|[[［【<〈]\s*별[표지])/.test(t) &&
    (/[·.…‥]{4,}\s*\d{0,4}$/.test(t) ||
      /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*[(（][^)）]*[)）]\s+\d{1,3}$/.test(t) ||
      /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s+[^()（）]{1,40}\s\d{1,3}$/.test(t) ||
      /^제\s*\d+\s*[장절편관]\s.{1,40}\s\d{1,3}$/.test(t));
  const leader = /[·.…‥]{6,}\s*\d{1,4}$/; // the tail of a wrapped entry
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
  if (given.slice(marker + 1, marker + 6).some((l) => contentsEntry(l.text.trim()))) {
    // The leftovers are the run of division headings under the marker, as far as the last of them printed again
    // further on (a heading worded otherwise in the body does not end the run); a book whose body begins under the
    // marker with a chapter printed once keeps it. Only headings go: a text printed twice over keeps its body.
    // An article is known by its number and its name, whatever the body writes after them on the same line.
    const keyOf = (line: string) => {
      const t = line
        .trim()
        .replace(/\s*[<〈].*$/, '')
        .replace(/[·.…‥\s]+\d{1,4}$/, '');
      return (ARTICLE.exec(t)?.[0] ?? t).replace(/[^\p{L}\p{N}]/gu, '');
    };
    const lastAt = new Map<string, number>();
    for (const [i, l] of lines.entries()) lastAt.set(keyOf(l.text), i);
    // A division, an addendum, an appendix, or an article named and nothing more ("제1조 (목적)"), as contents list them.
    const division = (line: string) => {
      // Its page, where contents give one after a mark or two ("제50조(…) · 17"), aside.
      const t = line.replace(/[·.…‥\s]+\d{1,4}$/, '');
      const article = ARTICLE.exec(t);
      return (
        DIVISION.test(t) || ADDENDUM.test(t) || APPENDIX.test(t) || (!!article && t.length - article[0].length <= 2)
      );
    };
    let end = toc;
    for (let k = toc + 1; k < lines.length && division(lines[k]!.text.trim()); k++)
      if ((lastAt.get(keyOf(lines[k]!.text)) ?? -1) > k) end = k;
    let from = end + 1;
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
  let body = -1;
  for (let i = toc + 1; i < lines.length; i++) {
    if (prose(lines[i]!.text.trim())) {
      body = i;
      break;
    }
  }
  if (body === -1) return lines.filter((_, i) => i !== toc);
  // The headings that open the body ("제1장 총칙", "제1조(목적)") sit just above it.
  while (body - 1 > toc && /^제\s*1\s*(?:조|장|절|편|관)(?!\s*의)/.test(lines[body - 1]!.text.trim())) body--;
  return [...lines.slice(0, toc), ...lines.slice(body)];
}

const PARTICLE_START =
  /^(?:은|는|이|가|을|를|의|에|와|과|도|로|으로|에서|에게|부터|까지|하여|한다|하고|하며|되는|된다)(?=[\s,.)」』]|$)/;

/** Whether a line opens with a particle or an ending, which belongs to the word on the line before (wrapGlue). */
export const opensWithParticle = (text: string): boolean => PARTICLE_START.test(text);
const WORD_END = /[은는을를의에와과고며면여및,.;:)\]」』”"·]$/;

/**
 * How to join two visual lines of a wrapped paragraph. Korean is typeset without
 * hyphenation and PDF text carries no reliable space at line ends, so whether the
 * break fell inside a word has to be inferred: a following line that starts with a
 * particle continues the word; a line that ends with a particle or punctuation
 * ended a word; a number is followed directly by its counter ("제2" + "항"). A Latin
 * word broken after its hyphen goes on without a space ("high-" + "level" is
 * "high-level", never "high- level"): whether the hyphen was the word's own or the
 * typesetter's, a space would split the word in two.
 */
export function wrapGlue(prev: string, next: string, trailingSpace?: boolean, written?: Written): '' | ' ' {
  if (/\p{Script=Latin}-$/u.test(prev) && /^\p{Ll}/u.test(next)) return '';
  if (trailingSpace) return ' ';
  const a = prev[prev.length - 1];
  const b = next[0];
  if (!a || !b) return '';
  if (isHangulish(b) && PARTICLE_START.test(next)) return '';
  if (WORD_END.test(prev)) return ' ';
  if (written && isHangulish(a) && isHangulish(b)) {
    // What the document writes where no line breaks it decides: the two halves as one word ("정년전역" + "일이", as
    // "정년전역일이" stands elsewhere), or the two as words one after the other ("조직으로 둘").
    const left = bareWord(prev.slice(prev.lastIndexOf(' ') + 1));
    const right = bareWord(next.split(' ', 1)[0]!);
    if (written.words.has(left + right)) return '';
    // A letter alone is no word to go by: forms set a label's letters apart ("범 위").
    if ([...left].length >= 2 && written.pairs.has(`${left} ${right}`)) return ' ';
    // Failing both, two words each written on its own are two when words open with the second's first letter more
    // often than they hold it ("테슬라가" + "전기차"); a word that goes on a verb ("확산" + "될수록", "지정" + "하여야")
    // opens with a letter words hold far more often than they open with.
    const opens = written.opens.get(right[0] ?? '');
    if (
      [...left].length >= 2 &&
      written.words.has(left) &&
      written.words.has(right) &&
      opens &&
      opens.first + opens.inside >= OPENS_SEEN &&
      opens.first > opens.inside
    )
      return ' ';
  }
  if (/\d/.test(a) && isHangulish(b)) return '';
  if (isHangulish(a) && isHangulish(b)) return '';
  if (/[([「『“"]/.test(a)) return '';
  return ' ';
}

/** A word without the marks around it: quotes, brackets, punctuation. */
const bareWord = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * What a document writes where no line breaks it, from each line's words but its first and its last (which may be the
 * halves of a word a break cut) and every word of a table's row: the words, the pairs of words written one after the
 * other, and for each letter how often a word opens with it against how often it stands inside one (wrapGlue).
 */
export interface Written {
  words: Set<string>;
  pairs: Set<string>;
  opens: Map<string, { first: number; inside: number }>;
}

function wordsWritten(lines: readonly Line[]): Written {
  const written: Written = { words: new Set(), pairs: new Set(), opens: new Map() };
  for (const l of lines) {
    if (l.figure || !l.text) continue;
    const all = l.text.split(/\s+/).map(bareWord);
    // A space is a space wherever it stands on the line: every two words side by side are a pair.
    for (let i = 1; i < all.length; i++) if (all[i - 1] && all[i]) written.pairs.add(`${all[i - 1]} ${all[i]}`);
    const whole = l.table ? all : all.slice(1, -1);
    for (const w of whole) {
      if (!w) continue;
      written.words.add(w);
      for (const [k, c] of [...w].entries()) {
        if (!isHangulish(c)) continue;
        const n = written.opens.get(c) ?? { first: 0, inside: 0 };
        if (k === 0) n.first++;
        else n.inside++;
        written.opens.set(c, n);
      }
    }
  }
  return written;
}

/** A letter seen this many times at the least tells whether words open with it. */
const OPENS_SEEN = 5;

interface Para {
  text: string;
  page?: number;
  heading?: number;
  /** A row of a table, as "| a | b |". */
  table?: boolean;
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
/** A heading wrapped over lines holds this many characters at the most, all its lines together. */
const HEADING_LONGEST = 120;

function toParagraphs(lines: Line[], startsUnit: (text: string) => boolean, bySize = false, written?: Written): Para[] {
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
    const continues =
      !!last &&
      !!prev?.full &&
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
      last.text += glue + text;
    } else
      out.push({
        text,
        page: line.page,
        heading: line.heading,
        ...(line.table ? { table: true } : {}),
        ...(line.scale ? { scale: line.scale } : {}),
      });
    prev = line;
  }
  return out;
}

function make(
  ordinal: number,
  kind: SegmentKind,
  key: string,
  label: string,
  path: string[],
  paras: Para[],
): SegmentDraft {
  const text = cleanText(
    paras
      .filter((p) => !p.figure)
      .map((p) => p.text)
      .join('\n'),
  );
  const pages = paras.map((p) => p.page).filter((p): p is number => typeof p === 'number');
  const figures = paras.flatMap((p) => (p.figure ? [{ figure: p.figure, page: p.page }] : []));
  const body = normForHash(text);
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
        path: (untitled ? seg.path : [...seg.path, seg.label]).slice(-4),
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
  const lines = seg.text.split('\n');
  const groups: string[][] = [];
  let cur: string[] = [];
  let curTokens = 0;
  // A table that is cut keeps its head in every part: its first row, and the row under one that names groups of columns (util/table.ts).
  let tableHead: string[] = [];
  let tableAt = 0;
  let inTable = false;
  const isRow = (line: string | undefined) => !!line && line.startsWith('| ');
  lines.forEach((line, at) => {
    const t = estimateTokens(line);
    const row = isRow(line);
    if (row && !inTable) {
      let end = at;
      while (isRow(lines[end])) end++;
      tableHead = lines.slice(at, at + headRows(lines.slice(at, end)));
      tableAt = at;
    }
    // A head is never cut in two: its rows say together what the columns are.
    const inHead = row && at > tableAt && at - tableAt < tableHead.length;
    const boundary = (row && !inHead) || /^(?:[①-⑳㉑-㉟]|\d{1,2}\.\s)/.test(line);
    if (cur.length && curTokens + t > maxTokens && (boundary || (curTokens > maxTokens * 1.5 && !inHead))) {
      // Cut under the head of a table that has only just begun: the head goes with its rows, not after what came before it.
      const carried = row && at > tableAt ? tableHead : [];
      const justBegun = carried.length > 0 && at - tableAt === carried.length && cur.length > carried.length;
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
    const text = (i === 0 ? '' : `${words.segment.continued(seg.label)}\n`) + g.join('\n');
    return {
      ...seg,
      // Pictures stay with the last part: they follow the text they illustrate.
      figures: i === groups.length - 1 ? seg.figures : undefined,
      key: `${seg.key}#${i + 1}`,
      label: `${seg.label} (${i + 1}/${groups.length})`,
      text,
      tokens: estimateTokens(text),
      norm_hash: shortHash(normForHash(text), 32),
    };
  });
}

const REFERENCE =
  /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*[(（][^)）]*[)）]\s*(?:에|의|을|를|과|와|및|제\s*\d+\s*항|부터|까지|,)/;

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
  const value = (c: { n: number; sub: number }) => c.n * 1000 + c.sub;
  const best = new Array<number>(cands.length).fill(1);
  const prev = new Array<number>(cands.length).fill(-1);
  let tail = -1;
  for (let a = 0; a < cands.length; a++) {
    for (let b = 0; b < a; b++) {
      // Prefer the tightest predecessor on ties so the run stays consecutive.
      if (
        value(cands[b]!) < value(cands[a]!) &&
        (best[b]! + 1 > best[a]! ||
          (best[b]! + 1 === best[a]! && prev[a] !== -1 && value(cands[b]!) > value(cands[prev[a]!]!)))
      ) {
        best[a] = best[b]! + 1;
        prev[a] = b;
      }
    }
    if (tail === -1 || best[a]! > best[tail]!) tail = a;
  }
  const out = new Map<number, { n: number; sub: number; title?: string }>();
  for (let k = tail; k !== -1; k = prev[k]!) {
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

  const isAddendum = (t: string) => (ADDENDUM.test(t) && t.length <= 60) || ADDENDUM_INLINE.test(t);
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
  const pathNow = () => divisions.map((d) => d.text);
  let pathAtStart: string[] = [];
  let preambles = 0;

  const flush = () => {
    if (buf.length) push(make(0, state.kind, state.key, state.label, pathAtStart, buf));
    buf = [];
  };
  const start = (kind: SegmentKind, key: string, label: string, first: Para) => {
    flush();
    state = { kind, key, label };
    pathAtStart = kind === 'article' ? pathNow() : [];
    buf = [first];
  };

  paras.forEach((p, i) => {
    const t = p.text;
    // A caption is not a heading, whatever it looks like.
    if (p.figure) {
      buf.push(p);
      return;
    }

    if (i >= bodyEnd && isAddendum(t)) {
      addenda++;
      tail = true;
      const tag = ADDENDUM_INLINE.test(t) ? '' : t.replace(/^부\s*칙\s*/, '').trim();
      start('addendum', `부칙 ${addenda}`, tag ? `부칙 ${tag}` : `부칙 ${addenda}`, p);
      return;
    }

    // Appendices come after the articles. Before that, "별표 1" at a line start is a reference.
    if (i > lastHeading) {
      const ap = APPENDIX.exec(t);
      // Nor is a sentence of an addendum that amends one.
      if (ap && (/^[[［【<〈]/.test(t) || t.length <= 40) && !speaksOfAnnex(t)) {
        tail = true;
        const base = `${ap[1]}${ap[2] ? ` ${ap[2]}` : ''}${ap[3] ? `의${ap[3]}` : ''}`;
        const n = (appendixSeen.get(base) ?? 0) + 1;
        appendixSeen.set(base, n);
        const key = n === 1 ? base : `${base} (${n})`;
        start('appendix', key, t.length <= 80 ? t.replace(/\s+/g, ' ') : key, p);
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

// Numbering that opens a part of a document: "제2장 …", "Ⅱ. …", "3. …", "3.1 …", and the divisions English
// rules are written in ("Chapter 2 …", "Article 3 (Leave)", "Section 4. …").
const GENERIC_HEADING =
  /^(?:제\s*\d+\s*[장절편]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+\.|[IVX]{1,4}\.\s|\d{1,2}\.(?:\s|(?=[가-힣「『‘“]))|\d{1,2}(?:\.\d{1,2}){1,3}\.?\s|[□■◆●]\s?|(?:Chapter|Part|Article|Section|Clause|Annex|Appendix|Schedule|CHAPTER|PART|ARTICLE|SECTION|ANNEX|APPENDIX|SCHEDULE)\s+(?=(?:\d+(?:\.\d+)*|[IVXLC]+|[A-Z])(?:[\s.:(—–-]|$)))(.{1,60})$/;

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
  return !!m && /\p{L}/u.test(m[1]!) && figuresIn(m[1]!) < 2 && !VALUE_FIRST.test(text);
}

/** A chapter or a part, as a text that is no regulation heads its parts ("제 2 장 인 사"): above the items numbered in it. */
const DIVISION_HEADING = /^제\s*\d+\s*[편장]/;
const DIVISION_LEVEL = 1;
/** The number of an item numbered "N." ("14. 해당 대출연도의 …", "3.단시간근무자"): what tells its place among the others. */
const itemNumber = (t: string): number | undefined => {
  const m = /^(\d{1,2})\.(?!\d)/.exec(t.trim());
  return m ? Number(m[1]) : undefined;
};
/** How deep a heading recognised by its numbering lies: "3.1", a box bullet, an article or a section come under what is above them. */
const numberedLevel = (t: string) =>
  /^\d{1,2}\.\d/.test(t) || /^[□■◆●]/.test(t) || /^(?:article|section|clause)\s/i.test(t) ? 3 : 2;

const SENTENCE_END = /(?:[.。!?]|다\.?)$/;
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
    if (!p.figure && FENCE.test(p.text)) {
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
    while (end + 1 < paras.length && paras[end + 1]!.table && !paras[end + 1]!.figure) end++;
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

/**
 * `slides`: the file is a deck. A slide is the unit a reader thinks in, so numbering inside one does
 * not divide it; only its length can.
 */
function segmentGeneric(paras: Para[], maxTokens: number, slides = false): SegmentDraft[] {
  const out: SegmentDraft[] = [];
  let ordinal = 0;
  const path: Array<{ level: number; text: string; given?: boolean; n?: number; division?: boolean }> = [];
  let buf: Para[] = [];
  let tokens = 0;
  let part = 0;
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
    const named = banner(found) ? (pageTitle(buf[0]!) ?? found) : found;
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
  };
  const add = (block: Para[]) => {
    if (!buf.length) printedAtStart = lastPrinted;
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
  // A heading printed larger than the text may run long, wrapped over lines (a ruling named by its whole question);
  // one printed at the text's size is short, or it is a sentence that happens to open with a number.
  const numberedLine = (p: Para) => {
    const large = (p.scale ?? 1) >= HEADING_SCALE;
    return (
      p.text.length <= (large ? HEADING_LONGEST : 60) &&
      !/[.다]$/.test(p.text) &&
      numberedHeading(large ? p.text.slice(0, 60) : p.text) &&
      (!/^\d+\.\d+\s/.test(p.text) || followedByText.has(p))
    );
  };
  const isHeading = (p: Para) => !!p.heading || numberedLine(p);
  const { blocks, footnotes } = blocksOf(paras, isHeading);

  // A slide with no title of its own is headed "슬라이드 N" by the parser: a place, not a name.
  for (const block of blocks) {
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
    const numbered = !explicit && numberedLine(p);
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
      const textUnder = part > 0 || buf.length > 1;
      flush();
      // A heading the file itself marks (a slide, a styled heading) outranks one recognised by its numbering,
      // which opens a part within it and does not end it.
      const given = [...path].reverse().find((h) => h.given);
      const division = !explicit && DIVISION_HEADING.test(p.text);
      const n = explicit || division ? undefined : itemNumber(p.text);
      let level = explicit ?? (division ? DIVISION_LEVEL : numberedLevel(p.text));
      if (!explicit && given) level = Math.max(level, given.level + 1);
      if (!explicit && !division) {
        // Items numbered "1.", "2.", … go by their numbers: one that goes on from an item above is its sibling, and a
        // run that starts again at 1 under an item lies within it ("14. …" holding "1. 문제의 제기", "2. …", "3. 결론",
        // then "15. …" beside "14."). A chapter above them holds them all.
        const chapter = [...path].reverse().find((h) => h.division);
        if (chapter) level = Math.max(level, chapter.level + 1);
        if (n !== undefined) {
          const numbered = [...path].reverse().filter((h) => h.n !== undefined);
          const before = numbered.find((h) => h.n! + 1 === n);
          if (before) level = before.level;
          else if (n === 1 && numbered[0] && textUnder) level = numbered[0].level + 1;
        }
      }
      while (path.length && path[path.length - 1]!.level >= level) path.pop();
      path.push({
        level,
        text: p.text.replace(/\s+/g, ' '),
        given: !!explicit,
        ...(n === undefined ? {} : { n }),
        ...(division ? { division } : {}),
      });
      part = 0;
      add(block);
      continue;
    }
    if (tokens + size > target && buf.length > 1 && !announced) flush();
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
/** Small print: notes are set this many times the body's size or smaller. */
const SMALL_PRINT = 0.9;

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
  const out = [...lines];
  // A picture is moved only where the break is plainly inside a sentence: the line after it opens with a particle or
  // an ending, the two halves are a word the document writes whole, or a Latin word goes on. A chart's title above
  // it, or a caption, runs to the margin as well, and is no sentence the text below goes on with.
  const inside = (a: string, b: string) => {
    const left = bareWord(a.slice(a.lastIndexOf(' ') + 1));
    const right = bareWord(b.split(' ', 1)[0]!);
    return PARTICLE_START.test(b) || !!written?.words.has(left + right) || (/\p{Ll}$/u.test(a) && /^\p{Ll}/u.test(b));
  };
  const small = (l: Line) => !!l.scale && l.scale <= SMALL_PRINT && !l.table && !l.figure;
  // The notes at a page's foot: small print opening with a note's mark, and only small print after it on the page.
  const footNotes = (i: number) => {
    const page = out[i]!.page;
    if (page === undefined || !small(out[i]!) || !NOTE_OPENS.test(out[i]!.text.trim())) return false;
    for (let k = i + 1; k < out.length && out[k]!.page === page; k++)
      if (!small(out[k]!) && !out[k]!.figure) return false;
    return true;
  };
  const goesOn = (l: Line | undefined) =>
    !!l &&
    !l.scale &&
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
    if (
      above.figure ||
      above.table ||
      !above.full ||
      SENTENCE_END.test(above.text.trim()) ||
      !goesOn(after) ||
      (!footNotes(i) && !inside(above.text.trim(), after!.text.trim()))
    ) {
      i = end;
      continue;
    }
    // Where that paragraph ends: its first line that stops short of the margin.
    let to = end + 1;
    while (to + 1 < out.length && out[to]!.full && goesOn(out[to + 1]) && out[to + 1]!.page !== undefined) to++;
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
    while (end + 1 < lines.length && lines[end + 1]!.table) end++;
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

/** The share of steps between a regulation's articles that go up by one, at the least. */
const ARTICLES_IN_ORDER = 0.5;

const statuteUnit = (t: string) =>
  ARTICLE.test(t) || DIVISION.test(t) || ADDENDUM.test(t) || (APPENDIX.test(t) && /^[[［【<〈]/.test(t));
const genericUnit = (t: string) => numberedHeading(t) && t.length <= 60;

export function segmentFile(parsed: ParsedFile, opts: { maxTokens?: number } = {}): Segmented {
  const maxTokens = opts.maxTokens ?? 1800;
  const header = readHeader(parsed.lines, parsed.titleHint);
  const stripped = stripContents(parsed.lines);
  // Only a PDF breaks its lines where the page ends them; its words written whole decide how a break is joined.
  const written = parsed.format === 'pdf' ? wordsWritten(stripped) : undefined;
  const lines = withoutRepeatedHeads(asidesAfterTheirParagraph(stripped, written));
  const slides = /^pptx?$/.test(parsed.format);
  const from = statuteStart(lines);
  const before = from === -1 ? lines : lines.slice(0, from);
  const statute = from === -1 ? [] : lines.slice(from);
  const generic = before.length
    ? segmentGeneric(toParagraphs(before, genericUnit, true, written), maxTokens, slides)
    : [];
  const articles = statute.length
    ? segmentRegulation(toParagraphs(statute, statuteUnit, false, written), maxTokens)
    : [];
  // Identical text can legitimately appear twice (two empty forms). Keep the first.
  const seen = new Set<string>();
  const unique = withFigures([...generic, ...articles.map((s) => ({ ...s, statute: true }))])
    .filter((s) => {
      if (seen.has(s.norm_hash)) return false;
      seen.add(s.norm_hash);
      return true;
    })
    .map((s, i) => ({ ...s, ordinal: i }));
  const statuteFrom = unique.findIndex((s) => (s as { statute?: boolean }).statute);
  const segments = unique.map(({ statute: _s, ...s }: SegmentDraft & { statute?: boolean }) => s);
  return {
    header,
    segments,
    tokens: segments.reduce((n, s) => n + s.tokens, 0),
    statuteFrom: statuteFrom === -1 ? null : statuteFrom,
  };
}
