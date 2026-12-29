import { activeLocale, type Key, type Locale, type Translate, tNow } from './i18n';

/** Same normal form the server uses for titles and names. */
export function normName(s: string): string {
  return s
    .replace(/[\u318d\u119e\u00b7\u2027\uff65\u2024\u30fb\u2219\u2022\u22c5]/g, '') // middle dots; must match the server's normName
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_]+/g, '')
    .replace(/[“”"'‘’`「」『』《》〈〉<>()[\]{}.,:;!?·ㆍ・\-–—~]/g, '');
}

/*
 * Dates, times and numbers follow the interface language, one form each (CONTRIBUTING.md,
 * "Words and formats"): Korean keeps the compact numeric date (2026.12.07, 2026.12.07 20:45),
 * English writes day, short month, year (7 Dec 2026, 7 Dec 2026 20:45). Within a day a time
 * is said relatively ("26분 전"); the <Time> component (components/ui.tsx) always carries the
 * absolute one as well, in its title and its datetime attribute.
 */
const formatters = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat | Intl.RelativeTimeFormat>();
function cached<T extends Intl.DateTimeFormat | Intl.NumberFormat | Intl.RelativeTimeFormat>(
  name: string,
  make: (locale: Locale) => T,
): T {
  const locale = activeLocale();
  const key = `${locale}:${name}`;
  let f = formatters.get(key) as T | undefined;
  if (!f) {
    f = make(locale);
    formatters.set(key, f);
  }
  return f;
}
const pad = (n: number) => String(n).padStart(2, '0');
/** English dates are written day first (7 Dec 2026) whatever the reader's region. */
const enDate = (utc: boolean) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(utc ? { timeZone: 'UTC' } : {}),
  });

/** A calendar date. Accepts a date-only string or a full timestamp; a date-only string is not shifted by the time zone. */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  if (iso.length > 10) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    if (activeLocale() === 'ko') return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
    return cached('date.local', () => enDate(false)).format(d);
  }
  if (activeLocale() === 'ko') return iso.replace(/-/g, '.');
  const [y, m, d] = iso.split('-').map(Number);
  // A month or a year is all some sources give: written as given, never with a day added.
  if (y && m && !d)
    return cached(
      'month',
      () => new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
    ).format(Date.UTC(y, m - 1, 1));
  if (!y || !m || !d) return iso;
  return cached('date', () => enDate(true)).format(Date.UTC(y, m - 1, d));
}

