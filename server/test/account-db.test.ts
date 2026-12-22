/** A person's own account: the tokens their tools ask with, which read what they read and do nothing else, and their password. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  GUEST_ACCESS: 'off',
  LOG_LEVEL: 'fatal',
});

describe.skipIf(!db)('a person’s own account', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let session: typeof import('../src/auth/session.ts');
  let config: typeof import('../src/config.ts').config;
  const people = { boss: '', reader: '', other: '' };
  const signedIn: Record<string, string> = {};
  type Who = keyof typeof people;

  const send = (bearer: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const as = (who: Who, method: string, path: string, body?: unknown) => send(signedIn[who]!, method, path, body);
  const mcp = (token: string, headers = {}) =>
    send(
      token,
      'POST',
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      {
        accept: 'application/json, text/event-stream',
        ...headers,
      },
    );
  const make = async (who: Who, name: string, days: number | null = null) => {
    const r = await as(who, 'POST', '/api/account/tokens', { name, days });
    expect(r.status).toBe(200);
    return (await r.json()) as { token: string; made: { id: string; tail: string; expires_at: string | null } };
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    ({ sql } = dbm);
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    ({ app } = await import('../src/api/app.ts'));
    ({ config } = await import('../src/config.ts'));
    session = await import('../src/auth/session.ts');
    for (const who of Object.keys(people) as Who[]) {
      people[who] = await session.createUser({
        login: who,
        name: who,
        password: `${who}-password-1`,
        isAdmin: who === 'boss',
      });
      signedIn[who] = (await session.login(who, `${who}-password-1`))!.token;
    }
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  it('has a token to ask with, given once and kept as a hash', async () => {
    const { token, made } = await make('reader', 'Editor on my laptop', 90);
    expect(token).toMatch(/^kiwi_pat_[\w-]{43}$/);
    expect(made.tail).toBe(token.slice(-4));
    expect(Date.parse(made.expires_at!) - Date.now()).toBeGreaterThan(89 * 86400_000);

    const [row] = await sql<Record<string, unknown>[]>`select * from access_tokens where id = ${made.id}`;
    expect(JSON.stringify(row)).not.toContain(token);
    const listed = await (await as('reader', 'GET', '/api/account')).text();
    expect(listed).toContain('Editor on my laptop');
    expect(listed).not.toContain(token);
    // Nor is it in the record of what was done with the account.
    const audit = JSON.stringify(await sql`select * from access_changes where subject_id = ${people.reader}`);
    expect(audit).toContain('user.token_made');
    expect(audit).not.toContain(token);
  });

  it('is asked as by its owner, at the assistant’s door and where one reads', async () => {
    const { token, made } = await make('reader', 'Terminal');
    const tools = await mcp(token);
    expect(tools.status).toBe(200);
    expect(await tools.text()).toContain('search');
    const me = (await (await send(token, 'GET', '/api/me')).json()) as { user: { login: string } };
    expect(me.user.login).toBe('reader');
    const [used] = await sql<
      { last_used_at: Date | null }[]
    >`select last_used_at from access_tokens where id = ${made.id}`;
    expect(used!.last_used_at).not.toBeNull();
  });

  it.each([
    ['GET', '/api/account'],
    ['POST', '/api/account/tokens'],
    ['PUT', '/api/account/password'],
    ['GET', '/api/admin/overview'],
    ['GET', '/api/admin/users'],
    ['GET', '/api/export'],
    ['POST', '/api/auth/logout'],
    ['POST', '/api/collections/col_x/upload'],
  ])('opens no more than reading, whoever made it: %s %s', async (method, path) => {
    const { token } = await make('boss', `for ${method} ${path}`);
    expect((await send(token, method, path, method === 'GET' ? undefined : {})).status).toBe(403);
  });

  it('is not taken from a page of another site', async () => {
    const { token } = await make('reader', 'Browser');
    expect((await mcp(token, { origin: 'https://elsewhere.example', host: 'kiwi.example' })).status).toBe(403);
  });

  it('ends when it is taken back, when its time is over and when its owner is shut out', async () => {
    const taken = await make('reader', 'Taken back');
    expect((await mcp(taken.token)).status).toBe(200);
    // Not by someone else.
    expect((await as('other', 'DELETE', `/api/account/tokens/${taken.made.id}`)).status).toBe(404);
    expect((await as('reader', 'DELETE', `/api/account/tokens/${taken.made.id}`)).status).toBe(200);
    expect((await mcp(taken.token)).status).toBe(401);

    const old = await make('reader', 'Old', 1);
    await sql`update access_tokens set expires_at = now() - interval '1 minute' where id = ${old.made.id}`;
    expect((await mcp(old.token)).status).toBe(401);

    const theirs = await make('other', 'Of someone who left');
    expect((await mcp(theirs.token)).status).toBe(200);
    expect((await as('boss', 'PATCH', `/api/admin/users/${people.other}`, { disabled: true })).status).toBe(200);
    expect((await mcp(theirs.token)).status).toBe(401);
    expect((await as('boss', 'PATCH', `/api/admin/users/${people.other}`, { disabled: false })).status).toBe(200);
    // A password reset by an administrator takes the tokens made with the old one.
    expect(
      (await as('boss', 'POST', `/api/admin/users/${people.other}/password`, { password: 'other-password-2' })).status,
    ).toBe(200);
    expect((await mcp(theirs.token)).status).toBe(401);
  });

  it('can be turned off for the whole server', async () => {
    const { token } = await make('reader', 'Before it was turned off');
    Object.assign(config, { personalTokens: false });
    try {
      expect((await mcp(token)).status).toBe(403);
      expect((await as('reader', 'POST', '/api/account/tokens', { name: 'x' })).status).toBe(403);
    } finally {
      Object.assign(config, { personalTokens: true });
    }
  });

  it.each<[string, unknown]>([
    ['no name', { name: '  ' }],
    ['a time that is none', { name: 'x', days: 0 }],
    ['a time in words', { name: 'x', days: '90' }],
  ])('is not made with %s', async (_what, body) => {
    expect((await as('reader', 'POST', '/api/account/tokens', body)).status).toBe(400);
  });

  it('has its password changed by whoever knows the present one, and is signed out elsewhere', async () => {
    const elsewhere = (await session.login('reader', 'reader-password-1'))!.token;
    const change = (current: string, password: string) =>
      as('reader', 'PUT', '/api/account/password', { current, password });
    expect((await change('not it', 'reader-password-2')).status).toBe(400);
    expect((await change('reader-password-1', 'short')).status).toBe(400);
    expect((await change('reader-password-1', 'reader-password-2')).status).toBe(200);

    expect((await as('reader', 'GET', '/api/me')).status).toBe(200);
    session.forgetViewers();
    expect((await send(elsewhere, 'GET', '/api/me')).status).toBe(401);
    expect(await session.login('reader', 'reader-password-1')).toBeUndefined();
    expect(await session.login('reader', 'reader-password-2')).toBeDefined();
  });

  it('does not let a password be guessed from an open screen', async () => {
    const answers = [];
    for (let i = 0; i < 10; i++)
      answers.push(
        (await as('boss', 'PUT', '/api/account/password', { current: `guess ${i}`, password: 'boss-password-2' }))
          .status,
      );
    expect(answers.at(0)).toBe(400);
    expect(answers.at(-1)).toBe(429);
  });

  it('has no password here when it signs in elsewhere', async () => {
    await sql`update users set password_hash = '!oidc' where id = ${people.other}`;
    signedIn.other = (await session.startSession(people.other))!.token;
    expect(((await (await as('other', 'GET', '/api/account')).json()) as { has_password: boolean }).has_password).toBe(
      false,
    );
    expect(
      (await as('other', 'PUT', '/api/account/password', { current: 'x', password: 'other-password-3' })).status,
    ).toBe(409);
  });
});
