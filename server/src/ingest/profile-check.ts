/**
 * What is kept of a model's reading of a document (ingest/profile.ts).
 *
 * The model is asked to leave out what it is unsure of and to name, for every value, the
 * passages it read it from. That is advice; this is the rule. A value is kept only when
 *
 *   - it has the shape asked for (a date is a real date, a language a language code);
 *   - it names passages the document has, and at least one;
 *   - the model's own confidence in it is at least MIN_CONFIDENCE;
 *   - and, for what is copied rather than described (a title, an issuer, a number, an author's
 *     name, a date, a quoted statement), the passages it names hold it.
 *
 * Whatever is taken out is listed with the reason, for whoever tunes the prompt. Nothing here
 * decides what a document is: that is the model's reading, only checked.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { yearsOfName } from '../util/months.ts';
import { normForHash } from '../util/text.ts';
import { notOurs, unreadable } from '../util/tongue.ts';
import { namesOnlyItsKind, writtenIn } from './cover.ts';

/** Below this the model says it is guessing, and a guess is not kept. */
export const MIN_CONFIDENCE = 0.6;

/** A value as stored: the passages are the edition's segment ordinals. */
export interface StoredField<T> {
  value: T;
  segments: number[];
  confidence: number;
}

export type Stance = 'rules' | 'facts' | 'opinions';
export type StatedRelation =
  'supersedes' | 'amends' | 'corrects' | 'retracts' | 'translates' | 'part_of_series' | 'refers_to';
export const STATED_RELATIONS: readonly StatedRelation[] = [
  'supersedes',
  'amends',
  'corrects',
  'retracts',
  'translates',
  'part_of_series',
  'refers_to',
];

export interface Scope {
  text: string;
  entities: string[];
}

export interface StoredProfile {
  kinds: Array<StoredField<string>>;
  /** `tells: false`: who sees only this title in a list does not know what the document is about ("Highlights"). */
  title?: StoredField<string> & { tells?: false };
  /**
   * The one subject the cover prints apart from the headline (a company with its code, a
   * product, an organisation), as printed there; shown in front of the headline. Never inferred:
   * kept only when a line of the cover holds it.
   */
  cover_subject?: StoredField<string>;
  /** For a source that gives itself no title, or one that does not tell what it is of: what it is, in the model's words. Never shown as printed. */
  described_title?: StoredField<string>;
  /** What a title in letters the wiki's readers do not read says in their language. The source is shown by it, with its own title after it (identity.ts). */
  title_gloss?: StoredField<string>;
  languages?: StoredField<string[]>;
  issuer?: StoredField<string>;
  authors?: StoredField<string[]>;
  applies_to?: StoredField<Scope>;
  excludes?: StoredField<Scope>;
  subjects?: StoredField<string[]>;
  /** The main things it is about, named in Latin letters by the model: only for finding sources in other languages on the same things. */
  subject_keys?: StoredField<string[]>;
  stance: Array<{ kind: Stance; whose: string | null; segments: number[]; confidence: number }>;
  dates: {
    issued?: StoredField<string>;
    effective?: StoredField<string>;
    as_of?: StoredField<string>;
    valid_until?: StoredField<string>;
    period_covered?: StoredField<{ from: string | null; to: string | null; text: string }>;
  };
  identifiers: {
    rule_number?: StoredField<string>;
    report_id?: StoredField<string>;
    edition?: StoredField<string>;
    series?: StoredField<{ name: string; number: string | null }>;
  };
  stated_relations: Array<{
    kind: StatedRelation;
    target: string;
    passage: string;
    segments: number[];
    confidence: number;
  }>;
  type_specific: Record<string, StoredField<string | number | boolean | string[]>>;
  /** Whose affairs it settles or records, where it holds for them alone; null where it speaks to anybody. Asked for once an agent writing for readers has to know (social/whose.ts). */
  whose?: string | null;
}

export interface Dropped {
  field: string;
  /** not_rules: a date a document takes effect, given for a document that lays down no rules. an_event: as-of-day.ts. its_text: run-on-title.ts. */
  reason: 'shape' | 'no_evidence' | 'unsure' | 'not_in_source' | 'not_rules' | 'an_event' | 'its_text';
}

