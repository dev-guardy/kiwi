/**
 * Single sign-on, driven end to end through the real routes against a provider that
 * lives in this process: discovery, keys, and a token endpoint that signs ID tokens with
 * a key made for the run. Nothing leaves the machine.
 *
 * The routes keep sign-ins, users and groups in PostgreSQL, so those tests run in a
 * database of their own (see helpers/testdb.ts) and are skipped when no server answers.
 * The checks on the ID token itself need no database and always run.
 */
import { createHash, createHmac, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

// A shared development database server can be busy; a slow answer is not a failure.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const CLIENT_ID = 'kiwi-test';
const CLIENT_SECRET = 'a secret:with/odd+characters';

// ───────────────────────── a provider in this process ─────────────────────────

type Claims = Record<string, unknown>;
interface Forge {
  /** Change the claims before they are signed. */
  claims?: (c: Claims) => Claims;
  /** Change the finished token. */
  token?: (t: string) => string;
  /** Sign with this key instead of the published one. */
  key?: KeyObject;
  /** Leave these claims out of the ID token; the userinfo endpoint still has them. */
  onlyInUserinfo?: string[];
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

function jwt(claims: Claims, key: KeyObject, header: Record<string, unknown>): string {
  const body = `${b64(header)}.${b64(claims)}`;
  const ec = key.asymmetricKeyType === 'ec';
  const hash = header.alg === 'ES384' ? 'sha384' : 'sha256';
  return `${body}.${sign(hash, Buffer.from(body), ec ? { key, dsaEncoding: 'ieee-p1363' } : key).toString('base64url')}`;
}

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherRsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwks = [
  { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', use: 'sig', alg: 'RS256' },
  { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1', use: 'sig' },
];

const provider = {
  issuer: '',
  /** Codes handed out at the authorization endpoint and not redeemed yet. */
  codes: new Map<string, { person: Claims; nonce: string; challenge: string; redirectUri: string }>(),
  tokens: new Map<string, Claims>(),
  forge: undefined as Forge | undefined,
  /** What the token endpoint was last asked, to check what the server sends. */
  lastTokenRequest: undefined as { authorization: string | undefined; form: URLSearchParams } | undefined,

  /** Stand in for the person at the provider's login page: approve, and send the browser back. */
  authorize(location: string, person: Claims): string {
    const u = new URL(location);
    expect(`${u.origin}${u.pathname}`).toBe(`${provider.issuer}/authorize`);
    const q = u.searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe(CLIENT_ID);
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('scope')).toBe('openid profile email');
    const code = randomBytes(12).toString('hex');
    provider.codes.set(code, {
      person,
      nonce: q.get('nonce')!,
      challenge: q.get('code_challenge')!,
      redirectUri: q.get('redirect_uri')!,
    });
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state')!);
    return `${back.pathname}${back.search}`;
  },
};

const http: Server = createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url ?? '/', provider.issuer);
  if (url.pathname === '/.well-known/openid-configuration') {
    return send(200, {
      issuer: provider.issuer,
      authorization_endpoint: `${provider.issuer}/authorize`,
      token_endpoint: `${provider.issuer}/token`,
      jwks_uri: `${provider.issuer}/jwks`,
      userinfo_endpoint: `${provider.issuer}/userinfo`,
    });
  }
  if (url.pathname === '/jwks') return send(200, { keys: jwks });
  if (url.pathname === '/userinfo') {
    const claims = provider.tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
    return claims ? send(200, claims) : send(401, { error: 'invalid_token' });
  }
  if (url.pathname === '/token' && req.method === 'POST') {
    let raw = '';
    req.on('data', (d: Buffer) => (raw += d.toString()));
    req.on('end', () => {
      const form = new URLSearchParams(raw);
      provider.lastTokenRequest = { authorization: req.headers.authorization, form };
      const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
      if (
        req.headers.authorization !==
        `Basic ${Buffer.from(`${enc(CLIENT_ID)}:${enc(CLIENT_SECRET)}`).toString('base64')}`
      )
        return send(401, { error: 'invalid_client' });
      const grant = provider.codes.get(form.get('code') ?? '');
      provider.codes.delete(form.get('code') ?? '');
      if (!grant || form.get('grant_type') !== 'authorization_code' || form.get('redirect_uri') !== grant.redirectUri)
        return send(400, { error: 'invalid_grant' });
      // PKCE: the verifier must hash to the challenge the sign-in was started with.
      if (
        createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url') !== grant.challenge
      )
        return send(400, { error: 'invalid_grant' });
      const now = Math.floor(Date.now() / 1000);
      const full: Claims = {
        iss: provider.issuer,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 300,
        nonce: grant.nonce,
        ...grant.person,
      };
      const f = provider.forge;
      let claims = f?.claims ? f.claims(full) : full;
      if (f?.onlyInUserinfo)
        claims = Object.fromEntries(Object.entries(claims).filter(([k]) => !f.onlyInUserinfo!.includes(k)));
      let idToken = jwt(claims, f?.key ?? rsa.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'rsa-1' });
      if (f?.token) idToken = f.token(idToken);
      const accessToken = randomBytes(12).toString('hex');
      provider.tokens.set(accessToken, full);
      send(200, { access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: idToken });
    });
    return;
  }
  send(404, { error: 'not_found' });
});
await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
provider.issuer = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
afterAll(() => new Promise<void>((done) => http.close(() => done())));

