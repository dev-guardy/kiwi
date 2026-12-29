/**
 * The search index not answering: a search says it cannot look, never that there is nothing to find, and what it said
 * while the index was away is not what the next reader gets once it is back.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

type State = 'whole' | 'found' | 'part' | 'none' | 'missing';
let state: State = 'whole';
let asked = 0;
/** The ids written to it, when it is filled. */
const written: string[] = [];
const nothing = { hits: { total: { value: 0 }, hits: [] } };
/** The one passage it finds, of the one page there is. */
const passage = {
  _id: 'section:art_kept#a',
  _score: 12,
  _source: {
    type: 'section',
    parent: 'art_kept',
    article_id: 'art_kept',
    anchor: 'a',
    heading: 'Kept',
    text: 'Kept.',
    kind: 'doc',
  },
};
const found = { hits: { total: { value: 1 }, hits: [passage] } };
const missing = { error: { type: 'index_not_found_exception', reason: 'no such index' }, status: 404 };
const failed = { error: { type: 'search_phase_execution_exception', reason: 'all shards failed' }, status: 503 };

/** An index that finds nothing, or one passage, in as many answers as were asked for, or fails as told. */
const index: Server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (state === 'whole' && req.url?.startsWith('/_bulk')) {
    for (const line of body.split('\n')) {
      const id = /^\{"index":/.test(line) && (JSON.parse(line) as { index: { _id: string } }).index._id;
      if (id) written.push(id);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ errors: false, items: [] }));
    return;
  }
  if (!req.url?.startsWith('/_msearch')) {
    res.writeHead(state === 'whole' || state === 'found' ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify(state === 'whole' || state === 'found' ? nothing : failed));
    return;
  }
  asked += 1;
  const answers = Array.from({ length: body.trimEnd().split('\n').length / 2 }, (_, i) => {
    if (state === 'none') return failed;
    if (state === 'missing') return missing;
    if (state === 'found') return found;
    return state === 'part' && i === 0 ? failed : nothing;
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ responses: answers }));
});
await new Promise<void>((ok) => index.listen(0, '127.0.0.1', ok));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: `http://127.0.0.1:${(index.address() as AddressInfo).port}`,
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LLM_BASE_URL: '',
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('a search while the index does not answer', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  const search = (q: string) => app.request(`/api/search?q=${encodeURIComponent(q)}`);

  beforeAll(async () => {
    const { migrate } = await import('../src/db.ts');
    ({ sql } = await import('../src/db.ts'));
    await assertThrowaway(sql);
    await migrate();
    await (await import('../src/seed.ts')).seed();
    ({ app } = await import('../src/api/app.ts'));
    await sql`insert into topics (id, kind, name, name_norm, dirty) values ('top_kept', 'concept', 'Kept', 'kept', false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary)
              values ('art_kept', 'top_kept', 'aud_all', ${['aud_all']}, 0, 'Kept', 'kept', '')`;
    await sql`insert into revisions (id, article_id, seq, title, body, required_audiences, input_hash, change_kind, author)
              values ('rev_kept', 'art_kept', 1, 'Kept', 'Kept.', ${['aud_all']}, 'h', 'created', 'agent:1')`;
    await sql`update articles set current_revision_id = 'rev_kept' where id = 'art_kept'`;
  });
  afterAll(async () => {
    await new Promise((ok) => index.close(ok));
    await sql?.end();
    await db?.drop();
  });

  it.each<[State, string]>([
    ['none', 'no shard answers'],
    ['missing', 'the index is being made'],
  ])('is refused as briefly unavailable when %s (%s), and asked again afterwards', async (how) => {
    state = how;
    const away = await search(`filing deadline ${how}`);
    expect(away.status).toBe(503);
    expect(Number(away.headers.get('retry-after'))).toBeGreaterThan(0);

    state = 'whole';
    const back = await search(`filing deadline ${how}`);
    expect(back.status).toBe(200);
    expect(((await back.json()) as { total: number }).total).toBe(0);
  });

  it('answers with what the rest of the index has, says so, and does not keep it', async () => {
    state = 'part';
    const half = await search('retention period');
    expect(half.status).toBe(200);
    expect(((await half.json()) as { stages: { degraded?: string[] } }).stages.degraded).toEqual(['index']);

    state = 'whole';
    asked = 0;
    const whole = (await (await search('retention period')).json()) as { stages: { degraded?: string[] } };
    expect(whole.stages.degraded).toBeUndefined();
    expect(asked).toBeGreaterThan(0);
  });

  it('keeps what was found, and not that nothing was: what has just been added is looked for again', async () => {
    state = 'whole';
    expect(((await (await search('meeting room')).json()) as { total: number }).total).toBe(0);
    state = 'found';
    expect(((await (await search('meeting room')).json()) as { total: number }).total).toBe(1);
    asked = 0;
    expect(((await (await search('meeting room')).json()) as { total: number }).total).toBe(1);
    expect(asked).toBe(0);
  });

  it('does not keep what it found in an index that is still being filled', async () => {
    const { queueReindex } = await import('../src/search/rebuild.ts');
    await queueReindex(null);
    state = 'found';
    const early = (await (await search('visitor parking')).json()) as { stages: { degraded?: string[] } };
    expect(early.stages.degraded).toEqual(['index']);
    asked = 0;
    await search('visitor parking');
    expect(asked).toBeGreaterThan(0);
    await sql`delete from tasks where kind = 'reindex'`;
  });

  it('has the questions of the community in it again when it is filled, but not one that was closed', async () => {
    await (await import('../src/agents/cast.ts')).ensureCast();
    const [who] = await sql<{ id: string }[]>`select id from editor_profiles limit 1`;
    await sql`insert into community_boards (id, slug, name) values ('brd_a', 'a', 'A')`;
    for (const [id, status] of [
      ['thr_open', 'open'],
      ['thr_closed', 'closed'],
    ])
      await sql`insert into community_threads (id, board_id, title, body, flair, author_id, required_audiences, level, status)
                values (${id!}, 'brd_a', 'Why?', 'Because.', 'question', ${who!.id}, ${['aud_all']}, 0, ${status!})`;
    state = 'whole';
    written.length = 0;
    const { reindexAll } = await import('../src/search/rebuild.ts');
    expect(await reindexAll()).toEqual({ documents: 0, articles: 1, threads: 1, failed: [] });
    expect(written).toContain('art_kept');
    expect(written).toContain('thr_open');
    expect(written).not.toContain('thr_closed');
  });

  it('is refused the same way when nothing listens at its address', async () => {
    const { config } = await import('../src/config.ts');
    const { os, SearchError } = await import('../src/search/os.ts');
    const address = config.opensearchUrl;
    Object.assign(config, { opensearchUrl: 'http://127.0.0.1:1' });
    try {
      const e = await os('POST', '/x/_search', {}).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(SearchError);
      expect((e as InstanceType<typeof SearchError>).passing).toBe(true);
      expect((await search('unreachable')).status).toBe(503);
    } finally {
      Object.assign(config, { opensearchUrl: address });
    }
  });
});
