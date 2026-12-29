/**
 * The headings of a PDF by how they are printed.
 *
 * A PDF marks no headings, and a text that numbers none ("What to Watch For", "불을 켜기 전에") has only their look to tell them
 * by: larger than the text under them, or as large and in a heavier face. Read without them, a guide of thirty pages
 * was cut wherever a passage was full, and each piece was named by the last line that happened to open with a number,
 * the ninth item of a list, for ten pages after it.
 *
 * One line in a larger face says little: it may be a pull quote, a price, a label in a box. The face is judged by all
 * the lines set in it. It is a heading's when nearly everything in it is short, says no sentence, and has text under it
 * printed smaller or lighter. Which level a heading is of is told by its size among the others'. Pure.
 */
import { APPENDED } from './table.ts';

export interface PrintedLine {
  text: string;
  page: number;
  /** How large it is printed, in page units. */
  size?: number;
  /** The face most of its letters are in, by its name without the marks of its subset. */
  font?: string;
  /** The share of its letters that are in that face. */
  share?: number;
  /** Its height on the page, as a share of the page's from the top. */
  rel: number;
  /** Where its words end, in page units. */
  right?: number;
  /** The column it is in, where its page is set in columns. */
  flow?: number;
  /** A row of a table, or a picture. */
  aside?: boolean;
  /** A title in a ruled box of its own, its number beside it ("| Ⅰ | 추진 근거 |"): a heading, however it is printed. */
  boxed?: boolean;
  /** Words a box was drawn round: its face says nothing of the same face outside. */
  framed?: boolean;
  /** The words of a running head set again on a page that carries it: they name no part of the text. */
  echo?: boolean;
}

/** A heading: its lines, one after another, and how deep it lies (1 the outermost). */
export interface PrintedHeading {
  from: number;
  to: number;
  level: number;
}

export interface PrintedOutline {
  headings: PrintedHeading[];
  /** The lines of the document's title, as its first page prints it larger than all else. */
  title?: number[];
}

/** How heavy a face is, by what its name says of it, as style sheets count: 400 a text's own, 700 bold. */
const WEIGHTS: ReadonlyArray<readonly [RegExp, number]> = [
  [/semi-?bold|demi|[-_ ](?:sb|w6)$/i, 600],
  [/extra-?bold|heavy|black|headline|견고딕|견명조|헤드라인|[-_ ](?:eb|w[89])$|[a-z]EB$/i, 800],
  [/bold|medi$|[-_, ](?:bd|b|w7)$|[a-z]B$/i, 700],
  [/medium|[-_ ](?:md|m|w5)$/i, 500],
  [/light|thin|[-_ ](?:l|w[1-3])$/i, 300],
];
/** A family that numbers its weights: "HarbourGothic755", "Lampen65". */
const NUMBERED_FACE = /^(.*\D)(\d{2,3})$/;
/** How much heavier one face is than another, for the difference to be seen. */
const HEAVIER = 100;
/** A line in a face of its own has this share of its letters in it: the number before a Korean heading is often in another. */
const OWN_FACE = 0.7;
/** A heading is this much larger than the text under it, or as large (near enough) and in a heavier face. */
const LARGER = 1.12;
const AS_LARGE = 0.92;
/** Two sizes this near one another are one. */
const SAME_SIZE = 0.04;
/** A heading takes up this many lines and this many characters at the most. */
const LINES_MOST = 3;
const CHARS_MOST = 100;
/** The step between two lines of one heading, in heights of its letters. */
const STEP_MOST = 1.9;
/** Of what is set in a face, this share is headings, for the face to be a heading's. */
const HEADINGS_SHARE = 0.6;
/** Of the letters set in it, this share may stand in sentences and paragraphs. */
const READING_MOST = 0.35;
/** A face that sets one heading only is one where it is this much larger than the text. */
const ALONE_LARGER = 1.3;
/** As many lines of one face with nothing between them are a list. */
const LIST_LEAST = 3;
/** A text line under a heading has this many letters at the least. */
const TEXT_LETTERS = 12;
/** How far under a heading its text begins, in lines. */
const UNDER = 6;
/** More headings than this for each line of text: labels of a form, or a poster, and no outline. */
const CROWDED = 0.34;

