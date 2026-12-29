/**
 * The 'records' task: a source's current edition read for the cases it reports (read.ts), stored in place of what an
 * earlier reading or edition left, and their themes named (themes.ts). Queued when a source is linked, and by the patrol
 * for editions read by an older reading or never (`queueDueRecords`).
 */
import { readersOf } from '../auth/acl.ts';
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { applyDisplay, followRename } from '../ingest/identity.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { forgetKept } from '../util/scoped.ts';
import { normName } from '../util/text.ts';
import { casesAround } from './around.ts';
import { CASES_READING, type CasesRead, personOf, readCases } from './read.ts';
import { queueThemes } from './themes.ts';

/** Editions queued for a first reading in one round of upkeep. */
const DUE_PER_ROUND = 20;

export async function recordsTask(payload: Record<string, unknown>, task: { id?: string } = {}): Promise<unknown> {
  const documentId = String(payload.documentId);
  const [d] = await sql<{ version_id: string | null; audience_id: string; level: number }[]>`
    select current_version_id as version_id, audience_id, level from documents where id = ${documentId}`;
  if (!d?.version_id) return { skipped: 'no current edition' };
  const versionId = d.version_id;
  const read = await readCases(versionId, task.id);
  if (!read) return { skipped: 'no edition' };
  if (read.unread)
    log.warn('a source holds more cases than are read of one', { document: documentId, passages: read.unread });
  const named = await titleByCase(documentId, read);
  const before = await yearsTold(versionId);
  const renamed = await sql.begin(async (tx) => {
    await tx`delete from records where document_id = ${documentId}`;
    for (const [i, c] of read.cases.entries())
      await tx`
        insert into records (id, document_id, version_id, ordinal, kind, title, raised_by, raised_norm, role, raised_on, asked,
                             outcome, outcome_on, handled_by, state, fields, materials, passages, listed)
        values (${randomId('rec')}, ${documentId}, ${versionId}, ${i}, ${c.kind}, ${c.title}, ${c.raised_by}, ${personOf(c.raised_by)},
                ${c.role}, ${c.raised_on}, ${c.asked}, ${c.outcome}, ${c.outcome_on}, ${c.handled_by}, ${c.state},
                ${tx.json(c.fields as never)}, ${tx.json(c.materials as never)}, ${c.passages}, ${c.listed})`;
    await tx`
      insert into record_readings (version_id, reading, found, unread)
      values (${versionId}, ${CASES_READING}, ${read.cases.length}, ${read.unread})
      on conflict (version_id) do update set reading = excluded.reading, found = excluded.found, unread = excluded.unread, read_at = now()`;
    if (!named) return undefined;
    await tx`
      update document_versions set title = ${named.title},
        meta = jsonb_set(meta, '{titles}', coalesce(meta -> 'titles', '{}') || ${tx.json({ chosen: named.title, from: named.was ? 'case' : null, uncertain: false, was: named.was } as never)})
      where id = ${versionId}`;
    return applyDisplay(documentId, tx);
  });
  forgetKept();
  await followRename(renamed);
  await rewriteOlder(before, await yearsTold(versionId));
  // Papers on one form look like editions of one source until it is known that each tells a case of its own (apart.ts).
  if (read.cases.length === 1) await enqueue('relate', documentId, { documentId }, { priority: BAND.plan });
  if (read.cases.length) await queueThemes(readersOf(d.audience_id), d.level);
  return { cases: read.cases.length, unread: read.unread, ...(renamed ? { title: renamed.to } : {}) };
}

/** The year each passage of an edition is from, by the case it tells: of a source that tells several (around.ts). */
async function yearsTold(versionId: string): Promise<Map<string, string>> {
  const passages = await sql<{ id: string }[]>`
    select segment_id as id from version_segments where version_id = ${versionId}`;
  const years = new Map<string, string>();
  for (const [id, c] of await casesAround(passages.map((p) => p.id))) {
    const said = c.outcome_on ?? c.raised_on;
    if (said) years.set(id, said.slice(0, 4));
  }
  return years;
}

/**
 * The pages across sources that cite a passage whose year is now known, or known to be another, are looked at again: a
 * page written before the case was read says the year of the book it is bound in (compile/write/evidence.ts,
 * `withCaseYears`). One for which nothing is changed by it keeps its text.
 */
async function rewriteOlder(before: Map<string, string>, now: Map<string, string>): Promise<void> {
  const moved = [...new Set([...before.keys(), ...now.keys()])].filter((id) => before.get(id) !== now.get(id));
  if (!moved.length) return;
  const pages = await sql<{ id: string }[]>`
    select distinct t.id from topics t join articles a on a.topic_id = t.id and a.status <> 'retired'
    join revisions r on r.id = a.current_revision_id
    where t.kind in ('concept', 'synthesis') and t.status = 'active' and r.evidence_segment_ids && ${moved}`;
  for (const p of pages) await enqueueWrite(p.id, {}, { band: BAND.upkeep });
}

/**
 * What a source that reports one case is called, where its own heading does not say which: thirty papers headed "Reply to
 * an enquiry" cannot be told apart in a list, nor a passage of one from a passage of another. One found to report no case,
 * or several, has its own heading back. A title a person set stays.
 */
async function titleByCase(
  documentId: string,
  read: Pick<CasesRead, 'cases' | 'anyTitle'>,
): Promise<{ title: string; was: string | null } | undefined> {
  const [d] = await sql<{ title: string; set: boolean; shared: boolean; from: string | null; was: string | null }[]>`
    select d.title, v.meta -> 'titles' ->> 'from' as from, v.meta -> 'titles' ->> 'was' as was,
           exists (select 1 from document_overrides o where o.document_id = d.id and o.field = 'title') as set,
           -- Shared with a source as it is called, or as it was before its case gave it a name.
           exists (select 1 from documents x join document_versions y on y.id = x.current_version_id
                   where x.id <> d.id and (x.title_norm = d.title_norm or y.meta -> 'titles' ->> 'was' = d.title)) as shared
    from documents d join document_versions v on v.id = d.current_version_id where d.id = ${documentId}`;
  if (!d || d.set) return undefined;
  const byCase = d.from === 'case';
  const [c, ...others] = read.cases;
  if (!c || others.length || c.listed) return byCase && d.was ? { title: d.was, was: null } : undefined;
  if (!(read.anyTitle || d.shared || byCase)) return undefined;
  const title = words.note.ofCase(c.title, c.raised_by, c.raised_on);
  return normName(title) === normName(d.title) ? undefined : { title, was: d.was ?? d.title };
}

export async function queueRecords(documentId: string, scope: string | null): Promise<void> {
  await enqueue('records', documentId, { documentId }, { priority: BAND.plan, scope });
}

/** Current editions never read for cases, or read by an older reading: some a round, the newest first. */
export async function queueDueRecords(most = DUE_PER_ROUND): Promise<number> {
  const due = await sql<{ id: string; collection_id: string }[]>`
    select d.id, d.collection_id from documents d left join record_readings r on r.version_id = d.current_version_id
    where d.current_version_id is not null and (r.version_id is null or r.reading < ${CASES_READING})
      and not exists (select 1 from tasks q where q.kind = 'records' and q.key = d.id and (q.status in ('queued', 'running') or q.finished_at > now() - interval '1 day'))
    order by d.created_at desc limit ${most}`;
  for (const d of due)
    await enqueue(
      'records',
      d.id,
      { documentId: d.id },
      { priority: BAND.upkeep, scope: d.collection_id, maxAttempts: 2 },
    );
  return due.length;
}
