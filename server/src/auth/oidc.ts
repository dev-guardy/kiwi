/**
 * Single sign-on through an OpenID Connect provider: the authorization-code flow with
 * PKCE, as Keycloak, ADFS, Azure AD and Dex speak it.
 *
 * The provider says who someone is and which groups they are in. Nothing else changes:
 * the person becomes a local user, the provider's groups become local groups (marked as
 * the provider's), and what that user may read is derived from documents exactly as for
 * anyone who signed in with a password.
 *
 * What is checked, and why it is all here rather than in a library: the ID token's
 * signature against the provider's published keys (RSA and ECDSA only, never "none" or a
 * shared-secret algorithm), its issuer, audience, expiry and nonce; the state value
 * against both the browser's cookie and the server's own record, which is used once.
 */
import {
  constants,
  createHash,
  createPublicKey,
  type JsonWebKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import type { Viewer } from './acl.ts';
import { forgetViewers, startSession } from './session.ts';

export const oidcEnabled = (): boolean => !!config.oidc.issuer && !!config.oidc.clientId;

/** Why a sign-in was refused. The code goes to the browser; the message stays in the log. */
export type OidcFailure = 'state' | 'denied' | 'provider' | 'token' | 'identity' | 'login_taken' | 'disabled';
export class OidcError extends Error {
  constructor(
    public readonly code: OidcFailure,
    message: string,
  ) {
    super(message);
  }
}

const LOGIN_MINUTES = 10;
const CLOCK_SKEW_SECONDS = 60;
const HTTP_TIMEOUT_MS = 10_000;
/** A password hash no password matches: accounts made by the provider have no local password. */
const NO_PASSWORD = '!oidc';
/** Provider groups live under their own keys, so one can never be mistaken for a group made by hand. */
const GROUP_KEY_PREFIX = 'oidc:';
const MAX_GROUPS = 500;

// ───────────────────────── provider metadata and keys ─────────────────────────

interface Provider {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

const bare = (url: string) => url.replace(/\/+$/, '');

async function fetchJson(url: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: undefined };
  }
}

let provider: { at: number; value: Provider } | undefined;
let keys: { at: number; value: JsonWebKey[] } | undefined;

/** Forget what was learned from the provider (tests, and after a provider is reconfigured). */
export function forgetProvider(): void {
  provider = undefined;
  keys = undefined;
}

/** The provider's published configuration, checked. Also used by `cli check` (check.ts). */
export async function discover(): Promise<Provider> {
  if (provider && Date.now() - provider.at < 3600_000) return provider.value;
  const issuer = bare(config.oidc.issuer!);
  let found: { status: number; body: unknown };
  try {
    found = await fetchJson(`${issuer}/.well-known/openid-configuration`);
  } catch (e) {
    throw new OidcError('provider', `the provider's configuration could not be read: ${errorMessage(e)}`);
  }
  const p = found.body as Partial<Provider> | undefined;
  if (found.status !== 200 || !p || typeof p !== 'object')
    throw new OidcError('provider', `the provider's configuration answered ${found.status}`);
  // The document must be about the issuer that was asked for; otherwise anything it says about keys is somebody else's.
  if (typeof p.issuer !== 'string' || bare(p.issuer) !== issuer)
    throw new OidcError('provider', `the provider calls itself ${String(p.issuer)}, not ${issuer}`);
  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    if (typeof p[field] !== 'string' || !/^https?:\/\//.test(p[field]))
      throw new OidcError('provider', `the provider's configuration has no ${field}`);
  }
  provider = { at: Date.now(), value: p as Provider };
  return provider.value;
}

