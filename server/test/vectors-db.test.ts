/**
 * Texts given their vectors by a server that has not always room for them (llm/client.ts, search/vectors.ts): a shared GPU
 * answers 424, "out of memory", to thirty-two passages at once and gives those of four. And the index filled while it
 * gives none (search/rebuild.ts): everything is in it, found by its words, and has its vector once the model is back.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
// Its waits are not waited for here. On a clock of the test's own, fetch would time its connections by it as well.
vi.mock('../src/util/concurrency.ts', async (real) => ({
  ...(await real<typeof import('../src/util/concurrency.ts')>()),
  sleep: () => Promise.resolve(),
}));

/** How many texts at once it has room for; and what it was asked. */
let room = 4;
let asked: string[][] = [];
/** What was written to the index, by its id. */
const index = new Map<string, Record<string, unknown>>();
const refuses = new Set<string>();

const body = async (req: AsyncIterable<unknown>) => {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text;
};
/** An embedding model whose vector of a text is its length, and an index that keeps what it is given. */
const server: Server = createServer(async (req, res) => {
  const said = await body(req);
  const answer = (status: number, x: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(x));
  };
  if (req.url === '/v1/embeddings') {
    const { input } = JSON.parse(said) as { input: string[] };
    asked.push(input);
    if (input.length > room) return answer(424, { message: 'Backend error: out of memory', code: 424 });
    return answer(200, { data: input.map((t, i) => ({ index: i, embedding: [t.length, 1] })).reverse() });
  }
  if (req.url === '/_bulk') {
    const lines = said.trimEnd().split('\n');
    const items: unknown[] = [];
    for (let i = 0; i < lines.length; i++) {
      const op = JSON.parse(lines[i]!) as { index?: { _id: string }; delete?: { _id: string } };
      const id = (op.index ?? op.delete)!._id;
      if (op.index) {
        const doc = JSON.parse(lines[++i]!) as Record<string, unknown>;
        if (refuses.has(String(doc.article_id))) {
          items.push({ index: { status: 400, error: { reason: 'refused' } } });
          continue;
        }
        index.set(id, doc);
      } else index.delete(id);
      items.push({ index: { status: 200 } });
    }
    return answer(200, { errors: items.some((x) => (x as { index: { status: number } }).index.status >= 300), items });
  }
  if (req.url?.startsWith('/kiwi_v_passages/_search')) {
    const bare = [...index.values()].filter((d) => d.parent && !d.embedding).map((d) => String(d.parent));
    return answer(200, { aggregations: { of: { buckets: [...new Set(bare)].map((key) => ({ key })) } } });
  }
  answer(200, { deleted: 0 });
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-vectors-'));
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: at,
  INDEX_PREFIX: 'kiwi_v',
  LLM_BASE_URL: '',
  RERANK_BASE_URL: '',
  EMBEDDING_BASE_URL: `${at}/v1`,
  EMBEDDING_DIMS: '2',
  EMBEDDING_BATCH: '8',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('vectors from a model with little room', () => {
  let sql: typeof import('../src/db.ts').sql;
  let vectors: typeof import('../src/search/vectors.ts');
  let rebuild: typeof import('../src/search/rebuild.ts');
  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    vectors = await import('../src/search/vectors.ts');
    rebuild = await import('../src/search/rebuild.ts');
    for (const [id, title, text] of [
      ['one', '등대', '등대는 해가 지면 켠다.'],
      ['two', '부표', '부표는 봄에 칠한다.'],
    ] as const) {
      await sql`insert into topics (id, kind, name, name_norm, dirty) values (${`top_${id}`}, 'concept', ${title}, ${title}, false)`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary)
                values (${`art_${id}`}, ${`top_${id}`}, 'aud_all', ${['aud_all']}, 0, ${title}, ${title}, '')`;
      await sql`insert into revisions (id, article_id, seq, title, body, required_audiences, input_hash, change_kind, author)
                values (${`rev_${id}`}, ${`art_${id}`}, 1, ${title}, ${text}, ${['aud_all']}, 'h', 'created', 'agent:1')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    }
  });
  beforeEach(() => {
    asked = [];
    room = 4;
    refuses.clear();
  });
  afterAll(async () => {
    await new Promise((ok) => server.close(ok));
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });
  const texts = (n: number, letter: string) => Array.from({ length: n }, (_, i) => letter.repeat(i + 1));

  it('are asked for by halves where they were too many at once, and come in their order', async () => {
    expect(await vectors.vectorsFor(texts(8, 'a'))).toEqual(texts(8, 'a').map((t) => [t.length, 1]));
    expect(asked.map((x) => x.length)).toEqual([8, 4, 4]);
  });

  it('are kept as far as they came, so that the next time asks for the rest alone', async () => {
    room = 8;
    await vectors.vectorsFor(texts(8, 'b'));
    asked = [];
    await vectors.vectorsFor([...texts(8, 'b'), 'new']);
    expect(asked).toEqual([['new']]);
  });

  it('are not waited for by the index: all of it is there, and what has none is given its vector afterwards', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      room = 0;
      const without = await rebuild.reindexAll();
      expect(without).toMatchObject({ articles: 2, failed: [] });
      const passages = () => [...index.values()].filter((d) => d.type === 'section');
      expect(passages().map((d) => d.text)).toEqual(
        expect.arrayContaining(['등대는 해가 지면 켠다.', '부표는 봄에 칠한다.']),
      );
      expect(passages().every((d) => !d.embedding)).toBe(true);

      room = 4;
      vi.setSystemTime(Date.now() + 60_000);
      expect(await rebuild.fillVectors()).toBe(2);
      expect(passages().every((d) => d.embedding)).toBe(true);
      expect(await rebuild.fillVectors()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('do not keep the rest of the wiki out of the index for one page it refuses', async () => {
    index.clear();
    refuses.add('art_one');
    const done = await rebuild.reindexAll();
    expect(done.failed.map((f) => f.id)).toEqual(['art_one']);
    expect([...index.values()].some((d) => d.article_id === 'art_two')).toBe(true);
    await expect(rebuild.reindexTask({})).rejects.toThrow('1 not indexed');
  });
});
