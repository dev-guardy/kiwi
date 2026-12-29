/**
 * Whether the original of a file is shown, over HTTP against a database of its own: said as the file is handed in, or
 * of one that is here already by an administrator. One that is not shown is opened by whoever handed it in and by
 * administrators, and by nobody else; a later edition of it is not shown either, and one handed in to be kept back
 * closes the source it joins. Every file here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-shown-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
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
  LOG_LEVEL: 'silent',
});

const note = (what: string) =>
  [`${what} notes`, '', `The ${what} van leaves the yard at nine and is back by noon.`].join('\n');
const rule = (number: number, date: string, times: number) =>
  [
    '가온상사 창고 관리 규정',
    `[시행 ${date}] [가온상사규정 제${number}호, ${date}, 일부개정]`,
    '',
    '제1조(목적) 이 규정은 가온상사 창고의 관리 절차를 정함을 목적으로 한다.',
    `제2조(점검) 창고 담당자는 매월 ${times}회 재고를 점검하고 결과를 기록한다.`,
    '제3조(보관) 점검 기록은 창고 사무실에 3년간 보관한다.',
  ].join('\n');

describe.skipIf(!db)('whether the original of a file is shown', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  const token: Record<string, string> = {};
  const id: Record<string, string> = {};
  let col = '';

  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
  type Answer = { status: number; body: Record<string, any> };
  const answer = async (res: Response): Promise<Answer> => ({
    status: res.status,
    body: (await res.json()) as Answer['body'],
  });
  const as = (who: string) => ({ authorization: `Bearer ${token[who]}`, 'accept-language': 'en' });
  const get = async (who: string, path: string) => answer(await app.request(path, { headers: as(who) }));
  const post = async (who: string, path: string, body: unknown) =>
    answer(
      await app.request(path, {
        method: 'POST',
        headers: { ...as(who), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  /** Handed in the way the pages send it: `shown` only where it is not to be. */
  const send = async (who: string, name: string, text: string, shown = true) => {
    const form = new FormData();
    form.append('files', new File([text], name, { type: 'text/plain' }));
    if (!shown) form.append('shown', 'false');
    const r = await answer(
      await app.request(`/api/collections/${col}/upload`, { method: 'POST', headers: as(who), body: form }),
    );
    expect(r.status).toBe(200);
    return r.body.results[0] as { ok: boolean; duplicate: boolean; version_id: string };
  };
  /** Read and joined to a source, as the worker would. */
  const read = async (versionId: string): Promise<string> => {
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId }, { id: '1' });
    const { linkTask } = await import('../src/ingest/link-task.ts');
    return ((await linkTask({ versionId })) as { documentId: string }).documentId;
  };
  const handIn = async (who: string, name: string, text: string, shown = true) =>
    read((await send(who, name, text, shown)).version_id);
  const source = async (documentId: string) =>
    (
      await sql<{ audience_id: string; kept_since: Date | null; open: boolean[] }[]>`
        select d.audience_id, d.kept_since,
               (select array_agg(v.original_open) from document_versions v where v.document_id = d.id) as open
        from documents d where d.id = ${documentId}`
    )[0]!;
  const opens = async (who: string, documentId: string) => (await get(who, `/api/documents/${documentId}`)).status;
  const listed = async (who: string, documentId: string) =>
    ((await get(who, '/api/documents?size=100')).body.documents as Array<{ id: string; shown: boolean }>).find(
      (d) => d.id === documentId,
    );

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    await (await import('../src/settings.ts')).setSetting('upload.by', 'unsorted', null);
    const { createUser, login } = await import('../src/auth/session.ts');
    for (const who of ['boss', 'reader', 'other']) {
      id[who] = await createUser({ login: who, name: who, password: `${who}-password-1`, isAdmin: who === 'boss' });
      token[who] = (await login(who, `${who}-password-1`))!.token;
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('is, unless it is said not to be as the file is handed in', async () => {
    const open = await handIn('reader', 'yard.txt', note('Yard'));
    expect(await source(open)).toMatchObject({ audience_id: 'aud_all', kept_since: null, open: [true] });
    expect(await opens('other', open)).toBe(200);
    expect((await listed('other', open))?.shown).toBe(true);

    const waiting = await send('reader', 'depot.txt', note('Depot'), false);
    const place = `/api/documents?collection=${col}&place=waiting`;
    const uploads = (await get('boss', place)).body.uploads as Array<{ version_id: string; shown: boolean }>;
    expect(uploads.find((u) => u.version_id === waiting.version_id)?.shown).toBe(false);
    const kept = await read(waiting.version_id);
    expect((await source(kept)).audience_id).toBe(`kept:${id.reader}:aud_all`);
    expect(await opens('reader', kept)).toBe(200);
    expect(await opens('boss', kept)).toBe(200);
    expect(await opens('other', kept)).toBe(404);
    expect(await listed('other', kept)).toBeUndefined();
    expect((await listed('boss', kept))?.shown).toBe(false);
    expect((await get('boss', `/api/documents/${kept}`)).body.document?.shown ?? false).toBe(false);
  });

  it('is changed by an administrator, for sources that are here, and said in the record', async () => {
    const d = await handIn('reader', 'rota.txt', note('Rota'));
    expect((await post('reader', '/api/drive/shown', { documents: [d], shown: false })).status).toBe(403);
    expect((await post('boss', '/api/drive/shown', { documents: [d] })).status).toBe(400);
    expect((await post('boss', '/api/drive/shown', { documents: [], shown: false })).status).toBe(400);
    expect((await post('boss', '/api/drive/shown', { documents: [d, 'doc_none'], shown: false })).status).toBe(404);

    const closed = await post('boss', '/api/drive/shown', { documents: [d], shown: false });
    expect(closed).toMatchObject({ status: 200, body: { changed: 1 } });
    expect(await source(d)).toMatchObject({ audience_id: `kept:${id.reader}:aud_all`, open: [false] });
    expect((await source(d)).kept_since).toBeInstanceOf(Date);
    expect(await opens('other', d)).toBe(404);
    // What was written while it was shown may still name it.
    const [task] = await sql`select 1 from tasks where kind = 'unname' and payload->'documents' ? ${d}`;
    expect(task).toBeTruthy();
    // Said again, nothing changes.
    expect((await post('boss', '/api/drive/shown', { documents: [d], shown: false })).body.changed).toBe(0);

    expect((await post('boss', '/api/drive/shown', { documents: [d], shown: true })).body.changed).toBe(1);
    expect(await source(d)).toMatchObject({ audience_id: 'aud_all', kept_since: null, open: [true] });
    expect(await opens('other', d)).toBe(200);

    const kinds = await sql<{ kind: string }[]>`
      select kind from drive_events where document_id = ${d} and kind in ('shown', 'kept_back') order by at, id`;
    expect(kinds.map((k) => k.kind)).toEqual(['kept_back', 'shown']);
    const said = (await get('boss', '/api/admin/audit?subject=document')).body;
    expect(JSON.stringify(said)).toContain('document.kept_back');
  });

  it('is taken back by handing the same file in again not to be shown, where whoever does may arrange the drive', async () => {
    const d = await handIn('reader', 'gate.txt', note('Gate'));
    // Theirs to leave files, not to change what is here.
    expect(await send('other', 'gate copy.txt', note('Gate'), false)).toMatchObject({ duplicate: true });
    expect((await source(d)).audience_id).toBe('aud_all');
    expect(await send('boss', 'gate copy.txt', note('Gate'), false)).toMatchObject({ duplicate: true });
    expect((await source(d)).audience_id).toBe(`kept:${id.reader}:aud_all`);
    // Handing it in once more with nothing said does not show it again.
    expect(await send('boss', 'gate copy.txt', note('Gate'))).toMatchObject({ duplicate: true });
    expect((await source(d)).audience_id).toBe(`kept:${id.reader}:aud_all`);

    // The same of one that is not a source yet.
    const waiting = await send('boss', 'dock.txt', note('Dock'));
    await send('boss', 'dock copy.txt', note('Dock'), false);
    expect((await source(await read(waiting.version_id))).audience_id).toBe(`kept:${id.boss}:aud_all`);
  });

  it('is not for a source an edition of which is not to be, and stays so for later editions', async () => {
    const d = await handIn('boss', '창고 관리 규정 1.txt', rule(1, '2025. 1. 1.', 1));
    expect((await source(d)).audience_id).toBe('aud_all');
    expect(await handIn('boss', '창고 관리 규정 2.txt', rule(2, '2025. 7. 1.', 2), false)).toBe(d);
    expect(await source(d)).toMatchObject({ audience_id: `kept:${id.boss}:aud_all`, open: [false, false] });
    expect((await source(d)).kept_since).toBeInstanceOf(Date);
    expect(await opens('other', d)).toBe(404);
    expect(await handIn('boss', '창고 관리 규정 3.txt', rule(3, '2026. 1. 1.', 3))).toBe(d);
    expect((await source(d)).audience_id).toBe(`kept:${id.boss}:aud_all`);
    expect(await opens('other', d)).toBe(404);
  });

  it('stays as it is said in another collection and under security marks', async () => {
    const d = await handIn('boss', 'ramp.txt', note('Ramp'), false);
    const group = (await post('boss', '/api/admin/groups', { name: 'Ramp crew', color: 'blue' })).body.id as string;
    await post('boss', `/api/admin/groups/${group}/members`, { user_ids: [id.boss, id.other] });
    await post('boss', '/api/drive/security', { documents: [d], security: [group] });
    expect((await source(d)).audience_id).toMatch(new RegExp(`^kept:${id.boss}:`));
    expect(await opens('other', d)).toBe(404);
    await post('boss', '/api/drive/shown', { documents: [d], shown: true });
    expect(await opens('other', d)).toBe(200);
    expect(await opens('reader', d)).toBe(404);
    await post('boss', '/api/drive/shown', { documents: [d], shown: false });
    await post('boss', '/api/drive/security', { documents: [d], security: [] });
    expect((await source(d)).audience_id).toBe(`kept:${id.boss}:aud_all`);

    await sql`insert into collections (id, name, description, audience_id, level) values ('col_two', 'Second', '', 'aud_all', 0)`;
    const moved = await post('boss', '/api/drive/move-collection', { documents: [d], to: 'col_two', folder: null });
    expect(moved.body.moved).toBe(1);
    expect((await source(d)).audience_id).toBe(`kept:${id.boss}:aud_all`);
    expect(await opens('other', d)).toBe(404);
  });
});
