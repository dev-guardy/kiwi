/**
 * A name left in other letters than the question ("GRX의 순이익은?"): the source that writes of it is in another language
 * and shares nothing else with the question, so it is searched for by the name where what was found does not write it
 * (search/rare.ts). The index is a stand-in.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const hit = (id: string, text: string, score = 5) => ({
  _id: `segment:seg_${id}`,
  _score: score,
  _source: {
    type: 'segment',
    parent: `doc_${id}`,
    document_id: `doc_${id}`,
    segment_id: `seg_${id}`,
    anchor: '',
    heading: '',
    text,
    kind: 'text',
  },
});
const some = (hits: unknown[]) => ({ hits: { total: { value: hits.length }, hits } });

/** What the words of a question find, and how many passages write each name. */
let byWords: unknown[] = [];
let written: Record<string, number> = {};
let asked: string[] = [];

const stub = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  res.writeHead(200, { 'content-type': 'application/json' });
  if (!req.url?.startsWith('/_msearch')) return res.end(JSON.stringify(some([])));
  const bodies = body
    .trimEnd()
    .split('\n')
    .filter((_, i) => i % 2 === 1);
  asked.push(...bodies);
  const responses = bodies.map((l) => {
    const { aggs } = JSON.parse(l) as {
      aggs?: { of: { filters: { filters: Record<string, { multi_match: { query: string } }> } } };
    };
    if (aggs) {
      const buckets = Object.fromEntries(
        Object.entries(aggs.of.filters.filters).map(([k, f]) => [k, { doc_count: written[f.multi_match.query] ?? 0 }]),
      );
      return { ...some([]), aggregations: { of: { buckets } } };
    }
    if (l.includes('"type":"phrase"')) return some([hit('named', 'We cover GRX. Net profit 17.')]);
    return l.includes('heading^2') ? some(byWords) : some([]);
  });
  res.end(JSON.stringify({ responses }));
});
await new Promise<void>((ok) => stub.listen(0, '127.0.0.1', ok));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`,
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LLM_BASE_URL: '',
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('a name in other letters than the question', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  const found = async (q: string) => {
    const r = await app.request(`/api/search?q=${encodeURIComponent(q)}`);
    expect(r.status).toBe(200);
    return ((await r.json()) as { hits: Array<{ id: string }> }).hits.map((x) => x.id.replace('doc_', ''));
  };

  beforeAll(async () => {
    const { migrate } = await import('../src/db.ts');
    ({ sql } = await import('../src/db.ts'));
    await assertThrowaway(sql);
    await migrate();
    await (await import('../src/seed.ts')).seed();
    ({ app } = await import('../src/api/app.ts'));
    const [c] = await sql<{ id: string }[]>`select id from collections limit 1`;
    for (const id of ['named', 'one', 'two', 'three'])
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${`doc_${id}`}, ${c!.id}, ${id}, ${id}, 'aud_all')`;
  });
  afterAll(async () => {
    await new Promise((ok) => stub.close(ok));
    await sql?.end();
    await db?.drop();
  });
  beforeEach(() => {
    asked = [];
    written = { GRX: 35 };
    byWords = ['one', 'two', 'three'].map((id, i) => hit(id, '순이익 전망 표', 9 - i));
  });
  const byName = () => asked.filter((l) => !l.includes('"aggs"') && l.includes('"type":"phrase"')).length;

  it('brings what writes it, where nothing found does', async () => {
    expect(await found('GRX 순이익 전망')).toContain('named');
    expect(byName()).toBe(1);
  });

  it('is not searched again where what was found writes it, or nothing does', async () => {
    byWords = ['one', 'two', 'three'].map((id, i) => hit(id, 'GRX 순이익', 9 - i));
    expect(await found('GRX 순이익 추이')).toEqual(['one', 'two', 'three']);
    written = {};
    byWords = byWords.map((_, i) => hit(['one', 'two', 'three'][i]!, '순이익 전망 표', 9 - i));
    expect(await found('GRX 순이익 비교')).toEqual(['one', 'two', 'three']);
    expect(byName()).toBe(0);
  });

  it('is nothing in a question of one script', async () => {
    await found('순이익 전망 비교');
    await found('net profit outlook');
    expect(asked.some((l) => l.includes('"aggs"'))).toBe(false);
  });
});
