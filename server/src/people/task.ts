/**
 * The 'people' task: a source's current edition read for who works where and who does what (read.ts), kept in place of
 * what an earlier reading or edition left. Queued when a source is linked, and by the patrol for editions read by an
 * older reading or never (`queueDuePeople`).
 */
import { sql } from '../db.ts';
import type { DocumentProfile } from '../ingest/profile.ts';
import { SHEETS } from '../tables/whole.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { shortHash } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { forgetKept } from '../util/scoped.ts';
import { normForHash } from '../util/text.ts';
import { asOf, dateOf } from './date.ts';
import { learnForms } from './forms.ts';
import { listedIn } from './listed.ts';
import { PEOPLE_READING, type ReadPassage, readPeople } from './read.ts';
import type { Row } from './resolve.ts';
import type { Said } from './said.ts';

/** Editions queued for a first reading in one round of upkeep. */
const DUE_PER_ROUND = 20;
const ROWS_AT_ONCE = 500;

export async function peopleTask(payload: Record<string, unknown>, task: { id?: string } = {}): Promise<unknown> {
  const documentId = String(payload.documentId);
  const [d] = await sql<
    { version_id: string | null; title: string; filename: string; format: string; profile: DocumentProfile | null }[]
  >`
    select d.current_version_id as version_id, d.title, v.filename, v.format, p.profile
    from documents d left join document_versions v on v.id = d.current_version_id
    left join document_profiles p on p.version_id = v.id where d.id = ${documentId}`;
  if (!d?.version_id) return { skipped: 'no current edition' };
  const versionId = d.version_id;
  const passages = await sql<ReadPassage[]>`
    select vs.segment_id, vs.ordinal, s.kind, vs.label, vs.path, s.text, s.tokens, vs.page_start
    from version_segments vs join segments s on s.id = vs.segment_id where vs.version_id = ${versionId} order by vs.ordinal`;
  const date = dateOf(d.profile);
  const { said, unread } = await readPeople(
    {
      title: d.title,
      file: d.filename,
      issuer: d.profile?.issuer?.value,
      date,
      sheets: SHEETS.includes(d.format),
    },
    passages,
    task.id,
  );
  if (unread)
    log.warn('a source is longer than is read of one for its people', { document: documentId, passages: unread });
  const rows = rowsOf(documentId, said);
  await sql.begin(async (tx) => {
    await tx`delete from people_said where document_id = ${documentId}`;
    for (let i = 0; i < rows.length; i += ROWS_AT_ONCE)
      await tx`insert into people_said ${tx(
        rows.slice(i, i + ROWS_AT_ONCE).map((r, k) => ({
          document_id: documentId,
          id: idIn(r),
          version_id: versionId,
          ordinal: i + k,
          kind: r.kind,
          segment_id: r.said.segment_id,
          said: tx.json(r.said as never),
        })),
      )}`;
    await tx`
      insert into people_readings (version_id, reading, found, unread, as_of)
      values (${versionId}, ${PEOPLE_READING}, ${rows.length}, ${unread}, ${asOf(said.as_of)})
      on conflict (version_id) do update set reading = excluded.reading, found = excluded.found, unread = excluded.unread,
        as_of = excluded.as_of, read_at = now()`;
  });
  await learnForms(
    said.seats.flatMap((s) => [s.person, ...s.also].filter((n): n is string => !!n)),
    task.id,
  );
  forgetKept();
  await tellAnew(
    documentId,
    passages.map((p) => p.segment_id),
  );
  return {
    seats: said.seats.length,
    units: said.units.length,
    roles: said.roles.length,
    duties: said.duties.length,
    unread,
  };
}

/**
 * The overview of a source that lists people, written again where it was written before that was known: from an earlier
 * version of this program, or while the source was being read. Written since, its inputs are the same and nothing is done.
 */
async function tellAnew(documentId: string, segmentIds: string[]): Promise<void> {
  if (!(await listedIn(segmentIds)).size) return;
  const [page] = await sql<{ topic_id: string }[]>`
    select t.id as topic_id from topics t join articles a on a.topic_id = t.id and a.status <> 'retired'
    where t.document_id = ${documentId} and t.kind = 'doc' and t.status = 'active' limit 1`;
  if (page) await enqueueWrite(page.topic_id, {}, { band: BAND.upkeep });
}

const idIn = (r: Row) => r.id.slice(r.document_id.length + 1);

/**
 * What a source says as rows, each known by what it says and not by its place: read again, the same is the same, and what
 * was settled of it holds (settle.ts).
 */
export function rowsOf(documentId: string, said: Said): Row[] {
  const seen = new Map<string, number>();
  const id = (...told: Array<string | null>) => {
    const base = shortHash(told.map((t) => normForHash(t ?? '')).join('|'), 16);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${documentId}:${base}${n > 1 ? `.${n}` : ''}`;
  };
  return [
    ...said.seats.map(
      (s): Row => ({
        id: id('seat', s.person, s.units.join('>'), s.post, s.rank, s.from),
        document_id: documentId,
        kind: 'seat',
        said: s,
      }),
    ),
    ...said.units.map(
      (s): Row => ({
        id: id('unit', s.name, s.under, s.short.join(',')),
        document_id: documentId,
        kind: 'unit',
        said: s,
      }),
    ),
    ...said.roles.map((s): Row => ({ id: id('role', s.name, s.is), document_id: documentId, kind: 'role', said: s })),
    ...said.duties.map(
      (s): Row => ({
        id: id('duty', s.who, s.what, s.when),
        document_id: documentId,
        kind: 'duty',
        said: s,
      }),
    ),
  ];
}

export async function queuePeople(documentId: string, scope: string | null): Promise<void> {
  await enqueue('people', documentId, { documentId }, { priority: BAND.plan, scope });
}

/** Current editions never read for people, or read by an older reading: some a round, the newest first. */
export async function queueDuePeople(most = DUE_PER_ROUND): Promise<number> {
  const due = await sql<{ id: string; collection_id: string }[]>`
    select d.id, d.collection_id from documents d left join people_readings r on r.version_id = d.current_version_id
    where d.current_version_id is not null and (r.version_id is null or r.reading < ${PEOPLE_READING})
      and not exists (select 1 from tasks q where q.kind = 'people' and q.key = d.id and (q.status in ('queued', 'running') or q.finished_at > now() - interval '1 day'))
    order by d.created_at desc limit ${most}`;
  for (const d of due)
    await enqueue(
      'people',
      d.id,
      { documentId: d.id },
      { priority: BAND.upkeep, scope: d.collection_id, maxAttempts: 2 },
    );
  return due.length;
}