/** The provider's signing keys. Read again when a token names a key that is not among them (keys rotate), at most once a minute. */
async function signingKeys(p: Provider, kid: string | undefined): Promise<JsonWebKey[]> {
  const known = keys && (!kid || keys.value.some((k) => k.kid === kid));
  if (keys && (known || Date.now() - keys.at < 60_000) && Date.now() - keys.at < 24 * 3600_000) return keys.value;
  let found: { status: number; body: unknown };
  try {
    found = await fetchJson(p.jwks_uri);
  } catch (e) {
    throw new OidcError('provider', `the provider's keys could not be read: ${errorMessage(e)}`);
  }
  const list = (found.body as { keys?: unknown } | undefined)?.keys;
  if (found.status !== 200 || !Array.isArray(list))
    throw new OidcError('provider', `the provider's keys answered ${found.status}`);
  keys = { at: Date.now(), value: list.filter((k): k is JsonWebKey => !!k && typeof k === 'object') };
  return keys.value;
}

// ───────────────────────── the ID token ─────────────────────────

const ALGORITHMS: Record<string, { hash: string; kty: 'RSA' | 'EC'; pss?: true; crv?: string }> = {
  RS256: { hash: 'sha256', kty: 'RSA' },
  RS384: { hash: 'sha384', kty: 'RSA' },
  RS512: { hash: 'sha512', kty: 'RSA' },
  PS256: { hash: 'sha256', kty: 'RSA', pss: true },
  PS384: { hash: 'sha384', kty: 'RSA', pss: true },
  PS512: { hash: 'sha512', kty: 'RSA', pss: true },
  ES256: { hash: 'sha256', kty: 'EC', crv: 'P-256' },
  ES384: { hash: 'sha384', kty: 'EC', crv: 'P-384' },
  ES512: { hash: 'sha512', kty: 'EC', crv: 'P-521' },
};

export type Claims = Record<string, unknown>;

function decodePart(part: string, what: string): Record<string, unknown> {
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new OidcError('token', `the ID token's ${what} is not JSON`);
}

/** The key id an ID token says it was signed with, without trusting anything else in it. */
function tokenKeyId(token: string): string | undefined {
  const kid = decodePart(token.split('.')[0] ?? '', 'header').kid;
  return typeof kid === 'string' ? kid : undefined;
}

/**
 * Check an ID token and return its claims. Every check is a refusal: a token that fails
 * any of them tells us nothing about who is asking.
 */
export function verifyIdToken(
  token: string,
  jwks: JsonWebKey[],
  expect: { issuer: string; clientId: string; nonce: string; now?: number },
): Claims {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) throw new OidcError('token', 'the ID token is not a signed token');
  const header = decodePart(parts[0]!, 'header');
  const alg = typeof header.alg === 'string' ? ALGORITHMS[header.alg] : undefined;
  // Only public-key signatures. "none" and the shared-secret algorithms are how forged tokens get accepted.
  if (!alg) throw new OidcError('token', `the ID token is signed with ${String(header.alg)}, which is not accepted`);
  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const candidates = jwks.filter(
    (k) =>
      k.kty === alg.kty &&
      (!kid || k.kid === kid) &&
      (!k.use || k.use === 'sig') &&
      (!k.alg || k.alg === header.alg) &&
      (!alg.crv || k.crv === alg.crv),
  );
  if (candidates.length === 0)
    throw new OidcError('token', 'the ID token is signed with a key the provider does not publish');
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2]!, 'base64url');
  const good = candidates.some((jwk) => {
    try {
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      return verifySignature(
        alg.hash,
        signed,
        alg.kty === 'EC'
          ? { key, dsaEncoding: 'ieee-p1363' }
          : alg.pss
            ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
            : key,
        signature,
      );
    } catch {
      return false;
    }
  });
  if (!good) throw new OidcError('token', "the ID token's signature does not verify");

  const claims = decodePart(parts[1]!, 'payload');
  const now = Math.floor((expect.now ?? Date.now()) / 1000);
  if (typeof claims.iss !== 'string' || bare(claims.iss) !== bare(expect.issuer))
    throw new OidcError('token', `the ID token is from ${String(claims.iss)}, not ${expect.issuer}`);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expect.clientId))
    throw new OidcError('token', 'the ID token was issued to another application');
  if (claims.azp !== undefined ? claims.azp !== expect.clientId : audiences.length > 1)
    throw new OidcError('token', 'the ID token was issued for another party');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS <= now)
    throw new OidcError('token', 'the ID token has expired');
  if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_SECONDS > now)
    throw new OidcError('token', 'the ID token is not valid yet');
  if (typeof claims.iat === 'number' && claims.iat - 300 > now)
    throw new OidcError('token', 'the ID token is dated in the future');
  if (typeof claims.nonce !== 'string' || !same(claims.nonce, expect.nonce))
    throw new OidcError('token', 'the ID token answers a different sign-in');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255)
    throw new OidcError('token', 'the ID token names nobody');
  return claims;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ───────────────────────── leaving and coming back ─────────────────────────

