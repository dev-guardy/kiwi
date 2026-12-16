/**
 * Folding a section page into its document's overview (compile/fold.ts), in a database of its
 * own: only when a person accepts the proposal, and then nothing is deleted. The page is
 * withdrawn into the overview, which takes its passages and a part under its name, and links
 * to it lead to the overview.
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

describe.skipIf(!db)('a section page folded into its overview', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let fold: typeof import('../src/compile/fold.ts');
  let rule: typeof import('../src/compile/page-rule.ts');

  const page = async (topic: string, kind: string, name: string, segments: string[]) => {
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${topic}, ${kind}, 'doc_notes', ${name}, ${name}, false)`;
    for (const s of segments)
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${topic}, ${s}, 'doc_notes', 'outline')`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${`art_${topic}`}, ${topic}, 'aud_all', ${['aud_all']}, 0, ${name}, ${name}, '')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, required_audiences, level, input_hash, change_kind, author)
              values (${`rev_${topic}`}, ${`art_${topic}`}, 1, ${name}, '', '본문이다.', ${['aud_all']}, 0, 'h', 'created', 'agent:1')`;
    await sql`update articles set current_revision_id = ${`rev_${topic}`} where id = ${`art_${topic}`}`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${topic}`}, ${name}, ${name}, 'title')`;
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    fold = await import('../src/compile/fold.ts');
    rule = await import('../src/compile/page-rule.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Notes', 'aud_all') on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_notes', 'col_all', '업무 안내', '업무안내', 'aud_all')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('ver_1', 'doc_notes', 'col_all', 'notes.txt', 'txt', 1, 'x', 'x', 'linked', 1)`;
    for (const [i, id] of ['seg_intro', 'seg_rest', 'seg_rest2'].entries()) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id}, 'doc_notes', ${id}, 'paragraph', ${id}, '내용', 120, 'ver_1')`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values ('ver_1', ${i}, ${id}, ${id}, ${id}, 'added')`;
    }
    await sql`update documents set current_version_id = 'ver_1' where id = 'doc_notes'`;
    await page('top_over', 'doc', '업무 안내', ['seg_intro']);
    await page('top_rest', 'section', '휴무', ['seg_rest', 'seg_rest2']);
    await page('top_other', 'section', '다른 글', []);
    await sql`insert into links (from_article_id, target_norm, target_text, to_topic_id) values ('art_top_other', '휴무', '휴무', 'top_rest')`;
    // A variant of the page and of the overview for staff only, the page's under a name of its own.
    await sql`insert into audiences (id, key, name, principals) values ('aud_staff', 'staff', 'Staff', '{group:staff}') on conflict do nothing`;
    for (const [id, topic, title] of [
      ['art_rest_staff', 'top_rest', '휴무 직원 안내'],
      ['art_over_staff', 'top_over', '업무 안내'],
    ] as const) {
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${id}, ${topic}, 'aud_all+aud_staff', ${['aud_all', 'aud_staff']}, 0, ${title}, ${title}, '')`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${id}, ${title}, ${title}, 'title')`;
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  const propose = (id: string) =>
    sql`insert into editorial_decisions (id, candidate_key, fingerprint, documents, segments, pages, action, title, targets, status, answers)
        values (${id}, 'fold:top_rest', ${id}, '{doc_notes}', '{seg_rest,seg_rest2}', '{top_rest,top_over}', 'fold', '휴무', '{top_rest,top_over}', 'proposed', ${sql.json({ why: 'short' } as never)})`;

  it('is not done while the proposal waits, and not done when it is dismissed', async () => {
    await propose('edd_1');
    expect(await fold.decideFold('edd_1', false, 'usr_admin')).toBe('dismissed');
    expect((await sql`select status from topics where id = 'top_rest'`)[0]!.status).toBe('active');
    expect(await fold.decideFold('edd_1', true, 'usr_admin')).toBe('decided');
  });

  it('withdraws the page into the overview when accepted, deleting nothing', async () => {
    await sql`update editorial_decisions set fingerprint = 'old' where id = 'edd_1'`;
    await propose('edd_2');
    expect(await fold.decideFold('edd_2', true, 'usr_admin')).toBe('accepted');

    const [section] = await sql<
      { status: string; merged_into: string }[]
    >`select status, merged_into from topics where id = 'top_rest'`;
    expect(section).toEqual({ status: 'merged', merged_into: 'top_over' });
    expect((await sql`select status from articles where id = 'art_top_rest'`)[0]!.status).toBe('retired');
    expect(await sql`select id from revisions where article_id = 'art_top_rest'`).toHaveLength(1);
    // The overview holds the passages, is due to be written again, and is told why.
    expect(
      (await sql`select segment_id from topic_evidence where topic_id = 'top_over' order by 1`).map(
        (r) => r.segment_id,
      ),
    ).toEqual(['seg_intro', 'seg_rest', 'seg_rest2']);
    const [over] = await sql<
      { dirty: boolean; dirty_reasons: Array<Record<string, unknown>> }[]
    >`select dirty, dirty_reasons from topics where id = 'top_over'`;
    expect(over!.dirty).toBe(true);
    expect(over!.dirty_reasons).toEqual([{ type: 'folded', name: '휴무', from: 'top_rest' }]);
    // A link to the page leads to the overview, which answers to the page's name until written again.
    expect((await sql`select to_topic_id from links where from_article_id = 'art_top_other'`)[0]!.to_topic_id).toBe(
      'top_over',
    );
    expect(
      (await sql`select kind from article_names where article_id = 'art_top_over' and norm = '휴무'`).map(
        (r) => r.kind,
      ),
    ).toEqual(['alias']);
    // The staff page's name goes to the staff overview only: on the open one it would tell everyone that a staff source exists.
    expect(
      await sql`select 1 from article_names where article_id = 'art_top_over' and norm = '휴무 직원 안내'`,
    ).toHaveLength(0);
    expect(
      (
        await sql<
          { name: string }[]
        >`select name from article_names where article_id = 'art_over_staff' and kind = 'alias' order by name`
      ).map((r) => r.name),
    ).toEqual(['휴무', '휴무 직원 안내']);
    // The overview's writer is given a part under the page's name: where the page's old address lands.
    expect(await rule.heldBlocks('doc_notes', ['seg_intro', 'seg_rest', 'seg_rest2'])).toEqual([
      { title: '휴무', segments: ['seg_rest', 'seg_rest2'] },
    ]);
    expect((await sql`select status, topic_id from editorial_decisions where id = 'edd_2'`)[0]).toEqual({
      status: 'accepted',
      topic_id: 'top_over',
    });
  });

  it('is gone, and nothing is done, when the page was withdrawn otherwise since', async () => {
    await sql`update editorial_decisions set fingerprint = 'older' where id = 'edd_2'`;
    await propose('edd_3');
    expect(await fold.decideFold('edd_3', true, 'usr_admin')).toBe('gone');
    expect((await sql`select status, refusal from editorial_decisions where id = 'edd_3'`)[0]).toEqual({
      status: 'refused',
      refusal: 'gone',
    });
  });

  it('keeps one proposal waiting per page: planned again, it is brought up to date, not asked twice', async () => {
    await page('top_twice', 'section', '근무 시간', ['seg_rest2']);
    const own = { id: 'top_twice', name: '근무 시간', segments: ['seg_rest2'] };
    const waiting = () => sql<{ id: string; reason: string; why: string; rule: string }[]>`
      select id, reason, answers->>'why' as why, params->>'rule' as rule from editorial_decisions where candidate_key = 'fold:top_twice' and status = 'proposed'`;
    // Asked under an earlier rule, and still waiting.
    await sql`insert into editorial_decisions (id, candidate_key, fingerprint, params, documents, segments, pages, action, title, reason, targets, status, answers)
              values ('edd_old', 'fold:top_twice', 'earlier rule', ${sql.json({ rule: 'earlier' } as never)}, '{doc_notes}', '{seg_rest2}', '{top_twice,top_over}', 'fold', '근무 시간', '예전 이유', '{top_twice,top_over}', 'proposed', ${sql.json({ why: 'short' } as never)})`;
    expect(
      await fold.proposeFold('doc_notes', 'ver_1', own, {
        topic_id: 'top_twice',
        name: '근무 시간',
        tokens: 120,
        kept: false,
        why: 'overview',
        reason: '개요 글이 담는다',
      }),
    ).toBe(false);
    expect(await waiting()).toEqual([
      { id: 'edd_old', reason: '개요 글이 담는다', why: 'overview', rule: rule.PAGE_RULE_VERSION },
    ]);
    // Again under the same rule: still the one.
    expect(
      await fold.proposeFold('doc_notes', 'ver_1', own, {
        topic_id: 'top_twice',
        name: '근무 시간',
        tokens: 120,
        kept: false,
        why: 'aside',
        reason: '곁가지다',
      }),
    ).toBe(false);
    expect((await waiting()).map((d) => [d.id, d.why])).toEqual([['edd_old', 'aside']]);
    // Left as it is by an administrator: not asked again while its passages are the same, asked again once they change.
    expect(await fold.decideFold('edd_old', false, 'usr_admin')).toBe('dismissed');
    expect(
      await fold.proposeFold('doc_notes', 'ver_1', own, {
        topic_id: 'top_twice',
        name: '근무 시간',
        tokens: 120,
        kept: false,
        why: 'aside',
        reason: '곁가지다',
      }),
    ).toBe(false);
    expect(await waiting()).toHaveLength(0);
    expect(
      await fold.proposeFold(
        'doc_notes',
        'ver_1',
        { ...own, segments: ['seg_rest', 'seg_rest2'] },
        { topic_id: 'top_twice', name: '근무 시간', tokens: 240, kept: false, why: 'aside', reason: '곁가지다' },
      ),
    ).toBe(true);
    expect(await waiting()).toHaveLength(1);
  });
});
