/**
 * The office: what the agents are doing, for anyone to watch.
 *
 * Mounted at /api/agents behind the app's authentication, so a guest is welcome
 * where guests are. Names of what is being worked on are filtered per viewer in
 * agents/view.ts; nothing here decides who sees what.
 */
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  ACTIVITY_KINDS,
  type ActivityKind,
  activityOf,
  type OfficeRaw,
  officeSnapshot,
  viewOf,
  watchOffice,
} from '../agents/view.ts';
import { guestViewer, loadViewer } from '../auth/acl.ts';
import { viewerFromToken } from '../auth/session.ts';
import type { Env } from './context.ts';

export const office = new Hono<Env>();

office.get('/', async (c) => c.json(await officeSnapshot(c.get('viewer'), c.get('locale'))));

/** One agent's record of one kind (written, verified, amended, talked), a page at a time: its card's tabs. */
office.get('/:id/activity', async (c) => {
  const kind = c.req.query('kind') ?? 'written';
  if (!(ACTIVITY_KINDS as string[]).includes(kind)) return c.json({ error: 'unknown kind' }, 400);
  return c.json(
    await activityOf(c.get('viewer'), c.req.param('id'), kind as ActivityKind, {
      before: c.req.query('before') ?? null,
      limit: Number(c.req.query('limit') ?? 20),
    }),
  );
});

/** With nothing to say, the stream sends `event: beat` this often (docs/API.md). */
const HEARTBEAT_MS = 15_000;
/** A stream can stay open for hours; who the watcher is and what they may read is looked up again this often. */
const RECHECK_MS = 60_000;

office.get('/stream', (c) => {
  let viewer = c.get('viewer');
  const token = c.get('token');
  const locale = c.get('locale');
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (stream) => {
    let latest: OfficeRaw | undefined;
    let closed = false;
    let wake: (() => void) | undefined;
    const stopWatching = watchOffice((raw) => {
      latest = raw;
      wake?.();
    });
    stream.onAbort(() => {
      closed = true;
      wake?.();
    });
    try {
      await stream.writeSSE({ data: JSON.stringify(await officeSnapshot(viewer, locale)) });
      let checked = Date.now();
      while (!closed) {
        if (!latest) {
          let timer: NodeJS.Timeout | undefined;
          await new Promise<void>((resolve) => {
            wake = resolve;
            timer = setTimeout(resolve, HEARTBEAT_MS);
          });
          clearTimeout(timer);
          wake = undefined;
        }
        if (closed) break;
        if (Date.now() - checked > RECHECK_MS) {
          checked = Date.now();
          const again = viewer.guest
            ? await guestViewer()
            : token
              ? await viewerFromToken(token)
              : await loadViewer(viewer.userId);
          // Signed out or removed meanwhile: the page connects again and is told who it is now.
          if (!again) break;
          viewer = again;
        }
        if (latest) {
          const raw = latest;
          latest = undefined;
          await stream.writeSSE({ data: JSON.stringify(viewOf(raw, viewer, locale)) });
        } else {
          // A named event, not a comment: the page sees it, and can tell a quiet office from a dead connection.
          await stream.writeSSE({ event: 'beat', data: '' });
        }
      }
    } finally {
      stopWatching();
    }
  });
});
