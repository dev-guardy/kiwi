/**
 * The appendices of a regulation ("별표 1", "별지 제3호서식"): what opens one, what only speaks of one, and what a
 * source has of one but its name.
 *
 * The national law database exports a law with the titles of its appendices listed at its end, and each appendix in a
 * file of its own. Read as it stands, such a list is ten appendices of one line each: whoever asked for one was given
 * its title as if that were all it said, and pages were written that say of a table only that there is one. A title
 * with nothing under it is kept, since it tells what there is, and is told apart (`onlyNamed`), so that search says
 * the text is not in the file (search/place-found.ts), no page is written from it (compile/plan.ts), and an
 * administrator sees what to add (search/linked.ts, untold). Pure.
 */

/** What an appendix opens with, with or without brackets: "[별표 5-2]", "【별지 제15호의2 서식】", "별지 1-2호 서식". */
export const APPENDIX =
  /^[[［【〔<〈]?\s*(별표|별지|별첨|서식|붙임)\s*(?:제?\s*(\d+)\s*호?(?:\s*(?:의|-)\s*(\d+))?\s*호?)?\s*(?:서식)?\s*[\]］】〕>〉]?/;

/**
 * The rule's own name before the mark, as every official form prints it over itself: "■ 도서관법 시행규칙 [별지
 * 제3호서식] <개정 2023. 1. 2.>". With nothing after the mark but when it was amended and which side of the sheet it is.
 */
const UNDER_ITS_RULE =
  /^(?:[■□▣◆●▪※]\s*[^\n[［【〔<〈|]{2,80}?|[^\n[［【〔<〈|]{2,80}?(?:법|법률|령|규칙|훈령|예규|지시|고시|규정|지침|세칙|기준|강령))\s*(?=[[［【〔<〈]\s*(?:별표|별지|별첨|서식|붙임)[^\]］】〕>〉\n]{0,20}[\]］】〕>〉](?:\s*[<〈[(（][^\n]{0,60}[>〉\])）])*\s*$)/;
/** The list of a rule's appendices, set before them: "별표 목차", "별표 및 별지 목차", "별지 차례". */
const LIST =
  /^[[［【〔<〈]?\s*(별표|별지|서식)(?:\s*(?:및|와|과|[·ㆍ,/])?\s*(?:별표|별지|서식)){0,2}\s*(?:목\s*차|차\s*례|목\s*록)\s*[\]］】〕>〉]?$/;
/** A line of a letter, or of a form, that says what comes with it: no appendix of the rule. */
const COMES_WITH = /(?:\d+\s*부|끝)\s*[.)]?\s*$/;

/** What a line that opens an appendix says of it. */
export interface AnnexHead {
  /** "별표 1", "별지 15의2", "별표 목차". */
  key: string;
  /** Its number as printed, in its brackets: "【별지 제15호의2 서식】". */
  mark: string;
  /** What the line calls it after the number. */
  title: string;
  /** The list of the appendices, and no appendix. */
  list?: boolean;
  /** Neither numbered nor in brackets: a line inside a form may begin so. */
  bare?: boolean;
}

