/**
 * How the screens of sources (the list, a source, the upload page) name what the server tells
 * them: kinds, dates and what they are, processing states, passage flags, losses, relations,
 * and where a passage is. One place, so the three screens never say one thing two ways.
 */
import type {
  ContentDate,
  DocumentView,
  Extraction,
  PassageFlag,
  ProcessingState,
  RelationKind,
  SourceRelation,
  Version,
} from '../../api';
import type { Tone } from '../../components/ui';
import type { Key, Translate } from '../../i18n';
import { closedUp, unitOfFormat, withoutPlace } from '../../passage';
import { DOC_TYPES, fmtDate } from '../../util';

/**
 * A source's kind in the reader's words. One outside the vocabulary is shown as it was named, in
 * English; in another language, by the word its name ends in (server ingest/kinds.ts, kindLabel).
 */
export function kindName(t: Translate, kind: string | null | undefined): string {
  if (!kind) return '';
  const named = kind
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, ' ');
  for (let rest = named; rest; rest = rest.split(' ').slice(1).join(' ')) {
    const key = DOC_TYPES[rest];
    if (key) return t(key);
    if (t.locale === 'en') break;
  }
  return kind;
}

/** "2026.03.03 · 발행일": the content date with which date it is. */
export function contentDateText(
  t: Translate,
  d: ContentDate | null | undefined,
): { date: string; basis: string } | null {
  if (!d) return null;
  return { date: fmtDate(d.date) || d.date, basis: t(`date.basis.${d.basis}` as Key) };
}

/** A state's word and the colour it is said in. */
export const STATE_TONE: Record<ProcessingState, Tone | ''> = {
  queued: '',
  extracting: 'accent',
  ocr_in_progress: 'accent',
  ok: 'ok',
  partial: 'warn',
  encrypted: 'del',
  unsupported: 'del',
  failed: 'del',
};
export const stateName = (t: Translate, s: ProcessingState) => t(`state.${s}` as Key);
/** Still on its way: the server has not finished reading it. */
export const inFlight = (s: ProcessingState | undefined | null) =>
  s === 'queued' || s === 'extracting' || s === 'ocr_in_progress';
/** Something a person should look at. */
export const troubled = (s: ProcessingState | undefined | null) =>
  s === 'partial' || s === 'encrypted' || s === 'unsupported' || s === 'failed';

/** Flags in the order they are shown: what makes numbers untrustworthy first, the informational one last. */
export const FLAGS: PassageFlag[] = [
  'table_flattened',
  'table_broken',
  'value_missing',
  'ocr_low_quality',
  'order_uncertain',
  'figure_unread',
  'from_picture',
  'from_recording',
];
/** A flag that says the passage may be wrong, rather than only how it was read. */
export const isProblem = (f: PassageFlag) => f !== 'from_picture' && f !== 'from_recording';
export const flagName = (t: Translate, f: PassageFlag) => t(`flag.${f}` as Key);
export const flagWhy = (t: Translate, f: PassageFlag) => t(`flag.${f}.why` as Key);

/** What a format is called where the name of the file is not at hand: a recording by what it is, any other by its letters. */
export const formatName = (t: Translate, format: string | null | undefined): string =>
  format === 'audio' || format === 'video' || format === 'image'
    ? t(`doc.format.${format}`)
    : (format ?? '').toUpperCase();

/** What the kind of a file is called: its format, or for a kind that holds several (a recording, a picture) its name's ending. */
export function fileKind(v: { format: string; filename: string }): string {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(v.filename)?.[1];
  return (['audio', 'video', 'image'].includes(v.format) && ext ? ext : v.format).toUpperCase();
}

