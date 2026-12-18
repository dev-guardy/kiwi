/**
 * A web page whose content goes back to what it was (A → B → A), in a database of its own:
 * the source's current edition must say what the page says now, so the returning content is
 * taken in again as an edition of its own that names the version it repeats (intake.same_as),
 * shares its stored file, comes after B, and is planned like any change. Everything else that
 * has the same bytes is still taken in once (migration 036). Reading and linking run for real,
 * without a model; the web is a server in this process.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

let body = '';
const server: Server = createServer((req, res) => {
  if (req.url === '/notices/rules.html')
    return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  res.writeHead(404, { 'content-type': 'text/plain' }).end('not here');
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
const port = (server.address() as AddressInfo).port;
const url = `http://notices.test:${port}/notices/rules.html`;

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-web-returns-'));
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
  SOFFICE_PATH: '',
  LOG_LEVEL: 'error',
  WORKER_POLL_MS: '30',
  WEB_ALLOW_PRIVATE_NETWORKS: '127.0.0.1/32',
});

const A = `<!doctype html><html><head><title>Opening hours</title></head><body><h1>Opening hours</h1>
<p>The reading room opens at nine in the morning and closes at six in the evening on weekdays.</p>
<p>On Saturdays it opens at ten and closes at one. It is closed on Sundays and public holidays.</p></body></html>`;
const B = A.replace('closes at six in the evening', 'closes at eight in the evening');

describe.skipIf(!db)('a web page that goes back to earlier content', () => {
  let sql: Awaited<typeof import('../src/db.ts')>['sql'];
  let intake: typeof import('../src/web/intake.ts');
  let handlers: typeof import('../src/tasks/handlers.ts');
  let parseTask: typeof import('../src/ingest/parse-task.ts').parseTask;
  let linkTask: typeof import('../src/ingest/link-task.ts').linkTask;
  let registerUpload: typeof import('../src/ingest/upload.ts').registerUpload;
  let preflight: typeof import('../src/ingest/preflight.ts').preflight;
  let col: string;
  let sourceId: string;
  const ids: string[] = [];

  type Version = {
    id: string;
    document_id: string | null;
    sha256: string;
    storage_key: string;
    status: string;
    version_seq: number | null;
    intake: Record<string, unknown>;
  };
  const versions = async () =>
    sql<
      Version[]
    >`select id, document_id, sha256, storage_key, status, version_seq, intake from document_versions order by created_at`;
  const pageRow = async () =>
    (
      await sql<
        Array<{
          state: string;
          reason: string | null;
          detail: string | null;
          version_id: string | null;
          last_changed_at: Date;
          last_checked_at: Date;
        }>
      >`select * from web_pages where url = ${url}`
    )[0]!;
  /** Fetch the page now, with the real worker. */
  const fetchNow = async () => {
    await intake.queueRun(sourceId);
    await handlers.buildWorker(2, ['web_run', 'fetch']).drain(300);
  };
  /** Read and link a version, as the worker would, and set aside what linking queued after it. */
  const readAndLink = async (versionId: string) => {
    await parseTask({ versionId }, { id: `task_${versionId}` });
    await sql`update tasks set status = 'done' where kind = 'parse' and key = ${versionId}`;
    const linked = (await linkTask({ versionId })) as { documentId: string; becameCurrent: boolean };
    return linked;
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    col = (await (await import('../src/seed.ts')).seed()).collectionId;
    intake = await import('../src/web/intake.ts');
    handlers = await import('../src/tasks/handlers.ts');
    ({ parseTask } = await import('../src/ingest/parse-task.ts'));
    ({ linkTask } = await import('../src/ingest/link-task.ts'));
    ({ registerUpload } = await import('../src/ingest/upload.ts'));
    ({ preflight } = await import('../src/ingest/preflight.ts'));
    intake.useResolver(async (host) => {
      if (host !== 'notices.test') throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return [{ address: '127.0.0.1', family: 4 }];
    });
    const sources = await import('../src/web/sources.ts');
    const c = sources.checkRules({
      name: 'Notices',
      origins: [`http://notices.test:${port}`],
      path_prefixes: ['/notices/'],
      start_urls: [url],
      per_minute: 600,
    });
    if (!c.ok) throw new Error(JSON.stringify(c.problems));
    sourceId = await sources.createSource(col, c.rules, null);
  });
  afterAll(async () => {
    intake?.useResolver(undefined);
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
    server.close();
  });

  it('takes in A, then B as a new edition of the same source', async () => {
    body = A;
    await fetchNow();
    const [v1] = await versions();
    ids.push(v1!.id);
    const first = await readAndLink(v1!.id);
    body = B;
    await fetchNow();
    const v2 = (await versions()).find((v) => !ids.includes(v.id))!;
    ids.push(v2.id);
    expect(v2.document_id).toBe(first.documentId);
    expect((await readAndLink(v2.id)).becameCurrent).toBe(true);
    // Editions with printed dates, A's the earlier: the order of dates alone would put A's content first.
    await sql`update document_versions set issued_date = '2026-01-05' where id = ${ids[0]!}`;
    await sql`update document_versions set issued_date = '2026-03-02' where id = ${ids[1]!}`;
  });

  it('files A coming back as a new edition that names the version it repeats, and makes it current', async () => {
    const before = await pageRow();
    await new Promise((r) => setTimeout(r, 20));
    body = A;
    await fetchNow();
    const all = await versions();
    expect(all).toHaveLength(3);
    const [v1, v2, v3] = [...all] as [Version, Version, Version];
    ids.push(v3.id);
    // The same bytes and stored file as A's first version, in the same source, with the fetch on record.
    expect(v3).toMatchObject({
      document_id: v1.document_id,
      sha256: v1.sha256,
      storage_key: v1.storage_key,
      status: 'uploaded',
    });
    expect(v3.intake).toMatchObject({ via: 'web', same_as: v1.id, sha256: v1.sha256, url, status: 200 });
    expect(v1.intake.same_as).toBeUndefined();
    // The page changed: a change date moves, and the page points at the new edition.
    const after = await pageRow();
    expect(after).toMatchObject({ state: 'fetched', reason: 'returned', detail: v1.id, version_id: v3.id });
    expect(after.last_changed_at.getTime()).toBeGreaterThan(before.last_changed_at.getTime());

    // Read and linked like any edition: it comes after B, though it carries A's earlier date, and is current.
    await sql`update tasks set status = 'done' where kind in ('plan', 'index_document', 'relate')`;
    await parseTask({ versionId: v3.id }, { id: `task_${v3.id}` });
    await sql`update document_versions set issued_date = '2026-01-05' where id = ${v3.id}`;
    const linked = (await linkTask({ versionId: v3.id })) as {
      documentId: string;
      becameCurrent: boolean;
      alternateOf?: string;
    };
    expect(linked).toMatchObject({ documentId: v1.document_id, becameCurrent: true });
    expect(linked.alternateOf).toBeUndefined();
    const seq = Object.fromEntries((await versions()).map((v) => [v.id, v.version_seq]));
    expect([seq[v1.id], seq[v2.id], seq[v3.id]]).toEqual([1, 2, 3]);
    const [doc] = await sql<
      { current_version_id: string }[]
    >`select current_version_id from documents where id = ${v1.document_id}`;
    expect(doc!.current_version_id).toBe(v3.id);
    // Its text descends from B's, so what B changed is a change again; the source's pages are planned as for any new edition.
    const lineage = await sql<{ change: string }[]>`select change from version_segments where version_id = ${v3.id}`;
    expect(lineage.length).toBeGreaterThan(0);
    expect(lineage.some((l) => l.change !== 'same')).toBe(true);
    const planned =
      await sql`select 1 from tasks where kind = 'plan' and key = ${v1.document_id} and status = 'queued'`;
    expect(planned).toHaveLength(1);
    const [event] = await sql<
      { kind: string }[]
    >`select kind from events where subject_id = ${v1.document_id} and data->>'version_id' = ${v3.id}`;
    expect(event?.kind).toBe('document.revised');
    // A's segments are A's again: the same text is the same segment.
    const segs = async (v: string) =>
      (
        await sql<
          { segment_id: string }[]
        >`select segment_id from version_segments where version_id = ${v} order by ordinal`
      ).map((r) => r.segment_id);
    expect(await segs(v3.id)).toEqual(await segs(v1.id));
  });

  it('makes nothing more when the same content comes again', async () => {
    await fetchNow();
    expect(await versions()).toHaveLength(3);
    expect(await pageRow()).toMatchObject({ state: 'unchanged', version_id: ids[2] });
  });

  it('still takes any other copy of the same bytes in once, and says so before an upload', async () => {
    const bytes = new TextEncoder().encode(A);
    // An upload of A's bytes, a watched folder's copy, a page naming a version that does not have them: all the same file.
    expect(await registerUpload({ collectionId: col, filename: 'hours.html', data: bytes })).toEqual({
      versionId: ids[0],
      duplicate: true,
    });
    expect(
      await registerUpload({
        collectionId: col,
        filename: 'hours.html',
        data: bytes,
        unattended: true,
        source: 'hours.html',
      }),
    ).toEqual({ versionId: ids[0], duplicate: true });
    expect(await registerUpload({ collectionId: col, filename: 'hours.html', data: bytes, sameAs: ids[1] })).toEqual({
      versionId: ids[0],
      duplicate: true,
    });
    expect(await versions()).toHaveLength(3);
    const pre = await preflight(col, [{ name: 'hours.html', data: bytes }], {
      userId: 'usr_checker',
      login: 'checker',
      name: '점검자',
      isAdmin: false,
      clearance: 0,
      principals: ['all'],
      audiences: ['aud_all'],
    });
    expect(pre!.items[0]!.duplicate).toMatchObject({
      version_id: expect.stringMatching(new RegExp(`^(${ids[0]}|${ids[2]})$`)),
    });
    // The database itself refuses a second copy that does not say it came back.
    const [v1] = await versions();
    await expect(
      sql`insert into document_versions (id, collection_id, filename, format, bytes, sha256, storage_key, intake)
          values ('ver_copy', ${col}, 'copy.html', 'html', 1, ${v1!.sha256}, ${v1!.storage_key}, ${sql.json({ via: 'upload' })})`,
    ).rejects.toMatchObject({ code: '23505' });
  });
});
