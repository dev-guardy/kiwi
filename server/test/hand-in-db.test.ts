/**
 * Members handing files in (settings.ts, upload.by 'unsorted'), over HTTP against a database of its own: nothing is
 * open to them until an administrator opens it; then they leave files among what is not filed yet, loose or in a
 * folder made for handing files in, and nothing else of the drive is theirs to change. What the platform hands in for
 * its user is recorded as having come that way. Checking a batch, or uploading the same bytes again, names nothing the
 * person may not read. Every file here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const SERVICE = 'service-token-for-the-hand-in-test';
const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-hand-in-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_|KIWI_SERVICE_TOKEN$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  VISION_MODEL: '',
  VISION_BASE_URL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  KIWI_SERVICE_TOKEN: SERVICE,
  LOG_LEVEL: 'error',
});

const NOTES = ['Northern depot shift notes', '', 'The night shift hands the keys to the duty officer at six.'].join(
  '\n',
);
const PLAN = ['Staff rotation plan', '', 'Rotation of the personnel office staff for the next quarter.'].join('\n');

describe.skipIf(!db)('members handing files in', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let settings: typeof import('../src/settings.ts');
  let admin = '';
  let member = '';
  let memberId = '';
  let col = '';
  let group = '';

  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
  type Answer = { status: number; body: Record<string, any> };
  const answer = async (res: Response): Promise<Answer> => ({
    status: res.status,
    body: (await res.json()) as Answer['body'],
  });
  const as = (token: string) => ({ authorization: `Bearer ${token}`, 'accept-language': 'en' });
  const get = async (token: string, path: string) => answer(await app.request(path, { headers: as(token) }));
  const post = async (token: string, path: string, body: unknown) =>
    answer(
      await app.request(path, {
        method: 'POST',
        headers: { ...as(token), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const send = async (
    headers: Record<string, string>,
    name: string,
    text: string,
    o: { folder?: string; path?: string; check?: boolean } = {},
  ) => {
    const form = new FormData();
    form.append('files', new File([text], name, { type: 'text/plain' }));
    if (o.folder) form.append('folder', o.folder);
    if (o.path) form.append('path', o.path);
    return answer(
      await app.request(`/api/collections/${col}/${o.check ? 'preflight' : 'upload'}`, {
        method: 'POST',
        headers,
        body: form,
      }),
    );
  };
  const intakeOf = async (versionId: string) =>
    (
      await sql<{ intake: Record<string, unknown>; folder_id: string | null; security: string[] }[]>`
        select intake, folder_id, security from document_versions where id = ${versionId}`
    )[0]!;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    settings = await import('../src/settings.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    await createUser({ login: 'boss', name: 'Administrator', password: 'boss-password-1', isAdmin: true });
    memberId = await createUser({ login: 'reader', name: 'Reader', password: 'reader-password-1' });
    admin = (await login('boss', 'boss-password-1'))!.token;
    member = (await login('reader', 'reader-password-1'))!.token;
    // A group the administrator is in and the member is not.
    const made = await post(admin, '/api/admin/groups', { name: 'Personnel', color: 'blue' });
    group = made.body.id as string;
    const boss = (await sql<{ id: string }[]>`select id from users where login = 'boss'`)[0]!.id;
    await post(admin, `/api/admin/groups/${group}/members`, { user_ids: [boss] });
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('opens nothing to members until an administrator does', async () => {
    expect((await get(member, '/api/me')).body).toMatchObject({ can_upload: false, can_hand_in: false });
    expect((await get(admin, '/api/me')).body).toMatchObject({ can_upload: true, can_hand_in: true });
    const r = await send(as(member), 'notes.txt', NOTES);
    expect(r.status).toBe(403);
    expect((await send(as(member), 'notes.txt', NOTES, { check: true })).status).toBe(403);
    const cols = (await get(member, '/api/collections')).body.collections as Array<Record<string, unknown>>;
    expect(cols.find((c) => c.id === col)).not.toHaveProperty('inboxes');
  });

  let tree = '';
  let inbox = '';

  it('lets members hand files in to what is not filed yet, and change nothing else of the drive', async () => {
    tree = (await post(admin, `/api/drive/${col}/folders`, { parent: null, name: 'Depots' })).body.folder.id;
    inbox = (
      await post(admin, `/api/drive/${col}/folders`, {
        parent: null,
        name: 'Personnel only',
        area: 'inbox',
        security: [group],
      })
    ).body.folder.id;
    await settings.setSetting('upload.by', 'unsorted', null);
    expect((await get(member, '/api/me')).body).toMatchObject({ can_upload: false, can_hand_in: true });

    // Loose among what waits to be filed, marked as handed in.
    const loose = await send(as(member), 'notes.txt', NOTES);
    expect(loose.status).toBe(200);
    expect(loose.body.results[0]).toMatchObject({ ok: true, duplicate: false });
    expect(await intakeOf(loose.body.results[0].version_id)).toMatchObject({
      intake: { via: 'upload', hand_in: true, uploaded_by: memberId },
      folder_id: null,
      security: [],
    });
    // Into a folder made for handing files in: marked with its groups, as anyone's would be.
    const dropped = await send(as(member), 'plan.txt', PLAN, { folder: inbox });
    expect(dropped.body.results[0]).toMatchObject({ ok: true });
    expect(await intakeOf(dropped.body.results[0].version_id)).toMatchObject({ folder_id: inbox, security: [group] });
    // Not in the group, they still see it as theirs while it waits to be read.
    const again = await send(as(member), 'plan again.txt', PLAN, { check: true });
    expect(again.body.items[0].duplicate).toMatchObject({ filename: 'plan.txt' });

    // Placing a file in the agents' tree, or making the folders of a directory, is arranging the drive.
    for (const o of [{ folder: tree }, { path: 'Depots/North' }, { folder: inbox, path: 'More' }]) {
      const r = await send(as(member), 'other.txt', `${NOTES}\n${JSON.stringify(o)}`, o);
      expect(r, JSON.stringify(o)).toMatchObject({
        status: 403,
        body: { error: 'You can only hand files in to Unsorted. The agents and administrators arrange the folders.' },
      });
    }
    expect((await post(member, `/api/drive/${col}/folders`, { parent: null, name: 'Mine' })).status).toBe(403);
    // Checking a batch first is theirs too.
    expect((await send(as(member), 'more.txt', 'Another note.', { check: true })).status).toBe(200);

    // Where they may hand files in, and who will read what they drop there.
    const cols = (await get(member, '/api/collections')).body.collections as Array<Record<string, unknown>>;
    expect(cols.find((c) => c.id === col)?.inboxes).toEqual([
      { id: inbox, name: 'Personnel only', readers: 'Personnel', everyone: false },
    ]);
    // An administrator's own uploads are not marked: they may arrange what they bring.
    const own = await send(as(admin), 'admin.txt', 'An administrator’s note.');
    expect((await intakeOf(own.body.results[0].version_id)).intake).not.toHaveProperty('hand_in');
  });

  it('records what the platform hands in for its user as come that way, under that user', async () => {
    const r = await send({ authorization: `Bearer ${SERVICE}`, 'x-kiwi-user': 'reader' }, 'chat.txt', 'From a chat.');
    expect(r.status).toBe(200);
    expect((await intakeOf(r.body.results[0].version_id)).intake).toMatchObject({
      via: 'platform',
      hand_in: true,
      uploaded_by: memberId,
    });
    // The same person over their own session: an upload.
    const own = await send(as(member), 'own.txt', 'From the upload page.');
    expect((await intakeOf(own.body.results[0].version_id)).intake).toMatchObject({ via: 'upload' });
  });

  it('names nothing the person checking or uploading may not read', async () => {
    // A source only the group reads, read and linked as the worker would.
    const secret = ['Personnel office rotation 2027', '', 'Names of the staff moving to the northern depot.'].join(
      '\n',
    );
    const sent = await send(as(admin), 'Personnel office rotation 2027.txt', secret, { folder: inbox });
    const versionId = sent.body.results[0].version_id as string;
    // Waiting to be read, it is the group's already: its file, its place in the list of uploads.
    expect((await get(member, `/api/versions/${versionId}/file`)).status).toBe(404);
    const listed = (await get(member, '/api/pipeline')).body.files as Array<{ id: string }> | undefined;
    expect((listed ?? []).some((f) => f.id === versionId)).toBe(false);
    const early = await send(as(member), 'early.txt', secret, { check: true });
    expect(early.body.items[0].duplicate).toEqual({ source_id: null, title: null, filename: 'early.txt' });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId }, { id: '1' });
    await (await import('../src/ingest/link-task.ts')).linkTask({ versionId });
    // Counted only for those who may open it: the collection's other readers are not told it is there.
    const counted = async (token: string) =>
      ((await get(token, '/api/collections')).body.collections as Array<{ id: string; documents: number }>).find(
        (c) => c.id === col,
      )!.documents;
    const membersCount = await counted(member);

    // The same bytes: said to be there, under the name the member gave them, not which source they are.
    const dup = await send(as(member), 'my copy.txt', secret, { check: true });
    expect(dup.body.items[0].duplicate).toEqual({ source_id: null, title: null, filename: 'my copy.txt' });
    expect(JSON.stringify(dup.body)).not.toContain('rotation 2027');
    const again = await send(as(member), 'my copy.txt', secret);
    expect(again.body.results[0]).toMatchObject({ ok: true, duplicate: true });
    expect(again.body.results[0]).not.toHaveProperty('version_id');
    // A file by its name: no source of theirs is named as what it may be a new version of.
    const named = await send(as(member), 'Personnel office rotation 2027 (2).txt', 'A list of my own.', {
      check: true,
    });
    expect(named.body.items[0]).not.toHaveProperty('new_version_of');
    expect(JSON.stringify(named.body)).not.toContain('Personnel office rotation 2027.txt');

    // The administrator, who reads it, is told which it is: signed in afresh, as the rights the group's audience
    // gives are read at sign-in and kept a few seconds (auth/session.ts).
    const { login } = await import('../src/auth/session.ts');
    const reads = (await login('boss', 'boss-password-1'))!.token;
    expect(await counted(reads)).toBe(membersCount + 1);
    const theirs = await send(as(reads), 'copy.txt', secret, { check: true });
    expect(theirs.body.items[0].duplicate).toMatchObject({ filename: 'Personnel office rotation 2027.txt' });
    expect(theirs.body.items[0].duplicate.source_id).toBeTruthy();
    const byName = await send(as(reads), 'Personnel office rotation 2027 (2).txt', 'A list.', { check: true });
    expect(byName.body.items[0].new_version_of).toBeTruthy();
    expect((await send(as(reads), 'copy.txt', secret)).body.results[0].version_id).toBe(versionId);
  });

  it('lets the platform do for its users what it does, and nothing of the console, whoever it names', async () => {
    const platform = (login: string) => ({ authorization: `Bearer ${SERVICE}`, 'x-kiwi-user': login });
    const asPlatform = async (login: string, method: string, path: string, body?: unknown) =>
      (
        await app.request(path, {
          method,
          headers: { ...platform(login), 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      ).status;
    // Reading and handing in, as the person.
    expect(await asPlatform('boss', 'GET', '/api/me')).toBe(200);
    expect(await asPlatform('boss', 'GET', '/api/collections')).toBe(200);
    // The console, the drive, exports and people's accounts: refused, even naming an administrator.
    expect(await asPlatform('boss', 'GET', '/api/admin/users')).toBe(403);
    expect(await asPlatform('boss', 'POST', '/api/admin/groups', { name: 'Taken over', color: 'red' })).toBe(403);
    expect(await asPlatform('boss', 'GET', `/api/drive/${col}`)).toBe(403);
    expect(await asPlatform('boss', 'GET', '/api/export')).toBe(403);
  });

  it('never lets a guest add files, and reads a rule it does not know as administrators only', async () => {
    await settings.setSetting('upload.by', 'members', null);
    expect(await settings.mayHandIn({ isAdmin: false, guest: true })).toBe(false);
    expect(await settings.mayUpload({ isAdmin: false, guest: true })).toBe(false);
    expect(await settings.mayHandIn({ isAdmin: false })).toBe(true);
    expect(await settings.mayUpload({ isAdmin: false })).toBe(true);
    await settings.setSetting('upload.by', 'something else', null);
    expect(await settings.uploadBy()).toBe('admins');
    expect(await settings.mayHandIn({ isAdmin: false })).toBe(false);
  });
});
