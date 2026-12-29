/**
 * Who a source is: the title it is shown under, the title as printed in it, the name its file
 * came under, its issuer, authors, dates, subject and kinds — each as read from the source and,
 * where a person corrected it, as the person set it.
 *
 * What is read from a source is kept where reading writes it (document_versions for the title
 * and the title block, document_profiles for the rest) and is replaced whenever the source is
 * read again. What a person sets is kept apart (document_overrides) and applied last, so reading
 * again never undoes it, and clearing it brings back what the source currently says rather than a
 * copy from before. `documents.title`, `issuer` and `doc_type` hold the result, for everything
 * that lists or searches sources; this module is the only one that writes them after linking.
 *
 * A source's pages are titled after it (the overview by its title, a section or changes page as
 * "title/name"). When its title changes, their titles follow at once, the old one stays an
 * address that leads to them, and no revision is written: the text did not change.
 */
import { z } from 'zod';
import { relink } from '../compile/links.ts';
import { sql, type Tx } from '../db.ts';
import { indexArticle, indexDocument } from '../search/indexer.ts';
import type { DocumentHeader } from '../segment/segmenter.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { nameKey, spaces, type TitleCandidate, type TitleRecord, type TitleSource } from './cover.ts';
import { shownTitle } from './glossed.ts';
import { contentDate, displayKind } from './profile.ts';
import { realDate, type StoredProfile } from './profile-check.ts';

export const OVERRIDE_FIELDS = [
  'title',
  'issuer',
  'authors',
  'issued',
  'effective',
  'as_of',
  'subject',
  'kinds',
] as const;
export type OverrideField = (typeof OVERRIDE_FIELDS)[number];

const day = z
  .string()
  .trim()
  .refine((d) => realDate(d), 'a date as YYYY-MM-DD, YYYY-MM or YYYY');
const OVERRIDE_VALUE: Record<OverrideField, z.ZodType> = {
  title: z.string().trim().min(1).max(200),
  issuer: z.string().trim().min(1).max(200),
  authors: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
  issued: day,
  effective: day,
  as_of: day,
  subject: z.string().trim().min(1).max(300),
  kinds: z.array(z.string().trim().toLowerCase().min(1).max(40)).min(1).max(4),
};

export interface Override {
  field: OverrideField;
  value: unknown;
  set_by: string | null;
  set_by_name: string | null;
  set_at: Date;
  note: string;
}

export async function overridesOf(
  documentIds: string[],
  tx: Tx | typeof sql = sql,
): Promise<Map<string, Map<OverrideField, Override>>> {
  const out = new Map<string, Map<OverrideField, Override>>();
  if (!documentIds.length) return out;
  const rows = await tx<Array<Override & { document_id: string }>>`
    select o.document_id, o.field, o.value, o.set_by, u.name as set_by_name, o.set_at, o.note
    from document_overrides o left join users u on u.id = o.set_by
    where o.document_id = any(${[...new Set(documentIds)]})`;
  for (const { document_id, ...o } of rows) {
    const m = out.get(document_id) ?? new Map<OverrideField, Override>();
    m.set(o.field, o);
    out.set(document_id, m);
  }
  return out;
}

// ───────────────────────── what reading says, what a person said ─────────────────────────

interface CurrentEdition {
  document_id: string;
  version_id: string | null;
  title: string | null;
  filename: string | null;
  intake_filename: string | null;
  meta: { header?: DocumentHeader; titles?: TitleRecord; doc_type?: string } | null;
  profile: StoredProfile | null;
}

async function currentEditions(documentIds: string[], tx: Tx | typeof sql): Promise<Map<string, CurrentEdition>> {
  if (!documentIds.length) return new Map();
  const rows = await tx<CurrentEdition[]>`
    select d.id as document_id, v.id as version_id, v.title, v.filename, v.intake->>'filename' as intake_filename, v.meta, p.profile
    from documents d left join document_versions v on v.id = d.current_version_id left join document_profiles p on p.version_id = v.id
    where d.id = any(${[...new Set(documentIds)]})`;
  return new Map(rows.map((r) => [r.document_id, r]));
}

