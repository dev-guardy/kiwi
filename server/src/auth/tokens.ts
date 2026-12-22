/**
 * Tokens a person makes for their own tools: an assistant in their editor or terminal asks the wiki with one, as they
 * would themselves. It finds what they may read, for as long as they may read it, and does nothing else (api/app.ts,
 * `platformMay`): whoever comes by it cannot change a page, a password or another token with it.
 *
 * A token is shown once, when it is made. What is kept is its hash and its last four characters.
 */
import { randomBytes } from 'node:crypto';
import { sql } from '../db.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { loadViewer, type Viewer } from './acl.ts';
import { recordAccessChange } from './audit.ts';
import { forgetViewer, keptViewer } from './session.ts';

/** What every token begins with, so that one left in a file is told from other secrets. */
const PREFIX = 'kiwi_pat_';
export const isAccessToken = (bearer: string): boolean => bearer.startsWith(PREFIX);

/** More than anyone has tools for. */
export const TOKENS_MAX = 50;

export interface AccessToken {
  id: string;
  name: string;
  tail: string;
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
}

export const tokensOf = (userId: string): Promise<AccessToken[]> =>
  sql<AccessToken[]>`
    select id, name, tail, created_at, expires_at, last_used_at from access_tokens
    where user_id = ${userId} order by created_at desc, id`;

/** Make one, for `days` or until it is taken back. Undefined when its owner has as many as there may be. */
export async function makeToken(
  owner: Pick<Viewer, 'userId' | 'login'>,
  name: string,
  days: number | null,
): Promise<{ token: string; made: AccessToken } | undefined> {
  const token = `${PREFIX}${randomBytes(32).toString('base64url')}`;
  return sql.begin(async (tx) => {
    // One at a time for one person, so that the count holds.
    await tx`select 1 from users where id = ${owner.userId} for update`;
    const [has] = await tx<{ n: number }[]>`
      select count(*)::int as n from access_tokens where user_id = ${owner.userId}`;
    if (has!.n >= TOKENS_MAX) return undefined;
    const [made] = await tx<AccessToken[]>`
      insert into access_tokens (id, user_id, name, hash, tail, expires_at)
      values (${randomId('tok')}, ${owner.userId}, ${name}, ${sha256(token)}, ${token.slice(-4)},
              ${days === null ? null : new Date(Date.now() + days * 86400_000)})
      returning id, name, tail, created_at, expires_at, last_used_at`;
    await recordAccessChange(tx, owner, {
      action: 'user.token_made',
      subject: { type: 'user', id: owner.userId, name: owner.login },
      own: true,
      after: { token: name, expires_at: made!.expires_at },
    });
    return { token, made: made! };
  });
}

/** Take one back. False when its owner has no such token. */
export async function revokeToken(owner: Pick<Viewer, 'userId' | 'login'>, id: string): Promise<boolean> {
  const gone = await sql.begin(async (tx) => {
    const [t] = await tx<{ name: string; hash: string }[]>`
      delete from access_tokens where id = ${id} and user_id = ${owner.userId} returning name, hash`;
    if (t)
      await recordAccessChange(tx, owner, {
        action: 'user.token_revoked',
        subject: { type: 'user', id: owner.userId, name: owner.login },
        own: true,
        before: { token: t.name },
      });
    return t;
  });
  if (gone) forgetViewer(gone.hash);
  return !!gone;
}

/** Whose token it is, as long as it holds; kept as briefly as who a session is. */
export const viewerFromAccessToken = (token: string): Promise<Viewer | undefined> => {
  const hash = sha256(token);
  return keptViewer(hash, async () => {
    const [t] = await sql<{ user_id: string; stale: boolean }[]>`
      select user_id, last_used_at is null or last_used_at < now() - interval '1 hour' as stale
      from access_tokens where hash = ${hash} and (expires_at is null or expires_at > now())`;
    if (!t) return undefined;
    if (t.stale) await sql`update access_tokens set last_used_at = now() where hash = ${hash}`;
    return loadViewer(t.user_id);
  });
};