const CAPTION = /^[<〈[(]?\s*(?:표|그림|도표|차트|사진|서식|Table|Figure|Fig\.|Exhibit|Chart|Box)\s*[\d<〈[(IVX-]/i;
const BULLET = /^[•∙·‧・◦○❍◯⚬*※▶►▷▸→⇒☞✓✔◈«»-]|^[ㅇo]\s/u;
const ROUND = /^[•∙●○◦❍]/u;
/** That there is nothing to say under a heading, set as large as one. */
const NOTHING = /^[-·□]?\s*(?:해당\s*(?:사항)?\s*없음|없음|n\/?a|not applicable|none)$/iu;
/** Whom a letter goes to, and the day it is signed, set as large as a heading: "등대관리소장 귀하", "2026년 5월 3일". */
const SIGNED = /귀\s*[하중]$|^\d{4}\s*[년.]\s*\d{0,2}\s*[월.]\s*\d{0,2}\s*[일.]$/u;
/** Choices to tick, side by side: "□ 동의함 □ 동의하지 않음". */
const CHOICES = /[□☐].*[□☐]/u;
/** Something said of a thing, and no name of one: "지원 기간 : 2026. 5. ~ 12.", "연락처: 041-123-4567". */
const LABELLED = /^[\p{L}\s()·]{1,20}\s[:：]\s\S|^\p{Script=Hangul}[\p{Script=Hangul}\s]{0,12}[:：]\s*\(?\d{2,4}[-.)]/u;
/** A title over a list of what is in the document. */
const CONTENTS = /^[[<〈【(]?\s*(?:(?:table\s+of\s+)?contents|index|목\s*차|차\s*례|색\s*인|순\s*서)\s*[\])>〉】]?$/i;
/** A name and its page, as contents list it. */
const PAGED = /[\s.·․…]+\d{1,4}\s*(?:p|쪽|페이지)?$/;
/** Two things side by side in one line, a wide gap between them: the captions of two charts, the heads of two columns. */
const BESIDE = /\S {2,}\S/;
/** A line in brackets of its own: the caption of what is under it ("< 월별 거래량 >"), or a button of a page that was printed. */
const IN_ANGLES = /^[<〈].*[>〉]$/;
const IN_BRACKETS = /^\[.*\]$/;
/** A line all in round brackets says something of the one above: the title in another language, a unit. */
const IN_ROUND = /^[(（][^()（）]*(?:[(（][^()（）]*[)）][^()（）]*)*[)）]$/;
/** A sentence that ends inside the line: a heading run into its text ("Lamp keepers. If you are"). */
const RUN_IN = /[\p{Ll}\p{Script=Hangul})][.。]\s+["'“‘(]?[\p{Lu}\p{Script=Hangul}]/u;
const NUMBERED =
  /^(?:제\s*\d+\s*[편장절관]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+\s*[.)]?|[IVX]{1,4}\.|\d{1,2}(?:[.\-–]\d{1,2})*[.)]?\s|[가-하][.)]\s|[A-Z][.)]\s|Q\s*\d{1,3}\b)/u;
