/**
 * Where a file stands, in one word, for the files page and the document page:
 *
 *   queued           waiting to be read
 *   extracting       being read (the parser, then the pictures)
 *   ocr_in_progress  being read, and the vision model is reading its pages or pictures now
 *   ok               read in full
 *   partial          read, with something left out or read less well (also: pages that
 *                    are pictures of text no vision model has read, needs_ocr)
 *   encrypted        password-protected or access-restricted
 *   unsupported      taken in, but this server cannot read it now
 *   failed           could not be read
 *
 * The first three come from the task queue, the rest from the version's extraction
 * status (parse/status.ts), which stays beside it with the reason and the counts. A file
 * being read again shows the queue's word until the new reading is done. No percentage
 * is given: how long reading takes depends on the file more than on how far it has got.
 */
import { sql } from '../db.ts';
import type { Extraction } from '../parse/types.ts';

export type ProcessingState =
  'queued' | 'extracting' | 'ocr_in_progress' | 'ok' | 'partial' | 'encrypted' | 'unsupported' | 'failed';

export interface StateInputs {
  /** document_versions.status */
  status: string;
  extraction: Extraction | null;
  /** The status of the version's parse task waiting or running, if any ('queued' | 'running'). */
  parse_task?: string | null;
  /** What the agent running that task says it is doing (agents.state): 'looking' while the vision model reads. */
  parse_activity?: string | null;
}

export function processingState(v: StateInputs): ProcessingState {
  if (v.parse_task === 'running') return v.parse_activity === 'looking' ? 'ocr_in_progress' : 'extracting';
  if (v.parse_task === 'queued') return 'queued';
  const e = v.extraction?.status;
  if (v.status === 'failed') return e === 'encrypted' || e === 'unsupported' ? e : 'failed';
  // Taken in and not read yet, with no task to read it (it is created with the version): waiting all the same.
  if (v.status === 'uploaded') return 'queued';
  if (e === 'partial' || e === 'needs_ocr') return 'partial';
  if (e === 'encrypted' || e === 'unsupported' || e === 'failed') return e;
  // Read before extraction statuses were recorded, and read without complaint.
  return 'ok';
}

/** The columns `processingState` needs, as a fragment for a query over document_versions aliased `v`. */
export const stateColumns = () => sql`
  (select t.status from tasks t where t.kind = 'parse' and t.key = v.id and t.status in ('queued', 'running') order by t.status = 'running' desc limit 1) as parse_task,
  (select a.state from tasks t join agents a on a.task_id = t.id where t.kind = 'parse' and t.key = v.id and t.status = 'running' limit 1) as parse_activity`;
