/**
 * A post its blogger looked at again because a source it rests on changed, against a database of its own, with the
 * model replaced by a stub. Once weighed, the reasons it was due are answered whatever the blogger decided: a post
 * left as it was is not handed back to them by the patrol every round. A reason that came while they weighed it
 * stands. Every page here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** What the stub blogger does when asked: nothing to change, and anything to run while it weighs. */
const model = vi.hoisted(() => ({ asked: 0, meanwhile: null as null | (() => Promise<unknown>) }));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { purpose: string }, schema: { parse: (x: unknown) => unknown }) => {
      if (o.purpose !== 'blog.revise') throw new Error(`unexpected call ${o.purpose}`);
      model.asked++;
      await model.meanwhile?.();
      return schema.parse({ changed: false, body: '', note: '' });
    }),
  };
});

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-post-revise-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'stand-in',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('a post weighed again', () => {
  let sql: typeof import('../src/db.ts').sql;
  let postTask: typeof import('../src/social/blog.ts').postTask;
  const due = (topic: string) =>
    sql<{ dirty: boolean; reasons: Array<{ type: string }> }[]>`
      select dirty, dirty_reasons as reasons from topics where id = ${topic}`.then((r) => r[0]!);

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    await (await import('../src/agents/store.ts')).ensureAgents();
    postTask = (await import('../src/social/blog.ts')).postTask;
    for (const topic of ['top_watch', 'top_lights']) {
      await sql`insert into topics (id, kind, name, name_norm, dirty, dirty_reasons)
                values (${topic}, 'post', ${topic}, ${topic}, true, ${sql.json([{ type: 'source_revision' }] as never)})`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm)
                values (${`art_${topic}`}, ${topic}, 'aud_all', ${['aud_all']}, 0, ${topic}, ${topic})`;
      await sql`insert into revisions (id, article_id, seq, title, body, meta, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${topic}`}, ${`art_${topic}`}, 1, ${topic}, 'The harbour watch walks the quay every two hours.',
                        '{}'::jsonb, ${['aud_all']}, 0, 'x', 'create', 'agent:writer')`;
      await sql`update articles set current_revision_id = ${`rev_${topic}`} where id = ${`art_${topic}`}`;
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('answers why it was due once its blogger has weighed it, though nothing changed', async () => {
    expect(await postTask({ topicId: 'top_watch', revise: 'sources' }, { id: 't1' })).toMatchObject({ revised: false });
    expect(model.asked).toBe(1);
    expect(await due('top_watch')).toMatchObject({ dirty: false, reasons: [] });
  });

  it('keeps a reason that came while the blogger weighed it', async () => {
    model.meanwhile = () =>
      sql`update topics set dirty_reasons = dirty_reasons || ${sql.json([{ type: 'source_removed' }] as never)}
          where id = 'top_lights'`;
    await postTask({ topicId: 'top_lights', revise: 'sources' }, { id: 't2' });
    model.meanwhile = null;
    const after = await due('top_lights');
    expect(after.dirty).toBe(true);
    expect(after.reasons.map((r) => r.type)).toEqual(['source_revision', 'source_removed']);
  });
});
