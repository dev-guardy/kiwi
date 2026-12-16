/**
 * Collections and people made at the console (auth/provision.ts: `cli ingest --collection`, `cli user add`),
 * against a database of its own: a collection is read by whom it was made for, one that exists is used as
 * it is, and making one is recorded like any change to who may read what.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('collections and people made at the console', () => {
  let sql: typeof import('../src/db.ts').sql;
  let acl: typeof import('../src/auth/acl.ts');
  let provision: typeof import('../src/auth/provision.ts');

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    acl = await import('../src/auth/acl.ts');
    provision = await import('../src/auth/provision.ts');
  });

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  const readerOf = async (login: string, collectionId: string) => {
    const [u] = await sql<{ id: string }[]>`select id from users where login = ${login}`;
    const viewer = (await acl.loadViewer(u!.id))!;
    const [col] = await sql<
      { audience_id: string; level: number }[]
    >`select audience_id, level from collections where id = ${collectionId}`;
    return acl.canSee(viewer, { required_audiences: [col!.audience_id], level: col!.level });
  };

  it('adds a person once, with a password shown that once', async () => {
    const first = await provision.addUser('mhr200', 'Reader of a third');
    expect(first.password).toMatch(/^[\w-]{20}$/);
    const again = await provision.addUser('mhr200');
    expect(again).toEqual({ id: first.id });
    const [u] = await sql<
      { name: string; is_admin: boolean }[]
    >`select name, is_admin from users where login = 'mhr200'`;
    expect(u).toEqual({ name: 'Reader of a third', is_admin: false });
    await expect(provision.addUser('a')).rejects.toThrow(/2 to 40/);
    await expect(provision.addUser('two words')).rejects.toThrow(/2 to 40/);
  });

  it('makes a collection for the readers named, read by them and by no one else', async () => {
    await provision.addUser('mhr400');
    await provision.addUser('quality');
    const made = await provision.collectionNamed('MultiHop-RAG (1 of 3)', ['mhr200', 'mhr400']);
    expect(made.created).toBe(true);
    expect(await readerOf('mhr200', made.id)).toBe(true);
    expect(await readerOf('mhr400', made.id)).toBe(true);
    expect(await readerOf('quality', made.id)).toBe(false);
    expect(
      acl.canSee(await acl.guestViewer(), {
        required_audiences: [
          (await sql<{ audience_id: string }[]>`select audience_id from collections where id = ${made.id}`)[0]!
            .audience_id,
        ],
        level: 0,
      }),
    ).toBe(false);
    // Made once: asked for again, whatever the case of its name, it is the same collection.
    expect(await provision.collectionNamed('multihop-rag (1 of 3)', ['mhr400', 'mhr200'])).toEqual({
      id: made.id,
      created: false,
    });
    expect(await provision.collectionNamed('MultiHop-RAG (1 of 3)')).toEqual({ id: made.id, created: false });
  });

  it('makes a collection for everyone where no readers are named', async () => {
    const open = await provision.collectionNamed('Public notices');
    expect(open.created).toBe(true);
    expect(await readerOf('quality', open.id)).toBe(true);
    const [col] = await sql<{ audience_id: string }[]>`select audience_id from collections where id = ${open.id}`;
    expect(col!.audience_id).toBe(acl.ALL_AUDIENCE_ID);
  });

  it('refuses readers nobody is, an empty list, and other readers for a collection that exists', async () => {
    await expect(provision.collectionNamed('Another', ['nobody-here'])).rejects.toThrow(/no user "nobody-here"/);
    await expect(provision.collectionNamed('Another', [' '])).rejects.toThrow(/at least one reader/);
    await expect(provision.collectionNamed('MultiHop-RAG (1 of 3)', ['quality'])).rejects.toThrow(
      /exists with other readers/,
    );
    expect((await sql`select 1 from collections where name = 'Another'`).length).toBe(0);
  });

  it('records a collection it made among the changes to who may read what, under "cli"', async () => {
    const rows = await sql<
      { actor_login: string; action: string; subject_name: string; own: boolean }[]
    >`select actor_login, action, subject_name, own from access_changes order by at`;
    expect(rows).toEqual([
      { actor_login: 'cli', action: 'collection.created', subject_name: 'MultiHop-RAG (1 of 3)', own: false },
      { actor_login: 'cli', action: 'collection.created', subject_name: 'Public notices', own: false },
    ]);
  });
});