/**
 * Where to go after signing in, as asked for by the page that started it. Only a path on
 * this site: an address somewhere else would make the sign-in a redirector for phishing.
 */
export function safeNext(next: string | undefined | null): string {
  if (!next || next.length > 2000) return '/';
  // "//host" and "/\host" are other sites to a browser; control characters split headers.
  if (!next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(next)) return '/';
  try {
    const u = new URL(next, 'http://site.invalid');
    if (u.origin !== 'http://site.invalid' || u.pathname.startsWith('//') || u.pathname.startsWith('/api/')) return '/';
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return '/';
  }
}

const CALLBACK_PATH = '/api/auth/oidc/callback';

/** The address the provider sends people back to: configured, or built from where this server is reached. */
export function redirectUrl(requestOrigin?: string): string {
  if (config.oidc.redirectUrl) return config.oidc.redirectUrl;
  const base = config.publicUrl ?? requestOrigin;
  if (!base) throw new OidcError('provider', 'set OIDC_REDIRECT_URL or PUBLIC_URL');
  return `${bare(base)}${CALLBACK_PATH}`;
}

/**
 * Begin a sign-in: remember state, nonce and PKCE verifier, and return the address at the
 * provider to send the browser to. `state` is for the browser's cookie.
 */
export async function beginLogin(
  next: string | undefined,
  requestOrigin?: string,
): Promise<{ url: string; state: string; maxAgeSeconds: number }> {
  if (!oidcEnabled()) throw new OidcError('provider', 'single sign-on is not configured');
  const p = await discover();
  const state = randomBytes(24).toString('base64url');
  const nonce = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const redirect = redirectUrl(requestOrigin);
  await sql`delete from oidc_logins where expires_at < now()`;
  await sql`
    insert into oidc_logins (id, nonce, verifier, redirect_url, next, expires_at)
    values (${sha256(state)}, ${nonce}, ${verifier}, ${redirect}, ${safeNext(next)}, now() + make_interval(mins => ${LOGIN_MINUTES}))`;
  const url = new URL(p.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.oidc.clientId!);
  url.searchParams.set('redirect_uri', redirect);
  url.searchParams.set('scope', config.oidc.scopes);
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  return { url: url.toString(), state, maxAgeSeconds: LOGIN_MINUTES * 60 };
}

async function exchangeCode(
  p: Provider,
  code: string,
  verifier: string,
  redirect: string,
): Promise<{ idToken: string; accessToken?: string }> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
  });
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const secret = config.oidc.clientSecret;
  const methods = p.token_endpoint_auth_methods_supported;
  if (secret && methods && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) {
    form.set('client_id', config.oidc.clientId!);
    form.set('client_secret', secret);
  } else if (secret) {
    const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
    headers.authorization = `Basic ${Buffer.from(`${enc(config.oidc.clientId!)}:${enc(secret)}`).toString('base64')}`;
  } else {
    form.set('client_id', config.oidc.clientId!); // a public client: PKCE is the proof
  }
  let found: { status: number; body: unknown };
  try {
    found = await fetchJson(p.token_endpoint, { method: 'POST', headers, body: form.toString() });
  } catch (e) {
    throw new OidcError('provider', `the code could not be exchanged: ${errorMessage(e)}`);
  }
  const body = (found.body ?? {}) as {
    id_token?: unknown;
    access_token?: unknown;
    error?: unknown;
    error_description?: unknown;
  };
  if (found.status !== 200 || typeof body.id_token !== 'string') {
    throw new OidcError(
      'provider',
      `the provider refused the code (${found.status}${typeof body.error === 'string' ? ` ${body.error}` : ''})`,
    );
  }
  return {
    idToken: body.id_token,
    ...(typeof body.access_token === 'string' ? { accessToken: body.access_token } : {}),
  };
}

