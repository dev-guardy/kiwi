/**
 * Looking at a page for disagreements between its documents (compile/conflicts.ts), in a database
 * of its own and with a model whose answers are given here: a revision citing the passages an earlier
 * revision of its page was checked on takes that check over, one drawn from a single document needs no
 * look, and a place found is shown only when every asking about it says that the two go against each other.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const model = vi.hoisted(() => ({ answers: [] as object[], asked: [] as Array<{ purpose: string; user: string }> }));
vi.mock('../src/llm/client.ts', () => ({
  chatJson: vi.fn(async (o: { purpose: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push({ purpose: o.purpose, user: o.user });
    const next = model.answers.shift();
    if (!next) throw new Error('the model was not to be asked');
    return schema.parse(next);
  }),
}));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!db)('disagreements looked for when a page is written', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let conflicts: typeof import('../src/compile/conflicts.ts');

  const revision = async (seq: number, cites: string[], meta: Record<string, unknown> = {}) => {
    const id = `rev_${seq}`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, required_audiences, level, input_hash, change_kind, author)
              values (${id}, 'art_c', ${seq}, '유예시간', '', '본문', ${sql.json(meta as never)}, ${['aud_all']}, 0, ${id}, 'created', 'agent:1')`;
    for (const s of cites) await sql`insert into citations (revision_id, segment_id) values (${id}, ${s})`;
    return id;
  };
  const found = async (id: string) =>
    (
      await sql<
        { c: { segments: string[]; items: unknown[] } }[]
      >`select meta->'conflicts' as c from revisions where id = ${id}`
    )[0]!.c;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    conflicts = await import('../src/compile/conflicts.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all') on conflict do nothing`;
    for (const d of ['doc_city', 'doc_district']) {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${d}, 'col_all', ${d}, ${d}, 'aud_all')`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${`ver_${d}`}, ${d}, 'col_all', 'x.txt', 'txt', 1, ${d}, ${d}, 'linked', 1)`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${d}`}, ${d}, ${d}, 'article', '제3조', ${d === 'doc_city' ? '유예시간은 35분으로 한다. 회차하는 차는 받지 않는다.' : '유예시간은 90분으로 한다. 회차하는 차는 받지 않는다.'}, 20, ${`ver_${d}`})`;
    }
    await sql`insert into topics (id, kind, name, name_norm) values ('top_c', 'concept', '유예시간', '유예시간')`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values ('art_c', 'top_c', 'aud_all', ${['aud_all']}, 0, '유예시간', '유예시간', '')`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('takes over what was found for the same passages, and asks nothing', async () => {
    const item = {
      topic: '유예시간',
      a: { segment_id: 'seg_doc_city', quote: '35분' },
      b: { segment_id: 'seg_doc_district', quote: '90분' },
    };
    await revision(1, ['seg_doc_city', 'seg_doc_district'], {
      conflicts: {
        v: conflicts.CONFLICTS_VERSION,
        checked_at: '2026-12-01T00:00:00Z',
        segments: ['seg_doc_city', 'seg_doc_district'],
        items: [item],
      },
    });
    const second = await revision(2, ['seg_doc_district', 'seg_doc_city']);
    // The model has no answers ready: an attempt to ask it would fail the test.
    expect(await conflicts.checkConflicts(second, '유예시간', 'task_test')).toBe(1);
    expect(await found(second)).toMatchObject({ segments: ['seg_doc_city', 'seg_doc_district'], items: [item] });
  });

  it('needs no look at a page that cites one document', async () => {
    const third = await revision(3, ['seg_doc_city']);
    expect(await conflicts.checkConflicts(third, '유예시간', 'task_test')).toBe(0);
    expect(await found(third)).toMatchObject({ segments: ['seg_doc_city'], items: [] });
  });

  it('shows a place only when every asking, in either order, says the two go against each other', async () => {
    const cites = ['seg_doc_city', 'seg_doc_district'];
    // Checked in the older way: looked at again.
    await sql`update revisions set meta = '{}' where article_id = 'art_c'`;
    await revision(4, cites, { conflicts: { segments: cites, items: [{ topic: '옛 방식' }] } });
    const fifth = await revision(5, cites);
    const place = (topic: string, a: string, b: string) => ({ topic, a: { s: 1, quote: a }, b: { s: 2, quote: b } });
    model.asked = [];
    model.answers = [
      {
        conflicts: [
          place('유예시간', '유예시간은 35분으로 한다', '유예시간은 90분으로 한다'),
          place('유예시간이 몇 분인지', '유예시간은 35분으로 한다', '유예시간은 90분으로 한다'),
          { topic: '적다 만 것' },
          place('원문에 없는 말', '유예시간은 40분이다', '유예시간은 90분으로 한다'),
          place('같은 말', '회차하는 차는 받지 않는다', '회차하는 차는 받지 않는다.'),
          place('회차', '회차하는 차는 받지 않는다', '유예시간은 90분으로 한다'),
        ],
      },
      { is: 'differ' },
      { is: 'same' },
      { is: 'differ' },
      { is: 'differ' },
      { is: 'differ' },
    ];
    expect(await conflicts.checkConflicts(fifth, '유예시간', 'task_test')).toBe(1);
    expect(await found(fifth)).toMatchObject({
      v: conflicts.CONFLICTS_VERSION,
      items: [
        {
          topic: '유예시간',
          a: { segment_id: 'seg_doc_city', quote: '유예시간은 35분으로 한다' },
          b: { segment_id: 'seg_doc_district', quote: '유예시간은 90분으로 한다' },
        },
      ],
    });
    const weighed = model.asked.filter((x) => x.purpose === 'patrol.weigh').map((x) => x.user);
    expect(weighed).toHaveLength(5);
    expect(weighed.filter((x) => x.includes('[가] doc_district'))).toHaveLength(2);
  });

  it('weighs a quote where it stands in its passage', () => {
    const text = `${'앞말 '.repeat(400)}유예시간은  35분으로 한다. ${'뒷말 '.repeat(400)}`;
    const seen = conflicts.around(text, '유예시간은 35분으로 한다');
    expect(seen).toContain('유예시간은  35분으로 한다');
    expect(seen).toHaveLength(1400);
    expect(conflicts.around('짧은 글', '없는 말')).toBe('짧은 글');
  });
});
