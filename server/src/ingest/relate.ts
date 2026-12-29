/**
 * Finding the sources an edition may be related to, and judging how.
 *
 * Comparing every pair of sources is out of the question, so candidates come from cheap
 * signals, each answered by an index: the same file, the same enactment or an amendment
 * history naming it, shared passages (text many sources carry, like a broker's disclaimer, is
 * left out), the same title, profile terms in common (issuer, series, what it applies to,
 * subjects) and the titles a document's own statements name. Each candidate is compared on its
 * signals (relation-signals.ts); the rules settle what they can (relation-decide.ts); a model
 * is asked about the rest that look worth it, a few pairs a call. What it said is kept by what
 * it was shown (relation_judgements), so the same pair with the same inputs is never asked
 * twice: linking asks for the verdict a parse already obtained instead of calling again.
 *
 * Who uses it:
 *   - parse-task, once an edition is read: judges the unsettled candidates before the edition is
 *     linked, so linking (which holds a lock and calls no model) finds the verdicts waiting;
 *   - link-task: candidates in the edition's collection, decided by rules and kept verdicts;
 *   - the 'relate' task, after linking: relations with sources in every collection, recorded.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql, type Tx } from '../db.ts';
import { chat, extractJson, modelFor, stageOf } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import type { DocumentHeader, SegmentDraft } from '../segment/segmenter.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName, truncate } from '../util/text.ts';
import { storedProfile } from './profile.ts';
import { profileTerms, type StoredProfile } from './profile-check.ts';
import {
  acceptVerdict,
  type Decision,
  decideBySignals,
  guessKind,
  RELATION_KINDS,
  type Verdict,
  worthAsking,
} from './relation-decide.ts';
import { type EditionFacts, keysAlike, type Signals, signalsBetween } from './relation-signals.ts';

/** Raise when the relation prompt or what a pair shows changes in a way that should ask again. */
export const RELATION_PROMPT = 'relation-2';
const PURPOSE = 'ingest.relate';
const PAIRS_PER_CALL = 4;
const REPLY_TOKENS = 1500;
/** Text in at least this many other sources is furniture, not content: it says nothing about a pair. */
const COMMON_IN = 3;
/** A day, not a month or a year: two sources of the same month are not thereby of one issue. */
const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Candidates kept per edition, strongest first. */
const MAX_CANDIDATES = 12;
/** Passages shown of each side of a pair. */
const SHOWN_PASSAGES = 4;
const SHOWN_CHARS = 280;

/** An edition with the passages its pair is shown by. */
export interface Edition extends EditionFacts {
  filename: string;
  shown: Array<{ ordinal: number; label: string; text: string }>;
}

interface VersionRow {
  id: string;
  document_id: string | null;
  collection_id: string;
  filename: string;
  title: string | null;
  sha256: string;
  meta: { header?: DocumentHeader } | null;
  source: string | null;
  created_at: Date;
}

type Passage = Pick<SegmentDraft, 'ordinal' | 'kind' | 'label' | 'text' | 'tokens' | 'norm_hash'>;

/**
 * An edition as it is compared: its record, its passages (from its draft before it is linked,
 * from its segments after), its profile. `own` is passed by a caller that holds them in memory.
 */
export async function loadEdition(
  versionId: string,
  tx: Tx | typeof sql = sql,
  own?: { passages?: Passage[]; profile?: StoredProfile; title?: string; header?: DocumentHeader },
): Promise<Edition | undefined> {
  const [v] = await tx<VersionRow[]>`
    select id, document_id, collection_id, filename, title, sha256, meta, intake->>'source' as source, created_at
    from document_versions where id = ${versionId}`;
  if (!v) return undefined;
  let passages = own?.passages;
  if (!passages) {
    const [draft] = await tx<
      { segments: Passage[] }[]
    >`select segments from version_drafts where version_id = ${versionId}`;
    passages =
      draft?.segments ??
      (await tx<Passage[]>`
        select vs.ordinal, s.kind, vs.label, s.text, s.tokens, s.norm_hash
        from version_segments vs join segments s on s.id = vs.segment_id where vs.version_id = ${versionId} order by vs.ordinal`);
  }
  const header = own?.header ?? v.meta?.header ?? {};
  const profile = own?.profile ?? (await storedProfile(versionId, tx));
  const text = passages.filter((p) => p.kind !== 'figure' && p.text.trim());
  const common = await commonText(
    text.map((p) => p.norm_hash),
    v.document_id,
    tx,
  );
  return {
    versionId: v.id,
    documentId: v.document_id,
    collectionId: v.collection_id,
    filename: v.filename,
    title: own?.title ?? v.title ?? v.filename,
    sha256: v.sha256,
    passages: text
      .filter((p) => !common.has(p.norm_hash))
      .map((p) => ({ hash: p.norm_hash, tokens: Math.max(1, p.tokens) })),
    header,
    ...(profile ? { profile } : {}),
    // The record's dates are the title block's (parse-task writes them from it), so the header is read for both.
    issued: header.issued_date ?? null,
    effective: header.effective_date ?? null,
    sourcePath: v.source,
    arrived: v.created_at,
    shown: text
      .slice(0, SHOWN_PASSAGES)
      .map((p) => ({ ordinal: p.ordinal, label: p.label, text: truncate(p.text.replace(/\s+/g, ' '), SHOWN_CHARS) })),
  };
}

