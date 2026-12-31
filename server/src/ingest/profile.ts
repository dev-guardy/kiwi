/**
 * A document's profile: what a model read an edition to be, kept per edition.
 *
 * Documents differ in kind and in structure, so nothing here is a fixed list of types. The model
 * reads the edition once (the cover, the outline of every passage, and passages from the
 * opening, the end and spread between: profile-reading.ts) and says what it is: one or more
 * kinds in its own words, the title it gives itself, who issued and wrote it, whom or what it
 * applies to or is about and what it excludes, whose statements it holds (rules, reported facts,
 * opinions and forecasts), its dates, its identifiers, what it says of other documents, and
 * attributes only its kind has. Every value names the passages it was read from; what has none,
 * what the model was unsure of and what the passages do not hold is dropped (profile-check.ts).
 * An edition whose inputs did not change is not read again.
 *
 * The rest of the system asks the profile: the title a new document is shown under (cover.ts),
 * whether two files are editions of one document or related documents (relate.ts), the dates a
 * page is as of (timeline.ts), and one line describing a source to the models that write pages
 * (profileLine).
 */
import { config } from '../config.ts';
import { prompts, words } from '../content/index.ts';
import { sql, type Tx } from '../db.ts';
import { chat, extractJson, modelFor, stageOf } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { isTallyText } from '../tables/tally.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { notOurs, unreadable } from '../util/tongue.ts';
import { asOfAnEvent } from './as-of-day.ts';
import type { CoverLine } from './cover.ts';
import {
  checkProfile,
  type Dropped,
  datesOfRule,
  profileTerms,
  type Scope,
  type Stance,
  type StatedRelation,
  type StoredField,
  type StoredProfile,
} from './profile-check.ts';
import { nameOf, type ProfileSegment, readingOf } from './profile-reading.ts';
import { calledInstead, runsOn } from './run-on-title.ts';
import { titleWithItsNames } from './title-name.ts';

export type { ProfileSegment, StoredProfile };

/** Raise when the instructions or the reading change in a way that should read editions again. */
export const PROFILE_PROMPT = 'profile-4';
const PURPOSE = 'ingest.profile';
const REPLY_TOKENS = 3000;

// ───────────────────────── the profile as the rest of the system reads it ─────────────────────────

/** One value with the segments (ids) it was read from and the model's confidence. */
export interface ProfileField<T> {
  value: T;
  segments: string[];
  confidence: number;
}

export interface DocumentProfile {
  document_id: string;
  version_id: string;
  /** Free labels, most likely first ("regulation", "analyst report", "slide deck", or the model's own). Empty: undetermined. */
  kinds: string[];
  kind_fields: Array<ProfileField<string>>;
  title?: ProfileField<string>;
  /** The one subject the cover prints apart from the headline, as printed (profile-check.ts). */
  cover_subject?: ProfileField<string>;
  /** What a source with no title of its own holds, in the model's words. */
  described_title?: ProfileField<string>;
  /** What a title the wiki's readers cannot read says in their language. */
  title_gloss?: ProfileField<string>;
  languages?: ProfileField<string[]>;
  issuer?: ProfileField<string>;
  authors?: ProfileField<string[]>;
  applies_to?: ProfileField<Scope>;
  excludes?: ProfileField<Scope>;
  subjects?: ProfileField<string[]>;
  subject_keys?: ProfileField<string[]>;
  stance: Array<{ kind: Stance; whose: string | null; segments: string[]; confidence: number }>;
  dates: {
    issued?: ProfileField<string>;
    effective?: ProfileField<string>;
    as_of?: ProfileField<string>;
    valid_until?: ProfileField<string>;
    period_covered?: ProfileField<{ from: string | null; to: string | null; text: string }>;
  };
  identifiers: {
    rule_number?: ProfileField<string>;
    report_id?: ProfileField<string>;
    edition?: ProfileField<string>;
    series?: ProfileField<{ name: string; number: string | null }>;
  };
  stated_relations: Array<{
    kind: StatedRelation;
    target: string;
    passage: string;
    segments: string[];
    confidence: number;
  }>;
  type_specific: Record<string, ProfileField<string | number | boolean | string[]>>;
  model: string;
  prompt_version: string;
  created_at: string;
}

