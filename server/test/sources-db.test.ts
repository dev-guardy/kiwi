/**
 * Files becoming sources, in a database of its own: which source a file joins, how sources are
 * related, what reading a file again leaves alone, and what a person's corrections change for
 * good (ingest/link-task.ts, relate.ts, relations.ts, identity.ts, placement.ts, timeline.ts).
 *
 * Files go through the real upload, parse and link. The model is a stand-in in this process
 * that reads its answers off the request: a profile from lines the test documents carry
 * ("발행처:", "대상:", "기준일:"), a relation from the issuers the pair shows.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

/** The stand-in model: answers the profile and relation prompts, and counts what it was asked. */
const asked: string[] = [];
/** How the stand-in answers the relation prompt: as asked, unreadably once, or unreadably always. */
let relating: 'well' | 'badly once' | 'badly' | 'none' = 'well';
function answer(system: string, user: string): string {
  if (system.includes('"stated_relations"')) {
    asked.push('profile');
    const coverLine = /\[표지\]\n\[[\d-]+\](?: p\.\d+)?(?: ×[\d.]+)?(?: h\d)? (.+)/.exec(user)?.[1];
    const found = (re: RegExp) => re.exec(user)?.[1]?.trim();
    const issuer = found(/발행처: (.+)/);
    const subject = found(/대상: (.+)/);
    const asOf = found(/기준일: (\d{4}-\d{2}-\d{2})/);
    const issued = found(/발행일: (\d{4}-\d{2}-\d{2})/);
    const translation = found(/(영어 원문의 한국어 번역본)/);
    const corrected = found(/「(.+?)」 보고서의 표 2를 정정합니다/);
    const at = { c: 0.9, s: [1] };
    return JSON.stringify({
      kinds: [{ label: issuer ? 'analyst report' : 'regulation', ...at }],
      ...(coverLine ? { title: { v: coverLine, ...at } } : {}),
      languages: { v: [found(/^Language: (\w+)$/m) ?? 'ko'], ...at },
      ...(issuer ? { issuer: { v: issuer, ...at } } : {}),
      ...(subject ? { applies_to: { v: { text: `${subject}에 관한 보고서`, entities: [subject] }, ...at } } : {}),
      dates: { ...(asOf ? { as_of: { v: asOf, ...at } } : {}), ...(issued ? { issued: { v: issued, ...at } } : {}) },
      stated_relations: [
        ...(corrected
          ? [{ kind: 'corrects', target: corrected, passage: `「${corrected}」 보고서의 표 2를 정정합니다`, ...at }]
          : []),
        ...(translation ? [{ kind: 'translates', target: '영어 원문', passage: translation, ...at }] : []),
      ],
    });
  }
  if (system.includes('{"pairs":')) {
    asked.push('relate');
    const pairs = user.split(/^\[쌍 (\d+)\]$/m).slice(1);
    const out = [];
    const unreadable =
      relating === 'badly' || (relating === 'badly once' && !user.includes('앞의 답을 읽을 수 없었습니다'));
    for (let i = 0; i < pairs.length; i += 2) {
      const [a, b] = pairs[i + 1]!.split(/^\[B\]$/m);
      const field = (name: string, t: string | undefined) => new RegExp(`^${name}: (.+)$`, 'm').exec(t ?? '')?.[1];
      // An answer no schema reads: a relation by another name, both sides at once.
      if (unreadable) out.push({ pair: Number(pairs[i]), relation: 'translation', from: 'A and B', c: 0.9 });
      else if (relating === 'none') out.push({ pair: Number(pairs[i]), relation: 'none', c: 0.9, reasons: '' });
      else if (field('languages', a) !== field('languages', b))
        out.push({
          pair: Number(pairs[i]),
          relation: 'translation_of',
          from: field('languages', a) === 'ko' ? 'a' : 'B',
          c: 0.9,
          reasons: '번역본',
        });
      else if (field('issuer', a) && field('issuer', b) && field('issuer', a) !== field('issuer', b))
        out.push({
          pair: Number(pairs[i]),
          relation: 'same_subject',
          c: 0.9,
          reasons: '다른 증권사가 같은 회사를 다룸',
        });
      else out.push({ pair: Number(pairs[i]), relation: 'none', c: 0.9, reasons: '' });
    }
    return JSON.stringify({ pairs: out });
  }
  throw new Error(`not a prompt this stand-in answers: ${system.slice(0, 60)}`);
}

