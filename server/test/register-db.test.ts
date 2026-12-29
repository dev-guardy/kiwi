/**
 * A register of thousands of rows as a source, in a database of its own: every row is a passage, what a model is
 * asked to read of the file holds none of them, the source is sent without them all, and a row found by search is
 * opened by its own address (segment/segmenter.ts recordPassages, api/views.ts, api/reader.ts, compile/memo.ts).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

/** Everything the stand-in model was sent. It answers nothing: a file is read as well as it can be without one. */
const sent: string[] = [];
const model: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    sent.push(raw);
    res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"no"}}');
  });
});
await new Promise<void>((done) => model.listen(0, '127.0.0.1', () => done()));

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-register-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
  LLM_MODEL: 'stand-in',
  LOG_LEVEL: 'error',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const no = (i: number) => `가람-${String(i).padStart(5, '0')}`;
const register = (n: number, extra: Record<number, string> = {}) =>
  [
    '관리번호,품명,보관 장소,수량',
    ...Array.from({ length: n }, (_, i) =>
      [
        ...(extra[i + 1] ? [extra[i + 1]!] : []),
        `${no(i + 1)},접이식 의자 ${(i * 37) % 991}호,별관 ${(i % 7) + 1}층,${(i * 13) % 50}`,
      ].join('\n'),
    ),
  ].join('\n');