interface ProfileRow {
  version_id: string;
  document_id: string;
  profile: StoredProfile;
  model: string | null;
  prompt_version: string;
  created_at: Date;
}

/** The stored profile with its passage ordinals turned into the segment ids of the edition. */
async function withSegmentIds(rows: ProfileRow[]): Promise<DocumentProfile[]> {
  if (!rows.length) return [];
  const ids = await sql<{ version_id: string; ordinal: number; segment_id: string }[]>`
    select version_id, ordinal, segment_id from version_segments where version_id = any(${rows.map((r) => r.version_id)})`;
  const byVersion = new Map<string, Map<number, string>>();
  for (const r of ids) {
    let m = byVersion.get(r.version_id);
    if (!m) {
      m = new Map();
      byVersion.set(r.version_id, m);
    }
    m.set(r.ordinal, r.segment_id);
  }
  return rows.map((r) => {
    const at = byVersion.get(r.version_id) ?? new Map<number, string>();
    const seg = (ordinals: number[]) => ordinals.flatMap((o) => (at.has(o) ? [at.get(o)!] : []));
    const f = <T>(x: StoredField<T> | undefined): ProfileField<T> | undefined =>
      x ? { value: x.value, segments: seg(x.segments), confidence: x.confidence } : undefined;
    const p = r.profile;
    const kinds = (p.kinds ?? []).map((k) => f(k)!);
    return {
      document_id: r.document_id,
      version_id: r.version_id,
      kinds: kinds.map((k) => k.value),
      kind_fields: kinds,
      title: f(p.title),
      cover_subject: f(p.cover_subject),
      described_title: f(p.described_title),
      title_gloss: f(p.title_gloss),
      languages: f(p.languages),
      issuer: f(p.issuer),
      authors: f(p.authors),
      applies_to: f(p.applies_to),
      excludes: f(p.excludes),
      subjects: f(p.subjects),
      subject_keys: f(p.subject_keys),
      stance: (p.stance ?? []).map((s) => ({ ...s, segments: seg(s.segments) })),
      dates: {
        issued: f(p.dates?.issued),
        effective: f(p.dates?.effective),
        as_of: f(p.dates?.as_of),
        valid_until: f(p.dates?.valid_until),
        period_covered: f(p.dates?.period_covered),
      },
      identifiers: {
        rule_number: f(p.identifiers?.rule_number),
        report_id: f(p.identifiers?.report_id),
        edition: f(p.identifiers?.edition),
        series: f(p.identifiers?.series),
      },
      stated_relations: (p.stated_relations ?? []).map((s) => ({ ...s, segments: seg(s.segments) })),
      type_specific: Object.fromEntries(Object.entries(p.type_specific ?? {}).map(([k, v]) => [k, f(v)!])),
      model: r.model ?? '',
      prompt_version: r.prompt_version,
      created_at: r.created_at.toISOString(),
    };
  });
}

/** The profiles of the current editions of these documents. A document whose edition has none is absent. */
export async function profilesOf(documentIds: string[]): Promise<Map<string, DocumentProfile>> {
  if (!documentIds.length) return new Map();
  const rows = await sql<ProfileRow[]>`
    select p.version_id, d.id as document_id, p.profile, p.model, p.prompt_version, p.created_at
    from documents d join document_profiles p on p.version_id = d.current_version_id
    where d.id = any(${[...new Set(documentIds)]})`;
  return new Map((await withSegmentIds(rows)).map((p) => [p.document_id, p]));
}

/** The profile of a document's current edition. */
export async function currentProfile(documentId: string): Promise<DocumentProfile | undefined> {
  return (await profilesOf([documentId])).get(documentId);
}

