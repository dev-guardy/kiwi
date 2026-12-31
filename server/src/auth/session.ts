import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { loadViewer, type Viewer } from './acl.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** A hash no password matches, checked against for a login that does not exist (made once, as any other is). */
let noOnesHash: Promise<string> | undefined;
const unknownHash = () => (noOnesHash ??= hashPassword(randomBytes(24).toString('base64url')));

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, keyB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(expected, actual);
}

export async function createUser(input: {
  login: string;
  name: string;
  password: string;
  clearance?: number;
  isAdmin?: boolean;
}): Promise<string> {
  const id = randomId('usr');
  const hash = await hashPassword(input.password);
  const rows = await sql<{ id: string }[]>`
    insert into users (id, login, name, password_hash, clearance, is_admin)
    values (${id}, ${input.login}, ${input.name}, ${hash}, ${input.clearance ?? 0}, ${input.isAdmin ?? false})
    on conflict (login) do update set name = excluded.name, password_hash = excluded.password_hash,
      clearance = excluded.clearance, is_admin = excluded.is_admin
    returning id`;
  return rows[0]!.id;
}

/** The cookie a browser session is kept in. */
export const SESSION_COOKIE = 'kiwi_session';

/** How long a session lasts that a platform opened for somebody (auth/handover.ts): a day's work. */
const PLATFORM_SESSION_HOURS = 12;

/**
 * Start a session for a user who has just proved who they are, by password or through the sign-on provider, or whom a
 * trusted platform vouches for (`byPlatform`).
 */
export async function startSession(
  userId: string,
  o: { byPlatform?: boolean } = {},
): Promise<{ token: string; viewer: Viewer } | undefined> {
  const token = randomBytes(32).toString('base64url');
  const byPlatform = !!o.byPlatform;
  const hours = byPlatform ? PLATFORM_SESSION_HOURS : config.sessionDays * 24;
  await sql`
    insert into sessions (id, user_id, expires_at, by_platform)
    values (${sha256(token)}, ${userId}, ${new Date(Date.now() + hours * 3600_000)}, ${byPlatform})`;
  const viewer = await loadViewer(userId);
  return viewer ? { token, viewer } : undefined;
}

/**
 * Sign in with a password. With `adminsOnly` (single sign-on is the only way in for everyone
 * else) a correct password of someone who is not an administrator is refused like a wrong one.
 */
export async function login(
  loginName: string,
  password: string,
  opts: { adminsOnly?: boolean } = {},
): Promise<{ token: string; viewer: Viewer } | undefined> {
  const [u] = await sql<{ id: string; password_hash: string; disabled: boolean; is_admin: boolean }[]>`
    select id, password_hash, disabled, is_admin from users where login = ${loginName}`;
  // A login that does not exist takes as long to refuse as a wrong password: the time of the answer tells nothing.
  const checked = await verifyPassword(password, u?.password_hash ?? (await unknownHash()));
  if (!u || u.disabled || !checked) return undefined;
  if (opts.adminsOnly && !u.is_admin) return undefined;
  return startSession(u.id);
}

/** The viewer for a login name, for a trusted platform acting on a user's behalf. Cached as briefly as sessions are. */
export async function viewerFromLogin(loginName: string | undefined): Promise<Viewer | undefined> {
  if (!loginName) return undefined;
  return keptViewer(`login:${loginName}`, async () => {
    const [u] = await sql<{ id: string }[]>`select id from users where login = ${loginName} and not disabled`;
    return u && loadViewer(u.id);
  });
}

/** Who the open sessions, the tokens in use and the users a platform acts for are, for fifteen seconds at a time. */
const viewerCache = new TtlCache<Viewer>(15_000, 10_000);

/** Who `key` stands for, asked again when what was kept is older than that. Nobody is not kept. */
export async function keptViewer(key: string, find: () => Promise<Viewer | undefined>): Promise<Viewer | undefined> {
  const kept = viewerCache.get(key);
  if (kept) return kept;
  const viewer = await find();
  if (viewer) viewerCache.set(key, viewer);
  return viewer;
}
/** Drop one of them in this process: the session or token it stands for has ended. */
export const forgetViewer = (key: string): void => viewerCache.delete(key);

/** Drop cached permissions in this process, after an administrator changed users, groups or readers. Other processes catch up within the TTL. */
export const forgetViewers = (): void => viewerCache.clear();

/** Resolve a session token to a viewer. Permissions are cached briefly, not for the session's life. */
export async function viewerFromToken(token: string | undefined): Promise<Viewer | undefined> {
  if (!token) return undefined;
  const id = sha256(token);
  return keptViewer(id, async () => {
    const [s] = await sql<{ user_id: string }[]>`select user_id from sessions where id = ${id} and expires_at > now()`;
    return s && loadViewer(s.user_id);
  });
}

export async function logout(token: string): Promise<void> {
  const id = sha256(token);
  forgetViewer(id);
  await sql`delete from sessions where id = ${id}`;
}
