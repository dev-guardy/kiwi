/**
 * Places that a source numbers other than by its articles: its pages and slides ("88쪽", "p. 88", "슬라이드 5", "마지막
 * 쪽"), its chapters and sections as books and papers print them ("3장", "Chapter 3", "3.2절", "Section 4.1"), and the
 * articles of an English one ("Article 28", "§ 12"). Read out of a query (search/places.ts), and matched against the
 * headings and the pages a source has (search/clause.ts). Pure.
 */
import type { PlaceKey } from '../segment/refs.ts';

/** Words after a number of pages that make it an amount: "120쪽 분량", "5쪽 이내로". */
const AMOUNT =
  '(?!\\s*(?:분량|이내|이상|이하|미만|초과|내외|안팎|정도|가량|남짓|짜리|씩|(?:으로|로|까지)\\s*(?:요약|정리|줄|만들|작성|구성|압축|써|쓰)))';
/** Words before one that do: "총 120쪽", "처음 5쪽". */
const NO_AMOUNT = '(?<!(?:총|전체|모두|약|최대|최소|처음|첫|앞|앞의|뒤|뒤의|마지막|매)\\s{0,2})';
/** "50p 상승", "1080p": points and lines, no pages. */
const NO_POINTS = '(?!\\w|\\s*(?:상승|하락|오르|오른|올라|내리|내린|내려|급등|급락))';
const TO = '\\s*(?:[~∼～–-]|부터|에서|to)\\s*';

const PAGE_KO = `${NO_AMOUNT}(?<![\\d.,])(?<pg>\\d{1,4})(?:${TO}(?<pgto>\\d{1,4}))?\\s*(?:(?:쪽|페이지)${AMOUNT}|(?<!\\b(?:240|360|480|720|1080|1440|2160))p${NO_POINTS})`;
const PAGE_EN = `(?<![\\w])(?:[Pp]ages?\\s*|[Pp]{1,2}\\.\\s*|pp?(?=\\d))(?<pe>\\d{1,4})(?:${TO}(?<peto>\\d{1,4}))?(?![\\d%])`;
const SLIDE =
  '(?:(?<slw>슬라이드|장표|[Ss]lides?)\\s*(?:번호\\s*)?(?:#|[Nn]o\\.?)?\\s*(?<sl>\\d{1,3})(?!\\d|\\s*(?:장|개|매))|(?<!\\d)(?<sln>\\d{1,3})\\s*번?\\s*째?\\s*(?:슬라이드|장표))';
const END =
  '(?:(?<endko>첫|마지막)\\s*(?:번째\\s*)?(?<endof>쪽|페이지|슬라이드|장표)|(?<enden>[Ff]irst|[Ll]ast)\\s+(?<endofen>page|slide)(?!s))';
/** A section numbered through its chapters: "3.2", "3.2.1절". Not a value, a version, a date, nor the number of a figure. */
const SECTION =
  '(?:(?:제|§|[Ss]ec(?:tion|\\.))\\s*)?(?<![\\w.,/:-])(?<!(?:그림|표|도표|차트|사진|식|[Ff]igure|[Ff]ig\\.|[Tt]able|[Vv]er(?:sion|\\.)?|버전)\\s{0,2})(?<sec>\\d{1,2}(?:\\.\\d{1,2}){1,3})(?:\\s*(?:절|항|장|번))?(?![\\d.]*\\d)(?!\\s*(?:%|퍼센트|[a-zA-Z㎡㎞㎝㎜㎏°℃℉]|배|만|억|조|천|원|명|개|점|버전|판|이상|이하|초과|미만|[~∼～×*/]))';
/** The words English numbers its parts with. "Appendix B" and "Part II" go by a letter and a Roman number as well. */
const ENGLISH =
  '(?<![A-Za-z])(?<eng>부록|[Cc]hapter|[Pp]art|[Ss]ection|[Ss]ec\\.|§{1,2}|[Aa]rticle|[Aa]rt\\.|[Cc]lause|[Aa]nnex|[Aa]ppendix|[Ss]chedule|CHAPTER|PART|SECTION|ARTICLE|ANNEX|APPENDIX|SCHEDULE)\\s*(?<eno>(?<=\\s|§|\\.)(?:\\d{1,4}[a-z]?(?:\\.\\d{1,4})*|I(?!\\s+[a-z])|(?!I\\b)[IVXLC]{1,6}|[A-Z](?:\\.\\d{1,3})*)(?![A-Za-z]))(?:\\s*\\((?<epart>\\d{1,2})\\))?';

