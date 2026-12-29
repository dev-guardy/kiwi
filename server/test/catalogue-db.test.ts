/**
 * What the wiki's own list of its sources says to a question about them (tables/catalogue.ts), in a database of its own:
 * the model writes the query, and what is given is read from what the reader may read, with its dates and numbers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/auth/acl.ts';
import type { PeopleTold } from '../src/people/told.ts';
import { type ModelServer, modelServer, type Reply } from './helpers/model-server.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

/** What the directory says to a question by the names in it (people/told.ts), as each test has it. */
let byName: PeopleTold | null = null;
let more = false;
vi.mock('../src/people/told.ts', async (original) => ({
  ...(await original<object>()),
  toldByName: async () => byName,
  saysMore: () => more,
}));

const db = await createTestDatabase();
let replies: Reply[] = [];
const server: ModelServer = await modelServer({
  // A call for a single token has the server read the prompt ahead of time (llm/client.ts): it takes no reply.
  reply: (body) => (body.max_tokens === 1 ? { text: '{' } : (replies.shift() ?? { text: '{"queries": []}' })),
});
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: `${server.url}/v1`,
  LLM_MODEL: 'small',
  CONTENT_LANG: 'ko',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const says = (...queries: Array<[sql: string, says: string]>): Reply => ({
  text: JSON.stringify({ queries: queries.map(([sql, says]) => ({ sql, says })) }),
});
const reader = (...audiences: string[]): Viewer =>
  ({ userId: 'u', login: 'u', name: 'u', isAdmin: false, clearance: 0, principals: ['all'], audiences }) as never;