describe.skipIf(!db)('a register of thousands of rows', () => {
  let sql: typeof import('../src/db.ts').sql;
  let views: typeof import('../src/api/views.ts');
  let documentId: string;
  let versionId: string;
  const viewer = {
    userId: 'u',
    login: 'u',
    name: 'u',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
  } as never;
  /** A file taken in, as the next edition of a source where one is given. */
  const take = async (filename: string, text: string, into?: string) => {
    const upload = await import('../src/ingest/upload.ts');
    const parse = await import('../src/ingest/parse-task.ts');
    const link = await import('../src/ingest/link-task.ts');
    const [c] = await sql<{ id: string }[]>`select id from collections order by created_at limit 1`;
    const r = await upload.registerUpload({ collectionId: c!.id, filename, data: new TextEncoder().encode(text) });
    await parse.parseTask({ versionId: r.versionId }, { id: '1' });
    const linked = (await link.linkTask({ versionId: r.versionId, ...(into ? { into, by: 'admin' } : {}) })) as {
      documentId: string;
    };
    return { versionId: r.versionId, documentId: linked.documentId };
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    await (await import('../src/seed.ts')).seed();
    views = await import('../src/api/views.ts');
    ({ documentId, versionId } = await take('비품 대장.csv', register(4000)));
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
    model.close();
  });

  const holding = (row: number, version = versionId) =>
    sql<{ id: string; kind: string; ordinal: number }[]>`
      select s.id, s.kind, vs.ordinal from version_segments vs join segments s on s.id = vs.segment_id
      -- What the register comes to shows its first rows as examples (tables/tally.ts).
      where vs.version_id = ${version} and s.kind <> 'tally' and strpos(s.text, ${`| ${no(row)} |`}) > 0`;

  it('has every row in one passage', async () => {
    for (const i of [1, 500, 1000, 1001, 2222, 3989, 3995, 4000]) expect(await holding(i), no(i)).toHaveLength(1);
    // The rows the text shows and those only kept to be found are both entries of a register: found, and told by its tally.
    expect((await holding(2222))[0]!.kind).toBe('rows');
    expect((await holding(3))[0]!.kind).toBe('rows');
    const [tally] = await sql<{ text: string; material: boolean }[]>`
      select s.text, s.material from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${versionId} and s.kind = 'tally'`;
    expect(tally!.material).toBe(true);
    expect(tally!.text).toContain('4,000행');
  });

  it('is read by a model without them', async () => {
    const memo = await import('../src/compile/memo.ts');
    await memo.readDocument(documentId, versionId).catch(() => undefined);
    expect(sent.length).toBeGreaterThan(0);
    // Rows the text shows are read; those only kept to be found are not.
    expect(sent.some((s) => s.includes(no(3)))).toBe(true);
    expect(sent.filter((s) => s.includes(no(2222)) || s.includes(no(1500)))).toEqual([]);
  });

  it('is sent without them all, and says so', async () => {
    const doc = (await views.loadDocument(viewer, documentId))!;
    const [{ n }] = (await sql`
      select count(*)::int as n from version_segments vs where vs.version_id = ${versionId} and vs.key like 'rows:%'`) as unknown as [
      { n: number },
    ];
    expect(doc.row_runs_left).toBe(n - 40);
    // All the text shows of it, whichever row that is.
    for (const i of [1, 60, 500])
      expect(
        doc.segments.some((s) => s.text.includes(`| ${no(i)} |`)),
        no(i),
      ).toBe(true);
    // What the text shows of the sheet's foot is sent though it stands after them.
    expect(doc.segments.some((s) => s.text.includes(no(4000)))).toBe(true);
  });

  it('says that rows are left out where they are of a later sheet, few as the ones sent are', async () => {
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id)
              select 'doc_sheets', id, 'Two sheets', 'two sheets', 'aud_all' from collections order by created_at limit 1`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              select 'ver_sheets', 'doc_sheets', id, 'two.xlsx', 'xlsx', 1, 'two', 'two', 'linked', 1 from collections order by created_at limit 1`;
    await sql`update documents set current_version_id = 'ver_sheets' where id = 'doc_sheets'`;
    // Ten runs of the first sheet, then text, then twenty of the second.
    for (const k of [...Array.from({ length: 10 }, (_, i) => i), ...Array.from({ length: 20 }, (_, i) => 90 + i)]) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${`seg_run${k}`}, 'doc_sheets', ${`run${k}`}, 'rows', ${`rows ${k}`}, ${`| crate | ${k} |`}, 5, 'ver_sheets')`;
      await sql`insert into version_segments (version_id, segment_id, ordinal, key, label, change) values ('ver_sheets', ${`seg_run${k}`}, ${k}, ${`rows:${k}`}, ${`rows ${k}`}, 'same')`;
    }
    const doc = (await views.loadDocument(viewer, 'doc_sheets'))!;
    expect(doc.segments).toHaveLength(10);
    expect(doc.row_runs_left).toBe(20);
  });

  it('opens a run of rows by its own address, with the runs beside it', async () => {
    const { reader } = await import('../src/api/reader.ts');
    const { Hono } = await import('hono');
    const app = new Hono<{ Variables: { viewer: never } }>();
    app.use(async (c, next) => {
      c.set('viewer', viewer);
      await next();
    });
    app.route('/', reader as never);
    const [at] = await holding(3500);
    const got = (await (
      await app.request(`/segments/${at!.id}/context?before=2&after=2&version=${versionId}`)
    ).json()) as {
      version_id: string;
      passage: { id: string; ordinal: number; text: string };
      before: unknown[];
      after: unknown[];
    };
    expect(got.version_id).toBe(versionId);
    expect(got.passage).toMatchObject({ id: at!.id, ordinal: at!.ordinal });
    expect(got.passage.text).toContain(no(3500));
    expect([got.before.length, got.after.length]).toEqual([2, 2]);
  });

  it('keeps its rows the passages they were in the next edition, and compares only what changed', async () => {
    const before = await holding(3500);
    const next = await take('비품 대장.csv', register(4000, { 2500: '가람-새것,이동식 칠판,본관 1층,1' }));
    expect(next.documentId).toBe(documentId);
    expect((await holding(3500, next.versionId))[0]!.id).toBe(before[0]!.id);
    const c = (await views.compareVersion(viewer, next.versionId))!;
    const text = c.rows.filter((r) => r.change !== 'same').map((r) => r.new?.text ?? '');
    expect(text.some((t) => t.includes('이동식 칠판'))).toBe(true);
    expect(c.rows.filter((r) => /\d행$|^.*rows /i.test(r.new?.label ?? r.old?.label ?? '')).length).toBeLessThan(20);
  });

  it('tells a passage of a short table, and only finds it once the table is a register, and the other way round', async () => {
    const short = await take('작은 대장.csv', register(60));
    const at = async (versionId: string) => {
      const [row] = await sql<{ id: string; kind: string; material: boolean }[]>`
        select s.id, s.kind, s.material from version_segments vs join segments s on s.id = vs.segment_id
        where vs.version_id = ${versionId} and s.kind <> 'tally' and strpos(s.text, ${`| ${no(3)} |`}) > 0`;
      return row!;
    };
    const told = await at(short.versionId);
    expect(told).toMatchObject({ material: true });
    expect(told.kind).not.toBe('rows');
    const long = await take('작은 대장.csv', register(900), short.documentId);
    expect(long.documentId).toBe(short.documentId);
    expect(await at(long.versionId)).toMatchObject({ kind: 'rows', material: false });
    const again = await take('작은 대장.csv', `${register(60)}\n`, short.documentId);
    expect(await at(again.versionId)).toMatchObject({ kind: told.kind, material: true });
  });
});
