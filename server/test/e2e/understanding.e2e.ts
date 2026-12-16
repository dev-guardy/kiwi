/**
 * Documents read whole, end to end with the stub model: the made-up fixtures of
 * test/fixtures/understanding are read in, planned, written and published, and the checks of
 * eval/understanding.ts are run over the result. What the stub model says is fixed (stubs.ts: a
 * passage that says what a term means defines it; a passage naming an annex relies on it), so
 * the checks marked 'deterministic' must pass here; those marked 'model' only mean something
 * with a real model (`cli eval understanding`), and here they are only required not to fail.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from '../helpers/testdb.ts';
import { startStubModel, startStubSearch } from './stubs.ts';

const db = await createTestDatabase();
const model = await startStubModel({ concepts: [] });
const stubSearch = await startStubSearch();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-e2e-'));

for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|SOFFICE_PATH$|KIWI_SERVICE_TOKEN$)/.test(name))
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: stubSearch.url,
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  LLM_BASE_URL: model.url,
  LLM_MODEL: 'stub-model',
  WORKER_POLL_MS: '50',
  LOG_LEVEL: 'warn',
  // What one page carries, set below the rule document's length: a document that fits one page is its overview
  // alone (compile/page-rule.ts), and what is checked here is what a page of one chapter is given from the others.
  PAGE_CARRY_TOKENS: '500',
});

afterAll(async () => {
  await model.close();
  await stubSearch.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe.skipIf(!db)('documents read whole', () => {
  let sql: typeof import('../../src/db.ts').sql;
  let results: import('../../src/eval/suite/types.ts').CheckResult[] = [];

  beforeAll(async () => {
    const dbModule = await import('../../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    const { collectionId } = await (await import('../../src/seed.ts')).seed();
    await (await import('../../src/eval/understanding-run.ts')).readFixtures(collectionId);
    await (await import('../../src/tasks/handlers.ts')).buildWorker(4).drain(1000);
    results = await (await import('../../src/eval/understanding.ts')).checkUnderstanding();
  }, 240_000);

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db!.drop();
  });

  // Reading, planning and writing; how the two documents relate to others is another part's concern (ingest/relations).
  it('reads, plans and writes without a failed task or model call', async () => {
    expect(
      await sql`select kind, status, last_error from tasks where kind in ('parse', 'link', 'plan', 'write') and status <> 'done'`,
    ).toEqual([]);
    expect(await sql`select purpose, error from llm_calls where not ok and purpose like 'compile.%'`).toEqual([]);
  });

  it('reads each version once, into a memo', async () => {
    const memos = await sql<
      { status: string; windows: number }[]
    >`select status, jsonb_array_length(windows) as windows from document_memos`;
    expect(memos).toHaveLength(2);
    expect(memos.every((m) => m.status === 'done' && m.windows >= 1)).toBe(true);
  });

  it('gives the page of a late rule the definition and the annex it relies on, from elsewhere in the document', () => {
    const by = new Map(results.map((r) => [r.id, r]));
    expect(by.get('understanding.memo_finds_reliance')?.status).toBe('pass');
    const given = by.get('understanding.context_given')!;
    expect(given.status).toBe('pass');
    // The stub plans a page per chapter: the definition and the annex are in other chapters than the rule.
    expect(given.evidence.filter((e) => e.ok).map((e) => e.detail)).toEqual([
      'given from elsewhere in the document',
      'given from elsewhere in the document',
    ]);
  });

  it('cites them on that page, as the writer (here the stub) cites every source it is shown', () => {
    expect(results.find((r) => r.id === 'understanding.context_cited')?.status).toBe('pass');
  });

  it('records why each block of each document is or is not a page, and names the page made of it', async () => {
    const decided = await sql<
      { document_id: string; n: number }[]
    >`select document_id, count(*)::int as n from plan_decisions group by 1`;
    expect(decided).toHaveLength(2);
    expect(
      await sql`
      select t.id from topics t where t.kind = 'section' and t.status = 'active'
        and not exists (select 1 from plan_decisions p where p.topic_id = t.id and p.page)`,
    ).toEqual([]);
  });

  it('fails none of the checks that do not depend on what a real model writes', () => {
    expect(
      results.filter((r) => r.status === 'fail' && r.meaning === 'deterministic').map((r) => `${r.id}: ${r.summary}`),
    ).toEqual([]);
  });
});
