/**
 * The people a platform holding the service token acts for (KIWI_SERVICE_TOKEN, api/app.ts). It names one by their
 * login with every request. A login nobody here has is refused, unless the installation has the platform bring its
 * people with it (PLATFORM_ACCOUNTS=make): then the first request made for somebody makes their account. Such an account
 * reads what every signed-in person reads and nothing more until an administrator says otherwise, and has no password,
 * so that nobody signs in as them. Its name is the platform's to say, and follows what it says: the first request may
 * have come without one, and people change theirs.
 */
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { randomId } from '../util/ids.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import type { Viewer } from './acl.ts';
import { recordAccessChange } from './audit.ts';
import { forgetViewer, viewerFromLogin } from './session.ts';

/** Stands where a password's hash would: no password verifies against it. */
const NO_PASSWORD = '!platform';
const MOST = 200;

/** A login or a name as it may be kept: one line, not endless. */
const line = (v: string | undefined): string | undefined => {
  const s = v?.replace(/\s+/g, ' ').trim();
  return s && s.length <= MOST && !/[\u0000-\u001f\u007f]/.test(s) ? s : undefined;
};

/** Accounts with a name of their own, given by themselves, an administrator or the sign-on: not asked about each time. */
const ownNames = new TtlCache<true>(10 * 60_000, 10_000);

async function calledNow(viewer: Viewer, name: string): Promise<Viewer> {
  if (ownNames.get(viewer.userId)) return viewer;
  const changed = await sql`
    update users set name = ${name} where id = ${viewer.userId} and password_hash = ${NO_PASSWORD} returning id`;
  if (changed.length === 0) {
    ownNames.set(viewer.userId, true);
    return viewer;
  }
  forgetViewer(`login:${viewer.login}`);
  return { ...viewer, name };
}

/** Whom the platform acts for, made known here first where that is how the installation is set. */
export async function platformViewer(login: string, name?: string): Promise<Viewer | undefined> {
  const known = await viewerFromLogin(login);
  if (config.platformAccounts !== 'make') return known;
  const said = line(name);
  if (known) return said && said !== known.name ? calledNow(known, said) : known;
  const as = line(login);
  if (!as || as !== login) return undefined;
  const called = said ?? as;
  await sql.begin(async (tx) => {
    const id = randomId('usr');
    // One that exists and is not to be acted for (disabled) stays as it is: nothing is made, and it is refused below.
    const made = await tx`
      insert into users (id, login, name, password_hash) values (${id}, ${as}, ${called}, ${NO_PASSWORD})
      on conflict (login) do nothing returning id`;
    if (made.length > 0)
      await recordAccessChange(
        tx,
        { userId: '', login: 'platform' },
        { action: 'user.created', subject: { type: 'user', id, name: called }, own: false, after: { name: called } },
      );
  });
  return viewerFromLogin(login);
}