/** The profile of one edition, as stored (passages as ordinals). */
export async function storedProfile(versionId: string, tx: Tx | typeof sql = sql): Promise<StoredProfile | undefined> {
  const [r] = await tx<
    { profile: StoredProfile }[]
  >`select profile from document_profiles where version_id = ${versionId}`;
  return r?.profile;
}

/** The kind a document is listed under: the profile's most likely kind, or 'document' when it has none. */
export function displayKind(p: Pick<StoredProfile, 'kinds'> | undefined): string {
  return p?.kinds[0]?.value.slice(0, 40) || 'document';
}

/** The date a profile gives for what its content is as of: as_of, else effective, else issued. */
export function contentDate(
  p: { dates: { as_of?: { value: string }; effective?: { value: string }; issued?: { value: string } } } | undefined,
): { date: string; basis: 'as_of' | 'effective' | 'issued' } | undefined {
  if (!p) return undefined;
  if (p.dates.as_of) return { date: p.dates.as_of.value, basis: 'as_of' };
  if (p.dates.effective) return { date: p.dates.effective.value, basis: 'effective' };
  if (p.dates.issued) return { date: p.dates.issued.value, basis: 'issued' };
  return undefined;
}

/**
 * The profile in one line, in the content language: what a model writing from the document is
 * told about it, and what a reader sees beside it.
 *
 *   "증권사 리포트 · Firm X · 2026-05-11 기준 · Firm X의 의견·전망 · 대상: Company Y"
 *   "regulation · Org Z · effective 2025-03-01 · applies to: northern branches only"
 *
 * `unnamed`: of a source that is not shown, what a writer has to know to write no more than holds (when it is from,
 * whom it applies to, whether it states or judges), and not what it is or whose.
 */
export function profileLine(
  p: Pick<DocumentProfile, 'kinds' | 'issuer' | 'dates' | 'stance' | 'applies_to' | 'excludes'>,
  unnamed = false,
): string {
  const w = words.profile;
  const parts: string[] = [];
  if (p.kinds.length && !unnamed)
    parts.push(
      p.kinds
        .slice(0, 2)
        .map((k) => w.kinds[k] ?? k)
        .join(' / '),
    );
  if (p.issuer && !unnamed) parts.push(p.issuer.value);
  const date = contentDate(p);
  if (date)
    parts.push(
      date.basis === 'as_of'
        ? w.asOf(date.date)
        : date.basis === 'effective'
          ? w.effective(date.date)
          : w.issued(date.date),
    );
  if (p.dates.valid_until) parts.push(w.validUntil(p.dates.valid_until.value));
  const opinions = p.stance.find((s) => s.kind === 'opinions');
  if (opinions) parts.push(w.opinions(unnamed ? null : opinions.whose));
  const rules = p.stance.some((s) => s.kind === 'rules');
  if (p.applies_to) {
    const what = p.applies_to.value.entities.length ? p.applies_to.value.entities.join(', ') : p.applies_to.value.text;
    parts.push(rules ? w.appliesTo(what) : w.about(what));
  }
  if (p.excludes)
    parts.push(
      w.excludes(p.excludes.value.entities.length ? p.excludes.value.entities.join(', ') : p.excludes.value.text),
    );
  return parts.join(' · ');
}

/** A source that says what was so at its time is taken to speak of a time gone by once it is this many years old. */
const PAST_YEARS = 3;

/**
 * The year a source spoke, for one that says what somebody held or found at the time (a reply, a report, minutes: what
 * leads its profile is opinions or facts) and is from years ago. The rule such a source repeats may have changed since,
 * and nothing in its passages says so. None for a source that is itself the rule: that one stands until it is amended.
 */
export function saidIn(
  p: { stance: ReadonlyArray<{ kind: Stance }> } & Parameters<typeof contentDate>[0],
  today: string,
): string | undefined {
  return tellsItsTime(p) ? yearGoneBy(contentDate(p)?.date, today) : undefined;
}

