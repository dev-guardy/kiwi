/**
 * Other people's papers are no material for what an agent writes on a matter of its own people (social/whose.ts), against
 * a database of its own, with the model replaced by a stub. Every paper and name here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const model = vi.hoisted(() => ({
  /** For whom each paper holds, by its title: whose it is, or null where it speaks to anybody. */
  whose: {} as Record<string, string | null>,
  /** What the model says of two papers, in turn; the last one stands. */
  tie: [] as string[],
  asked: [] as string[],
  fails: false,
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    if (model.fails) throw new Error('no answer');
    if (o.user.startsWith('[A]'))
      return schema.parse({ tie: '', is: model.tie.length > 1 ? model.tie.shift() : model.tie[0] });
    const of = Object.entries(model.whose).find(([title]) => o.user.split('\n')[0]!.endsWith(title))?.[1];
    return schema.parse(of == null ? { of: 'readers', is: 'all' } : { of, is: 'own' });
  }),
}));

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-whose-'));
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

describe.skipIf(!db)("other people's papers", () => {
  let sql: typeof import('../src/db.ts').sql;
  let whose: typeof import('../src/social/whose.ts');
  const matter = { text: 'Who pays for the valve?', from: ['doc_minutes'] };
  const all = ['doc_minutes', 'doc_plan', 'doc_lease', 'doc_manual', 'doc_costs', 'doc_new'];
  const others = async (m = matter) => [...(await whose.papersOfOthers(m, all, 't'))].sort();

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    whose = await import('../src/social/whose.ts');
    const everyone = (await import('../src/auth/acl.ts')).ALL_AUDIENCE_ID;
    const [c] = await sql<{ id: string }[]>`select id from collections limit 1`;
    for (const [n, title] of [
      ['minutes', 'Greenhouse minutes'],
      ['plan', 'Greenhouse plan'],
      ['lease', 'Lease of the corner shop'],
      ['manual', 'Valve manual'],
      ['costs', 'Costs of a year'],
      ['new', 'Not read yet'],
    ] as const) {
      const [doc, ver, seg] = [`doc_${n}`, `ver_${n}`, `seg_${n}`];
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level)
                values (${doc}, ${c!.id}, ${title}, ${n}, ${everyone}, 0)`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${ver}, ${doc}, ${c!.id}, ${n}, 'txt', 1, ${n}, ${n}, 'linked', 1)`;
      await sql`update documents set current_version_id = ${ver} where id = ${doc}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${seg}, ${doc}, ${n}, 'para', '', ${`It begins with ${n}.`}, 1, ${ver})`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, path)
                values (${ver}, 0, ${seg}, 'k', '', '{}')`;
      if (n !== 'new')
        await sql`insert into document_profiles (version_id, profile, kinds, terms, input_hash, prompt_version, model)
                  values (${ver}, ${sql.json({ kinds: [], stance: [], dates: {}, identifiers: {}, stated_relations: [], type_specific: {} })}, '{}', '{}', 'x', 'p', 'm')`;
    }
  });
  beforeEach(async () => {
    Object.assign(model, {
      whose: {
        'Greenhouse minutes': 'The greenhouse group',
        'Greenhouse plan': 'The greenhouse',
        'Lease of the corner shop': 'A tailor and a landlord',
        'Costs of a year': '',
      },
      tie: ['others'],
      asked: [],
      fails: false,
    });
    await sql`update document_profiles set profile = profile - 'whose'`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('are those that hold for their own parties, and for others than the matter came from', async () => {
    // The manual speaks to anybody, the costs do not say whose they are, and what was not read yet is not judged.
    expect(await others()).toEqual(['doc_lease', 'doc_plan']);
    const pairs = model.asked.filter((q) => q.startsWith('[A]'));
    expect(pairs).toHaveLength(4);
    expect(pairs[0]).toContain('The greenhouse group');
    // By the names of their parties alone: shown the text too, the model gives the one the parties of the other.
    expect(pairs.join()).not.toContain('It begins with');
  });

  it('are left out only where the model says so twice', async () => {
    model.tie = ['others', 'same'];
    expect(await others()).toEqual([]);
  });

  it('are asked about once in their life, and again when they are read again', async () => {
    await others();
    model.asked = [];
    await others();
    expect(model.asked.every((q) => q.startsWith('[A]'))).toBe(true);
    await sql`update document_profiles set profile = profile - 'whose' where version_id = 'ver_lease'`;
    model.asked = [];
    await others();
    expect(model.asked.filter((q) => !q.startsWith('[A]')).every((q) => q.includes('Lease'))).toBe(true);
  });

  it('may stand beside what is of nobody', async () => {
    // Beside a question on what a manual says, a lease is an example.
    expect(await others({ text: 'How is a valve closed?', from: ['doc_manual'] })).toEqual([]);
    expect(await others({ text: 'How is a valve closed?', from: [] })).toEqual([]);
    expect(model.asked.some((q) => q.startsWith('[A]'))).toBe(false);
  });

  it('stay where nothing could be told', async () => {
    model.fails = true;
    expect(await others()).toEqual([]);
    const [{ n } = { n: -1 }] = await sql<{ n: number }[]>`
      select count(*)::int as n from document_profiles where profile ? 'whose'`;
    expect(n).toBe(0);
  });

  it('go from what a writer is shown, with their passages', async () => {
    const shown = {
      ev: all.map((d) => ({ id: d.replace('doc', 'seg'), document_id: d })),
      docs: new Map(all.map((d) => [d, { id: d }])),
    } as never;
    const left = await whose.withoutOthersPapers(shown, matter, 't');
    expect(left.ev.map((e) => e.document_id)).toEqual(['doc_minutes', 'doc_manual', 'doc_costs', 'doc_new']);
    expect([...left.docs.keys()]).toEqual(left.ev.map((e) => e.document_id));
  });
});