/** A value as shown: what the source says, what a person set (if anything), and which is in force. */
export interface Valued<T> {
  value: T | null;
  /** What reading the source gives now. */
  extracted: T | null;
  by: 'source' | 'person' | null;
  set_by?: string | null;
  set_by_name?: string | null;
  set_at?: Date;
  note?: string;
}

function valued<T>(extracted: T | null | undefined, o: Override | undefined): Valued<T> {
  if (o)
    return {
      value: o.value as T,
      extracted: extracted ?? null,
      by: 'person',
      set_by: o.set_by,
      set_by_name: o.set_by_name,
      set_at: o.set_at,
      note: o.note,
    };
  return { value: extracted ?? null, extracted: extracted ?? null, by: extracted == null ? null : 'source' };
}

/** What reading the current edition gives for each field. */
function extractedOf(e: CurrentEdition | undefined): { [K in OverrideField]: unknown } {
  const h = e?.meta?.header ?? {};
  const p = e?.profile ?? undefined;
  return {
    title: e?.title ?? e?.filename?.replace(/\.[^.]+$/, '') ?? null,
    issuer: h.issuer ?? p?.issuer?.value ?? null,
    authors: p?.authors?.value ?? null,
    issued: h.issued_date ?? p?.dates.issued?.value ?? null,
    effective: h.effective_date ?? p?.dates.effective?.value ?? null,
    as_of: p?.dates.as_of?.value ?? null,
    subject: p?.applies_to
      ? p.applies_to.value.entities.length
        ? p.applies_to.value.entities.join(', ')
        : p.applies_to.value.text
      : null,
    kinds: p?.kinds.length ? p.kinds.map((k) => k.value) : e?.meta?.doc_type ? [e.meta.doc_type] : null,
  };
}

export interface SourceIdentity {
  id: string;
  title: Valued<string> & {
    /** The words as printed in the source the title was read from, if it was read from a line of it. */
    printed: string | null;
    /** Where the title read from the source came from: the title block, the model's reading, the cover, a parser's guess, the file name. */
    from: TitleSource | null;
    confidence: number | null;
    /** The title was not read with confidence: a person should confirm it or pick another. */
    uncertain: boolean;
    candidates: TitleCandidate[];
  };
  /** The name the current edition's file came under, as it came. */
  filename: string | null;
  issuer: Valued<string>;
  authors: Valued<string[]>;
  issued: Valued<string>;
  effective: Valued<string>;
  as_of: Valued<string>;
  subject: Valued<string>;
  kinds: Valued<string[]>;
}

/** Everything that says who each of these sources is, read and set apart. */
export async function sourceIdentities(
  documentIds: string[],
  tx: Tx | typeof sql = sql,
): Promise<Map<string, SourceIdentity>> {
  const [editions, overrides] = await Promise.all([currentEditions(documentIds, tx), overridesOf(documentIds, tx)]);
  const out = new Map<string, SourceIdentity>();
  for (const id of new Set(documentIds)) {
    const e = editions.get(id);
    if (!e) continue;
    const o = overrides.get(id) ?? new Map<OverrideField, Override>();
    const x = extractedOf(e);
    const titles = e.meta?.titles;
    const title = valued<string>(x.title as string | null, o.get('title'));
    out.set(id, {
      id,
      title: {
        ...title,
        printed: titles?.printed ?? null,
        from: titles?.from ?? null,
        confidence: titles?.confidence ?? null,
        uncertain: title.by !== 'person' && !!titles?.uncertain,
        candidates: titles?.candidates ?? [],
      },
      filename: e.intake_filename ?? e.filename,
      issuer: valued(x.issuer as string | null, o.get('issuer')),
      authors: valued(x.authors as string[] | null, o.get('authors')),
      issued: valued(x.issued as string | null, o.get('issued')),
      effective: valued(x.effective as string | null, o.get('effective')),
      as_of: valued(x.as_of as string | null, o.get('as_of')),
      subject: valued(x.subject as string | null, o.get('subject')),
      kinds: valued(x.kinds as string[] | null, o.get('kinds')),
    });
  }
  return out;
}