/** Whether a source says what was held or found at the time, and is not itself the rule. */
export function tellsItsTime(p: { stance: ReadonlyArray<{ kind: Stance }> }): boolean {
  const leads = p.stance[0]?.kind;
  return !!leads && leads !== 'rules';
}

/** The year of a day (or a month, or a year) that is years ago; none for one that is not. */
export function yearGoneBy(date: string | null | undefined, today: string): string | undefined {
  if (!date) return undefined;
  const past = `${Number(today.slice(0, 4)) - PAST_YEARS}${today.slice(4)}`;
  return date < past.slice(0, date.length) ? date.slice(0, 4) : undefined;
}

/** One line for each of these documents that has a profile; `unnamed` are those that are not shown. */
export async function profileLines(
  documentIds: string[],
  unnamed: ReadonlySet<string> = new Set(),
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [id, p] of await profilesOf(documentIds)) {
    const line = profileLine(p, unnamed.has(id));
    if (line) out.set(id, line);
  }
  return out;
}

// ───────────────────────── reading an edition ─────────────────────────

export interface ProfileInput {
  versionId: string;
  filename: string;
  format: string;
  pages: number | null;
  segments: ProfileSegment[];
  cover: CoverLine[];
  /** What the parser guessed the title to be: shown as a hint, never taken for the answer. */
  hints: string[];
  /** It gives itself no title (parse/types.ts). */
  untitled?: boolean | undefined;
  /** What the title block of a rule says of it: its dates are the rule's own, whatever the model made of them. */
  header?: { rule_no?: string; issued_date?: string; effective_date?: string };
  taskId?: string | number;
}

export interface ProfileReading {
  profile: StoredProfile;
  /** A model was asked this time (false: the same inputs had been read before). */
  asked: boolean;
  dropped: Dropped[];
}

/** What the model is shown to read an edition's profile: the instructions and the edition as the prompt presents it. */
export function profileRequest(input: Omit<ProfileInput, 'versionId' | 'taskId' | 'header'>): {
  system: string;
  user: string;
} {
  const reading = readingOf(input.segments, input.cover);
  const user = prompts.profile.user({
    filename: input.filename,
    format: input.format,
    pages: input.pages,
    segments: input.segments.length,
    hints: input.hints,
    untitled: input.untitled,
    cover: reading.cover,
    outline: reading.outline,
    excerpts: reading.excerpts,
    tallied: input.segments.some((s) => isTallyText(s.text)),
  });
  // Its subjects are what a count of the sources goes by, and a wiki's sources are not all in one language.
  const text = input.segments.map((s) => s.text).join('\n');
  const foreign = notOurs(text) ? `\n\n${prompts.profile.foreign(unreadable(text))}` : '';
  return { system: prompts.profile.system, user: `${user}${foreign}` };
}

/**
 * The profile of an edition: read by the model, or the one kept when the model would be shown
 * exactly what it was shown before. Undefined when no model is configured or the reading failed;
 * the caller goes on without one, as a file is still taken in when a model is down.
 */
