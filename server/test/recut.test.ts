/**
 * Pages over passages that were cut in several when their file was read again (compile/recut.ts): each line keeps a
 * citation, to the part that says it, and a page across documents keeps its sources through a new plan
 * (compile/plan.ts), in a database of its own, with no model involved.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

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
const { citingCut, partsKept } = await import('../src/compile/recut.ts');

const LEND = '서식 1 표본 대여 신청서\n| 신청인 | 소속 | 대여할 표본 | 돌려줄 날 |';
const VISIT = '서식 2 온실 견학 신청서\n| 단체 이름 | 견학 인원 | 인솔자 연락처 |';
const parts = new Map([
  [
    'seg_all',
    [
      { id: 'seg_lend', text: LEND },
      { id: 'seg_visit', text: VISIT },
    ],
  ],
]);

describe('the lines of a page over a passage cut in several', () => {
  it('cite the part that says what each says, each stretch of a line by itself', () => {
    expect(
      citingCut(
        [
          '표본 대여 신청서에는 돌려줄 날을 적는다.[@seg_all] 견학은 인솔자 연락처와 견학 인원을 적는다.[@seg_all][@seg_x]',
          '| 온실 견학 신청서 | 단체 이름 [@seg_all] |',
          '비가 오면 문을 닫는다.[@seg_all]',
          '{{원문:seg_all}}',
        ].join('\n'),
        parts,
      ).split('\n'),
    ).toEqual([
      '표본 대여 신청서에는 돌려줄 날을 적는다.[@seg_lend] 견학은 인솔자 연락처와 견학 인원을 적는다.[@seg_visit][@seg_x]',
      '| 온실 견학 신청서 | 단체 이름 [@seg_visit] |',
      // What no part says is left for the page's writer to see to.
      '비가 오면 문을 닫는다.[@seg_all]',
      '{{원문:seg_lend}}',
    ]);
    expect(citingCut('그대로[@seg_all]', new Map())).toBe('그대로[@seg_all]');
  });

  it('keep the parts they rest on as sources, or, with none, those that name what the page is about', () => {
    const into = parts.get('seg_all')!;
    const kept = (text: string, ...names: string[]) => partsKept('seg_all', into, { text, names }).map((p) => p.id);
    expect(kept('견학 인원을 적는다.[@seg_all]', '표본 대여')).toEqual(['seg_visit']);
    expect(kept('다른 문장.[@seg_x]', '표본 대여')).toEqual(['seg_lend']);
    expect(kept('', '비')).toEqual([]);
  });
});

describe.skipIf(!db)('a page across documents when a source is read again', () => {
  let sql: typeof import('../src/db.ts').sql;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Greenhouse', 'aud_all') on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_g', 'col_all', '온실 규칙', '온실규칙', 'aud_all')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('ver_g', 'doc_g', 'col_all', 'rules.txt', 'txt', 1, 'g', 'g', 'linked', 1)`;
    await sql`update documents set current_version_id = 'ver_g'`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('keeps the parts its lines rest on, and is written again', async () => {
    const { planTask } = await import('../src/compile/plan.ts');
    const { partsNow } = await import('../src/ingest/successors.ts');
    const { randomId } = await import('../src/util/ids.ts');
    // The reading before ran the two forms into one passage; the reading now has each by itself.
    for (const [id, text] of [
      ['seg_all', `${LEND}\n${VISIT}`],
      ['seg_lend', LEND],
      ['seg_visit', VISIT],
    ] as const)
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id}, 'doc_g', ${id}, 'article', ${id}, ${text}, 40, 'ver_g')`;
    for (const [ordinal, id] of ['seg_lend', 'seg_visit'].entries())
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values ('ver_g', ${ordinal}, ${id}, ${id}, ${id}, 'added')`;
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values ('top_forms', 'section', 'doc_g', '서식', '서식', false)`;
    for (const s of ['seg_lend', 'seg_visit'])
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values ('top_forms', ${s}, 'doc_g', 'outline')`;
    const concept = async (id: string, name: string, body: string) => {
      await sql`insert into topics (id, kind, name, name_norm, dirty) values (${id}, 'concept', ${name}, ${name}, false)`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${id}, 'seg_all', 'doc_g', 'outline')`;
      const article = randomId('art');
      const revision = randomId('rev');
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm) values (${article}, ${id}, 'v', '{aud_all}', 0, ${name}, ${name})`;
      await sql`insert into revisions (id, article_id, seq, title, body, evidence_document_ids, required_audiences, input_hash, change_kind, author) values (${revision}, ${article}, 1, ${name}, ${body}, '{doc_g}', '{aud_all}', 'h', 'create', 'test')`;
      await sql`update articles set current_revision_id = ${revision} where id = ${article}`;
    };
    await concept('top_visit', '견학', '## 신청\n견학 인원과 인솔자 연락처를 적는다.[@seg_all]');
    await concept('top_rain', '비 오는 날', '비가 오면 문을 닫는다.[@seg_all]');

    expect(
      (await partsNow(['seg_all', 'seg_lend']))
        .get('seg_all')
        ?.map((p) => p.id)
        .sort(),
    ).toEqual(['seg_lend', 'seg_visit']);
    await planTask({ documentId: 'doc_g' }, { id: '1' });
    const rows = await sql<{ topic_id: string; segment_id: string }[]>`
      select topic_id, segment_id from topic_evidence where topic_id in ('top_visit', 'top_rain')`;
    expect([...rows]).toEqual([{ topic_id: 'top_visit', segment_id: 'seg_visit' }]);
    const why = await sql<{ id: string; dirty: boolean; type: string; to: string | null }[]>`
      select id, dirty, dirty_reasons->0->>'type' as type, dirty_reasons->0->>'to' as to from topics where kind = 'concept' order by id`;
    expect([...why]).toEqual([
      { id: 'top_rain', dirty: true, type: 'removed', to: null },
      { id: 'top_visit', dirty: true, type: 'modified', to: 'seg_visit' },
    ]);
  });
});