export async function sourceIdentity(
  documentId: string,
  tx: Tx | typeof sql = sql,
): Promise<SourceIdentity | undefined> {
  return (await sourceIdentities([documentId], tx)).get(documentId);
}

// ───────────────────────── titles and short tags for lists ─────────────────────────

/**
 * The title each source is shown under: a person's title if one was set, else the one read from
 * its current edition. This is what `documents.title` holds; a page titled after a source
 * ("title/section") joins this with its own name.
 */
export async function sourceTitles(documentIds: string[], tx: Tx | typeof sql = sql): Promise<Map<string, string>> {
  if (!documentIds.length) return new Map();
  const rows = await tx<
    { id: string; title: string }[]
  >`select id, title from documents where id = any(${[...new Set(documentIds)]})`;
  return new Map(rows.map((r) => [r.id, r.title]));
}

/**
 * A few words that tell sources with the same title apart wherever they are listed: who issued
 * it and the date its content is as of ("서린투자리서치 · 2026-03-11"); without an issuer, what it is
 * about. Empty when the source says neither.
 */
export function sourceTag(i: Pick<SourceIdentity, 'issuer' | 'subject' | 'issued' | 'effective' | 'as_of'>): string {
  const who = i.issuer.value ?? i.subject.value;
  const date = i.as_of.value ?? i.issued.value ?? i.effective.value;
  return [who, date].filter(Boolean).join(' · ');
}

export async function sourceTags(documentIds: string[], tx: Tx | typeof sql = sql): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [id, i] of await sourceIdentities(documentIds, tx)) out.set(id, sourceTag(i));
  return out;
}

/**
 * The same for pages titled after a source (its overview, sections and changes pages): the tag
 * of their source. Pages of no single source are absent: what tells them apart is their own.
 */
export async function pageTags(articleIds: string[], tx: Tx | typeof sql = sql): Promise<Map<string, string>> {
  if (!articleIds.length) return new Map();
  const rows = await tx<{ id: string; document_id: string }[]>`
    select a.id, t.document_id from articles a join topics t on t.id = a.topic_id where a.id = any(${[...new Set(articleIds)]}) and t.document_id is not null`;
  const tags = await sourceTags(
    rows.map((r) => r.document_id),
    tx,
  );
  return new Map(rows.filter((r) => tags.get(r.document_id)).map((r) => [r.id, tags.get(r.document_id)!]));
}

// ───────────────────────── keeping the sources table in step ─────────────────────────

/**
 * A name as the sources here already spell it, when they differ from it only by spaces next to
 * Hangul ("NF 증권", "NF증권"): the spelling with fewest spaces. Otherwise the name as given.
 */
export async function spellingInUse(name: string, tx: Tx | typeof sql = sql): Promise<string> {
  const rows = await tx<{ issuer: string }[]>`
    select distinct issuer from documents where issuer is not null and regexp_replace(issuer, '[[:space:]]', '', 'g') = ${name.replace(/\s+/g, '')}`;
  const key = nameKey(name);
  return rows
    .map((r) => r.issuer.trim())
    .filter((f) => nameKey(f) === key)
    .reduce((a, b) => (spaces(b) < spaces(a) ? b : a), name);
}

/** What `documents` shows of a source: its title, issuer and kind, read values with a person's applied over them. */
export async function sourceDisplay(
  documentId: string,
  tx: Tx | typeof sql = sql,
): Promise<{ title: string; issuer: string | null; doc_type: string } | undefined> {
  const i = await sourceIdentity(documentId, tx);
  if (!i) return undefined;
  const [e] = [(await currentEditions([documentId], tx)).get(documentId)];
  const kind =
    i.kinds.by === 'person'
      ? (i.kinds.value?.[0] ?? 'document')
      : e?.profile
        ? displayKind(e.profile)
        : (e?.meta?.doc_type ?? 'document');
  return {
    title: (i.title.by === 'person' ? i.title.value : shownTitle(i.title.value, e?.profile)) ?? documentId,
    issuer: i.issuer.value,
    doc_type: kind,
  };
}

export interface Retitled {
  documentId: string;
  from: string;
  to: string;
  pages: string[];
}