/** A claim by name, or by a dotted path into nested objects ("realm_access.roles"). */
function claim(claims: Claims, name: string): unknown {
  if (name in claims) return claims[name];
  let at: unknown = claims;
  for (const step of name.split('.')) {
    if (!at || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[step];
  }
  return at;
}

const text = (v: unknown, max: number): string | undefined => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= max ? s : undefined;
};

export interface Identity {
  issuer: string;
  sub: string;
  login: string;
  name: string;
  /** undefined: the provider said nothing about groups, so memberships are left as they are. */
  groups: string[] | undefined;
}

/** Who the claims describe, read with the configured claim names. */
export function identityFrom(claims: Claims): Identity {
  const sub = text(claims.sub, 255);
  if (!sub) throw new OidcError('identity', 'the provider named nobody');
  // An address the provider has not verified is whatever its owner typed: not something to name an account by.
  const email = claims.email_verified === false ? undefined : text(claims.email, 200);
  const login = text(claim(claims, config.oidc.loginClaim), 200) ?? email ?? sub;
  const name = text(claim(claims, config.oidc.nameClaim), 200) ?? login;
  const raw = claim(claims, config.oidc.groupsClaim);
  const groups =
    raw === undefined || raw === null
      ? undefined
      : [...new Set((Array.isArray(raw) ? raw : [raw]).map((g) => text(g, 200)).filter((g): g is string => !!g))].slice(
          0,
          MAX_GROUPS,
        );
  return { issuer: bare(config.oidc.issuer!), sub, login, name, groups };
}

/**
 * Make the local account match what the provider said: the user (found by the provider's
 * subject, or adopted by login name the first time), administrator status when a
 * provider group decides it, and membership of the provider's groups. Groups made by
 * hand are neither joined nor left here. Returns the user id.
 */
export async function provision(who: Identity): Promise<string> {
  const userId = await sql.begin(async (tx) => {
    let [u] = await tx<{ id: string; login: string; disabled: boolean }[]>`
      select id, login, disabled from users where oidc_issuer = ${who.issuer} and oidc_sub = ${who.sub} for update`;
    if (!u) {
      const [byLogin] = await tx<
        { id: string; login: string; disabled: boolean; is_admin: boolean; oidc_sub: string | null }[]
      >`
        select id, login, disabled, is_admin, oidc_sub from users where login = ${who.login} for update`;
      if (byLogin) {
        // Somebody else at the provider already holds this name here, or it is a local administrator:
        // a name at the provider must never be enough to become an administrator made by hand.
        if (byLogin.oidc_sub || byLogin.is_admin)
          throw new OidcError('login_taken', `the login ${who.login} belongs to another account`);
        await tx`update users set oidc_issuer = ${who.issuer}, oidc_sub = ${who.sub} where id = ${byLogin.id}`;
        u = byLogin;
      } else {
        const id = randomId('usr');
        await tx`
          insert into users (id, login, name, password_hash, oidc_issuer, oidc_sub)
          values (${id}, ${who.login}, ${who.name}, ${NO_PASSWORD}, ${who.issuer}, ${who.sub})`;
        u = { id, login: who.login, disabled: false };
      }
    }
    if (u.disabled) throw new OidcError('disabled', `the account ${u.login} is disabled`);
    // Renamed at the provider: follow, unless the new name is somebody else's here.
    if (u.login !== who.login) {
      const [taken] = await tx`select 1 from users where login = ${who.login} and id <> ${u.id}`;
      if (!taken) await tx`update users set login = ${who.login} where id = ${u.id}`;
    }
    await tx`update users set name = ${who.name} where id = ${u.id} and name <> ${who.name}`;

    if (who.groups) {
      if (config.oidc.adminGroup)
        await tx`update users set is_admin = ${who.groups.includes(config.oidc.adminGroup)} where id = ${u.id}`;
      for (const g of who.groups) {
        const [named] = await tx`select 1 from groups where lower(name) = lower(${g})`;
        await tx`
          insert into groups (id, key, name, origin) values (${randomId('grp')}, ${GROUP_KEY_PREFIX + g}, ${named ? `${g} (SSO)` : g}, 'oidc')
          on conflict (key) do nothing`;
      }
      const keys = who.groups.map((g) => GROUP_KEY_PREFIX + g);
      const claimed = (
        await tx<{ id: string }[]>`select id from groups where origin = 'oidc' and key = any(${keys})`
      ).map((g) => g.id);
      await tx`
        delete from group_members m using groups g
        where g.id = m.group_id and g.origin = 'oidc' and m.user_id = ${u.id} and not (m.group_id = any(${claimed}))`;
      if (claimed.length > 0) {
        await tx`insert into group_members (group_id, user_id) select g, ${u.id} from unnest(${claimed}::text[]) as g on conflict do nothing`;
      }
    }
    return u.id;
  });
  forgetViewers();
  return userId as string;
}