const SENTENCE = /(?:[.。!;,:]|[가-힣]다)["'”’)]?[⁰¹²³⁴-⁹⁺⁻⁽⁾,]*$/u;

/** Where someone is reached: "keeper@harbour.example", "https://harbour.example/lamps". */
const ADDRESS = /[\w.+-]@[\w-]+\.\w|https?:\/\//i;

/** The names of several people or places, one after another: who wrote a paper. */
const several = (t: string): boolean => (t.match(/[,，、]/g)?.length ?? 0) >= 3;
const letters = (t: string): number => t.match(/\p{L}/gu)?.length ?? 0;
const leaders = (t: string): number => t.match(/[.·․…]/g)?.length ?? 0;
const figures = (t: string): number => t.match(/(?<![\p{L}\d])[\d.,%]*\d[\d.,%]*(?![\p{L}\d])/gu)?.length ?? 0;

/** A field of a form, and what is said in one: set in bold among headings, it is none, and does not make them less so. */
const field = (t: string): boolean =>
  CHOICES.test(t) || NOTHING.test(t) || SIGNED.test(t) || LABELLED.test(t.replace(NUMBERED, ''));

const flat = (t: string): string => t.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

const weightOf = (font: string | undefined): number => (font && WEIGHTS.find(([name]) => name.test(font))?.[1]) || 400;
/** Whether one face is heavier than another: by what their names say, or by their numbers in one family. */
function heavier(a: string | undefined, b: string | undefined): boolean {
  const [own, other] = [a, b].map((f) => NUMBERED_FACE.exec(f ?? ''));
  if (own && other && own[1] === other[1]) return Number(own[2]) > Number(other[2]);
  return weightOf(a) >= weightOf(b) + HEAVIER;
}

interface Unit {
  from: number;
  to: number;
  text: string;
  page: number;
  size: number;
  /** The face, where the whole line is in it. */
  font?: string;
  face: string;
  /** Its last line runs to the edge of its column: what is under it may be its rest. */
  full: boolean;
}

/** Lines one after another in one face: a heading of two lines, or a paragraph. Where each line is a paragraph, a unit each. */
function unitsOf(lines: readonly PrintedLine[], paragraphs: boolean): Unit[] {
  const units: Unit[] = [];
  const edges = new Map<string, number>();
  const column = (l: PrintedLine) => `${l.page} ${l.flow ?? ''}`;
  for (const l of lines) if (!l.aside && l.right) edges.set(column(l), Math.max(edges.get(column(l)) ?? 0, l.right));
  const full = (l: PrintedLine) => !!l.right && !!l.size && l.right >= edges.get(column(l))! - l.size * 1.5;
  lines.forEach((l, i) => {
    if (l.aside || !l.size || !l.text.trim()) return;
    const own = (l.share ?? 1) >= OWN_FACE;
    const face = `${l.font ?? ''}${own ? '' : '+'}${l.framed ? '▢' : ''}`;
    const last = units.at(-1);
    const prev = last && lines[last.to]!;
    if (
      !paragraphs &&
      last &&
      prev &&
      last.to === i - 1 &&
      last.face === face &&
      last.page === l.page &&
      prev.flow === l.flow &&
      !prev.echo &&
      !l.echo &&
      Math.abs(last.size - l.size) <= last.size * SAME_SIZE &&
      (l.rel - prev.rel) * PAGE_HEIGHT <= STEP_MOST * l.size &&
      l.rel >= prev.rel &&
      !NUMBERED.test(l.text.trim())
    ) {
      last.to = i;
      last.text = `${last.text} ${l.text.trim()}`;
      last.full = full(l);
      return;
    }
    units.push({
      from: i,
      to: i,
      text: l.text.trim(),
      page: l.page,
      size: l.size,
      ...(own && l.font ? { font: l.font } : {}),
      face,
      full: full(l),
    });
  });
  return units;
}

/** A page's height in the units sizes are given in, as good as any for the step between two lines: an upright A4 sheet's. */
const PAGE_HEIGHT = 842;

/**
 * The headings and the title of a text by how its lines are printed. With `paragraphs`, each line is a whole paragraph of a
 * file that flows over its pages (an HWP): where on the page it stands is not known, and a heading at the foot of one
 * page is over the text of the next.
 */
export function printedOutline(
  lines: readonly PrintedLine[],
  { paragraphs = false }: { paragraphs?: boolean } = {},
): PrintedOutline {
  const units = unitsOf(lines, paragraphs);
  const at = new Map(units.map((u, i) => [u.from, i]));
  const text = new Map<number, number>();
  for (const u of units) {
    const size = Math.round(u.size * 2) / 2;
    text.set(size, (text.get(size) ?? 0) + letters(u.text));
  }
  const body = [...text].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  if (!body) return { headings: [] };
  /** How many times each line is printed. */
  const said = new Map<string, number>();
  for (const u of units) said.set(flat(u.text), (said.get(flat(u.text)) ?? 0) + 1);
  const lineCount = (u: Unit) => u.to - u.from + 1;
  /** The entries of the contents: from their title on, while a line or the one after it ends in a page. */
  const entries = new Set<Unit>();
  if (paragraphs)
    for (const [i, u] of units.entries()) {
      if (!CONTENTS.test(u.text)) continue;
      for (let k = i + 1; k < units.length && [units[k]!, units[k + 1]].some((x) => x && PAGED.test(x.text)); k++)
        entries.add(units[k]!);
    }
  /** Words that could name something: short, no sentence, no run of figures, no item of a list. */
  const names = (u: Unit) =>
    !lines[u.from]!.echo &&
    !inRun.has(u) &&
    !entries.has(u) &&
    lineCount(u) <= LINES_MOST &&
    u.text.length <= CHARS_MOST &&
    letters(u.text) >= 2 &&
    !SENTENCE.test(u.text) &&
    !/^\p{Ll}/u.test(u.text) &&
    !RUN_IN.test(u.text.replace(NUMBERED, '')) &&
    !several(u.text) &&
    !ADDRESS.test(u.text) &&
    !field(u.text) &&
    !(paragraphs && IN_ROUND.test(u.text)) &&
    !BESIDE.test(u.text.replace(NUMBERED, '')) &&
    !(IN_ANGLES.test(u.text) && lines[u.to + 1]?.aside) &&
    !(IN_BRACKETS.test(u.text) && said.get(flat(u.text))! >= LIST_LEAST) &&
    figures(u.text) < 3;
  /**
   * Lines of one face right under one another: a paragraph in large print, each line of it full to the margin, or a list
   * of three and more. None of them names what is under it.
   */
  const inRun = new Set<Unit>();
  let run: Unit[] = [];
  for (const u of units) {
    const prev = run.at(-1);
    const goesOn =
      prev?.to === u.from - 1 &&
      prev.face === u.face &&
      (paragraphs || prev.page === u.page) &&
      Math.abs(prev.size - u.size) <= u.size * SAME_SIZE &&
      !NUMBERED.test(u.text);
    if (!goesOn) run = [];
    run.push(u);
    if (goesOn && (prev!.full || run.length >= LIST_LEAST)) for (const one of run) inRun.add(one);
  }
  /** What is named again further on, without the page it is on there: an entry of the contents. */
  const named = new Map<string, number>();
  for (const u of units) if (names(u)) named.set(flat(u.text), u.from);
  const listed = (u: Unit) => PAGED.test(u.text) && (named.get(flat(u.text.replace(PAGED, ''))) ?? -1) > u.from;
  /** An item of a list by its mark, unless it is printed larger than the text: a dictionary sets its words so. */
  const item = (u: Unit) => BULLET.test(u.text) && !(paragraphs && ROUND.test(u.text) && u.size >= body * LARGER);
  /** What says nothing of its face: a number alone, a bullet, a caption, the contents, a row of names, a running head. */
  const says = (u: Unit) =>
    letters(u.text) >= 2 &&
    !lines[u.from]!.echo &&
    !item(u) &&
    !entries.has(u) &&
    !CAPTION.test(u.text) &&
    !CONTENTS.test(u.text) &&
    !several(u.text) &&
    !field(u.text) &&
    !listed(u) &&
    leaders(u.text) < 4;
  /** The face most of the text is in. */
  const plain = new Map<string, number>();
  for (const u of units)
    if (u.font && Math.abs(u.size - body) <= body * SAME_SIZE)
      plain.set(u.font, (plain.get(u.font) ?? 0) + letters(u.text));
  const bodyFont = [...plain].sort((a, b) => b[1] - a[1])[0]?.[0];
  /** Set apart from the text by its look: another heading, as "가. 배경" right under "2. 원칙". */
  const apart = (u: Unit) => names(u) && (u.size >= body * LARGER || (!!u.font && heavier(u.font, bodyFont)));
  /** The text under a heading on its page, past other headings: how large it is printed, and how heavy. */
  const under = (u: Unit): { size: number; font?: string; next?: boolean } | undefined => {
    for (let i = u.to + 1; i < lines.length && i <= u.to + UNDER && (paragraphs || lines[i]!.page === u.page); i++) {
      const l = lines[i]!;
      if (l.aside) return { size: body };
      const own = at.get(i);
      const unit = own === undefined ? undefined : units[own]!;
      if (unit && unit.face === u.face && Math.abs(unit.size - u.size) <= u.size * SAME_SIZE) continue;
      if (unit && apart(unit)) continue;
      if (letters(l.text) >= TEXT_LETTERS && l.size)
        return { size: l.size, ...(l.font ? { font: l.font } : {}), next: i === u.to + 1 };
    }
    return undefined;
  };
  const stands = (u: Unit): boolean => {
    const t = under(u);
    if (!t) return false;
    if (u.size >= t.size * LARGER) return true;
    // As large as its text and full to the margin, with the text right under it: a sentence that opens in bold.
    return u.size >= t.size * AS_LARGE && !!u.font && heavier(u.font, t.font) && !(u.full && t.next);
  };
  const faces = new Map<string, Unit[]>();
  for (const u of units) {
    const key = `${u.face} ${Math.round(u.size / (body * SAME_SIZE * 2))}`;
    (faces.get(key) ?? faces.set(key, []).get(key)!).push(u);
  }
  const heads = new Set<Unit>();
  for (const own of faces.values()) {
    const saying = own.filter(says);
    if (!saying.length) continue;
    const reading = saying.filter((u) => !names(u)).reduce((n, u) => n + letters(u.text), 0);
    const all = saying.reduce((n, u) => n + letters(u.text), 0);
    const good = saying.filter((u) => names(u) && stands(u));
    if (reading > all * READING_MOST || good.length < saying.length * HEADINGS_SHARE) continue;
    if (good.length === 1 && good[0]!.size < body * ALONE_LARGER) continue;
    for (const u of good) heads.add(u);
  }
  for (const u of units) if (lines[u.from]!.boxed) heads.add(u);
  const title = titleOf(lines, body, paragraphs);
  // The title, there and wherever it is printed again whole: over the document, and over no part of it.
  const titled = title && flat(title.map((i) => lines[i]!.text).join(' '));
  if (title) for (const u of heads) if (title.includes(u.from) || flat(u.text) === titled) heads.delete(u);
  const textLines = units.reduce((n, u) => n + (heads.has(u) ? 0 : lineCount(u)), 0);
  const lettersIn = (some: Iterable<Unit>) => [...some].reduce((n, u) => n + letters(u.text), 0);
  const crowded = paragraphs
    ? lettersIn(heads) > lettersIn(units) * CROWDED
    : heads.size > Math.max(3, textLines * CROWDED);
  // Too many to be an outline: what is set in a box beside its number is a heading all the same.
  if (crowded) for (const u of heads) if (!lines[u.from]!.boxed) heads.delete(u);
  const sizes: Array<{ size: number; weight: number }> = [];
  for (const u of [...heads].sort((a, b) => b.size - a.size || weightOf(b.font) - weightOf(a.font))) {
    const last = sizes.at(-1);
    const weight = weightOf(u.font);
    if (!last || u.size < last.size * (1 - SAME_SIZE) || weight <= last.weight - HEAVIER)
      sizes.push({ size: u.size, weight });
  }
  /** Its place among the sizes, and among those of its size its number's: "3.1" lies under "3.". */
  const sizeOf = (u: Unit) => {
    const at = sizes.findIndex((s) => u.size >= s.size * (1 - SAME_SIZE) && weightOf(u.font) > s.weight - HEAVIER);
    return at === -1 ? sizes.length - 1 : at;
  };
  const partsOf = (u: Unit) => Math.min(DECIMAL.exec(u.text)?.[0].split('.').filter(Boolean).length ?? 1, DEPTHS);
  const countedBy = (u: Unit) => count(u.text)?.by ?? (partsOf(u) > 1 ? '1' : undefined);
  /** The ways the headings of one size are numbered, the outermost first: "Ⅰ.", "1." and "①" printed alike lie in one another. */
  const ways = new Map<number, string[]>();
  for (const u of heads) {
    const by = countedBy(u);
    const own = ways.get(sizeOf(u)) ?? [];
    if (by && !own.includes(by))
      ways.set(
        sizeOf(u),
        [...own, by].sort((a, b) => WAYS.indexOf(a) - WAYS.indexOf(b)),
      );
  }
  // A text that numbers its headings has them told by their numbers: a name in a box among them names what is in the box.
  const numbers = [...heads].filter((u) => countedBy(u) && !lines[u.from]!.framed).length >= NUMBERED_LEAST;
  const depth = (u: Unit) => {
    const by = countedBy(u);
    if (numbers && lines[u.from]!.framed && !by) return sizes.length * WAYS.length * DEPTHS;
    const way = by ? ways.get(sizeOf(u))!.indexOf(by) : 0;
    return (sizeOf(u) * WAYS.length + way) * DEPTHS + partsOf(u) - 1;
  };
  // What stands over everything, with another heading right under it, is over no part either: a banner ("HARBOUR UPDATE").
  for (;;) {
    const [first, next] = [...heads].sort((a, b) => a.from - b.from);
    const alone = first && next && [...heads].every((u) => u === first || depth(u) > depth(first));
    if (
      !alone ||
      lines[first.from]!.boxed ||
      lines.slice(first.to + 1, next.from).some((l) => l.aside || letters(l.text) >= TEXT_LETTERS)
    )
      break;
    heads.delete(first);
  }
  const levels = [...new Set([...heads].map(depth))].sort((a, b) => a - b);
  const inOrder = [...heads].sort((a, b) => a.from - b.from);
  // What is put after the text ("붙임 2 …") is no part of its last chapter, however small its name is printed.
  const levelOf = (u: Unit) => (lines[u.from]!.boxed && APPENDED.test(u.text) ? 1 : levels.indexOf(depth(u)) + 1);
  return {
    headings: withinCount(withSisters(inOrder.map((u) => ({ text: u.text, level: levelOf(u) })))).map((level, i) => ({
      from: inOrder[i]!.from,
      to: inOrder[i]!.to,
      level,
    })),
    ...(title ? { title } : {}),
  };
}

/** The number a heading is counted by among its sisters: "2" of "2. 유리 점검", "나" of "나. 결과", "Ⅱ" of "Ⅱ 점검 결과". */
function counted(text: string): number | undefined {
  return count(text)?.n;
}
/** As many headings with a number are the outline of a text. */
const NUMBERED_LEAST = 3;
/** The ways of numbering, by which lies in which. */
const WAYS = ['Ⅰ', '1', '가', '①'];
const HANGUL_COUNT = '가나다라마바사아자차카타파하';
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
/** That number, and the way it is written. */
function count(text: string): { n: number; by: string } | undefined {
  const m =
    /^(?:(\d{1,2})(?![.\-–]?\d)[.)]?\s|([가나다라마바사아자차카타파하])[.)]\s|([Ⅰ-Ⅻ])[.)]?\s|([IVX]{1,4})[.)]\s|([①-⑳])\s?)/u.exec(
      text,
    );
  if (!m) return undefined;
  if (m[1]) return { n: Number(m[1]), by: '1' };
  if (m[2]) return { n: HANGUL_COUNT.indexOf(m[2]) + 1, by: '가' };
  if (m[5]) return { n: m[5].codePointAt(0)! - 0x2460 + 1, by: '①' };
  const n = m[3] ? m[3].codePointAt(0)! - 0x2160 + 1 : ROMAN.indexOf(m[4]!) + 1;
  return n ? { n, by: 'Ⅰ' } : undefined;
}