/** A date with the time of day, 24-hour. */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${fmtDate(iso.length > 10 ? iso : d.toISOString())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The time of day, 24-hour, for lists already grouped by day. */
export function fmtTime(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A whole day spelled out, for headings that group a list by day: 2026년 12월 7일 (월) / Monday, 7 December 2026. */
export function fmtDay(d: Date): string {
  if (activeLocale() === 'ko') {
    const wd = cached('weekday', (l) => new Intl.DateTimeFormat(l, { weekday: 'short' })).format(d);
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${wd})`;
  }
  return cached(
    'day',
    () => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  ).format(d);
}

/** The day it is where the reader is, as an address and a source have it: 2026-12-07. */
export const localDay = (d = new Date()): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const plusDays = (day: string, n: number): string =>
  new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

const long = (name: string, options: Intl.DateTimeFormatOptions) =>
  cached(name, (l) => new Intl.DateTimeFormat(l === 'ko' ? 'ko' : 'en-GB', { ...options, timeZone: 'UTC' }));
/** A month spelled out, for headings: 2027년 1월 / January 2027. */
export const fmtMonth = (day: string): string =>
  long('month.long', { month: 'long', year: 'numeric' }).format(Date.parse(`${day.slice(0, 7)}-01`));
/** A day of a year that is told beside it: 1월 20일 / 20 January. */
export const fmtMonthDay = (day: string): string =>
  long('monthday', { month: 'long', day: 'numeric' }).format(Date.parse(day));
/** Days from one to another, of a year that is told beside them: 1월 18일~22일 / 18–22 January. */
export const fmtDays = (from: string, to: string): string =>
  long('monthday', { month: 'long', day: 'numeric' }).formatRange(Date.parse(from), Date.parse(to));
/** A day soon to come, with its weekday, and its year where it is a season off or more: 1월 5일 (화) / Tue 5 January. */
const NEAR_DAYS = 90;
export const fmtNear = (day: string, today: string): string =>
  Date.parse(day) - Date.parse(today) < NEAR_DAYS * 86_400_000
    ? long('monthday.week', { month: 'long', day: 'numeric', weekday: 'short' }).format(Date.parse(day))
    : long('day.week', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }).format(Date.parse(day));
export const fmtWeekday = (day: string): string => long('weekday.of', { weekday: 'short' }).format(Date.parse(day));

/** Within a day, how long ago ("26분 전", "3 hours ago"); past that, the date. */
export function relTime(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return tNow()('time.justNow');
  const rel = cached('relative', (l) => new Intl.RelativeTimeFormat(l, { numeric: 'always' }));
  if (s < 3600) return rel.format(-Math.floor(s / 60), 'minute');
  if (s < 86400) return rel.format(-Math.floor(s / 3600), 'hour');
  return fmtDate(iso);
}

/** A number with the separators of the interface language (1,234). */
export const fmtNum = (n: number, digits?: number): string =>
  digits === undefined
    ? cached('number', (l) => new Intl.NumberFormat(l)).format(n)
    : cached(
        `number.${digits}`,
        (l) => new Intl.NumberFormat(l, { minimumFractionDigits: digits, maximumFractionDigits: digits }),
      ).format(n);

/** A length of time in words: "3년", "2 weeks". */
export const fmtSpan = (n: number, unit: 'week' | 'month' | 'year'): string =>
  cached(`span.${unit}`, (l) => new Intl.NumberFormat(l, { style: 'unit', unit, unitDisplay: 'long' })).format(n);

/** A signed change in size: +1,067 / −954 / 0 (a true minus sign, so the column lines up). */
export const fmtDelta = (n: number): string => (n > 0 ? `+${fmtNum(n)}` : n < 0 ? `\u2212${fmtNum(-n)}` : '0');

export function fmtBytes(n: number | string): string {
  const v = Number(n);
  if (v < 1024) return `${fmtNum(v)} B`;
  if (v < 1024 * 1024) return `${fmtNum(Math.round(v / 1024))} KB`;
  return `${fmtNum(v / 1024 / 1024, 1)} MB`;
}

const KIND_KEY: Record<string, Key> = {
  doc: 'kind.doc',
  section: 'kind.section',
  concept: 'kind.concept',
  changes: 'kind.changes',
  synthesis: 'kind.synthesis',
  post: 'kind.post',
  thread: 'kind.thread',
  source: 'kind.source',
};
/** What kind of page this is, in words. Empty for a kind this build does not know. */
export function kindLabel(t: Translate, kind: string): string {
  const key = KIND_KEY[kind];
  return key ? t(key) : '';
}

const PAGE_KIND_KEY: Record<string, Key> = {
  outlook_over_time: 'pageKind.outlook_over_time',
  comparison: 'pageKind.comparison',
  concept_across_sources: 'pageKind.concept_across_sources',
  change_history: 'pageKind.change_history',
  findings_across_studies: 'pageKind.findings_across_studies',
  briefing: 'pageKind.briefing',
  explainer: 'pageKind.explainer',
  roundup: 'pageKind.roundup',
};
const FORM_KEY: Record<string, Key> = {
  explainer: 'blog.form.explainer',
  howto: 'blog.form.howto',
  checklist: 'blog.form.checklist',
  case: 'blog.form.case',
  compare: 'blog.form.compare',
  faq: 'blog.form.faq',
  background: 'blog.form.background',
};
/** The form of a post of the blog (a how-to, a checklist …), in words. Empty for a form this build does not know. */
export function formLabel(t: Translate, form: string | null | undefined): string {
  const key = form ? FORM_KEY[form] : undefined;
  return key ? t(key) : '';
}

/** The kind of a page across sources, in words. Empty for a kind the editors named themselves: the page's kind label says enough. */
export function pageKindLabel(t: Translate, pageKind: string | null | undefined): string {
  const key = pageKind ? PAGE_KIND_KEY[pageKind] : undefined;
  return key ? t(key) : '';
}

/** The name of a kind of pipeline task (`task.<kind>`). A kind this build does not know is shown as the server names it. */
export function taskLabel(t: Translate, kind: string): string {
  const key = `task.${kind}` as Key;
  const name = t(key);
  return name === key ? kind : name;
}

/** Stable id for a heading, shared by the table of contents and the rendered heading. */
export function slug(text: string): string {
  return (
    'h-' +
    text
      .replace(/\[@[a-z0-9_]+\]/g, '')
      .replace(/[*_`]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
  );
}

export const stripMarkup = (s: string) =>
  s
    .replace(/^\s*(?:(?:[-*+]|\d{1,2}[.)])\s+)?\{\{삭제:[a-z0-9_]+\}\}\s*\n?/gm, '')
    .replace(/\{\{(?:개정|신설|삭제):[a-z0-9_]+\}\}/g, '')
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{원문:[^}]+\}\}/g, '')
    // A computed value keeps its number; the formula behind it is shown only beside it in the page.
    .replace(/\{\{계산:[^}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1');

/**
 * The kinds of source (server ingest/kinds.ts), as `documents.doc_type` holds them, with the key
 * of each one's name. A kind outside the vocabulary (a model's own word) is shown as it is named.
 */
export const DOC_TYPES: Record<string, Key> = Object.fromEntries(
  [
    'regulation',
    'law',
    'guideline',
    'directive',
    'analyst report',
    'research paper',
    'report',
    'plan',
    'slide deck',
    'minutes',
    'manual',
    'training material',
    'contract',
    'notice',
    'form',
    'letter',
    'memo',
    'data table',
    'press release',
    'policy',
    'standard',
    'specification',
    'court decision',
    'license',
    'article',
    'encyclopedia article',
    'book',
    'thesis',
    'white paper',
    'case study',
    'brochure',
    'datasheet',
    'software documentation',
    'prescribing information',
    'recipe',
    'syllabus',
    'faq',
    'email',
    'transcript',
    'agenda',
    'proposal',
    'resume',
    'survey',
    'financial statement',
    'invoice',
    'receipt',
    'patent',
    'news article',
    'blog post',
    'photo',
    'screenshot',
    'diagram',
    'poster',
    'document',
    'other',
  ].map((k) => [k, `sources.kind.${k.replace(/ /g, '_')}` as Key]),
);
