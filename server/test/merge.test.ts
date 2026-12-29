/**
 * One thing under two names: the resolver finding a concept by the passages it rests on, two
 * concepts joined into one, the names a page may not answer to, and what a reader of the page
 * is given about the names and documents around it. Against a throwaway database; the model
 * is replaced by a stub that says what each test wants it to say.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
// No model and no search engine: nothing here may reach either.
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});

/** What the stub model decides, and what it was asked. */
const model = vi.hoisted(() => ({
  match: null as number | null,
  relation: undefined as string | undefined,
  same: false,
  asked: [] as string[],
}));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { user: string }) => {
      model.asked.push(o.user);
      // Pairs of pages across documents (compile/duplicates.ts): a line of its own, "Pair 1".
      const pairs = [...o.user.matchAll(/^\S+ (\d+)$/gm)].map((m) => Number(m[1]));
      if (pairs.length) return { pairs: pairs.map((pair) => ({ pair, things: true, items: model.same, way: true })) };
      const items = [...o.user.matchAll(/^\S+ (\d+): /gm)].map((m) => Number(m[1]));
      return {
        decisions: items.map((item) => ({
          item,
          ...(model.relation ? { relation: model.relation } : {}),
          match: model.match,
        })),
      };
    }),
  };
});

const everyone = {
  userId: '',
  login: '',
  name: '',
  isAdmin: false,
  clearance: 0,
  principals: ['all'],
  audiences: ['aud_all'],
  guest: true,
};
const personnel = {
  userId: 'u1',
  login: 'hr',
  name: 'HR',
  isAdmin: false,
  clearance: 0,
  principals: ['all', 'group:hr'],
  audiences: ['aud_all', 'aud_hr'],
};

