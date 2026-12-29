/**
 * The cover of a document: the lines of its first page as they are printed, and the choice of
 * the title shown for it.
 *
 * A file's first line is often not its title. Analyst reports open with page-header furniture
 * ("COMPANY", "Issue & News", "Korea | 모빌리티 | 2026.04.14"), a rating, a date or a summary
 * bullet, and the headline is somewhere below, printed larger. So the model that reads the
 * document (ingest/profile.ts) is shown the cover with how large each line is printed, and the
 * title it gives is kept only if the cover or the passages it cites hold it. Without a model, or
 * when its title is not found there, the most prominent line of the cover stands in.
 */
import type { Line } from '../parse/types.ts';
import { type DocumentHeader, ruleIssuer } from '../segment/segmenter.ts';
import { asPageTitle, normForHash, shownDots } from '../util/text.ts';

export interface CoverLine {
  text: string;
  page?: number;
  /** How many times larger than the body text it is printed (absent when about body size, or not said). */
  scale?: number;
  heading?: number;
}

/** How much of the start of a document counts as its cover. */
const COVER_PAGES = 2;
const COVER_LINES = 40;

/** The passages printed on the cover pages (the first few, when the file has no pages): where a subject's first printing is looked for. */
export const coverPassages = (segments: Array<{ text: string; page_start?: number | null }>): string[] =>
  segments
    .filter((s) => s.page_start == null || s.page_start <= COVER_PAGES)
    .slice(0, 6)
    .map((s) => s.text);

/**
 * The first lines of a document, tables and pictures left out, with how prominently each is printed. Past the
 * first forty, a line of the cover pages printed at least as large as any of them is kept too: a sidebar read
 * before the text (the analyst, the rating, the price) can fill the forty and leave the title below them.
 */
export function coverOf(lines: Line[]): CoverLine[] {
  const out: CoverLine[] = [];
  let largest = 0;
  for (const l of lines) {
    if (l.page !== undefined && l.page > COVER_PAGES) break;
    // A sheet's tab ("Quarterly", "Sheet1") names a part of the file; the file's own title is its metadata's (a hint).
    if (l.table || l.figure || l.part || !l.text.trim()) continue;
    const scale = l.scale && l.scale >= 1.2 ? l.scale : 0;
    if (out.length >= COVER_LINES && !(scale && scale >= largest)) continue;
    if (out.length < COVER_LINES) largest = Math.max(largest, scale);
    out.push({
      text: l.text.trim(),
      ...(l.page !== undefined ? { page: l.page } : {}),
      ...(scale ? { scale } : {}),
      ...(l.heading ? { heading: l.heading } : {}),
    });
  }
  return out;
}

/** Lines that are never a title by their form: a bullet, a bare number or date, a line without letters, a row of a table. */
const BULLET = /^[•◼■□▪▶►◆◇●○∙·\-–—*※]/;
const NO_WORDS = /^[\d\s.,/:;()'’\-–—%~]+$/;
const TABLE_ROW = /^\||\|.*\|.*\|/;

/** The longest line taken for a title; and the longest where the file itself marks the line as its top heading (a news headline runs past the first). */
const TITLE_MOST = 120;
const HEADLINE_MOST = 300;
/** How long a title on this line may be: longer where the file marks it as its top heading. */
const titleRoom = (l: { heading?: number }): number => (l.heading === 1 ? HEADLINE_MOST : TITLE_MOST);

export function titleShaped(text: string, most = TITLE_MOST): boolean {
  return shapedLikeTitle(text, most);
}

/** A number a title carries: "제2024-31호", "No. 12", "3판". */
const NUMBERED = /^(?:제?\s*[\d.\-–]+\s*(?:호|회|권|판|차|기|년|편)?|(?:no|vol|issue|rev|ver)\.?|v?\d[\d.]*)$/i;
/** How many words of a title may say what kind of a document it is and not which. */
const KIND_WORDS = 2;

/**
 * Whether a title says only what kind of a document this is, or its number ("사용설명서", "항만본부고시 제2024-31호",
 * "Minutes No. 3"): many could carry it, and nobody looking for the one about a harbour would know it by that.
 */
export function namesOnlyItsKind(title: string): boolean {
  const said = title
    .replace(/[()[\]「」『』〈〉《》,:]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NUMBERED.test(w));
  // "계선(mooring)" is told apart already by what stands in its brackets.
  return said.length <= KIND_WORDS && !/[)）]$/.test(title.trim());
}

