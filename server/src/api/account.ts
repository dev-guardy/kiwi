/**
 * What a person does with their own account, under /api/account: change their password, and make and take back the
 * tokens their own tools ask with (auth/tokens.ts). Signed in only; a token cannot reach any of it.
 */
import { Hono } from 'hono';
import { recordAccessChange } from '../auth/audit.ts';
import { hashPassword, verifyPassword } from '../auth/session.ts';
import { makeToken, revokeToken, TOKENS_MAX, tokensOf } from '../auth/tokens.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { Attempts } from '../util/attempts.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Env, Refuse, refuse, refused } from './context.ts';
import { PASSWORD_MIN, password, readBody, text } from './input.ts';

export const account = new Hono<Env>();

account.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});
account.use('*', async (c, next) => {
  if (c.get('viewer').guest) return refuse(c, 401, 'auth.signIn');
  return next();
});

/** An account of the single sign-on provider has its password there. */
const hasPassword = (hash: string): boolean => hash.startsWith('scrypt$');

account.get('/', async (c) => {
  const { userId } = c.get('viewer');
  const [u] = await sql<{ password_hash: string }[]>`select password_hash from users where id = ${userId}`;
  return c.json({
    has_password: hasPassword(u?.password_hash ?? ''),
    password_min: PASSWORD_MIN,
    tokens_on: config.personalTokens,
    tokens: await tokensOf(userId),
  });
});

const LASTS_MAX_DAYS = 3650;
account.post('/tokens', async (c) => {
  if (!config.personalTokens) throw new Refuse(403, 'account.tokens.off');
  const b = await readBody(c);
  const name = text(b.name, 'field.name', 1, 80);
  const days = b.days ?? null;
  if (days !== null && (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > LASTS_MAX_DAYS))
    throw new Refuse(400, 'error.badRequest');
  const made = await makeToken(c.get('viewer'), name, days);
  if (!made) throw new Refuse(409, 'account.tokens.max', { max: TOKENS_MAX });
  // The one time it is given.
  c.header('Cache-Control', 'no-store');
  return c.json({ token: made.token, made: made.made, tokens: await tokensOf(c.get('viewer').userId) });
});

account.delete('/tokens/:id', async (c) => {
  if (!(await revokeToken(c.get('viewer'), c.req.param('id')))) throw new Refuse(404, 'account.tokens.missing');
  return c.json({ tokens: await tokensOf(c.get('viewer').userId) });
});

/** Tries at the present password, for each account: someone at an open screen does not get to guess it. */
const tries = new Attempts(60_000, 10_000);
const TRIES = 8;

account.put('/password', async (c) => {
  const viewer = c.get('viewer');
  const b = await readBody(c);
  const next = password(b.password);
  if (tries.add(viewer.userId) > TRIES) throw new Refuse(429, 'auth.tooMany');
  const [u] = await sql<{ password_hash: string }[]>`select password_hash from users where id = ${viewer.userId}`;
  if (!u || !hasPassword(u.password_hash)) throw new Refuse(409, 'account.password.elsewhere');
  if (typeof b.current !== 'string' || !(await verifyPassword(b.current, u.password_hash)))
    throw new Refuse(400, 'account.password.wrong');
  tries.forget(viewer.userId);
  const hash = await hashPassword(next);
  const ended = await sql.begin(async (tx) => {
    await tx`update users set password_hash = ${hash} where id = ${viewer.userId}`;
    // Signed out everywhere but here.
    const gone = await tx`
      delete from sessions where user_id = ${viewer.userId} and id <> ${sha256(c.get('token'))} returning id`;
    await recordAccessChange(tx, viewer, {
      action: 'user.password_reset',
      subject: { type: 'user', id: viewer.userId, name: viewer.login },
      own: true,
      after: { sessions_ended: gone.length },
    });
    return gone.length;
  });
  return c.json({ ok: true, sessions_ended: ended });
});
