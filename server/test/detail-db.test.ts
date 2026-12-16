/**
 * Which pages a summary may lead to (compile/detail.ts, detailTargets): the section pages
 * resting on the passages it cites, and never a page some readers of the summary could not open.
 * In a database of its own: the environment is set before any module of the server is loaded.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!db)('pages a summary may lead to', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let detail: typeof import('../src/compile/detail.ts');

  const section = async (
    id: string,
    documentId: string,
    name: string,
    segments: string[],
    audience = 'aud_all',
    level = 0,
  ) => {
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${id}, 'section', ${documentId}, ${name}, ${name}, false)`;
    for (const s of segments)
      await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${id}, ${s}, ${documentId})`;
    const title = `문서 ${documentId}/${name}`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${`art_${id}`}, ${id}, ${audience}, ${[audience]}, ${level}, ${title}, ${title}, '')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, required_audiences, level, input_hash, change_kind, author)
              values (${`rev_${id}`}, ${`art_${id}`}, 1, ${title}, '', '본문이다.', ${[audience]}, ${level}, 'h', 'created', 'agent:1')`;
    await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    detail = await import('../src/compile/detail.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_hr', 'hr', 'Personnel', '{group:hr}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all') on conflict do nothing`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });
  beforeEach(async () => {
    await sql`delete from articles`;
    await sql`delete from topics`;
    await sql`delete from documents`;
    for (const d of ['d1', 'd2'])
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${d}, 'col_all', ${`문서 ${d}`}, ${d}, 'aud_all')`;
    for (const [s, d] of [
      ['s1', 'd1'],
      ['s2', 'd1'],
      ['s3', 'd1'],
      ['s4', 'd2'],
    ] as const) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${s}, ${d}, ${s}, 'article', ${s}, '조문이다.', 10, 'ver')`;
    }
  });

  it('are the section pages resting on a cited passage, of the documents asked about', async () => {
    await section('t_a', 'd1', '편성', ['s1', 's2']);
    await section('t_b', 'd1', '임무', ['s3']);
    await section('t_c', 'd2', '경계', ['s4']);
    const found = await detail.detailTargets({ id: 't_over', kind: 'doc' }, ['d1'], ['s1', 's2', 's4'], {
      required_audiences: ['aud_all'],
      level: 0,
    });
    expect(found).toEqual([
      { topicId: 't_a', title: '문서 d1/편성', display: '편성', segments: expect.arrayContaining(['s1', 's2']) },
    ]);
  });

  it('never include a page some readers of the summary could not open', async () => {
    await section('t_a', 'd1', '편성', ['s1']);
    await section('t_hr', 'd1', '인사', ['s1'], 'aud_hr');
    await section('t_secret', 'd1', '비밀', ['s1'], 'aud_all', 2);
    const forEveryone = await detail.detailTargets({ id: 't_over', kind: 'doc' }, ['d1'], ['s1'], {
      required_audiences: ['aud_all'],
      level: 0,
    });
    expect(forEveryone.map((x) => x.topicId)).toEqual(['t_a']);
    // A summary only personnel at level 2 read may lead to all three.
    const forPersonnel = await detail.detailTargets({ id: 't_over', kind: 'doc' }, ['d1'], ['s1'], {
      required_audiences: ['aud_all', 'aud_hr'],
      level: 2,
    });
    expect(forPersonnel.map((x) => x.topicId).sort()).toEqual(['t_a', 't_hr', 't_secret']);
  });

  it('name the document when they come from more than one (a concept page)', async () => {
    await section('t_a', 'd1', '편성', ['s1']);
    await section('t_c', 'd2', '경계', ['s4']);
    const found = await detail.detailTargets({ id: 't_concept', kind: 'concept' }, ['d1', 'd2'], ['s1', 's4'], {
      required_audiences: ['aud_all'],
      level: 0,
    });
    expect(found.map((x) => x.display).sort()).toEqual(['문서 d1/편성', '문서 d2/경계']);
  });
  const current = async () =>
    (
      await sql<
        {
          seq: number;
          body: string;
          summary: string;
          author_type: string;
          change_kind: string;
          note: string;
          input_hash: string;
        }[]
      >`
        select r.seq, r.body, r.summary, r.author_type, r.change_kind, r.note, r.input_hash from articles a join revisions r on r.id = a.current_revision_id where a.id = 'art_over'`
    )[0]!;

  it('are brought up to date when a section page comes after the summary, and only then', async () => {
    const body = '편성과 임무를 다룬다.[@s1]\n\n## 임무\n\n임무는 경계다.[@s3]';
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values ('t_over', 'doc', 'd1', '문서 d1', 'd1', false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values ('art_over', 't_over', 'aud_all', ${['aud_all']}, 0, '문서 d1', 'd1', '')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, required_audiences, level, input_hash, change_kind, author, author_type, created_at)
              values ('rev_over', 'art_over', 1, '문서 d1', '요약이다.[@s1]', ${body}, ${['aud_all']}, 0, 'h', 'created', 'agent:1', 'agent', now() - interval '1 hour')`;
    await sql`update articles set current_revision_id = 'rev_over' where id = 'art_over'`;
    // The overview was written first; nothing to lead to yet.
    expect(await detail.detailRound()).toEqual({ looked: 0, changed: 0 });
    await section('t_b', 'd1', '임무', ['s3']);
    expect(await detail.detailRound()).toEqual({ looked: 1, changed: 1 });
    // A new revision in the system's name, saying what it added; the writer's revision is as it was.
    const second = await current();
    expect(second).toMatchObject({
      seq: 2,
      author_type: 'system',
      change_kind: 'links',
      note: '자세히 보기 링크: ‘임무’ 추가',
      input_hash: 'h',
      summary: '요약이다.[@s1]',
    });
    expect(second.body).toBe(`${body}\n\n자세히: [[문서 d1/임무|임무]]`);
    expect((await sql`select body from revisions where id = 'rev_over'`)[0]!.body).toBe(body);
    expect(await sql`select to_topic_id from links where from_article_id = 'art_over'`).toEqual([
      { to_topic_id: 't_b' },
    ]);
    expect((await sql`select inlinks from articles where id = 'art_t_b'`)[0]!.inlinks).toBe(1);
    // Looked at: not again until another section page changes.
    expect(await detail.detailRound()).toEqual({ looked: 0, changed: 0 });
    expect((await current()).seq).toBe(2);
    // The section page goes: so does the line, and its link, in a third revision.
    await sql`update articles set status = 'retired', updated_at = now() + interval '1 second' where id = 'art_t_b'`;
    expect(await detail.detailRound()).toEqual({ looked: 1, changed: 1 });
    const third = await current();
    expect(third).toMatchObject({ seq: 3, author_type: 'system', body, note: '자세히 보기 링크: ‘임무’ 삭제' });
    expect(await sql`select 1 from links where from_article_id = 'art_over'`).toHaveLength(0);
    expect((await sql`select inlinks from articles where id = 'art_t_b'`)[0]!.inlinks).toBe(0);
  });
});
