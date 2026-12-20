/**
 * How a cited passage is named to a reader: in the source panel, the card shown while a citation
 * is hovered, a figure's source line, a quoted block and a source's own text.
 *
 * A reader finds a passage as a source, then a part of it, then a place: "가람시 정보공개 규정 ·
 * 제20조(회신) (12쪽)", "퀼론모빌리티 사업 현황 · 매출액 (슬라이드 3)". The part is the label the
 * segmenter gave it where the source has structure that is a real name ("제14조(임무)", a slide's
 * title, a heading printed in a report). Where it has none, older passages were named by their
 * place in the cutting ("본문 7", "Part 7"), by their place alone ("슬라이드 3"), or by a line that
 * only looked like a heading ("12.4 9.8 15.1"): words for the machine, not the reader. Those are
 * not shown; the place is, which the reader can find, or plainly "근거 구간" when even that is
 * unknown. The place is said in the file's own unit: pages, or slides.
 */
import type { Translate } from './i18n';
import { withinItem } from './item-names';

/** A label the cutting made up: "본문 7", "Part 7". */
const INTERNAL = /^(?:본문|part)\s*\d+$/i;
/** Only figures, signs and separators: a row of a table read as a heading. */
const NUMBERS = /^[\d\s.,%+\-−–—()[\]·|/:;~*#'"]+$/;
/** A place and nothing else: "슬라이드 3", "Slide 3", "3쪽", "p. 3". */
const BARE_PLACE = /^(?:(?:슬라이드|slide|페이지|page|pp?\.)\s*\d+(?:\s*[–-]\s*\d+)?|\d+(?:\s*[–-]\s*\d+)?\s*쪽)$/i;
/** A picture named after a label that is no name: "본문 9의 그림 2", "슬라이드 5의 그림", "Figure 2 in Part 9". */
const FIGURE_OF_KO = /^(.+?)의\s*(그림(?:\s*\d+)?)$/;
const FIGURE_OF_EN = /^(figure(?:\s*\d+)?)\s+in\s+(.+)$/i;
/**
 * The place the segmenter writes after a heading the file prints ("가치는 식지 않았다 (3–5쪽)",
 * "Earnings outlook (pp. 10–11)"), or before a slide's first heading ("슬라이드 4 · Ⅰ. 서론"):
 * the place is said apart, in the file's unit.
 */
const PLACE_AFTER =
  /\s*\((?:\d+(?:\s*[–-]\s*\d+)?\s*쪽|pp?\.\s*\d+(?:\s*[–-]\s*\d+)?)\)(?=(?:의\s*그림(?:\s*\d+)?)?$)/i;
const PLACE_BEFORE = /^(?:슬라이드|slide)\s*\d+\s*·\s*/i;

/** Whether a label (or a heading in a passage's path) says something to a reader. */
export function meaningful(label: string | null | undefined): boolean {
  const s = (label ?? '').trim();
  return s.length > 0 && !INTERNAL.test(s) && !NUMBERS.test(s) && !BARE_PLACE.test(s);
}

/** A label without the place the segmenter wrote into it. */
export const withoutPlace = (label: string): string => label.replace(PLACE_AFTER, '').replace(PLACE_BEFORE, '').trim();

/** Which piece a passage is where its part of the file ran long and was cut in two or more: "(1/2)", after the place. */
const PIECE = /\s*\(\d+\/\d+\)$/;

/** Letters and figures alone, in one case: what is compared to tell a label that only names the source. */
const lettersOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Whether a label only says what the source is called: its title, printed over the pages of a passage that no heading
 * of its own opens ("The NIST Cybersecurity Framework (CSF) 2.0 (pp. 1–3)"). Said beside the source, it says it twice.
 */
function namesTheSource(label: string, source: string | undefined): boolean {
  if (!source) return false;
  const l = lettersOf(label);
  const s = lettersOf(source);
  return l.length > 0 && (l === s || (l.length >= 12 && s.startsWith(l)));
}

/** The page or pages a passage is on, as the interface says pages: "18쪽", "18–19쪽", "p. 18", "pp. 18–19". */
export function pagesText(t: Translate, page: number | null | undefined, end?: number | null): string {
  if (!page) return '';
  return end && end !== page ? t('passage.pages', { from: page, to: end }) : t('passage.page', { n: page });
}

/** What the places of a file are: its pages, its slides or its sheets. */
export type PlaceUnit = 'page' | 'slide' | 'sheet' | null;

/** The unit of a file's places, as its format says. */
export function unitOfFormat(format: string | null | undefined): PlaceUnit {
  const f = (format ?? '').toLowerCase();
  if (/^(pdf|hwp|hwpx|image|tiff?)$/.test(f)) return 'page';
  if (/^(pptx?|odp|key)$/.test(f)) return 'slide';
  if (/^(xlsx?|ods)$/.test(f)) return 'sheet';
  return null;
}

export interface Named {
  label: string;
  page: number | null;
  page_end?: number | null;
  media?: unknown;
  /** The headings above the passage, outermost first. */
  path?: string[] | null;
}

/** Where a passage is, in its file's unit: "3–5쪽", "슬라이드 2". A sheet is named by the label already. */
export function placeText(t: Translate, unit: PlaceUnit, s: Pick<Named, 'page' | 'page_end'>): string {
  if (!s.page || unit === 'sheet') return '';
  if (unit === 'slide')
    return s.page_end && s.page_end > s.page
      ? t('passage.slides', { from: s.page, to: s.page_end })
      : t('passage.slide', { n: s.page });
  return pagesText(t, s.page, s.page_end);
}

/**
 * A name as it is shown: "․" (a dot leader on the baseline) and "ㆍ"/"ᆞ" (the letter araea), which
 * Korean documents type for a middle dot, as "·". "설치․운영" reads on screen as "설치.운영". As the
 * server shows names (server/src/util/text.ts, shownDots); a passage's own text is quoted as printed.
 */
export const shownDots = (name: string): string => name.replace(/[․ㆍᆞ]/g, '·');

/**
 * A heading as it is read, not as it was spaced out to fill a line: "제 1 장 총 칙" is "제1장 총칙",
 * "목 적" is "목적". Only a division's number and a name of single letters at the start are closed
 * up; "및 그 밖의 사항" has words of one letter and stays as it is.
 */
export function closedUp(name: string): string {
  const numbered = name.replace(/제\s*(\d+)\s*([편장절관조항])(?=\s|$|\()/g, '제$1$2');
  return numbered.replace(
    /(^|(?:^|\s)제\d+[편장절관]\s+)((?:[가-힣] ){1,5}[가-힣])(?=$|\s+[^가-힣\s])/u,
    (_, lead: string, letters: string) => lead + letters.replace(/ /g, ''),
  );
}

/**
 * A passage for a reader, in two parts: what it is (its heading; '' when it has none worth saying)
 * and where it is (its place in the file's unit; '' when the file has none). A picture keeps its
 * number ("그림 2") when what it is named after says nothing. `source`, the title of the source it
 * is from: a heading that only repeats it is no name. The piece of a long part ("(1/2)") follows the
 * name it is a piece of, and the place is said once.
 */
export function passageParts(
  t: Translate,
  s: Named,
  unit: PlaceUnit = 'page',
  source?: string,
): { name: string; place: string } {
  const whole = s.label.trim();
  const piece = PIECE.exec(whole)?.[0].trim() ?? '';
  const label = closedUp(shownDots(withoutPlace(whole.replace(PIECE, ''))))
    .replace(/\s*[:：]$/, '')
    .trim();
  const place = placeText(t, unit, s);
  if (s.media || FIGURE_OF_KO.test(label) || FIGURE_OF_EN.test(label)) {
    const ko = FIGURE_OF_KO.exec(label);
    const en = FIGURE_OF_EN.exec(label);
    const of = ko?.[1] ?? en?.[2];
    const figure = ko?.[2] ?? en?.[1];
    if (of !== undefined && figure && !meaningful(of)) return { name: figure, place };
  }
  if (!meaningful(label) || namesTheSource(label, source)) return { name: '', place };
  const named = withinItem(label, meaningfulPath(s.path));
  return { name: piece ? `${named} ${piece}` : named, place };
}

/** A passage as one line: "매출액 (슬라이드 3)", "제20조(회신) (12쪽)", "3–5쪽", "근거 구간". */
export function passageName(t: Translate, s: Named, unit: PlaceUnit = 'page', source?: string): string {
  const { name, place } = passageParts(t, s, unit, source);
  if (name && place) return `${name} (${place})`;
  return name || place || t('passage.unnamed');
}

/** A passage with its source, as a reader looks it up: "퀼론모빌리티 사업 현황 · 매출액 (슬라이드 3)". */
export const sourcedName = (t: Translate, source: string, s: Named, unit: PlaceUnit = 'page'): string =>
  `${shownDots(source)} · ${passageName(t, s, unit, source)}`;

/** The headings above a passage that mean something, outermost first. */
export const meaningfulPath = (path: string[] | null | undefined): string[] =>
  (path ?? []).filter(meaningful).map((p) => closedUp(shownDots(p)));
