/**
 * Passage flags, extraction status and printed page numbers for versions read before they
 * existed (cli quality backfill).
 *
 * The stored original is read again, in a process of its own and with the same limits as
 * the first time, and the pictures are given the readings already kept (no model is asked;
 * nothing new is stored). What that reading finds is mapped onto the passages the version
 * already has, by their place and their text: passage text, keys, ids and ordinals are not
 * touched, so citations stay valid. Where the original cannot be read again (gone, beyond
 * a limit, a converter missing), flags come from the stored passages alone: rows of numbers
 * without their table in a PDF, pictures with no reading.
 *
 * A version is taken when its extraction does not say how its flags were found
 * (extraction.quality); versions whose intake record is missing get the one the migration
 * gives (029). Run it again and it does nothing for versions already done.
 */
import { sql } from '../db.ts';
import { parseIsolated } from '../parse/isolate.ts';
import {
  numberRuns,
  numbersWithoutTable,
  type PassageLike,
  type PassageQuality,
  passageCounts,
  passageFlags,
} from '../parse/quality.ts';
import type { FileFormat } from '../parse/registry.ts';
import { extractionOf } from '../parse/status.ts';
import type { Extraction, Line } from '../parse/types.ts';
import { getFile } from '../storage.ts';
import { errorMessage } from '../util/log.ts';
import { readFigures } from './figures.ts';
import { storePageLabels, storeQuality } from './passage-quality.ts';

export interface BackfillOptions {
  collectionId?: string;
  versionIds?: string[];
  /** Compute and report, write nothing. */
  dryRun?: boolean;
  /** At most so many versions in one run. */
  limit?: number;
  /** Read the original again even for versions whose flags were found already. */
  again?: boolean;
  onVersion?: (r: BackfillVersion) => void;
}

export interface BackfillVersion {
  version_id: string;
  filename: string;
  format: string;
  /** How the flags were found this time. */
  from: 'reparse' | 'stored' | 'none';
  passages: number;
  flagged: number;
  flags: Record<string, number>;
  /** The extraction status stored (kept when the version had one), and its reason. */
  status?: string;
  reason?: string;
  /** Pages given a printed number. */
  page_labels?: number;
  /** Why the original could not be read again. */
  error?: string;
}

export interface BackfillResult {
  versions: BackfillVersion[];
  intake_filled: number;
  dry_run: boolean;
}

interface VersionRow {
  id: string;
  filename: string;
  format: FileFormat;
  storage_key: string;
  extraction: Extraction | null;
  page_labels: Array<string | null> | null;
}

/** What the passages of a version are: its draft while it is not yet linked, its stored passages after. */
type Stored = PassageLike & { tokens: number };

async function passagesOf(versionId: string): Promise<Stored[]> {
  type Row = {
    ordinal: number;
    text: string;
    tokens: number | null;
    page_start: number | null;
    page_end: number | null;
    media_id: string | null;
  };
  const [draft] = await sql<
    { segments: Array<Omit<Row, 'media_id'> & { media?: { hash: string } }> }[]
  >`select segments from version_drafts where version_id = ${versionId}`;
  const rows: Row[] = draft
    ? draft.segments.map((s) => ({ ...s, media_id: s.media?.hash ?? null }))
    : await sql<Row[]>`
        select vs.ordinal, s.text, s.tokens, vs.page_start, vs.page_end, s.media_id
          from version_segments vs join segments s on s.id = vs.segment_id
         where vs.version_id = ${versionId} order by vs.ordinal`;
  return rows.map((r) => ({
    ordinal: r.ordinal,
    text: r.text,
    tokens: r.tokens ?? 0,
    ...(r.page_start ? { page_start: r.page_start, page_end: r.page_end ?? r.page_start } : {}),
    ...(r.media_id ? { media: { hash: r.media_id } } : {}),
  }));
}

/** Flags from the stored passages alone: rows of numbers without their table (PDF), pictures nobody read. */
async function storedFlags(v: VersionRow, passages: PassageLike[]): Promise<Map<number, PassageQuality>> {
  const lines: Line[] = [];
  if (v.format === 'pdf') {
    // A passage's lines were joined into paragraphs: a row of numbers is a line of its own, or a run of numbers inside one.
    for (const p of passages)
      for (const t of p.text.split('\n')) {
        if (t.trimStart().startsWith('|')) continue;
        for (const row of numbersWithoutTable(t) ? [t] : numberRuns(t))
          lines.push({ text: row, ...(p.page_start ? { page: p.page_start } : {}), quality: ['table_flattened'] });
      }
  }
  const hashes = [...new Set(passages.flatMap((p) => (p.media ? [p.media.hash] : [])))];
  if (hashes.length) {
    const unread = await sql<{ id: string }[]>`select id from media where id = any(${hashes}) and reading is null`;
    for (const { id } of unread) lines.push({ text: '', figure: { hash: id, mime: '', width: 0, height: 0 } });
  }
  return passageFlags(lines, passages, { unit: undefined, at: {} });
}

