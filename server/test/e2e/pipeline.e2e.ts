/**
 * The whole pipeline, end to end, with nothing outside this machine: a file is handed in,
 * read, placed in its document's history, planned, written, checked and published; a new
 * edition amends the pages; permissions decide who sees which page; a document is taken
 * out again.
 *
 * What is real: every line of the pipeline, PostgreSQL (a database made for this run and
 * dropped after it), files on disk (a temporary folder). What is not: the model (a stub
 * that answers each role deterministically, see stubs.ts) and, unless E2E_OPENSEARCH_URL
 * names a real one, the search engine (a stub that accepts everything). Any attempt to
 * reach another host fails the run.
 *
 * Run with `pnpm --filter @kiwi/server test:e2e`. Skipped, with a message, when no
 * PostgreSQL answers.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from '../helpers/testdb.ts';
import { INVENTED_FIGURE, startStubModel, startStubSearch, UNCITED_SENTENCE } from './stubs.ts';

// ───────────────────────── the documents ─────────────────────────

const CONCEPT = '보안점검관';

const OPEN_TITLE = '시험용 보안점검 내규';
const EDITION_1 = `${OPEN_TITLE}

제정 2026. 3. 2. 시험지부 내규 제1호

제1조(목적) 이 내규는 시험지부의 정기 보안점검 절차와 보안점검관의 임무를 정함을 목적으로 한다.

제2조(보안점검관의 지정) 지부장은 매년 1월 15일까지 보안점검관 2명을 지정하여야 한다.

제3조(점검 주기) 보안점검관은 분기마다 1회 사무실 보안점검을 실시한다.

제4조(점검 결과 보고) 보안점검관은 점검을 마친 날부터 5일 이내에 점검 결과를 지부장에게 보고하여야 한다.

제5조(점검표 보관) 작성한 점검표는 행정반 서류함에 3년간 보관한다.
`;
// The second edition: 제3조 changed (분기마다 → 매월), 제5조 removed, 제6조 added.
const EDITION_2 = `${OPEN_TITLE}

제정 2026. 3. 2. 시험지부 내규 제1호
개정 2026. 9. 1. 시험지부 내규 제2호

제1조(목적) 이 내규는 시험지부의 정기 보안점검 절차와 보안점검관의 임무를 정함을 목적으로 한다.

제2조(보안점검관의 지정) 지부장은 매년 1월 15일까지 보안점검관 2명을 지정하여야 한다.

제3조(점검 주기) 보안점검관은 매월 1회 사무실 보안점검을 실시한다.

제4조(점검 결과 보고) 보안점검관은 점검을 마친 날부터 5일 이내에 점검 결과를 지부장에게 보고하여야 한다.

제6조(야간 순찰) 당직사령은 반기마다 2회 야간 순찰 결과를 기록부에 적는다.
`;

// The third edition, published while the wiki holds the agents' work for review: 제4조 changed (5일 → 7일).
const EDITION_3 = EDITION_2.replace(
  '개정 2026. 9. 1. 시험지부 내규 제2호',
  '개정 2026. 9. 1. 시험지부 내규 제2호\n개정 2026. 11. 2. 시험지부 내규 제5호',
).replace('5일 이내에', '7일 이내에');

const OTHER_TITLE = '시험용 당직 운영 내규';
const OTHER = `${OTHER_TITLE}

제정 2026. 4. 6. 시험지부 내규 제3호

제1조(목적) 이 내규는 시험지부 당직근무의 편성과 인계 절차를 정함을 목적으로 한다.

제2조(당직 편성) 당직사령은 매주 금요일까지 다음 주 당직표를 작성한다.

제3조(보안점검관과의 협조) 당직사령은 보안점검관이 요청하면 당직실 열쇠 대장을 보여 주어야 한다.

제4조(인계) 당직근무자는 근무를 마치기 30분 전에 보안점검관의 점검 지적사항을 다음 근무자에게 인계한다.
`;

// Restricted. Its title and the word 청람 must reach nobody outside the group.
const CLOSED_TITLE = '시험용 인사 보안 지침';
const CLOSED_WORD = '청람';
const CLOSED = `${CLOSED_TITLE}

제정 2026. 5. 11. 시험지부 지침 제4호

제1조(목적) 이 지침은 ${CLOSED_WORD}사업 인사기록의 보안 취급 절차를 정함을 목적으로 한다.

제2조(열람 제한) ${CLOSED_WORD}사업 인사기록은 인사과장이 허가한 사람만 열람할 수 있다.

제3조(보안점검관의 확인) 보안점검관은 반기마다 1회 ${CLOSED_WORD}사업 인사기록 보관함의 잠금 상태를 확인한다.

제4조(위반 보고) 보안점검관은 열람 제한 위반을 발견하면 2일 이내에 인사과장에게 보고하여야 한다.
`;

// ───────────────────────── the environment, before anything is imported ─────────────────────────

const db = await createTestDatabase();
const model = await startStubModel({ concepts: [CONCEPT] });
const realSearch = process.env.E2E_OPENSEARCH_URL;
const stubSearch = realSearch ? undefined : await startStubSearch();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-e2e-'));
const indexPrefix = `kiwi_test_${randomBytes(4).toString('hex')}`;

for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|SOFFICE_PATH$|KIWI_SERVICE_TOKEN$)/.test(name))
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: realSearch ?? stubSearch!.url,
  INDEX_PREFIX: indexPrefix,
  LLM_BASE_URL: model.url,
  LLM_MODEL: 'stub-model',
  GUEST_ACCESS: 'on',
  // The test regulation is a few short clauses; its pages are the subject here, not the rule on short ones (test/page-rule.test.ts).
  MIN_PAGE_TOKENS: '0',
  // The regulation is a few hundred tokens: carried by one page as it is, it would be its overview alone
  // (compile/page-rule.ts). What one page carries is set below it, so that it is cut into topic pages.
  PAGE_CARRY_TOKENS: '100',
  WORKER_POLL_MS: '50',
  LOG_LEVEL: 'warn',
});

// Nothing leaves the machine: a request to any other host is refused and remembered.
const outside: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const host = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    outside.push(host);
    return Promise.reject(new Error(`the test tried to reach ${host}`));
  }
  return realFetch(input, init);
}) as typeof fetch;

afterAll(async () => {
  globalThis.fetch = realFetch;
  await model.close();
  await stubSearch?.close();
  await rm(dataDir, { recursive: true, force: true });
});

// ───────────────────────── the run ─────────────────────────

describe.skipIf(!db)('upload → parse → link → plan → write → verify → publish', () => {
  let sql: typeof import('../../src/db.ts').sql;
  let acl: typeof import('../../src/auth/acl.ts');
  let views: typeof import('../../src/api/views.ts');
  let markup: typeof import('../../src/compile/markup.ts');
  let content: typeof import('../../src/content/index.ts');
  let registerUpload: typeof import('../../src/ingest/upload.ts').registerUpload;
  let drain: () => Promise<void>;
  let openCollection = '';
  let closedCollection = '';
  let memberId = '';
  let outsiderId = '';
  /** Calls the stub had answered before the current step. */
  let callsBefore = 0;
  const callsOfStep = () => model.calls.slice(callsBefore);

  type Viewer = import('../../src/auth/acl.ts').Viewer;
  const guest = () => acl.guestViewer();
  const member = async () => (await acl.loadViewer(memberId))!;
  const outsider = async () => (await acl.loadViewer(outsiderId))!;

  const upload = async (collectionId: string, filename: string, text: string) => {
    const r = await registerUpload({ collectionId, filename, data: new TextEncoder().encode(text) });
    expect(r.duplicate).toBe(false);
    return r.versionId;
  };
  const documentId = async (title: string) =>
    (await sql<{ id: string }[]>`select id from documents where title = ${title}`)[0]?.id ?? '';
  /** Published pages of a document, with their current revision. */
  const pagesOf = (docId: string) => sql<
    {
      id: string;
      kind: string;
      title: string;
      status: string;
      seq: number;
      body: string;
      summary: string;
      note: string;
      change_kind: string;
      meta: { amendments?: Array<{ id: string; kind: string }> };
      stats: Record<string, unknown>;
      revisions: number;
    }[]
  >`
    select a.id, t.kind, a.title, a.status, r.seq, r.body, r.summary, r.note, r.change_kind, r.meta, r.stats,
           (select count(*)::int from revisions x where x.article_id = a.id) as revisions
    from topics t join articles a on a.topic_id = t.id join revisions r on r.id = a.current_revision_id
    where t.document_id = ${docId} and a.status <> 'retired' order by t.kind, a.title`;
  const segmentsOf = async (docId: string) =>
    new Set((await sql<{ id: string }[]>`select id from segments where document_id = ${docId}`).map((s) => s.id));
  /** Lines of a body that state something: not blank, not a heading. */
  // The line leading from a summary to its detail is written where the detail was published first (compile/detail.ts).
  const statements = (body: string) =>
    body.split('\n').filter((l) => l.trim() && !/^#{2,6}\s/.test(l) && !content.isDetailLine(l));
  const nothingLeftUndone = async () => {
    expect(await sql`select kind, status, last_error from tasks where status <> 'done'`).toEqual([]);
    expect(await sql`select purpose, error from llm_calls where not ok`).toEqual([]);
    expect(outside).toEqual([]);
  };

  beforeAll(async () => {
    const dbModule = await import('../../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    openCollection = (await (await import('../../src/seed.ts')).seed()).collectionId;
    // Keeping the sources in folders is not what this test is about: people file them here, so the stand-in model is
    // never asked to (drive/librarian.ts).
    const { setSetting } = await import('../../src/settings.ts');
    const { FILING_KEY } = await import('../../src/drive/librarian.ts');
    await setSetting(FILING_KEY, 'person', null);
    acl = await import('../../src/auth/acl.ts');
    views = await import('../../src/api/views.ts');
    markup = await import('../../src/compile/markup.ts');
    content = await import('../../src/content/index.ts');
    ({ registerUpload } = await import('../../src/ingest/upload.ts'));
    const { buildWorker } = await import('../../src/tasks/handlers.ts');
    // What waits on a clock (a concept page settling for more mentions, an edition read against what is known a
    // minute after it arrives) is run once nothing else is left, as if its time had come: the test does not wait the
    // minutes out, and what the clock gathers together is still gathered. The patrol, which queues itself again after
    // every round, is not brought forward: it is the installation's clock, not this pipeline's.
    // A drain that runs long says what the queue holds every half minute, so that a task that never runs is named in
    // the log and not only the test's timeout.
    const { budgetState } = await import('../../src/tasks/schedule.ts');
    const { currentPause } = await import('../../src/pause.ts');
    drain = async () => {
      callsBefore = model.calls.length;
      const started = Date.now();
      const watch = setInterval(() => {
        void (async () => {
          const held = await sql`
            select kind, status, count(*)::int as n, min(run_after) as due, max(attempts) as attempts,
                   min(priority) as priority, max(lane) as lane, bool_or(locked_by is not null) as locked
            from tasks where status not in ('done', 'failed', 'cancelled') group by kind, status order by kind`;
          const budget = (await budgetState()).open;
          const paused = !!(await currentPause());
          console.log(
            `[e2e] after ${Math.round((Date.now() - started) / 1000)} s the queue holds ${JSON.stringify(held)}; budget open: ${budget}; paused: ${paused}`,
          );
        })().catch((e: unknown) => console.log('[e2e] queue not read', e));
      }, 30_000);
      try {
        for (;;) {
          await buildWorker(4).drain(1000, { due: true });
          const later =
            await sql`update tasks set run_after = now() where status = 'queued' and run_after > now() and kind <> 'patrol' returning id`;
          if (later.length === 0) break;
        }
      } finally {
        clearInterval(watch);
      }
    };

    // A group, someone in it, someone outside it, and a collection only the group may read.
    const { createUser } = await import('../../src/auth/session.ts');
    memberId = await createUser({ login: 'member', name: '인사과 직원', password: 'member-password-1' });
    outsiderId = await createUser({ login: 'outsider', name: '다른 과 직원', password: 'outsider-password-1' });
    await sql`insert into groups (id, key, name) values ('grp_e2e', 'hr', '인사과')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_e2e', ${memberId})`;
    const audience = await acl.ensureAudience(['group:grp_e2e'], '인사과');
    closedCollection = 'col_e2e_closed';
    await sql`insert into collections (id, name, description, audience_id, level) values (${closedCollection}, '인사 자료', '인사과만 보는 자료', ${audience}, 0)`;
  }, 120_000);

  afterAll(async () => {
    if (realSearch) await (await import('../../src/search/schema.ts')).dropIndices();
    await sql?.end({ timeout: 2 });
    await db!.drop();
  });

  it('(i) turns a regulation into a document page and section pages, every line cited', async () => {
    await upload(openCollection, `${OPEN_TITLE}.txt`, EDITION_1);
    await drain();
    await nothingLeftUndone();

    const docId = await documentId(OPEN_TITLE);
    expect(docId).toBeTruthy();
    expect(await sql`select status, version_seq from document_versions where document_id = ${docId}`).toEqual([
      { status: 'linked', version_seq: 1 },
    ]);

    const { leadRepeatsBody } = await import('../../src/compile/write/lead.ts');
    const pages = await pagesOf(docId);
    expect(pages.map((p) => `${p.kind}:${p.title}`)).toEqual([
      `doc:${OPEN_TITLE}`,
      `section:${OPEN_TITLE}/목적과 지정`,
      `section:${OPEN_TITLE}/운영 절차`,
    ]);
    const own = await segmentsOf(docId);
    for (const p of pages) {
      expect(p.status).toBe('published');
      expect(p.note).toBe('최초 작성');
      // Every line that says something cites a segment of this document, and so does the summary.
      for (const line of statements(p.body))
        expect(markup.citedIds(line).length, `uncited line in ${p.title}: ${line}`).toBeGreaterThan(0);
      for (const id of markup.citedIds(`${p.summary}\n${p.body}`)) expect(own.has(id)).toBe(true);
      expect(markup.citedIds(p.summary).length).toBeGreaterThan(0);
      // What the writer made up was written, and was not published.
      expect(p.body).not.toContain(UNCITED_SENTENCE);
      expect(p.body).not.toContain(INVENTED_FIGURE);
      expect(p.stats).toMatchObject({ mode: 'write', dropped_uncited: 1 });
      // The made-up figure is in none of the passages its line cites: dropped by the claim gate
      // (compile/claims.ts) or by the rule on numbers after it, and recorded either way.
      const stats = p.stats as { dropped_numbers?: number; claims?: { held_lines?: Array<{ why: string }> } };
      expect(
        (stats.dropped_numbers ?? 0) +
          (stats.claims?.held_lines ?? []).filter((h) => h.why === 'number_not_cited').length,
      ).toBe(1);
      // The writer copies its lead from a line of the page. No page is published with such a lead.
      expect(leadRepeatsBody(p.summary, p.body), `lead of ${p.title}: ${p.summary}`).toBe(false);
    }
    // Where it did, the lead was written again for the page as a whole.
    expect(pages.filter((p) => p.stats.lead_repaired).length).toBeGreaterThan(0);
    // Nothing of the regulation is left out: every clause is cited by a section page.
    const cited = new Set(pages.filter((p) => p.kind === 'section').flatMap((p) => markup.citedIds(p.body)));
    const material = await sql<
      { id: string; label: string }[]
    >`select id, label from segments where document_id = ${docId} and material`;
    expect(material.length).toBeGreaterThanOrEqual(5);
    for (const s of material) expect(cited.has(s.id), `no section page cites ${s.label}`).toBe(true);
    // The wording reached the page.
    expect(pages.find((p) => p.title.endsWith('운영 절차'))!.body).toContain(
      '보안점검관은 분기마다 1회 사무실 보안점검을 실시한다.',
    );

    // The model was asked what the pipeline says it asked, and nothing else.
    const asked = callsOfStep();
    expect(asked.filter((r) => r === 'compile.outline')).toHaveLength(1);
    expect(asked.filter((r) => r === 'compile.write.section')).toHaveLength(2);
    expect(asked.filter((r) => r === 'compile.write.doc')).toHaveLength(1);
    expect(asked).not.toContain('compile.amend');
    const logged = await sql<
      { purpose: string; n: number }[]
    >`select purpose, count(*)::int as n from llm_calls where purpose <> 'read.ahead' group by purpose order by purpose`;
    const counted = [...new Set(model.calls)]
      .sort()
      .map((purpose) => ({ purpose, n: model.calls.filter((r) => r === purpose).length }));
    expect(logged).toEqual(counted);
  }, 180_000);

  it('(ii) amends the affected page for a second edition: unchanged lines untouched, changes marked', async () => {
    const docId = await documentId(OPEN_TITLE);
    const before = await pagesOf(docId);
    const pageBefore = before.find((p) => p.title.endsWith('운영 절차'))!;
    const clause = async (label: string) =>
      (
        await sql<
          { id: string }[]
        >`select id from segments where document_id = ${docId} and label like ${`${label}%`} order by created_at`
      ).map((s) => s.id);
    const [oldThird] = await clause('제3조');
    const [fourth] = await clause('제4조');
    const [fifth] = await clause('제5조');

    await upload(openCollection, `${OPEN_TITLE}.txt`, EDITION_2);
    await drain();
    await nothingLeftUndone();

    expect(
      (await sql<{ n: number }[]>`select count(*)::int as n from documents where title = ${OPEN_TITLE}`)[0]!.n,
    ).toBe(1);
    expect(
      await sql`select version_seq from document_versions where document_id = ${docId} and status = 'linked' order by version_seq`,
    ).toEqual([{ version_seq: 1 }, { version_seq: 2 }]);

    const page = (await pagesOf(docId)).find((p) => p.id === pageBefore.id)!;
    expect(page.seq).toBe(2);
    expect(page.status).toBe('published');
    expect(page.stats).toMatchObject({ mode: 'amend' });
    // The revision note says what changed.
    expect(page.change_kind).toBe('source_revision');
    expect(page.note).toMatch(/^원문 개정 반영: /);
    expect(page.note).toContain('제3조(점검 주기) 수정');
    expect(page.note).toContain('제6조(야간 순찰) 신설');
    expect(page.note).toContain('삭제된 부분 반영');

    const lines = page.body.split('\n');
    const newThird = (await clause('제3조')).find((id) => id !== oldThird)!;
    const [sixth] = await clause('제6조');
    // Lines whose sources did not change are the same bytes.
    const untouched = pageBefore.body.split('\n').filter((l) => l.includes(`[@${fourth}]`));
    expect(untouched.length).toBeGreaterThan(0);
    for (const l of untouched) expect(lines).toContain(l);
    // The changed clause: new wording, new source, marked as amended; the old wording is gone from the text.
    const amendedLine = lines.find((l) => l.includes('매월 1회'))!;
    expect(amendedLine).toContain(`[@${newThird}]`);
    // What the amendment did to each passage of the edition in force (segment/amended.ts): the changed clause says what
    // it said before and what it says now, the new clause that it is new, an unchanged clause nothing.
    const { amendmentsOf, amendedNote } = await import('../../src/segment/amended.ts');
    const did = await amendmentsOf([newThird, sixth!, fourth!]);
    expect([...did.keys()].sort()).toEqual([newThird, sixth!].sort());
    expect(did.get(newThird)!.now.join(' ')).toContain('매월 1회');
    expect(did.get(newThird)!.was.length).toBeGreaterThan(0);
    expect(did.get(newThird)!.was.join(' ')).not.toContain('매월 1회');
    expect(did.get(sixth!)).toMatchObject({ added: true, was: [], now: [] });
    expect(amendedNote(did.get(newThird)!)).toMatch(/^\[Amended.* Before.* it read: .* Now it reads: .*매월 1회/);
    // The clause was reworded, and the note names the word that went and the word in its place (segment/reworded.ts).
    expect(did.get(newThird)!.words).toEqual([{ out: '분기마다', in: '매월' }]);
    expect(amendedNote(did.get(newThird)!)).toContain('Word for word: "분기마다" became "매월".');
    expect(amendedLine).toMatch(/\{\{개정:[a-z0-9_]+\}\}/);
    expect(page.body).not.toContain('분기마다 1회');
    expect(page.body).not.toContain(`[@${oldThird}]`);
    // The new clause: added and marked as new.
    const addedLine = lines.find((l) => l.includes('야간 순찰 결과'))!;
    expect(addedLine).toContain(`[@${sixth}]`);
    expect(addedLine).toMatch(/\{\{신설:[a-z0-9_]+\}\}/);
    // The removed clause: its line is struck, and what it said is kept beside the mark, not in the text.
    const struck = lines.filter((l) => markup.isTombstone(l));
    expect(struck).toHaveLength(1);
    expect(page.body).not.toContain('3년간 보관한다');
    expect(page.body).not.toContain(`[@${fifth}]`);

    const marks = markup.markIds(page.body);
    const records = page.meta.amendments ?? [];
    expect(records.map((a) => a.id).sort()).toEqual([...marks].sort());
    expect(records.map((a) => a.kind).sort()).toEqual(['added', 'modified', 'removed']);
    const removed = records.find((a) => a.kind === 'removed') as { before?: string; label?: string; rule_no?: string };
    expect(removed.before).toContain('3년간 보관한다');
    expect(removed).toMatchObject({ label: '제5조(점검표 보관)', rule_no: '제2호' });
    for (const line of statements(page.body))
      if (!markup.isTombstone(line)) expect(markup.citedIds(line).length, `uncited line: ${line}`).toBeGreaterThan(0);

    // The page was amended by the editor, not written again, and the edition got a page of its own.
    const asked = callsOfStep();
    expect(asked).toContain('compile.amend');
    expect(asked).toContain('compile.attach');
    expect(asked).not.toContain('compile.outline');
    expect(asked).not.toContain('compile.write.section');
    const changes = (await pagesOf(docId)).filter((p) => p.kind === 'changes');
    expect(changes).toHaveLength(1);
    expect(changes[0]!.title).toBe(`${OPEN_TITLE}/2026-09-01 제2호 개정`);
    expect(changes[0]!.body).toContain('매월 1회');
  }, 180_000);

  it('(iii) reading the same edition again amends nothing', async () => {
    const docId = await documentId(OPEN_TITLE);
    const before = await pagesOf(docId);
    const [current] = await sql<{ id: string }[]>`select current_version_id as id from documents where id = ${docId}`;
    const { enqueue } = await import('../../src/tasks/queue.ts');
    await enqueue('parse', current!.id, { versionId: current!.id }, { priority: 30 });
    await drain();
    await nothingLeftUndone();

    const after = await pagesOf(docId);
    expect(after.map((p) => p.id)).toEqual(before.map((p) => p.id));
    for (const p of after) {
      const was = before.find((b) => b.id === p.id)!;
      // Either the page stands as it was, or it says it was only read again; never a new amendment.
      if (p.revisions !== was.revisions) expect(p.note).toBe('원문을 다시 읽어 반영');
      expect(markup.markIds(p.body).sort()).toEqual(markup.markIds(was.body).sort());
      expect((p.meta.amendments ?? []).map((a) => a.id).sort()).toEqual(
        (was.meta.amendments ?? []).map((a) => a.id).sort(),
      );
    }
    expect(callsOfStep()).not.toContain('compile.amend');
  }, 180_000);

  it('(iv) writes a shared concept once per class of reader, and shows a guest nothing of the restricted document', async () => {
    await upload(openCollection, `${OTHER_TITLE}.txt`, OTHER);
    await upload(closedCollection, `${CLOSED_TITLE}.txt`, CLOSED);
    await drain();
    await nothingLeftUndone();

    const openDoc = await documentId(OPEN_TITLE);
    const otherDoc = await documentId(OTHER_TITLE);
    const closedDoc = await documentId(CLOSED_TITLE);
    expect(closedDoc).toBeTruthy();
    const closedSegments = await segmentsOf(closedDoc);

    // One concept, spoken of by three documents, written twice: from all three for the group, from the two open ones for everyone.
    const variants = await sql<
      { id: string; required_audiences: string[]; docs: string[]; body: string; summary: string; status: string }[]
    >`
      select a.id, a.required_audiences, r.evidence_document_ids as docs, r.body, r.summary, a.status
      from topics t join articles a on a.topic_id = t.id join revisions r on r.id = a.current_revision_id
      where t.kind = 'concept' and t.name = ${CONCEPT} and a.status <> 'retired' order by cardinality(a.required_audiences)`;
    expect(variants).toHaveLength(2);
    const open = variants[0]!;
    const full = variants[1]!;
    expect(open.required_audiences).toEqual([acl.ALL_AUDIENCE_ID]);
    expect([...open.docs].sort()).toEqual([openDoc, otherDoc].sort());
    expect(full.required_audiences).toHaveLength(2);
    expect([...full.docs].sort()).toEqual([openDoc, otherDoc, closedDoc].sort());
    // The open one was written without the restricted text ever being shown to the writer.
    expect(markup.citedIds(`${open.summary}\n${open.body}`).some((id) => closedSegments.has(id))).toBe(false);
    expect(`${open.summary}\n${open.body}`).not.toContain(CLOSED_WORD);
    expect(markup.citedIds(full.body).some((id) => closedSegments.has(id))).toBe(true);
    const shown = model.requests.filter((r) => r.role === 'compile.write.concept');
    expect(shown).toHaveLength(2);
    expect(shown.filter((r) => r.user.includes(CLOSED_WORD))).toHaveLength(1);

    // Who gets which page under the concept's name.
    const named = async (v: Viewer) => (await views.resolveNames(v, [CONCEPT])).values().next().value?.id;
    expect(await named(await guest())).toBe(open.id);
    expect(await named(await outsider())).toBe(open.id);
    expect(await named(await member())).toBe(full.id);
    expect(await views.loadArticle(await guest(), full.id)).toBeUndefined();
    expect(await views.loadDocument(await guest(), closedDoc)).toBeUndefined();
    expect((await views.loadArticle(await member(), full.id))?.title).toBe(CONCEPT);
    expect((await views.listDocuments(await member())).documents.map((d) => d.title)).toContain(CLOSED_TITLE);

    // Everything someone outside the group can fetch, read as one text: the restricted document is nowhere in it.
    const articles = (await sql<{ id: string }[]>`select id from articles`).map((a) => a.id);
    const documents = (await sql<{ id: string }[]>`select id from documents`).map((d) => d.id);
    const versions = (await sql<{ id: string }[]>`select id from document_versions`).map((v) => v.id);
    const names = (
      await sql<{ name: string }[]>`select name from article_names union select name from topic_names`
    ).map((n) => n.name);
    for (const [who, viewer] of [
      ['a guest', await guest()],
      ['a signed-in outsider', await outsider()],
    ] as Array<[string, Viewer]>) {
      const everything = JSON.stringify({
        documents: await views.listDocuments(viewer),
        events: await views.recentEvents(viewer, 200),
        pipeline: viewer.guest ? null : await views.pipelineStatus(viewer),
        names: [
          ...(await views.resolveNames(viewer, [
            CLOSED_TITLE,
            `${CLOSED_TITLE}/목적과 지정`,
            `${CLOSED_TITLE}/운영 절차`,
            ...names,
          ])),
        ],
        articles: await Promise.all(articles.map((id) => views.loadArticle(viewer, id))),
        histories: await Promise.all(articles.map((id) => views.articleHistory(viewer, id))),
        loaded: await Promise.all(documents.map((id) => views.loadDocument(viewer, id))),
        compared: await Promise.all(versions.map((id) => views.compareVersion(viewer, id))),
      });
      expect(everything, `${who} was shown the title of the restricted document`).not.toContain(CLOSED_TITLE);
      expect(everything, `${who} was shown text of the restricted document`).not.toContain(CLOSED_WORD);
      expect(everything).toContain(OPEN_TITLE); // the fetch itself worked
    }

    if (realSearch) {
      const { search } = await import('../../src/search/query.ts');
      const { suggest } = await import('../../src/search/suggest.ts');
      // What comes back, without the echo of the query itself.
      const found = async (q: string, viewer: Viewer) => {
        const r = await search({ q, viewer, record: false });
        return JSON.stringify({
          hits: r.hits,
          figures: r.figures,
          did_you_mean: r.did_you_mean,
          searched_for: r.searched_for,
        });
      };
      expect(await found(CLOSED_TITLE, await guest())).not.toContain(CLOSED_TITLE);
      expect(await found(CLOSED_TITLE, await outsider())).not.toContain(CLOSED_TITLE);
      expect(await found(`${CLOSED_WORD}사업 인사기록`, await guest())).not.toContain(CLOSED_WORD);
      expect(JSON.stringify(await suggest('시험용 인사', await guest()))).not.toContain(CLOSED_TITLE);
      expect(
        (await search({ q: CLOSED_TITLE, viewer: await member(), record: false })).hits.some((h) =>
          h.title.includes(CLOSED_TITLE),
        ),
      ).toBe(true);
      expect(
        (await search({ q: CONCEPT, viewer: await guest(), record: false })).hits.some((h) => h.id === open.id),
      ).toBe(true);

      // What an assistant gets (api/agent.ts): one list of passages, best first, and the pages and sources they are from.
      // It reads further into the first results than a results page does, and that second round keeps to the reader's rights too.
      const { agentSearch } = await import('../../src/api/agent.ts');
      for (const viewer of [await guest(), await outsider()]) {
        for (const q of [CLOSED_TITLE, `${CLOSED_WORD}사업 인사기록`, CONCEPT]) {
          // Everything it says, but the echo of what was asked (the question, the searches made of it, what was searched for instead).
          const {
            query: _asked,
            searches: _made,
            searched_for: _instead,
            ...said
          } = (await agentSearch(viewer, q, 10, '', undefined, { record: false })) as Record<string, unknown>;
          const told = JSON.stringify(said);
          expect(told).not.toContain(CLOSED_TITLE);
          expect(told).not.toContain(CLOSED_WORD);
        }
      }
      const got = await agentSearch(
        await member(),
        `${CLOSED_WORD}사업 인사기록 ${CLOSED_TITLE}`,
        6,
        'https://wiki.test',
        undefined,
        { record: false },
      );
      expect(got.passages.length).toBeGreaterThan(0);
      expect(got.passages.length).toBeLessThanOrEqual(18);
      const listed = new Set(got.results.map((r) => r.ref));
      for (const p of got.passages) {
        // Each passage names the page or source it is from, which is listed with its facts, and can be read alone.
        expect(listed.has(p.from)).toBe(true);
        expect(p.title).toBeTruthy();
        expect(p.text.length).toBeGreaterThan(0);
        // A passage of a source is its own citation, with its place and an address to open it at.
        if (p.ref.startsWith('segment:')) {
          expect(p.citations.map((c) => `segment:${c.id}`)).toEqual([p.ref]);
          expect(p.citations[0]!.url.startsWith('https://wiki.test/d/')).toBe(true);
        }
        // A long passage comes as the part that answers best, marked where it goes on; any other comes whole.
        if ('partial' in p) expect(p.text.startsWith('…') || p.text.endsWith('…')).toBe(true);
      }
      expect(got.passages.some((p) => p.text.includes(CLOSED_WORD))).toBe(true);
      // Where a cross-encoder judged them, they come best first.
      const judged = got.passages.flatMap((p) => (p.relevance === undefined ? [] : [p.relevance]));
      expect(judged).toEqual([...judged].sort((a, b) => b - a));
    }
  }, 240_000);

  it('(v) removing a document removes its pages and leaves the shared concept page readable', async () => {
    const closedDoc = await documentId(CLOSED_TITLE);
    const closedSegments = await segmentsOf(closedDoc);
    const [openVariant] = await sql<{ id: string }[]>`
      select a.id from topics t join articles a on a.topic_id = t.id where t.kind = 'concept' and t.name = ${CONCEPT} and a.required_audiences = ${[acl.ALL_AUDIENCE_ID]} and a.status <> 'retired'`;

    const { removeDocument } = await import('../../src/ingest/remove.ts');
    const removal = await removeDocument(closedDoc, 'e2e');
    expect(removal).toMatchObject({ title: CLOSED_TITLE, versions: 1 });
    await drain();
    await nothingLeftUndone();

    // The document, its editions, its text and its pages are gone.
    expect(await sql`select id from documents where id = ${closedDoc}`).toEqual([]);
    expect(await sql`select id from document_versions where document_id = ${closedDoc}`).toEqual([]);
    expect(await sql`select id from segments where document_id = ${closedDoc}`).toEqual([]);
    expect(await sql`select id from topics where document_id = ${closedDoc}`).toEqual([]);
    // No revision of any page that was shown its text is kept, and nothing that remains quotes it.
    expect(await sql`select id from revisions where ${closedDoc} = any(evidence_document_ids)`).toEqual([]);
    expect(
      await sql`select id from revisions where body like ${`%${CLOSED_WORD}%`} or summary like ${`%${CLOSED_WORD}%`} or title like ${`%${CLOSED_TITLE}%`}`,
    ).toEqual([]);
    expect(await sql`select id from articles where title like ${`%${CLOSED_TITLE}%`} and status <> 'retired'`).toEqual(
      [],
    );
    expect(await sql`select id from events where title like ${`%${CLOSED_TITLE}%`}`).toEqual([]);
    for (const r of await sql<{ body: string; summary: string }[]>`select r.body, r.summary from revisions r`) {
      expect(markup.citedIds(`${r.summary}\n${r.body}`).some((id) => closedSegments.has(id))).toBe(false);
    }

    // The concept page is still there for everyone, from the two documents that remain.
    const stillOpen = await views.loadArticle(await guest(), openVariant!.id);
    expect(stillOpen?.title).toBe(CONCEPT);
    const forMember = (await views.resolveNames(await member(), [CONCEPT])).values().next().value;
    expect(forMember).toBeTruthy();
    const read = await views.loadArticle(await member(), forMember!.id);
    expect(read?.title).toBe(CONCEPT);
    expect(JSON.stringify(read)).not.toContain(CLOSED_WORD);
    expect((await views.listDocuments(await member())).documents.map((d) => d.title).sort()).toEqual(
      [OTHER_TITLE, OPEN_TITLE].sort(),
    );

    if (realSearch) {
      // The index was cleared before the removal returned: not even the group finds it any more.
      const { search } = await import('../../src/search/query.ts');
      const r = await search({
        q: `${CLOSED_WORD}사업 인사기록 ${CLOSED_TITLE}`,
        viewer: await member(),
        record: false,
      });
      expect(JSON.stringify(r.hits)).not.toContain(CLOSED_WORD);
      expect(r.hits.some((h) => h.title.includes(CLOSED_TITLE))).toBe(false);
    }
  }, 180_000);

  it('(vi) in review mode, holds what the agents write for a person: approved, it is published; turned down, it is not written again', async () => {
    const { AI_PUBLISH_KEY, setSetting } = await import('../../src/settings.ts');
    const approve = await import('../../src/compile/approve.ts');
    const { enqueueWrite } = await import('../../src/tasks/schedule.ts');
    const reviewer = { id: memberId, name: '인사과 직원' };
    await setSetting(AI_PUBLISH_KEY, 'review', null);
    try {
      const docId = await documentId(OPEN_TITLE);
      const before = await pagesOf(docId);
      await upload(openCollection, `${OPEN_TITLE}.txt`, EDITION_3);
      await drain();
      await nothingLeftUndone();
      expect(callsOfStep()).toContain('compile.amend');

      // Nothing the agents wrote is on any page yet.
      const after = await pagesOf(docId);
      for (const p of before) expect(after.find((x) => x.id === p.id)?.seq, p.title).toBe(p.seq);
      expect(after.find((p) => p.title.endsWith('운영 절차'))!.body).toContain('5일 이내에');
      type Waiting = {
        id: string;
        topic_id: string;
        article_id: string | null;
        base_revision_id: string | null;
        current: string | null;
        title: string;
        body: string;
        kind: string;
        reasons: Array<{ type: string }>;
      };
      const waiting = await sql<Waiting[]>`
        select x.id, x.topic_id, x.article_id, x.base_revision_id, a.current_revision_id as current, x.title, x.body, t.kind, x.reasons
        from proposals x join topics t on t.id = x.topic_id left join articles a on a.topic_id = x.topic_id and a.variant_key = x.variant_key
        where x.status = 'pending' and t.document_id = ${docId}`;
      const section = waiting.find((w) => w.title.endsWith('운영 절차'))!;
      expect(section.body).toContain('7일 이내에');
      expect(section.base_revision_id).toBe(section.current);
      expect(section.reasons.map((r) => r.type)).toContain('modified');
      // The edition's own page does not exist until a person approves it.
      const edition = waiting.find((w) => w.kind === 'changes' && w.title.includes('제5호'))!;
      expect(edition.article_id).toBeNull();
      expect(await sql`select id from articles where topic_id = ${edition.topic_id}`).toEqual([]);

      // Approved: published as the writer wrote it, in the agent's name, with who approved it.
      for (const w of [section, edition])
        expect(await approve.approveProposal(w.id, reviewer)).toMatchObject({ ok: true });
      const published = (await pagesOf(docId)).find((p) => p.title.endsWith('운영 절차'))!;
      expect(published.body).toContain('7일 이내에');
      expect(published.body).not.toContain('5일 이내에');
      const history = (await views.articleHistory(await member(), published.id))!;
      expect(history.revisions[0]).toMatchObject({
        author_type: 'agent',
        approved_by_name: reviewer.name,
        is_current: true,
      });
      const editionPage = (await pagesOf(docId)).find((p) => p.kind === 'changes' && p.title.includes('제5호'))!;
      expect((await views.loadArticle(await guest(), editionPage.id))?.title).toBe(editionPage.title);

      // Turned down: kept with the reason, shown in the history, and the same inputs cost nothing again.
      const overview = waiting.find((w) => w.kind === 'doc')!;
      const reason = '개요는 시행일 이후에 고친다';
      expect(await approve.rejectProposal(overview.id, reviewer, reason)).toEqual({ ok: true });
      expect((await views.articleHistory(await member(), overview.article_id!))!.proposals).toEqual([
        expect.objectContaining({ status: 'rejected', decision_note: reason, decided_by_name: reviewer.name }),
      ]);
      await sql`update topics set dirty = true, dirty_reasons = ${sql.json(overview.reasons as never)} where id = ${overview.topic_id}`;
      await enqueueWrite(overview.topic_id);
      await drain();
      await nothingLeftUndone();
      expect(callsOfStep()).toEqual([]);
      expect(await sql`select id from proposals where topic_id = ${overview.topic_id} and status = 'pending'`).toEqual(
        [],
      );
    } finally {
      await setSetting(AI_PUBLISH_KEY, 'auto', null);
    }
  }, 240_000);
});
