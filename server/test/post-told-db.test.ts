/**
 * What the blog has told is not told again (social/told.ts), against a database of its own, with the model replaced by
 * a stub: a page a post was written around, and one whose passages posts have cited a good part of, are known by code;
 * a plan on the same matter is held against the posts it is near. Every page and rule here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const model = vi.hoisted(() => ({ near: [] as number[], is: 'other', asked: [] as string[], fails: false }));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
      model.asked.push(o.user);
      if (model.fails) throw new Error('no answer');
      return schema.parse({ near: model.near, is: model.is });
    }),
  };
});

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-post-told-'));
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

const plan = { title: 'Who feeds the cats?', dek: '', hook: '', outline: [] };

describe.skipIf(!db)('what the blog has told', () => {
  let sql: typeof import('../src/db.ts').sql;
  let told: typeof import('../src/social/told.ts');
  let material: typeof import('../src/social/material.ts');
  let everyone = '';
  const lens = () => ({ audiences: [everyone], clearance: 0 }) as never;

  /** A page, or a post of the pages named, that cites these passages and is read by these. */
  const page = async (id: string, cites: string[], of?: string[], audience = everyone) => {
    await sql`insert into topics (id, kind, name, name_norm) values (${`top_${id}`}, ${of ? 'post' : 'concept'}, ${id}, ${id})`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, status, created_at)
              values (${`art_${id}`}, ${`top_${id}`}, ${audience}, ${[audience]}, 0, ${id}, ${id}, 'published', now())`;
    const meta = of ? { post: { by: 'edp_a', items: of.map((x) => `top_${x}`) } } : {};
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, required_audiences, level, input_hash, change_kind, author)
              values (${`rev_${id}`}, ${`art_${id}`}, 1, ${id}, '', ${`${id}.`}, ${sql.json(meta)}, ${[audience]}, 0, 'x', 'create', 'agent:writer')`;
    await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    for (const c of cites)
      await sql`insert into citations (revision_id, segment_id) values (${`rev_${id}`}, ${`seg_${c}`})`;
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    told = await import('../src/social/told.ts');
    material = await import('../src/social/material.ts');
    everyone = (await import('../src/auth/acl.ts')).ALL_AUDIENCE_ID;
    const [c] = await sql<{ id: string }[]>`select id from collections limit 1`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level)
              values ('doc_rules', ${c!.id}, 'House rules', 'houserules', ${everyone}, 0)`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('ver_1', 'doc_rules', ${c!.id}, 'rules.txt', 'txt', 1, 'sha1', 'k1', 'linked', 1)`;
    for (const n of ['1', '2', '3', '4', '5', '6', '7', '8', '9'])
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${`seg_${n}`}, 'doc_rules', ${n}, 'para', '', ${n}, 1, 'ver_1')`;
    await page('barn', ['1']);
    await page('cats', ['1', '2', '3', '4', '5']);
    await page('dogs', ['3', '4', '6', '7', '8', '9']);
    await page('fence', ['5', '6', '7']);
    await page('cats post', ['1', '2', '5'], ['barn', 'cats']);
    await page('kept post', ['6', '7'], ['fence'], 'aud_kept');
  });
  beforeEach(() => {
    Object.assign(model, { near: [], is: 'other', asked: [], fails: false });
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('is the page a post is written around, and one the posts cite two fifths of', async () => {
    const pages = await material.pagesFor(lens());
    const posts = await told.postsFor(lens());
    // The barn is what the post centres on; three of the five passages on cats are cited in it. One of three on the
    // fence is too little; and a post these readers may not open is not held against what they are offered.
    expect(posts.map((p) => p.title)).toEqual(['cats post']);
    expect([...(await told.toldPages(pages, posts))].sort()).toEqual(['top_barn', 'top_cats']);
    expect((await told.toldPages(pages, [])).size).toBe(0);
  });

  it('is a post that answers the same question, of those a plan is near', async () => {
    const posts = await told.postsFor(lens());
    expect(await told.toldBefore(plan, posts, 't')).toBeNull();
    expect(model.asked).toHaveLength(1);
    Object.assign(model, { near: [1, 1, 9], is: 'part', asked: [] });
    expect(await told.toldBefore(plan, posts, 't')).toBeNull();
    expect(model.asked).toHaveLength(2);
    model.is = 'same';
    expect((await told.toldBefore(plan, posts, 't'))?.title).toBe('cats post');
  });

  it('holds up no plan where the question fails or there is no post yet', async () => {
    model.fails = true;
    expect(await told.toldBefore(plan, await told.postsFor(lens()), 't')).toBeNull();
    model.asked = [];
    expect(await told.toldBefore(plan, [], 't')).toBeNull();
    expect(model.asked).toEqual([]);
  });
});