// The configuration is read when the modules load, so everything is set before the first
// import of the code under test: the provider above, and a database of this file's own.
const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  GUEST_ACCESS: 'off',
  PUBLIC_URL: 'http://wiki.test/',
  OIDC_ISSUER: provider.issuer,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  OIDC_ADMIN_GROUP: 'wiki-admins',
  OIDC_ONLY: 'on',
  KIWI_ADMIN_PASSWORD: 'local-admin-password',
});
for (const name of ['OIDC_REDIRECT_URL', 'OIDC_SCOPES', 'OIDC_LOGIN_CLAIM', 'OIDC_NAME_CLAIM', 'OIDC_GROUPS_CLAIM'])
  delete process.env[name];

// ───────────────────────── the ID token, without a database ─────────────────────────

describe('ID token checks', () => {
  const issuer = 'https://id.example';
  const expect_ = { issuer, clientId: CLIENT_ID, nonce: 'n-1' };
  const now = Math.floor(Date.now() / 1000);
  const good: Claims = { iss: issuer, aud: CLIENT_ID, sub: 'u1', iat: now, exp: now + 300, nonce: 'n-1' };
  const rs = (c: Claims, key = rsa.privateKey) => jwt(c, key, { alg: 'RS256', kid: 'rsa-1' });
  let verifyIdToken: typeof import('../src/auth/oidc.ts').verifyIdToken;
  beforeAll(async () => {
    ({ verifyIdToken } = await import('../src/auth/oidc.ts'));
  });

  it('accepts a token signed by a published RSA or EC key', () => {
    expect(verifyIdToken(rs(good), jwks, expect_).sub).toBe('u1');
    expect(verifyIdToken(jwt(good, ec.privateKey, { alg: 'ES256', kid: 'ec-1' }), jwks, expect_).sub).toBe('u1');
    expect(verifyIdToken(rs({ ...good, aud: [CLIENT_ID, 'other'], azp: CLIENT_ID }), jwks, expect_).sub).toBe('u1');
  });

  it('refuses a wrong nonce, audience, issuer, or an expired token', () => {
    expect(() => verifyIdToken(rs({ ...good, nonce: 'n-2' }), jwks, expect_)).toThrow(/different sign-in/);
    expect(() => verifyIdToken(rs({ ...good, nonce: undefined }), jwks, expect_)).toThrow(/different sign-in/);
    expect(() => verifyIdToken(rs({ ...good, aud: 'another-app' }), jwks, expect_)).toThrow(/another application/);
    expect(() => verifyIdToken(rs({ ...good, aud: [CLIENT_ID, 'other'] }), jwks, expect_)).toThrow(/another party/);
    expect(() => verifyIdToken(rs({ ...good, aud: [CLIENT_ID, 'other'], azp: 'other' }), jwks, expect_)).toThrow(
      /another party/,
    );
    expect(() => verifyIdToken(rs({ ...good, iss: 'https://evil.example' }), jwks, expect_)).toThrow(
      /not https:\/\/id\.example/,
    );
    expect(() => verifyIdToken(rs({ ...good, exp: now - 3600 }), jwks, expect_)).toThrow(/expired/);
    expect(() => verifyIdToken(rs({ ...good, exp: undefined }), jwks, expect_)).toThrow(/expired/);
    expect(() => verifyIdToken(rs({ ...good, nbf: now + 3600 }), jwks, expect_)).toThrow(/not valid yet/);
  });

  it('refuses a tampered token, a foreign key, and signatures that are not public-key signatures', () => {
    const token = rs(good);
    const [h, , s] = token.split('.');
    expect(() => verifyIdToken(`${h}.${b64({ ...good, sub: 'admin' })}.${s}`, jwks, expect_)).toThrow(/signature/);
    expect(() => verifyIdToken(rs(good, otherRsa.privateKey), jwks, expect_)).toThrow(/signature/);
    expect(() => verifyIdToken(`${b64({ alg: 'none' })}.${b64(good)}.`, jwks, expect_)).toThrow(/not a signed token/);
    expect(() => verifyIdToken(`${b64({ alg: 'none' })}.${b64(good)}.AAAA`, jwks, expect_)).toThrow(/not accepted/);
    // The classic confusion: an HMAC "signature" keyed with the public key.
    const body = `${b64({ alg: 'HS256', kid: 'rsa-1' })}.${b64(good)}`;
    const mac = createHmac('sha256', rsa.publicKey.export({ format: 'pem', type: 'spki' }))
      .update(body)
      .digest('base64url');
    expect(() => verifyIdToken(`${body}.${mac}`, jwks, expect_)).toThrow(/not accepted/);
    expect(() => verifyIdToken(jwt(good, rsa.privateKey, { alg: 'RS256', kid: 'unknown' }), jwks, expect_)).toThrow(
      /does not publish/,
    );
  });
});