/** The places read here, as parts of the pattern of search/places.ts: sections after English words for them. */
export const NUMBERED = `${PAGE_KO}|${PAGE_EN}|${SLIDE}|${END}|${ENGLISH}|${SECTION}`;

/** The keys of such a place, as the query said it; nothing where the match is of another kind. */
export function numberedKeys(g: Record<string, string | undefined>): PlaceKey[] | undefined {
  const range = (from: string, to?: string) => (to ? `${Number(from)}–${Number(to)}` : `${Number(from)}`);
  if (g.pg) return [`${range(g.pg, g.pgto)}쪽`];
  if (g.pe) return [`${g.peto ? 'pp' : 'p'}. ${range(g.pe, g.peto)}`];
  if (g.sl) return [`${/slide/i.test(g.slw!) ? 'Slide' : '슬라이드'} ${Number(g.sl)}`];
  if (g.sln) return [`슬라이드 ${Number(g.sln)}`];
  if (g.endko) return [`${g.endko} ${/쪽|페이지/.test(g.endof!) ? '쪽' : '슬라이드'}`];
  if (g.enden) return [`${g.enden.toLowerCase()} ${g.endofen}`];
  if (g.sec) return [g.sec];
  if (g.eng) return [`${wordOf(g.eng)} ${g.eno}`];
  return undefined;
}

const wordOf = (typed: string): string => {
  if (typed === '부록') return 'Appendix';
  const w = typed.toLowerCase();
  if (w.startsWith('§') || w.startsWith('sec')) return 'Section';
  if (w.startsWith('art')) return 'Article';
  return w[0]!.toUpperCase() + w.slice(1);
};

export interface PagesSaid {
  /** By the numbers they go by; the last page is `Infinity`. */
  from: number;
  to: number;
  /** As a source that numbers its pages through its chapters would print it: "3-5" is the fifth page of chapter 3. */
  label?: string;
}

/** The pages or slides a place is; nothing where it is none. */
export function pagesOf(place: PlaceKey): PagesSaid | undefined {
  if (/^(?:첫|first) /.test(place)) return { from: 1, to: 1 };
  if (/^(?:마지막|last) /.test(place)) return { from: Infinity, to: Infinity };
  const m = /^(?:pp?\. |슬라이드 |Slide )?(\d+)(?:–(\d+))?(쪽)?$/.exec(place);
  if (!m || (m[0] === m[1] && !m[3])) return undefined;
  const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
  return { from, to: Math.max(from, to), ...(m[2] ? { label: `${from}-${to}` } : {}) };
}

/** The pages beside such a place, named as it is: "87쪽" and "89쪽" of "88쪽". None beside the first and the last, whose numbers it does not say. */
export function pagesBeside(place: PlaceKey): { before?: PlaceKey; after?: PlaceKey } {
  const pages = pagesOf(place);
  if (!pages || !/\d/.test(place)) return {};
  const name = (n: number) => place.replace(/^pp\./, 'p.').replace(/\d+(?:–\d+)?/, String(n));
  return { ...(pages.from > 1 ? { before: name(pages.from - 1) } : {}), after: name(pages.to + 1) };
}

const ROMAN: ReadonlyArray<[string, number]> = [
  ['C', 100],
  ['XC', 90],
  ['L', 50],
  ['XL', 40],
  ['X', 10],
  ['IX', 9],
  ['V', 5],
  ['IV', 4],
  ['I', 1],
];
function roman(n: number): string {
  let [left, out] = [n, ''];
  for (const [letters, worth] of ROMAN) for (; left >= worth; left -= worth) out += letters;
  return out;
}
/** "II" is 2; a letter that is no Roman number of a chapter stays one ("Appendix C"). */
const numeral = (said: string): number | undefined =>
  /^\d+$/.test(said) ? Number(said) : Array.from({ length: 60 }, (_, i) => i + 1).find((n) => roman(n) === said);