const LOSS_KEYS = new Set([
  'pages_scanned',
  'pages_unread',
  'pages_not_read',
  'pages_garbled',
  'pages_low_quality',
  'pages_order_uncertain',
  'little_text',
  'text_only',
  'seconds_unheard',
  'transcription_missing',
  'recording_too_large',
  'tables_lost',
  'figures_unread',
  'figures_lost',
  'slides_image_only',
  'slides_with_pictures_only',
  'slides_not_drawn',
  'rows_omitted',
  'columns_omitted',
  'sheets_skipped',
  'sheets_hidden',
  'formulas_uncomputed',
  'parts_skipped',
  'bytes_skipped',
  'remote_skipped',
  'furniture_removed',
  'pages_without_layout',
  'passages_flagged',
  'scans_unread',
  'password',
  'drm',
  'converter_missing',
  'conversion_failed',
  'conversion_timeout',
  'conversion_too_large',
  'timeout',
  'memory',
  'too_large',
  'no_text',
  'damaged',
  'error',
]);
/** A loss or a reason in words. A count of passages flagged one way is named by its flag; an unknown word is shown as it is. */
export function lossName(t: Translate, key: string): string {
  if (LOSS_KEYS.has(key)) return t(`doc.loss.${key}` as Key);
  const flag = key.replace(/^passages_/, '') as PassageFlag;
  if (key.startsWith('passages_') && FLAGS.includes(flag)) return flagName(t, flag);
  return key.replace(/_/g, ' ');
}
/** Counts that are bookkeeping, not losses. */
export const NOT_LOSSES = new Set(['pages', 'segments', 'tokens', 'tables_by_layout']);

/** "Duplicate of X", "Corrected by X": what the other source is to this one, with a link where `<a>` is. */
export function relationKey(r: Pick<SourceRelation, 'kind' | 'side'>): Key {
  if (r.kind === 'duplicate' || r.kind === 'same_subject') return `rel.${r.kind}` as Key;
  return `rel.${r.kind}.${r.side === 'to' ? 'to' : 'from'}` as Key;
}
export const RELATION_KINDS: RelationKind[] = [
  'duplicate',
  'revision_of',
  'series_next',
  'same_subject',
  'corrects',
  'retracts',
  'supersedes',
  'translation_of',
];
export const DIRECTED = new Set<RelationKind>([
  'revision_of',
  'series_next',
  'corrects',
  'retracts',
  'supersedes',
  'translation_of',
]);
/** The rule that settled a relation, in words; null for one this build does not know (the decider's own sentence is then not shown). */
export function ruleName(t: Translate, rule: string | null): string | null {
  if (!rule) return null;
  const key = (rule.startsWith('stated:') ? 'relrule.stated' : `relrule.${rule}`) as Key;
  const said = t(key);
  return said === key ? null : said;
}

// ───────── where a passage is ─────────

export type Unit = 'page' | 'slide' | 'sheet' | null;

/** What a version is cut into, as its reading recorded it, or as its format says. */
export function unitOf(v: Pick<Version, 'format' | 'extraction'> | undefined): Unit {
  if (!v) return null;
  return v.extraction?.unit ?? unitOfFormat(v.format);
}

type Seg = DocumentView['segments'][number];

/** The part of a label the segmenter adds to a piece of a long passage ("(2/3)"). */
const PIECE = /\s*\(\d+\/\d+\)$/;
/**
 * Names the segmenter makes up when a file has no structure ("본문 1", and for a picture in it
 * "본문 1의 그림 2"): never a heading a reader can use.
 */
const MADE_UP = /^(?:본문|부분|구간|body|part|section|passage)\s*\d+(?:\s*의)?(?:\s*(?:그림|표|figure|table)\s*\d*)?$/i;
const PLACE = /^(?:슬라이드|slide|페이지|page|p\.)\s*\d+$|^\d+\s*쪽$/i;
/** A row a table left behind: two numbers first ("3.50 3.22 Bull-Scenario"), or an amount with cents ("3.00 Total"). */
/** Marks a layout puts around a heading ("■ Compliance Notice ■"): decoration, not part of its name. */
const FRAME = /^[\s■□▪▫◆◇◈●○◎◉▶▷►▸★☆※•·∎–—=_*]+|[\s■□▪▫◆◇◈●○◎◉◀◁◄◂★☆※•·∎\-–—=_*]+$/gu;
const NUMBER_ROW = /^[-+]?\d[\d.,%]*\s+[-+]?\d[\d.,%]*(?:\s|$)|^\d+\.\d{2}\s/;

