/**
 * Pictures read again in place, after the way they are read changed (FIGURE_READING, ingest/figures.ts), without
 * parsing any file again.
 *
 * A picture's passage keeps its place and takes the words of the new reading, and the pages written from it are told
 * (as when its file is read again, ingest/link-task.ts): a table set as a small picture was once read with two of its
 * rows run together and every figure beside the wrong name, and a page and every answer gave those figures out. One
 * now read as decoration (a cover, a logo, a stamp, a heading set as a picture) stays where it is in its document and
 * is no longer found, shown beside an answer or given to a writer (material = false, search/indexer.ts). The new
 * reading is kept with the picture, and the next reading of the file takes it from there.
 *
 * The patrol does a few each round (compile/patrol.ts); `cli figures` does all of them at once.
 */
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { type FigureReading, looksDecorative, readFigure, visionEnabled } from '../llm/vision.ts';
import { indexDocument, refreshIndices } from '../search/indexer.ts';
import { figureTextReread, withoutFigureMark } from '../segment/segmenter.ts';
import { getFile } from '../storage.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage } from '../util/log.ts';
import { estimateTokens } from '../util/text.ts';
import { FIGURE_READING } from './figures.ts';
import { fixedReading, fixesFor, type ReadingFix } from './reading-fixes.ts';

/** How much of the passages on either side goes with a picture: about what a first reading is given. */
const BEFORE_CHARS = 700;
const AFTER_CHARS = 400;

export interface RereadResult {
  /** Pictures read with older instructions, still offered. */
  due: number;
  read: number;
  decoration: number;
  /** Passages whose words the new reading changed. */
  changed: number;
  failed: number;
  /** Documents with a passage changed or a picture no longer offered, indexed again. */
  documents: number;
}

/** The text a picture stood among: the end of what comes before it and the start of what follows. */
export function contextOf(before: readonly string[], after: readonly string[], here: string): string {
  const tail = before.join('\n').slice(-BEFORE_CHARS);
  const head = after.join('\n').slice(0, AFTER_CHARS);
  return [tail, here, head].filter(Boolean).join('\n');
}

/**
 * `dry`: count what is due and ask no model. `again`: every photo and document picture looked at again, those looked at
 * before too (a better question). `most`: this many at the most. `say`: a line for each picture read.
 */
export async function rereadFigures(
  opts: { dry?: boolean; again?: boolean; most?: number; say?: (line: string) => void } = {},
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
      reading: FigureReading & { fixes?: ReadingFix[] };
    }[]
  >`
    select distinct on (m.id) m.id as media_id, m.mime, m.storage_key, d.title, s.text, vs.version_id, vs.ordinal, m.reading
    from segments s join media m on m.id = s.media_id join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where s.kind = 'figure' and s.material and m.reading is not null and m.reading->>'kind' <> 'page'
      and (coalesce((m.reading->>'v')::int, 1) < ${FIGURE_READING}
           or (m.reading->>'kind' in ('photo', 'document') and (${!!opts.again} or coalesce((m.reading->>'checked')::boolean, false) = false)))
    order by m.id, d.id`;
  const result: RereadResult = { due: due.length, read: 0, decoration: 0, changed: 0, failed: 0, documents: 0 };
  if (opts.dry || due.length === 0) return result;
  if (!visionEnabled()) throw new Error('no vision model is configured (VISION_MODEL)');

  const touched = new Set<string>();
  // A few of them are any few: pictures that cannot be read do not keep the rest waiting behind them.
  const now = opts.most === undefined ? due : due.sort(() => Math.random() - 0.5).slice(0, opts.most);
  await mapLimit(now, config.vision.concurrency, async (f) => {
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
      // What people corrected in the reading before stays corrected (reading-fixes.ts).
      const fixes = f.reading.fixes ?? [];
      const reading: FigureReading & { fixes?: ReadingFix[] } = {
        ...(fixes.length ? fixedReading(read, fixesFor([read.text, read.description], fixes)) : read),
        ...(decorative ? { kind: 'decoration' as const } : {}),
        v: FIGURE_READING,
        checked: true,
        ...(fixes.length ? { fixes } : {}),
      };
      await sql`update media set reading = ${sql.json(reading as never)}, read_model = ${fresh ? sql`read_model` : (config.vision.model ?? null)} where id = ${f.media_id}`;
      result.read++;
      if (reading.kind === 'decoration') {
        result.decoration++;
        const docs = await sql<{ document_id: string }[]>`
          update segments set material = false where media_id = ${f.media_id} and kind = 'figure' and material
          returning document_id`;
        for (const d of docs) touched.add(d.document_id);
      } else if (!fresh) {
        const docs = await takeReading(f.media_id, f.reading, reading);
        result.changed += docs.length;
        for (const d of docs) touched.add(d);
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

/** The figures in a text, in their order of size as words: what a description says that can be right or wrong. */
const figuresIn = (text = ''): string => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join(' ');
const lettersIn = (text = ''): string => text.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/**
 * Whether a new reading tells a page anything: other letters or figures than the old one. Another way of saying what
 * is seen does not, nor does a photo's, whose words are only that. Pure.
 */
export function saysOtherwise(was: Partial<FigureReading>, now: FigureReading): boolean {
  if (was.kind === 'photo' && now.kind === 'photo') return false;
  return lettersIn(was.text) !== lettersIn(now.text) || figuresIn(was.description) !== figuresIn(now.description);
}

/**
 * A picture's passages with its new reading in place of the old one. The pages that cite one are told where it says
 * something else than before; those that only had it among their material are not written again for it. Returns the
 * source of each passage changed. A reading much shorter than the one kept is not taken, as when a file is read again.
 */
async function takeReading(mediaId: string, was: FigureReading, now: FigureReading): Promise<string[]> {
  const rows = await sql<{ id: string; document_id: string; text: string; version_id: string }[]>`
    select s.id, s.document_id, s.text, d.current_version_id as version_id
    from segments s join documents d on d.id = s.document_id
    where s.media_id = ${mediaId} and s.kind = 'figure'`;
  const changed: string[] = [];
  for (const row of rows) {
    const text = figureTextReread(row.text, was, now);
    if (!text || text === row.text || text.length * 2 < row.text.length) continue;
    await sql.begin(async (tx) => {
      await tx`update segments set text = ${text}, tokens = ${estimateTokens(text)} where id = ${row.id}`;
      if (saysOtherwise(was, now))
        await tx`
          update topics t set dirty = true, updated_at = now(),
            dirty_reasons = dirty_reasons || ${tx.json([{ type: 'figure_read', to: row.id, version_id: row.version_id }] as never)}
          where t.status = 'active' and exists (
            select 1 from articles a join citations c on c.revision_id = a.current_revision_id
            where a.topic_id = t.id and a.status <> 'retired' and c.segment_id = ${row.id})`;
    });
    changed.push(row.document_id);
  }
  return changed;
}