describe('where to go after signing in', () => {
  it('keeps paths on this site and nothing else', async () => {
    const { safeNext } = await import('../src/auth/oidc.ts');
    expect(safeNext('/a/art_1?x=1#top')).toBe('/a/art_1?x=1#top');
    expect(safeNext('/search?q=휴가')).toBe('/search?q=%ED%9C%B4%EA%B0%80');
    for (const bad of [
      'https://evil.example/',
      '//evil.example/x',
      '/\\evil.example',
      '\\\\evil.example',
      'javascript:alert(1)',
      'evil.example',
      '/a\r\nSet-Cookie: x=1',
      '/api/auth/logout',
      '',
      undefined,
      `/${'a'.repeat(3000)}`,
    ]) {
      expect(safeNext(bad)).toBe('/');
    }
  });
});

// ───────────────────────── the routes, in a database of their own ─────────────────────────

describe.skipIf(!db)('single sign-on through the routes', () => {
  type App = typeof import('../src/api/app.ts').app;
  let app: App;
  let sql: typeof import('../src/db.ts').sql;
  let createUser: typeof import('../src/auth/session.ts').createUser;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    await (await import('../src/seed.ts')).seed();
    ({ createUser } = await import('../src/auth/session.ts'));
    ({ app } = await import('../src/api/app.ts'));
  }, 60_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db!.drop();
  });

  const cookie = (res: Response, name: string): string | undefined =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0]!)
      .find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1)
      ?.slice(name.length + 1);

  /** One sign-in: start here, approve at the provider as `person`, come back. */
  async function signIn(person: Claims, opts: { next?: string; forge?: Forge } = {}) {
    const start = await app.request(
      `/api/auth/oidc/start${opts.next === undefined ? '' : `?next=${encodeURIComponent(opts.next)}`}`,
    );
    expect(start.status).toBe(302);
    const state = cookie(start, 'kiwi_oidc');
    expect(state).toBeTruthy();
    const back = provider.authorize(start.headers.get('location')!, person);
    provider.forge = opts.forge;
    try {
      const done = await app.request(back, { headers: { cookie: `kiwi_oidc=${state}` } });
      expect(done.status).toBe(302);
      return { location: done.headers.get('location'), session: cookie(done, 'kiwi_session'), back, state: state! };
    } finally {
      provider.forge = undefined;
    }
  }

  const me = async (session: string | undefined) => {
    const res = await app.request('/api/me', { headers: session ? { cookie: `kiwi_session=${session}` } : {} });
    return {
      status: res.status,
      body: (await res.json()) as { user?: { id: string; login: string; name: string; is_admin: boolean } | null },
    };
  };
  const groupsOf = async (login: string) =>
    (
      await sql<{ key: string; origin: string }[]>`
        select g.key, g.origin from group_members m join groups g on g.id = m.group_id join users u on u.id = m.user_id
        where u.login = ${login} order by g.key`
    ).map((g) => `${g.origin}:${g.key}`);
  const userCount = async () => (await sql<{ n: number }[]>`select count(*)::int as n from users`)[0]!.n;

  it('says single sign-on is on, to someone who has not signed in', async () => {
    const res = await app.request('/api/auth/providers');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ oidc: true, oidc_only: true });
    expect((await me(undefined)).status).toBe(401);
  });

  it('signs a new person in: account made, session started, sent back to where they were', async () => {
    const r = await signIn(
      {
        sub: 'kc-1001',
        preferred_username: 'kim.minsu',
        name: '김민수',
        email: 'kim@example.test',
        groups: ['작전과', 'staff'],
      },
      { next: '/a/art_1?tab=history' },
    );
    expect(r.location).toBe('/a/art_1?tab=history');
    expect(r.session).toBeTruthy();
    const who = await me(r.session);
    expect(who.status).toBe(200);
    expect(who.body.user).toMatchObject({ login: 'kim.minsu', name: '김민수', is_admin: false });
    // The server proved itself to the provider and sent the PKCE verifier and the registered address.
    expect(provider.lastTokenRequest!.authorization).toMatch(/^Basic /);
    expect(provider.lastTokenRequest!.form.get('code_verifier')!.length).toBeGreaterThanOrEqual(43);
    expect(provider.lastTokenRequest!.form.get('redirect_uri')).toBe('http://wiki.test/api/auth/oidc/callback');
    // No local password opens the account.
    const [u] = await sql<
      { password_hash: string; oidc_sub: string }[]
    >`select password_hash, oidc_sub from users where login = 'kim.minsu'`;
    expect(u).toMatchObject({ password_hash: '!oidc', oidc_sub: 'kc-1001' });
    expect(await groupsOf('kim.minsu')).toEqual(['oidc:oidc:staff', 'oidc:oidc:작전과']);
  });

  it('is the same account the second time, and follows a new name', async () => {
    const before = await userCount();
    const r = await signIn({
      sub: 'kc-1001',
      preferred_username: 'kim.minsu',
      name: '김민수 대위',
      groups: ['작전과', 'staff'],
    });
    expect((await me(r.session)).body.user).toMatchObject({ login: 'kim.minsu', name: '김민수 대위' });
    expect(await userCount()).toBe(before);
  });

  it.each([
    ['a wrong nonce', { claims: (c: Claims) => ({ ...c, nonce: 'someone-elses' }) }],
    ['a wrong audience', { claims: (c: Claims) => ({ ...c, aud: 'another-app' }) }],
    ['an expired token', { claims: (c: Claims) => ({ ...c, iat: 1_700_000_000, exp: 1_700_000_300 }) }],
    ['a wrong issuer', { claims: (c: Claims) => ({ ...c, iss: 'https://evil.example' }) }],
    [
      'a tampered payload',
      {
        token: (t: string) =>
          t
            .split('.')
            .map((p, i) =>
              i === 1 ? b64({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), preferred_username: 'admin' }) : p,
            )
            .join('.'),
      },
    ],
    ['a signature from another key', { key: otherRsa.privateKey }],
    ['an unsigned token', { token: (t: string) => `${b64({ alg: 'none' })}.${t.split('.')[1]}.` }],
  ] as Array<[string, Forge]>)('refuses %s and starts no session', async (_what, forge) => {
    const before = await userCount();
    const r = await signIn(
      { sub: 'kc-2002', preferred_username: 'intruder', name: 'x', groups: ['wiki-admins'] },
      { forge },
    );
    expect(r.location).toBe('/?sso_error=token');
    expect(r.session).toBeUndefined();
    expect(await userCount()).toBe(before);
    expect(await sql`select 1 from users where login = 'intruder'`).toHaveLength(0);
  });

  it('refuses an answer that does not belong to this browser, and an answer used twice', async () => {
    const person = { sub: 'kc-3003', preferred_username: 'lee', name: '이서연' };
    // Another browser: no cookie, or the cookie of a different sign-in.
    const start = await app.request('/api/auth/oidc/start');
    const back = provider.authorize(start.headers.get('location')!, person);
    const noCookie = await app.request(back);
    expect(noCookie.headers.get('location')).toBe('/?sso_error=state');
    const other = await app.request('/api/auth/oidc/start');
    const wrongCookie = await app.request(back, { headers: { cookie: `kiwi_oidc=${cookie(other, 'kiwi_oidc')}` } });
    expect(wrongCookie.headers.get('location')).toBe('/?sso_error=state');
    expect(cookie(wrongCookie, 'kiwi_session')).toBeUndefined();
    // A state this server never issued, even when cookie and address agree.
    const made = await app.request('/api/auth/oidc/callback?code=x&state=made-up', {
      headers: { cookie: 'kiwi_oidc=made-up' },
    });
    expect(made.headers.get('location')).toBe('/?sso_error=state');

    const ok = await signIn(person);
    expect(ok.session).toBeTruthy();
    const replay = await app.request(ok.back, { headers: { cookie: `kiwi_oidc=${ok.state}` } });
    expect(replay.headers.get('location')).toBe('/?sso_error=state');
    expect(cookie(replay, 'kiwi_session')).toBeUndefined();
  });

  it('does not let `next` send people to another site', async () => {
    const person = { sub: 'kc-3003', preferred_username: 'lee', name: '이서연' };
    for (const next of [
      'https://evil.example/login',
      '//evil.example/x',
      '/\\evil.example',
      'javascript:alert(1)',
      '/ok\r\nLocation: https://evil.example',
    ]) {
      const r = await signIn(person, { next });
      expect(r.session).toBeTruthy();
      expect(r.location).toBe('/');
    }
    expect((await signIn(person, { next: '/docs' })).location).toBe('/docs');
  });

  it('syncs groups from the claim: joins new ones, leaves dropped ones, never touches groups made by hand', async () => {
    const person = { sub: 'kc-4004', preferred_username: 'park', name: '박지훈' };
    // An administrator's own groups: one the person was put in by hand, one whose key is a name the provider also uses.
    await sql`insert into groups (id, key, name) values ('grp_hand', 'handmade', '수기 그룹'), ('grp_staff', 'staff2', 'Staff2'), ('grp_ops', 'ops', 'ops')`;

    await signIn({ ...person, groups: ['ops', 'staff'] });
    const [u] = await sql<{ id: string }[]>`select id from users where login = 'park'`;
    await sql`insert into group_members (group_id, user_id) values ('grp_hand', ${u!.id})`;
    expect(await groupsOf('park')).toEqual(['local:handmade', 'oidc:oidc:ops', 'oidc:oidc:staff']);
    // The provider's "ops" is its own group, told apart from the hand-made one of the same name.
    expect(await sql`select name from groups where key = 'oidc:ops'`).toEqual([{ name: 'ops (SSO)' }]);
    expect(await sql`select 1 from group_members where group_id = 'grp_ops'`).toHaveLength(0);

    await signIn({ ...person, groups: ['staff', 'audit'] });
    expect(await groupsOf('park')).toEqual(['local:handmade', 'oidc:oidc:audit', 'oidc:oidc:staff']);
    // The group left behind still exists: a collection may be open to it.
    expect(await sql`select origin from groups where key = 'oidc:ops'`).toEqual([{ origin: 'oidc' }]);

    // What the person may read follows: the groups are principals of the viewer.
    const { loadViewer } = await import('../src/auth/acl.ts');
    const ids = (
      await sql<
        { id: string }[]
      >`select id from groups where key in ('oidc:audit', 'oidc:staff', 'handmade') order by id`
    ).map((g) => `group:${g.id}`);
    expect((await loadViewer(u!.id))!.principals).toEqual(expect.arrayContaining(ids));

    // A provider that says nothing about groups changes nothing; one that says "none" removes its own.
    await signIn(person);
    expect(await groupsOf('park')).toEqual(['local:handmade', 'oidc:oidc:audit', 'oidc:oidc:staff']);
    await signIn({ ...person, groups: [] });
    expect(await groupsOf('park')).toEqual(['local:handmade']);
  });

  it('makes members of the administrator group administrators, and only while they are', async () => {
    const person = { sub: 'kc-5005', preferred_username: 'choi', name: '최유진' };
    expect((await me((await signIn({ ...person, groups: ['wiki-admins'] })).session)).body.user!.is_admin).toBe(true);
    expect((await me((await signIn({ ...person, groups: ['staff'] })).session)).body.user!.is_admin).toBe(false);
  });

  it('reads claims the ID token leaves out from the userinfo endpoint', async () => {
    const r = await signIn(
      { sub: 'kc-6006', preferred_username: 'jung', name: '정하늘', groups: ['staff'] },
      { forge: { onlyInUserinfo: ['preferred_username', 'name', 'groups'] } },
    );
    expect((await me(r.session)).body.user).toMatchObject({ login: 'jung', name: '정하늘' });
    expect(await groupsOf('jung')).toEqual(['oidc:oidc:staff']);
  });

  it('adopts an account an administrator made beforehand, but never a local administrator', async () => {
    await createUser({ login: 'han', name: '한지민', password: 'made-by-admin-1', clearance: 3 });
    const r = await signIn({ sub: 'kc-7007', preferred_username: 'han', name: '한지민' });
    expect((await me(r.session)).body.user).toMatchObject({ login: 'han' });
    expect(await sql`select clearance, oidc_sub from users where login = 'han'`).toEqual([
      { clearance: 3, oidc_sub: 'kc-7007' },
    ]);

    // "admin" is the seeded local administrator. Being called that at the provider is not enough.
    const taken = await signIn({ sub: 'kc-8008', preferred_username: 'admin', name: 'x', groups: ['wiki-admins'] });
    expect(taken.location).toBe('/?sso_error=login_taken');
    expect(taken.session).toBeUndefined();
    expect(await sql`select oidc_sub from users where login = 'admin'`).toEqual([{ oidc_sub: null }]);
    // Nor is a name somebody else at the provider already holds here.
    const second = await signIn({ sub: 'kc-9009', preferred_username: 'han', name: 'y' });
    expect(second.location).toBe('/?sso_error=login_taken');
  });

  it('refuses a disabled account and a refusal at the provider', async () => {
    await signIn({ sub: 'kc-1100', preferred_username: 'gone', name: '퇴직자' });
    await sql`update users set disabled = true where login = 'gone'`;
    const r = await signIn({ sub: 'kc-1100', preferred_username: 'gone', name: '퇴직자' });
    expect(r.location).toBe('/?sso_error=disabled');
    expect(r.session).toBeUndefined();

    const start = await app.request('/api/auth/oidc/start');
    const state = cookie(start, 'kiwi_oidc');
    const denied = await app.request(`/api/auth/oidc/callback?error=access_denied&state=${state}`, {
      headers: { cookie: `kiwi_oidc=${state}` },
    });
    expect(denied.headers.get('location')).toBe('/?sso_error=denied');
  });

  it('signs in only from its own pages, with JSON, and counts tries sent at once', async () => {
    const send = (headers: Record<string, string>, body: string) =>
      app.request('/api/auth/login', { method: 'POST', headers, body });
    const json = JSON.stringify({ login: 'admin', password: 'local-admin-password' });
    // A page elsewhere posting a form shaped like JSON, or naming its own origin, signs no one in.
    expect((await send({ 'content-type': 'text/plain' }, json)).status).toBe(400);
    const foreign = { 'content-type': 'application/json', host: 'kiwi.example', origin: 'https://elsewhere.example' };
    expect((await send(foreign, json)).status).toBe(403);
    // Many wrong tries at once: those past the limit are refused before their password is checked.
    const wrong = JSON.stringify({ login: 'guesswork', password: 'not-it' });
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => send({ 'content-type': 'application/json' }, wrong)),
    );
    expect(answers.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(4);
  });

  it('with single sign-on as the only way in, a password opens local administrator accounts only', async () => {
    const post = (login: string, password: string) =>
      app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login, password }),
      });
    await createUser({ login: 'local.user', name: '로컬 사용자', password: 'correct-horse-1' });
    expect((await post('local.user', 'correct-horse-1')).status).toBe(401);
    const admin = await post('admin', 'local-admin-password');
    expect(admin.status).toBe(200);
    expect((await me(cookie(admin, 'kiwi_session'))).body.user).toMatchObject({ login: 'admin', is_admin: true });
    // An account the provider made has no password at all.
    expect((await post('kim.minsu', '!oidc')).status).toBe(401);
  });
});