/**
 * A heading whose number goes on from one it would lie under is that one's sister, whatever size it is printed in: "Ⅱ" set a
 * little smaller than "Ⅰ" is no part of it.
 */
function withSisters(headings: ReadonlyArray<{ text: string; level: number }>): Array<{ text: string; level: number }> {
  const path: Array<{ level: number; n?: number; by?: string }> = [];
  return headings.map(({ text, level }) => {
    const own = count(text);
    const before = own && path.findLast((h) => h.by === own.by && h.n === own.n - 1 && h.level < level);
    const nearer = own && path.some((h) => h.by === own.by && h.level >= level && h.n === own.n - 1);
    const at = before && !nearer ? before.level : level;
    while (path.length && path[path.length - 1]!.level >= at) path.pop();
    path.push({ level: at, ...own });
    return { text, level: at };
  });
}

/**
 * Levels where a count that goes on is not broken by a heading without a number: "참고문헌", printed as large as the
 * chapter, stands between "1." and "2." of that chapter's parts. It is one of them, and "2." does not lie under it.
 */
function withinCount(headings: ReadonlyArray<{ text: string; level: number }>): number[] {
  const levels = headings.map((h) => h.level);
  /** The last number counted at each level, since a heading above it. */
  let at = new Map<number, number>();
  for (let i = 0; i < headings.length; i++) {
    const n = counted(headings[i]!.text);
    const level = levels[i]!;
    if (n === undefined) {
      const next = headings.slice(i + 1).find((h) => counted(h.text) !== undefined);
      const on = next && next.level > level ? counted(next.text)! : 0;
      if (next && on > 1 && at.get(next.level) === on - 1) levels[i] = next.level;
    }
    const own = levels[i]!;
    at = new Map([...at].filter(([l]) => l < own || (l === own && n === undefined)));
    if (n !== undefined) at.set(own, n);
  }
  return levels;
}