/**
 * A label as a heading, or '' when it is not one: a name the segmenter made up, a line of
 * numbers a table left behind ("0.0 -10 0.0"), or the bare place ("슬라이드 3") the passage's
 * location says anyway.
 */
export function headingText(label: string): string {
  // The place the segmenter wrote into a label ("(3–5쪽)", "슬라이드 4 · ") is said apart, where the passage is listed.
  const l = closedUp(withoutPlace(label.replace(PIECE, '')).replace(FRAME, '').trim());
  if (!l || MADE_UP.test(l) || PLACE.test(l) || NUMBER_ROW.test(l)) return '';
  // Fewer than two letters: a number row or a stray mark, not a name.
  if ((l.match(/\p{L}/gu) ?? []).length < 2) return '';
  return l;
}

/** A passage's label as a heading (headingText); a figure's without the "그림:" it is filed under. */
export function headingOf(s: Pick<Seg, 'label' | 'media'>): string {
  if (!s.media) return headingText(s.label);
  const l = s.label
    .replace(PIECE, '')
    .trim()
    .replace(/^(?:그림|figure)\s*[:：]\s*/i, '')
    .replace(/[:：]\s*$/, '');
  // "X의 그림 3": a picture named after the passage it sits in; a name only when X is one.
  const within = /^(.+?)\s*의\s*그림\s*\d*$|^(?:figure\s*\d*\s+(?:in|of)\s+)(.+)$/i.exec(l);
  if (within) return headingText(within[1] ?? within[2] ?? '') ? l : '';
  return headingText(l);
}

/** "12쪽 · 인쇄 10쪽", "슬라이드 4", the sheet's name: where a passage is, said so it can be checked in the original. */
export function placeOf(t: Translate, unit: Unit, s: Pick<Seg, 'page' | 'page_end' | 'page_label' | 'path'>): string {
  if (!s.page || !unit) return '';
  if (unit === 'sheet') return s.path[0] ?? t('doc.loc.sheet', { n: s.page });
  if (unit === 'slide')
    return s.page_end && s.page_end > s.page
      ? t('doc.loc.slides', { from: s.page, to: s.page_end })
      : t('doc.loc.slide', { n: s.page });
  const at =
    s.page_end && s.page_end > s.page
      ? t('doc.loc.pages', { from: s.page, to: s.page_end })
      : t('doc.loc.page', { n: s.page });
  return s.page_label && s.page_label !== String(s.page)
    ? `${at} · ${t('doc.loc.printed', { label: s.page_label })}`
    : at;
}

/** The place a group of passages is listed under: the unit it starts in, without the span. */
export function groupOf(t: Translate, unit: Unit, s: Pick<Seg, 'page' | 'page_label' | 'path'>): string {
  return placeOf(t, unit, { ...s, page_end: null });
}

/** A list of places as short as it stays readable: "3, 4, 9–12". */
export function placesList(ns: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length; ) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j]! + 1) j++;
    out.push(j - i >= 2 ? `${ns[i]}–${ns[j]}` : ns.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}

/** The table blocks of a passage's text, each its "| a | b |" lines. */
export function tablesIn(text: string): string[] {
  const out: string[] = [];
  let block: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('| ')) block.push(line);
    else if (block.length) {
      out.push(block.join('\n'));
      block = [];
    }
  }
  if (block.length) out.push(block.join('\n'));
  return out.filter((b) => b.split('\n').length >= 2);
}

/** The extraction status said in a sentence. */
export const extractionSentence = (t: Translate, e: Extraction | null | undefined) =>
  t(e ? (`extraction.${e.status}` as Key) : 'extraction.unknown');