export interface CheckInput {
  /** Every segment of the edition: what the numbers the model was shown stand for. Shown as ordinal + 1. */
  segments: Array<{ ordinal: number; text: string }>;
  /** Lines of the cover, which a title may also be read from. */
  cover: string[];
  /** What the file is called: a day may stand there alone ("KakaoTalk_20261201.txt"). */
  filename?: string;
}

// ───────────────────────── the reply's shape ─────────────────────────

const num = z.number().finite();
const refs = z.array(num).max(40);
/** One value with its confidence and passages: {"v": …, "c": 0.9, "s": [3]}. */
const field = <T extends z.ZodType>(v: T) => z.object({ v, c: num, s: refs });
const shortText = (max: number) => z.string().trim().min(1).max(max);
const scope = z.object({ text: shortText(300), entities: z.array(shortText(80)).max(12).default([]) });
const DAY = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

const shapes = {
  kind: z.object({ label: shortText(60), c: num, s: refs }),
  text: (max: number) => field(shortText(max)),
  list: (item: number, n: number) => field(z.array(shortText(item)).min(1).max(n)),
  scope: field(scope),
  stance: z.object({
    kind: z.enum(['rules', 'facts', 'opinions']),
    whose: z.string().trim().max(120).nullable().optional(),
    c: num,
    s: refs,
  }),
  date: field(z.string().trim().regex(DAY)),
  period: field(
    z.object({
      from: z.string().trim().regex(DAY).nullable().optional(),
      to: z.string().trim().regex(DAY).nullable().optional(),
      text: shortText(120),
    }),
  ),
  series: field(z.object({ name: shortText(120), number: z.union([z.string(), num]).nullable().optional() })),
  stated: z.object({
    kind: z.enum(STATED_RELATIONS as [StatedRelation, ...StatedRelation[]]),
    target: shortText(200),
    passage: shortText(400),
    c: num,
    s: refs,
  }),
  typed: field(z.union([z.string().trim().min(1).max(200), num, z.boolean(), z.array(shortText(120)).min(1).max(12)])),
};

/**
 * A rule's dates as its own title block and addenda give them (segment/effect.ts). The top of an issuing office's file
 * lists every amendment, and a model given it takes the first, the day the rule was made, for the day the present
 * text was issued or took effect: what the file says in so many words is put in its place, and a day of effect
 * from before this edition was issued, which only an earlier one can have had, is no date of it.
 */
export function datesOfRule(
  profile: StoredProfile,
  header: { rule_no?: string; issued_date?: string; effective_date?: string },
): StoredProfile {
  if (!header.rule_no || !header.issued_date) return profile;
  const { issued, effective } = profile.dates;
  const said = (value: string, was: StoredField<string> | undefined): StoredField<string> =>
    was?.value === value ? was : { value, segments: was?.segments ?? [], confidence: 1 };
  const dates = { ...profile.dates, issued: said(header.issued_date, issued) };
  if (header.effective_date) dates.effective = said(header.effective_date, effective);
  else if (effective && effective.value < header.issued_date.slice(0, effective.value.length)) delete dates.effective;
  return { ...profile, dates };
}

