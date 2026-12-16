/**
 * Passages a section relies on elsewhere in its document (compile/context.ts), in a database of
 * its own: they are given to the section as evidence of origin 'context', and when the passage
 * they rely on changes in a new edition, the section is written again through the same carrying
 * of evidence that any amendment goes through (compile/plan.ts), with no model involved.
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

describe.skipIf(!db)('a section that relies on a definition elsewhere in its document', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let context: typeof import('../src/compile/context.ts');
  let plan: typeof import('../src/compile/plan.ts');

  const version = async (
    id: string,
    seq: number,
    segs: Array<{ id: string; key: string; text: string; prev?: string; change?: string }>,
  ) => {
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values (${id}, 'doc_rules', 'col_all', 'rules.txt', 'txt', 1, ${id}, ${id}, 'linked', ${seq})`;
    for (const [ordinal, s] of segs.entries()) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${s.id}, 'doc_rules', ${s.id}, 'article', ${s.key}, ${s.text}, 40, ${id}) on conflict do nothing`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, prev_segment_id, change)
                values (${id}, ${ordinal}, ${s.id}, ${s.key}, ${s.key}, ${s.prev ?? null}, ${s.change ?? 'added'})`;
    }
    await sql`update documents set current_version_id = ${id} where id = 'doc_rules'`;
  };
  const section = async (id: string, name: string, segments: string[]) => {
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${id}, 'section', 'doc_rules', ${name}, ${name}, false)`;
    for (const s of segments)
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${id}, ${s}, 'doc_rules', 'outline')`;
  };
  const evidence = (topicId: string) =>
    sql<
      { segment_id: string; origin: string }[]
    >`select segment_id, origin from topic_evidence where topic_id = ${topicId} order by segment_id`;
  const reasons = async (topicId: string) =>
    (
      await sql<
        { dirty: boolean; dirty_reasons: Array<Record<string, unknown>> }[]
      >`select dirty, dirty_reasons from topics where id = ${topicId}`
    )[0]!;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    context = await import('../src/compile/context.ts');
    plan = await import('../src/compile/plan.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all') on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_rules', 'col_all', '시험 규칙', '시험규칙', 'aud_all')`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('is given the definition, and written again when the definition changes', async () => {
    await version('ver_1', 1, [
      { id: 'seg_def', key: '제2조', text: '"점검관"이란 점검을 맡은 사람을 말한다.' },
      { id: 'seg_rule', key: '제5조', text: '점검관은 매월 점검한다.' },
      { id: 'seg_other', key: '제7조', text: '서류는 3년간 보관한다.' },
    ]);
    await section('top_terms', '용어', ['seg_def']);
    await section('top_check', '점검', ['seg_rule']);
    await section('top_keep', '보관', ['seg_other']);
    const memo = {
      about: [],
      scope: [],
      terms: [{ term: '점검관', segment: 'seg_def' }],
      parts: [],
      findings: [],
      figures: [],
      dates: [],
      depends: [{ segment: 'seg_rule', on: 'seg_def', kind: 'definition' as const, note: '점검관의 뜻' }],
      aside: [],
    };

    const first = await context.attachContext('doc_rules', 'ver_1', memo);
    expect(first).toEqual({ topics: ['top_check'], added: 1, removed: 0 });
    expect(await evidence('top_check')).toEqual([
      { segment_id: 'seg_def', origin: 'context' },
      { segment_id: 'seg_rule', origin: 'outline' },
    ]);
    expect((await reasons('top_check')).dirty_reasons).toEqual([
      { type: 'context', version_id: 'ver_1', added: 1, removed: 0 },
    ]);
    expect((await reasons('top_keep')).dirty).toBe(false);
    // Given the same memo again, nothing changes.
    expect(await context.attachContext('doc_rules', 'ver_1', memo)).toEqual({ topics: [], added: 0, removed: 0 });

    // The second edition rewords the definition and leaves the rest alone. No model is configured:
    // the document is not read again, and what moves the section is the carried evidence.
    await sql`update topics set dirty = false, dirty_reasons = '[]'`;
    await version('ver_2', 2, [
      {
        id: 'seg_def2',
        key: '제2조',
        text: '"점검관"이란 보안 점검을 맡은 장교를 말한다.',
        prev: 'seg_def',
        change: 'modified',
      },
      { id: 'seg_rule', key: '제5조', text: '점검관은 매월 점검한다.', prev: 'seg_rule', change: 'same' },
      { id: 'seg_other', key: '제7조', text: '서류는 3년간 보관한다.', prev: 'seg_other', change: 'same' },
    ]);
    await plan.planTask({ documentId: 'doc_rules' }, { id: 'task_test' });

    expect(await evidence('top_check')).toEqual([
      { segment_id: 'seg_def2', origin: 'context' },
      { segment_id: 'seg_rule', origin: 'outline' },
    ]);
    const check = await reasons('top_check');
    expect(check.dirty).toBe(true);
    expect(check.dirty_reasons).toContainEqual(expect.objectContaining({ type: 'modified', to: 'seg_def2' }));
    // The page that does not use the definition is not touched; the page of the definition itself is.
    expect((await reasons('top_keep')).dirty).toBe(false);
    expect((await reasons('top_terms')).dirty).toBe(true);
    // A passage given as context is not one the section owes: it still has its own, and is not retired.
    expect((await sql<{ status: string }[]>`select status from topics where id = 'top_check'`)[0]!.status).toBe(
      'active',
    );
    // And its rewrite is queued.
    expect(
      await sql`select key from tasks where kind = 'write' and key = 'top_check' and status = 'queued'`,
    ).toHaveLength(1);
  });

  it('writes again a page that cites an amended passage it holds no evidence for', async () => {
    // A page across documents that cites the rule: it found the passage by search, and holds no evidence row for it.
    await sql`insert into topics (id, kind, name, name_norm, dirty) values ('top_concept', 'concept', '점검 주기', '점검주기', false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values ('art_concept', 'top_concept', 'aud_all', ${['aud_all']}, 0, '점검 주기', '점검주기', '')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, required_audiences, level, input_hash, change_kind, author)
              values ('rev_concept', 'art_concept', 1, '점검 주기', '', '점검관은 매월 점검한다.[@seg_rule]', ${['aud_all']}, 0, 'h', 'created', 'agent:1')`;
    await sql`update articles set current_revision_id = 'rev_concept' where id = 'art_concept'`;
    await sql`insert into citations (revision_id, segment_id) values ('rev_concept', 'seg_rule')`;
    await sql`update topics set dirty = false, dirty_reasons = '[]'`;

    await version('ver_3', 3, [
      {
        id: 'seg_def2',
        key: '제2조',
        text: '"점검관"이란 보안 점검을 맡은 장교를 말한다.',
        prev: 'seg_def2',
        change: 'same',
      },
      { id: 'seg_rule3', key: '제5조', text: '점검관은 분기마다 점검한다.', prev: 'seg_rule', change: 'modified' },
      { id: 'seg_other', key: '제7조', text: '서류는 3년간 보관한다.', prev: 'seg_other', change: 'same' },
    ]);
    await plan.planTask({ documentId: 'doc_rules' }, { id: 'task_test' });

    const concept = await reasons('top_concept');
    expect(concept.dirty).toBe(true);
    expect(concept.dirty_reasons).toEqual([
      { type: 'modified', from: 'seg_rule', to: 'seg_rule3', version_id: 'ver_3' },
    ]);
    expect(
      await sql`select key from tasks where kind = 'write' and key = 'top_concept' and status = 'queued'`,
    ).toHaveLength(1);
    // Its writer follows the citation to the amended clause itself: no evidence is made up for it.
    expect(await evidence('top_concept')).toEqual([]);
    expect((await reasons('top_keep')).dirty).toBe(false);
  });

  it('leaves alone a page that cites a clause as it read before, for the value it gave then', async () => {
    // "분기마다[@seg_rule3](개정 전에는 매월[@seg_rule])": the old clause is cited on purpose, and recorded as such.
    await sql`insert into topics (id, kind, name, name_norm, dirty) values ('top_earlier', 'concept', '점검 횟수', '점검횟수', false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values ('art_earlier', 'top_earlier', 'aud_all', ${['aud_all']}, 0, '점검 횟수', '점검횟수', '')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, required_audiences, level, input_hash, change_kind, author)
              values ('rev_earlier', 'art_earlier', 1, '점검 횟수', '', '점검관은 분기마다[@seg_rule3](개정 전에는 매월[@seg_rule]) 점검한다.', ${sql.json({ earlier: ['seg_rule'] } as never)}, ${['aud_all']}, 0, 'h2', 'source_revision', 'agent:1')`;
    await sql`update articles set current_revision_id = 'rev_earlier' where id = 'art_earlier'`;
    await sql`insert into citations (revision_id, segment_id) values ('rev_earlier', 'seg_rule3'), ('rev_earlier', 'seg_rule')`;
    await sql`update topics set dirty = false, dirty_reasons = '[]'`;

    await version('ver_4', 4, [
      {
        id: 'seg_def2',
        key: '제2조',
        text: '"점검관"이란 보안 점검을 맡은 장교를 말한다.',
        prev: 'seg_def2',
        change: 'same',
      },
      { id: 'seg_rule3', key: '제5조', text: '점검관은 분기마다 점검한다.', prev: 'seg_rule3', change: 'same' },
      { id: 'seg_other4', key: '제7조', text: '서류는 5년간 보관한다.', prev: 'seg_other', change: 'modified' },
    ]);
    await plan.planTask({ documentId: 'doc_rules' }, { id: 'task_test' });
    expect((await reasons('top_earlier')).dirty).toBe(false);
  });

  it('writes again a page that cites another document repeating what an amended clause said before', async () => {
    // ver_4 took "3년간" out of 제7조 ("5년간" now). A newsletter still says 3년, naming the rules.
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_news', 'col_all', '소식', '소식', 'aud_all')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('ver_news', 'doc_news', 'col_all', 'news.txt', 'txt', 1, 'news', 'news', 'linked', 1)`;
    for (const [i, [id, text]] of [
      ['seg_news', '「시험 규칙」에 따라 서류는 3년간 보관합니다.'],
      ['seg_news_now', '「시험 규칙」이 바뀌어 서류를 3년간이 아니라 5년간 보관합니다.'],
    ].entries()) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id!}, 'doc_news', ${id!}, 'paragraph', ${id!}, ${text!}, 20, 'ver_news')`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values ('ver_news', ${i}, ${id!}, ${id!}, ${id!}, 'added')`;
    }
    await sql`update documents set current_version_id = 'ver_news' where id = 'doc_news'`;
    const page = async (topic: string, cites: string, evidence: string[]) => {
      await sql`insert into topics (id, kind, name, name_norm, dirty) values (${topic}, 'concept', ${topic}, ${topic}, false)`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${`art_${topic}`}, ${topic}, 'aud_all', ${['aud_all']}, 0, ${topic}, ${topic}, '')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, evidence_segment_ids, required_audiences, level, input_hash, change_kind, author)
                values (${`rev_${topic}`}, ${`art_${topic}`}, 1, ${topic}, '', ${`서류 보관[@${cites}]`}, ${evidence}, ${['aud_all']}, 0, ${topic}, 'created', 'agent:1')`;
      await sql`update articles set current_revision_id = ${`rev_${topic}`} where id = ${`art_${topic}`}`;
      await sql`insert into citations (revision_id, segment_id) values (${`rev_${topic}`}, ${cites})`;
    };
    await page('top_news', 'seg_news', ['seg_news']);
    // Written since with the clause as it now reads beside the newsletter: taken in.
    await page('top_news_done', 'seg_news', ['seg_news', 'seg_other4']);
    // Speaks of the change itself.
    await page('top_news_change', 'seg_news_now', ['seg_news_now']);
    await sql`update topics set dirty = false, dirty_reasons = '[]'`;

    await plan.planTask({ documentId: 'doc_rules' }, { id: 'task_test' });
    expect(await reasons('top_news')).toEqual({
      dirty: true,
      dirty_reasons: [{ type: 'modified', from: 'seg_news', to: 'seg_other4', version_id: 'ver_4', restated: true }],
    });
    expect((await reasons('top_news_done')).dirty).toBe(false);
    expect((await reasons('top_news_change')).dirty).toBe(false);
    expect(
      await sql`select key from tasks where kind = 'write' and key = 'top_news' and status = 'queued'`,
    ).toHaveLength(1);
  });
});