/**
 * Bring `documents` in step with what the source says and what people set, inside the caller's
 * transaction. Returns the rename when the title changed: the caller passes it to
 * `followRename` once the transaction is committed.
 */
export async function applyDisplay(documentId: string, tx: Tx): Promise<Retitled | undefined> {
  const shown = await sourceDisplay(documentId, tx);
  if (!shown) return undefined;
  const [before] = await tx<{ title: string; issuer: string | null; doc_type: string; collection_id: string }[]>`
    select title, issuer, doc_type, collection_id from documents where id = ${documentId} for update`;
  await tx`
    update documents set title = ${shown.title}, title_norm = ${normName(shown.title)}, issuer = ${shown.issuer}, doc_type = ${shown.doc_type}, updated_at = now()
    where id = ${documentId} and (title, issuer, doc_type) is distinct from (${shown.title}, ${shown.issuer}, ${shown.doc_type})`;
  // Search filters by issuer and kind: a source whose issuer or kind changed is indexed again (a renamed one is, after the rename).
  if (before && before.title === shown.title && (before.issuer !== shown.issuer || before.doc_type !== shown.doc_type))
    await enqueue(
      'index_document',
      documentId,
      { documentId },
      { priority: BAND.index, scope: before.collection_id },
      tx,
    );
  if (!before || before.title === shown.title) return undefined;
  const pages = await renamePages(tx, documentId, shown.title);
  return { documentId, from: before.title, to: shown.title, pages };
}

/**
 * The pages titled after a source take its new title: its own page and its topic, and the
 * "<source>/<name>" of its sections and changes, whatever source title they carried before. The
 * old title stays a name each answers to, so links and addresses that used it still lead there.
 * Their text and revisions are left as they are (a page's own heading is its latest revision's
 * until it is next written).
 */
async function renamePages(tx: Tx, documentId: string, to: string): Promise<string[]> {
  // A page written while its source was missing from what the writer read is titled by its topic (compile/write/).
  await tx`update topics set name = ${to}, name_norm = ${normName(to)} where document_id = ${documentId} and kind = 'doc' and name is distinct from ${to}`;
  const pages = await tx<{ id: string; title: string; kind: string; name: string }[]>`
    select a.id, a.title, t.kind, t.name from articles a join topics t on t.id = a.topic_id
    where t.document_id = ${documentId} and t.kind in ('doc', 'section', 'changes')`;
  const renamed: string[] = [];
  for (const p of pages) {
    const title = p.kind === 'doc' ? to : p.title.endsWith(`/${p.name}`) ? `${to}/${p.name}` : p.title;
    if (title === p.title) continue;
    await tx`update articles set title = ${title}, title_norm = ${normName(title)} where id = ${p.id}`;
    await tx`delete from article_names where article_id = ${p.id} and kind = 'title'`;
    await tx`insert into article_names (article_id, name, norm, kind) values (${p.id}, ${title}, ${normName(title)}, 'title')
             on conflict (article_id, norm) do update set kind = 'title', name = excluded.name`;
    if (normName(p.title).length >= 2) {
      await tx`insert into article_names (article_id, name, norm, kind) values (${p.id}, ${p.title}, ${normName(p.title)}, 'former')
               on conflict (article_id, norm) do nothing`;
    }
    renamed.push(p.id);
  }
  return renamed;
}

/**
 * Pages that did not follow their source's title (renamed before pages followed, or written under
 * an old one: a page whose writing began before the rename stores the title it began with): renamed
 * now as a rename of the source renames them. The patrol asks every round (compile/patrol.ts); a
 * source whose overview is not written yet is not behind. Returns what was renamed.
 */