/** Passages whose text at least COMMON_IN other sources carry. */
async function commonText(hashes: string[], ownDocument: string | null, tx: Tx | typeof sql): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const rows = await tx<{ norm_hash: string }[]>`
    select norm_hash from segments
    where norm_hash = any(${hashes}) and document_id is distinct from ${ownDocument}
    group by norm_hash having count(distinct document_id) >= ${COMMON_IN}`;
  return new Set(rows.map((r) => r.norm_hash));
}

export interface Candidate {
  documentId: string;
  /** The edition of it to compare with: the one a statute history names, else its current one. */
  versionId: string;
  collectionId: string;
  found: string[];
}

/**
 * Sources an edition may be related to, strongest first. `collection` keeps them to one
 * collection (linking: an edition only joins a source its readers read). The edition's own
 * source is never a candidate.
 */
export async function candidatesFor(
  e: Edition,
  o: { collection?: string } = {},
  tx: Tx | typeof sql = sql,
): Promise<Candidate[]> {
  const found = new Map<string, Candidate & { weight: number }>();
  const add = (
    rows: Array<{ document_id: string; version_id: string | null; collection_id: string }>,
    why: string,
    weight: number,
  ) => {
    for (const r of rows) {
      if (!r.version_id || r.document_id === e.documentId) continue;
      const c = found.get(r.document_id) ?? {
        documentId: r.document_id,
        versionId: r.version_id,
        collectionId: r.collection_id,
        found: [],
        weight: 0,
      };
      if (why === 'statute') c.versionId = r.version_id;
      c.found.push(why);
      c.weight += weight;
      found.set(r.document_id, c);
    }
  };
  // Never across a space's edge (migrations/062_spaces.sql): what a person keeps in a space is not read against the
  // wiki's sources, nor theirs against it.
  const [home] = await tx<{ space_id: string | null }[]>`
    select case when kind = 'space' then id end as space_id from collections where id = ${e.collectionId}`;
  const sameWiki = sql`and d.space_id is not distinct from ${home?.space_id ?? null}`;
  const inCollection = o.collection ? sql`and d.collection_id = ${o.collection}` : sameWiki;
  type Row = { document_id: string; version_id: string | null; collection_id: string };

  add(
    await tx<Row[]>`
      select d.id as document_id, v.id as version_id, d.collection_id from document_versions v join documents d on d.id = v.document_id
      where v.sha256 = ${e.sha256} and v.id <> ${e.versionId} and v.status in ('linked', 'alternate') ${inCollection} limit 5`,
    'same_file',
    100,
  );

  if (e.sourcePath) {
    // Taken in before from the same place: the same path in the watched folder, or the same web
    // address. Often the same source saved again, though its text may have changed past sharing any.
    add(
      await tx<Row[]>`
        select d.id as document_id, d.current_version_id as version_id, d.collection_id from document_versions v join documents d on d.id = v.document_id
        where v.intake->>'source' = ${e.sourcePath} and d.collection_id = ${e.collectionId} and v.id <> ${e.versionId} and v.status = 'linked'
        group by d.id limit 5`,
      'same_place',
      30,
    );
  }

  const h = e.header;
  if (h.origin) {
    add(
      await tx<
        Row[]
      >`select d.id as document_id, d.current_version_id as version_id, d.collection_id from documents d where d.meta->>'origin' = ${h.origin} ${inCollection} limit 5`,
      'statute',
      50,
    );
  }
  if (h.rule_type) {
    // Either edition's amendment history may name the other: a new edition lists the old one's
    // number, and an older file taken in late is named by the newer one already here.
    const chain = (h.history ?? []).map((x) => x.rule_no);
    add(
      await tx<Row[]>`
        select d.id as document_id, x.id as version_id, d.collection_id
        from documents d join document_versions x on x.document_id = d.id and x.status = 'linked'
        where x.meta->'header'->>'rule_type' = ${h.rule_type} ${inCollection}
          and ((x.meta->'header'->>'rule_no' = any(${chain}) and x.meta->'header'->>'rule_no' is distinct from ${h.rule_no ?? null})
               or (${h.rule_no ?? null}::text is not null and x.meta->'header'->'history' @> ${tx.json([{ rule_no: h.rule_no ?? '' }] as never)}))
        limit 5`,
      'statute',
      50,
    );
  }

  const hashes = e.passages.map((p) => p.hash);
  if (hashes.length) {
    add(
      await tx<Row[]>`
        select s.document_id, d.current_version_id as version_id, d.collection_id
        from segments s join documents d on d.id = s.document_id
        where s.norm_hash = any(${hashes}) and s.document_id is distinct from ${e.documentId} ${inCollection}
        group by s.document_id, d.current_version_id, d.collection_id
        having count(*) >= 2 order by count(*) desc limit 6`,
      'shared_text',
      20,
    );
  }

  const titles = [e.title, ...(e.profile?.stated_relations ?? []).map((s) => s.target)]
    .map((t) => normName(t))
    .filter((t) => t.length >= 2);
  add(
    await tx<
      Row[]
    >`select d.id as document_id, d.current_version_id as version_id, d.collection_id from documents d where d.title_norm = any(${titles}) ${inCollection} limit 8`,
    'title',
    10,
  );

  // A translation shares no words with its original, and names it, if at all, in words of its own
  // language ("the English original"), which no title matches. It keeps the original's date:
  // sources of the same issue date in another language are asked about.
  const issued = e.profile?.dates.issued?.value ?? e.issued;
  const languages = e.profile?.languages?.value ?? [];
  if (issued && FULL_DATE.test(issued) && languages.length) {
    add(
      await tx<Row[]>`
        select d.id as document_id, d.current_version_id as version_id, d.collection_id
        from documents d join document_profiles p on p.version_id = d.current_version_id
        where d.collection_id = ${e.collectionId} and p.profile->'dates'->'issued'->>'value' = ${issued}
          and jsonb_typeof(p.profile->'languages'->'value') = 'array' and not (p.profile->'languages'->'value' ?| ${languages}::text[])
        limit 3`,
      'translated',
      30,
    );
  }

  // A name written in another script is spelled in Latin letters by guess ("퀼론모빌리티" as
  // "Qoolon Mobility"), so the subject keys of a source in another language may miss by a letter
  // or two. Sources whose keys are spelled nearly alike are asked about.
  const keys = e.profile?.subject_keys?.value ?? [];
  if (keys.length && languages.length) {
    const rows = await tx<Array<Row & { keys: string[] }>>`
      select d.id as document_id, d.current_version_id as version_id, d.collection_id, p.profile->'subject_keys'->'value' as keys
      from documents d join document_profiles p on p.version_id = d.current_version_id
      where jsonb_typeof(p.profile->'subject_keys'->'value') = 'array' ${inCollection}
        and jsonb_typeof(p.profile->'languages'->'value') = 'array' and not (p.profile->'languages'->'value' ?| ${languages}::text[])
      order by d.updated_at desc limit 500`;
    add(rows.filter((r) => keysAlike(keys, r.keys)).slice(0, 3), 'similar_keys', 10);
  }

  const terms = e.profile ? profileTerms(e.profile) : [];
  if (terms.length) {
    add(
      await tx<Row[]>`
        select d.id as document_id, d.current_version_id as version_id, d.collection_id
        from documents d join document_profiles p on p.version_id = d.current_version_id
        where p.terms && ${terms} ${inCollection}
        order by cardinality(array(select unnest(p.terms) intersect select unnest(${terms}::text[]))) desc, d.updated_at desc
        limit 8`,
      'profile_terms',
      5,
    );
  }

  return [...found.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_CANDIDATES)
    .map(({ weight: _w, ...c }) => c);
}