/** A title too long to be shown as one, by the printed lines of the cover it begins with ("LUMENOR® tablets, for oral use …"). */
function withinRoom(title: string, cover: CoverLine[]): string {
  if (title.length <= TITLE_MOST) return title;
  const all = normForHash(title);
  let upTo = '';
  let best = '';
  for (const l of cover) {
    const line = l.text.replace(/\s+/g, ' ').trim();
    if (!normForHash(line) || !all.startsWith(normForHash(upTo + line))) continue;
    upTo = upTo ? `${upTo} ${line}` : line;
    if (upTo.length > TITLE_MOST) break;
    best = upTo;
  }
  return best || title;
}

function shapedLikeTitle(text: string, most: number): boolean {
  const t = text.trim();
  if (t.length < 2 || t.length > most) return false;
  if (BULLET.test(t) || NO_WORDS.test(t) || TABLE_ROW.test(t)) return false;
  return /\p{L}/u.test(t);
}

/**
 * The most prominent title-shaped line of the cover: the largest print, then a heading the file
 * marks, then the first. Undefined when nothing on the cover is printed larger than the body and
 * the file marks no heading: the first line of such a file is no better a title than any other.
 */
export function prominentLine(cover: CoverLine[]): string | undefined {
  let best: { text: string; weight: number; at: number } | undefined;
  cover.forEach((l, at) => {
    if (!titleShaped(l.text, titleRoom(l))) return;
    // A heading the file marks counts as printed a little larger, and a higher level more so.
    const weight = Math.max(l.scale ?? 1, l.heading ? 1.5 - l.heading * 0.05 : 1);
    if (weight <= 1) return;
    if (!best || weight > best.weight + 0.05) best = { text: l.text, weight, at };
  });
  return best?.text.replace(/\s+/g, ' ');
}

/** A name with the spaces next to Hangul taken out: "NF 증권" and "NF증권" are one name. */
export const nameKey = (name: string) =>
  name
    .trim()
    .replace(/\s+(?=[가-힣])|(?<=[가-힣])\s+/g, '')
    .replace(/\s+/g, ' ');

/**
 * A name as the source prints it. Where the source prints it both with and without a space next
 * to Hangul ("NF 증권" in a letter-spaced banner, "NF증권" in the text), the space is typesetting
 * and the name is the form without it. Otherwise the name as given.
 */
