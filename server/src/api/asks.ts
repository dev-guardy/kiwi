/**
 * Model calls made for a reader's question: the answer written above the results, and the reading of a question an
 * assistant searches with (search/plan.ts). Counted per reader, a minute at a time, so that nobody spends the model
 * without end by asking again and again in other words: a guest by address, a person by account. Past the limit an
 * answer is refused, and an assistant's search is searched as it was asked, without the model's reading.
 */
import type { Viewer } from '../auth/acl.ts';
import { config } from '../config.ts';
import { Attempts } from '../util/attempts.ts';

const WINDOW_MS = 60_000;
/** Readers remembered at once; the oldest windows are forgotten first (util/attempts.ts). */
const KEYS_MAX = 20_000;
const asked = new Attempts(WINDOW_MS, KEYS_MAX);

/** Whether this reader may have one more question read or answered by the model now; counts it if so. */
export function mayAsk(viewer: Viewer, address: string): boolean {
  const limit = viewer.guest ? config.guestAnswersPerMinute : config.memberAsksPerMinute;
  return asked.add(viewer.guest ? `guest:${address}` : `user:${viewer.userId}`) <= limit;
}