// ───────────────────────── asking a model ─────────────────────────

/** "dates: issued 2026-01-02; as of 2025-12-31", or nothing when no item is there. */
function labelled(label: string, items: Array<string | undefined | null>): string {
  const present = items.filter((x): x is string => !!x);
  return present.length ? `${label}: ${present.join('; ')}` : '';
}

/** What one side of a pair shows: its record and profile, and its first passages. */
function describe(e: Edition): string {
  const p = e.profile;
  const v = <T>(f: { value: T } | undefined) => f?.value;
  const lines = [
    `title: ${e.title}`,
    `file: ${e.filename}`,
    p?.kinds.length ? `kinds: ${p.kinds.map((k) => k.value).join(', ')}` : '',
    (v(p?.issuer) ?? e.header.issuer) ? `issuer: ${v(p?.issuer) ?? e.header.issuer}` : '',
    p?.authors ? `authors: ${p.authors.value.join(', ')}` : '',
    p?.languages ? `languages: ${p.languages.value.join(', ')}` : '',
    labelled('dates', [
      (e.issued ?? v(p?.dates.issued)) ? `issued ${e.issued ?? v(p?.dates.issued)}` : '',
      (e.effective ?? v(p?.dates.effective)) ? `effective ${e.effective ?? v(p?.dates.effective)}` : '',
      p?.dates.as_of ? `as of ${p.dates.as_of.value}` : '',
    ]),
    labelled('identifiers', [
      e.header.rule_no ?? v(p?.identifiers.rule_number),
      v(p?.identifiers.report_id),
      v(p?.identifiers.edition),
      p?.identifiers.series
        ? `${p.identifiers.series.value.name} ${p.identifiers.series.value.number ?? ''}`.trim()
        : '',
    ]),
    e.header.history?.length ? `amendment history: ${e.header.history.map((x) => x.rule_no).join(', ')}` : '',
    p?.applies_to ? `applies to / about: ${p.applies_to.value.text}` : '',
    p?.subjects ? `subjects: ${p.subjects.value.join(', ')}` : '',
    p?.stance.length
      ? `statements: ${p.stance.map((s) => (s.whose ? `${s.kind} (${s.whose})` : s.kind)).join(', ')}`
      : '',
    ...(p?.stated_relations ?? []).map(
      (s) => `states: ${s.kind} "${s.target}" — "${s.passage}" [${s.segments.map((n) => n + 1).join(', ')}]`,
    ),
    'passages:',
    ...e.shown.map((s) => `[${s.ordinal + 1}] ${s.label} — ${s.text}`),
  ];
  return lines.filter(Boolean).join('\n');
}

