/**
 * Pictures read again in place, after the instructions for reading them changed (FIGURE_READING,
 * ingest/figures.ts), without parsing any file again.
 *
 * No passage changes its words here. What changes is whether a picture is offered: one now read as
 * decoration (a cover, a logo, a stamp, a heading set as a picture) stays where it is in its document and
 * is no longer found, shown beside an answer or given to a writer (material = false, search/indexer.ts).
 * The new reading is kept with the picture, and the next reading of the file takes it from there.
 */
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { type FigureReading, looksDecorative, readFigure, visionEnabled } from '../llm/vision.ts';
import { indexDocument, refreshIndices } from '../search/indexer.ts';
import { withoutFigureMark } from '../segment/segmenter.ts';
import { getFile } from '../storage.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage } from '../util/log.ts';
import { FIGURE_READING } from './figures.ts';

/** How much of the passages on either side goes with a picture: about what a first reading is given. */
const BEFORE_CHARS = 700;
const AFTER_CHARS = 400;

export interface RereadResult {
  /** Pictures read with older instructions, still offered. */
  due: number;
  read: number;
  decoration: number;
  failed: number;
  /** Documents whose pictures stopped being offered, indexed again. */
  documents: number;
}

/** The text a picture stood among: the end of what comes before it and the start of what follows. */
export function contextOf(before: readonly string[], after: readonly string[], here: string): string {
  const tail = before.join('\n').slice(-BEFORE_CHARS);
  const head = after.join('\n').slice(0, AFTER_CHARS);
  return [tail, here, head].filter(Boolean).join('\n');
}

/** `dry`: count what is due and ask no model. `say`: a line for each picture read. */
/** `again`: every photo and document picture looked at again, those looked at before too (a better question). */
export async function rereadFigures(
  opts: { dry?: boolean; again?: boolean; say?: (line: string) => void } = {},
): Promise<RereadResult> {
  // Read with older instructions; or read with these as a photo or a document and not looked at again for being decoration.
  const due = await sql<
    {
      media_id: string;
      mime: string;
      storage_key: string;
      title: string;
      text: string;
      version_id: string;
      ordinal: number;
      reading: FigureReading;
    }[]
  >`
    select distinct on (m.id) m.id as media_id, m.mime, m.storage_key, d.title, s.text, vs.version_id, vs.ordinal, m.reading
    from segments s join media m on m.id = s.media_id join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where s.kind = 'figure' and s.material and m.reading is not null and m.reading->>'kind' <> 'page'
      and (coalesce((m.reading->>'v')::int, 1) < ${FIGURE_READING}
           or (m.reading->>'kind' in ('photo', 'document') and (${!!opts.again} or coalesce((m.reading->>'checked')::boolean, false) = false)))
    order by m.id, d.id`;
  const result: RereadResult = { due: due.length, read: 0, decoration: 0, failed: 0, documents: 0 };
  if (opts.dry || due.length === 0) return result;
  if (!visionEnabled()) throw new Error('no vision model is configured (VISION_MODEL)');

  const touched = new Set<string>();
  await mapLimit(due, config.vision.concurrency, async (f) => {
    try {
      const around = await sql<{ ordinal: number; text: string; kind: string }[]>`
        select vs.ordinal, s.text, s.kind from version_segments vs join segments s on s.id = vs.segment_id
        where vs.version_id = ${f.version_id} and vs.ordinal between ${f.ordinal - 3} and ${f.ordinal + 2}
        order by vs.ordinal`;
      const words = (rows: ReadonlyArray<{ text: string; kind: string }>) =>
        rows.filter((r) => r.kind !== 'figure').map((r) => r.text);
      const near = contextOf(
        words(around.filter((r) => r.ordinal < f.ordinal)),
        words(around.filter((r) => r.ordinal > f.ordinal)),
        prompts.vision.figure.here,
      );
      // The caption the file gave it is the first line of what was kept (segment/segmenter.ts, figureText).
      const caption = withoutFigureMark(f.text).split('\n')[0]?.trim() || undefined;
      // A reading made with these instructions is kept; only the second look is new.
      const fresh = (f.reading.v ?? 1) >= FIGURE_READING;
      const read = fresh
        ? f.reading
        : await readFigure(
            { mime: f.mime, data: new Uint8Array(await getFile(f.storage_key)) },
            { title: f.title, caption, near },
          );
      const decorative = await looksDecorative(read, { title: f.title, near });
      const reading: FigureReading = {
        ...read,
        ...(decorative ? { kind: 'decoration' as const } : {}),
        v: FIGURE_READING,
        checked: true,
      };
      await sql`update media set reading = ${sql.json(reading as never)}, read_model = ${fresh ? sql`read_model` : (config.vision.model ?? null)} where id = ${f.media_id}`;
      result.read++;
      if (reading.kind === 'decoration') {
        result.decoration++;
        const docs = await sql<{ document_id: string }[]>`
          update segments set material = false where media_id = ${f.media_id} and kind = 'figure' and material
          returning document_id`;
        for (const d of docs) touched.add(d.document_id);
      }
      opts.say?.(`${f.title}: ${reading.kind}${caption ? ` (${caption.slice(0, 40)})` : ''}`);
    } catch (e) {
      result.failed++;
      opts.say?.(`${f.title}: not read (${errorMessage(e).slice(0, 120)})`);
    }
  });
  for (const id of touched) await indexDocument(id, { refresh: false });
  if (touched.size) await refreshIndices();
  result.documents = touched.size;
  return result;
}
