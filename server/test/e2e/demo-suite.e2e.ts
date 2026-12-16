/**
 * The demo pipeline and the evaluation suite, end to end, with a stub model: the demo corpus
 * (examples/demo/files) is read, written up, amended, patrolled twice, edited, locked, held
 * for review, has its readers changed and a document deleted in a throwaway database, and the
 * suite is run over the result.
 *
 * What this proves is that the suite runs to the end and that its deterministic checks hold:
 * extraction, the relations the product records, the alignment of both amendments, the control
 * steps (revert, a person's line kept, lock, stop, a change of readers, a deletion), citations
 * resolving, claims and their evidence (attribution) and permissions. Checks of what the
 * writer wrote (marked "model" in the report: numbers supported, scope kept, forecasts
 * attributed, which pages were rewritten) only mean something with a real model; under the
 * stub they are run but not asserted. Search is checked only when E2E_OPENSEARCH_URL names a
 * real OpenSearch; the stub search engine finds nothing.
 *
 * Run with `pnpm --filter @kiwi/server test:e2e`.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from '../helpers/testdb.ts';
import { startStubModel, startStubSearch } from './stubs.ts';

const db = await createTestDatabase();
const model = await startStubModel({ concepts: ['견인 유예시간', '보관료'] });
const realSearch = process.env.E2E_OPENSEARCH_URL;
const stubSearch = realSearch ? undefined : await startStubSearch();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-demo-e2e-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|SOFFICE_PATH$|KIWI_SERVICE_TOKEN$|DEMO_)/.test(name))
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: realSearch ?? stubSearch!.url,
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  LLM_BASE_URL: model.url,
  LLM_MODEL: 'stub-model',
  GUEST_ACCESS: 'on',
  PATROL_MINUTES: '0',
  PATROL_CONFLICTS_PER_ROUND: '100',
  WORKER_POLL_MS: '50',
  LOG_LEVEL: 'warn',
});

afterAll(async () => {
  await model.close();
  await stubSearch?.close();
  await rm(dataDir, { recursive: true, force: true });
});

/**
 * Deterministic checks the product does not pass today, with the reason. They are asserted to
 * fail, so that the day one is fixed this list is updated rather than the check quietly forgotten.
 */
const KNOWN_FAILURES: Record<string, string> = {};

/**
 * Deterministic checks that have nothing to look at under the stub model, with the reason: they
 * are allowed to be skipped here, and only here.
 */
const NOTHING_UNDER_STUB: Record<string, string> = {
  'discovery.rules_apart_from_views':
    'it reads pages across sources, which the editors propose only when a real model sees a subject worth one',
  'diversity.discovery_on_corpus':
    'candidates are found around passages through the search engine, and the stub search engine finds nothing',
  'attribution.computed_values_hold':
    'it reads lines with a computed value ({{계산:…}}), which only a real model writes; the stub writer writes none',
};

describe.skipIf(!db)('demo pipeline and evaluation suite (stub model)', () => {
  let sql: typeof import('../../src/db.ts').sql;
  let results: import('../../src/eval/suite/types.ts').CheckResult[] = [];

  afterAll(async () => {
    // Against a real search engine (E2E_OPENSEARCH_URL) the run's indices are dropped with its database.
    if (realSearch) await (await import('../../src/search/schema.ts')).dropIndices().catch(() => {});
    await sql?.end({ timeout: 1 }).catch(() => {});
    await db?.drop();
  });

  it('runs every phase of the demo', async () => {
    ({ sql } = await import('../../src/db.ts'));
    await assertThrowaway(sql);
    const { runDemo } = await import('../../src/demo/run.ts');
    const run = await runDemo();
    expect(run.capped).toBeUndefined();
    expect(run.phases.map((p) => p.name)).toEqual(['base', 'amendment', 'patrol-1', 'patrol-2', 'control', 'access']);
    expect(run.complete).toBe(true);
  }, 900_000);

  it('runs the evaluation suite over the result', async () => {
    const { runSuite } = await import('../../src/eval/suite/index.ts');
    const areas = [
      'extraction',
      'relations',
      'writing',
      'attribution',
      'update',
      'time',
      'continuous',
      'control',
      'discovery',
      'diversity',
      'collaboration',
      'stability',
      'ux',
      'cost',
      ...(realSearch ? ['search'] : []),
    ];
    ({ results } = await runSuite({ areas }));
    const table = results.map((r) => `${r.status.padEnd(15)} ${r.id}  ${r.summary}`).join('\n');
    process.stderr.write(`\n${table}\n`);
    expect(new Set(results.map((r) => r.area))).toEqual(new Set(areas));
  });

  it('holds its deterministic checks', () => {
    const deterministic = results.filter((r) => r.meaning === 'deterministic' && r.status !== 'not_implemented');
    expect(deterministic.length).toBeGreaterThan(10);
    for (const r of deterministic) {
      // A deterministic check that could not run is a broken run, not a pass.
      if (NOTHING_UNDER_STUB[r.id] && r.status === 'skipped') continue;
      expect.soft(r.status, `${r.id} was skipped: ${r.summary}`).not.toBe('skipped');
      if (KNOWN_FAILURES[r.id]) expect.soft(r.status, `${r.id} passes now: remove it from KNOWN_FAILURES`).toBe('fail');
      else
        expect
          .soft(
            r.status,
            `${r.id}: ${r.summary}\n${r.evidence
              .filter((e) => e.ok === false)
              .map((e) => `  ${e.label}: ${e.detail}`)
              .join('\n')}`,
          )
          .toBe('pass');
    }
  });
});