const STEP = '제\\d+[편부장절관]|(?:Part|Chapter|Section|Article|Clause|Annex|Appendix|Schedule) \\S+|\\d+(?:\\.\\d+)+';
const STEPS = new RegExp(`^(?:${STEP})(?: (?:${STEP}))*$`);
const RANK = /^(?:제(\d+)([편부장절관])|([A-Z][a-z]+) (\S+)|(\d+(?:\.\d+)+))$/;
/** The ranks from the widest: "2장 1절", "Part II Chapter 3" and "2편 1.2" ask for the narrower one in the wider. */
const WIDTH = ['편', 'Part', '부', '장', 'Chapter', '절', 'Section', '관'];
const widthOf = (place: PlaceKey): number => {
  const m = RANK.exec(place.match(new RegExp(STEP, 'g'))?.at(-1) ?? '');
  return !m ? -1 : m[5] ? WIDTH.length : WIDTH.indexOf(m[2] ?? m[3]!);
};
/** Whether one place is a part of a source and the other a part of such a part. */
export const isWithin = (wider: PlaceKey, narrower: PlaceKey): boolean =>
  isDivision(wider) && isDivision(narrower) && widthOf(wider) >= 0 && widthOf(wider) < widthOf(narrower);

/** What each rank is printed as, in either language; a wider place is a rank before a narrower one. */
const PRINTED: Readonly<Record<string, string>> = {
  편: '편|part',
  부: '부|part',
  장: '장|chapter',
  절: '절|section',
  관: '관',
  Chapter: '장|chapter',
  Part: '편|부|part',
  Section: '절|section|§|sec\\.',
  Article: '조|article|art\\.',
  Clause: 'clause',
  Annex: 'annex|부속서',
  Appendix: 'appendix|부록',
  Schedule: 'schedule',
};

/** Whether a place is a part of a source under a heading of its own number, or one within another ("제2장 제1절"). */
export const isDivision = (place: PlaceKey): boolean => STEPS.test(place);

export interface HeadingRead {
  /** Whether a heading is that of the place. */
  is(heading: string): boolean;
  /** Whether a heading numbers its part the same way: a source with none such is not said to lack the place. */
  like(heading: string): boolean;
  /** Of a chapter: whether a heading is that of a section numbered under it, "3.1" of the third. */
  sections?(heading: string): boolean;
}

/** How each step of such a place is told among the headings of a source, the widest first. */
export function headingsOf(place: PlaceKey): HeadingRead[] {
  return (place.match(new RegExp(STEP, 'g')) ?? []).flatMap((step): HeadingRead[] => {
    const m = RANK.exec(step);
    if (!m) return [];
    if (m[5]) {
      const no = m[5].replace(/\./g, '\\.');
      return [
        {
          is: test(`^\\s*(?:제|§|section|sec\\.)?\\s*${no}(?!\\d|\\.\\d)`),
          like: test('^\\s*(?:제|§|section|sec\\.)?\\s*\\d+(?:\\.\\d+)+'),
        },
      ];
    }
    const [rank, said] = m[2] ? [m[2], m[1]!] : [m[3]!, m[4]!];
    const names = PRINTED[rank]!.split('|');
    const [before, after] = [
      names.filter((n) => !/^[편부장절관조]$/.test(n)),
      names.filter((n) => /^[편부장절관조]$/.test(n)),
    ];
    const n = numeral(said);
    const numbers = n === undefined ? [said] : [String(n), roman(n)];
    const pattern = (numbered: string[]) =>
      [
        ...(before.length ? [`^\\s*(?:${before.join('|')})\\s*(?:${numbered.join('|')})(?![\\da-z]|\\.\\d)`] : []),
        ...(after.length ? [`^\\s*제?\\s*(?:${numbered.join('|')})\\s*(?:${after.join('|')})(?![\\d의])`] : []),
        // "Section 5" of a paper whose headings are "5 Results", "5. Results".
        ...(rank === 'Section' ? [`^\\s*(?:${numbered.join('|')})(?:\\.\\s*|\\s+)(?=\\p{L})`] : []),
      ].join('|');
    return [
      {
        is: test(pattern(numbers)),
        like: test(pattern(['\\d+', '[ivxlc]+'])),
        ...(n !== undefined && /^(?:장|Chapter)$/.test(rank) ? { sections: test(`^\\s*${n}\\.\\d{1,2}(?!\\d)`) } : {}),
      },
    ];
  });
}

const test = (pattern: string) => {
  const re = new RegExp(pattern, 'iu');
  return (heading: string) => re.test(heading);
};
