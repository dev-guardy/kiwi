/**
 * Results that share only some of a query's words and mean nothing like it: put to the cross-encoder where there is one
 * that knows what no match is, and gone otherwise. The index, the embedder and the cross-encoder are stand-ins.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const ids = ['near', ...Array.from({ length: 10 }, (_, i) => `part${i}`)];
const hit = (id: string, score: number) => ({
  _id: `section:art_${id}#a`,
  _score: score,
  _source: {
    type: 'section',
    parent: `art_${id}`,
    article_id: `art_${id}`,
    anchor: 'a',
    heading: id,
    text: `Text of ${id}.`,
    kind: 'doc',
  },
});
const none = { hits: { total: { value: 0 }, hits: [] } };
const some = (hits: unknown[]) => ({ hits: { total: { value: hits.length }, hits } });

/** What the cross-encoder makes of a text, by the page it is of; and the texts it was given. */
let scores: Record<string, number> = {};
let judged: string[] = [];
let rerankerUp = true;

const stub = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const say = (status: number, o: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(o));
  };
  if (req.url?.includes('/embeddings')) {
    const { input } = JSON.parse(body) as { input: string[] };
    return say(200, { data: input.map((_, index) => ({ index, embedding: [1, 0, 0, 0] })) });
  }
  if (req.url?.includes('/rerank')) {
    if (!rerankerUp) return say(503, { error: 'away' });
    const { documents } = JSON.parse(body) as { documents: string[] };
    judged = documents;
    const of = (d: string) =>
      ids.filter((id) => new RegExp(`\\b${id}\\b`).test(d)).map((id) => scores[id] ?? 0)[0] ?? 0;
    return say(200, { results: documents.map((d, index) => ({ index, relevance_score: of(d) })) });
  }
  if (!req.url?.startsWith('/_msearch')) return say(200, none);
  // Nearest in meaning: one page. By words: that one is not among them, ten others share a word or two.
  const lines = body.trimEnd().split('\n');
  const responses = lines
    .filter((_, i) => i % 2 === 1)
    .map((l) =>
      l.includes('"knn"')
        ? some([hit('near', 0.9)])
        : l.includes('heading^2')
          ? some(ids.slice(1).map((id, i) => hit(id, 9 - i / 2)))
          : none,
    );
  say(200, { responses });
});
await new Promise<void>((ok) => stub.listen(0, '127.0.0.1', ok));
const at = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: at,
  EMBEDDING_BASE_URL: `${at}/v1`,
  EMBEDDING_DIMS: '4',
  RERANK_BASE_URL: `${at}/v1`,
  RERANK_MIN_SCORE: '0.1',
  LLM_BASE_URL: '',
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('results that share only some of the words', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let n = 0;
  const found = async () => {
    // Another query each time: an answer is remembered.
    n += 1;
    const r = await app.request(`/api/search?q=${encodeURIComponent(`crate weights ${n}`)}`);
    expect(r.status).toBe(200);
    return ((await r.json()) as { hits: Array<{ id: string }> }).hits.map((x) => x.id.replace('art_', ''));
  };

  beforeAll(async () => {
    const { migrate } = await import('../src/db.ts');
    ({ sql } = await import('../src/db.ts'));
    await assertThrowaway(sql);
    await migrate();
    await (await import('../src/seed.ts')).seed();
    ({ app } = await import('../src/api/app.ts'));
    for (const id of ids) {
      await sql`insert into topics (id, kind, name, name_norm, dirty) values (${`top_${id}`}, 'concept', ${id}, ${id}, false)`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary)
                values (${`art_${id}`}, ${`top_${id}`}, 'aud_all', ${['aud_all']}, 0, ${id}, ${id}, '')`;
      await sql`insert into revisions (id, article_id, seq, title, body, required_audiences, input_hash, change_kind, author)
                values (${`rev_${id}`}, ${`art_${id}`}, 1, ${id}, ${`Text of ${id}.`}, ${['aud_all']}, 'h', 'created', 'agent:1')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    }
  });
  afterAll(async () => {
    await new Promise((ok) => stub.close(ok));
    await sql?.end();
    await db?.drop();
  });
  beforeEach(() => {
    judged = [];
    rerankerUp = true;
  });

  it('are kept where the cross-encoder says they answer, the best few of them asked about', async () => {
    scores = { near: 0.3, part0: 0.05, part1: 0.8, part9: 0.9 };
    expect(await found()).toEqual(['part1', 'near']);
    // The eight the words put first, beside the one that is near: the ninth and tenth are not asked about.
    expect(judged).toHaveLength(9);
  });

  it('need a little more than a match to be one', async () => {
    scores = { near: 0.11, part0: 0.11 };
    expect(await found()).toEqual(['near']);
  });

  it('are gone where the cross-encoder does not answer', async () => {
    scores = { part1: 0.8 };
    rerankerUp = false;
    expect(await found()).toEqual(['near']);
  });

  it('are in no doubt where the page is found for certain by the variant of it for fewer readers', async () => {
    // One topic written twice: the page near in meaning, and a fuller one found by a word of the query.
    await sql`update articles set topic_id = 'top_part0', variant_key = 'aud_all+' where id = 'art_near'`;
    await sql`update articles set required_audiences = ${['aud_all', 'aud_all']} where id = 'art_part0'`;
    scores = { part0: 0.11 };
    expect(await found()).toEqual(['part0']);
  });
});
