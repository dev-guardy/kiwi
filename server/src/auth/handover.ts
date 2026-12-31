/**
 * People a trusted platform has signed in already (KIWI_SERVICE_TOKEN), going on to a page here: a link in a chat to a
 * source that is not for everybody, or to a space of theirs. The platform asks for a code for the person it acts for
 * and sends their browser to /api/auth/from/<code>, which opens a session for them and goes on to the page. Off unless
 * the installation says so (PLATFORM_SIGN_IN), since the platform then vouches for who sits at a browser too.
 *
 * A code opens one session, within a minute, and is kept as a hash. An administrator is given none: what the console
 * can do is behind their own password or the sign-on provider, whoever holds the platform's token.
 *
 * A browser somebody signed in on stays theirs: a link somebody else made cannot make it another person's. A session
 * the platform opened is only as good as the platform's own. It lasts a day's work, ends when the platform says that
 * the person has signed out there (DELETE /api/handover), and gives way to the next person the platform sends, so
 * that at a computer several people use nobody goes on as the one before.
 */
import { randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { sha256 } from '../util/ids.ts';
import { loadViewer, type Viewer } from './acl.ts';
import { forgetViewer, startSession } from './session.ts';

const LASTS_SECONDS = 60;

/** A code that signs this person in once; undefined where they are to sign in themselves. */
export async function handOver(viewer: Viewer, path: string): Promise<string | undefined> {
  if (!config.platformSignIn || viewer.guest || viewer.isAdmin || !viewer.userId) return undefined;
  const code = randomBytes(32).toString('base64url');
  await sql`delete from handovers where expires_at < now()`;
  await sql`
    insert into handovers (code_hash, user_id, path, expires_at)
    values (${sha256(code)}, ${viewer.userId}, ${path}, now() + make_interval(secs => ${LASTS_SECONDS}))`;
  return code;
}

/** Whether the session a browser holds is somebody's own, or the platform's for another person or for this one. */
async function heldBy(token: string | undefined, userId: string): Promise<'nobody' | 'them' | 'platform' | 'own'> {
  if (!token) return 'nobody';
  const [s] = await sql<{ user_id: string; by_platform: boolean }[]>`
    select s.user_id, s.by_platform from sessions s join users u on u.id = s.user_id
    where s.id = ${sha256(token)} and s.expires_at > now() and not u.disabled`;
  if (!s) return 'nobody';
  return s.user_id === userId ? 'them' : s.by_platform ? 'platform' : 'own';
}

/** What a code was for. It is spent by being asked, in time or not; a session comes only in time. */
export async function takeOver(
  code: string,
  browser: { token?: string },
): Promise<{ path: string; token?: string } | undefined> {
  const [kept] = await sql<{ user_id: string; path: string; fresh: boolean }[]>`
    delete from handovers where code_hash = ${sha256(code)} returning user_id, path, expires_at > now() as fresh`;
  if (!kept) return undefined;
  if (!kept.fresh || !config.platformSignIn) return { path: kept.path };
  const held = await heldBy(browser.token, kept.user_id);
  if (held === 'them' || held === 'own') return { path: kept.path };
  // Made an administrator, or shut out, in that minute.
  const viewer = await loadViewer(kept.user_id);
  const session = viewer && !viewer.isAdmin ? await startSession(kept.user_id, { byPlatform: true }) : undefined;
  return session ? { path: kept.path, token: session.token } : { path: kept.path };
}

/** The person has signed out at the platform: what it opened for them here ends too. Their own sessions stay. */
export async function handBack(viewer: Viewer): Promise<number> {
  if (viewer.guest || !viewer.userId) return 0;
  await sql`delete from handovers where user_id = ${viewer.userId}`;
  const ended = await sql<{ id: string }[]>`
    delete from sessions where user_id = ${viewer.userId} and by_platform returning id`;
  for (const s of ended) forgetViewer(s.id);
  return ended.length;
}
