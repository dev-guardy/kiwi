/**
 * Pictures read again in place after the way they are read changed (ingest/reread-figures.ts), against a database of
 * its own: the passage takes the new words, the page written from it is told, and what people corrected stays so.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-reread-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'none',
  VISION_BASE_URL: 'http://127.0.0.1:1',
  VISION_MODEL: 'eye',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'error',
});

const model = vi.hoisted(() => ({ reading: { kind: 'table', description: '', text: '' }, read: 0 }));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { purpose: string }, schema: { parse: (x: unknown) => unknown }) => {
    if (o.purpose !== 'vision.figure') return schema.parse({ decorative: false });
    model.read++;
    return schema.parse(model.reading);
  }),
}));
vi.mock('../src/search/indexer.ts', async (original) => ({
  ...(await original<typeof import('../src/search/indexer.ts')>()),
  indexDocument: vi.fn(async () => {}),
  refreshIndices: vi.fn(async () => {}),
}));

const OLD = { kind: 'table', description: '게시판 크기 표이다.', text: '| 정문 본관 | 3.0m |\n| 별관 | 2.9m |' };
const NEW = {
  kind: 'table',
  description: '게시판의 크기를 적은 표이다.',
  text: '| 정문 | 3.0m |\n| 본관 | 2.9m |\n| 별관 | 2.7m |',
};
const passage = (r: { description: string; text: string }) =>
  `[그림] 표 3. 게시판\n${r.description}\n그림 속 글자:\n${r.text}`;

describe('a new reading of a picture', () => {
  it('tells a page something where its letters or figures are others, not where the same is said otherwise', async () => {
    const { saysOtherwise } = await import('../src/ingest/reread-figures.ts');
    const was = { kind: 'table' as const, description: '크기는 셋이다.', text: '| 정문 | 3.0m |' };
    expect(saysOtherwise(was, { ...was, text: '|정문|3.0m|', description: '크기를 적은 표이다.' })).toBe(false);
    expect(saysOtherwise(was, { ...was, text: '| 정문 | 2.9m |' })).toBe(true);
    expect(saysOtherwise(was, { ...was, description: '크기는 3가지이다.' })).toBe(true);
    const photo = { kind: 'photo' as const, description: '두 사람이 서 있다.', text: '' };
    expect(saysOtherwise(photo, { ...photo, description: '2명이 서 있다.' })).toBe(false);
  });
});

describe.skipIf(!db)('a picture read with older instructions', () => {
  let sql: typeof import('../src/db.ts').sql;
  let reread: typeof import('../src/ingest/reread-figures.ts').rereadFigures;
  let segment = '';
  let media = '';

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    ({ rereadFigures: reread } = await import('../src/ingest/reread-figures.ts'));
    const { registerUpload } = await import('../src/ingest/upload.ts');
    const { putFile } = await import('../src/storage.ts');
    const [col] = await sql<{ id: string }[]>`select id from collections limit 1`;
    const up = await registerUpload({
      collectionId: col!.id,
      filename: 'boards.txt',
      data: new TextEncoder().encode('게시판 안내\n게시판의 크기는 표 3과 같다.\n표에 없는 곳은 따로 정한다.'),
    });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: up.versionId }, { id: '1' });
    const { documentId } = (await (
      await import('../src/ingest/link-task.ts')
    ).linkTask({
      versionId: up.versionId,
    })) as { documentId: string };
    // A picture among its passages, as an older reading left it.
    const { createCanvas } = await import('@napi-rs/canvas');
    const png = new Uint8Array(createCanvas(40, 30).toBuffer('image/png'));
    await putFile('media/boards.png', png);
    media = 'med_boards';
    segment = 'seg_boards';
    await sql`
      insert into media (id, mime, bytes, width, height, storage_key, reading, read_model)
      values (${media}, 'image/png', ${png.length}, 40, 30, 'media/boards.png',
        ${sql.json({ ...OLD, v: 1, checked: true, fixes: [{ misread: '별관', printed: '신관' }] })}, 'eye')`;
    await sql`
      insert into segments (id, document_id, norm_hash, kind, label, path, text, tokens, material, media_id, created_version_id)
      values (${segment}, ${documentId}, 'h-boards', 'figure', '', '{}', ${passage(OLD)}, 10, true, ${media}, ${up.versionId})`;
    await sql`
      insert into version_segments (version_id, ordinal, segment_id, key, label, path)
      select ${up.versionId}, max(ordinal) + 1, ${segment}, 'boards', '', '{}' from version_segments where version_id = ${up.versionId}`;
    // Both pages have the picture among their material, and one of them cites it.
    for (const [id, name, cites] of [
      ['top_boards', '게시판', true],
      ['top_doors', '출입문', false],
    ] as const) {
      await sql`insert into topics (id, kind, name, name_norm, dirty) values (${id}, 'concept', ${name}, ${name}, false)`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${id}, ${segment}, ${documentId})`;
      await sql`
        insert into articles (id, topic_id, variant_key, title, title_norm, status, required_audiences)
        values (${`art_${id}`}, ${id}, 'v', ${name}, ${name}, 'published', '{}')`;
      await sql`
        insert into revisions (id, article_id, seq, title, body, evidence_document_ids, required_audiences, input_hash, change_kind, author)
        values (${`rev_${id}`}, ${`art_${id}`}, 1, ${name}, '본문', ${[documentId]}, '{}', 'h', 'created', 'ai')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
      if (cites) await sql`insert into citations (revision_id, segment_id) values (${`rev_${id}`}, ${segment})`;
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  const text = async () => (await sql<{ text: string }[]>`select text from segments where id = ${segment}`)[0]!.text;

  it('is counted without being read, when only asked how many there are', async () => {
    expect(await reread({ dry: true })).toMatchObject({ due: 1, read: 0 });
    expect(model.read).toBe(0);
  });

  it('gives its passage the new words and tells the page that cites it, with what people corrected before still corrected', async () => {
    model.reading = NEW;
    expect(await reread({ most: 6 })).toMatchObject({ due: 1, read: 1, changed: 1, failed: 0, documents: 1 });
    expect(await text()).toBe(passage({ ...NEW, text: NEW.text.replace('별관', '신관') }));
    const [kept] = await sql<{ reading: { fixes: unknown[]; v: number } }[]>`
      select reading from media where id = ${media}`;
    expect(kept!.reading.fixes).toHaveLength(1);
    const told = await sql<{ id: string }[]>`select id from topics where dirty`;
    expect(told.map((t) => t.id)).toEqual(['top_boards']);
  });

  it('is not read a second time', async () => {
    expect(await reread()).toMatchObject({ due: 0, read: 0 });
    expect(model.read).toBe(1);
  });
});
