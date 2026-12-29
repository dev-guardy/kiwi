/**
 * Pages published before the writer's notes were caught, stored again without them
 * (compile/tidy.ts). The rule is a pure function and always runs; the pass runs against a
 * database of its own (helpers/testdb.ts) and is skipped when no PostgreSQL answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startStubModel, startStubSearch } from './e2e/stubs.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const model = await startStubModel({ concepts: [] });
const search = await startStubSearch();
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|KIWI_SERVICE_TOKEN$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: model.url,
  LLM_MODEL: 'stub-model',
  OPENSEARCH_URL: search.url,
  LOG_LEVEL: 'error',
});

const { tidied, tidyRound, TIDY_VERSION } = await import('../src/compile/tidy.ts');
const { lineKey } = await import('../src/compile/human.ts');
const { words } = await import('../src/content/index.ts');

afterAll(async () => {
  await model.close();
  await search.close();
});

const TWICE = '거치대를 하루 넘게 쓴 사람은 정해진 요금을 관리실에 낸다[@seg_a].';
const NOTE = '(위키 정리: [@seg_a], [@seg_b]의 내용을 종합함)';

describe("a page's text without the writer's notes", () => {
  it('keeps the citations of a note and takes out a line about the sources', () => {
    const body = [
      `거치대는 40대가 설치되었다. ${NOTE}`,
      '',
      '## 읽은 방식',
      '',
      '원문의 S2, S3 조각은 표가 깨져 근거로 쓰지 않았다.',
      '',
      '## 요금',
      '',
      '요금은 분당 150원이다.[@seg_c]',
    ].join('\n');
    expect(tidied(body)).toBe(
      ['거치대는 40대가 설치되었다.[@seg_a][@seg_b]', '', '## 요금', '', '요금은 분당 150원이다.[@seg_c]'].join('\n'),
    );
  });

  it('gives back the same text when there is nothing to take out, and keeps the lines a person wrote', () => {
    const plain =
      '요금은 분당 150원이다.[@seg_c]\n\n## 출처 비교 (AI 정리)\n\n두 자료는 같은 값을 말한다.[@seg_a][@seg_b]';
    expect(tidied(plain)).toBe(plain);
    const theirs = `사람이 직접 남긴 문장이다. ${NOTE}`;
    expect(tidied(theirs, new Set([lineKey(theirs)]))).toBe(theirs);
  });
});

describe.skipIf(!db)('the pass over published pages', () => {
  let sql: typeof import('../src/db.ts').sql;
  let storeRevision: typeof import('../src/compile/write/publish.ts').storeRevision;

  const page = (topic: string, body: string, author: 'agent' | 'user', ifCurrent?: string | null) =>
    storeRevision({
      topic: { id: topic, kind: 'concept', name: topic },
      variant: { variant_key: 'aud_all@0', required_audiences: ['aud_all'], level: 0 },
      title: topic,
      summary: `${topic}의 요약이다.`,
      body,
      // What the writer records of itself (compile/write/publish.ts draftOf): the system's passes carry it on.
      meta: author === 'user' ? {} : { agent: { id: 'edp_general', name: '일반 편집' } },
      evidenceIds: ['seg_a', 'seg_b'],
      documentIds: ['d1'],
      inputHash: `hash-${topic}`,
      changeKind: author === 'user' ? 'edit' : 'create',
      note: '',
      author: author === 'user' ? { type: 'user', id: 'u1', name: '편집자' } : { type: 'agent', id: null, name: null },
      model: author === 'user' ? null : 'stub-model',
      stats: {},
      links: [],
      aliases: [],
      ...(ifCurrent !== undefined ? { ifCurrent } : {}),
    });

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ storeRevision } = await import('../src/compile/write/publish.ts'));
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into users (id, login, name, password_hash) values ('u1', 'editor', '편집자', '-')`;
    await sql`insert into collections (id, name, audience_id) values ('col1', '자료', 'aud_all')`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, current_version_id) values ('d1', 'col1', '거치대 안내', '거치대안내', 'aud_all', 'v1')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('v1', 'd1', 'col1', '거치대 안내.txt', 'txt', 100, 'x', 'k', 'linked', 1)`;
    for (const [n, id] of ['seg_a', 'seg_b', 'seg_c'].entries())
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${id}, 'd1', ${id}, 'article', ${`${n + 1}`}, ${`거치대 안내 ${n + 1}`}, 20, 'v1')`;
    await sql`update segments set text = '제3조(거치 요금) 거치대를 하루 넘게 쓰면 요금을 낸다. <개정 2024. 5. 7.>' where id = 'seg_c'`;
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
              values ('seg_d', 'd1', 'seg_d', 'article', '4', ${'제4조(연장) 다음 각 호와 같이 늘린다.\n1. 정회원 : 14일\n2. 단체 : 1개월'}, 20, 'v1')`;
    for (const t of ['t_agent', 't_person', 't_clean', 't_twice', 't_table', 't_stored'])
      await sql`insert into topics (id, kind, name, name_norm) values (${t}, 'concept', ${t}, ${t})`;
  });

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it("stores again, in the system's name, only the pages the agents wrote that carry a note, once per version", async () => {
    const agent = await page('t_agent', `거치대는 40대가 설치되었다. ${NOTE}`, 'agent');
    const first = await page('t_person', '처음 글이다.[@seg_a]', 'agent');
    await page('t_person', `사람이 고친 글이다. ${NOTE}`, 'user', first!.revisionId);
    await page('t_clean', '거치대는 40대가 설치되었다.[@seg_a]\n\n## 원문 그대로 보기\n\n{{원문:seg_b}}', 'agent');
    const said = '거치대를 하루 넘게 쓴 사람은 정해진 요금을 거치대 관리실에 낸다[@seg_c].';
    await page('t_twice', `## 요금\n\n${said}\n\n- ${said}\n\n## 원문 그대로 보기\n\n{{원문:seg_c}}`, 'agent');

    // As it stood before anything of the kind was put right.
    const table = await page('t_table', '회원마다 다르다[@seg_d].', 'agent');
    await sql`update revisions set body = ${'회원마다 다르다[@seg_d].\n\n| 회원 | 기간 |\n|---|---|'} where id = ${table!.revisionId}`;

    expect(await tidyRound()).toBe(3);
    const rows = await sql<
      {
        id: string;
        title: string;
        seq: number;
        body: string;
        change_kind: string;
        note: string;
        author_type: string;
        input_hash: string;
      }[]
    >`
      select a.id, a.title, r.seq, r.body, r.change_kind, r.note, r.author_type, r.input_hash
      from articles a join revisions r on r.id = a.current_revision_id order by a.title`;
    const by = Object.fromEntries(rows.map((r) => [r.title, r]));
    expect(by.t_agent).toMatchObject({
      seq: 2,
      body: '거치대는 40대가 설치되었다.[@seg_a][@seg_b]',
      change_kind: 'repair',
      author_type: 'system',
      input_hash: 'hash-t_agent',
    });
    expect(by.t_person).toMatchObject({ seq: 2, author_type: 'user', body: `사람이 고친 글이다. ${NOTE}` });
    expect(by.t_clean).toMatchObject({ seq: 1 });
    // A list made of the line above it, and an article shown whole under the line that says it.
    expect(by.t_twice).toMatchObject({ seq: 2, body: `## 요금\n\n${said}`, change_kind: 'repair' });
    const [cites] = await sql<{ n: number }[]>`
      select count(*)::int as n from citations where revision_id = (select current_revision_id from articles where id = ${agent!.articleId})`;
    expect(cites!.n).toBe(2);
    const [event] = await sql<{ data: { change_kind: string; author_type: string } }[]>`
      select data from events where subject_id = ${agent!.articleId} order by id desc limit 1`;
    expect(event!.data).toMatchObject({ change_kind: 'repair', author_type: 'system' });

    // The history names the agent on what it wrote, and no agent on the system's pass over it.
    const views = await import('../src/api/views.ts');
    const reader = {
      guest: false,
      userId: 'u1',
      isAdmin: true,
      audiences: ['aud_all'],
      clearance: 9,
      name: '편집자',
      login: 'editor',
    } as never;
    const history = (await views.articleHistory(reader, agent!.articleId))!;
    expect(history.revisions.map((r) => [r.seq, r.author_type, r.agent?.name ?? null])).toEqual([
      [2, 'system', null],
      [1, 'agent', '일반 편집'],
    ]);

    // A table that lost its rows has them again, in the words of the passage its line cites (compile/whole.ts); so has
    // any text an agent stores, and one a person saves is stored as they left it.
    expect(by.t_table).toMatchObject({ seq: 2, change_kind: 'repair', note: words.note.madeWhole });
    expect(by.t_table!.body).toContain('| 정회원 | 14일 [@seg_d] |\n| 단체 | 1개월 [@seg_d] |');
    const emptied = '요금표를 본다[@seg_d].\n\n| 회원 | 기간 |\n|---|---|';
    const again = await page('t_stored', emptied, 'agent');
    const bodyOf = async (id: string) =>
      (await sql<{ body: string }[]>`select body from revisions where id = ${id}`)[0]!.body;
    expect(await bodyOf(again!.revisionId)).toContain('| 단체 | 1개월 [@seg_d] |');
    const person = await page('t_stored', emptied, 'user', again!.revisionId);
    expect(await bodyOf(person!.revisionId)).toBe(emptied);

    // The same version of the rule does not go over every page twice: only over those published since.
    expect(await tidyRound()).toBe(0);
    const [state] = await sql<{ state: { version: number } }[]>`select state from job_state where name = 'tidy'`;
    expect(state!.state.version).toBe(TIDY_VERSION);
    await sql`update revisions set body = ${`## 보관\n\n${TWICE} ${TWICE}`}, created_at = now()
              where id = (select current_revision_id from articles where id = ${agent!.articleId})`;
    expect(await tidyRound()).toBe(1);
    const [now] = await sql<{ body: string }[]>`
      select r.body from articles a join revisions r on r.id = a.current_revision_id where a.id = ${agent!.articleId}`;
    expect(now!.body).toBe(`## 보관\n\n${TWICE}`);
  });
});