export async function readProfile(input: ProfileInput, tx: Tx | typeof sql = sql): Promise<ProfileReading | undefined> {
  const { system, user } = profileRequest(input);
  const model = modelFor(stageOf(PURPOSE));
  const inputHash = sha256(JSON.stringify([PROFILE_PROMPT, model, system, user]));
  const [kept] = await tx<{ profile: StoredProfile; dropped: Dropped[] }[]>`
    select profile, dropped from document_profiles where version_id = ${input.versionId} and input_hash = ${inputHash}`;
  if (kept) {
    const profile = datesOfRule(kept.profile, input.header ?? {});
    if (JSON.stringify(profile.dates) !== JSON.stringify(kept.profile.dates))
      await tx`update document_profiles set profile = ${tx.json(profile as never)} where version_id = ${input.versionId}`;
    return { profile, asked: false, dropped: kept.dropped };
  }
  if (!config.llm.baseUrl || !model) return undefined;

  await stopIfPaused();
  let reply: unknown;
  let cost = 0;
  let tokens = { prompt: 0, completion: 0 };
  try {
    let ask = user;
    for (let attempt = 0; attempt < 2 && reply === undefined; attempt++) {
      const res = await chat({
        purpose: PURPOSE,
        system,
        user: ask,
        json: true,
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId: input.taskId,
      });
      cost += res.cost;
      tokens = { prompt: tokens.prompt + res.promptTokens, completion: tokens.completion + res.completionTokens };
      try {
        reply = extractJson(res.text);
      } catch (e) {
        ask = `${user}\n\n---\n${prompts.jsonRetry(errorMessage(e))}`;
      }
    }
  } catch (e) {
    log.warn('document profile not read', { version: input.versionId, error: errorMessage(e).slice(0, 300) });
    return undefined;
  }
  if (reply === undefined) return undefined;

  const checked = checkProfile(reply, {
    segments: input.segments.map((s) => ({ ordinal: s.ordinal, text: `${nameOf(s)}\n${s.text}` })),
    cover: input.cover.map((l) => l.text),
    filename: input.filename,
  });
  const { dropped } = checked;
  const profile = datesOfRule(checked.profile, input.header ?? {});
  if (await asOfAnEvent(profile.dates, input.segments, { purpose: PURPOSE, taskId: input.taskId })) {
    dropped.push({ field: 'dates.as_of', reason: 'an_event' });
    delete profile.dates.as_of;
  }
  // The file's own top heading is its title, however it is written.
  const heads = new Set(input.cover.filter((l) => l.heading === 1).map((l) => normForHash(l.text)));
  if (profile.title && runsOn(profile.title.value) && !heads.has(normForHash(profile.title.value))) {
    const called = await calledInstead(profile.title.value, input.segments, { purpose: PURPOSE, taskId: input.taskId });
    if (called) {
      dropped.push({ field: 'title', reason: 'its_text' });
      const { segments, confidence } = profile.title;
      profile.described_title = { value: called, segments, confidence };
      delete profile.title;
    }
  }
  if (profile.title_gloss) {
    // Said already of the same title, it is said so still: read again, a source would go by other words each time, and its pages with it.
    const [before] = await tx<{ title: string | null; gloss: string | null }[]>`
      select profile->'title'->>'value' as title, profile->'title_gloss'->>'value' as gloss
      from document_profiles where version_id = ${input.versionId} and prompt_version = ${PROFILE_PROMPT}`;
    if (before?.gloss && before.title === profile.title?.value) profile.title_gloss.value = before.gloss;
    const named = await titleWithItsNames({
      title: profile.title?.value ?? input.filename.replace(/\.[^.]+$/, ''),
      translated: profile.title_gloss.value,
      opening: [...input.cover.map((l) => l.text), ...input.segments.slice(0, 3).map((g) => g.text)]
        .join('\n')
        .slice(0, 2000),
      purpose: PURPOSE,
      taskId: input.taskId,
    });
    profile.title_gloss.value = named.translated;
    cost += named.cost;
  }
  await tx`
    insert into document_profiles (version_id, profile, kinds, terms, input_hash, prompt_version, model, cost_usd, prompt_tokens, completion_tokens, dropped)
    values (${input.versionId}, ${tx.json(profile as never)}, ${profile.kinds.map((k) => k.value)}, ${profileTerms(profile)}, ${inputHash}, ${PROFILE_PROMPT}, ${model},
            ${cost}, ${tokens.prompt}, ${tokens.completion}, ${tx.json(dropped as never)})
    on conflict (version_id) do update set profile = excluded.profile, kinds = excluded.kinds, terms = excluded.terms, input_hash = excluded.input_hash,
      prompt_version = excluded.prompt_version, model = excluded.model, cost_usd = excluded.cost_usd, prompt_tokens = excluded.prompt_tokens,
      completion_tokens = excluded.completion_tokens, dropped = excluded.dropped, created_at = now()`;
  return { profile, asked: true, dropped };
}
