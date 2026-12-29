/**
 * Sources connected by what they say of one another (search/linked.ts), and a place in one asked for by its number
 * (search/clause.ts, search/place-found.ts), against a database of its own: an act, its decree and a directive read the
 * way the worker reads them. Every rule here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-linked-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'error',
});

const ACT = [
  '열람실법',
  '제1조(목적) 이 법은 열람실의 자리를 고르게 쓰는 데 필요한 사항을 정함을 목적으로 한다.',
  '제2조(자리의 배정) 자리는 온 차례대로 배정하며, 그 시간은 대통령령으로 정한다.',
  '제3조(이용의 정지) 제2조를 두 번 어긴 사람은 이용을 정지할 수 있다.',
  '제4조 삭제 <2011. 5. 24.>',
  '제5조(이의신청) 이용이 정지된 사람은 「공공시설 이용법」 제18조에 따라 이의를 신청할 수 있다.',
].join('\n');
const DECREE = [
  '열람실법 시행령',
  '제1조(목적) 이 영은 「열람실법」에서 위임된 사항을 정함을 목적으로 한다.',
  '제2조(배정 시간) 법 제2조에 따른 배정 시간은 네 시간으로 하고, 빈자리가 있으면 두 시간을 늘린다.',
  '제3조(정지 기간) 법 제3조에 따른 정지 기간은 별표 1과 같다.',
].join('\n');
const DIRECTIVE = [
  '가람시 도서관 자리 배정 훈령',
  '제1조(목적) 이 훈령은 열람실법 시행령 제2조에 따라 자리를 배정하는 데 필요한 사항을 정한다.',
  '제2조(예약) 자리는 하루 전부터 예약할 수 있으며, 예약하고 오지 않은 사람은 열람실법 제3조를 적용한다.',
  '제3조(적용 제외) 예약한 자리에는 「공공시설 이용법」 제18조를 적용하지 않는다.',
].join('\n');

describe.skipIf(!db)('sources that name one another', () => {
  let sql: typeof import('../src/db.ts').sql;
  let clause: typeof import('../src/search/clause.ts');
  let linked: typeof import('../src/search/linked.ts');
  let found: typeof import('../src/search/place-found.ts');
  const ids = new Map<string, string>();
  const viewer = {
    userId: 'usr_reader',
    login: 'reader',
    name: 'Reader',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
  };
  const nobody = { ...viewer, principals: [], audiences: [] };
  const add = async (name: string, text: string, format = 'txt') => {
    const [col] = await sql<{ id: string }[]>`select id from collections limit 1`;
    const { registerUpload } = await import('../src/ingest/upload.ts');
    const r = await registerUpload({
      collectionId: col!.id,
      filename: `${name}.${format}`,
      data: new TextEncoder().encode(text),
    });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: r.versionId }, { id: '1' });
    const { documentId } = (await (
      await import('../src/ingest/link-task.ts')
    ).linkTask({
      versionId: r.versionId,
    })) as { documentId: string };
    ids.set(name, documentId);
    await linked.connectDocument(documentId);
  };
  const at = async (name: string, key: string) =>
    (
      await sql<{ id: string }[]>`
        select vs.segment_id as id from version_segments vs join documents d on d.current_version_id = vs.version_id
        where d.id = ${ids.get(name)!} and vs.key = ${key}`
    )[0]!.id;
  const links = async (name: string, key: string) => {
    const id = await at(name, key);
    return (await linked.linksOf(viewer, [id])).get(id);
  };
  const asked = async (q: string, who = viewer) =>
    (await clause.placesAsked(q, who)).map((p) => [p.source, p.place, p.segments.length > 0]);

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    [clause, linked, found] = await Promise.all([
      import('../src/search/clause.ts'),
      import('../src/search/linked.ts'),
      import('../src/search/place-found.ts'),
    ]);
    // The directive first: what it names comes in after it.
    await add('directive', DIRECTIVE);
    await add('decree', DECREE);
    await add('act', ACT);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('are connected both ways, whichever came in first', async () => {
    const act = await links('act', '제2조');
    expect(act!.from.map((l) => [l.title, l.label])).toEqual([
      ['열람실법 시행령', '제2조(배정 시간)'],
      ['열람실법', '제3조(이용의 정지)'],
    ]);
    const directive = await links('directive', '제2조');
    expect(directive!.to.map((l) => [l.title, l.label, l.said])).toEqual([
      ['열람실법', '제3조(이용의 정지)', '열람실법 제3조'],
    ]);
  });

  it('say which places they name that the wiki does not hold', async () => {
    expect((await links('act', '제5조'))!.elsewhere).toEqual(['공공시설 이용법 제18조']);
  });

  it('are connected for those who may read them only', async () => {
    const id = await at('act', '제2조');
    expect((await linked.linksOf(nobody, [id])).size).toBe(0);
    // To them it is a source the wiki does not hold: unknown and unreadable look the same.
    expect((await found.placesFound(nobody, '열람실법 2조'))[0]).toMatchObject({
      missing: 'source',
      passages: [],
      citing: [],
    });
  });

  it('are read again when the grammar they were read by is an older one', async () => {
    await sql`update document_refs_read set rule = 0 where document_id = ${ids.get('act')!}`;
    await sql`delete from passage_refs where document_id = ${ids.get('act')!}`;
    expect(await linked.connectStale()).toBe(1);
    expect(await linked.connectStale()).toBe(0);
    expect((await links('act', '제5조'))!.elsewhere).toHaveLength(1);
  });

  it('give a place asked for by its number, of the act or of its decree, however it is typed', async () => {
    expect(await asked('열람실법 2조')).toEqual([['열람실법', '제2조', true]]);
    expect(await asked('열람실법 시행령 제2조 알려줘')).toEqual([['열람실법 시행령', '제2조', true]]);
    expect(await asked('2조가 무슨 내용이야 열람실법')).toEqual([['열람실법', '제2조', true]]);
    expect(await asked('자리 배정 훈령에서 3조 뭐야')).toEqual([['가람시 도서관 자리 배정 훈령', '제3조', true]]);
    expect(await asked('열람실법 1~3조')).toEqual([
      ['열람실법', '제1조', true],
      ['열람실법', '제2조', true],
      ['열람실법', '제3조', true],
    ]);
    expect(await asked('열람실법 3조랑 자리 배정 훈령 2조 비교')).toEqual([
      ['열람실법', '제3조', true],
      ['가람시 도서관 자리 배정 훈령', '제2조', true],
    ]);
  });

  it('do not lend their places to a source that only shares a word with them', async () => {
    expect(await asked('박물관법 시행령 2조')).toEqual([['박물관법 시행령', '제2조', false]]);
    expect(await asked('2조')).toEqual([]);
    // Nor what is said between two places, though a title may hold it.
    expect(await asked('열람실법 2조부터 3조까지')).toEqual([
      ['열람실법', '제2조', true],
      ['열람실법', '제3조', true],
    ]);
    expect(await asked('열람실법 1조와 견인령 3조')).toEqual([
      ['열람실법', '제1조', true],
      ['견인령', '제3조', false],
    ]);
  });

  it('are still found where the name is one stroke wrong, and one name only is so near', async () => {
    expect(await asked('열람실볍 2조')).toEqual([['열람실법', '제2조', true]]);
    expect(await asked('공공시설 이용볍 18조')).toEqual([['공공시설 이용법', '제18조', false]]);
    expect(await asked('영람싫법 2조')).toEqual([['영람싫법', '제2조', false]]);
  });

  it('show the place with its neighbours and what is connected to it', async () => {
    const [p] = await found.placesFound(viewer, '열람실법 3조');
    expect(p!.passages.map((x) => x.text)).toEqual([
      '제3조(이용의 정지) 제2조를 두 번 어긴 사람은 이용을 정지할 수 있다.',
    ]);
    expect([p!.before!.label, p!.after!.label]).toEqual(['제2조(자리의 배정)', '제4조']);
    expect(p!.links!.to.map((l) => l.label)).toEqual(['제2조(자리의 배정)']);
    expect(p!.links!.from.map((l) => l.title)).toEqual(
      expect.arrayContaining(['열람실법 시행령', '가람시 도서관 자리 배정 훈령']),
    );
    const [gone] = await found.placesFound(viewer, '열람실법 4조');
    expect(gone!.passages[0]!.text).toContain('삭제');
  });

  it('say so where the source has no such place, or is not held, and who cites it then', async () => {
    expect((await found.placesFound(viewer, '열람실법 99조'))[0]).toMatchObject({ missing: 'place', passages: [] });
    const [p] = await found.placesFound(viewer, '공공시설 이용법 18조');
    expect(p).toMatchObject({ missing: 'source', source: '공공시설 이용법' });
    expect(p!.citing.map((c) => c.title).sort()).toEqual(['가람시 도서관 자리 배정 훈령', '열람실법']);
  });

  it('show a sentence pasted out of a source in the passage that has it', async () => {
    const [seg] = await sql<{ id: string }[]>`
      select vs.segment_id as id from documents d join version_segments vs on vs.version_id = d.current_version_id
      where d.id = ${ids.get('decree')!} and vs.key = '제2조'`;
    const quote = '배정 시간은 네 시간으로 하고 빈자리가 있으면';
    const [p] = await found.quoteFound(viewer, quote, [seg!.id]);
    expect(p).toMatchObject({ place: '제2조', source: '열람실법 시행령', quote });
    expect(p!.before!.label).toBe('제1조(목적)');
    expect(await found.quoteFound(nobody, quote, [seg!.id])).toEqual([]);
  });

  it('give the writer of a page what other sources say where its passages lead, of those its readers may read', async () => {
    const { linkedEvidence } = await import('../src/compile/write/linked.ts');
    const { asEv } = await import('../src/compile/write/evidence.ts');
    const rows = await sql<import('../src/compile/write/evidence.ts').SegRow[]>`
      select s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal
      from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
      where d.id = ${ids.get('act')!} and vs.key = '제2조'`;
    const open = await linkedEvidence(
      rows.map((r) => asEv(r)),
      { required_audiences: [], level: 0 },
    );
    // The decree carries the article out; the directive cites the decree's article and not this one.
    expect(open.ev.map((e) => [open.docs.get(e.document_id)!.title, e.label, e.linked!.way])).toEqual([
      ['열람실법 시행령', '제2조(배정 시간)', 'from'],
    ]);
    await sql`update documents set level = 2 where id = ${ids.get('decree')!}`;
    expect(
      (
        await linkedEvidence(
          rows.map((r) => asEv(r)),
          { required_audiences: [], level: 0 },
        )
      ).ev,
    ).toEqual([]);
    await sql`update documents set level = 0 where id = ${ids.get('decree')!}`;
  });

  it('tell, source by source, what each cites and what cites it', async () => {
    const act = await linked.citationsOf(viewer, ids.get('act')!);
    expect(act.cited_by.map((s) => [s.title, s.passages])).toEqual([
      ['열람실법 시행령', 3],
      ['가람시 도서관 자리 배정 훈령', 1],
    ]);
    expect(act.cites).toEqual([]);
    expect(act.elsewhere).toEqual([{ name: '공공시설 이용법', passages: 1 }]);
    expect(act.linked).toContain(await at('act', '제2조'));
    expect(act.linked).not.toContain(await at('act', '제1조'));
    const directive = await linked.citationsOf(viewer, ids.get('directive')!);
    expect(directive.cites.map((s) => s.title).sort()).toEqual(['열람실법', '열람실법 시행령']);
  });

  it('tell what they cite most that the wiki does not hold', async () => {
    expect(await linked.wantedSources(viewer)).toEqual([
      {
        name: '공공시설 이용법',
        passages: 2,
        places: 1,
        by: [
          { document_id: ids.get('directive'), title: '가람시 도서관 자리 배정 훈령', passages: 1 },
          { document_id: ids.get('act'), title: '열람실법', passages: 1 },
        ].sort((a, b) => a.title.localeCompare(b.title)),
      },
    ]);
    expect(await linked.wantedSources(nobody)).toEqual([]);
  });

  it('give the part of a place asked for, or say that the place has none such', async () => {
    const part = async (q: string) => (await found.placesFound(viewer, q))[0]!.part;
    expect(await part('열람실법 2조 1항')).toEqual({
      said: '제1항',
      text: '제2조(자리의 배정) 자리는 온 차례대로 배정하며, 그 시간은 대통령령으로 정한다.',
    });
    expect(await part('열람실법 2조 2항')).toEqual({ said: '제2항', lacks: '제2항', of: 0 });
    expect(await part('열람실법 2조')).toBeUndefined();
    const { placeNotes } = await import('../src/api/agent.ts');
    expect(placeNotes(await found.placesFound(viewer, '열람실법 2조 2항'))[0]).toContain('has no 제2항');
  });

  it('tell which citations point at what is not there now, to those who may read both ends', async () => {
    const { misfits } = await import('../src/search/misfits.ts');
    expect(await misfits(viewer)).toEqual([]);
    await add(
      'rules',
      [
        '가람시 열람실 관리 규칙',
        '제1조(목적) 이 규칙은 「열람실법」에 따라 열람실을 관리하는 데 필요한 사항을 정한다.',
        '제2조(정지) 이용의 정지는 「열람실법」 제3조제2항에 따른다.',
        '제3조(연장) 시간의 연장은 「열람실법」 제4조에 따른다.',
        '제4조(신청) 신청은 「열람실법」 제9조와 「열람실법」 제2조제1항에 따른다.',
      ].join('\n'),
    );
    const told = await misfits(viewer);
    expect(told.map((m) => [m.label, m.said, m.why, m.lacks, m.of.title])).toEqual([
      ['제2조(정지)', '열람실법 제3조제2항', 'part', '제2항', '열람실법'],
      ['제3조(연장)', '열람실법 제4조', 'deleted', '제4조', '열람실법'],
      ['제4조(신청)', '열람실법 제9조', 'gone', '제9조', '열람실법'],
    ]);
    expect((await links('rules', '제2조'))!.misfits).toEqual([told[0]]);
    expect((await links('rules', '제1조'))?.misfits).toBeUndefined();
    expect(await misfits(nobody)).toEqual([]);
  });

  it('are found by the short name another source gives them', async () => {
    await add('notice', '자리 안내\n\n「열람실법 시행령」(이하 “자리시행령”이라 한다) 제2조에 따라 자리를 나눈다.\n');
    await add('later', '빈자리 안내\n\n「자리시행령」 제3조에 따른 기간이 지나면 다시 앉을 수 있다.\n');
    const later = await linked.citationsOf(viewer, ids.get('later')!);
    expect(later.cites.map((s) => s.title)).toEqual(['열람실법 시행령']);
  });

  it('keep to themselves what only a source this reader may not read says', async () => {
    await add('sealed', '온실 안내\n\n「가람 온실 출입 관리법」(이하 “온실출입법”이라 한다) 제9조에 따라 드나든다.\n');
    await add('card', '온실 카드\n\n「온실출입법」 제9조에 따른 카드를 쓴다.\n');
    const names = async (q: string, who = viewer) => (await found.placesFound(who, q)).map((p) => p.source);
    const elsewhere = async () => (await linked.citationsOf(viewer, ids.get('card')!)).elsewhere.map((e) => e.name);
    // Read by all: a short name is told in full, and a slip is put right.
    expect(await names('온실출입법 9조')).toEqual(['가람 온실 출입 관리법']);
    expect(await names('가람 온실 출입 관리볍 9조')).toEqual(['가람 온실 출입 관리법']);
    expect(await elsewhere()).toEqual(['가람 온실 출입 관리법']);
    await sql`update documents set level = 2 where id = ${ids.get('sealed')!}`;
    expect(await names('온실출입법 9조')).toEqual(['온실출입법']);
    expect(await names('가람 온실 출입 관리볍 9조')).toEqual([]);
    expect(await elsewhere()).toEqual(['온실출입법']);
    expect((await linked.wantedSources(viewer)).map((w) => w.name)).not.toContain('가람 온실 출입 관리법');
    await sql`update documents set level = 0 where id = ${ids.get('sealed')!}`;
  });

  it('lend a source no name that its readers may not know, and take one back with its giver', async () => {
    const notice = ids.get('notice')!;
    const level = async (n: number) => {
      await sql`update documents set level = ${n} where id = ${notice}`;
      await linked.connectDocument(notice);
    };
    const held = [['열람실법 시행령', '제2조', true]];
    expect(await asked('자리시행령 2조')).toEqual(held);
    await level(2);
    expect(await asked('자리시행령 2조')).toEqual([['자리시행령', '제2조', false]]);
    // Whoever may read the giver is told what it says.
    expect(await asked('자리시행령 2조', { ...viewer, clearance: 2 })).toEqual(held);
    await level(0);
    expect(await asked('자리시행령 2조')).toEqual(held);
    await sql`delete from names_given where document_id = ${notice}`;
    await linked.connectStale();
    expect(await sql`select 1 from document_names where name = '자리시행령'`).toHaveLength(0);
    await linked.connectDocument(notice);
    expect(await asked('자리시행령 2조')).toEqual(held);
  });

  it('name a source this reader may not read as one the wiki does not hold', async () => {
    await sql`update documents set level = 2 where id = ${ids.get('act')!}`;
    const passage = await links('directive', '제2조');
    expect(passage!.to).toEqual([]);
    expect(passage!.elsewhere).toEqual(['열람실법 제3조']);
    await sql`update documents set level = 0 where id = ${ids.get('act')!}`;
    expect((await links('directive', '제2조'))!.elsewhere).toEqual([]);
  });

  it('say of an appendix whose text is not in the file that only its title is there', async () => {
    const rule = [
      '가람시 견인 훈령',
      '제1조(목적) 이 훈령은 주차 위반 차량의 견인에 필요한 사항을 정한다.',
      '제2조(견인료) 견인료는 별표 1과 같고, 보관료는 별표 2와 같다.',
      '제3조(보관) 견인한 차량은 보관소에 두고, 찾아갈 때에 확인서를 받는다.',
      '부칙 <제12호, 2001. 3. 5.>',
      '제1조(시행일) 이 훈령은 공포한 날부터 시행한다.',
      '[별표 1] 견인료(제2조 관련)',
      '[별표 2] 보관료(제2조 관련)',
      '1. 승용차 하루 5천 원',
      '2. 화물차 하루 8천 원',
    ].join('\n');
    await add('towing', rule);
    const [named] = await found.placesFound(viewer, '가람시 견인 훈령 별표 1');
    expect(named).toMatchObject({ place: '별표 1', missing: 'text' });
    expect(named!.passages[0]!.text).toContain('견인료(제2조 관련)');
    expect(named!.links!.from.map((l) => l.label)).toEqual(['제2조(견인료)']);
    const [held] = await found.placesFound(viewer, '가람시 견인 훈령 별표 2');
    expect(held!.missing).toBeUndefined();
    expect(held!.passages[0]!.text).toContain('화물차 하루 8천 원');
    expect((await linked.untoldAnnexes(viewer)).map((u) => [u.title, u.annexes.map((a) => a.label)])).toEqual([
      ['가람시 견인 훈령', ['[별표 1] 견인료(제2조 관련)']],
    ]);
    expect(await linked.untoldAnnexes(nobody)).toEqual([]);

    // An edition cut when a line of an addendum was taken for an appendix: the number goes back to the one in force.
    const [v] = await sql<
      { id: string }[]
    >`select current_version_id as id from documents where id = ${ids.get('towing')!}`;
    const last = await at('towing', '별표 2');
    await sql`update segments set text = '[별표 1]의 견인료란을 다음과 같이 한다.' where id = (
                select segment_id from version_segments where version_id = ${v!.id} and key = '별표 1')`;
    await sql`update version_segments set key = '별표 1 (2)' where version_id = ${v!.id} and key = '별표 2'`;
    await linked.connectDocument(ids.get('towing')!);
    expect(await at('towing', '별표 1')).toBe(last);
    expect(await linked.untoldAnnexes(viewer)).toEqual([]);
  });

  it('are read many at a time, and one of them twice at once, as when a wiki is indexed anew', async () => {
    const refs = () => sql`select segment_id, n, name, place, said from passage_refs order by segment_id, n`;
    const before = await refs();
    const all = [...ids.values()];
    // An act has the sources under it read again as well: each is read here for itself and for the act, at the same time.
    for (let round = 0; round < 4; round++) await Promise.all([...all, ...all].map((id) => linked.connectDocument(id)));
    expect([...(await refs())]).toEqual([...before]);
  });

  it('say of a chapter what it is headed and which articles it holds, all of them', async () => {
    await add(
      'park',
      [
        '가람시 공원 조례',
        '제1장 총칙',
        '제1조(목적) 이 조례는 공원의 관리에 필요한 사항을 정한다.',
        '제2장 이용 <개정 2011. 5. 24.>',
        '제1절 자리',
        '제2조(자리) 자리는 누구나 쓸 수 있다.',
        '제3조(예약) 자리는 하루 전에 예약한다.',
        '제2절 요금',
        '제4조(요금) 요금은 받지 않는다.',
        '제3장 벌칙',
        '제5조(과태료) 자리를 더럽힌 사람에게 과태료를 물린다.',
      ].join('\n'),
    );
    const divisions = async (q: string) =>
      (await found.placesFound(viewer, q))[0]!.divisions?.map((d) => [d.title, d.holds.map((h) => h.label)]);
    expect(await divisions('가람시 공원 조례 2장')).toEqual([
      ['제2장 이용', ['제2조(자리)', '제3조(예약)', '제4조(요금)']],
    ]);
    expect(await divisions('가람시 공원 조례 2장 1절')).toEqual([
      ['제2장 이용 › 제1절 자리', ['제2조(자리)', '제3조(예약)']],
    ]);
    expect(await divisions('가람시 공원 조례 2조')).toBeUndefined();
    const { placeNotes } = await import('../src/api/agent.ts');
    const [note] = placeNotes(await found.placesFound(viewer, '가람시 공원 조례 2장'));
    expect(note).toContain('제2장 이용');
    expect(note).toContain('제4조(요금)');
    expect((await found.placesFound(viewer, '가람시 공원 조례 9장'))[0]).toMatchObject({ missing: 'place' });
  });

  it('give the special rule of a decree with the article it is special to, whichever came in first', async () => {
    const shelves = [
      '서가 관리법',
      '제1조(목적) 이 법은 서가의 관리에 필요한 사항을 정한다.',
      '제2조(대출한도) 한 사람의 대출한도는 다음 각 호와 같다.',
      '1. 사서: 20권',
      '2. 회원: 5권',
      '제3조(연장) 대출 기간은 한 번 늘릴 수 있다.',
    ].join('\n');
    const decree = [
      '서가 관리법 시행령',
      '제1조(목적) 이 영은 「서가 관리법」에서 위임된 사항을 정한다.',
      '제2조(사서의 대출한도에 관한 특례) 2030년까지는 사서의 대출한도를 30권으로 한다.',
    ].join('\n');
    await add('shelf-decree', decree);
    await add('shelf-act', shelves);
    const act = await links('shelf-act', '제2조');
    expect(act!.from.map((l) => [l.title, l.label, l.special])).toEqual([
      ['서가 관리법 시행령', '제2조(사서의 대출한도에 관한 특례)', true],
    ]);
    expect((await links('shelf-act', '제3조'))?.from ?? []).toEqual([]);
    // One that is read again on its own finds it too.
    await linked.connectDocument(ids.get('shelf-decree')!);
    expect((await links('shelf-act', '제2조'))!.from).toHaveLength(1);
  });

  it('meet by a name made of the title of an act, whichever comes first, and not by one made of a directive’s', async () => {
    const act = [
      '시민의 자료 이용에 관한 법률',
      '제1조(목적) 이 법은 자료 이용에 필요한 사항을 정함을 목적으로 한다.',
      '제2조(이용 신청) 자료를 이용하려는 사람은 신청서를 낸다.',
    ].join('\n');
    const citing = (n: number) =>
      [
        `가람시 자료실 운영 예규 제${n}권`,
        '제1조(목적) 이 예규는 자료실의 운영에 필요한 사항을 정한다.',
        '제2조(신청) 신청은 자료이용법 제2조에 따르고, 자리는 「자리 배정 훈령」 제2조에 따른다.',
      ].join('\n');
    await add('citing-first', citing(1));
    await add('short-act', act);
    await add('citing-after', citing(2));
    for (const name of ['citing-first', 'citing-after']) {
      const id = await at(name, '제2조');
      const l = (await linked.linksOf(viewer, [id])).get(id)!;
      expect(l.to.map((x) => [x.title, x.label])).toEqual([['시민의 자료 이용에 관한 법률', '제2조(이용 신청)']]);
      expect(l.elsewhere).toEqual(['자리 배정 훈령 제2조']);
    }
    expect(await asked('자료이용법 2조')).toEqual([['시민의 자료 이용에 관한 법률', '제2조', true]]);
    // Reading again whose names are lent takes none of these back.
    await linked.connectStale();
    expect(await asked('자료이용법 2조')).toHaveLength(1);
  });

  it('meet by the English numbers of their parts, whichever came in first, and again in a new edition', async () => {
    const HANDBOOK = [
      '# Pier Handbook',
      '## 1. Lamps',
      'The keeper trims the wick of every lamp at dusk as Section 2.1 says, and rings the bell by Section 3 of RFC 99110.',
      '## 2. Oil',
      '### 2.1 Filling',
      'Lamps are filled in daylight. What is spilled is wiped up at once, and noted as Section 9.9 of RFC 99110 has it.',
    ].join('\n\n');
    const BELLS = (rung: string) =>
      [
        '# RFC 99110: Ringing of Bells',
        `## ${rung} Ringing`,
        'A bell is rung every two minutes while the fog lasts, by whoever keeps the watch on the pier.',
        '## 8. Ropes',
        'A rope is changed when three of its strands are worn, and the old one is kept for a season.',
      ].join('\n\n');
    await add('handbook', HANDBOOK, 'md');
    const lamps = async () => {
      const [p] = await sql<{ id: string }[]>`
        select vs.segment_id as id from version_segments vs join documents d on d.current_version_id = vs.version_id
        where d.id = ${ids.get('handbook')!} and vs.label like '1. Lamps%'`;
      return (await linked.linksOf(viewer, [p!.id])).get(p!.id)!;
    };
    // Its own part is joined at once; the standard it names is not held yet.
    expect((await lamps()).to.map((l) => l.label)).toEqual(['2.1 Filling']);
    expect((await lamps()).elsewhere).toEqual(['Section 3 of RFC 99110']);
    await add('bells', BELLS('3.'), 'md');
    expect((await lamps()).to.map((l) => [l.title, l.label, l.said])).toEqual([
      ['Pier Handbook', '2.1 Filling', 'Section 2.1'],
      ['RFC 99110: Ringing of Bells', '3. Ringing', 'Section 3 of RFC 99110'],
    ]);
    expect((await lamps()).elsewhere).toEqual([]);
    // And from the other end.
    const [ringing] = await sql<{ id: string }[]>`
      select vs.segment_id as id from version_segments vs join documents d on d.current_version_id = vs.version_id
      where d.id = ${ids.get('bells')!} and vs.label like '3.%'`;
    const from = (await linked.linksOf(viewer, [ringing!.id])).get(ringing!.id)!.from;
    expect(from.map((l) => [l.title, l.label])).toEqual([['Pier Handbook', '1. Lamps']]);
    expect((await linked.citationsOf(viewer, ids.get('bells')!)).cited_by.map((c) => c.title)).toEqual([
      'Pier Handbook',
    ]);
    // The part gone from the source, nothing is at the other end; back under its number, it is found again.
    const other = async (label: string) => {
      await sql`update version_segments vs set label = ${label}, key = ${label} from documents d
                where d.current_version_id = vs.version_id and d.id = ${ids.get('bells')!} and vs.segment_id = ${ringing!.id}`;
      await linked.connectDocument(ids.get('bells')!);
      return (await lamps()).to.map((l) => l.label);
    };
    expect(await other('4. Ringing')).toEqual(['2.1 Filling']);
    expect(await other('Section 3 — Ringing')).toEqual(['2.1 Filling', 'Section 3 — Ringing']);
  });

  it('name a chapter by its heading, and lead to the article it begins with', async () => {
    await add(
      'berths',
      [
        '가람시 선착장 규정',
        '제1장 총칙',
        '제1조(목적) 이 규정은 선착장의 이용에 필요한 사항을 정한다.',
        '제2장 등불',
        '제2조(심지) 심지는 해가 지기 전에 다듬고, 다듬은 때를 장부에 적는다.',
        '제3조(기름) 기름은 낮에 채우고, 흘린 기름은 바로 닦는다.',
        '제3장 종',
        '제4조(타종) 안개가 끼면 두 시간마다 종을 울린다.',
        '제4장 보칙',
        '제5조(적용 제외) 임시 선착장에는 제2장부터 제3장까지를 적용하지 아니한다. 다만, 제3조는 그러하지 아니하다.',
      ].join('\n'),
    );
    const at = async (label: string) => {
      const [p] = await sql<{ id: string }[]>`
        select vs.segment_id as id from version_segments vs join documents d on d.current_version_id = vs.version_id
        where d.id = ${ids.get('berths')!} and vs.label like ${`${label}%`}`;
      return (await linked.linksOf(viewer, [p!.id])).get(p!.id)!;
    };
    expect((await at('제5조')).to.map((l) => [l.part, l.label]).sort((a, b) => (a[1]! < b[1]! ? -1 : 1))).toEqual([
      ['제2장 등불', '제2조(심지)'],
      [undefined, '제3조(기름)'],
      ['제3장 종', '제4조(타종)'],
    ]);
    // From the other end: it is the chapter that is named, not its first article alone.
    expect((await at('제4조')).from.map((l) => [l.part, l.label])).toEqual([['제3장 종', '제5조(적용 제외)']]);
  });

  it('give an article the picture that stands in it where its words break off', async () => {
    await add(
      'loans',
      [
        '가람시 대출 규정',
        '제1조(목적) 이 규정은 대출에 필요한 사항을 정한다.',
        '제2조(대출 기간) 대출 기간은 다음과 같다.',
        '제3조(연장) 대출 기간은 한 번 늘릴 수 있다.',
      ].join('\n'),
    );
    const { picturesIn, holes } = await import('../src/search/beside.ts');
    // Until the picture is read, whoever is given the article is told that something is missing, and so is who keeps the wiki.
    const [bare] = (await found.placesFound(viewer, '가람시 대출 규정 2조'))[0]!.passages;
    expect(bare!.text.slice(0, bare!.breaks_off)).toMatch(/다음과 같다\.$/);
    expect((await holes(viewer)).map((h) => [h.title, h.annexes.map((a) => a.label)])).toEqual([
      ['가람시 대출 규정', ['제2조(대출 기간)']],
    ]);
    expect(await holes(nobody)).toEqual([]);
    const id = ids.get('loans')!;
    const [v] = await sql<{ id: string }[]>`select current_version_id as id from documents where id = ${id}`;
    await sql`insert into media (id, mime, bytes, width, height, storage_key) values ('loan-table', 'image/png', 1, 640, 200, 'x')`;
    await sql`
      insert into segments (id, document_id, norm_hash, kind, label, path, text, tokens, material, created_version_id, media_id)
      values ('seg_loan_table', ${id}, 'loan-table', 'figure', '그림 1', ${['제2조(대출 기간)']}, '회원 14일, 사서 30일', 8, true, ${v!.id}, 'loan-table')`;
    await sql`update version_segments set ordinal = ordinal + 100 where version_id = ${v!.id} and key = '제3조'`;
    await sql`
      insert into version_segments (version_id, ordinal, segment_id, key, label, path)
      select ${v!.id}, ordinal + 1, 'seg_loan_table', '그림 1', '그림 1', ${['제2조(대출 기간)']}
      from version_segments where version_id = ${v!.id} and key = '제2조'`;
    const at2 = await at('loans', '제2조');
    const shown = await picturesIn([at2, await at('loans', '제3조')]);
    expect([...shown.keys()]).toEqual([at2]);
    expect(shown.get(at2)![0]).toMatchObject({ segment_id: 'seg_loan_table', width: 640, height: 200 });
    const [p] = await found.placesFound(viewer, '가람시 대출 규정 2조');
    const [passage] = p!.passages;
    expect(passage!.pictures!.map((x) => x.segment_id)).toEqual(['seg_loan_table']);
    expect(passage!.text.slice(0, passage!.pictures_at)).toMatch(/다음과 같다\.$/);
    expect(passage!.breaks_off).toBeUndefined();
    expect(await holes(viewer)).toEqual([]);
  });
});
