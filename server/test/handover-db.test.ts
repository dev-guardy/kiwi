/**
 * People a platform has signed in already, sent on to a page here (auth/handover.ts), against a database of its own:
 * a code opens one session, for the person named, within its minute; never an administrator's, and never where the
 * installation has not said so. Every name here is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const SERVICE = 'service-token-for-the-handover-test';
const db = await createTestDatabase();
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|KIWI_SERVICE_TOKEN$|PLATFORM_|PUBLIC_URL$|OIDC_)/.test(name))
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  EMBEDDING_BASE_URL: '',
  KIWI_SERVICE_TOKEN: SERVICE,
  PLATFORM_SIGN_IN: 'on',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('a way here from a platform', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let config: { platformSignIn: boolean };
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const from = async (who: string, path: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request('/api/handover', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${SERVICE}`,
        'x-kiwi-user': who,
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ path }),
    });
    return { status: res.status, body: (await res.json()) as { path: string; signs_in: boolean } };
  };
  /** A browser sent to an address: where it is sent on to, and the session it was given. */
  const follow = async (path: string) => {
    const res = await app.request(path);
    const set = res.headers.get('set-cookie');
    return { status: res.status, to: res.headers.get('location'), session: set?.match(/=([^;]+)/)?.[1], cookie: set };
  };
  const nameOf = async (session: string) =>
    (
      (await (await app.request('/api/me', { headers: { cookie: `${cookieName}=${session}` } })).json()) as {
        user: { login: string } | null;
      }
    ).user?.login;
  let cookieName = '';

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    ({ app } = await import('../src/api/app.ts'));
    ({ config } = (await import('../src/config.ts')) as unknown as { config: { platformSignIn: boolean } });
    const { createUser, login, SESSION_COOKIE } = await import('../src/auth/session.ts');
    cookieName = SESSION_COOKIE;
    for (const who of ['rook', 'wren', 'boss']) {
      const password = `${who}-password-1`;
      ids[who] = await createUser({ login: who, name: `${who} Tamm`, password, isAdmin: who === 'boss' });
      tokens[who] = (await login(who, password))!.token;
    }
  }, 60_000);
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('signs the person in once and goes on to their page', async () => {
    const sent = await from('wren', '/a/art_1?at=2');
    expect(sent).toMatchObject({ status: 200, body: { signs_in: true } });
    expect(sent.body.path).toMatch(/^\/api\/auth\/from\/[\w-]{40,}$/);
    // What is kept cannot be used by whoever reads the database.
    const [kept] = await sql<{ code_hash: string }[]>`select code_hash from handovers`;
    expect(sent.body.path).not.toContain(kept!.code_hash);

    const first = await follow(sent.body.path);
    expect(first).toMatchObject({ status: 303, to: '/a/art_1?at=2' });
    expect(first.cookie).toContain('HttpOnly');
    expect(await nameOf(first.session!)).toBe('wren');
    const again = await follow(sent.body.path);
    expect(again).toEqual({ status: 303, to: '/', session: undefined, cookie: null });
  });

  it('leaves a browser that is signed in who it is', async () => {
    const { body } = await from('wren', '/a/art_1');
    const res = await app.request(body.path, { headers: { cookie: `${cookieName}=${tokens.rook}` } });
    expect(res.headers.get('location')).toBe('/a/art_1');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('opens a session that is the platform’s to end, and that gives way to the next person', async () => {
    const wren = await follow((await from('wren', '/spaces')).body.path);
    // Gone when the browser is closed.
    expect(wren.cookie).not.toMatch(/max-age|expires/i);
    const [lasts] = await sql<{ hours: number }[]>`
      select round(extract(epoch from max(expires_at) - now()) / 3600)::int as hours from sessions where by_platform`;
    expect(lasts!.hours).toBe(12);
    // The same person again keeps the one they have.
    const sent = await from('wren', '/spaces');
    const again = await app.request(sent.body.path, { headers: { cookie: `${cookieName}=${wren.session}` } });
    expect(again.headers.get('set-cookie')).toBeNull();
    // Somebody else, sent from the platform at the same computer, goes on as themselves.
    const next = await app.request((await from('rook', '/spaces')).body.path, {
      headers: { cookie: `${cookieName}=${wren.session}` },
    });
    const rook = next.headers.get('set-cookie')?.match(/=([^;]+)/)?.[1];
    expect(await nameOf(rook!)).toBe('rook');

    const out = await app.request('/api/handover', {
      method: 'DELETE',
      headers: { authorization: `Bearer ${SERVICE}`, 'x-kiwi-user': 'wren' },
    });
    expect((await out.json()) as object).toMatchObject({ ended: expect.any(Number) });
    expect(await nameOf(wren.session!)).toBeUndefined();
    // What they opened with their password stays, and so does what is another person's.
    expect(await nameOf(tokens.wren!)).toBe('wren');
    expect(await nameOf(rook!)).toBe('rook');
  });

  it('is good for a minute', async () => {
    const { body } = await from('wren', '/a/art_1');
    await sql`update handovers set expires_at = now() - interval '1 second'`;
    expect(await follow(body.path)).toMatchObject({ to: '/a/art_1', session: undefined });
  });

  it('goes to pages here and nowhere else', async () => {
    for (const path of ['https://elsewhere.example/', '//elsewhere.example', '/\\elsewhere.example']) {
      const { body } = await from('wren', path);
      expect((await follow(body.path)).to).toBe('/');
    }
    expect((await from('wren', 7)).status).toBe(400);
  });

  it('never signs an administrator in, then or since', async () => {
    expect((await from('boss', '/admin')).body).toEqual({ path: '/admin', signs_in: false });
    const { body } = await from('rook', '/a/art_1');
    await sql`update users set is_admin = true where id = ${ids.rook!}`;
    (await import('../src/auth/session.ts')).forgetViewers();
    expect(await follow(body.path)).toMatchObject({ to: '/a/art_1', session: undefined });
    await sql`update users set is_admin = false where id = ${ids.rook!}`;
    (await import('../src/auth/session.ts')).forgetViewers();
  });

  it('is the platform’s to ask for, and only where the installation says so', async () => {
    const own = await app.request('/api/handover', {
      method: 'POST',
      headers: { cookie: `${cookieName}=${tokens.wren}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/' }),
    });
    expect(own.status).toBe(403);
    config.platformSignIn = false;
    try {
      expect((await from('wren', '/a/art_1')).body).toEqual({ path: '/a/art_1', signs_in: false });
    } finally {
      config.platformSignIn = true;
    }
  });
});