/** The stored extraction, with what it did not record filled in from the new reading; flag counts replaced. */
function merged(
  old: Extraction | null,
  found: Extraction | undefined,
  flags: Map<number, PassageQuality>,
  how: 'reparse' | 'stored',
): Extraction | null {
  // A status already stored is kept, with its reason: the passages were made by that reading.
  const base = old ?? found;
  if (!base) return null;
  const counts = Object.fromEntries(
    Object.entries({ ...(found?.counts ?? {}), ...(old?.counts ?? {}) }).filter(([k]) => !k.startsWith('passages_')),
  );
  return {
    ...base,
    counts: { ...counts, ...passageCounts(flags) },
    ...((base.unit ?? found?.unit) ? { unit: base.unit ?? found?.unit } : {}),
    ...((base.at ?? found?.at) ? { at: base.at ?? found?.at } : {}),
    ...((base.removed ?? found?.removed) ? { removed: base.removed ?? found?.removed } : {}),
    quality: how,
  };
}

export async function backfillQuality(opts: BackfillOptions = {}): Promise<BackfillResult> {
  const dry = !!opts.dryRun;
  const inScope = sql`${opts.collectionId ? sql`and collection_id = ${opts.collectionId}` : sql``} ${opts.versionIds?.length ? sql`and id = any(${opts.versionIds})` : sql``}`;

  // The intake record of versions taken in by code that did not write it, as the migration wrote it (029).
  const intakeSql = sql`
    set intake = jsonb_build_object('filename', filename, 'bytes', bytes, 'sha256', sha256, 'received_at', created_at,
                                    'uploaded_by', uploaded_by, 'format', format, 'recorded', 'after')
    where intake is null ${inScope}`;
  const intakeFilled = dry
    ? (await sql<{ n: number }[]>`select count(*)::int as n from document_versions where intake is null ${inScope}`)[0]!
        .n
    : (await sql`update document_versions ${intakeSql}`).count;

  const versions = await sql<VersionRow[]>`
    select id, filename, format, storage_key, extraction, page_labels from document_versions
     where status not in ('uploaded', 'failed') ${inScope}
       ${opts.again ? sql`` : sql`and (extraction is null or extraction->>'quality' is null)`}
       and (exists (select 1 from version_drafts d where d.version_id = document_versions.id)
            or exists (select 1 from version_segments vs where vs.version_id = document_versions.id))
       and not exists (select 1 from tasks t where t.kind = 'parse' and t.key = document_versions.id and t.status in ('queued', 'running'))
     order by created_at
     ${opts.limit ? sql`limit ${opts.limit}` : sql``}`;

  const out: BackfillVersion[] = [];
  for (const v of versions) {
    const passages = await passagesOf(v.id);
    let flags: Map<number, PassageQuality>;
    let found: Extraction | undefined;
    let labels: Array<string | null> | undefined;
    let how: 'reparse' | 'stored';
    let error: string | undefined;
    try {
      const read = await parseIsolated(new Uint8Array(await getFile(v.storage_key)), v.format);
      const seen = await readFigures(read, { title: v.filename, taskId: `backfill_${v.id}`, keptOnly: true });
      found = extractionOf(read, seen.stats, {
        segments: passages.length,
        tokens: passages.reduce((n, p) => n + p.tokens, 0),
      });
      flags = passageFlags(seen.lines, passages, found);
      labels = read.pageLabels;
      how = 'reparse';
    } catch (e) {
      error = errorMessage(e).slice(0, 300);
      flags = await storedFlags(v, passages);
      how = 'stored';
    }
    const extraction = merged(v.extraction, found, flags, how);
    const counts = passageCounts(flags);
    const setLabels = !v.page_labels && labels?.some((l) => l) ? labels : undefined;
    if (!dry) {
      await sql.begin(async (tx) => {
        await storeQuality(tx, v.id, flags);
        if (extraction)
          await tx`update document_versions set extraction = ${tx.json(extraction as never)} where id = ${v.id}`;
        if (setLabels) await storePageLabels(tx, v.id, setLabels);
      });
    }
    const r: BackfillVersion = {
      version_id: v.id,
      filename: v.filename,
      format: v.format,
      from: passages.length ? how : 'none',
      passages: passages.length,
      flagged: flags.size,
      flags: Object.fromEntries(
        Object.entries(counts)
          .filter(([k]) => k !== 'passages_flagged')
          .map(([k, n]) => [k.replace(/^passages_/, ''), n]),
      ),
      ...(extraction ? { status: extraction.status, ...(extraction.reason ? { reason: extraction.reason } : {}) } : {}),
      ...(setLabels ? { page_labels: setLabels.filter((l) => l).length } : {}),
      ...(error ? { error } : {}),
    };
    out.push(r);
    opts.onVersion?.(r);
  }
  return { versions: out, intake_filled: intakeFilled, dry_run: dry };
}
