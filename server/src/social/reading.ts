/**
 * A passage read off a picture is a machine's reading of it, not the source. The vision model can misread a name, a
 * figure, a letter (a screenshot's agency name was once read as another body's name, and the agent answering a
 * person who said so held the person to the misreading). So when a person says such a passage is wrong, the agent
 * looks at the picture again (llm/vision.ts, recheckReading), and the picture decides, not the reading:
 *
 * - where the picture bears the person out, the misread words are corrected in the kept reading (ingest/reading-fixes.ts),
 *   the file is read again from it (ingest/retry.ts), and its passages and the pages written from them follow;
 * - where it bears the reading out, the agent answering is told what the picture prints there.
 *
 * Which passages are readings: every passage of a picture uploaded on its own (it was read as a page), and a figure's
 * own passage. A passage of a scanned page inside a longer file is not looked at again here.
 */
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { applyFixes, changes, fixedReading, fixesFor, type ReadingFix } from '../ingest/reading-fixes.ts';
import { retryExtraction } from '../ingest/retry.ts';
import { recheckReading, visionEnabled } from '../llm/vision.ts';
import { getFile } from '../storage.ts';
import { log } from '../util/log.ts';

export interface Looked {
  /** What the picture prints where the person pointed. */
  printed: string;
  /** The picture bears the reading out. */
  right: boolean;
  /** Misread words were corrected in the reading, and the file is being read again. */
  corrected: boolean;
}

type Reading =
  { kind: 'page'; lines: string[]; figures: string[] } | { kind: string; description: string; text: string };

/** The first of these passages that was read off a picture, with the picture and the edition it is part of. */
async function readOffPicture(ids: string[]): Promise<{ text: string; mediaId: string; versionId: string } | null> {
  if (ids.length === 0) return null;
  const rows = await sql<
    {
      id: string;
      text: string;
      kind: string;
      media_id: string | null;
      version_id: string | null;
      whole: string | null;
    }[]
  >`
    select s.id, s.text, s.kind, s.media_id, d.current_version_id as version_id,
           -- A picture uploaded on its own: the picture it was read from, kept as its figure passage.
           case when v.format = 'image' then (
             select f.media_id from version_segments vs join segments f on f.id = vs.segment_id
             where vs.version_id = v.id and f.kind = 'figure' and f.media_id is not null order by vs.ordinal limit 1)
           end as whole
    from segments s join documents d on d.id = s.document_id
    left join document_versions v on v.id = d.current_version_id
    where s.id = any(${ids})`;
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    const mediaId = r?.kind === 'figure' ? r.media_id : r?.whole;
    if (r?.version_id && mediaId) return { text: r.text, mediaId, versionId: r.version_id };
  }
  return null;
}

/** Whether two looks found the same misreading, whichever of them took in a word more around it. */
const agrees = (f: ReadingFix, others: readonly ReadingFix[]): boolean =>
  others.some(
    (g) => changes(g) && (applyFixes(f.misread, [g]) === f.printed || applyFixes(g.misread, [f]) === g.printed),
  );

/**
 * Look at the picture a disputed passage was read off. Null when none of `passageIds` was read off a picture (or no
 * vision model is set, or the look failed): the comment is then checked against the passages as they are.
 */
export async function lookAgain(
  comment: { id: string; body: string },
  passageIds: string[],
  taskId: string,
): Promise<Looked | null> {
  if (!visionEnabled()) return null;
  const at = await readOffPicture([...new Set(passageIds)]);
  if (!at) return null;
  const [m] = await sql<{ mime: string; storage_key: string; reading: Reading | null }[]>`
    select mime, storage_key, reading from media where id = ${at.mediaId}`;
  if (!m) return null;
  const image = { mime: m.mime, data: new Uint8Array(await getFile(m.storage_key)) };
  const seen = await recheckReading(image, at.text, comment.body, taskId).catch((e: unknown) => {
    log.warn('picture not looked at again', { media: at.mediaId.slice(0, 12), error: String(e).slice(0, 200) });
    return null;
  });
  if (!seen) return null;
  // The picture decides by what it prints, not by the model's word for it: a look that copies the place as the passage
  // has it ("300여 명" for "300여 명") bears the reading out, whatever it called it.
  const found = seen.reading_right ? [] : seen.fixes.filter((f) => changes(f) && at.text.includes(f.misread));
  if (found.length === 0) return { printed: seen.printed, right: true, corrected: false };
  // A picture is kept once, whoever's file it is in, and its reading is read by the readers of every one of them: what
  // one person wrote decides nothing there. A misreading is corrected only where a second look at the same place, shown
  // the reading and not the person's words, finds the same.
  const blind = await recheckReading(
    image,
    at.text,
    prompts.vision.recheck.place(found.map((f) => f.misread)),
    taskId,
  ).catch(() => null);
  const said = blind && !blind.reading_right ? found.filter((f) => agrees(f, blind.fixes)) : [];
  if (said.length === 0) return { printed: blind?.printed || seen.printed, right: true, corrected: false };
  // What the kept reading says now: the misread words are corrected where it still says them.
  const r = m.reading;
  const texts = !r ? [] : 'lines' in r ? [...r.lines, ...r.figures] : [r.text, r.description];
  const at_ = new Date().toISOString();
  const fixes: ReadingFix[] = fixesFor(
    texts,
    said.map((f) => ({ misread: f.misread, printed: f.printed, comment: comment.id, at: at_ })),
  );
  if (r && fixes.length) {
    await sql`update media set reading = ${sql.json(fixedReading(r as never, fixes) as never)} where id = ${at.mediaId}`;
    await retryExtraction([at.versionId]);
    log.info('reading corrected from a second look', { media: at.mediaId.slice(0, 12), fixes: fixes.length });
  }
  return { printed: seen.printed, right: false, corrected: fixes.length > 0 };
}