/** The appendix a line opens; nothing where it opens none, or only speaks of one. */
export function annexHead(given: string): AnnexHead | undefined {
  const line = given.trim();
  const list = LIST.exec(line);
  if (list) {
    const key = `${[...new Set(line.match(/별표|별지|서식/g))].join(' 및 ')} 목차`;
    return { key, mark: line.replace(/\s+/g, ' '), title: '', list: true };
  }
  const t = line.replace(UNDER_ITS_RULE, '');
  const m = APPENDIX.exec(t);
  if (!m) return undefined;
  const bracketed = /^[[［【〔<〈]/.test(t);
  if ((!bracketed && t.length > 40) || speaksOfAnnex(t)) return undefined;
  if (!bracketed && !m[2] && COMES_WITH.test(t)) return undefined;
  return {
    key: `${m[1]}${m[2] ? ` ${Number(m[2])}` : ''}${m[3] ? `의${Number(m[3])}` : ''}`,
    mark: m[0].trim().replace(/\s+/g, ' '),
    title: t.slice(m[0].length).trim(),
    ...(bracketed || m[2] ? {} : { bare: true }),
  };
}

/** What follows the name of an appendix in a sentence about it: a particle, "중", or a number within it. */
const SPOKEN_OF =
  /^(?:\s*(?:중|의|을|를|과|와|부터|까지|에)(?=[\s“"‘'「])|\s*제\s*\d+\s*호[^\n]{0,24}?(?:중|란|을|를|의|삭제))/;

/**
 * Whether a line that begins with the name of an appendix is a sentence about it and not its title: an addendum amends
 * the appendices of this law and of others ("[별표 1]의 사서란을 다음과 같이 한다", "별표 6을 삭제한다"), and its
 * lines begin as an appendix does. Taken for one, an amendment made in 1993 stood in the place of the appendix in force.
 */
export function speaksOfAnnex(line: string): boolean {
  const name = APPENDIX.exec(line);
  return !!name && SPOKEN_OF.test(line.slice(name[0].length));
}

const DELETED = /^\s*[<〈［[(（]?\s*삭\s*제/;
/** Whether a line says no more of its appendix than that it was deleted. */
export const isDeleted = (line: string): boolean => {
  const name = APPENDIX.exec(line);
  return !!name && DELETED.test(line.slice(name[0].length));
};

/** Whether a passage is the title of an appendix and nothing else. A deleted one has nothing more to say, and is not one. */
export function onlyNamed(text: string): boolean {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length !== 1) return false;
  const name = APPENDIX.exec(lines[0]!);
  if (!name?.[2]) return false;
  const title = lines[0]!.slice(name[0].length);
  return /[가-힣A-Za-z]{2}/.test(title) && !DELETED.test(title) && !SPOKEN_OF.test(title) && !/[.。]$/.test(title);
}

const ANNEX_KEY = /^(별표|별지|별첨|서식|붙임)/;
/** Whether a passage's key is an appendix's. */
export const isAnnexKey = (key: string): boolean => ANNEX_KEY.test(key);

/**
 * The keys of a source's appendices as they are given now, for passages cut before a sentence of an addendum was told
 * from an appendix's title: the sentence is the addendum's, and the appendix in force has its number to itself. Only
 * the keys that change, by the passage's place. The passages stay as they were cut until the file is read again.
 */
export function annexKeys(
  passages: ReadonlyArray<{ ordinal: number; key: string; text: string }>,
): Map<number, string> {
  const out = new Map<number, string>();
  const seen = new Map<string, number>();
  let last: { from: string; to: string } | undefined;
  for (const p of [...passages].sort((a, b) => a.ordinal - b.ordinal)) {
    if (!isAnnexKey(p.key)) continue;
    const part = /#\d+$/.exec(p.key)?.[0] ?? '';
    const whole = p.key.slice(0, p.key.length - part.length);
    // The parts of a long appendix go by what its first one is.
    if (!last || last.from !== whole || part === '#1' || !part) {
      const base = whole.replace(/ \(\d+\)$/, '');
      if (speaksOfAnnex(p.text.trimStart())) last = { from: whole, to: `부칙 ${whole}` };
      else {
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        last = { from: whole, to: n === 1 ? base : `${base} (${n})` };
      }
    }
    if (last.to !== whole) out.set(p.ordinal, last.to + part);
  }
  return out;
}

/** A word set with its letters apart, as the title of a form is: "정 보 공 개 수 수 료". */
const APART = /(?<![^\s(（<〈])(?:[가-힣\d]\s+){3,}[가-힣\d](?=[\s()（）>〉]|$)/g;
const together = (t: string): string => t.replace(APART, (run) => run.replace(/\s+/g, ''));
/** The article an appendix belongs to, as it stands after its title: "(제58조제2항 관련)". */
const RELATED = /\s*[(（][^()（）]*관\s*련\s*[)）]\s*/g;
/** Which side of the sheet it is, beside the title. */
const SIDE = /\s*[(（]\s*[앞뒤]\s*[쪽면장]\s*[)）]\s*/g;
const AMENDED = /\s*[<〈[(（](?:개정|신설|시행일?|본조신설|전문개정)[^>〉\])）]*[>〉\])）]\s*/g;
/** What stands over the title of a form and is not it: which side of the sheet this is, its paper, its units. */
const OF_THE_SHEET =
  /^[(（[]?\s*(?:[앞뒤]\s*[쪽면장]|제?\s*\d+\s*쪽|단위\s*[:：]|\d+\s*㎜|\d+\s*mm)|^\d+\s*(?:mm|㎜)|^\d{1,4}$/;
/** Which page or side of a form a sheet of it is, in the corner of its first row: "(3쪽 중 1쪽)", "(앞쪽)", "(제2쪽)". */
const PAGE_OF_FORM = /^[(（]\s*(?:제?\s*\d+\s*쪽(?:\s*중\s*제?\s*\d+\s*쪽)?|[앞뒤]\s*[쪽면장])\s*[)）]$/;
/** A title's letters, at the most and at the least. */
const TITLE_MOST = 60;
const TITLE_LEAST = 2;

/** What a line or a cell calls the appendix it stands over; nothing where it is a sentence, an item or a field to fill in. */
function titleIn(given: string): string | undefined {
  const t = together(given)
    .replace(AMENDED, ' ')
    .replace(RELATED, ' ')
    .replace(SIDE, ' ')
    .trim()
    .replace(/^[<〈「『【]\s*([^<>〈〉「」『』【】]+?)\s*[>〉」』】]$/, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const letters = t.replace(/[^\p{L}]/gu, '').length;
  if (letters < TITLE_LEAST || t.length > TITLE_MOST) return undefined;
  if (/[:：|]|[.。–-]$|다$|^\s*(?:\d+[.)]|[가-하][.)]|[①-⑳㉑-㉟]|[-–•‣◦∙○ㅇ□※*])/.test(t)) return undefined;
  return t;
}

/** What a row of a table says where all of it is one thing, in one cell or in cells joined: else nothing. */
export function onlyCell(row: string): string {
  const cells = new Set(
    row
      .split('|')
      .map((c) => c.trim())
      // A cell that goes on from the one beside it, and which page of the form this is, say nothing of their own.
      .filter((c) => c && c !== '〃' && !PAGE_OF_FORM.test(c)),
  );
  return cells.size === 1 ? [...cells][0]! : '';
}

/** What an appendix is called by the lines under its number, of which a table is one line for each of its rows. */
export function titleUnder(lines: Iterable<string>): string | undefined {
  let seen = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (annexHead(t) || ++seen > 4) return undefined;
    if (t.startsWith('|')) return titleIn(onlyCell(t));
    const bare = together(t).replace(AMENDED, ' ').replace(RELATED, ' ').trim();
    if (!bare || OF_THE_SHEET.test(bare)) continue;
    return titleIn(t);
  }
  return undefined;
}

/** What an appendix is called by its label, without its number: "휴가신청서" of "[별지 제2호서식] 휴가신청서". */
export function annexTitle(label: string): string {
  const m = APPENDIX.exec(label.trim());
  if (!m?.[2] || isDeleted(label)) return '';
  return (
    titleIn(
      label
        .trim()
        .slice(m[0].length)
        .replace(/\s*\(\d+\/\d+\)$/, ''),
    ) ?? ''
  );
}

/** The rule an appendix is of, where the line that opens it says so: "도서관법 시행규칙" of "■ 도서관법 시행규칙 [별지 제3호서식]". */
export const ruleOfAnnex = (line: string): string =>
  (UNDER_ITS_RULE.exec(line.trim())?.[0] ?? '').replace(/^[■□▣◆●▪※]\s*/, '').trim();

/** The next entry of a list of appendices, which may stand on the line of the one before. */
const ENTRY =
  /(?:^|(?<=\s))(\d{1,3})(?:\s*(?:의|-)\s*(\d{1,2}))?\s+(?=[가-힣A-Za-z(（「『｢“"<〈○])([^\n]*?)(?=\s+\d{1,3}(?:\s*(?:의|-)\s*\d{1,2})?\s+[가-힣(（「『｢“"<〈]|\s*$)/gm;
/** The article and the page an entry ends with: "27② 27", "제21조제3항 | 62", "16, 28, 33 19". */
const WHERE = /(?:\s+(?:제?\s*\d+(?:조(?:의\s*\d+)?|[①-⑳])\S*|[\d①-⑳,·ㆍ‧~∼-]+))+\s*$/;

/**
 * What the list of a rule's appendices calls each, by its key: "별지 5" is "답변서" where the form itself opens with a
 * field to fill in. A list of the one kind goes on into one of the other on the same line ("… 28① 23별지 목차").
 */
export function titlesListed(list: string): Map<string, string> {
  const out = new Map<string, string>();
  let kind = '';
  for (const line of list.replace(/(?<=\S)(?=(?:별표|별지)\s*(?:목\s*차|차\s*례))/g, '\n').split('\n')) {
    const head = annexHead(line);
    if (head) {
      if (head.list) kind = head.key.length > 5 ? '별표' : head.key.slice(0, 2);
      else if (titleIn(head.title.replace(WHERE, ''))) out.set(head.key, titleIn(head.title.replace(WHERE, ''))!);
      continue;
    }
    if (!kind) continue;
    if (line.startsWith('|')) {
      const [no, name] = line
        .split('|')
        .slice(1)
        .map((c) => c.trim());
      const n = /^(\d{1,3})(?:\s*(?:의|-)\s*(\d{1,2}))?$/.exec(no ?? '');
      const title = n && titleIn(name ?? '');
      if (n && title && !DELETED.test(title))
        out.set(`${kind} ${Number(n[1])}${n[2] ? `의${Number(n[2])}` : ''}`, title);
      continue;
    }
    for (const m of line.matchAll(ENTRY)) {
      const title = titleIn(m[3]!.replace(WHERE, ''));
      if (title && !DELETED.test(title)) out.set(`${kind} ${Number(m[1])}${m[2] ? `의${Number(m[2])}` : ''}`, title);
    }
  }
  return out;
}
