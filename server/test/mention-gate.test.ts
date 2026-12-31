/**
 * A concept's name found in another document (compile/mention-gate.ts): put to a model, one passage
 * to a question, with the concept's own sources beside it unless the documents are known to share a
 * subject; the answer is kept so the same question is not asked twice. The documents and their passages
 * are made up; the profiles and the model are stand-ins, the database is real (helpers/testdb.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const stand = vi.hoisted(() => ({
  /** Subjects each document's profile names; a document absent has no profile. */
  subjects: new Map<string, string[]>(),
  /** Questions put to the model. */
  asked: [] as string[],
  /** Whether the model answers at all. */
  down: false,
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
  };
});

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    // The model: a form sheet only has the name on it, and a duty another unit keeps is another duty.
    chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
      if (stand.down) throw new Error('no answer');
      stand.asked.push(o.user);
      const passage = /^구절: (.*)$/m.exec(o.user)![1]!;
      const is = passage.includes('서명란') ? 'name' : passage.includes('누리') ? 'other' : 'applies';
      return schema.parse({ says: is === 'applies' ? '몇 명이 서는지' : '', is });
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
    await document('doc_garam', '가람 지부의 당직근무는 매일 2명이 선다.');
    await sql`insert into topics (id, kind, name, name_norm, descriptor) values ('top_duty', 'concept', '당직근무', '당직근무', '가람 지부의 당직근무 제도')`;
    await sql`insert into topic_names (topic_id, name, norm, document_id) values ('top_duty', '당직근무', '당직근무', 'doc_garam')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values ('top_duty', 'seg_doc_garam', 'doc_garam', 'planner')`;
    await document('doc_garam_rev', '가람 지부의 당직근무는 주말에 3명이 선다.');
    await document('doc_nuri', '누리 지부의 당직근무는 격일로 1명이 선다.');
    await document('doc_plain', '당직근무를 서면 다음 날 쉰다.');
    await document('doc_garam_form', '당직근무 일지 서명란 담당 과장');
    stand.subjects.set('doc_garam', ['가람 지부']);
    stand.subjects.set('doc_garam_rev', ['가람 지부']);
    stand.subjects.set('doc_garam_form', ['가람 지부']);
    stand.subjects.set('doc_nuri', ['누리 지부']);
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  const mention = (documentId: string) => ({ topicId: 'top_duty', documentId, segmentIds: [`seg_${documentId}`] });

  it('is evidence when the passage says something of the concept, and not when only the name stands there', async () => {
    const out = await gate.admitMentions([mention('doc_garam_rev'), mention('doc_garam_form')]);
    expect([...out.keys()]).toEqual(['top_duty\ndoc_garam_rev']);
    // One passage to a question, and no need to show the sources of a concept that are about the same.
    expect(stand.asked).toHaveLength(2);
    expect(stand.asked.join('\n')).not.toContain('그 글의 자료');
  });

  it('is told apart from another body’s of the same name by the sources of the concept', async () => {
    stand.asked = [];
    const found = [mention('doc_nuri'), mention('doc_plain')];
    const out = await gate.admitMentions(found);
    expect(stand.asked).toHaveLength(2);
    for (const q of stand.asked) expect(q).toContain('그 글의 자료: doc_garam');
    expect([...out.keys()]).toEqual(['top_duty\ndoc_plain']);
    // Asked once: the answers are kept by what the model was shown.
    expect(await gate.admitMentions(found)).toEqual(out);
    expect(stand.asked).toHaveLength(2);
  });

  it('is not asked about in the documents the concept was drawn from', async () => {
    stand.asked = [];
    expect([...(await gate.admitMentions([mention('doc_garam')])).keys()]).toEqual(['top_duty\ndoc_garam']);
    expect(stand.asked).toEqual([]);
  });

  it('is left out while the model cannot be asked, and asked about the next time', async () => {
    await document('doc_later', '당직근무는 저녁 여섯 시에 시작한다.');
    stand.down = true;
    expect((await gate.admitMentions([mention('doc_later')])).size).toBe(0);
    stand.down = false;
    expect((await gate.admitMentions([mention('doc_later')])).size).toBe(1);
  });

  it('is no evidence on a picture of a screen, whatever the screen shows', async () => {
    await document('doc_talk', '당직근무를 서는 날은 표에서 고른다.');
    await sql`insert into media (id, storage_key, mime, bytes, width, height, reading) values ('med_screen', 'x', 'image/png', 1, 640, 200, ${sql.json({ kind: 'screenshot' })})`;
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id, media_id)
              values ('seg_screen', 'doc_talk', 'screen', 'figure', '그림', '[그림] 위키 목록 화면. 당직근무는 매일 2명이 선다.', 10, 'ver_doc_talk', 'med_screen')`;
    stand.asked = [];
    const both = { topicId: 'top_duty', documentId: 'doc_talk', segmentIds: ['seg_screen', 'seg_doc_talk'] };
    expect(await gate.admitMentions([both])).toEqual(new Map([['top_duty\ndoc_talk', ['seg_doc_talk']]]));
    expect((await gate.admitMentions([{ ...both, segmentIds: ['seg_screen'] }])).size).toBe(0);
    expect(stand.asked).toHaveLength(1);
  });

  it('is known to be apart only when every profile names subjects and none is shared', async () => {
    expect(await gate.subjectsApart('doc_nuri', ['doc_garam'])).toBe(true);
    expect(await gate.subjectsApart('doc_garam_rev', ['doc_garam'])).toBe(false);
    expect(await gate.subjectsApart('doc_plain', ['doc_garam'])).toBe(false);
  });
});

describe('the stretch shown around a name', () => {
  it('begins and ends on whole characters', async () => {
    const { around } = await import('../src/compile/mention-gate.ts');
    const shown = around(`${'😀'.repeat(40)}당직근무${'😀'.repeat(40)}`, ['당직근무'], 21);
    expect(shown).toContain('당직근무');
    // Half a character would not come back from its bytes as it was.
    expect(Buffer.from(shown, 'utf8').toString('utf8')).toBe(shown);
    expect(shown.startsWith('…') && shown.endsWith('…')).toBe(true);
  });
});

describe('subjects in common', () => {
  it('are read from what a profile says a document applies to and is about, not from who issued it', async () => {
    const { fits, subjectTerms } = await import('../src/compile/mention-gate.ts');
    const a = subjectTerms({
      applies_to: { value: { text: '', entities: ['가람 지부'] }, segments: [], confidence: 1 },
      identifiers: {},
    } as never);
    const b = subjectTerms({
      subjects: { value: ['가람 지부 당직'], segments: [], confidence: 1 },
      identifiers: {},
    } as never);
    expect(fits(a, b, false)).toBe(true);
    expect(fits(a, new Set(['누리지부']), false)).toBe(false);
    expect(fits(a, new Set(), false)).toBeUndefined();
    expect(fits(a, new Set(['누리지부']), true)).toBe(true);
  });
});