describe.skipIf(!db)('a question about the sources themselves', () => {
  let sql: typeof import('../src/db.ts').sql;
  let catalogued: typeof import('../src/tables/catalogue.ts').catalogued;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ catalogued } = await import('../src/tables/catalogue.ts'));
    const { segmentFile } = await import('../src/segment/segmenter.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_few', 'few', 'A few', '{few}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all'), ('col_few', 'Held back', 'aud_few') on conflict do nothing`;
    const store = async (id: string, col: string, title: string, lines: string[]) => {
      const { header, segments } = segmentFile({ format: 'hwpx', lines: lines.map((text) => ({ text })) } as never);
      const audience = col === 'col_all' ? 'aud_all' : 'aud_few';
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, doc_type, issuer, rule_no)
                values (${id}, ${col}, ${title}, ${title}, ${audience}, 'regulation', ${header.issuer ?? null}, ${header.rule_no ?? null})`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, meta, issued_date, effective_date, revision_kind)
                values (${`ver_${id}`}, ${id}, ${col}, ${`${title}.hwpx`}, 'hwpx', 1, ${id}, ${id}, 'linked', 1, ${sql.json({ header } as never)}, ${header.issued_date ?? null}, ${header.effective_date ?? null}, ${header.revision_kind ?? null})`;
      for (const [i, s] of segments.entries()) {
        const seg = `seg_${id}_${i}`;
        await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${id}, ${seg}, ${s.kind}, ${s.label}, ${s.text}, ${s.tokens}, ${`ver_${id}`})`;
        await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values (${`ver_${id}`}, ${i}, ${seg}, ${s.key}, ${s.label}, 'added')`;
      }
      await sql`update documents set current_version_id = ${`ver_${id}`} where id = ${id}`;
    };
    await store('doc_run', 'col_all', '별빛도서관 운영 훈령', [
      '제정 가람시 훈령 제12호(2020. 3. 2.)',
      '개정 가람시 훈령 제45호(2026. 2. 4.)',
      '별빛도서관 운영 훈령',
      '제1조(목적) 이 훈령은 별빛도서관의 운영에 필요한 사항을 정한다.',
      '제2조(개관) 도서관은 오전 9시에 문을 연다.',
      '제3조(휴관) 도서관은 월요일에 쉰다.',
      '부칙 <제45호, 2026. 2. 4.>',
      '이 훈령은 공포 후 1개월이 경과한 날부터 시행한다.',
      '[별지 제1호서식] 열람 신청서',
      '| 이름 | 연락처 |',
      '[별지 제2호서식] 대출 연장 신청서',
      '| 이름 | 자료 |',
    ]);
    await store('doc_leave', 'col_all', '가람시 휴가 예규', [
      '제정 가람시 예규 제3호(2024. 5. 7.)',
      '가람시 휴가 예규',
      '제1조(목적) 이 예규는 휴가를 정한다.',
    ]);
    await store('doc_shut', 'col_few', '가람시 비상 예규', [
      '제정 가람시 예규 제9호(2025. 5. 7.)',
      '가람시 비상 예규',
      '제1조(목적) 이 예규는 비상 근무를 정한다.',
    ]);
  });
  beforeEach(() => {
    byName = null;
    more = false;
    replies = [];
    server.asked.length = 0;
  });
  afterAll(async () => {
    await sql?.end();
    await server.close();
    await db?.drop();
  });

  it('is answered from the list, with the sources it names', async () => {
    replies = [says([`select "제목", "번호", "시행일" from t1 order by "발행일" desc`, '가람시 규정, 새것부터'])];
    const found = await catalogued(reader('aud_all'), '가람시 규정 뭐가 있어?');
    expect(found?.sources.map((s) => s.id)).toEqual(['doc_run', 'doc_leave']);
    expect(found?.sources[0]?.record).toContain('시행일: 2026-03-05');
    expect(found?.text).toContain('자료는 모두 2건');
    expect(found?.text).toContain('제45호');
  });

  it('holds nothing of what the reader may not read', async () => {
    const all = `select "제목" from t1 where "제목" like '%예규%'`;
    replies = [says([all, '예규']), says([all, '예규'])];
    expect((await catalogued(reader('aud_all'), '예규 목록'))?.text).not.toContain('비상');
    expect((await catalogued(reader('aud_all', 'aud_few'), '예규 목록'))?.text).toContain('가람시 비상 예규');
    expect(await catalogued(reader(), '예규 목록')).toBeUndefined();
    expect(JSON.stringify(server.asked[0])).not.toContain('비상');
  });

  it('tells when a rule was made, amended and took effect', async () => {
    replies = [says([`select * from t4 where "제목" = '별빛도서관 운영 훈령'`, '제정과 개정'])];
    const text = (await catalogued(reader('aud_all'), '운영 훈령은 언제 처음 만들어졌어?'))?.text;
    expect(text).toContain('제12호 | 제정 | 2020-03-02');
    expect(text).toContain('제45호 | 개정 | 2026-02-04 | 2026-03-05');
  });

  it('lists the forms of a rule in their order', async () => {
    replies = [says([`select "이름" from t3 where "제목" = '별빛도서관 운영 훈령'`, '서식'])];
    const text = (await catalogued(reader('aud_all'), '운영 훈령에 있는 서식은?'))?.text ?? '';
    expect(text.indexOf('열람 신청서')).toBeGreaterThan(0);
    expect(text.indexOf('대출 연장 신청서')).toBeGreaterThan(text.indexOf('열람 신청서'));
  });

  it('is left alone where the model writes no query, and asked again where one fails', async () => {
    expect(await catalogued(reader('aud_all'), '휴가는 며칠이야?')).toBeUndefined();
    replies = [
      says(['select "없는 열" from t1', '틀린 것']),
      says([`select "제목" from t1 where "번호" = '제3호'`, '제3호']),
    ];
    expect((await catalogued(reader('aud_all'), '제3호가 뭐야?'))?.sources.map((s) => s.id)).toEqual(['doc_leave']);
    replies = [says(['select "없는 열" from t1', '틀린 것'])];
    expect(await catalogued(reader('aud_all'), '제4호가 뭐야?')).toBeUndefined();
  });

  it('is left alone where the model says it is about what the sources say, whatever it wrote besides', async () => {
    const coming = vi.fn();
    const query = { sql: 'select "제목" from t1', says: '자료' };
    replies = [{ text: JSON.stringify({ asks: '휴가 일수', of: '내용', queries: [query] }) }];
    expect(await catalogued(reader('aud_all'), '휴가는 며칠이야?', coming)).toBeUndefined();
    expect(coming).not.toHaveBeenCalled();
    replies = [{ text: JSON.stringify({ asks: '자료 목록', of: '목록', queries: [query] }) }];
    expect(await catalogued(reader('aud_all'), '자료 뭐 있어?', coming)).toBeDefined();
    expect(coming).toHaveBeenCalledOnce();
  });

  it('finds a rule by what it is called, and says how many there are', async () => {
    replies = [says([`select "제목" from t1 where "종류" = '예규' or "종류" = '훈령'`, '훈령과 예규'])];
    const text = (await catalogued(reader('aud_all'), '훈령과 예규 목록'))?.text;
    expect(text).toContain('훈령과 예규 (2행)');
    expect(text).toContain('자료는 모두 2건');
  });

  it('names somebody at once where that is all it asks, and what the lists say where it asks more', async () => {
    const question = '운영과장이 낸 예규는 몇 건?';
    const list = says([`select "제목" from t1 where "번호" = '제3호'`, '제3호']);
    byName = { text: '운영과장: 김하늘', sources: [] };
    expect((await catalogued(reader('aud_all'), question))?.text).toContain('김하늘');
    expect(server.asked).toHaveLength(0);
    more = true;
    replies = [list];
    const told = (await catalogued(reader('aud_all'), question))?.text;
    expect(told).toContain('가람시 휴가 예규');
    expect(told).not.toContain('김하늘');
    // With nothing in the lists, whoever is named is still told of; somebody found by a loose word is not.
    expect((await catalogued(reader('aud_all'), '운영과장이 자주 묻는 건?'))?.text).toContain('김하늘');
    byName = { ...byName, loose: true };
    expect(await catalogued(reader('aud_all'), '운영과장이 어제 물은 건?')).toBeUndefined();
  });

  it('says of a look that found nothing what was looked for, and gives no count to take for an answer', async () => {
    const none = says([`select "제목" from t1 where "제목" like '%감사%'`, '감사 규정']);
    replies = [none, none];
    const found = await catalogued(reader('aud_all'), '감사 규정 있어?');
    expect(found?.sources).toEqual([]);
    expect(found?.text).toContain('감사 규정');
    expect(found?.text).not.toMatch(/\d/);
  });

  describe('about the cases they tell of', () => {
    // Lists are kept for a while for each set of rights: these have not been asked for yet.
    const anyone = reader('aud_all', 'aud_new');
    const few = reader('aud_all', 'aud_few', 'aud_new');
    const CASES: Array<
      [doc: string, kind: string, title: string, who: string, on: string, state: string, yard: string]
    > = [
      ['doc_calls', '접수', '문이 닫히지 않음', '서누리', '2025-03-02', 'done', '101동'],
      ['doc_calls', '접수', '물이 샘', '도윤슬', '2025-04-09', 'open', '101동'],
      ['doc_calls', '접수', '등이 꺼짐', '서누리', '2025-05-11', 'done', '106동'],
      ['doc_walk', '지적', '난간이 흔들림', '하루새', '2025-06-01', 'open', '106동'],
      ['doc_hidden', '지적', '금고 열쇠 분실', '하루새', '2025-07-01', 'open', '103동'],
      ['doc_talk', '질의', '문이 닫히지 않음', '서누리', '2025-03-02', 'done', '101동'],
    ];

    beforeAll(async () => {
      await sql`insert into audiences (id, key, name, principals) values ('aud_talk', 'talk', 'Who met', '{talk}')`;
      for (const [id, audience, title] of [
        ['doc_calls', 'aud_all', '고장 접수 대장'],
        ['doc_walk', 'aud_all', '본관 안전 점검'],
        ['doc_hidden', 'aud_few', '비공개 점검'],
        ['doc_talk', 'aud_talk', '주민 회의 문답'],
      ] as const) {
        await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${id}, 'col_all', ${title}, ${title}, ${audience})`;
        await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${`ver_${id}`}, ${id}, 'col_all', ${`${title}.xlsx`}, 'xlsx', 1, ${id}, ${id}, 'linked', 1)`;
        await sql`update documents set current_version_id = ${`ver_${id}`} where id = ${id}`;
      }
      for (const [n, [doc, kind, title, who, on, state, yard]] of CASES.entries())
        await sql`insert into records (id, document_id, version_id, ordinal, kind, title, raised_by, raised_norm, raised_on, state, fields)
                values (${`rec_${n}aa`}, ${doc}, ${`ver_${doc}`}, ${n}, ${kind}, ${title}, ${who}, ${who}, ${on}, ${state}, ${sql.json([{ name: '동', value: yard }])})`;
    });
    it('is counted by a box many of them have, which is a column of its own', async () => {
      replies = [
        says([`select "동", count(*) as "건수" from t5 where "종류" = '접수' group by "동" order by 2 desc`, '동별']),
      ];
      const found = await catalogued(anyone, '몇 동에서 고장이 가장 많아?');
      expect(found?.of).toBe('cases');
      expect(found?.text).toContain('| 101동 | 2 |');
      expect(found?.text).toContain('| 106동 | 1 |');
    });

    it('is told which sources each kind comes from, and nothing of those not to be read', async () => {
      const all = says(['select "번호", "제목" from t5', '모두']);
      replies = [all];
      const found = await catalogued(anyone, '무슨 일이 있었어?');
      const shown = JSON.stringify(server.asked[0]);
      expect(shown).toContain("'접수' 3건(고장 접수 대장 3건)");
      expect(shown).toContain("'지적' 1건(본관 안전 점검 1건)");
      for (const of of [shown, found?.text]) expect(of).not.toMatch(/금고|비공개|103동/);
      replies = [all];
      expect((await catalogued(few, '무슨 일이 있었어?'))?.text).toContain('금고 열쇠 분실');
    });

    it('counts a case under every word its sources have for it, and once by the usual one', async () => {
      const there = reader('aud_all', 'aud_talk');
      replies = [
        says(
          [`select count(*) as "건수" from t5 where "종류" = '접수'`, '접수'],
          [`select "제목" from t5 where t5."종류" in ('질의')`, '질의'],
          [`select "종류", count(*) as "건수" from t5 group by "종류"`, '종류별'],
        ),
      ];
      const found = await catalogued(there, '접수와 질의는 몇 건이야?');
      expect(found?.text).toContain('접수\n| 건수 |\n| 3 |');
      expect(found?.text).toContain('질의\n| 제목 |\n| 문이 닫히지 않음 |');
      expect(found?.text).toContain('| 접수 | 3 |');
      expect(found?.text).not.toContain('| 질의 | 1 |');
      expect(JSON.stringify(server.asked[0])).toContain("'질의' 1건(");
    });

    it('tells a count of all of them by kind as well, and one of a single kind as it is', async () => {
      replies = [says([`select count(*) as "건수" from t5`, '전체'])];
      const all = await catalogued(anyone, '모두 몇 건이야?');
      expect(all?.overall).toBe(true);
      expect(all?.text).toMatch(
        /전체\n\| 건수 \|\n\| 4 \|\n.*종류별.*\n\| 종류 \| 건수 \|\n\| 접수 \| 3 \|\n\| 지적 \| 1 \|/,
      );
      replies = [says([`select count(*) as "건수" from t5 where "종류" = '접수'`, '접수'])];
      const one = await catalogued(anyone, '접수는 몇 건이야?');
      expect(one?.text).not.toContain('종류별');
      expect(one?.overall).toBe(false);
      // Which they are is told with how many, and their source is one to cite.
      expect(one?.text).toContain('물이 샘');
      expect(one?.text).not.toContain('난간');
      expect(one?.sources.map((s) => s.title)).toEqual(['고장 접수 대장']);
    });

    it('counts the cases it lists by what is written of them, those not to be read left out', async () => {
      const all = says([`select "번호", "제목" from t5 order by "날짜" desc`, '모두']);
      replies = [all];
      const text = (await catalogued(anyone, '무슨 일이 있었는지 다 보여 줘'))?.text;
      expect(text).toContain('이 4건을 코드로 나누어 센 것이다');
      expect(text).toContain('- 종류: 접수 3건, 지적 1건');
      replies = [all];
      expect((await catalogued(few, '무슨 일이 있었는지 다 보여 줘'))?.text).toContain('- 종류: 접수 3건, 지적 2건');
      // A few are counted at a glance.
      replies = [says([`select "번호", "제목" from t5 where "종류" = '접수'`, '접수'])];
      expect((await catalogued(anyone, '접수된 것 보여 줘'))?.text).not.toContain('나누어 센');
    });

    it('counts the cases behind a count by groups in the same way, and the same cases once', async () => {
      replies = [
        says(
          [`select "종류", count(*) as "건수" from t5 group by "종류" order by 2 desc limit 9`, '종류별'],
          [`select count(*) as "건수" from t5`, '모두'],
        ),
      ];
      const text = (await catalogued(anyone, '종류별로 몇 건이야?'))?.text ?? '';
      expect(text).toContain('| 접수 | 3 |');
      expect(text.match(/이 4건을 코드로 나누어 센 것이다/g)).toHaveLength(1);
    });

    it('names the sources a bare figure was reckoned from', async () => {
      replies = [says([`select avg(length("제목")) as "평균" from t5`, '평균'])];
      const found = await catalogued(anyone, '제목은 평균 몇 글자야?');
      expect(found?.sources.map((s) => s.title).sort()).toEqual(['고장 접수 대장', '본관 안전 점검']);
    });

    it('reckons with a source that is not shown, and says nothing of there being one', async () => {
      // Rights nobody else here has, so that the list is read anew.
      const other = reader('aud_all', 'aud_unshown');
      await sql`insert into audiences (id, key, name, principals) values ('kept::aud_all', 'kept', '', '{nobody}')`;
      await sql`update documents set audience_id = 'kept::aud_all' where id = 'doc_walk'`;
      try {
        replies = [says([`select avg(length("제목")) as "평균" from t5 where "종류" = '지적'`, '평균'])];
        const bare = await catalogued(other, '지적의 제목은 평균 몇 글자야?');
        expect(bare?.text).toContain('| 7 |');
        expect(bare?.sources).toEqual([]);
        replies = [says([`select "번호", "제목" from t5 order by "날짜" desc`, '모두'])];
        const listed = (await catalogued(other, '있었던 일을 다 보여 줘'))?.text;
        expect(listed).toContain('- 종류: 접수 3건, 지적 1건');
        expect(listed).not.toContain('본관 안전 점검');
      } finally {
        await sql`update documents set audience_id = 'aud_all' where id = 'doc_walk'`;
      }
    });

    it('says of a list that all of it is to be written, and of a count nothing of the kind', async () => {
      replies = [says([`select "번호", "제목" from t5`, '모두'])];
      expect((await catalogued(anyone, '목록을 보여 줘'))?.text).toContain('이 4행을 하나도 빼지 않고');
      replies = [says([`select count(*) as "건수" from t5`, '모두'])];
      expect((await catalogued(anyone, '다 해서 몇 건?'))?.text).not.toContain('빼지 않고');
    });

    it('gives all a count came to, for whoever says how much of it an answer tells', async () => {
      replies = [says([`select "제기한 사람", count(*) as "건수" from t5 group by 1 limit 1`, '사람별'])];
      const found = await catalogued(anyone, '사람마다 몇 건?');
      expect(found?.groups).toEqual([
        [
          { name: '도윤슬', count: 1 },
          { name: '서누리', count: 2 },
          { name: '하루새', count: 1 },
        ],
      ]);
    });

    it('gathers a count by two things under the first of them', async () => {
      replies = [
        says([`select "종류", "제목", count(*) as "건수" from t5 group by 1, 2 order by 1, 3 desc limit 2`, '종류별']),
      ];
      const text = (await catalogued(anyone, '종류마다 무엇이 많아?'))?.text ?? '';
      expect(text).toContain('| 종류 | 모두 | 제목별 |');
      expect(text).toMatch(/\| 접수 \| 3건 \|/);
    });

    it('finds a case by the title of its source or by the file it is in', async () => {
      replies = [says([`select "번호", "제목" from t5 where "온 글" like '%점검%' and "파일 형식" = 'xlsx'`, '점검'])];
      const text = (await catalogued(anyone, '안전 점검에서 나온 것은?'))?.text;
      expect(text).toContain('난간이 흔들림');
      expect(text).not.toContain('물이 샘');
    });

    it('is told the values there are where the one it sought is none, and asks again', async () => {
      replies = [
        says([`select "번호", "제목" from t5 where "동" = '106'`, '106동']),
        says([`select "번호", "제목" from t5 where "동" = '106동'`, '106동']),
      ];
      expect((await catalogued(anyone, '106동 일은?'))?.text).toContain('난간이 흔들림');
      expect(JSON.stringify(server.asked[1])).toContain('101동');
    });
  });
});

describe('a query over a cell of several names', () => {
  it('looks into the cell, where the model asked for the whole of it', async () => {
    const { looselyIn } = await import('../src/tables/catalogue.ts');
    const several = ['종류', '대상'];
    expect(looselyIn(`select "제목" from t1 where "종류" = '예규'`, several)).toBe(
      `select "제목" from t1 where "종류" like '%예규%'`,
    );
    expect(looselyIn(`select * from t1 where t1."대상" in ('가람시', '한빛증권') and "번호" = '제3호'`, several)).toBe(
      `select * from t1 where (t1."대상" like '%가람시%' or t1."대상" like '%한빛증권%') and "번호" = '제3호'`,
    );
    expect(looselyIn(`select "종류" from t1 where "제목" = '예규'`, several)).toBe(
      `select "종류" from t1 where "제목" = '예규'`,
    );
  });
});

describe('a query over what cases are called', () => {
  it('holds for whatever any of their sources calls them, and leaves the rest of it alone', async () => {
    const { byAnyName } = await import('../src/tables/catalogue.ts');
    const by = (q: string) => byAnyName(q, 'Kind', 'Also called');
    expect(by(`select * from t5 where "Kind" = 'request' and "Name" = 'Rowan'`)).toBe(
      `select * from t5 where ("Kind" = 'request' or "Also called" like '%request%') and "Name" = 'Rowan'`,
    );
    expect(by(`select * from t5 c where c."Kind" in ('request', 'caller''s')`)).toBe(
      `select * from t5 c where (c."Kind" in ('request', 'caller''s') or c."Also called" like '%request%' or c."Also called" like '%caller''s%')`,
    );
    expect(by(`select "Kind", count(*) from t5 where "Kind" like '%ask%' group by "Kind"`)).toBe(
      `select "Kind", count(*) from t5 where ("Kind" like '%ask%' or "Also called" like '%ask%') group by "Kind"`,
    );
    for (const q of [`select 1 from t5 where "Kind" != 'request'`, `select 1 from t5 where "Kind" not in ('request')`])
      expect(by(q)).toBe(q);
  });

  it('is told by kind and case by case where it counts them all together, and does nothing else', async () => {
    const { behindCount } = await import('../src/tables/catalogue.ts');
    const each = (q: string) =>
      behindCount(q, { kind: 'Kind', on: 'Date', listed: ['No.', 'Title'], from: ['Source'] });
    expect(each(`select count(*) as cases from t5 where "State" = 'open';`)).toEqual({
      byKind: `select "Kind", count(*) as cases from t5 where "State" = 'open' group by "Kind" order by 2 desc`,
      cases: `select "No.", "Title" from t5 where "State" = 'open' order by "Date" desc`,
      overall: true,
    });
    expect(each(`select count(*) from t5 where "Kind" = 'request'`)).toEqual({
      byKind: undefined,
      cases: `select "No.", "Title" from t5 where "Kind" = 'request' order by "Date" desc`,
      overall: false,
    });
    expect(each(`select count(*) from t5 where "Source" like '%register%'`)?.overall).toBe(false);
    for (const q of [
      `select count(*), "Theme" from t5 group by "Theme"`,
      `select count(distinct "Raised by") from t5`,
      `select "Title" from t5 order by "Date" desc limit 5`,
      `select count(*) from t5 union select count(*) from t5`,
    ])
      expect(each(q)).toBeUndefined();
  });
});

describe('the cases behind a query that does not list them', () => {
  it('are asked for under its conditions alone', async () => {
    const { casesBehind } = await import('../src/tables/catalogue.ts');
    const by = (q: string) => casesBehind(q, 'No.');
    expect(by(`select "Desk", count(*) as n from t5 where "Kind" = 'request' group by "Desk" order by n desc`)).toBe(
      `select "No." from t5 where "Kind" = 'request'`,
    );
    expect(by(`select "Title" from t5 order by "Date" desc limit 5;`)).toBe('select "No." from t5');
    expect(by('select count(*) from t5;')).toBe('select "No." from t5');
    for (const q of [
      'select count(*) from t5 union select count(*) from t5',
      `select count(*) from (select distinct "Desk" from t5)`,
      'select count(*) from t5 a join t1 b on a."Source" = b."Title"',
    ])
      expect(by(q)).toBeUndefined();
  });
});

describe('the titles a question touches', () => {
  it('are those that share what few titles have', async () => {
    const { titlesTouched } = await import('../src/tables/catalogue.ts');
    const titles = ['가람시 휴가 훈령', '가람시 당직 훈령', '가람시 감사 훈령', 'Harbour rules'];
    expect(titlesTouched('당직훈령은 몇 호야?', titles)[0]).toBe('가람시 당직 훈령');
    expect(titlesTouched('harbour', titles)).toEqual(['Harbour rules']);
    expect(titlesTouched('xyz', titles)).toEqual([]);
  });
});
