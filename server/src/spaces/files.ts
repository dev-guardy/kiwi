/**
 * Where the files of a space stand, for whoever put them there: waiting, being read, ready to be asked about, or not
 * readable and why. A file is ready once what it says is found by search; the pages the agents write from it come
 * after, and are said apart (`writing`).
 */
import { sql } from '../db.ts';
import { processingState, stateColumns } from '../ingest/state.ts';
import type { Extraction } from '../parse/types.ts';

export type FileState = 'waiting' | 'reading' | 'ready' | 'partly' | 'failed';

/** A file of the same source put in before or beside the one in force: an earlier edition, or the same text in another format. */
export interface EarlierFile {
  version_id: string;
  filename: string;
  format: string | null;
  bytes: number;
  added_at: Date;
}

export interface SpaceFile {
  /** The edition in force, or the file handed in while it is no source yet. */
  version_id: string;
  document_id: string | null;
  title: string;
  filename: string;
  format: string | null;
  bytes: number;
  added_at: Date;
  added_by: string | null;
  added_by_id: string | null;
  folder_id: string | null;
  state: FileState;
  /** For 'partly' and 'failed': the reading's own word for why (parse/status.ts), for the client to put into words. */
  reason: string | null;
  extraction: Extraction | null;
  /** Its pages are still being written. */
  writing: boolean;
  pages: number;
  /** The page about the file, where it is written. */
  article_id: string | null;
  /** What was put in and is not in force: nobody's file goes out of sight because a later edition of it came. */
  earlier: EarlierFile[];
}

interface Row {
  version_id: string;
  document_id: string | null;
  title: string | null;
  filename: string;
  format: string | null;
  bytes: string | null;
  added_at: Date;
  added_by: string | null;
  added_by_id: string | null;
  folder_id: string | null;
  status: string;
  extraction: Extraction | null;
  parse_task: string | null;
  parse_activity: string | null;
  linking: boolean;
  indexing: string | null;
  writing: boolean;
  pages: number;
  article_id: string | null;
  earlier: (Omit<EarlierFile, 'added_at'> & { added_at: string })[] | null;
}

/** Pure: one word for a file from where its reading, its linking and its entry in the index stand. */
export function fileState(
  r: Pick<Row, 'status' | 'extraction' | 'parse_task' | 'parse_activity' | 'document_id' | 'linking' | 'indexing'>,
): FileState {
  const read = processingState(r);
  if (read === 'queued') return 'waiting';
  if (read === 'extracting' || read === 'ocr_in_progress') return 'reading';
  if (read === 'failed' || read === 'encrypted' || read === 'unsupported') return 'failed';
  // Read, and not a source yet or not in the index yet: nobody could find what it says.
  if (!r.document_id || r.linking) return 'reading';
  if (r.indexing === 'failed') return 'failed';
  if (r.indexing) return 'reading';
  return read === 'partial' ? 'partly' : 'ready';
}

/** Whether nobody could ask about this file yet, and somebody will be able to. */
export const underWay = (f: Pick<SpaceFile, 'state'>): boolean => f.state === 'waiting' || f.state === 'reading';

export async function filesOf(spaceId: string, limit = 1000): Promise<SpaceFile[]> {
  const rows = await sql<Row[]>`
    select v.id as version_id, v.document_id, coalesce(d.title, v.title) as title, v.filename, v.format, v.bytes::text as bytes,
           v.created_at as added_at, (select u.name from users u where u.id = v.uploaded_by) as added_by, v.uploaded_by as added_by_id,
           coalesce(d.folder_id, v.folder_id) as folder_id, v.status, v.extraction, ${stateColumns()},
           exists (select 1 from tasks t where t.kind = 'link' and t.key = v.id and t.status in ('queued', 'running')) as linking,
           (select t.status from tasks t where t.kind = 'index_document' and t.key = v.document_id and t.status in ('queued', 'running', 'failed')
              order by t.status = 'failed' limit 1) as indexing,
           v.document_id is not null and (
             exists (select 1 from tasks t where t.kind = 'plan' and t.key = v.document_id and t.status in ('queued', 'running'))
             or exists (select 1 from topics p join tasks t on t.kind = 'write' and t.key = p.id and t.status in ('queued', 'running')
                        where p.document_id = v.document_id and p.status = 'active')) as writing,
           (select count(*)::int from topics p join articles a on a.topic_id = p.id
              where p.document_id = v.document_id and p.status = 'active' and a.status <> 'retired' and a.current_revision_id is not null) as pages,
           (select a.id from topics p join articles a on a.topic_id = p.id
              where p.document_id = v.document_id and p.kind = 'doc' and p.status = 'active' and a.status <> 'retired' and a.current_revision_id is not null
              limit 1) as article_id,
           (select json_agg(json_build_object('version_id', e.id, 'filename', e.filename, 'format', e.format, 'bytes', e.bytes, 'added_at', e.created_at)
                            order by e.version_seq desc nulls last, e.created_at desc)
              from document_versions e where e.document_id = v.document_id and e.id <> v.id) as earlier
    from document_versions v left join documents d on d.id = v.document_id
    where v.collection_id = ${spaceId} and (v.document_id is null or d.current_version_id = v.id)
    order by v.created_at desc, v.id limit ${limit}`;
  return rows.map((r) => {
    const state = fileState(r);
    return {
      version_id: r.version_id,
      document_id: r.document_id,
      title: r.title?.trim() || r.filename,
      filename: r.filename,
      format: r.format,
      bytes: Number(r.bytes ?? 0),
      added_at: r.added_at,
      added_by: r.added_by,
      added_by_id: r.added_by_id,
      folder_id: r.folder_id,
      state,
      reason:
        state === 'failed' && r.document_id && r.indexing === 'failed'
          ? 'index'
          : state === 'failed' || state === 'partly'
            ? (r.extraction?.reason ?? r.extraction?.status ?? null)
            : null,
      extraction: r.extraction,
      writing: r.writing,
      pages: r.pages,
      article_id: r.article_id,
      earlier: (r.earlier ?? []).map((e) => ({ ...e, bytes: Number(e.bytes), added_at: new Date(e.added_at) })),
    };
  });
}

/** How many files of each state a space holds, and since when nothing in it waits to be read. */
export interface SpaceCount {
  files: number;
  /** Files a later one took the place of, which the space still holds. */
  earlier: number;
  waiting: number;
  reading: number;
  ready: number;
  partly: number;
  failed: number;
  /** Files whose pages are still being written. */
  writing: number;
  bytes: number;
  /** When a file was last put in, or read. */
  changed_at: Date | null;
}

export const countFiles = (files: SpaceFile[]): SpaceCount => ({
  files: files.length,
  earlier: files.reduce((n, f) => n + f.earlier.length, 0),
  waiting: files.filter((f) => f.state === 'waiting').length,
  reading: files.filter((f) => f.state === 'reading').length,
  ready: files.filter((f) => f.state === 'ready').length,
  partly: files.filter((f) => f.state === 'partly').length,
  failed: files.filter((f) => f.state === 'failed').length,
  writing: files.filter((f) => f.writing).length,
  bytes: files.reduce((n, f) => n + f.bytes, 0),
  changed_at: files.reduce<Date | null>((at, f) => (!at || f.added_at > at ? f.added_at : at), null),
});

/** How many files a space holds, against how many it may (spaces/store.ts, SpaceRules.files). */
export async function fileCount(spaceId: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    select (select count(*) from documents where collection_id = ${spaceId})::int
         + (select count(*) from document_versions where collection_id = ${spaceId} and document_id is null and status <> 'failed')::int as n`;
  return r?.n ?? 0;
}