export async function settleSourcePageNames(documentIds?: string[]): Promise<Retitled[]> {
  const behind = await sql<{ id: string; page: string | null }[]>`
    select d.id, (select a.title from topics t join articles a on a.topic_id = t.id where t.document_id = d.id and t.kind = 'doc' order by a.id limit 1) as page
    from documents d
    where ${documentIds ? sql`d.id = any(${documentIds})` : sql`true`}
      and exists (
        select 1 from topics t left join articles a on a.topic_id = t.id
        where t.document_id = d.id and (
          (t.kind = 'doc' and (t.name is distinct from d.title or (a.id is not null and a.title is distinct from d.title))) or
          (t.kind in ('section', 'changes') and a.title like ('%/' || t.name) and a.title is distinct from d.title || '/' || t.name)))
    order by d.id`;
  const out: Retitled[] = [];
  for (const b of behind) {
    const r = await sql.begin(async (tx) => {
      const [d] = await tx<{ title: string }[]>`select title from documents where id = ${b.id} for update`;
      if (!d) return undefined;
      const pages = await renamePages(tx, b.id, d.title);
      return { documentId: b.id, from: b.page ?? d.title, to: d.title, pages };
    });
    if (!r) continue;
    await followRename(r);
    out.push(r);
  }
  return out;
}

/** After a rename is committed: links that named either title are resolved again, and search finds the new names. */
export async function followRename(r: Retitled | undefined): Promise<void> {
  if (!r) return;
  try {
    await relink({ articleIds: r.pages, norms: [normName(r.from), normName(r.to)] });
    for (const id of r.pages) await indexArticle(id, { refresh: false });
    await indexDocument(r.documentId);
  } catch (e) {
    // The rename stands; the index catches up when the source or its pages are next indexed.
    log.warn('renamed source not reindexed', { document: r.documentId, error: errorMessage(e) });
  }
}

// ───────────────────────── a person's corrections ─────────────────────────

export class InvalidOverride extends Error {}

/** Set a person's value for a field of a source, and bring the source and its pages in step. */
export async function setOverride(
  documentId: string,
  field: OverrideField,
  value: unknown,
  userId: string,
  note = '',
): Promise<Retitled | undefined> {
  const parsed = OVERRIDE_VALUE[field].safeParse(value);
  if (!parsed.success) throw new InvalidOverride(parsed.error.issues.map((i) => i.message).join('; '));
  const renamed = await sql.begin(async (tx) => {
    await tx`
      insert into document_overrides (document_id, field, value, set_by, note) values (${documentId}, ${field}, ${tx.json(parsed.data as never)}, ${userId}, ${note.slice(0, 500)})
      on conflict (document_id, field) do update set value = excluded.value, set_by = excluded.set_by, note = excluded.note, set_at = now()`;
    await tx`
      insert into events (kind, actor, subject_type, subject_id, title, data, required_audiences, level)
      select 'document.corrected', ${`user:${userId}`}, 'document', d.id, d.title, ${tx.json({ field, value: parsed.data } as never)}, array[d.audience_id], d.level
      from documents d where d.id = ${documentId}`;
    return applyDisplay(documentId, tx);
  });
  await followRename(renamed);
  return renamed;
}

/** Take a person's value away: the field shows again what the source currently says. */
export async function clearOverride(
  documentId: string,
  field: OverrideField,
  userId: string,
): Promise<Retitled | undefined> {
  const renamed = await sql.begin(async (tx) => {
    const gone =
      await tx`delete from document_overrides where document_id = ${documentId} and field = ${field} returning field`;
    if (!gone.length) return undefined;
    await tx`
      insert into events (kind, actor, subject_type, subject_id, title, data, required_audiences, level)
      select 'document.correction_cleared', ${`user:${userId}`}, 'document', d.id, d.title, ${tx.json({ field } as never)}, array[d.audience_id], d.level
      from documents d where d.id = ${documentId}`;
    return applyDisplay(documentId, tx);
  });
  await followRename(renamed);
  return renamed;
}

/** The content date a source's identity gives, for as-of reckoning: a person's first, else what it says. */
export function identityDate(
  i: Pick<SourceIdentity, 'as_of' | 'effective' | 'issued'>,
): { date: string; basis: 'as_of' | 'effective' | 'issued' } | undefined {
  if (i.as_of.value) return { date: i.as_of.value, basis: 'as_of' };
  if (i.effective.value) return { date: i.effective.value, basis: 'effective' };
  if (i.issued.value) return { date: i.issued.value, basis: 'issued' };
  return undefined;
}

export { contentDate };
