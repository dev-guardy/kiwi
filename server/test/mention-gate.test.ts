/**
 * A concept's name found in another document (compile/mention-gate.ts): taken as evidence without
 * asking when the documents are known to share a subject, put to a model otherwise, and the
 * model's answer kept so the same question is not asked twice. The documents and their passages
 * are made up; the profiles and the model are stand-ins, the database is real (helpers/testdb.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const stand = vi.hoisted(() => ({
  /** Subjects each document's profile names; a document absent has no profile. */
  subjects: new Map<string, string[]>(),
  /** Questions put to the model, by the passage they show. */
  asked: [] as string[],
}));

vi.mock('../src/ingest/profile.ts', async (original) => {
  const real = await original<typeof import('../src/ingest/profile.ts')>();
  const profile = (id: string) => ({
    document_id: id,
    applies_to: { value: { text: '', entities: stand.subjects.get(id)! }, segments: [], confidence: 0.9 },
    identifiers: {},
    dates: {},
    stance: [],
    kinds: [],
  });
  return {
    ...real,
    profilesOf: async (ids: string[]) =>
      new Map(ids.filter((id) => stand.subjects.has(id)).map((id) => [id, profile(id)])),
    profileLines: async () => new Map(),
  };
});

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    // The model: a passage is about the duty roster of the unit the concept was drawn from when it names that unit.
    chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
      const items = [...o.user.matchAll(/^\[(\d+)\] [\s\S]*?구절: (.*)$/gm)];
      stand.asked.push(...items.map((m) => m[2]!));
      return schema.parse({
        judgements: items.map((m) => ({ n: Number(m[1]), about: m[2]!.includes('가람'), why: '' })),
      });
    }),
  };
});

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_MODEL: 'stub',
  LLM_BASE_URL: 'http://127.0.0.1:1',
});

describe.skipIf(!db)('a mention of a concept in another document', () => {
  let sql: typeof import('../src/db.ts').sql;
  let gate: typeof import('../src/compile/mention-gate.ts');

  const document = async (id: string, text: string) => {
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${id}, 'col_1', ${id}, ${id}, 'aud_all')`;
    await sql`insert into document_versions (id, collection_id, document_id, filename, format, bytes, sha256, storage_key) values (${`ver_${id}`}, 'col_1', ${id}, ${`${id}.txt`}, 'txt', 1, ${id}, ${id})`;
    await sql`update documents set current_version_id = ${`ver_${id}`} where id = ${id}`;
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${id}`}, ${id}, ${id}, 'text', '제1조', ${text}, 10, ${`ver_${id}`})`;
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    await assertThrowaway(dbm.sql);
    await dbm.migrate();
    sql = dbm.sql;
    gate = await import('../src/compile/mention-gate.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_1', 'Rules', 'aud_all') on conflict do nothing`;
    // The concept, drawn from the duty rules of a made-up unit.
    await document('doc_garam', '가람 부대의 당직근무는 매일 2명이 선다.');
    await sql`insert into topics (id, kind, name, name_norm, descriptor) values ('top_duty', 'concept', '당직근무', '당직근무', '가람 부대의 당직근무 제도')`;
    await sql`insert into topic_names (topic_id, name, norm, document_id) values ('top_duty', '당직근무', '당직근무', 'doc_garam')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values ('top_duty', 'seg_doc_garam', 'doc_garam', 'planner')`;
    await document('doc_garam_rev', '가람 부대의 당직근무는 주말에 3명이 선다.');
    await document('doc_nuri', '누리 부대의 당직근무는 격일로 1명이 선다.');
    await document('doc_plain', '가람 부대 당직근무 일지 양식을 둔다.');
    stand.subjects.set('doc_garam', ['가람 부대']);
    stand.subjects.set('doc_garam_rev', ['가람 부대']);
    stand.subjects.set('doc_nuri', ['누리 부대']);
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  it('is taken without asking when both documents are about the same subject', async () => {
    const out = await gate.admitMentions([
      { topicId: 'top_duty', documentId: 'doc_garam_rev', segmentIds: ['seg_doc_garam_rev'] },
    ]);
    expect(out.get('top_duty\ndoc_garam_rev')).toEqual(['seg_doc_garam_rev']);
    expect(stand.asked).toEqual([]);
  });

  it('of another subject, or of a document nothing is known of, is put to the model, and taken only when it is about the concept', async () => {
    const found = [
      { topicId: 'top_duty', documentId: 'doc_nuri', segmentIds: ['seg_doc_nuri'] },
      { topicId: 'top_duty', documentId: 'doc_plain', segmentIds: ['seg_doc_plain'] },
    ];
    const out = await gate.admitMentions(found);
    expect(stand.asked).toHaveLength(2);
    expect(out.has('top_duty\ndoc_nuri')).toBe(false);
    expect(out.get('top_duty\ndoc_plain')).toEqual(['seg_doc_plain']);
    // Asked once: the answers are kept by what the model was shown.
    expect(await gate.admitMentions(found)).toEqual(out);
    expect(stand.asked).toHaveLength(2);
  });

  it('is known to be apart only when every profile names subjects and none is shared', async () => {
    expect(await gate.subjectsApart('doc_nuri', ['doc_garam'])).toBe(true);
    expect(await gate.subjectsApart('doc_garam_rev', ['doc_garam'])).toBe(false);
    expect(await gate.subjectsApart('doc_plain', ['doc_garam'])).toBe(false);
  });
});

describe('subjects in common', () => {
  it('are read from what a profile says a document applies to and is about, not from who issued it', async () => {
    const { fits, subjectTerms } = await import('../src/compile/mention-gate.ts');
    const a = subjectTerms({
      applies_to: { value: { text: '', entities: ['가람 부대'] }, segments: [], confidence: 1 },
      identifiers: {},
    } as never);
    const b = subjectTerms({
      subjects: { value: ['가람 부대 당직'], segments: [], confidence: 1 },
      identifiers: {},
    } as never);
    expect(fits(a, b, false)).toBe(true);
    expect(fits(a, new Set(['누리부대']), false)).toBe(false);
    expect(fits(a, new Set(), false)).toBeUndefined();
    expect(fits(a, new Set(['누리부대']), true)).toBe(true);
  });
});
