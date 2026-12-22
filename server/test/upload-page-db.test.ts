/**
 * What the upload page and a source's versions are told about uploads (api/app.ts, views.ts),
 * over HTTP against a database of its own: the limits said before any file is chosen, whether
 * a collection is read by everyone, and who uploaded a file. The uploader's own files are marked
 * as theirs (they may read them again or take them back), an administrator sees the uploader's
 * name, and nobody else learns who uploaded what.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-upload-page-'));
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
  LOG_LEVEL: 'error',
});

const RULE = [
  '시험부대 보안점검 내규',
  '',
  '제1조(목적) 이 내규는 시험부대의 정기 보안점검 절차를 정함을 목적으로 한다.',
  '제2조(점검 주기) 보안점검관은 분기마다 1회 점검한다.',
].join('\n');

describe.skipIf(!db)('what the upload page is told', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let admin = '';
  let member = '';
  let shared = '';
  let closed = '';
  let versionId = '';
  let documentId = '';

  const get = async (token: string, path: string) => {
    const res = await app.request(path, { headers: { authorization: `Bearer ${token}`, 'accept-language': 'en' } });
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    shared = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    const { createUser, login } = await import('../src/auth/session.ts');
    const acl = await import('../src/auth/acl.ts');
    const boss = await createUser({ login: 'boss', name: 'Administrator', password: 'boss-password-1', isAdmin: true });
    const reader = await createUser({ login: 'reader', name: 'Reader', password: 'reader-password-1' });
    admin = (await login('boss', 'boss-password-1'))!.token;
    member = (await login('reader', 'reader-password-1'))!.token;
    // A collection read by one group, both people in it: seen by both, read by not everyone.
    await sql`insert into groups (id, key, name) values ('grp_hr', 'hr', 'HR')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_hr', ${boss}), ('grp_hr', ${reader})`;
    const hr = await acl.ensureAudience(['group:grp_hr'], 'HR');
    closed = 'col_hr';
    await sql`insert into collections (id, name, description, audience_id, level) values (${closed}, 'HR', '', ${hr}, 0)`;

    // The administrator uploads a file the way the page sends it; it is read and linked as the worker would.
    const form = new FormData();
    form.append('files', new File([RULE], 'rule.txt', { type: 'text/plain' }));
    const res = await app.request(`/api/collections/${shared}/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin}` },
      body: form,
    });
    const sent = (await res.json()) as { results: Array<{ ok: boolean; version_id: string }> };
    expect(res.status).toBe(200);
    expect(sent.results[0]?.ok).toBe(true);
    versionId = sent.results[0]!.version_id;
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId }, { id: '1' });
    documentId = (
      (await (await import('../src/ingest/link-task.ts')).linkTask({ versionId })) as { documentId: string }
    ).documentId;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('says the limits of one upload before any file is chosen', async () => {
    const r = await get(member, '/api/formats');
    expect(r.status).toBe(200);
    const { limits } = r.body;
    for (const k of ['max_file_bytes', 'archive_files', 'max_unpacked_bytes', 'mail_attachments'])
      expect(limits[k], k).toBeGreaterThan(0);
  });

  it('says whether everyone reads a collection', async () => {
    const r = await get(admin, '/api/collections');
    const by = new Map(
      (r.body.collections as Array<{ id: string; everyone: boolean; audience: string }>).map((c) => [c.id, c]),
    );
    expect(by.get(shared)?.everyone).toBe(true);
    expect(by.get(closed)?.everyone).toBe(false);
    expect(by.get(closed)?.audience).toBe('HR');
  });

  it("marks the uploader's own files, names the uploader to administrators and to nobody else", async () => {
    const mine = (await get(admin, '/api/pipeline')).body.files.find((f: { id: string }) => f.id === versionId);
    expect(mine.mine).toBe(true);
    expect(mine.intake.uploaded_by_name).toBe('Administrator');
    expect(mine).not.toHaveProperty('uploader_name');

    const theirs = (await get(member, '/api/pipeline')).body.files.find((f: { id: string }) => f.id === versionId);
    expect(theirs.mine).toBe(false);
    expect(theirs.intake).not.toHaveProperty('uploaded_by');
    expect(theirs.intake).not.toHaveProperty('uploaded_by_name');
    expect(JSON.stringify(theirs)).not.toContain('Administrator');
  });

  it('counts, for the mark beside the drive, the reading that can go on: what waits for a model is not under way', async () => {
    const { enqueue } = await import('../src/tasks/queue.ts');
    const reading = async () => (await get(admin, '/api/pipeline/reading')).body.reading as number;
    const before = await reading();
    await enqueue('relate', 'doc_reading_test', {});
    expect(await reading()).toBe(before);
    await enqueue('parse', 'ver_reading_test', {});
    expect(await reading()).toBe(before + 1);
    await sql`delete from tasks where key in ('doc_reading_test', 'ver_reading_test')`;
  });

  it("says the same in a source's versions", async () => {
    const asAdmin = (await get(admin, `/api/documents/${documentId}`)).body;
    const v = asAdmin.versions.find((x: { id: string }) => x.id === versionId);
    expect(v.mine).toBe(true);
    expect(v.intake.uploaded_by_name).toBe('Administrator');

    const asMember = (await get(member, `/api/documents/${documentId}`)).body;
    const w = asMember.versions.find((x: { id: string }) => x.id === versionId);
    expect(w.mine).toBe(false);
    expect(w.intake).not.toHaveProperty('uploaded_by');
    expect(JSON.stringify(asMember.versions)).not.toContain('Administrator');
  });
});