/** A real calendar date from 1900 to 2100, whole or as a year or a month. */
export function realDate(d: string): boolean {
  const m = DAY.exec(d);
  if (!m) return false;
  const y = Number(m[1]);
  if (y < 1900 || y > 2100) return false;
  if (!m[2]) return true;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return false;
  if (!m[3]) return true;
  const day = Number(m[3]);
  return day >= 1 && day <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/** The year of a date as a document may print it: in full, or as its last two digits ('26, 26.02.20, FY26). */
function yearPrinted(date: string, text: string): boolean {
  const y = date.slice(0, 4);
  if (text.includes(y)) return true;
  return new RegExp(`(?:^|[^0-9])${y.slice(2)}(?:[^0-9]|$)`).test(text);
}

// ───────────────────────── the check ─────────────────────────

/** Whether a line of the cover holds a name, spacing and punctuation aside. */
function onCover(name: string, cover: string[]): boolean {
  const n = normForHash(name);
  return n.length >= 2 && cover.some((l) => normForHash(l).includes(n));
}

/** How many things a text sets out one after the other. */
const itemsOf = (s: string) => s.split(/[,、·/]\s*/).length;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NAMED_MONTH = `(${MONTHS.join('|')})[a-z]*\\.?`;

/** The days a text names, each as its month and day. */
function daysIn(text: string): Array<[number, number]> {
  const month = (name: string) => MONTHS.indexOf(name.toLowerCase()) + 1;
  const all = (source: string) => [...text.matchAll(new RegExp(source, 'gi'))];
  return [
    ...all('\\d{4}\\s?[-./]\\s?(\\d{1,2})\\s?[-./]\\s?(\\d{1,2})(?!\\d)').map(
      (m) => [Number(m[1]), Number(m[2])] as [number, number],
    ),
    ...all('(\\d{1,2})\\s?[월月]\\s?(\\d{1,2})\\s?[일日]').map((m) => [Number(m[1]), Number(m[2])] as [number, number]),
    ...all(`\\b${NAMED_MONTH}\\s(\\d{1,2})\\b(?!:)`).map((m) => [month(m[1]!), Number(m[2])] as [number, number]),
    ...all(`\\b(\\d{1,2})\\s${NAMED_MONTH}\\b`).map((m) => [month(m[2]!), Number(m[1])] as [number, number]),
  ];
}

/** Whether a source prints a day of the year in any of the ways one is written. */
function dayPrinted(month: number, day: number, text: string): boolean {
  if (daysIn(text).some(([m, d]) => m === month && d === day)) return true;
  const [m, d] = [`0?${month}`, `0?${day}`];
  const two = (n: number) => String(n).padStart(2, '0');
  return new RegExp(
    `(?<!\\d)(?:${m}\\s?[-./]\\s?${d}|${d}\\s?[-./]\\s?${m})(?!\\d)|\\d{4}${two(month)}${two(day)}(?!\\d)`,
  ).test(text);
}

/**
 * A description of a source without what the model puts in it that is no part of a name: a day or a year the source does
 * not have (a chat log with nothing but the times of the day was one "of March 2026"), and the names of its columns
 * strung together ("contacts with names, organisations, posts, numbers and notes"). Undefined where nothing is left. Pure.
 */
export function plainlyDescribed(said: string, shown: readonly string[]): string | undefined {
  const text = shown.join('\n');
  // A year in two digits is one within a day ("12/1/26") or after a mark ("'26", "FY26"): "10:26" is none.
  const printed = (y: string) =>
    text.includes(y) ||
    new RegExp(`(?:\\d\\s?[./-]\\s?|['’]|FY)${y.slice(2)}(?![\\d:])|(?<![\\d:])${y.slice(2)}\\s?[./-]\\s?\\d`).test(
      text,
    );
  const parts = said
    .split(/,\s+/)
    .filter(
      (part) =>
        (part.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? []).every(printed) &&
        daysIn(part).every(([month, day]) => dayPrinted(month, day, text)),
    );
  const out = parts
    .join(', ')
    .replace(/\s*[(（]([^()（）]+)[)）]\s*$/, (whole, list: string) => (itemsOf(list) > 2 ? '' : whole))
    .replace(/\s+with\s+(.+)$/i, (whole, list: string, at: number) => (itemsOf(list) > 2 && at > 8 ? '' : whole))
    .trim();
  return /\p{L}/u.test(out) ? out : undefined;
}

/** The names in what may be several ("Mara Quill and Teo Lind", "서누리와 류도담"). */
const namesOf = (s: string): string[] => {
  const parts = s
    .split(/\s*[,&·、]\s*|\s+(?:and|및)\s+|(?<=\p{Script=Hangul})[와과]\s+/u)
    .filter((n) => n.trim().length > 1);
  return parts.length ? parts : [s];
};

const LATIN = /\p{Script=Latin}/gu;
/**
 * Whether a name is in letters the source is not written in: the wiki's own spelling of one the source has in others
 * ("Seo Nuri" for 서누리). Nobody made it up, and it cannot be looked for there.
 */
function spelledAnew(name: string, shown: string[]): boolean {
  const text = shown.join('\n');
  const latin = (s: string) => (s.match(LATIN)?.length ?? 0) / Math.max(1, s.match(/\p{L}/gu)?.length ?? 0);
  return Math.abs(latin(name) - latin(text)) > 0.8;
}

export function checkProfile(reply: unknown, input: CheckInput): { profile: StoredProfile; dropped: Dropped[] } {
  const dropped: Dropped[] = [];
  const known = new Map(input.segments.map((s) => [s.ordinal + 1, s]));
  const r = (reply && typeof reply === 'object' ? reply : {}) as Record<string, unknown>;

  /** The passages a value names that exist, as ordinals; empty when none. */
  const passages = (s: number[]): number[] =>
    [...new Set(s.filter((n) => Number.isInteger(n) && known.has(n)))].map((n) => n - 1).sort((a, b) => a - b);
  const textOf = (ordinals: number[]) => ordinals.map((o) => known.get(o + 1)!.text);

  /** Parse one value, and keep it if it has passages and confidence; `holds` is the source check. */
  function keep<S extends z.ZodType>(
    name: string,
    raw: unknown,
    shape: S,
    holds?: (v: z.infer<S>, texts: string[]) => boolean,
  ): (z.infer<S> & { segments: number[] }) | undefined {
    if (raw === undefined || raw === null) return undefined;
    const parsed = shape.safeParse(raw);
    if (!parsed.success) {
      dropped.push({ field: name, reason: 'shape' });
      return undefined;
    }
    const v = parsed.data as z.infer<S> & { s: number[]; c: number };
    const segments = passages(v.s);
    if (!segments.length) {
      dropped.push({ field: name, reason: 'no_evidence' });
      return undefined;
    }
    if (!(v.c >= MIN_CONFIDENCE)) {
      dropped.push({ field: name, reason: 'unsure' });
      return undefined;
    }
    if (holds && !holds(v, textOf(segments))) {
      dropped.push({ field: name, reason: 'not_in_source' });
      return undefined;
    }
    return { ...v, segments };
  }
  const asField = <T>(k: { v: T; c: number; segments: number[] } | undefined): StoredField<T> | undefined =>
    k ? { value: k.v, segments: k.segments, confidence: round(k.c) } : undefined;

  const copied = (v: { v: string }, texts: string[]) => writtenIn(v.v, texts);
  const dated = (v: { v: string }, texts: string[]) => realDate(v.v) && yearPrinted(v.v, texts.join('\n'));

  // Whose statements they are, by name. A name no passage has is the model's own: it called the staff of a roster that
  // names no company those of one it made up, and the page did after it. Nor is a sentence of its own kept that has it.
  const shown = [...input.segments.map((s) => s.text), ...input.cover];
  const madeUp = list(r.stance)
    .map((s) => shapes.stance.safeParse(s).data?.whose ?? '')
    .filter(
      (w) => normForHash(w).length > 1 && !namesOf(w).every((n) => writtenIn(n, shown)) && !spelledAnew(w, shown),
    );
  const ofNobody = (said: string) => !madeUp.some((w) => normForHash(said).includes(normForHash(w)));

  // Nor one the instructions gave as an example: "Orders of the Garam parts shop" was said of a shop nobody had named.
  const ofNoExample = (said: string) =>
    !prompts.profile.examples.some((w) => normForHash(said).includes(normForHash(w)) && !writtenIn(w, shown));

  const profile: StoredProfile = {
    kinds: [],
    stance: [],
    dates: {},
    identifiers: {},
    stated_relations: [],
    type_specific: {},
  };

  for (const [i, k] of list(r.kinds).slice(0, 4).entries()) {
    const kept = keep(`kinds.${i}`, k, shapes.kind);
    if (kept)
      profile.kinds.push({
        value: kept.label.toLowerCase().replace(/\s+/g, ' '),
        segments: kept.segments,
        confidence: round(kept.c),
      });
  }
  profile.kinds.sort((a, b) => b.confidence - a.confidence);

  // A title is read off the cover as often as off a passage.
  profile.title = asField(
    keep('title', r.title, shapes.text(200), (v, texts) => writtenIn(v.v, [...texts, ...input.cover])),
  );
  if (profile.title && (r.title as { tells?: unknown }).tells === false) profile.title.tells = false;
  // The subject goes in front of the headline only as the cover prints it: never from the passages, never a guess.
  if (profile.title)
    profile.cover_subject = asField(
      keep('cover_subject', r.cover_subject, shapes.text(80), (v) => onCover(v.v, input.cover)),
    );
  // A description is the model's own words, so it is not looked for in the source; it stands only where no title does.
  // A title that does not tell which document this is stands with what the model says it is of (cover.ts, chooseTitle).
  // Nor is a title that no line of the source holds lost where there is no description: it is one ("GDP by country").
  const described = (raw: unknown) => {
    const kept = asField(keep('described_title', raw, shapes.text(120), (v) => ofNobody(v.v) && ofNoExample(v.v)));
    const value = kept && plainlyDescribed(kept.value, input.filename ? [...shown, input.filename] : shown);
    if (kept && !value) dropped.push({ field: 'described_title', reason: 'not_in_source' });
    return value ? { ...kept!, value } : undefined;
  };
  if (!profile.title || profile.title.tells === false || namesOnlyItsKind(profile.title.value)) {
    const said = described(r.described_title);
    const instead = profile.title ? undefined : described(r.title);
    // Of two, the one that does not go on to what the source has of each thing it lists.
    profile.described_title = said && instead && itemsOf(said.value) > 3 ? instead : (said ?? instead);
  }
  // A name in the wiki's language and letters for one that is not: "Akashi Kaikyo Bridge" for 明石海峡大橋.
  const own = profile.title?.value ?? input.filename?.replace(/\.[^.]+$/, '') ?? '';
  if (unreadable(own))
    profile.title_gloss = asField(
      keep(
        'title_gloss',
        r.title_gloss,
        shapes.text(120),
        (v) => ofNobody(v.v) && ofNoExample(v.v) && !unreadable(v.v) && !notOurs(v.v) && !v.v.includes('/'),
      ),
    );
  if (profile.title_gloss) profile.title_gloss.value = yearsOfName(profile.title_gloss.value, own);
  const languages = keep('languages', r.languages, shapes.list(8, 6), (v) =>
    v.v.every((l) => /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(l)),
  );
  profile.languages = asField(languages);
  profile.issuer = asField(keep('issuer', r.issuer, shapes.text(160), copied));
  // Each name must be printed in the passages given for it: a name a model completes is not a name.
  const authors = keep('authors', r.authors, shapes.list(120, 20));
  if (authors) {
    const texts = textOf(authors.segments).join('\n');
    const printed = authors.v.filter((a) => writtenIn(a, [texts], 1));
    if (printed.length < authors.v.length) dropped.push({ field: 'authors', reason: 'not_in_source' });
    if (printed.length) profile.authors = { value: printed, segments: authors.segments, confidence: round(authors.c) };
  }
  for (const name of ['applies_to', 'excludes'] as const) {
    const s = keep(name, r[name], shapes.scope, (v) => ofNobody(v.v.text));
    if (!s) continue;
    // What a scope names must be in the passages; the sentence about it is the model's own words.
    const texts = textOf(s.segments).join('\n');
    const entities = s.v.entities.filter((e) => writtenIn(e, [texts], 0.9));
    if (entities.length < s.v.entities.length) dropped.push({ field: `${name}.entities`, reason: 'not_in_source' });
    profile[name] = { value: { text: s.v.text, entities }, segments: s.segments, confidence: round(s.c) };
  }
  profile.subjects = asField(keep('subjects', r.subjects, shapes.list(60, 8)));
  // The model's own spelling of names, not a copy: kept in Latin letters only, and never shown as the source's words.
  profile.subject_keys = asField(
    keep('subject_keys', r.subject_keys, shapes.list(60, 6), (v) =>
      v.v.every((k) => /^[\p{Script=Latin}\d\s.,&'()-]+$/u.test(k)),
    ),
  );
  for (const [i, s] of list(r.stance).slice(0, 4).entries()) {
    const kept = keep(`stance.${i}`, s, shapes.stance);
    if (kept)
      profile.stance.push({
        kind: kept.kind,
        whose: (ofNobody(kept.whose ?? '') && kept.whose?.trim()) || null,
        segments: kept.segments,
        confidence: round(kept.c),
      });
  }

  const dates = (r.dates && typeof r.dates === 'object' ? r.dates : {}) as Record<string, unknown>;
  for (const name of ['issued', 'effective', 'as_of', 'valid_until'] as const) {
    profile.dates[name] = asField(keep(`dates.${name}`, dates[name], shapes.date, dated));
  }
  // A date a document takes effect belongs to a document that lays down rules. A newsletter or a
  // note that reports when a regulation takes effect gives that regulation's date, not its own.
  if (profile.dates.effective && !profile.stance.some((s) => s.kind === 'rules')) {
    dropped.push({ field: 'dates.effective', reason: 'not_rules' });
    delete profile.dates.effective;
  }
  const period = keep('dates.period_covered', dates.period_covered, shapes.period, (v) =>
    [v.v.from, v.v.to].every((d) => !d || realDate(d)),
  );
  if (period)
    profile.dates.period_covered = {
      value: { from: period.v.from ?? null, to: period.v.to ?? null, text: period.v.text },
      segments: period.segments,
      confidence: round(period.c),
    };

  const ids = (r.identifiers && typeof r.identifiers === 'object' ? r.identifiers : {}) as Record<string, unknown>;
  for (const name of ['rule_number', 'report_id', 'edition'] as const) {
    profile.identifiers[name] = asField(keep(`identifiers.${name}`, ids[name], shapes.text(120), copied));
  }
  const series = keep('identifiers.series', ids.series, shapes.series, (v, texts) => writtenIn(v.v.name, texts));
  if (series)
    profile.identifiers.series = {
      value: {
        name: series.v.name,
        number: series.v.number === null || series.v.number === undefined ? null : String(series.v.number),
      },
      segments: series.segments,
      confidence: round(series.c),
    };

  // A stated relation is a statement of the document: the passage quoted must be in it.
  for (const [i, s] of list(r.stated_relations).slice(0, 12).entries()) {
    const kept = keep(`stated_relations.${i}`, s, shapes.stated, (v, texts) => writtenIn(v.passage, texts, 0.85));
    if (kept)
      profile.stated_relations.push({
        kind: kept.kind,
        target: kept.target,
        passage: kept.passage,
        segments: kept.segments,
        confidence: round(kept.c),
      });
  }

  const typed = (
    r.type_specific && typeof r.type_specific === 'object' && !Array.isArray(r.type_specific) ? r.type_specific : {}
  ) as Record<string, unknown>;
  for (const [key, raw] of Object.entries(typed).slice(0, 20)) {
    const name = key
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);
    if (!name) continue;
    const kept = keep(`type_specific.${name}`, raw, shapes.typed);
    if (kept) profile.type_specific[name] = { value: kept.v, segments: kept.segments, confidence: round(kept.c) };
  }

  return { profile: withoutEmpty(profile), dropped };
}

const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const round = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 100) / 100;

/** Keys whose value was not kept are left out, not set to undefined: the stored JSON holds only what is known. */
function withoutEmpty(p: StoredProfile): StoredProfile {
  const clean = <T extends object>(o: T): T =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  return clean({ ...p, dates: clean(p.dates), identifiers: clean(p.identifiers) });
}

/** The normalised terms a profile is found by when looking for related documents: issuer, series, entities, subjects. */
export function profileTerms(p: StoredProfile): string[] {
  const out = new Set<string>();
  const add = (t: string | undefined | null) => {
    const n = normForHash(t ?? '');
    if (n.length >= 2 && n.length <= 60) out.add(n);
  };
  add(p.issuer?.value);
  add(p.identifiers.series?.value.name);
  for (const e of p.applies_to?.value.entities ?? []) add(e);
  for (const s of p.subjects?.value ?? []) add(s);
  for (const k of p.subject_keys?.value ?? []) add(k);
  return [...out].sort();
}
