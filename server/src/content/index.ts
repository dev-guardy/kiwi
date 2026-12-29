/**
 * The content language: the one pages are written in (CONTENT_LANG).
 *
 * Two languages meet in this server. What it says to a person in an answer (an error, a
 * label) follows that person's request and lives in i18n/. What it writes into the wiki
 * (a page, a change note, the label of a passage, a warning kept with a file) is read by
 * everyone later, so it follows the deployment and lives here, together with what models
 * are told, since they write those pages.
 *
 * Changing CONTENT_LANG changes what is written from then on. What is already stored stays
 * as it was written, and is read back whichever language wrote it: every recogniser below
 * knows the marks of all packs.
 */
import { config } from '../config.ts';
import { en } from './en.ts';
import { type Content, ko } from './ko.ts';

export type { Content };

export const PACKS: Record<typeof config.contentLang, Content> = { en, ko };

export const content: Content = PACKS[config.contentLang];
export const { words, prompts } = content;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The content languages, that of this wiki first. */
export const LANGUAGES = [config.contentLang, ...Object.keys(PACKS).filter((l) => l !== config.contentLang)];
const told = [content, ...Object.values(PACKS).filter((p) => p !== content)].map((p) => p.prompts.people.told);
type Told = (typeof told)[number];
const ofAll = (pick: (t: Told) => readonly string[]): string[] => [...new Set(told.flatMap(pick))];
/**
 * What people say as they ask for somebody or for a day, in all of the languages: a wiki whose pages are in English is
 * given Korean files as well, and is asked about them in Korean.
 */
export const asked = {
  fields: ofAll((t) => t.fields),
  inCharge: ofAll((t) => t.inCharge),
  lines: ofAll((t) => t.lines),
  head: ofAll((t) => t.asksHead),
  when: ofAll((t) => t.asksWhen),
  due: ofAll((t) => t.asksDue),
  lightVerbs: ofAll((t) => t.lightVerbs),
  lightWords: ofAll((t) => t.lightWords),
  level: (grade: string) => Object.values(PACKS).flatMap((p) => p.prompts.people.level(grade)),
  spans: {
    quarter: (n: number) => ofAll((t) => t.spans.quarter(n)),
    next: (weekday: string) => ofAll((t) => t.spans.next(weekday)),
    half: [0, 1].map((h) => ofAll((t) => t.spans.half[h] ?? [])),
    parts: [0, 1, 2].map((p) => ofAll((t) => t.spans.parts[p] ?? [])),
  },
};

/** A pattern for one entry as any pack words it. */
const either = (pick: (pack: Content) => string): string =>
  Object.values(PACKS)
    .map((pack) => escaped(pick(pack)))
    .join('|');

/** The heading of the sources quoted under a page: written by the pipeline, rebuilt on every pass. */
const QUOTE_HEADING = new RegExp(
  `^##\\s+(?:${either((p) => p.words.heading.quoted)}|${either((p) => p.words.heading.related)})\\s*$`,
);
export const isQuoteHeading = (line: string): boolean => QUOTE_HEADING.test(line);

/**
 * A line the pipeline writes under a section of a summary page, leading to the pages that hold
 * its detail (compile/detail.ts): the label, a colon, then links only. Rebuilt on every pass,
 * left out of what is searched.
 */
const DETAIL_LINE = new RegExp(
  `^\\s*(?:${either((p) => p.words.more)})\\s*[:：]\\s*\\[\\[[^\\]]+\\]\\](?:\\s*·\\s*\\[\\[[^\\]]+\\]\\])*\\s*$`,
);
export const isDetailLine = (line: string): boolean => DETAIL_LINE.test(line);