export function asPrinted(name: string, texts: string[]): string {
  const letters = [...name.replace(/\s+/g, '')];
  if (letters.length < 2) return name;
  const pattern = new RegExp(letters.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g');
  const key = nameKey(name);
  let best: string | undefined;
  for (const t of texts)
    for (const m of t.matchAll(pattern)) {
      const form = m[0].replace(/\s+/g, ' ');
      if (nameKey(form) === key && (!best || spaces(form) < spaces(best))) best = form;
    }
  return best && spaces(best) < spaces(name) ? best : name;
}
export const spaces = (s: string) => (s.match(/\s/g) ?? []).length;

/**
 * Who issued a source. A statute's title block says it, without the kind of rule glued to its
 * name ("인사팀 내부지침": 인사팀). Otherwise the profile's issuer, as the source prints it: an
 * issuer a profile under an older prompt left in the header (a banner's "SIR") gives way to it.
 */
export function chooseIssuer(
  header: DocumentHeader,
  profileIssuer: string | undefined,
  texts: string[],
): string | undefined {
  const read = profileIssuer ? asPrinted(profileIssuer, texts) : undefined;
  if (!header.rule_no && !header.origin) return read ?? header.issuer;
  const own =
    header.issuer && header.rule_type && header.origin
      ? ruleIssuer(header.issuer, header.rule_type, header.origin)
      : header.issuer;
  return own ?? read;
}

/**
 * Whether `value` is written in `texts`: the share of its letter pairs found there, compared with
 * spacing and punctuation taken out (util/text.ts, normForHash). A title that joins two printed
 * lines with a colon is found as long as both lines are.
 */
export function writtenIn(value: string, texts: string[], need = 0.8): boolean {
  const v = normForHash(value);
  if (!v) return false;
  const hay = normForHash(texts.join('\n'));
  if (v.length <= 2) return hay.includes(v);
  let found = 0;
  for (let i = 0; i < v.length - 1; i++) if (hay.includes(v.slice(i, i + 2))) found++;
  return found / (v.length - 1) >= need;
}

/** 'described': the model's description of a source that gives itself no title (a data file); never printed in it. */
/** 'case': the one case the source reports, under a heading any of its kind has (records/task.ts). */
export type TitleSource = 'header' | 'model' | 'cover' | 'described' | 'case' | 'hint' | 'filename';

export interface TitleCandidate {
  title: string;
  from: TitleSource;
}

export interface TitleChoice {
  title: string;
  from: TitleSource;
  /** The words as printed in the source the title was taken from, when it was taken from a line of it. */
  printed?: string;
  /** How sure the choice is: the model's confidence for its title, lower for what stood in for one. */
  confidence: number;
  /** Below TITLE_SURE: a person should look, and may pick one of the candidates. */
  uncertain: boolean;
  /** Other titles the source offers, for a person to pick from: prominent lines of the cover, the parser's guesses, the file name. */
  candidates: TitleCandidate[];
  /** The subject the cover prints apart from the headline, as printed, when it was put in front of it. */
  subject?: string;
}

/**
 * How often the lines of a cover are printed on the covers of other sources of the same issuer
 * (series-banners.ts): each line's words (normForHash) and the number of those covers it is on.
 */
export interface Recurrence {
  covers: number;
  lines: ReadonlyMap<string, number>;
}

/** Other covers of the issuer a line must be printed on to be the banner of a series, not the headline of one report. */
export const BANNER_COVERS = 2;

/**
 * The lines of a cover that are banners of the issuer's series ("COMPANY" "UPDATE", "SECTOR"):
 * printed on BANNER_COVERS or more of its other covers. Counted, never taken from a list of
 * words. A subject (`most`) must be on most of them as well: a company name recurs on every
 * report about that company, and is still the subject of each.
 */
export function bannerLines(r: Recurrence | undefined, most = false): Set<string> {
  return new Set(
    [...(r?.lines ?? [])].filter(([, n]) => n >= BANNER_COVERS && (!most || n * 2 > r!.covers)).map(([k]) => k),
  );
}

/** Whether a line, or a title made of lines ("COMPANY UPDATE"), is nothing but banners. */
export function isBanner(text: string, banners: ReadonlySet<string>): boolean {
  let rest = normForHash(text);
  if (!rest || !banners.size) return false;
  for (const b of [...banners].sort((x, y) => y.length - x.length)) if (b.length >= 2) rest = rest.split(b).join('');
  return rest.length < 2;
}

/** The lines of the cover a text is printed on: those holding it, and those it is made of when it runs over several. */
function printedAt(text: string, cover: CoverLine[]): number[] {
  const t = normForHash(text);
  if (!t) return [];
  return cover.flatMap((l, at) => {
    const k = normForHash(l.text);
    return k && (k.includes(t) || (k.length >= Math.max(3, t.length / 3) && t.includes(k))) ? [at] : [];
  });
}

const sizeAt = (cover: CoverLine[], at: number[]) => Math.max(1, ...at.map((i) => cover[i]?.scale ?? 1));

/**
 * The one subject the cover prints apart from the headline, as printed: a whole line of the
 * cover, or two when its code is set on the next, and not a banner. Its spelling is that of its
 * first printing among the passages of the cover pages: a front page read as a picture comes
 * first ("퀼론모빌리티 (900120)" there, "퀼론모빌리티 900120" in the text of the page after).
 */
function subjectOnCover(
  subject: string,
  cover: CoverLine[],
  coverText: string[],
  banners: ReadonlySet<string>,
): { text: string; at: number; scale: number } | undefined {
  const k = normForHash(subject);
  if (k.length < 2 || isBanner(subject, banners)) return undefined;
  const keys = cover.map((l) => normForHash(l.text));
  let at = keys.indexOf(k);
  let span = 1;
  if (at < 0) {
    at = keys.findIndex((x, i) => !!x && i + 1 < keys.length && x + keys[i + 1] === k);
    span = 2;
  }
  if (at < 0) return undefined;
  const lines = cover.slice(at, at + span);
  const first = coverText
    .flatMap((t) => t.split('\n'))
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .find((x) => normForHash(x) === k);
  return {
    text: first ?? lines.map((l) => l.text.replace(/\s+/g, ' ').trim()).join(' '),
    at: at + span - 1,
    scale: sizeAt(
      cover,
      lines.map((_, i) => at + i),
    ),
  };
}

/** How many lines under the subject its headline is looked for. */
const HEADLINE_WINDOW = 8;

/** The headline printed under the subject: the largest title-shaped line among the few after it that is no banner and not the subject again. */
function headlineUnder(
  cover: CoverLine[],
  at: number,
  banners: ReadonlySet<string>,
  subjectKey: string,
): CoverLine | undefined {
  let best: CoverLine | undefined;
  for (const l of cover.slice(at + 1, at + 1 + HEADLINE_WINDOW)) {
    if (!titleShaped(l.text) || isBanner(l.text, banners) || normForHash(l.text).includes(subjectKey)) continue;
    if (!best || (l.scale ?? 1) > (best.scale ?? 1)) best = l;
  }
  return best;
}

/**
 * The model's reading of a cover made into a title. The headline is the model's, unless it is a
 * banner of the issuer's series, or a label printed above the subject while a larger line is
 * printed under it: then the headline is the line under the subject. The subject goes in front
 * when the cover prints it as a line of its own, at least as large as the headline.
 */
function readTitle(
  o: { modelTitle: string; coverSubject?: string; cover: CoverLine[]; coverText: string[]; recurrence?: Recurrence },
  tidyTitle: (t: string) => string,
): { title: string; subject?: string } | undefined {
  const banners = bannerLines(o.recurrence);
  const read = tidyTitle(o.modelTitle);
  let headline: string | undefined = isBanner(read, banners) ? undefined : read;
  let subject = o.coverSubject
    ? subjectOnCover(tidyTitle(o.coverSubject), o.cover, o.coverText, bannerLines(o.recurrence, true))
    : undefined;
  const scaled = o.cover.some((l) => l.scale !== undefined);
  // A name printed smaller than the headline is a line of a table or of the stock's data, not what the cover is about.
  // Where the file marks its headings and gives no sizes, a line that is no heading is the smaller ("An Invention" under
  // the heading "The Time Machine").
  const smaller = (h: string) => {
    const on = printedAt(h, o.cover);
    if (!subject || !on.length) return false;
    if (scaled) return subject.scale < sizeAt(o.cover, on);
    return on.some((i) => o.cover[i]!.heading) && !o.cover[subject.at]!.heading;
  };
  if (headline && smaller(headline)) subject = undefined;
  if (subject) {
    const under = headlineUnder(o.cover, subject.at, banners, normForHash(subject.text));
    const at = headline ? printedAt(headline, o.cover) : [];
    const above = at.length > 0 && !at.some((i) => i > subject!.at);
    // The subject read again as the headline ("Robotics" for both) is no headline either.
    const again = !!headline && normForHash(headline) === normForHash(subject.text);
    // One that names the subject and says more of it is no label over it ("Lumenor 5 Product Brief" over "Lumenor 5").
    const ofIt = !!headline && !again && normForHash(headline).startsWith(normForHash(subject.text));
    if (under && (!headline || again || (above && !ofIt && (under.scale ?? 1) > sizeAt(o.cover, at))))
      headline = tidyTitle(under.text);
    if (headline && smaller(headline)) subject = undefined;
  }
  if (!headline) return undefined;
  if (!subject || normForHash(headline).includes(normForHash(subject.text))) return { title: headline };
  return { title: `${subject.text}: ${headline}`, subject: subject.text };
}

/** Below this a title is shown, but marked for a person to confirm. */
export const TITLE_SURE = 0.8;
/** How sure a title is by where it came from, when nothing better says. */
const SURENESS: Record<Exclude<TitleSource, 'model' | 'case'>, number> = {
  header: 1,
  cover: 0.5,
  described: 0.4,
  hint: 0.3,
  filename: 0.2,
};

/** Names a file has before anybody names it, or that say the same of every folder. */
const NO_NAME =
  /^(?:read ?me|minutes|meeting(?: notes| minutes)?|회의록?|보고서|report|index|home|main|untitled|overview|introduction|intro|contents|document|new (?:note|document)|notes?|draft|temp|test|제목 ?없음|무제|새 ?(?:노트|문서|메모)|메모|노트|개요|소개|목차)(?:[ (]*\d+\)?)?$/iu;

/**
 * What a note is called: in programs that keep notes as files the name of the file is the note's, and the note itself
 * begins with what it says ("How to link to notes …" in "Internal links.md"). Nothing for a file a program or a
 * programmer named ("api-v2_final", "README", "2026-12-30").
 */
export function noteName(filename: string): string | undefined {
  const name = filename
    .replace(/\.[^.]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const written = /\p{Ll}|[^\p{Script=Latin}\P{L}]/u.test(name) && !/[_/\\]|^[a-z\d.]+(?:-[a-z\d.]+)*$/.test(name);
  return written && !NO_NAME.test(name) && shapedLikeTitle(name, TITLE_MOST) ? name : undefined;
}
const MAX_CANDIDATES = 6;

/** The title-shaped lines of the cover, most prominent first. */
function prominentLines(cover: CoverLine[]): string[] {
  return cover
    .map((l, at) => ({
      text: l.text.replace(/\s+/g, ' '),
      weight: Math.max(l.scale ?? 1, l.heading ? 1.5 - l.heading * 0.05 : 1),
      at,
      room: titleRoom(l),
    }))
    .filter((l) => l.weight > 1 && titleShaped(l.text, l.room))
    .sort((a, b) => b.weight - a.weight || a.at - b.at)
    .map((l) => l.text);
}

/** The printed line a title was read from: the longest cover line the title holds, if any. */
function printedLine(title: string, cover: CoverLine[]): string | undefined {
  const t = normForHash(title);
  return cover
    .map((l) => l.text.replace(/\s+/g, ' ').trim())
    .filter((x) => normForHash(x).length >= 2 && t.includes(normForHash(x)))
    .sort((a, b) => b.length - a.length)[0];
}

/**
 * The title a document is shown under, with the others a person could pick instead.
 *
 *   1. A title block the statute grammar read (segment/segmenter.ts, readHeader: an issuing
 *      number, an enactment history): the document's own record of its name.
 *   2. The name of a file of notes, where the note gives none (noteName).
 *   3. The model's title, when the cover or the passages it cites hold it.
 *   4. The most prominent line of the cover.
 *   5. For a source with no title of its own, what the model says it holds: a data file's
 *      header row is no title, and its file name is often no better.
 *   6. What the parser guessed (file metadata, the first line), then the file name.
 */
export function chooseTitle(o: {
  statuteTitle?: string;
  modelTitle?: string;
  modelConfidence?: number;
  /** Whether the title tells somebody who sees only it what the document is about, by the model that read it. */
  titleTells?: boolean;
  coverSubject?: string;
  describedTitle?: string;
  supportingText: string[];
  cover: CoverLine[];
  /** The passages of the cover pages as read, pictures included: where a subject is first printed. */
  coverText?: string[];
  /** How often the cover's lines recur on the issuer's other covers: its series banners. */
  recurrence?: Recurrence;
  hints: string[];
  /** The names of the file's parts (its sheets' tabs): what the model may read as a heading, never the file's title. */
  parts?: string[];
  filename: string;
  /** It gives itself no title, whatever its lines look like (parse/types.ts). */
  untitled?: boolean | undefined;
  /** The file's name, where that is what it is called (noteName). */
  called?: string | undefined;
}): TitleChoice {
  const covered = [...o.cover.map((l) => l.text), ...o.supportingText];
  const tidyTitle = (t: string) => tidy(t, covered);
  const modelTitle = o.untitled ? undefined : o.modelTitle && withinRoom(barless(o.modelTitle), o.cover);
  const fromFile = o.filename.replace(/\.[^.]+$/, '');
  const banners = bannerLines(o.recurrence);
  const prominent = prominentLines(o.untitled ? [] : o.cover).filter((t) => !isBanner(t, banners));
  // A title that is the file's own top heading may be as long as a headline is, whoever read it there.
  const headlines = new Set(o.cover.filter((l) => l.heading === 1).map((l) => normForHash(l.text)));
  const titleShaped = (t: string) => shapedLikeTitle(t, headlines.has(normForHash(t)) ? HEADLINE_MOST : TITLE_MOST);
  // The one subject the cover prints apart from the headline goes in front of it, as printed:
  // "퀼론모빌리티 (900120): Micro-mobility 재편의 중심". Only what the cover prints (profile-check.ts).
  const ofParts = new Set((o.parts ?? []).map(normForHash));
  const read =
    !o.statuteTitle &&
    modelTitle &&
    titleShaped(modelTitle) &&
    !ofParts.has(normForHash(modelTitle)) &&
    writtenIn(modelTitle, covered)
      ? readTitle(
          {
            modelTitle,
            coverSubject: o.coverSubject,
            cover: o.cover,
            coverText: o.coverText ?? [],
            recurrence: o.recurrence,
          },
          tidyTitle,
        )
      : undefined;
  // "사용설명서" is what it is, and what it is of stands after it, in the model's words: "사용설명서(가람 세탁기 GR-100)".
  const tellsNothing = !!read && (o.titleTells === false || namesOnlyItsKind(read.title));
  if (read && o.describedTitle && tellsNothing && titleShaped(o.describedTitle)) {
    const of = tidyTitle(o.describedTitle);
    const [said, its] = [normForHash(read.title), normForHash(of)];
    // A subject the cover prints is kept unless what the model says holds it.
    if (!said.includes(its) && (!read.subject || its.includes(normForHash(read.subject)))) {
      const kind = read.subject ? tidyTitle(modelTitle!) : read.title;
      read.title = saidOf(kind, of);
      delete read.subject;
    }
  }
  let choice: Pick<TitleChoice, 'title' | 'from' | 'printed' | 'confidence' | 'subject'>;
  if (o.statuteTitle)
    choice = { title: o.statuteTitle, from: 'header', printed: o.statuteTitle, confidence: SURENESS.header };
  else if (o.called) choice = { title: o.called, from: 'filename', confidence: TITLE_SURE };
  else if (read)
    choice = {
      ...read,
      from: 'model',
      printed: printedLine(read.title, o.cover),
      confidence: o.modelConfidence ?? TITLE_SURE,
    };
  else if (prominent[0])
    choice = { title: tidyTitle(prominent[0]), from: 'cover', printed: prominent[0], confidence: SURENESS.cover };
  else if (o.describedTitle && titleShaped(o.describedTitle))
    choice = {
      title: withItsTime(asPageTitle(tidyTitle(o.describedTitle)), fromFile),
      from: 'described',
      confidence: SURENESS.described,
    };
  else {
    const hint = !o.untitled && o.hints.find((t) => titleShaped(t) && !ofParts.has(normForHash(t)));
    choice = hint
      ? { title: tidyTitle(hint), from: 'hint', printed: hint, confidence: SURENESS.hint }
      : { title: fromFile, from: 'filename', confidence: SURENESS.filename };
  }
  // A title read from a cover set in capitals is written as the file's own title writes the same words, where it does.
  if (choice.from === 'model' || choice.from === 'cover')
    choice = { ...choice, title: casedFrom(choice.title, o.hints) };
  const offered: TitleCandidate[] = [
    ...prominent.slice(0, 5).map((t) => ({ title: tidyTitle(t), from: 'cover' as const })),
    ...o.hints
      .filter((t) => titleShaped(t) && !ofParts.has(normForHash(t)))
      .map((t) => ({ title: tidyTitle(t), from: 'hint' as const })),
    { title: fromFile, from: 'filename' },
  ];
  const seen = new Set([normForHash(choice.title)]);
  const candidates = offered.filter((c) => {
    const k = normForHash(c.title);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { ...choice, uncertain: choice.confidence < TITLE_SURE, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

const BARS = /(?<=\S)\s*[|｜]\s*(?=\S)/;
/**
 * A web page's title, whose parts are set off by bars: what the page is called, and what it is under. What follows is
 * the site ("Opening hours | Garam Library | Services | Garam City"). A bar in a page's name would be taken for the end of a link's.
 */
const barless = (title: string): string => title.split(BARS).slice(0, 2).join(' – ');

/**
 * A title that does not tell what the document is about, with what it is of: "사용설명서(가람 세탁기 GR-100)", "User manual
 * (Garam GR-100)" where it only says what kind of a document it is, and else what it is of in front ("Garam Shipping, letter
 * to shareholders 2025: The harbour at night"), without the parts of the title that say it again.
 */
function saidOf(title: string, of: string): string {
  const its = normForHash(of);
  if (its.includes(normForHash(title))) return of;
  if (namesOnlyItsKind(title) && !/[()（）]/.test(of))
    return `${title}${/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(title) ? '' : ' '}(${of})`;
  const rest = title.split(' – ').filter((part) => !its.includes(normForHash(part)));
  return rest.length ? `${of}: ${rest.join(' – ')}` : of;
}

/** A word that says of when a file is: a year, a month, a quarter, a half. */
const TIME = /^(?:(?:19|20)\d{2}(?:년도?)?|\d{1,2}(?:월|분기|차)?|[상하]반기|[qh][1-4]|\d[qh])$/i;

/**
 * What the model says a file holds, under the file's own name where that says the same and of when: "매장별 월 매출" for
 * "매장별 월 매출 2025.xlsx" is every year's, and asked for 2025 the answer said that the source names no year. A word
 * that is no time ("최종", "v2") is no reason to take a file's name.
 */
export function withItsTime(described: string, file: string): string {
  const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const said = words(described);
  const rest = words(file).filter((w) => !said.includes(w));
  const all = words(file);
  return said.every((w) => all.includes(w)) && rest.length > 0 && rest.every((w) => TIME.test(w)) ? file : described;
}

/**
 * What names a part of a file and never the file: the tabs of its sheets, and a line that heads one sheet as the others
 * are headed, but for its numbers ("2025년 1월 구내식당 이용 현황", "2025년 2월 …"). A year's register, a sheet to each month,
 * was held under the name of January's.
 */
export function partNames(lines: ReadonlyArray<Pick<Line, 'text' | 'part' | 'page' | 'table'>>): string[] {
  const parts = lines.filter((l) => l.part).map((l) => l.text);
  if (parts.length < 2) return parts;
  const alike = new Map<string, Map<number | undefined, string>>();
  const begun = new Set<number | undefined>();
  for (const l of lines) {
    if (l.table) begun.add(l.page);
    // Over the sheet's table, as a title stands.
    if (l.part || begun.has(l.page) || !/\d/.test(l.text)) continue;
    const key = l.text.replace(/\d+/g, '#');
    const on = alike.get(key) ?? new Map<number | undefined, string>();
    if (!on.has(l.page)) on.set(l.page, l.text);
    alike.set(key, on);
  }
  for (const on of alike.values()) if (new Set(on.values()).size > 1) parts.push(...new Set(on.values()));
  return parts;
}

/**
 * A title set in capitals ("NIST PRIVACY FRAMEWORK: A TOOL FOR …", as a cover prints it), in the letter case of a title
 * the file gives itself with the same words ("NIST Privacy Framework: A Tool for …", its metadata): the words of the
 * one, as far as the capitals go, in the other's case. Left as it is when no such title is given: capitals are not
 * guessed into a case (an acronym is not a word). Pure.
 */
export function casedFrom(title: string, hints: readonly string[]): string {
  if (!/[A-Z]/.test(title) || /\p{Ll}/u.test(title)) return title;
  const words = (s: string) => [...s.matchAll(/[\p{L}\p{N}]+/gu)];
  const mine = words(title).map((m) => m[0].toLowerCase());
  if (mine.length < 2) return title;
  for (const hint of hints) {
    if (!/\p{Ll}/u.test(hint)) continue;
    const theirs = words(hint);
    if (theirs.length < mine.length || !mine.every((w, i) => theirs[i]![0].toLowerCase() === w)) continue;
    const last = theirs[mine.length - 1]!;
    // The hint's own spelling up to the last of the same words, with the punctuation the title closes on.
    const tail = title.slice(title.search(/[^\p{L}\p{N}\s]*$/u));
    return `${hint.slice(0, last.index + last[0].length)}${/^[)\]’”]+$/.test(tail) ? tail : ''}`.trim();
  }
  return title;
}

/** What an edition keeps of how its title was chosen (document_versions.meta.titles). */
export interface TitleRecord {
  chosen: string;
  from: TitleSource;
  printed?: string;
  confidence: number;
  uncertain: boolean;
  candidates: TitleCandidate[];
  subject?: string;
}

export const titleRecord = (c: TitleChoice): TitleRecord => ({
  chosen: c.title,
  from: c.from,
  ...(c.printed ? { printed: c.printed } : {}),
  confidence: c.confidence,
  uncertain: c.uncertain,
  candidates: c.candidates,
  ...(c.subject ? { subject: c.subject } : {}),
});

/** Brackets and quotes, opening to closing. A ’ with no ‘ open is an apostrophe ("Korea’s"), not a close. */
const OPENS: Record<string, string> = {
  '‘': '’',
  '“': '”',
  '(': ')',
  '[': ']',
  '{': '}',
  '「': '」',
  '『': '』',
  '《': '》',
  '〈': '〉',
};
const CLOSES = new Map(Object.entries(OPENS).map(([open, close]) => [close, open]));

/** The openings a text leaves unclosed, innermost last, and the closings it has without an opening. */
function pairs(t: string): { open: Array<{ ch: string; at: number }>; stray: number[] } {
  const open: Array<{ ch: string; at: number }> = [];
  const stray: number[] = [];
  [...t].forEach((ch, at) => {
    if (OPENS[ch]) open.push({ ch, at });
    else if (CLOSES.has(ch)) {
      const i = open.map((o) => o.ch).lastIndexOf(CLOSES.get(ch)!);
      if (i >= 0) open.splice(i);
      else if (ch !== '’') stray.push(at);
    }
  });
  return { open, stray };
}

/** Every bracket and quote a text opens it closes, and it closes none it did not open. */
export function balanced(t: string): boolean {
  const p = pairs(t);
  return !p.open.length && !p.stray.length && (t.match(/"/g) ?? []).length % 2 === 0;
}

/**
 * A title as it is shown: spaces made single, quotes around the whole of it taken off
 * (「가람시 기록관리 규정」), and never a bracket or quote left open or closed alone. One left open
 * is closed when the printed text closes it there ("Fully ‘CHARGED" printed "Fully ‘CHARGED’"), and
 * otherwise taken out; a closing one with no opening is taken out at the end.
 */
export function tidy(title: string, printed: string[] = []): string {
  // A bracket holds its words close: "법률 ( 약칭: 군용기운용법 )", as a statute's page prints it, is "법률 (약칭: 군용기운용법)".
  let t = shownDots(title)
    .replace(/\s+/g, ' ')
    // The word over the list of contents, printed beside a title, is none of it ("항만 정보시스템 CONTENTS 사용자 설명서").
    .replace(/(?<=\S )CONTENTS(?= \S)|^CONTENTS(?= \S)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/([([（［])\s+/g, '$1')
    .replace(/\s+([)\]）］])/g, '$1')
    .trim();
  for (;;) {
    const [first, last] = [t[0] ?? '', t[t.length - 1] ?? ''];
    const wraps =
      t.length > 2 &&
      (('「『“‘《〈'.includes(first) && OPENS[first] === last) || ((first === '"' || first === "'") && first === last));
    if (!wraps || !balanced(t.slice(1, -1))) break;
    t = t.slice(1, -1).trim();
  }
  const text = printed.map((x) => shownDots(x).replace(/\s+/g, ' ')).join('\n');
  for (let p = pairs(t); p.open.length; p = pairs(t)) {
    const { ch, at } = p.open[p.open.length - 1]!;
    const chars = [...t];
    const rest = chars.slice(at).join('');
    if (text.includes(rest + OPENS[ch]) || text.includes(`${rest} ${OPENS[ch]}`)) t = `${t}${OPENS[ch]}`;
    else t = [...chars.slice(0, at), ...chars.slice(at + 1)].join('').replace(/\s+/g, ' ').trim();
  }
  for (
    let p = pairs(t), chars = [...t];
    p.stray.length && p.stray[p.stray.length - 1] === chars.length - 1;
    p = pairs(t), chars = [...t]
  )
    t = chars.slice(0, -1).join('').trim();
  if ((t.match(/"/g) ?? []).length % 2) t = t.replace(/^"|"$/, '').trim();
  return t.slice(0, 200);
}

/** Letters a longer title must add to an old one it holds for the change to be worth a rename. */
const ADDS_ENOUGH = 6;

/**
 * Whether a title a source already has should give way to one read from it. Yes when the two
 * have nothing to do with each other (the old one was a page header, a rating line), and when
 * the new one holds the old one and says clearly more ("퀼론모빌리티 (900120)" becoming
 * "퀼론모빌리티 (900120): 견인비 정점 통과, 다시 매수"). No when they are the same title worded a
 * little differently ("2026년 업무계획", "2026년 가람시 업무계획"), or the new one says less: a
 * rename moves the source's pages, and is not done for nothing.
 */
export function titleWorthReplacing(current: string, proposed: string): boolean {
  const a = normForHash(current);
  const b = normForHash(proposed);
  // The same words, once set in capitals and now in the case the file writes them in (casedFrom).
  if (a === b) return current !== proposed && !/\p{Ll}/u.test(current) && casedFrom(current, [proposed]) === proposed;
  if (!a || !b) return false;
  const oldInNew = writtenIn(current, [proposed]);
  const newInOld = writtenIn(proposed, [current]);
  if (!oldInNew && !newInOld) return true;
  return oldInNew && !newInOld && b.length - a.length >= ADDS_ENOUGH;
}
