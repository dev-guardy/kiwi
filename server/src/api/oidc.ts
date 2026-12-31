/**
 * The sign-in routes that are open to someone who has not signed in yet: which ways in
 * exist, the two ends of single sign-on, and the end of a way here from a platform.
 * Mounted at /api/auth before the session check, like the password login.
 */
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { takeOver } from '../auth/handover.ts';
import { beginLogin, finishLogin, OidcError, oidcEnabled, safeNext } from '../auth/oidc.ts';
import { SESSION_COOKIE } from '../auth/session.ts';
import { config } from '../config.ts';
import { errorMessage, log } from '../util/log.ts';
import { requestHost, requestProto } from './client.ts';
import { refuse } from './context.ts';

const STATE_COOKIE = 'kiwi_oidc';
const STATE_PATH = '/api/auth/oidc';

export const signIn = new Hono();

const secure = (c: Context) => requestProto(c) === 'https';

/** Where this request reached the server, when neither OIDC_REDIRECT_URL nor PUBLIC_URL says. The provider only accepts addresses registered with it. */
function requestOrigin(c: Context): string | undefined {
  const host = requestHost(c);
  if (!host || !/^[\w.-]+(?::\d+)?$/.test(host)) return undefined;
  return `${requestProto(c)}://${host}`;
}

/** Ways to sign in, for the login form. Says nothing about who or what is behind them. */
signIn.get('/providers', (c) => {
  const oidc = oidcEnabled();
  return c.json({ oidc, oidc_only: oidc && config.oidc.only });
});

/** Back to the app with a reason the login form can show. Details stay in the log. */
function sendBack(c: Context, e: unknown): Response {
  const code = e instanceof OidcError ? e.code : 'provider';
  log.warn('oidc sign-in refused', { code, error: errorMessage(e) });
  return c.redirect(`/?sso_error=${code}`, 302);
}

/**
 * The end of a way here from a platform that knows the person already (auth/handover.ts), and on to their page. The
 * cookie goes when the browser is closed.
 */
signIn.get('/from/:code', async (c) => {
  c.header('cache-control', 'no-store');
  c.header('referrer-policy', 'no-referrer');
  const came = await takeOver(c.req.param('code'), { token: getCookie(c, SESSION_COOKIE) });
  if (came?.token)
    setCookie(c, SESSION_COOKIE, came.token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure: secure(c),
    });
  return c.redirect(safeNext(came?.path), 303);
});

signIn.get('/oidc/start', async (c) => {
  if (!oidcEnabled()) return refuse(c, 404, 'error.notFound');
  try {
    const begun = await beginLogin(safeNext(c.req.query('next')), requestOrigin(c));
    setCookie(c, STATE_COOKIE, begun.state, {
      httpOnly: true,
      sameSite: 'Lax',
      path: STATE_PATH,
      maxAge: begun.maxAgeSeconds,
      secure: secure(c),
    });
    return c.redirect(begun.url, 302);
  } catch (e) {
    return sendBack(c, e);
  }
});

signIn.get('/oidc/callback', async (c) => {
  if (!oidcEnabled()) return refuse(c, 404, 'error.notFound');
  const cookieState = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: STATE_PATH });
  // The answer carries a one-time code in its address: keep it out of caches and referrers.
  c.header('cache-control', 'no-store');
  c.header('referrer-policy', 'no-referrer');
  try {
    const done = await finishLogin({
      state: c.req.query('state'),
      code: c.req.query('code'),
      error: c.req.query('error'),
      cookieState,
    });
    setCookie(c, SESSION_COOKIE, done.token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: config.sessionDays * 86400,
      secure: secure(c),
    });
    return c.redirect(safeNext(done.next), 302);
  } catch (e) {
    return sendBack(c, e);
  }
});