/** The verbatim-source token with a source number, as a model or a person writes it: {{원문:S3}}, {{source: 3}}. */
export const LOCAL_EMBED = new RegExp(
  // A model may name what it meant after the number ({{원문:S1 제2조 4.}}): the number is what is kept.
  `\\{\\{(?:${either((p) => p.words.embed)})\\s*[:：]\\s*S?(\\d+)(?:[\\s,·:–-][^{}]*)?\\s*\\}\\}`,
  'gi',
);
/** The verbatim-source token naming no source this writing can show: dropped, never shown as written. */
export const STRAY_EMBED = new RegExp(
  `\\{\\{(?:${either((p) => p.words.embed)})\\s*[:：](?!\\s*seg_[a-z0-9_]+\\s*\\}\\})[^{}]*\\}\\}`,
  'gi',
);
/** A computed value's formula as a model writes it, after the number: {{계산:1,824-1,639}}, {{calc: 1,824-1,639}} (compile/numbers.ts). */
export const LOCAL_CALC = new RegExp(`\\{\\{(?:${either((p) => p.words.calc)})\\s*[:：]\\s*([^{}]*?)\\s*\\}\\}`, 'gi');
/** The same token naming a passage by its id: what the pipeline stores, and what a person may not type. */
export const RAW_EMBED = new RegExp(`\\{\\{(?:${either((p) => p.words.embed)})\\s*[:：]\\s*[a-z_]`, 'i');

const LEAD_LABEL = either((p) => p.prompts.verify.lead);
/** What code tells the verifier after a line (verify.numbersNotFound and its like), which a reply may copy with the line. */
const CHECK_NOTE = /\s*\((?:코드 대조|code check):(?:[^()]|\([^()]*\))*\)/g;
const LABELLED = new RegExp(`^([-*+]\\s+)?(?:L\\d+\\s*(?:\\((?:${LEAD_LABEL})\\))?\\s*[:：]\\s*)+`, 'i');
const LEAD_ONLY = new RegExp(`^\\((?:${LEAD_LABEL})\\)\\s*[:：]?\\s*`, 'i');

/**
 * A line as a model returned it, without the label it was shown under: lines are presented
 * as "L3: …" and the lead as "L0 (요약): …", and models echo that, some behind the mark of a list ("- L3: …").
 */
export const unlabel = (text: string): string =>
  text.replace(CHECK_NOTE, '').trim().replace(LABELLED, '$1').replace(LEAD_ONLY, '');

/** "없음", "none", "-": what a model writes for a list that has nothing. */
const NOTHING = new RegExp(`^(?:${either((p) => p.words.none)}|-)$`, 'i');
export const isNothing = (item: string): boolean => NOTHING.test(item.trim());

/** A slide that has no title is headed by its place ("슬라이드 4", "Slide 4"): a place, not a name. */
/**
 * A passage's label without the place the segmenter added to a heading the file prints ("The outlook (3–4쪽)"
 * → "The outlook"), where the label was worded that way in any pack; the label itself otherwise. `from` and
 * `to` are the pages the passage is on.
 */
export function withoutPlace(label: string, from: number | null, to: number | null): string {
  if (from === null) return label;
  for (const pack of Object.values(PACKS)) {
    const tail = pack.words.segment.under('', pack.words.segment.pages(from, to ?? from));
    if (label.length > tail.length && label.endsWith(tail)) return label.slice(0, -tail.length);
  }
  return label;
}

export const isSlidePlace = (title: string): boolean =>
  Object.values(PACKS).some((p) => title.trim().replace(/\d+$/, '0') === p.words.deck.slide(0));

/** A line of speaker notes, as the deck parsers write one. */
export const isSpeakerNote = (line: string): boolean =>
  Object.values(PACKS).some((p) => line.startsWith(p.words.deck.notes));

/** "[그림: …]", "[Figure: …]": where a transcribed page has a picture. Models also write it as a Markdown image. */
const TRANSCRIPT_FIGURE = new RegExp(
  `^!?\\[\\s*(?:${either((p) => p.prompts.vision.page.figure)}|Picture|Image)\\s*[:：]\\s*(.+?)\\s*\\](?:\\(.*\\))?$`,
  'i',
);
export const transcriptFigure = (line: string): string | undefined => TRANSCRIPT_FIGURE.exec(line)?.[1];