describe.skipIf(!db)('one thing under two names', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let resolve: typeof import('../src/compile/resolve.ts');
  let views: typeof import('../src/api/views.ts');
  let write: typeof import('../src/compile/write/task.ts');

  const doc = async (id: string, audience = 'aud_all') => {
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${id}, ${audience === 'aud_all' ? 'col_all' : 'col_hr'}, ${`문서 ${id}`}, ${id}, ${audience})`;
  };
  const seg = async (id: string, documentId: string, text = `${id}의 조문이다.`) => {
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id}, ${documentId}, ${id}, 'article', ${id}, ${text}, 10, 'ver')`;
  };
  const concept = async (id: string, name: string, segments: Array<[string, string]>) => {
    await sql`insert into topics (id, kind, name, name_norm, dirty) values (${id}, 'concept', ${name}, ${name.replace(/\s+/g, '')}, false)`;
    await sql`insert into topic_names (topic_id, name, norm, document_id) values (${id}, ${name}, ${name.replace(/\s+/g, '')}, ${segments[0]![1]})`;
    for (const [segmentId, documentId] of segments)
      await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${id}, ${segmentId}, ${documentId})`;
  };
  /** A published page of a topic, readable by `audience`, with one revision. */
  const page = async (
    id: string,
    topicId: string,
    title: string,
    o: {
      audience?: string;
      summary?: string;
      body?: string;
      aliases?: string[];
      documents?: string[];
      names?: Array<[string, string]>;
    } = {},
  ) => {
    const aud = [o.audience ?? 'aud_all'];
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, title, title_norm, summary)
              values (${id}, ${topicId}, ${aud.join('+')}, ${aud}, ${title}, ${title.replace(/\s+/g, '')}, ${o.summary ?? `${title} 요약`})`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_document_ids, required_audiences, input_hash, change_kind, author)
              values (${`rev_${id}`}, ${id}, 1, ${title}, ${o.summary ?? `${title} 요약`}, ${o.body ?? '## 내용\n\n본문이다. 둘째 문장이다.'}, ${sql.json({ aliases: o.aliases ?? [] } as never)},
                      ${o.documents ?? []}, ${aud}, 'h', 'created', 'agent:1')`;
    await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${id}`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${id}, ${title}, ${title.replace(/\s+/g, '')}, 'title')`;
    for (const [name, kind] of o.names ?? [])
      await sql`insert into article_names (article_id, name, norm, kind) values (${id}, ${name}, ${name.replace(/\s+/g, '')}, ${kind})`;
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    resolve = await import('../src/compile/resolve.ts');
    views = await import('../src/api/views.ts');
    write = await import('../src/compile/write/task.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_hr', 'hr', 'Personnel', '{group:hr}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all'), ('col_hr', 'HR', 'aud_hr') on conflict do nothing`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });
  beforeEach(async () => {
    model.match = null;
    model.relation = undefined;
    model.same = false;
    model.asked = [];
    await sql`delete from tasks`;
    await sql`delete from links`;
    await sql`delete from articles`;
    await sql`delete from topics`;
    await sql`delete from documents`;
  });

  /** The duty example from the development corpus: two concepts made from one document's outline, sharing its passages. */
  /** As if the embedding model had been asked for these names before: nothing is asked of it while `work` is done. */
  const withVectors = async (vectors: Record<string, number[]>, work: () => Promise<void>) => {
    const { config } = await import('../src/config.ts');
    const { sha256 } = await import('../src/util/ids.ts');
    const before = { ...config.embedding };
    Object.assign(config.embedding, { baseUrl: 'http://127.0.0.1:1', model: 'names' });
    try {
      for (const [name, vector] of Object.entries(vectors))
        await sql`insert into embedding_cache ${sql({ hash: sha256(`names\n${name}`), model: 'names', vec: Buffer.from(new Float32Array(vector).buffer) })} on conflict do nothing`;
      await work();
    } finally {
      Object.assign(config.embedding, before);
    }
  };
  const inTwoScripts = {
    'Larkfield Mobility Co., Ltd.': [1, 0],
    라크필드모빌리티: [0.71, 0.704],
    '주차 금지구역': [0.5, -0.866],
  };
  const duty = async () => {
    for (const d of ['d1', 'd2', 'd3', 'd4']) await doc(d);
    for (const s of ['s1', 's2', 's3']) await seg(s, 'd1');
    await seg('s4', 'd2');
    await seg('s5', 'd3');
    await seg('s6', 'd4');
    await concept('t_duty', '당직', [
      ['s1', 'd1'],
      ['s2', 'd1'],
      ['s3', 'd1'],
      ['s5', 'd3'],
      ['s6', 'd4'],
    ]);
    await concept('t_dutywork', '당직근무', [
      ['s1', 'd1'],
      ['s2', 'd1'],
      ['s4', 'd2'],
    ]);
    await page('art_duty', 't_duty', '당직', { aliases: ['당직근무'], documents: ['d1', 'd3', 'd4'] });
    await page('art_dutywork', 't_dutywork', '당직근무', { documents: ['d1', 'd2'] });
    // Another page links to the second name. (A page never links to itself: see compile/links.ts.)
    await sql`insert into topics (id, kind, document_id, name, name_norm) values ('t_watch', 'section', 'd2', '경계', '경계')`;
    await page('art_watch', 't_watch', '문서 d2/경계', { documents: ['d2'] });
    await sql`insert into links (from_article_id, target_norm, target_text, to_topic_id) values ('art_watch', '당직근무', '당직근무', 't_dutywork')`;
  };

  describe('the resolver', () => {
    it('asks about a concept that rests on the same passages, however differently it is named', async () => {
      await duty();
      model.match = 1;
      const out = await resolve.resolveConcepts('d1', [
        { name: '당직 제도', aliases: [], summary: '근무시간 밖의 근무', segmentIds: ['s1', 's2', 's3'] },
      ]);
      expect(model.asked).toHaveLength(1);
      expect(model.asked[0]).toContain('당직');
      expect(out.created).toBe(0);
      const [named] = await sql<{ topic_id: string }[]>`select topic_id from topic_names where norm = '당직제도'`;
      expect(['t_duty', 't_dutywork']).toContain(named?.topic_id);
    });

    it('asks about a concept that may be the proposal under its name in another script', async () => {
      await doc('d1');
      await doc('d2');
      await seg('s1', 'd1', 'Larkfield Mobility Co., Ltd. runs the scooters.');
      await seg('s2', 'd2', '라크필드모빌리티는 킥보드를 운영한다.');
      await seg('s3', 'd2', '주차 금지구역을 정한다.');
      await concept('t_latin', 'Larkfield Mobility Co., Ltd.', [['s1', 'd1']]);
      model.match = 1;
      await withVectors(inTwoScripts, async () => {
        const out = await resolve.resolveConcepts('d2', [
          { name: '라크필드모빌리티', aliases: [], summary: '킥보드 운영사', segmentIds: ['s2'] },
          { name: '주차 금지구역', aliases: [], summary: '세우지 못하는 곳', segmentIds: ['s3'] },
        ]);
        expect(model.asked).toHaveLength(1);
        expect(model.asked[0]).toContain('Larkfield');
        expect(model.asked[0]).not.toContain('주차');
        expect(out.created).toBe(1);
        const names = await sql<
          { name: string }[]
        >`select name from topic_names where topic_id = 't_latin' order by name`;
        expect(names.map((n) => n.name)).toEqual(['Larkfield Mobility Co., Ltd.', '라크필드모빌리티']);
      });
    });

    it('asks about a concept whose name the proposal shortens, though the two share hardly a letter in a row', async () => {
      await doc('d1');
      await doc('d2');
      await seg('s1', 'd1');
      await seg('s2', 'd2');
      await concept('t_ftc', '공정거래위원회', [['s1', 'd1']]);
      model.match = 1;
      const out = await resolve.resolveConcepts('d2', [
        { name: '공정위', aliases: [], summary: '거래 질서를 감독하는 위원회', segmentIds: ['s2'] },
      ]);
      expect(model.asked).toHaveLength(1);
      expect(model.asked[0]).toContain('공정거래위원회');
      expect(out.created).toBe(0);
      const [named] = await sql<{ topic_id: string }[]>`select topic_id from topic_names where norm = '공정위'`;
      expect(named?.topic_id).toBe('t_ftc');
    });

    it('takes a name kept in some of its syllables or its initials for a possible shortening of another', () => {
      expect(resolve.mayShorten('공정위', '공정거래위원회')).toBe(true);
      expect(resolve.mayShorten('국정원', '국가정보원')).toBe(true);
      expect(resolve.mayShorten('CISA', 'Cybersecurity and Infrastructure Security Agency')).toBe(true);
      expect(resolve.mayShorten('DoD', 'Department of Defense')).toBe(true);
      // Not the longer of the two, not a part of the name, not one that begins otherwise, nor two letters.
      expect(resolve.mayShorten('공정거래위원회', '공정위')).toBe(false);
      expect(resolve.mayShorten('공정거래', '공정거래위원회')).toBe(false);
      expect(resolve.mayShorten('정보원', '국가정보원')).toBe(false);
      expect(resolve.mayShorten('공위', '공정거래위원회')).toBe(false);
      expect(resolve.mayShorten('NSA', 'Department of Defense')).toBe(false);
      expect(
        resolve.shortenedPairs([
          { id: 'b', name: '국가정보원' },
          { id: 'a', name: '국정원' },
          { id: 'c', name: '교통부' },
        ]),
      ).toEqual([['a', 'b']]);
    });

    it('does not ask about a concept that shares one passage of several', async () => {
      await duty();
      await seg('s7', 'd1');
      await seg('s8', 'd1');
      model.match = 1;
      const out = await resolve.resolveConcepts('d1', [
        { name: '비상소집', aliases: [], summary: '', segmentIds: ['s1', 's7', 's8'] },
      ]);
      expect(model.asked).toHaveLength(0);
      expect(out.created).toBe(1);
    });

    it('makes no concept of a document’s own title: the document’s overview is the page under that name', async () => {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('d_rule', 'col_all', '주차 관리 규정', '주차관리규정', 'aud_all')`;
      await seg('r1', 'd_rule');
      await seg('r2', 'd_rule');
      const out = await resolve.resolveConcepts('d_rule', [
        { name: '주차 관리 규정', aliases: [], summary: '주차를 정하는 규정', segmentIds: ['r1', 'r2'] },
      ]);
      expect(model.asked).toHaveLength(0);
      expect(out.created).toBe(0);
      expect(await sql`select 1 from topics where kind = 'concept'`).toHaveLength(0);
    });

    it('asks whether a name another source is titled stands for that source, and makes a page only if not', async () => {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('d_rule', 'col_all', '주차 관리 규정', '주차관리규정', 'aud_all')`;
      await doc('d_news');
      await seg('n1', 'd_news', '「주차 관리 규정」이 시행되었다.');
      const proposal = () => [
        { name: '주차 관리 규정', aliases: [], summary: '시가 정한 주차 규정', segmentIds: ['n1'] },
      ];
      model.match = 1;
      expect((await resolve.resolveConcepts('d_news', proposal())).created).toBe(0);
      expect(model.asked[0]).toContain('주차 관리 규정');
      expect(await sql`select 1 from topics where kind = 'concept'`).toHaveLength(0);
      // Answered "something else of that name", it is a concept of its own.
      model.match = null;
      expect((await resolve.resolveConcepts('d_news', proposal())).created).toBe(1);
    });

    it('folds a concept made before a source of its name came in into that source’s overview, when the model says it is that source', async () => {
      await doc('d_news');
      await seg('n1', 'd_news', '「주차 관리 규정」이 시행되었다.');
      await concept('t_rule', '주차 관리 규정', [['n1', 'd_news']]);
      await page('art_rule', 't_rule', '주차 관리 규정', { documents: ['d_news'] });
      await sql`insert into topics (id, kind, document_id, name, name_norm) values ('t_other', 'section', 'd_news', '소식', '소식')`;
      await page('art_other', 't_other', '문서 d_news/소식', { documents: ['d_news'] });
      await sql`insert into links (from_article_id, target_norm, target_text, to_topic_id) values ('art_other', '주차관리규정', '주차 관리 규정', 't_rule')`;
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('d_rule', 'col_all', '주차 관리 규정', '주차관리규정', 'aud_all')`;
      await sql`insert into topics (id, kind, document_id, name, name_norm) values ('t_rule_doc', 'doc', 'd_rule', '주차 관리 규정', '주차관리규정')`;

      // Called something else of that name, it stays.
      expect(await resolve.namedAfterSource('d_rule')).toEqual([]);
      expect(model.asked[0]).toContain('주차 관리 규정');
      const [kept] = await sql<{ status: string }[]>`select status from topics where id = 't_rule'`;
      expect(kept?.status).toBe('active');

      model.match = 1;
      expect(await resolve.namedAfterSource('d_rule')).toEqual(['t_rule']);
      const [t] = await sql<
        { status: string; merged_into: string }[]
      >`select status, merged_into from topics where id = 't_rule'`;
      expect(t).toEqual({ status: 'merged', merged_into: 't_rule_doc' });
      const [a] = await sql<{ status: string }[]>`select status from articles where id = 'art_rule'`;
      expect(a?.status).toBe('retired');
      // Its passages stay with their own document; the overview reads its source alone.
      expect(await sql`select 1 from topic_evidence where topic_id in ('t_rule', 't_rule_doc')`).toHaveLength(0);
      const [l] = await sql<
        { to_topic_id: string | null }[]
      >`select to_topic_id from links where from_article_id = 'art_other'`;
      expect(l?.to_topic_id).not.toBe('t_rule');
      // Nothing left under that name to ask about.
      model.asked = [];
      expect(await resolve.namedAfterSource('d_rule')).toEqual([]);
      expect(model.asked).toHaveLength(0);
    });

    it('takes a passage share of at least two and at least half', () => {
      expect(resolve.restsOnSame(1, 1)).toBe(false);
      expect(resolve.restsOnSame(2, 4)).toBe(true);
      expect(resolve.restsOnSame(2, 5)).toBe(false);
      expect(resolve.restsOnSame(3, 3)).toBe(true);
    });
  });

  describe('a source titled in letters its readers do not read', () => {
    /** A source printed "明石海峡大橋", which its profile says is the "Akashi Kaikyo Bridge". */
    const bridge = async () => {
      await doc('d1');
      await sql`insert into document_versions (id, document_id, collection_id, sha256, filename, format, bytes, storage_key, title, status) values ('v1', 'd1', 'col_all', 'x', 'bridge.html', 'html', 1, 'k', '明石海峡大橋', 'linked')`;
      await sql`insert into document_profiles (version_id, profile, input_hash, prompt_version) values ('v1', ${sql.json({ kinds: [], title_gloss: { value: 'Akashi Kaikyo Bridge', segments: [], confidence: 1 } } as never)}, 'h', '1')`;
      await sql`update documents set current_version_id = 'v1', title = 'Akashi Kaikyo Bridge (明石海峡大橋)', title_norm = 'akashikaikyobridge(明石海峡大橋)' where id = 'd1'`;
      await sql`insert into topics (id, kind, document_id, name, name_norm) values ('t_doc', 'doc', 'd1', 'Akashi Kaikyo Bridge (明石海峡大橋)', 'akashikaikyobridge(明石海峡大橋)')`;
    };

    it('is asked about under either of its names, however its accents are spelled', async () => {
      await bridge();
      await doc('d2');
      await seg('s2', 'd2', 'The Akashi Kaikyō Bridge opened in 1998.');
      model.match = 1;
      const out = await resolve.resolveConcepts('d2', [
        { name: 'Akashi Kaikyō Bridge', aliases: [], summary: 'A bridge in Japan', segmentIds: ['s2'] },
        { name: '明石海峡大橋', aliases: [], summary: 'A bridge in Japan', segmentIds: ['s2'] },
      ]);
      expect(model.asked).toHaveLength(1);
      expect(out.created).toBe(0);
    });

    it('takes in the concept made of it before it came', async () => {
      await bridge();
      await doc('d2');
      await seg('s2', 'd2', 'The Akashi Kaikyō Bridge opened in 1998.');
      await concept('t_bridge', 'Akashi Kaikyō Bridge', [['s2', 'd2']]);
      await sql`update topics set name_norm = 'akashikaikyōbridge' where id = 't_bridge'`;
      model.match = 1;
      expect(await resolve.namedAfterSource('d1')).toEqual(['t_bridge']);
    });
  });

  describe('taking a source out', () => {
    it('leaves nothing of what only it named, and keeps a concept other sources tell of under a name they use', async () => {
      const { removeDocument } = await import('../src/ingest/remove.ts');
      await doc('d1');
      await doc('d2');
      await seg('s1', 'd1', 'The deposit is 2,500.');
      await seg('s2', 'd1', 'The lamp post is replaced.');
      await seg('s3', 'd2', 'A street light is out.');
      await concept('t_deposit', 'Deposit', [['s1', 'd1']]);
      await concept('t_lamp', 'Lamp post', [
        ['s2', 'd1'],
        ['s3', 'd2'],
      ]);
      await sql`update topics set descriptor = 'Said of the removed source.' where id in ('t_deposit', 't_lamp')`;
      await sql`insert into topic_names (topic_id, name, norm, document_id) values ('t_lamp', 'Street light', 'streetlight', 'd2')`;
      // One a person left instructions on stays, whatever it rests on.
      await concept('t_kept', 'Yard gate', [['s1', 'd1']]);
      await sql`insert into pins (id, topic_id, kind, body, author) values ('p1', 't_kept', 'instruction', 'Say which gate.', 'u')`;
      await sql`insert into tasks (kind, key, status, result) values ('write', 't_lamp', 'done', ${sql.json({ variants: [{ claims: { dropped: 1, held_lines: [{ why: 'unquoted', line: 'The lamp post is replaced.' }] } }] } as never)})`;
      await removeDocument('d1', 'test');
      const left = await sql<{ id: string; name: string; descriptor: string }[]>`
        select id, name, descriptor from topics where kind = 'concept' order by id`;
      expect(left).toEqual([
        { id: 't_kept', name: 'Yard gate', descriptor: '' },
        { id: 't_lamp', name: 'Street light', descriptor: '' },
      ]);
      const [task] = await sql<
        { result: unknown }[]
      >`select result from tasks where key = 't_lamp' and status = 'done'`;
      expect(task?.result).toEqual({ variants: [{ claims: { dropped: 1 } }] });
    });
  });

  describe('joining two concepts', () => {
    it('moves passages, names and links, withdraws the page and queues the other', async () => {
      await duty();
      expect(await resolve.mergeConcepts('t_dutywork', 't_duty')).toBe(true);
      const evidence = await sql<
        { segment_id: string }[]
      >`select segment_id from topic_evidence where topic_id = 't_duty' order by 1`;
      expect(evidence.map((e) => e.segment_id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
      expect(await sql`select 1 from topic_evidence where topic_id = 't_dutywork'`).toHaveLength(0);
      expect(
        (await sql<{ norm: string }[]>`select norm from topic_names where topic_id = 't_duty' order by 1`).map(
          (n) => n.norm,
        ),
      ).toEqual(['당직', '당직근무']);
      const [from] = await sql<
        { status: string; merged_into: string }[]
      >`select status, merged_into from topics where id = 't_dutywork'`;
      expect(from).toEqual({ status: 'merged', merged_into: 't_duty' });
      const [gone] = await sql<{ status: string }[]>`select status from articles where id = 'art_dutywork'`;
      expect(gone!.status).toBe('retired');
      // The page's history stays.
      expect(await sql`select 1 from revisions where article_id = 'art_dutywork'`).toHaveLength(1);
      const [link] = await sql<{ to_topic_id: string }[]>`select to_topic_id from links where target_norm = '당직근무'`;
      expect(link!.to_topic_id).toBe('t_duty');
      const [into] = await sql<
        { dirty: boolean; reasons: Array<{ type: string; name?: string }> }[]
      >`select dirty, dirty_reasons as reasons from topics where id = 't_duty'`;
      expect(into!.dirty).toBe(true);
      expect(into!.reasons).toContainEqual({ type: 'merged', name: '당직근무' });
      expect(await sql`select 1 from tasks where kind = 'write' and key = 't_duty' and status = 'queued'`).toHaveLength(
        1,
      );
    });

    it('gives the names of a withdrawn page only to pages whose readers could read it', async () => {
      await duty();
      await doc('d9', 'aud_hr');
      await page('art_duty_hr', 't_duty', '당직', { audience: 'aud_hr', documents: ['d1', 'd9'] });
      await page('art_dutywork_hr', 't_dutywork', '인사 당직근무', {
        audience: 'aud_hr',
        documents: ['d9'],
        names: [['인사 비밀 근무', 'alias']],
      });
      expect(await resolve.mergeConcepts('t_dutywork', 't_duty')).toBe(true);
      const names = async (id: string) =>
        (
          await sql<
            { name: string }[]
          >`select name from article_names where article_id = ${id} and kind = 'alias' order by name`
        ).map((n) => n.name);
      // The open page answers to the open page's name only; a restricted name would tell everyone that its source exists.
      expect(await names('art_duty')).toEqual(['당직근무']);
      expect(await names('art_duty_hr')).toEqual(['당직근무', '인사 당직근무', '인사 비밀 근무']);
    });

    it('does nothing the second time, and nothing to a concept with itself', async () => {
      await duty();
      expect(await resolve.mergeConcepts('t_dutywork', 't_duty')).toBe(true);
      const before = await sql`select topic_id, segment_id from topic_evidence order by 1, 2`;
      expect(await resolve.mergeConcepts('t_dutywork', 't_duty')).toBe(false);
      expect(await resolve.mergeConcepts('t_duty', 't_duty')).toBe(false);
      expect(await sql`select topic_id, segment_id from topic_evidence order by 1, 2`).toEqual(before);
    });

    it('sends the old address to the page it went into, along a chain of merges', async () => {
      await duty();
      await doc('d5');
      await seg('s9', 'd5');
      await concept('t_night', '숙직', [['s9', 'd5']]);
      await page('art_night', 't_night', '숙직', { documents: ['d5'] });
      await resolve.mergeConcepts('t_night', 't_dutywork');
      await resolve.mergeConcepts('t_dutywork', 't_duty');
      expect(await views.successorOf(everyone, 't_night')).toBe('art_duty');
      const a = await views.loadArticle(everyone, 'art_night');
      expect(a?.id).toBe('art_duty');
      expect(a?.moved_from).toBe('art_night');
      expect((await views.loadArticle(everyone, 'art_duty'))?.moved_from).toBeNull();
      // Nobody is sent to a page they may not open.
      await sql`update articles set required_audiences = '{aud_hr}', variant_key = 'aud_hr' where id = 'art_duty'`;
      expect(await views.loadArticle(everyone, 'art_night')).toBeUndefined();
    });

    it('finds the pair and joins the one fewer documents speak of into the other', async () => {
      await duty();
      model.match = 1;
      const twins = await resolve.findTwins(true);
      expect(twins).toHaveLength(1);
      expect(twins[0]).toMatchObject({ shared: 2, same: true });
      const [t] = await sql<
        { status: string; merged_into: string | null }[]
      >`select status, merged_into from topics where id = 't_dutywork'`;
      expect(t).toEqual({ status: 'merged', merged_into: 't_duty' });
    });

    it('finds a pair one of which is a shortening of the other, resting on no passage in common', async () => {
      await doc('d1');
      await doc('d2');
      await seg('s1', 'd1', '이 문서의 부칙이다.');
      await seg('s0', 'd1', '공정거래위원회는 거래 질서를 감독한다.');
      await seg('s2', 'd2');
      await seg('s3', 'd2');
      await concept('t_ftc', '공정거래위원회', [
        ['s1', 'd1'],
        ['s0', 'd1'],
      ]);
      await concept('t_ftc_short', '공정위', [
        ['s2', 'd2'],
        ['s3', 'd2'],
      ]);
      model.match = 1;
      const twins = await resolve.findTwins(true);
      expect(twins).toHaveLength(1);
      expect(twins[0]).toMatchObject({ shared: 0, same: true });
      // Each is shown where a passage names it, not by the first passage it rests on.
      expect(model.asked[0]).toContain('공정거래위원회는 거래 질서를 감독한다.');
      expect(model.asked[0]).not.toContain('부칙');
      // The one fewer documents speak of goes into the other; level, the first of the pair stays.
      const merged = await sql<{ id: string }[]>`select id from topics where status = 'merged'`;
      expect(merged).toHaveLength(1);
    });

    it('asks about a name and what may be the same name in another script, and keeps the one in the language of the wiki', async () => {
      await doc('d1');
      await doc('d2');
      await doc('d3');
      await seg('s1', 'd1', 'Larkfield Mobility Co., Ltd. runs the scooters.');
      await seg('s2', 'd2', 'Larkfield Mobility Co., Ltd. was founded in the spring.');
      await seg('s3', 'd3', '라크필드모빌리티는 킥보드를 운영한다.');
      await seg('s4', 'd3', '주차 금지구역을 정한다.');
      await concept('t_latin', 'Larkfield Mobility Co., Ltd.', [
        ['s1', 'd1'],
        ['s2', 'd2'],
      ]);
      await concept('t_hangul', '라크필드모빌리티', [['s3', 'd3']]);
      await concept('t_other', '주차 금지구역', [['s4', 'd3']]);
      model.match = 1;
      await withVectors(inTwoScripts, async () => {
        const twins = await resolve.findTwins(true);
        expect(twins.map((t) => [t.a.id, t.b.id].sort())).toEqual([['t_hangul', 't_latin']]);
        expect(model.asked.join()).not.toContain('주차 금지구역을');
        // Two documents speak of the other, but this wiki is written in Korean.
        expect(await sql`select id, merged_into from topics where status = 'merged'`).toEqual([
          { id: 't_latin', merged_into: 't_hangul' },
        ]);
      });
    });

    it('finds a pair by any of their names, not by their titles alone', async () => {
      await doc('d1');
      await doc('d2');
      await seg('s1', 'd1');
      await seg('s2', 'd2');
      await concept('t_full', '공동작업망', [['s1', 'd1']]);
      await sql`insert into topic_names (topic_id, name, norm, document_id) values ('t_full', 'JWN2', 'jwn2', 'd1')`;
      await concept('t_short', 'JWN2 개념', [['s2', 'd2']]);
      model.match = 1;
      const twins = await resolve.findTwins(false);
      expect(twins.map((t) => [t.a.id, t.b.id].sort())).toEqual([['t_full', 't_short']]);
    });

    it('joins nothing the model names a part of the other, whatever it gives as the match', async () => {
      await duty();
      model.match = 1;
      model.relation = 'part';
      const twins = await resolve.findTwins(true);
      expect(twins.every((x) => !x.same)).toBe(true);
      expect(await sql`select 1 from topics where status = 'merged'`).toHaveLength(0);
      model.relation = 'same';
      expect((await resolve.findTwins(true)).every((x) => x.same)).toBe(true);
    });

    it('joins nothing the model calls different', async () => {
      await duty();
      model.match = null;
      const twins = await resolve.findTwins(true);
      expect(twins.every((x) => !x.same)).toBe(true);
      expect(await sql`select 1 from topics where status = 'merged'`).toHaveLength(0);
    });
  });

  describe('names a page may not answer to', () => {
    it('drops a name that is the title of another page every reader of this one can open', async () => {
      await duty();
      await doc('h1', 'aud_hr');
      await seg('h1s', 'h1');
      await concept('t_hr', '인사기록', [['h1s', 'h1']]);
      await page('art_hr', 't_hr', '인사기록', { audience: 'aud_hr', documents: ['h1'] });
      const forAll = { required_audiences: ['aud_all'], level: 0 };
      expect(await write.namesNotTaken(['당직근무', '당직 근무자', '인사기록'], 't_duty', forAll)).toEqual([
        '당직 근무자',
        '인사기록',
      ]);
      // To readers who can open the personnel page as well, its title is taken.
      expect(
        await write.namesNotTaken(['인사기록'], 't_duty', { required_audiences: ['aud_all', 'aud_hr'], level: 0 }),
      ).toEqual([]);
      // A withdrawn page takes no name, nor does the page's own topic (its title is dropped where the page is built).
      await sql`update articles set status = 'retired' where id = 'art_dutywork'`;
      expect(await write.namesNotTaken(['당직근무', '당직'], 't_duty', forAll)).toEqual(['당직근무', '당직']);
    });
  });

  describe('what a reader of the page is given', () => {
    it('shows another page’s title as a way there, not as another name of this one', async () => {
      await duty();
      await sql`insert into article_names (article_id, name, norm, kind) values ('art_duty', '당직제', '당직제', 'alias')`;
      const a = await views.loadArticle(everyone, 'art_duty');
      expect(a?.aliases).toEqual(['당직제']);
      expect(a?.see_also).toEqual([
        { id: 'art_dutywork', title: '당직근무', short_title: '당직근무', kind: 'concept' },
      ]);
      expect(a?.links.당직근무).toMatchObject({ id: 'art_dutywork' });
    });

    it('keeps the name as this page’s for a reader who cannot open the other page', async () => {
      await duty();
      await sql`update articles set required_audiences = '{aud_hr}', variant_key = 'aud_hr' where id = 'art_dutywork'`;
      const a = await views.loadArticle(everyone, 'art_duty');
      expect(a?.aliases).toEqual(['당직근무']);
      expect(a?.see_also).toEqual([]);
      expect((await views.loadArticle(personnel, 'art_duty'))?.see_also.map((x) => x.id)).toEqual(['art_dutywork']);
    });

    it('does not show a concept the page covers as another name of it', async () => {
      await duty();
      // Pointed here because its passages fall in this page most (compile/write/publish.ts, syncConceptNames).
      await sql`insert into article_names (article_id, name, norm, kind) values ('art_duty', '당직표', '당직표', 'concept')`;
      const a = await views.loadArticle(everyone, 'art_duty');
      expect(a?.aliases).toEqual([]);
      expect(a?.see_also.map((x) => x.id)).toEqual(['art_dutywork']);
    });

    it('lists the documents that speak of a concept and the page was not written from', async () => {
      await duty();
      const a = await views.loadArticle(everyone, 'art_duty');
      // Written from d1, d3, d4; it rests on no passage of d2, which only 당직근무 rests on.
      expect(a?.other_mentions).toEqual({ documents: [], total: 0 });
      await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t_duty', 's4', 'd2')`;
      const b = await views.loadArticle(everyone, 'art_duty');
      expect(b?.other_mentions?.documents.map((d) => d.id)).toEqual(['d2']);
      expect(b?.other_mentions?.total).toBe(1);
    });

    it('names the overview of the document a page belongs to', async () => {
      await doc('dx');
      await sql`insert into topics (id, kind, document_id, name, name_norm) values ('t_doc', 'doc', 'dx', '문서 dx', '문서dx'), ('t_sec', 'section', 'dx', '임무', '임무')`;
      await page('art_doc', 't_doc', '문서 dx', { summary: '이 문서는 당직을 정한다.' });
      await page('art_sec', 't_sec', '문서 dx/임무');
      const a = await views.loadArticle(everyone, 'art_sec');
      expect(a?.overview).toEqual({
        id: 'art_doc',
        title: '문서 dx',
        kind: 'doc',
        summary: '이 문서는 당직을 정한다.',
      });
      expect((await views.loadArticle(everyone, 'art_doc'))?.overview).toBeNull();
      expect(a?.other_mentions).toBeNull();
    });
  });
  it('joins a page across documents made twice, keeping the one readers have and setting the waiting draft aside', async () => {
    const duplicates = await import('../src/compile/duplicates.ts');
    for (const d of ['d1', 'd2', 'd3', 'd4', 'd5']) await doc(d);
    for (const [s, d] of [
      ['s1', 'd1'],
      ['s2', 'd2'],
      ['s3', 'd3'],
      ['s4', 'd4'],
      ['s5', 'd5'],
    ] as const)
      await seg(s, d);
    const across = async (id: string, name: string, kind: string, segments: Array<[string, string]>) => {
      await sql`insert into topics (id, kind, name, name_norm, descriptor, page_kind, dirty) values (${id}, 'synthesis', ${name}, ${name.replace(/\s+/g, '')}, ${`${name}: what it covers`}, ${kind}, false)`;
      for (const [segmentId, documentId] of segments)
        await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${id}, ${segmentId}, ${documentId}, 'editorial')`;
    };
    // Readers have the first. The second repeats it under other words and only waits as a draft.
    await across('t_one', 'Vendor quotes compared', 'comparison', [
      ['s1', 'd1'],
      ['s2', 'd2'],
      ['s3', 'd3'],
    ]);
    await page('a_one', 't_one', 'Vendor quotes compared');
    await across('t_two', 'Quotes of the vendors side by side', 'comparison', [
      ['s1', 'd1'],
      ['s2', 'd2'],
      ['s4', 'd4'],
    ]);
    await sql`insert into proposals (id, topic_id, variant_key, title, body, required_audiences, change_kind, input_hash, fingerprint)
              values ('prp_two', 't_two', 'aud_all', 'Quotes of the vendors side by side', 'A draft.', '{aud_all}', 'created', 'h', 'f')`;
    // A third shares one document with them and is named unlike either: never asked about.
    await across('t_far', 'Delivery schedule history', 'change_history', [
      ['s1', 'd1'],
      ['s5', 'd5'],
    ]);

    // A page following the same quotes through time rests on the same documents and shows them another way: not asked about.
    await across('t_time', 'Vendor quotes over time', 'outlook_over_time', [
      ['s1', 'd1'],
      ['s2', 'd2'],
      ['s3', 'd3'],
    ]);
    expect(duplicates.wayOf('comparison')).toBe(duplicates.wayOf('findings_across_studies'));
    expect(duplicates.wayOf('comparison')).not.toBe(duplicates.wayOf('outlook_over_time'));
    expect(duplicates.wayOf('explainer')).toBe('explainer');

    expect(duplicates.restOnSameDocuments(2, 3)).toBe(true);
    expect(duplicates.restOnSameDocuments(1, 2)).toBe(false);
    expect(duplicates.restOnSameDocuments(2, 6)).toBe(false);

    // The model unsure: asked, and nothing found the same.
    const apart = await duplicates.findSamePages();
    expect(apart.map((p) => [p.a.id, p.b.id, p.shared, p.same])).toEqual([['t_one', 't_two', 2, false]]);
    expect(model.asked.at(-1)).toContain('Vendor quotes compared');
    expect(model.asked.at(-1)).not.toContain('Delivery schedule history');
    // A pair decided before is not put to it again.
    expect(await duplicates.findSamePages({ skip: () => true })).toEqual([]);

    model.same = true;
    const [found] = await duplicates.findSamePages();
    expect(found).toMatchObject({ same: true, a: { published: true, documents: 3 }, b: { published: false } });
    const [into, from] = duplicates.keeps(found!.b, found!.a);
    expect([into.id, from.id]).toEqual(['t_one', 't_two']);
    // Neither published: the one more documents speak of, then the older.
    const at = new Date('2026-01-01');
    const bare = (id: string, documents: number, created_at = at) => ({
      id,
      name: id,
      documents,
      published: false,
      created_at,
    });
    expect(duplicates.keeps(bare('x', 2), bare('y', 4))[0].id).toBe('y');
    expect(duplicates.keeps(bare('x', 3, new Date('2026-02-01')), bare('y', 3))[0].id).toBe('y');

    // A concept is not joined as a page of the editors' own, nor the other way round.
    expect(await resolve.mergeConcepts('t_two', 't_one')).toBe(false);
    expect(await resolve.mergePages('t_two', 't_one', 'synthesis')).toBe(true);
    expect(await sql`select status, merged_into from topics where id = 't_two'`).toEqual([
      { status: 'merged', merged_into: 't_one' },
    ]);
    expect(
      (
        await sql<{ segment_id: string }[]>`select segment_id from topic_evidence where topic_id = 't_one' order by 1`
      ).map((r) => r.segment_id),
    ).toEqual(['s1', 's2', 's3', 's4']);
    expect(await sql`select status, decision_note from proposals where id = 'prp_two'`).toEqual([
      { status: 'superseded', decision_note: 'policy:merged' },
    ]);
    const [kept] = await sql<{ dirty: boolean; dirty_reasons: Array<{ type: string }> }[]>`
      select dirty, dirty_reasons from topics where id = 't_one'`;
    expect(kept!.dirty).toBe(true);
    expect(kept!.dirty_reasons.map((r) => r.type)).toContain('merged');
    expect(await duplicates.findSamePages()).toEqual([]);
  });
});
