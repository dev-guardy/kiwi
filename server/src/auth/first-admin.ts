/**
 * The first administrator of an installation: named in the server's settings (KIWI_ADMIN_PASSWORD, seed.ts), or made by
 * whoever opens the site first, on the page that asks for one (api/app.ts, POST /api/auth/setup). There is one chance:
 * once an administrator exists, no request makes another this way.
 */
import { sql } from '../db.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import type { Viewer } from './acl.ts';
import { recordAccessChange } from './audit.ts';
import { hashPassword, startSession } from './session.ts';

/** The first administrator's password, at the least: a server others reach is opened with it until someone changes it. */
export const FIRST_ADMIN_PASSWORD_MIN = 12;

let made = false;
/** Whether nobody administers this installation yet. Asked of the database until somebody does. */
export async function wantsFirstAdmin(): Promise<boolean> {
  if (made) return false;
  const [row] = await sql<{ n: number }[]>`select count(*)::int as n from users where is_admin`;
  made = (row?.n ?? 0) > 0;
  return !made;
}

/** Make the first administrator and sign them in; undefined when there is one already, or the login is someone's. */
export async function makeFirstAdmin(who: {
  login: string;
  name: string;
  password: string;
}): Promise<{ token: string; viewer: Viewer } | undefined> {
  const hash = await hashPassword(who.password);
  const id = randomId('usr');
  const done = await sql.begin(async (tx) => {
    // Two people who press the button at once: the second finds the first there.
    await tx`select pg_advisory_xact_lock(hashtextextended('kiwi:first-admin', 0))`;
    const rows = await tx`
      insert into users (id, login, name, password_hash, clearance, is_admin)
      select ${id}, ${who.login}, ${who.name}, ${hash}, 9, true
      where not exists (select 1 from users where is_admin or lower(login) = lower(${who.login})) returning id`;
    if (rows.length === 0) return false;
    await recordAccessChange(
      tx,
      { userId: id, login: who.login },
      {
        action: 'user.created',
        subject: { type: 'user', id, name: who.login },
        own: true,
        after: { name: who.name, clearance: 9, is_admin: true, disabled: false, groups: [] },
      },
    );
    return true;
  });
  if (!done) return undefined;
  made = true;
  log.info('first administrator made');
  return startSession(id);
}