function describeSignals(s: Signals): string {
  const parts = [
    s.shared
      ? `shared passages ${s.shared} (${Math.round(s.share_of_this * 100)}% of A's text, ${Math.round(s.share_of_other * 100)}% of B's)`
      : 'no shared passages',
    `title similarity ${s.title_similarity}`,
    `issuer ${s.issuer}`,
    `authors ${s.authors}`,
    `applies to / about ${s.scope}`,
    `languages ${s.languages}`,
    s.series !== 'unknown' ? `series ${s.series}` : '',
    s.rule_number_equal ? 'same rule number' : '',
    s.same_source_path ? 'taken in from the same place (path or web address)' : '',
    s.later === 'unknown'
      ? 'which is later: unknown'
      : s.later === 'same'
        ? 'same date'
        : `later: ${s.later === 'this' ? 'A' : 'B'}`,
  ];
  return parts.filter(Boolean).join('; ');
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

interface Pair {
  a: Edition;
  b: Edition;
  signals: Signals;
}

/** The text a pair is shown by, and so what its verdict is kept by. */
function pairText(p: Pair, n: number): string {
  return prompts.relation.pair(n, describeSignals(p.signals), describe(p.a), describe(p.b));
}

const inputHash = (p: Pair) =>
  sha256(JSON.stringify([RELATION_PROMPT, modelFor(stageOf(PURPOSE)), prompts.relation.system, pairText(p, 1)]));

/**
 * A pair is always shown to the model, and its verdict kept, with the edition of the smaller id
 * as A: the pair met again from the other side (the older file read again after the newer one
 * arrived) then finds the verdict already given instead of asking again.
 */
function shownAs(p: Pair): { shown: Pair; flipped: boolean } {
  if (p.a.versionId <= p.b.versionId) return { shown: p, flipped: false };
  return { shown: { a: p.b, b: p.a, signals: signalsBetween(p.b, p.a) }, flipped: true };
}

/** A verdict given for the pair as shown, said from the side of the pair as asked. */
function fromSide(v: Verdict, flipped: boolean): Verdict {
  if (!flipped) return v;
  const other = (x: 'this' | 'other') => (x === 'this' ? 'other' : 'this');
  return { ...v, from: v.from ? other(v.from) : null, evidence: v.evidence.map((e) => ({ ...e, doc: other(e.doc) })) };
}

/** A verdict already given for this pair shown this way. */
export async function keptVerdict(p: Pair, tx: Tx | typeof sql = sql): Promise<Verdict | undefined> {
  const { shown, flipped } = shownAs(p);
  const [r] = await tx<
    { verdict: Verdict }[]
  >`select verdict from relation_judgements where pair_key = ${pairKey(p.a.versionId, p.b.versionId)} and input_hash = ${inputHash(shown)}`;
  return r ? fromSide(r.verdict, flipped) : undefined;
}

/** "a", " B " → "A", "B"; anything else ("", "none", "both", null) → no side. */
const side = z.preprocess(
  (x) => (typeof x === 'string' && /^\s*[ab]\s*$/i.test(x) ? x.trim().toUpperCase() : undefined),
  z.enum(['A', 'B']).optional(),
);

/**
 * One pair's answer. What can be read leniently is (a side in lower case, a number as text, an
 * overlong reason); what cannot (a relation that is none of the kinds) fails that pair alone.
 */
const ANSWER = z.object({
  pair: z.coerce.number().int(),
  relation: z.preprocess(
    (x) => (typeof x === 'string' ? x.trim().toLowerCase() : x),
    z.enum([...RELATION_KINDS, 'none']),
  ),
  from: side,
  c: z.coerce.number().min(0).max(1),
  reasons: z.preprocess((x) => (typeof x === 'string' ? x.slice(0, 600) : ''), z.string()),
  evidence: z.preprocess(
    (x) => (Array.isArray(x) ? x.slice(0, 20) : []),
    z.array(z.unknown()).transform((list) =>
      list.flatMap((e) => {
        const r = z.object({ doc: side, s: z.coerce.number().int() }).safeParse(e);
        return r.success && r.data.doc ? [{ doc: r.data.doc, s: r.data.s }] : [];
      }),
    ),
  ),
});

/** The answers that could be read, by the pair number shown, and what was wrong with the rest. */
function readAnswers(text: string, count: number): { read: Map<number, z.infer<typeof ANSWER>>; problems: string[] } {
  const read = new Map<number, z.infer<typeof ANSWER>>();
  const problems: string[] = [];
  let body: unknown;
  try {
    body = extractJson(text);
  } catch (e) {
    return { read, problems: [`no JSON object: ${errorMessage(e).slice(0, 200)}`] };
  }
  const items =
    body && typeof body === 'object' && Array.isArray((body as { pairs?: unknown }).pairs)
      ? (body as { pairs: unknown[] }).pairs
      : [];
  if (!items.length) problems.push('no "pairs" list');
  for (const item of items) {
    const r = ANSWER.safeParse(item);
    if (!r.success)
      problems.push(
        `pair ${String((item as { pair?: unknown })?.pair ?? '?')}: ${r.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')
          .slice(0, 300)}`,
      );
    else if (r.data.pair >= 1 && r.data.pair <= count && !read.has(r.data.pair)) read.set(r.data.pair, r.data);
  }
  for (let n = 1; n <= count; n++)
    if (!read.has(n) && !problems.some((x) => x.startsWith(`pair ${n}:`))) problems.push(`pair ${n}: no answer`);
  return { read, problems };
}

/**
 * Verdicts for pairs, from those kept or by asking the model, a few pairs a call. A pair whose
 * answer cannot be read is asked once more, told what was wrong; still unreadable, it gets a
 * verdict of no confidence on the relation its signals point to (relation-decide.ts, guessKind),
 * which records it as uncertain for a person and is not kept, so a later run asks again. Without
 * a model nothing is asked.
 */
export async function judge(pairs: Pair[], taskId?: string | number): Promise<Map<Pair, Verdict>> {
  const out = new Map<Pair, Verdict>();
  const ask: Pair[] = [];
  for (const p of pairs) {
    const kept = await keptVerdict(p);
    if (kept) out.set(p, kept);
    else ask.push(p);
  }
  const model = modelFor(stageOf(PURPOSE));
  if (!ask.length || !config.llm.baseUrl || !model) return out;

  const toSide = (x: 'A' | 'B') => (x === 'A' ? 'this' : 'other') as 'this' | 'other';
  for (let i = 0; i < ask.length; i += PAIRS_PER_CALL) {
    let batch = ask.slice(i, i + PAIRS_PER_CALL);
    let problems: string[] = [];
    for (let attempt = 0; attempt < 2 && batch.length; attempt++) {
      const shown = batch.map(shownAs);
      const pairsText = shown.map((x, n) => pairText(x.shown, n + 1)).join('\n\n');
      await stopIfPaused();
      let read = new Map<number, z.infer<typeof ANSWER>>();
      try {
        const res = await chat({
          purpose: PURPOSE,
          system: prompts.relation.system,
          user:
            attempt === 0 ? prompts.relation.user(pairsText) : prompts.relation.retry(pairsText, problems.join('\n')),
          json: true,
          maxTokens: REPLY_TOKENS,
          temperature: 0,
          taskId,
        });
        ({ read, problems } = readAnswers(res.text, batch.length));
      } catch (e) {
        problems = [errorMessage(e).slice(0, 300)];
      }
      for (const [n, r] of read) {
        const p = batch[n - 1]!;
        const as = shown[n - 1]!;
        const verdict: Verdict = {
          relation: r.relation,
          from: r.from ? toSide(r.from) : null,
          confidence: r.c,
          reasons: r.reasons,
          evidence: r.evidence.map((x) => ({ doc: toSide(x.doc), segment: x.s - 1 })),
        };
        out.set(p, fromSide(verdict, as.flipped));
        await sql`
          insert into relation_judgements (pair_key, input_hash, verdict, model) values (${pairKey(p.a.versionId, p.b.versionId)}, ${inputHash(as.shown)}, ${sql.json(verdict as never)}, ${model})
          on conflict do nothing`;
      }
      batch = batch.filter((_, n) => !read.has(n + 1));
      if (batch.length)
        log.warn('relation answers not readable', {
          pairs: batch.length,
          attempt: attempt + 1,
          problems: problems.slice(0, 4),
        });
    }
    for (const p of batch) {
      const guess = guessKind(p.signals);
      if (guess)
        out.set(p, { relation: guess.kind, from: guess.from, confidence: 0, reasons: '', evidence: [], unread: true });
    }
  }
  return out;
}

export interface Judged {
  candidate: Candidate;
  other: Edition;
  signals: Signals;
  decision: Decision | undefined;
  verdict?: Verdict;
  /** Neither the rules nor a kept verdict settled it, and it is worth asking a model. */
  open: boolean;
}

/**
 * Each candidate compared with the edition and decided: by rule, else by a verdict kept from
 * an earlier ask (or, with `ask`, by asking now).
 */
export async function relateEdition(
  e: Edition,
  candidates: Candidate[],
  o: { ask?: boolean; taskId?: string | number } = {},
  tx: Tx | typeof sql = sql,
): Promise<Judged[]> {
  const judged: Judged[] = [];
  for (const c of candidates) {
    const other = await loadEdition(c.versionId, tx);
    if (!other) continue;
    const signals = signalsBetween(e, other);
    const decision = decideBySignals(signals);
    judged.push({
      candidate: c,
      other,
      signals,
      decision,
      open: !decision && worthAsking(signals, c.found.includes('translated') || c.found.includes('similar_keys')),
    });
  }
  const open = judged.filter((j) => j.open);
  if (!open.length) return judged;
  const pairs = new Map(open.map((j) => [j, { a: e, b: j.other, signals: j.signals } as Pair]));
  if (o.ask) {
    const verdicts = await judge([...pairs.values()], o.taskId);
    for (const [j, p] of pairs) settle(j, verdicts.get(p));
  } else {
    for (const [j, p] of pairs) settle(j, await keptVerdict(p, tx));
  }
  return judged;
}

function settle(j: Judged, verdict: Verdict | undefined): void {
  if (!verdict) return;
  j.verdict = verdict;
  j.decision = acceptVerdict(verdict, j.signals);
  j.open = false;
}

/**
 * Before an edition is linked: judge the candidates in its collection that the rules leave
 * open, so the verdicts are kept for linking to find. Nothing is recorded here; what an edition
 * is and how it stands to others is decided when it is linked.
 */
export async function judgeBeforeLink(
  versionId: string,
  own: { passages: Passage[]; profile?: StoredProfile; title?: string; header?: DocumentHeader },
  taskId?: string | number,
): Promise<void> {
  const e = await loadEdition(versionId, sql, own);
  if (!e) return;
  await relateEdition(e, await candidatesFor(e, { collection: e.collectionId }), { ask: true, taskId });
}