/** A heading's own number, as deep as it has parts: "3", "3.1", "3.1.2". */
const DECIMAL = /^\d{1,2}(?:\.\d{1,2})*(?=[.\s])/;
/** The parts of a number that are told apart. */
const DEPTHS = 5;
/** A title takes up this many lines and characters at the most, and is this much larger than the text. */
const TITLE_LINES = 6;
const TITLE_CHARS = 160;
const TITLE_LARGER = 1.3;
/** Letters that may stand over it: who issued it, when, for whom. */
const ABOVE_TITLE = 200;
/** The step between two lines of a title, in heights of its letters. */
const TITLE_STEP = 2.2;

/**
 * The document's title: the largest words its first page with words prints, all their lines, though a column beside
 * them is read in between. Nothing where that is a sentence, or one of several things printed as large.
 */
function titleOf(lines: readonly PrintedLine[], body: number, paragraphs: boolean): number[] | undefined {
  const page = lines.find((l) => !l.aside && letters(l.text) >= 2)?.page;
  const own = lines.flatMap((l, i) =>
    l.page === page && !l.aside && !l.boxed && l.size && letters(l.text) >= 2 && !CONTENTS.test(l.text.trim())
      ? [{ l, i }]
      : [],
  );
  const most = Math.max(0, ...own.map(({ l }) => l.size!));
  if (most < body * TITLE_LARGER) return undefined;
  const large = own.filter(({ l }) => l.size! >= most * (1 - SAME_SIZE)).sort((a, b) => a.l.rel - b.l.rel || a.i - b.i);
  const text = large.map(({ l }) => l.text.trim()).join(' ');
  if (large.length > TITLE_LINES || text.length > TITLE_CHARS || SENTENCE.test(text) || CONTENTS.test(text))
    return undefined;
  const far = ({ l, i }: { l: PrintedLine; i: number }, above: { l: PrintedLine; i: number }) =>
    paragraphs ? i > above.i + 1 : (l.rel - above.l.rel) * PAGE_HEIGHT > TITLE_STEP * most;
  if (large.some((one, k) => k > 0 && far(one, large[k - 1]!))) return undefined;
  // Where nothing says on which page a paragraph is, the first of its parts to be set larger than the rest is no title.
  const above = own.filter(({ i }) => i < large[0]!.i).reduce((n, { l }) => n + letters(l.text), 0);
  if (paragraphs && above > ABOVE_TITLE) return undefined;
  return large.map(({ i }) => i);
}
