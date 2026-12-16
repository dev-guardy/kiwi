/**
 * Two sources made one (ingest/placement.ts, mergeSources): everything kept about the source
 * that goes is found again under the one that stays. Its editions, its passages (by id where the
 * other source does not have the same text), the evidence, quotes and judgements that point at
 * them, its relations and the people's decisions in them, its corrections, memos and planner
 * decisions, the names it gave concepts and the pages it had planned. The merge is one
 * transaction: when anything is left behind that would go with the record, nothing changes.
 *
 * Against a database of its own (helpers/testdb.ts), skipped when no server answers. The rows
 * are written directly: no file is read and no model is asked.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

// Setting up a database of its own takes a while where the database server is far away.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-merge-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('making two sources one', () => {
  let sql: typeof import('../src/db.ts').sql;
  let placement: typeof import('../src/ingest/placement.ts');
  let collection = '';

  /** A source with linked editions, each a list of passages given by [hash, text]. */
  const source = async (
    id: string,
    title: string,
    editions: Array<{ id: string; at: string; passages: Array<[string, string]> }>,
  ) => {
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values (${id}, ${collection}, ${title}, ${title}, 'aud_all', 0)`;
    for (const [n, e] of editions.entries()) {
      await sql`
        insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, title, issued_date, version_seq, created_at)
        values (${e.id}, ${id}, ${collection}, ${`${e.id}.txt`}, 'txt', 10, ${`sha-${e.id}`}, ${`k/${e.id}`}, 'linked', ${title}, ${e.at}, ${n + 1}, ${e.at})`;
      for (const [ordinal, [hash, text]] of e.passages.entries()) {
        const segment = `seg_${id}_${hash}`;
        await sql`
          insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
          values (${segment}, ${id}, ${hash}, 'article', ${`제${ordinal + 1}조`}, ${text}, 5, ${e.id}) on conflict do nothing`;
        await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values (${e.id}, ${ordinal}, ${segment}, ${`제${ordinal + 1}조`}, ${`제${ordinal + 1}조`})`;
      }
    }
    await sql`update documents set current_version_id = ${editions.at(-1)!.id} where id = ${id}`;
  };
  const relation = (id: string, from: string, to: string, kind: string, status: string, by: string) =>
    sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, decided_by, decided_by_user, evidence)
        values (${id}, ${from}, ${to}, ${kind}, ${status}, ${by}, ${by === 'person' ? 'usr_editor' : null}, '{}')`;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    collection = (await (await import('../src/seed.ts')).seed()).collectionId;
    await sql`insert into users (id, login, name, password_hash) values ('usr_editor', 'editor', '편집자', 'x')`;
    placement = await import('../src/ingest/placement.ts');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('keeps every edition, passage, relation, correction and record of the source that goes', async () => {
    // The source that stays: one edition. The source that goes: two, the first sharing a passage's text with it.
    await source('doc_into', '보안점검 내규', [
      {
        id: 'ver_i1',
        at: '2026-01-01',
        passages: [
          ['h1', '제1조 목적'],
          ['h2', '제2조 지정'],
        ],
      },
    ]);
    await source('doc_from', '보안점검 내규(사본)', [
      {
        id: 'ver_f1',
        at: '2026-03-01',
        passages: [
          ['h1', '제1조 목적'],
          ['h3', '제3조 점검 주기'],
        ],
      },
      {
        id: 'ver_f2',
        at: '2026-06-01',
        passages: [
          ['h3', '제3조 점검 주기'],
          ['h4', '제4조 보고'],
        ],
      },
    ]);
    // A rendition and an upload that failed, both of the source that goes.
    await sql`
      insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status)
      values ('ver_alt', 'doc_from', ${collection}, 'alt.pdf', 'pdf', 10, 'sha-alt', 'k/alt', 'alternate'),
             ('ver_bad', 'doc_from', ${collection}, 'bad.hwp', 'hwp', 10, 'sha-bad', 'k/bad', 'failed')`;
    // Other sources it and the one that stays are related to.
    for (const x of ['doc_x', 'doc_y', 'doc_z'])
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values (${x}, ${collection}, ${x}, ${x}, 'aud_all', 0)`;
    await relation('rel_fx', 'doc_from', 'doc_x', 'same_subject', 'confirmed', 'person');
    await relation('rel_fy', 'doc_from', 'doc_y', 'same_subject', 'uncertain', 'model');
    await relation('rel_iy', 'doc_into', 'doc_y', 'series_next', 'confirmed', 'person');
    await relation('rel_fz', 'doc_z', 'doc_from', 'corrects', 'confirmed', 'person');
    await relation('rel_iz', 'doc_into', 'doc_z', 'same_subject', 'uncertain', 'model');
    // People's corrections: a title on both (the one that stays keeps its own), an issuer on the one that goes only.
    await sql`
      insert into document_overrides (document_id, field, value, set_by, note)
      values ('doc_into', 'title', '"보안점검 내규"', 'usr_editor', ''), ('doc_from', 'title', '"사본 제목"', 'usr_editor', '사본'),
             ('doc_from', 'issuer', '"시험부대"', 'usr_editor', '발행처')`;
    await sql`insert into document_memos (version_id, document_id, recipe, memo) values ('ver_f1', 'doc_from', 'r1', '{"covers": "점검"}')`;
    await sql`insert into plan_decisions (document_id, version_id, rule, title, segments, page, why) values ('doc_from', 'ver_f1', 'r', '점검 주기', ${['seg_doc_from_h1', 'seg_doc_from_h3']}, true, 'page')`;
    // A concept it speaks of, with a verifier's quote and a judged mention; and a page it had planned, not written.
    await sql`insert into topics (id, kind, name, name_norm, dirty) values ('top_concept', 'concept', '보안점검', '보안점검', false)`;
    await sql`
      insert into topic_evidence (topic_id, segment_id, document_id) values ('top_concept', 'seg_doc_from_h1', 'doc_from'), ('top_concept', 'seg_doc_from_h3', 'doc_from')`;
    await sql`insert into topic_names (topic_id, name, norm, document_id) values ('top_concept', '보안점검', '보안점검', 'doc_from')`;
    await sql`insert into claim_support (claim_key, segment_id, kind, verdict, prompt_version) values ('claim1', 'seg_doc_from_h1', 'fact', 'ok', 'p1')`;
    await sql`insert into mention_judgements (topic_id, segment_id, input_hash, about) values ('top_concept', 'seg_doc_from_h3', 'in1', true)`;
    await sql`insert into topics (id, kind, document_id, name, name_norm) values ('top_planned', 'section', 'doc_from', '점검 주기', '점검 주기')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('top_planned', 'seg_doc_from_h3', 'doc_from')`;
    await sql`insert into document_usage (days, document_id) values (30, 'doc_from')`;
    await sql`insert into events (kind, actor, subject_type, subject_id, title) values ('document.added', 'system', 'document', 'doc_from', '보안점검 내규(사본)')`;

    const merged = await placement.mergeSources('doc_from', 'doc_into', 'usr_editor', '같은 내규');
    expect(merged).toEqual({ merged: true, documentId: 'doc_into', editions: 2 });
    expect(await sql`select id from documents where id = 'doc_from'`).toEqual([]);

    // Every edition, rendition and upload is the other source's now; the editions in date order.
    expect(
      await sql`select id, status, version_seq from document_versions where document_id = 'doc_into' order by id`,
    ).toEqual([
      { id: 'ver_alt', status: 'alternate', version_seq: null },
      { id: 'ver_bad', status: 'failed', version_seq: null },
      { id: 'ver_f1', status: 'linked', version_seq: 2 },
      { id: 'ver_f2', status: 'linked', version_seq: 3 },
      { id: 'ver_i1', status: 'linked', version_seq: 1 },
    ]);
    expect(await sql`select current_version_id from documents where id = 'doc_into'`).toEqual([
      { current_version_id: 'ver_f2' },
    ]);
    // Passages: the shared text is the other's passage; the rest kept their ids, now under the source that stays.
    expect(await sql`select id, document_id from segments order by id`).toEqual([
      { id: 'seg_doc_from_h3', document_id: 'doc_into' },
      { id: 'seg_doc_from_h4', document_id: 'doc_into' },
      { id: 'seg_doc_into_h1', document_id: 'doc_into' },
      { id: 'seg_doc_into_h2', document_id: 'doc_into' },
    ]);
    expect(
      await sql`select version_id, segment_id from version_segments where version_id in ('ver_f1', 'ver_f2') order by version_id, ordinal`,
    ).toEqual([
      { version_id: 'ver_f1', segment_id: 'seg_doc_into_h1' },
      { version_id: 'ver_f1', segment_id: 'seg_doc_from_h3' },
      { version_id: 'ver_f2', segment_id: 'seg_doc_from_h3' },
      { version_id: 'ver_f2', segment_id: 'seg_doc_from_h4' },
    ]);
    // What pointed at its passages points at them still, or at the passage of the same text.
    expect(
      await sql`select topic_id, segment_id, document_id from topic_evidence order by topic_id, segment_id`,
    ).toEqual([
      { topic_id: 'top_concept', segment_id: 'seg_doc_from_h3', document_id: 'doc_into' },
      { topic_id: 'top_concept', segment_id: 'seg_doc_into_h1', document_id: 'doc_into' },
      { topic_id: 'top_planned', segment_id: 'seg_doc_from_h3', document_id: 'doc_into' },
    ]);
    expect(await sql`select claim_key, segment_id from claim_support`).toEqual([
      { claim_key: 'claim1', segment_id: 'seg_doc_into_h1' },
    ]);
    expect(await sql`select topic_id, segment_id from mention_judgements`).toEqual([
      { topic_id: 'top_concept', segment_id: 'seg_doc_from_h3' },
    ]);
    expect(await sql`select document_id, segments from plan_decisions`).toEqual([
      { document_id: 'doc_into', segments: ['seg_doc_into_h1', 'seg_doc_from_h3'] },
    ]);
    expect(await sql`select document_id, memo from document_memos`).toEqual([
      { document_id: 'doc_into', memo: { covers: '점검' } },
    ]);
    expect(await sql`select topic_id, document_id from topic_names`).toEqual([
      { topic_id: 'top_concept', document_id: 'doc_into' },
    ]);
    // The concept is planned again from the source it now draws on; the page it had planned is retired, not deleted.
    expect(await sql`select dirty from topics where id = 'top_concept'`).toEqual([{ dirty: true }]);
    expect(await sql`select status, document_id from topics where id = 'top_planned'`).toEqual([
      { status: 'retired', document_id: 'doc_into' },
    ]);

    // Relations: moved, or folded into the stronger decision about the same pair, never dropped.
    const relations = await sql<
      {
        id: string;
        from_document_id: string;
        to_document_id: string;
        decided_by: string;
        evidence: { history?: Array<Record<string, unknown>> };
      }[]
    >`
      select id, from_document_id, to_document_id, decided_by, evidence from document_relations order by id`;
    expect(relations.map((r) => [r.id, r.from_document_id, r.to_document_id, r.decided_by])).toEqual([
      ['rel_fx', 'doc_into', 'doc_x', 'person'],
      ['rel_fz', 'doc_z', 'doc_into', 'person'],
      ['rel_iy', 'doc_into', 'doc_y', 'person'],
    ]);
    expect(relations.find((r) => r.id === 'rel_iy')!.evidence.history).toEqual([
      expect.objectContaining({
        kind: 'same_subject',
        status: 'uncertain',
        decided_by: 'model',
        merged_from: 'doc_from',
      }),
    ]);
    expect(relations.find((r) => r.id === 'rel_fz')!.evidence.history).toEqual([
      expect.objectContaining({ kind: 'same_subject', decided_by: 'model', merged_from: 'doc_from' }),
    ]);
    // Corrections: the one that stays keeps its title, takes the issuer; the title set aside is in the merge's record.
    expect(
      await sql`select field, value from document_overrides where document_id = 'doc_into' order by field`,
    ).toEqual([
      { field: 'issuer', value: '시험부대' },
      { field: 'title', value: '보안점검 내규' },
    ]);
    const [event] = await sql<
      { actor: string; data: Record<string, unknown> }[]
    >`select actor, data from events where kind = 'document.merged' and subject_id = 'doc_into'`;
    expect(event!.actor).toBe('user:usr_editor');
    expect(event!.data).toMatchObject({
      from: 'doc_from',
      from_title: '보안점검 내규(사본)',
      editions: 2,
      note: '같은 내규',
      passages: { moved: 2, joined: 1 },
      relations: {
        moved: 1,
        folded: 2,
        between: {
          kind: 'revision_of',
          status: 'confirmed',
          decided_by: 'person',
          decided_by_user: 'usr_editor',
          note: '같은 내규',
        },
      },
      corrections: {
        moved: ['issuer'],
        set_aside: [
          expect.objectContaining({ field: 'title', value: '사본 제목', set_by: 'usr_editor', note: '사본' }),
        ],
      },
      retired_topics: 1,
    });
    // Its own history stays where it was.
    expect(await sql`select kind from events where subject_id = 'doc_from'`).toEqual([{ kind: 'document.added' }]);
    // Its passages are taken out of the search index under its id.
    expect(await sql`select kind from tasks where kind = 'index_document' and key = 'doc_from'`).toHaveLength(1);
  });

  it('keeps both sources as they were when something would go with the record, and says what', async () => {
    await source('doc_a', '규정 A', [{ id: 'ver_a1', at: '2026-01-01', passages: [['ha', '가']] }]);
    await source('doc_b', '규정 B', [{ id: 'ver_b1', at: '2026-02-01', passages: [['hb', '나']] }]);
    // A table the merge does not know about, as a later version of the schema might add.
    await sql`create table merge_watch (document_id text not null references documents(id) on delete cascade, note text)`;
    await sql`insert into merge_watch values ('doc_b', '지켜야 할 기록')`;
    await expect(placement.mergeSources('doc_b', 'doc_a', 'usr_editor')).rejects.toThrow(/merge_watch\.document_id/);
    expect(await sql`select note from merge_watch`).toEqual([{ note: '지켜야 할 기록' }]);
    expect(await sql`select document_id from document_versions where id = 'ver_b1'`).toEqual([
      { document_id: 'doc_b' },
    ]);
    expect(await sql`select document_id from segments where id = 'seg_doc_b_hb'`).toEqual([{ document_id: 'doc_b' }]);
    expect(
      await sql`select count(*)::int as n from document_relations where 'doc_b' in (from_document_id, to_document_id)`,
    ).toEqual([{ n: 0 }]);
    await sql`drop table merge_watch`;
  });

  it('records the person’s word and moves nothing while a page is written from the source that would go', async () => {
    await source('doc_c', '규정 C', [{ id: 'ver_c1', at: '2026-01-01', passages: [['hc', '다']] }]);
    await sql`insert into topics (id, kind, document_id, name, name_norm) values ('top_c', 'doc', 'doc_c', '규정 C', '규정 C')`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, title, title_norm) values ('art_c', 'top_c', 'aud_all', ${['aud_all']}, '규정 C', '규정 C')`;
    await expect(placement.mergeSources('doc_c', 'doc_a', 'usr_editor')).rejects.toMatchObject({
      reason: 'has_pages',
      details: { pages: 1, recorded: true },
    });
    expect(await sql`select document_id from document_versions where id = 'ver_c1'`).toEqual([
      { document_id: 'doc_c' },
    ]);
    expect(
      await sql`select kind, status, decided_by from document_relations where from_document_id = 'doc_c' and to_document_id = 'doc_a'`,
    ).toEqual([{ kind: 'revision_of', status: 'confirmed', decided_by: 'person' }]);
  });
});