/**
 * Finish a sign-in the provider sent back: check the state, exchange the code, verify
 * the ID token, bring the local account in line and start a session.
 */
export async function finishLogin(q: {
  state?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
  cookieState?: string | undefined;
}): Promise<{ token: string; viewer: Viewer; next: string }> {
  if (!oidcEnabled()) throw new OidcError('provider', 'single sign-on is not configured');
  // The state must be the one this browser was sent away with, and one this server issued and has not used.
  if (!q.state || !q.cookieState || !same(q.state, q.cookieState))
    throw new OidcError('state', 'the answer does not belong to a sign-in started in this browser');
  const [pending] = await sql<{ nonce: string; verifier: string; redirect_url: string; next: string }[]>`
    delete from oidc_logins where id = ${sha256(q.state)} and expires_at > now() returning nonce, verifier, redirect_url, next`;
  if (!pending) throw new OidcError('state', 'the sign-in has expired or was already used');
  if (q.error) throw new OidcError('denied', `the provider answered ${q.error.slice(0, 100)}`);
  if (!q.code) throw new OidcError('provider', 'the provider sent no code');

  const p = await discover();
  const tokens = await exchangeCode(p, q.code, pending.verifier, pending.redirect_url);
  const jwks = await signingKeys(p, tokenKeyId(tokens.idToken));
  let claims = verifyIdToken(tokens.idToken, jwks, {
    issuer: p.issuer,
    clientId: config.oidc.clientId!,
    nonce: pending.nonce,
  });

  // Some providers keep the ID token small and answer the rest at the userinfo endpoint.
  const wanted = [config.oidc.loginClaim, config.oidc.groupsClaim];
  if (p.userinfo_endpoint && tokens.accessToken && wanted.some((name) => claim(claims, name) === undefined)) {
    try {
      const info = await fetchJson(p.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tokens.accessToken}`, accept: 'application/json' },
      });
      const more = info.body as Claims | undefined;
      // Only if it is about the same person; the verified token wins where both speak.
      if (info.status === 200 && more && typeof more === 'object' && more.sub === claims.sub)
        claims = { ...more, ...claims };
    } catch (e) {
      log.warn('oidc userinfo failed', { error: errorMessage(e) });
    }
  }

  const who = identityFrom(claims);
  // Two first sign-ins of one person at once: the second finds the account the first made.
  const userId = await provision(who).catch((e: unknown) => {
    if ((e as { code?: string }).code === '23505') return provision(who);
    throw e;
  });
  const session = await startSession(userId);
  if (!session) throw new OidcError('disabled', 'the account cannot sign in');
  return { ...session, next: pending.next };
}