const model: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    try {
      const body = JSON.parse(raw) as { messages: Array<{ role: string; content: string }> };
      const content = answer(
        body.messages.find((m) => m.role === 'system')?.content ?? '',
        body.messages.find((m) => m.role === 'user')?.content ?? '',
      );
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
      );
    } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: String(e) } }));
    }
  });
});
await new Promise<void>((done) => model.listen(0, '127.0.0.1', () => done()));

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-sources-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
  LLM_MODEL: 'stand-in',
  LOG_LEVEL: 'error',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

// ───────────────────────── the documents ─────────────────────────

const RULE = '시험지부 보안점검 내규';
const articles = (changed = '') => [
  '제1조(목적) 이 내규는 시험지부의 정기 보안점검 절차와 보안점검관의 임무를 정함을 목적으로 한다.',
  '제2조(보안점검관의 지정) 지부장은 매년 1월 15일까지 보안점검관 2명을 지정하여야 한다.',
  `제3조(점검 주기) 보안점검관은 분기마다 1회 사무실 보안점검을 실시한다.${changed}`,
  '제4조(결과 보고) 보안점검관은 점검이 끝난 날부터 7일 이내에 결과를 지부장에게 보고한다.',
  '제5조(기록의 보존) 점검 결과 기록은 3년간 보존한다.',
];
const EDITION_1 = [RULE, '', '제정 2026. 3. 2. 시험지부 내규 제1호', '', ...articles()].join('\n');
const EDITION_2 = [
  RULE,
  '',
  '제정 2026. 3. 2. 시험지부 내규 제1호',
  '개정 2026. 9. 1. 시험지부 내규 제2호',
  '',
  ...articles(' 다만, 지부장은 필요하면 수시로 점검하게 할 수 있다.'),
].join('\n');
// Amended again, without a title block naming its predecessor: the same title and most of the text.
const EDITION_3 = [
  RULE,
  '',
  ...articles(' 다만, 지부장은 필요하면 수시로 점검하게 할 수 있다.').slice(0, 4),
  '제5조(기록의 보존) 점검 결과 기록은 5년간 보존한다.',
].join('\n');

const report = (issuer: string, headline: string, date: string, body: string) =>
  [`퀼론모빌리티 (900120): ${headline}`, `발행처: ${issuer}`, '대상: 퀼론모빌리티', `기준일: ${date}`, body].join('\n');
const REPORT_A = report(
  '가나증권',
  '대여는 고성장, 도킹은 지연 우려',
  '2026-03-11',
  '1분기 영업이익은 시장 기대에 못 미쳤다. 대여 매출은 크게 늘었다. 투자의견 매수를 유지한다.',
);
const REPORT_B = report(
  '다라증권',
  '견인비 정점 통과, 다시 매수',
  '2026-08-07',
  '2분기 영업이익은 시장 기대를 웃돌았다. 도킹 매출이 회복되었다. 목표주가를 올린다.',
);
const NOTICE = [
  '정정 공지',
  '발행처: 가나증권',
  '이 자료는 「퀼론모빌리티 (900120): 대여는 고성장, 도킹은 지연 우려」 보고서의 표 2를 정정합니다.',
  '정정 전 영업이익 416억원을 461억원으로 바로잡는다.',
].join('\n');

describe.skipIf(!db)('files becoming sources', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let upload: typeof import('../src/ingest/upload.ts');
  let parse: typeof import('../src/ingest/parse-task.ts');
  let link: typeof import('../src/ingest/link-task.ts');
  let relate: typeof import('../src/ingest/profile-task.ts');
  let relations: typeof import('../src/ingest/relations.ts');
  let identity: typeof import('../src/ingest/identity.ts');
  let placement: typeof import('../src/ingest/placement.ts');
  let timeline: typeof import('../src/ingest/timeline.ts');
  let views: typeof import('../src/api/views.ts');
  let shared: string;
  let other: string;

  /** Take a file in the way the worker would: register, read, link, relate. */
  const take = async (collectionId: string, filename: string, text: string) => {
    const r = await upload.registerUpload({ collectionId, filename, data: new TextEncoder().encode(text) });
    if (r.duplicate) return { versionId: r.versionId, documentId: '', duplicate: true };
    await parse.parseTask({ versionId: r.versionId }, { id: '1' });
    const linked = (await link.linkTask({ versionId: r.versionId })) as { documentId: string };
    await relate.relateDocument(linked.documentId);
    return { versionId: r.versionId, documentId: linked.documentId, duplicate: false };
  };
  /** Read and link a version again, as a re-parse does. */
  const again = async (versionId: string) => {
    await parse.parseTask({ versionId }, { id: '1' });
    return (await link.linkTask({ versionId })) as { documentId: string };
  };
  const editions = (documentId: string) =>
    sql<
      { id: string; version_seq: number }[]
    >`select id, version_seq from document_versions where document_id = ${documentId} and status = 'linked' order by version_seq`;
  /** A published page titled after a source, written by an agent, citing its first passage. */
  const pageOf = async (documentId: string) => {
    const [d] = await sql<
      { title: string; audience_id: string }[]
    >`select title, audience_id from documents where id = ${documentId}`;
    const [s] = await sql<
      { id: string }[]
    >`select id from segments where document_id = ${documentId} order by created_at limit 1`;
    const topic = `top_${documentId}`;
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values (${topic}, 'doc', ${documentId}, ${d!.title}, ${d!.title}, false) on conflict do nothing`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${topic}, ${s!.id}, ${documentId}, 'outline') on conflict do nothing`;
    const { storeRevision } = await import('../src/compile/write/publish.ts');
    const stored = await storeRevision({
      topic: { id: topic, kind: 'doc', name: d!.title },
      variant: { variant_key: 'all', required_audiences: [d!.audience_id], level: 0 },
      title: d!.title,
      summary: '요약.',
      body: `본문 [@${s!.id}]`,
      meta: {},
      evidenceIds: [s!.id],
      documentIds: [documentId],
      inputHash: 'h',
      changeKind: 'create',
      note: '',
      author: { type: 'agent', id: null, name: 'writer' },
      model: null,
      stats: {},
      status: 'published',
      links: [],
      aliases: [],
    });
    return { topic, articleId: stored!.articleId };
  };
  const reader = {
    userId: 'usr_reader',
    login: 'reader',
    name: '독자',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    shared = (await (await import('../src/seed.ts')).seed()).collectionId;
    other = 'col_second';
    await sql`insert into collections (id, name, audience_id, level) values (${other}, '두 번째 묶음', 'aud_all', 0)`;
    await sql`insert into users (id, login, name, password_hash) values ('usr_editor', 'editor', '편집자', 'x')`;
    upload = await import('../src/ingest/upload.ts');
    parse = await import('../src/ingest/parse-task.ts');
    link = await import('../src/ingest/link-task.ts');
    relate = await import('../src/ingest/profile-task.ts');
    relations = await import('../src/ingest/relations.ts');
    identity = await import('../src/ingest/identity.ts');
    placement = await import('../src/ingest/placement.ts');
    timeline = await import('../src/ingest/timeline.ts');
    views = await import('../src/api/views.ts');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
    model.close();
  });

  let rule: string;
  let third: string;

  it('joins amended editions of a regulation, by its amendment history and by its text', async () => {
    rule = (await take(shared, 'rule-1.txt', EDITION_1)).documentId;
    expect((await take(shared, 'rule-2.txt', EDITION_2)).documentId).toBe(rule);
    const t = await take(shared, 'rule-3.txt', EDITION_3);
    third = t.versionId;
    expect(t.documentId).toBe(rule);
    expect((await editions(rule)).map((e) => e.version_seq)).toEqual([1, 2, 3]);
    expect(await sql`select count(*)::int as n from documents`).toEqual([{ n: 1 }]);
  });

  it('keeps an edition handed in by one who may only hand files in out of a source another brought', async () => {
    // A collection of its own, so the sources here are no candidates of the rest.
    const col = 'col_handed';
    await sql`insert into collections (id, name, audience_id, level) values (${col}, '받은 자료', 'aud_all', 0)`;
    await sql`insert into users (id, login, name, password_hash) values ('usr_member', 'member', '회원', 'x')`;
    const takeAs = async (filename: string, text: string, userId: string, handIn = false) => {
      const r = await upload.registerUpload({
        collectionId: col,
        filename,
        data: new TextEncoder().encode(text),
        userId,
        ...(handIn ? { handIn } : {}),
      });
      await parse.parseTask({ versionId: r.versionId }, { id: '1' });
      return ((await link.linkTask({ versionId: r.versionId })) as { documentId: string }).documentId;
    };
    // Another unit's regulation: articles the sources above share would be text many sources carry, told nothing by.
    const anotherUnit = (text: string) => text.replaceAll('시험지부', '훈련지부').replaceAll('보안점검', '장비점검');
    const theirs = await takeAs('rule-1.txt', anotherUnit(EDITION_1), 'usr_editor');
    const [before] = await sql`select current_version_id, title from documents where id = ${theirs}`;
    // The amended edition, handed in by a member: a source of its own, the editor's saying what it said.
    const handed = await takeAs('rule-2.txt', anotherUnit(EDITION_2), 'usr_member', true);
    expect(handed).not.toBe(theirs);
    expect(await sql`select current_version_id, title from documents where id = ${theirs}`).toEqual([before]);
    expect(await relations.relationBetween(handed, theirs)).toMatchObject({ kind: 'revision_of', status: 'confirmed' });
    // Their next edition joins the source of their own.
    expect(await takeAs('rule-3.txt', anotherUnit(EDITION_3), 'usr_member', true)).toBe(handed);
    expect((await editions(handed)).length).toBe(2);
    expect((await editions(theirs)).length).toBe(1);
  });

  it('takes one edition out by itself, and the source says what the one before it says', async () => {
    const { restoreSource, trashFile } = await import('../src/drive/trash.ts');
    const col = 'col_editions';
    await sql`insert into collections (id, name, audience_id, level) values (${col}, '판 모음', 'aud_all', 0)`;
    const unit = (text: string) => text.replaceAll('시험지부', '연수지부').replaceAll('보안점검', '설비점검');
    const first = await take(col, 'rule-1.txt', unit(EDITION_1));
    const second = await take(col, 'rule-2.txt', unit(EDITION_2));
    const latest = await take(col, 'rule-3.txt', unit(EDITION_3));
    expect(new Set([first.documentId, second.documentId, latest.documentId]).size).toBe(1);
    const source = first.documentId;
    const current = async () => (await sql`select current_version_id as id from documents where id = ${source}`)[0]?.id;
    const files = () => sql`select filename from document_versions where collection_id = ${col} order by filename`;
    expect(await current()).toBe(latest.versionId);

    // The latest goes; the source stays, its other editions with it, and is written up again from the one now latest.
    await sql`delete from tasks`;
    const gone = await trashFile(latest.versionId, 'usr_editor');
    expect(await current()).toBe(second.versionId);
    expect((await editions(source)).map((e) => e.version_seq)).toEqual([1, 2]);
    expect(await sql`select filename from trashed_files where trash_id = ${gone!.id}`).toEqual([
      { filename: 'rule-3.txt' },
    ]);
    expect(await sql`select distinct key from tasks where kind = 'plan' and status = 'queued'`).toEqual([
      { key: source },
    ]);
    expect(await sql`select id from events where title like '연수지부%' and data->>'moved_from' = ${source}`).toEqual(
      [],
    );

    // Out of the trash it is handed in again, and is the latest edition of its source as before.
    await restoreSource(gone!.id, 'usr_editor');
    const [back] = await sql<
      { id: string }[]
    >`select id from document_versions where collection_id = ${col} and filename = 'rule-3.txt'`;
    expect((await again(back!.id)).documentId).toBe(source);
    expect(await current()).toBe(back!.id);

    // An earlier one goes without changing what the source says; the only one left takes the source with it.
    await trashFile(first.versionId, 'usr_editor');
    expect(await current()).toBe(back!.id);
    await trashFile(back!.id, 'usr_editor');
    expect(await files()).toEqual([{ filename: 'rule-2.txt' }]);
    await trashFile(second.versionId, 'usr_editor');
    expect(await sql`select 1 from documents where id = ${source}`).toEqual([]);
  });

  it('takes out one of two formats of the same text, and the other goes on', async () => {
    const { trashFile } = await import('../src/drive/trash.ts');
    const col = 'col_formats';
    await sql`insert into collections (id, name, audience_id, level) values (${col}, '형식 모음', 'aud_all', 0)`;
    const text = EDITION_1.replaceAll('시험지부', '정비지부').replaceAll('보안점검', '차량점검');
    const page = `<html><body>${text
      .split('\n')
      .map((l) => `<p>${l}</p>`)
      .join('')}</body></html>`;
    const plain = await take(col, 'rule.txt', text);
    const web = await take(col, 'rule.html', page);
    expect(web.documentId).toBe(plain.documentId);
    expect(await sql`select status from document_versions where id = ${web.versionId}`).toEqual([
      { status: 'alternate' },
    ]);
    // The edition itself goes: the other format of it is read again, and is the edition.
    await sql`delete from tasks`;
    await trashFile(plain.versionId, 'usr_editor');
    expect(await sql`select key from tasks where kind = 'parse'`).toEqual([{ key: web.versionId }]);
    expect((await again(web.versionId)).documentId).toBe(plain.documentId);
    expect(await sql`select current_version_id from documents where id = ${plain.documentId}`).toEqual([
      { current_version_id: web.versionId },
    ]);
    // And the other way round: a format of it goes, and nothing else changes.
    const again2 = await take(col, 'rule-again.txt', `${text}\n`);
    expect(again2.documentId).toBe(plain.documentId);
    expect(await sql`select status from document_versions where id = ${again2.versionId}`).toEqual([
      { status: 'alternate' },
    ]);
    const kept = await trashFile(again2.versionId, 'usr_editor');
    expect(await sql`select filename from trashed_files where trash_id = ${kept!.id}`).toEqual([
      { filename: 'rule-again.txt' },
    ]);
    expect((await editions(plain.documentId)).map((e) => e.id)).toEqual([web.versionId]);
  });

  let reportA: string;
  let reportB: string;

  it('keeps reports of two brokers on one company apart, related by subject, neither replacing the other', async () => {
    reportA = (await take(shared, 'naver-a.txt', REPORT_A)).documentId;
    const [before] = await sql<
      { current_version_id: string; title: string }[]
    >`select current_version_id, title from documents where id = ${reportA}`;
    reportB = (await take(shared, 'naver-b.txt', REPORT_B)).documentId;
    expect(reportB).not.toBe(reportA);
    // The earlier report stands as it was: its edition and its title.
    expect(await sql`select current_version_id, title from documents where id = ${reportA}`).toEqual([before]);
    const r = await relations.relationBetween(reportA, reportB);
    expect(r).toMatchObject({ kind: 'same_subject', status: 'confirmed', decided_by: 'model' });
    expect(await relations.independentSourceCount([reportA, reportB])).toBe(2);
    // Each is shown under its own title, and told apart by issuer and date where titles are alike.
    expect((await identity.sourceTags([reportA, reportB])).get(reportB)).toBe('다라증권 · 2026-08-07');
    // An issuer spelled with a space a source here does not use is spelled as it is here.
    expect(await identity.spellingInUse('다라 증권')).toBe('다라증권');
    expect(await identity.spellingInUse('Dara Securities')).toBe('Dara Securities');
  });

  it('takes the same file once per collection, and counts copies in two collections as one source', async () => {
    expect((await take(shared, 'naver-a-copy.txt', REPORT_A)).duplicate).toBe(true);
    const copy = (await take(other, 'naver-a.txt', REPORT_A)).documentId;
    expect(copy).not.toBe(reportA);
    expect(await relations.relationBetween(copy, reportA)).toMatchObject({
      kind: 'duplicate',
      status: 'confirmed',
      decided_by: 'rule',
    });
    expect(await relations.independentSourceCount([reportA, copy, reportB])).toBe(2);
  });

  it('records a correction stated by a notice, and tells the pages citing the corrected report', async () => {
    const page = await pageOf(reportA);
    const notice = (await take(shared, 'notice.txt', NOTICE)).documentId;
    expect(notice).not.toBe(reportA);
    expect(await relations.relationBetween(notice, reportA)).toMatchObject({
      kind: 'corrects',
      status: 'confirmed',
      from: { document_id: notice },
      to: { document_id: reportA },
    });
    const [t] = await sql<
      { dirty: boolean; dirty_reasons: Array<Record<string, unknown>> }[]
    >`select dirty, dirty_reasons from topics where id = ${page.topic}`;
    expect(t!.dirty).toBe(true);
    expect(t!.dirty_reasons).toContainEqual(
      expect.objectContaining({ type: 'corrected', document_id: reportA, by_document_id: notice }),
    );
    const facts = await views.loadDocument(reader as never, reportA);
    expect(facts?.relations).toContainEqual(
      expect.objectContaining({ kind: 'corrects', side: 'to', other: { document_id: notice, title: '정정 공지' } }),
    );
    // For its overview page, the same without the passages, which are most of it.
    expect(facts!.segments.length).toBeGreaterThan(0);
    expect(await views.loadDocument(reader as never, reportA, undefined, { passages: false })).toEqual({
      ...facts,
      segments: [],
    });
  });

  it('reading a file again changes no date, no revision and no source', async () => {
    const [v] = await sql<{ id: string }[]>`select current_version_id as id from documents where id = ${reportA}`;
    const before = await timeline.sourceTimes(reportA);
    const revisions = await sql`select id from revisions order by id`;
    const relationRows = await sql`select id, kind, status, updated_at from document_relations order by id`;
    const calls = asked.length;
    expect((await again(v!.id)).documentId).toBe(reportA);
    const after = await timeline.sourceTimes(reportA);
    expect(after!.source_changed_at).toEqual(before!.source_changed_at);
    expect(after!.page_updated_at).toEqual(before!.page_updated_at);
    expect(after!.collected_at).toEqual(before!.collected_at);
    expect(await sql`select id from revisions order by id`).toEqual(revisions);
    expect(await sql`select id, kind, status, updated_at from document_relations order by id`).toEqual(relationRows);
    // The profile and the relation verdicts are kept by their inputs: nothing is asked again.
    expect(asked.length).toBe(calls);
    // The regulation's later editions changed it; its first did not.
    const times = await timeline.sourceTimes(rule);
    expect(times!.editions.map((e) => e.changed_source)).toEqual([false, true, true]);
    expect(times!.source_changed_at).toEqual(times!.editions[2]!.collected_at);
  });

  it("keeps a person's title over what reading gives, renames the pages and keeps the old name an address", async () => {
    const page = await pageOf(reportB);
    const old = (await identity.sourceTitles([reportB])).get(reportB)!;
    await identity.setOverride(reportB, 'title', '퀼론모빌리티 2분기 리뷰 (다라증권)', 'usr_editor', '표제 정리');
    expect(await sql`select title from articles where id = ${page.articleId}`).toEqual([
      { title: '퀼론모빌리티 2분기 리뷰 (다라증권)' },
    ]);
    expect(
      (await views.resolveNames(reader as never, [old])).get((await import('../src/util/text.ts')).normName(old))?.id,
    ).toBe(page.articleId);
    // No revision for a rename: the text did not change.
    expect(await sql`select count(*)::int as n from revisions where article_id = ${page.articleId}`).toEqual([
      { n: 1 },
    ]);
    // A page written from it says the title is a person's, and whose.
    const { pageMarkdown, pageRecord } = await import('../src/api/page-record.ts');
    const record = await pageRecord(reader as never, page.articleId);
    expect(record!.sources[0]!.corrected).toEqual([{ field: 'title', by: '편집자', at: expect.any(String) }]);
    expect(pageMarkdown(record!)).toMatch(/ {4}corrected:\n {6}- field: "title"\n {8}by: "편집자"\n {8}at: "\d{4}-/);
    const [v] = await sql<{ id: string }[]>`select current_version_id as id from documents where id = ${reportB}`;
    await again(v!.id);
    const shown = await identity.sourceIdentity(reportB);
    expect(shown!.title).toMatchObject({
      value: '퀼론모빌리티 2분기 리뷰 (다라증권)',
      by: 'person',
      set_by: 'usr_editor',
      set_by_name: '편집자',
      extracted: old,
    });
    // Cleared, the title is what the source says now.
    await identity.clearOverride(reportB, 'title', 'usr_editor');
    expect((await identity.sourceTitles([reportB])).get(reportB)).toBe(old);
  });

  it('brings pages left behind their source title in step, keeping each old name an address', async () => {
    const { normName } = await import('../src/util/text.ts');
    const title = (await identity.sourceTitles([reportB])).get(reportB)!;
    const [page] = await sql<
      { id: string; topic_id: string; variant_key: string; required_audiences: string[]; level: number }[]
    >`
      select a.id, a.topic_id, a.variant_key, a.required_audiences, a.level from articles a join topics t on t.id = a.topic_id where t.document_id = ${reportB} and t.kind = 'doc'`;
    // Written under a banner the source was once titled by, with a section page under an older title still.
    await sql`update articles set title = 'SECTOR', title_norm = ${normName('SECTOR')} where id = ${page!.id}`;
    await sql`update topics set name = 'SECTOR', name_norm = ${normName('SECTOR')} where id = ${page!.topic_id}`;
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values ('top_sec_behind', 'section', ${reportB}, '실적 요약', ${normName('실적 요약')}, false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm)
              values ('art_sec_behind', 'top_sec_behind', ${page!.variant_key}, ${page!.required_audiences}, ${page!.level}, 'Korea | 인터넷/실적 요약', ${normName('Korea | 인터넷/실적 요약')})`;
    const done = await identity.settleSourcePageNames([reportB]);
    expect(done.map((r) => [r.from, r.to, r.pages.length])).toEqual([['SECTOR', title, 2]]);
    expect(await sql`select title from articles where id = ${page!.id}`).toEqual([{ title }]);
    expect(await sql`select title from articles where id = 'art_sec_behind'`).toEqual([
      { title: `${title}/실적 요약` },
    ]);
    expect(await sql`select name from topics where id = ${page!.topic_id}`).toEqual([{ name: title }]);
    // The old names stay addresses of the pages; the text is not rewritten for a name.
    expect((await views.resolveNames(reader as never, ['SECTOR'])).get(normName('SECTOR'))?.id).toBe(page!.id);
    expect(
      await sql`select kind from article_names where article_id = 'art_sec_behind' and norm = ${normName('Korea | 인터넷/실적 요약')}`,
    ).toEqual([{ kind: 'former' }]);
    expect(await sql`select count(*)::int as n from revisions where article_id = ${page!.id}`).toEqual([{ n: 1 }]);
    expect(await identity.settleSourcePageNames([reportB])).toEqual([]);
    await sql`delete from articles where id = 'art_sec_behind'`;
    await sql`delete from topics where id = 'top_sec_behind'`;
  });

  it('takes an edition out of its source for good when a person says it is not one', async () => {
    const split = await placement.splitEdition(third, 'usr_editor', { note: '다른 지부의 내규' });
    expect(split.from).toBe(rule);
    expect((await editions(rule)).map((e) => e.version_seq)).toEqual([1, 2]);
    expect(await relations.relationBetween(split.documentId, rule)).toMatchObject({
      kind: 'revision_of',
      status: 'rejected',
      decided_by: 'person',
    });
    expect(await relations.keptApartByPerson(rule, split.documentId)).toBe(true);
    // Read and linked again, it stays where the person put it.
    expect((await again(third)).documentId).toBe(split.documentId);
    expect(await sql`select current_version_id from documents where id = ${rule}`).toEqual([
      { current_version_id: (await editions(rule))[1]!.id },
    ]);
  });

  let en2: string;
  let ko2: string;

  it('asks again when an answer cannot be read, and records the pair as uncertain when it still cannot', async () => {
    const note = (lang: string, issuer: string, subject: string, ...body: string[]) =>
      [`${subject} 메모`, `Language: ${lang}`, `발행처: ${issuer}`, `대상: ${subject}`, ...body].join('\n');
    relating = 'badly once';
    const english = (
      await take(
        other,
        'note-en.txt',
        note(
          'en',
          'Mobility Lab',
          'Rovedock',
          '발행일: 2026-02-10',
          'Docking stations cut towing by half in the pilot district.',
        ),
      )
    ).documentId;
    const before = asked.filter((x) => x === 'relate').length;
    // The translation shares no words, names and title with its original: it is found by saying it is one, of the same date.
    const korean = (
      await take(
        other,
        'note-ko.txt',
        note(
          'ko',
          '모빌리티 연구실',
          '로브독',
          '발행일: 2026-02-10',
          '영어 원문의 한국어 번역본',
          '시범 구에서 거치대가 견인을 절반으로 줄였다.',
        ),
      )
    ).documentId;
    expect(asked.filter((x) => x === 'relate').length - before).toBe(2);
    expect(await relations.relationBetween(english, korean)).toMatchObject({
      kind: 'translation_of',
      status: 'confirmed',
      decided_by: 'model',
      from: { document_id: korean },
    });

    relating = 'badly';
    en2 = (
      await take(
        other,
        'memo-en.txt',
        note('en', 'Seorin', 'Seorin', 'The quarterly figures were revised after the audit.'),
      )
    ).documentId;
    ko2 = (await take(other, 'memo-ko.txt', note('ko', 'Seorin', 'Seorin', '감사 뒤 분기 수치가 고쳐졌다.')))
      .documentId;
    const r = await relations.relationBetween(en2, ko2);
    expect(r).toMatchObject({ kind: 'translation_of', status: 'uncertain', decided_by: 'model' });
    expect(r!.evidence.rule).toBe('model answer unreadable');
    // An unreadable answer is not kept: the pair is asked again on a later run.
    const [v] = await sql<{ id: string }[]>`select current_version_id as id from documents where id = ${ko2}`;
    expect(await sql`select count(*)::int as n from relation_judgements where pair_key like ${`%${v!.id}%`}`).toEqual([
      { n: 0 },
    ]);
    relating = 'well';
  });

  it("withdraws a model's relation that reading the pair again no longer finds", async () => {
    expect(await relations.relationBetween(en2, ko2)).toMatchObject({
      kind: 'translation_of',
      status: 'uncertain',
      decided_by: 'model',
    });
    relating = 'none';
    await relate.relateDocument(ko2);
    relating = 'well';
    const r = await relations.relationBetween(en2, ko2);
    expect(r).toMatchObject({ kind: 'translation_of', status: 'rejected', decided_by: 'model' });
    expect(r!.evidence.rule).toBe('model found no relation on reading again');
    expect(r!.evidence.history?.at(-1)).toMatchObject({
      kind: 'translation_of',
      status: 'uncertain',
      decided_by: 'model',
    });
    // A rule's decision is not withdrawn by a model's reading.
    const [byRule] = await sql<
      { a: string; b: string }[]
    >`select from_document_id as a, to_document_id as b from document_relations where decided_by = 'rule' limit 1`;
    expect(await sql.begin((tx) => relations.withdrawRelation(tx, byRule!.a, byRule!.b, 'test'))).toBe(false);
  });

  it('makes two sources one only while nothing is written from the one that would go', async () => {
    const lone = (
      await take(
        shared,
        'rule-4.txt',
        [
          RULE,
          '',
          '제1조(목적) 이 내규는 다른 목적을 정한다.',
          '제2조(정의) 용어는 다음과 같다.',
          '제3조(시행) 즉시 시행한다.',
        ].join('\n'),
      )
    ).documentId;
    expect(lone).not.toBe(rule);
    const merged = await placement.mergeSources(lone, rule, 'usr_editor');
    expect(merged).toMatchObject({ merged: true, documentId: rule, editions: 1 });
    expect(await sql`select id from documents where id = ${lone}`).toEqual([]);
    expect(await editions(rule)).toHaveLength(3);
    // The report has a page: it is not merged, the person's word is kept, and why is said.
    await expect(placement.mergeSources(reportA, reportB, 'usr_editor')).rejects.toMatchObject({
      reason: 'has_pages',
      details: { pages: 1, recorded: true },
    });
    expect(await relations.relationBetween(reportA, reportB)).toMatchObject({
      kind: 'revision_of',
      status: 'confirmed',
      decided_by: 'person',
    });
  });
});
